package main

import (
	"context"
	"crypto/tls"
	"embed"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path"
	"strings"
	"syscall"
	"time"

	"github.com/wimotek/nav/internal/api"
	"github.com/wimotek/nav/internal/config"
	"github.com/wimotek/nav/internal/db"
	"github.com/wimotek/nav/internal/sysutil"
	"github.com/wimotek/nav/internal/tlsutil"
)

//go:embed all:web/dist
var embeddedWebFS embed.FS

func runHealthcheck(cfg config.Config) int {
	if cfg.ListenConfigErr != nil {
		fmt.Fprintf(os.Stderr, "[nav] healthcheck config error: %v\n", cfg.ListenConfigErr)
		return 1
	}
	targetURL, err := cfg.HealthcheckTargetURL()
	if err != nil {
		fmt.Fprintf(os.Stderr, "[nav] healthcheck target error: %v\n", err)
		return 1
	}
	client := &http.Client{
		Timeout: 4 * time.Second,
		Transport: &http.Transport{
			TLSClientConfig: &tls.Config{InsecureSkipVerify: true},
		},
	}
	resp, err := client.Get(targetURL)
	if err != nil {
		fmt.Fprintf(os.Stderr, "[nav] healthcheck failed (%s): %v\n", targetURL, err)
		return 1
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		fmt.Fprintf(os.Stderr, "[nav] healthcheck non-2xx (%s): %d\n", targetURL, resp.StatusCode)
		return 1
	}
	return 0
}

func buildHTTPSRedirectHandler(next http.Handler, httpsAddr string) http.Handler {
	_, httpsPort, _ := net.SplitHostPort(httpsAddr)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/healthz" {
			next.ServeHTTP(w, r)
			return
		}
		host := r.Host
		if h, _, err := net.SplitHostPort(host); err == nil {
			host = h
		}
		if host == "" {
			host = "localhost"
		}
		targetHost := host
		if httpsPort != "" && httpsPort != "443" {
			targetHost = net.JoinHostPort(host, httpsPort)
		}
		targetURL := "https://" + targetHost + r.URL.RequestURI()
		http.Redirect(w, r, targetURL, http.StatusPermanentRedirect)
	})
}

func withSecurityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
		h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		if r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https") {
			h.Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
		}
		next.ServeHTTP(w, r)
	})
}

