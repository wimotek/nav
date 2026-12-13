// Package server wires HTTP routes, SPA fallback and TLS (mounted certs or
// automatically generated self-signed certificate).
package server

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"fmt"
	"io/fs"
	"log"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	navweb "nav"
	"nav/internal/api"
	"nav/internal/auth"
	"nav/internal/cache"
	"nav/internal/config"
	"nav/internal/data"
	"nav/internal/geo"
	"nav/internal/model"
	"nav/internal/sched"
	"nav/internal/setup"
	"nav/internal/util"
)

type Server struct {
	cfg config.Config
	db  *data.DB
	h   http.Handler
}

// httpsRedirectURL rewrites an inbound plaintext request to the TLS listener.
// NAV_ADDR's host is a wildcard bind address (":8443" / "0.0.0.0:8443"), while
// r.Host is the real authority the browser used (possibly with a port). The old
// code used r.URL.Port() as the needle for strings.Replace — but on server-side
// requests r.URL is origin-form and Port() is always "", so strings.Replace
// with an empty needle prepends the TLS port to the host, producing broken
// targets like "https://8443example.com:8080/..." and silently dropping the
// original port. Derive the target by splitting/rejoining the host explicitly
// so IPv6 literals and non-default ports survive the redirect intact.
func httpsRedirectURL(addr, host, requestURI string) string {
	target := "https://" + host
	_, tlsPort, err := net.SplitHostPort(addr)
	if err != nil || tlsPort == "" {
		return target + requestURI
	}
	reqHost := host
	if h, _, err := net.SplitHostPort(host); err == nil {
		reqHost = h
	}
	return "https://" + net.JoinHostPort(reqHost, tlsPort) + requestURI
}

func New(cfg config.Config, db *data.DB, c *cache.Cache, am *auth.Manager, g *geo.Geo, s *sched.Runner) *Server {
	mux := http.NewServeMux()

	// Auth routes (OIDC provider + social adapters) are registered first;
	// Go's ServeMux resolves the most specific pattern regardless of order.
	am.RegisterRoutes(mux)
	if !db.Settings().Installed {
		setup.New(cfg, db).Register(mux)
	}
	a := api.New(cfg, db, c, am, g, s)
	a.Register(mux)
	a.RegisterJobs()
	// Existing installs (created before auto-rate existed) only get their task
	// list at setup time, so top up the default catalogue here. SeedTasks is
	// idempotent and never touches rows that already exist.
	_ = db.SeedTasks([]model.Task{
		{Name: "评分自动维护", Kind: "auto-rate", Cron: "10 4 * * *", Enabled: true},
	})

	mux.HandleFunc("GET /icon/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := 0
		if _, err := fmt.Sscanf(r.PathValue("id"), "%d", &id); err != nil {
			http.NotFound(w, r)
			return
		}
		b, err := db.BookmarkByID(int64(id))
		if err != nil {
			http.NotFound(w, r)
			return
		}
		var icon []byte
		if err := db.QueryRow("SELECT icon FROM bookmarks WHERE id=?", id).Scan(&icon); err != nil || len(icon) == 0 {
			// Imported entries often only carry a remote icon URL (favicon or a
			// logo CDN). Redirect to it instead of flattening every card to the
			// same placeholder; the URL is validated to stay http(s)-only.
			if raw := b.IconURL; raw != "" {
				if u, uerr := util.SafeURL(raw); uerr == nil {
					http.Redirect(w, r, u.String(), 302)
					return
				}
			}
			http.Redirect(w, r, "/icon-fallback.svg", 302)
			return
		}
		mime := b.IconMIME
		if mime == "" {
			mime = "image/png"
		}
		w.Header().Set("Content-Type", mime)
		w.Header().Set("Cache-Control", "public, max-age=86400")
		_, _ = w.Write(icon)
	})
	mux.HandleFunc("GET /icon-fallback.svg", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/svg+xml")
		_, _ = w.Write([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#64748b"/><circle cx="32" cy="32" r="12" fill="#fff"/></svg>`))
	})

	dist, err := fs.Sub(navweb.WebFS, "web/dist")
	if err != nil {
		log.Fatalf("embedded frontend: %v", err)
	}
	fileServer := http.FileServer(http.FS(dist))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") || strings.HasPrefix(r.URL.Path, "/oauth/") {
			// Unknown API paths must not fall through to the SPA shell.
			http.NotFound(w, r)
			return
		}
		if r.URL.Path == "/assets" || strings.HasPrefix(r.URL.Path, "/assets/") {
			fileServer.ServeHTTP(w, r)
			return
		}
		if _, err := fs.Stat(dist, strings.TrimPrefix(r.URL.Path, "/")); err == nil {
			fileServer.ServeHTTP(w, r)
			return
		}
		// SPA fallback: the frontend shows the wizard when settings.installed=false.
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		b, err := fs.ReadFile(dist, "index.html")
		if err != nil {
			http.Error(w, "frontend not built", 500)
			return
		}
		_, _ = w.Write(b)
	})

	var handler http.Handler = mux
	handler = am.Middleware(handler)
	handler = securityHeaders(handler, cfg)
	return &Server{cfg: cfg, db: db, h: handler}
}

