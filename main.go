package main

import (
	"context"
	"crypto/tls"
	"embed"
	"io/fs"
	"log"
	"net/http"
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

func main() {
	cfg := config.Load()

	// Step 1 (while root, if container started as root): ensure /data exists and is owned by PUID:PGID.
	if err := sysutil.EnsureDirOwnership(cfg.DataDir, cfg.PUID, cfg.PGID); err != nil {
		log.Fatalf("[nav] failed to initialize data dir %s: %v", cfg.DataDir, err)
	}

	// Step 2 (while root, if container started as root): load mounted TLS certs (e.g. Baota root:root 0600)
	// directly into memory, or generate/reuse fallback self-signed cert inside <DataDir>/certs.
	var certMgr *tlsutil.CertManager
	if !cfg.DisableTLS {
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
			w.Header().Set("Cache-Control", "no-cache")
			_, _ = w.Write(indexHTML)
			return
		}
		if st, statErr := fs.Stat(distFS, clean); statErr == nil && !st.IsDir() {
			if strings.HasPrefix(clean, "assets/") {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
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
		w.Header().Set("Cache-Control", "no-cache")
		_, _ = w.Write(indexHTML)
	})

	srv := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       90 * time.Second,
	}

	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()
	go store.StartMaintenanceLoop(ctx, cfg.BackupRetentionCount)
	go apiSrv.StartDropCleanupLoop(ctx)

	go func() {
		if certMgr != nil {
			srv.TLSConfig = &tls.Config{
				MinVersion:     tls.VersionTLS12,
				GetCertificate: certMgr.GetCertificate,
			}
			log.Printf("[nav] production HTTPS server listening on %s (source=%s, cert=%s)", cfg.ListenAddr, certMgr.Source(), certMgr.CertPath())
			if err := srv.ListenAndServeTLS("", ""); err != nil && err != http.ErrServerClosed {
				log.Fatalf("[nav] HTTPS server error: %v", err)
			}
			return
		}
		log.Printf("[nav] production HTTP server listening on %s", cfg.ListenAddr)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("[nav] HTTP server error: %v", err)
		}
	}()

	<-ctx.Done()
	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer shutdownCancel()
	_ = srv.Shutdown(shutdownCtx)
}