func main() {
	cfg := config.Load()

	for _, arg := range os.Args[1:] {
		if arg == "--healthcheck" || arg == "-healthcheck" {
			os.Exit(runHealthcheck(cfg))
		}
	}

	if cfg.ListenConfigErr != nil {
		log.Fatalf("[nav] invalid port configuration: %v", cfg.ListenConfigErr)
	}

	// Step 1 (while root, if container started as root): ensure /data exists and is owned by PUID:PGID.
	if err := sysutil.EnsureDirOwnership(cfg.DataDir, cfg.PUID, cfg.PGID); err != nil {
		log.Fatalf("[nav] failed to initialize data dir %s: %v", cfg.DataDir, err)
	}

	// Step 2 (while root, if container started as root): load mounted TLS certs (e.g. Baota root:root 0600)
	// directly into memory, or generate/reuse fallback self-signed cert inside <DataDir>/certs.
	// Skipped completely when HTTPS port is disabled (NAV_HTTPS_PORT=off / 0).
	var certMgr *tlsutil.CertManager
	if cfg.HTTPSAddr != "" {
		var err error
		certMgr, err = tlsutil.LoadTLSManager(tlsutil.LoadOptions{
			ExplicitCertFile: cfg.TLSCertFile,
			ExplicitKeyFile:  cfg.TLSKeyFile,
			CertsDir:         cfg.CertsDir,
			DataDir:          cfg.DataDir,
			CommonName:       cfg.TLSCommonName,
		})
		if err != nil {
			log.Fatalf("[nav] failed to initialize TLS certificates: %v", err)
		}
		// Ensure any generated fallback certs in /data/certs are also owned by PUID:PGID.
		_ = sysutil.EnsureDirOwnership(cfg.DataDir, cfg.PUID, cfg.PGID)
	}

	// Step 3: Permanently drop root privileges to PUID:PGID (default 1000:1000) unless NAV_KEEP_ROOT=true.
	if !cfg.KeepRoot {
		if err := sysutil.DropPrivileges(cfg.PUID, cfg.PGID); err != nil {
			log.Fatalf("[nav] failed to drop privileges to %d:%d: %v", cfg.PUID, cfg.PGID, err)
		}
	}

	// Step 4: Open database & run schema migrations as unprivileged user.
	store, err := db.Open(cfg)
	if err != nil {
		log.Fatalf("[nav] failed to open database (%s): %v", cfg.DBDriver, err)
	}
	defer store.Close()

	// Step 5: Register complete REST API & embedded SPA static file server.
	mux := http.NewServeMux()
	apiSrv := api.NewServer(cfg, store)
	apiSrv.RegisterRoutes(mux)

	distFS, err := fs.Sub(embeddedWebFS, "web/dist")
	if err != nil {
		log.Fatalf("[nav] embedded web/dist missing: %v", err)
	}
	indexHTML, err := fs.ReadFile(distFS, "index.html")
	if err != nil {
		log.Fatalf("[nav] embedded web/dist/index.html missing: %v", err)
	}
	fileServer := http.FileServer(http.FS(distFS))

	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		clean := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
		if clean == "" || clean == "." || clean == "index.html" {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
			w.Header().Set("Pragma", "no-cache")
			_, _ = w.Write(apiSrv.RenderIndexHTML(indexHTML, r.URL.Path))
			return
		}
		if st, statErr := fs.Stat(distFS, clean); statErr == nil && !st.IsDir() {
			if strings.HasPrefix(clean, "assets/") {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			} else if !strings.HasSuffix(clean, ".html") {
				w.Header().Set("Cache-Control", "public, max-age=3600")
			}
			fileServer.ServeHTTP(w, r)
			return
		}
		// Never serve index.html for missing static assets (JS/CSS/images)
		if strings.HasPrefix(clean, "assets/") || strings.HasPrefix(clean, "src/") || strings.Contains(path.Base(clean), ".") {
			http.NotFound(w, r)
			return
		}
		// SPA client-side route fallback (/admin, /tools, /setup, /:username)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
		w.Header().Set("Pragma", "no-cache")
		_, _ = w.Write(apiSrv.RenderIndexHTML(indexHTML, r.URL.Path))
	})

	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()
	go store.StartMaintenanceLoop(ctx, cfg.BackupRetentionCount)
	go apiSrv.StartDropCleanupLoop(ctx)

	var servers []*http.Server
	errCh := make(chan error, 2)

	securedMux := withSecurityHeaders(mux)

	if cfg.HTTPAddr != "" {
		var httpHandler http.Handler = securedMux
		if cfg.HTTPRedirectHTTPS && cfg.HTTPSAddr != "" {
			httpHandler = buildHTTPSRedirectHandler(securedMux, cfg.HTTPSAddr)
		}
		httpSrv := &http.Server{
			Addr:              cfg.HTTPAddr,
			Handler:           httpHandler,
			ReadHeaderTimeout: 10 * time.Second,
			IdleTimeout:       120 * time.Second,
			MaxHeaderBytes:    1 << 20,
		}
		servers = append(servers, httpSrv)
		go func() {
			log.Printf("[nav] production HTTP server listening on %s (redirect_https=%v)", cfg.HTTPAddr, cfg.HTTPRedirectHTTPS && cfg.HTTPSAddr != "")
			if err := httpSrv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
				errCh <- fmt.Errorf("HTTP server error (%s): %w", cfg.HTTPAddr, err)
			}
		}()
	} else {
		log.Printf("[nav] HTTP listener disabled (NAV_HTTP_PORT=off)")
	}

	if cfg.HTTPSAddr != "" && certMgr != nil {
		httpsSrv := &http.Server{
			Addr:              cfg.HTTPSAddr,
			Handler:           securedMux,
			ReadHeaderTimeout: 10 * time.Second,
			IdleTimeout:       120 * time.Second,
			MaxHeaderBytes:    1 << 20,
			TLSConfig: &tls.Config{
				MinVersion:     tls.VersionTLS12,
				GetCertificate: certMgr.GetCertificate,
			},
		}
		servers = append(servers, httpsSrv)
		go func() {
			log.Printf("[nav] production HTTPS server listening on %s (source=%s, cert=%s)", cfg.HTTPSAddr, certMgr.Source(), certMgr.CertPath())
			if err := httpsSrv.ListenAndServeTLS("", ""); err != nil && err != http.ErrServerClosed {
				errCh <- fmt.Errorf("HTTPS server error (%s): %w", cfg.HTTPSAddr, err)
			}
		}()
	} else {
		log.Printf("[nav] HTTPS listener disabled (NAV_HTTPS_PORT=off)")
	}

	select {
	case <-ctx.Done():
	case srvErr := <-errCh:
		log.Printf("[nav] fatal listener error: %v", srvErr)
		cancel()
	}

	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer shutdownCancel()
	for _, s := range servers {
		_ = s.Shutdown(shutdownCtx)
	}
}