func securityHeaders(next http.Handler, cfg config.Config) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Path
		if strings.HasPrefix(p, "/login") || strings.HasPrefix(p, "/logout") ||
			strings.HasPrefix(p, "/auth/") || strings.HasPrefix(p, "/api/auth/") ||
			strings.HasPrefix(p, "/api/oauth/") {
			w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate, private")
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "strict-origin-when-cross-origin")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Permissions-Policy", "geolocation=(), camera=(), microphone=()")
		next.ServeHTTP(w, r)
	})
}

func (s *Server) Handler() http.Handler { return s.h }

func (s *Server) Run() error {
	if s.cfg.HTTPAddr != "" {
		go func() {
			mux := http.NewServeMux()
			mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
				http.Redirect(w, r, httpsRedirectURL(s.cfg.Addr, r.Host, r.URL.RequestURI()), http.StatusMovedPermanently)
			})
			log.Printf("HTTP redirect listening on %s", s.cfg.HTTPAddr)
			_ = http.ListenAndServe(s.cfg.HTTPAddr, mux)
		}()
	}
	cert, key, err := s.tlsFiles()
	if err != nil {
		return err
	}
	srv := &http.Server{
		Addr: s.cfg.Addr, Handler: s.h,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	listenAddr := s.cfg.Addr
	if strings.HasPrefix(listenAddr, ":") {
		listenAddr = "0.0.0.0" + listenAddr
	}
	log.Printf("Nav listening on https://%s (db=%s)", listenAddr, s.db.Mode)
	return srv.ListenAndServeTLS(cert, key)
}

func (s *Server) tlsFiles() (string, string, error) {
	candidates := [][2]string{
		{"fullchain.pem", "privkey.pem"},
		{"fullchain.crt", "privkey.key"},
		{"cert.pem", "key.pem"},
	}
	for _, c := range candidates {
		cert := filepath.Join(s.cfg.CertDir, c[0])
		key := filepath.Join(s.cfg.CertDir, c[1])
		if fileExists(cert) && fileExists(key) {
			return cert, key, nil
		}
	}
	dir := filepath.Join(s.cfg.DataDir, "certs")
	cert := filepath.Join(dir, "tls.crt")
	key := filepath.Join(dir, "tls.key")
	if fileExists(cert) && fileExists(key) {
		return cert, key, nil
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", "", err
	}
	return generateSelfSigned(cert, key)
}

func fileExists(p string) bool {
	st, err := os.Stat(p)
	return err == nil && !st.IsDir() && st.Size() > 0
}

func generateSelfSigned(certPath, keyPath string) (string, string, error) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		return "", "", err
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if err != nil {
		return "", "", err
	}
	tmpl := x509.Certificate{
		SerialNumber:          serial,
		Subject:               pkix.Name{CommonName: "Nav Self-Signed", Organization: []string{"Nav"}},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().AddDate(10, 0, 0),
		KeyUsage:              x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment | x509.KeyUsageCertSign,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true,
		IsCA:                  true,
		DNSNames:              []string{"localhost", "nav", "*.local"},
		IPAddresses:           []net.IP{net.ParseIP("127.0.0.1"), net.ParseIP("::1")},
	}
	der, err := x509.CreateCertificate(rand.Reader, &tmpl, &tmpl, &key.PublicKey, key)
	if err != nil {
		return "", "", err
	}
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)})
	if err := os.WriteFile(certPath, certPEM, 0o644); err != nil {
		return "", "", err
	}
	if err := os.WriteFile(keyPath, keyPEM, 0o600); err != nil {
		return "", "", err
	}
	return certPath, keyPath, nil
}
