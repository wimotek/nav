package main

import (
	"context"
	"crypto/tls"
	"embed"
	"encoding/json"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/wimotek/nav/internal/config"
	"github.com/wimotek/nav/internal/db"
	"github.com/wimotek/nav/internal/probe"
	"github.com/wimotek/nav/internal/tlsutil"
)

//go:embed all:web/dist
var embeddedWebFS embed.FS

func main() {
	cfg := config.Load()
	if err := os.MkdirAll(cfg.DataDir, 0o750); err != nil {
		log.Fatalf("[nav] failed to initialize data dir %s: %v", cfg.DataDir, err)
	}

	if !cfg.DisableTLS {
		certFile, keyFile, err := tlsutil.EnsureTLSCertificates(cfg.CertsDir, cfg.DataDir, cfg.TLSCommonName)
		if err != nil {
			log.Fatalf("[nav] failed to initialize TLS certificates: %v", err)
		}
		cfg.TLSCertFile = certFile
		cfg.TLSKeyFile = keyFile
	}

	store, err := db.Open(cfg)
	if err != nil {
		log.Fatalf("[nav] failed to open database (%s): %v", cfg.DBDriver, err)
	}
	defer store.Close()

	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"status":     "ok",
			"db_driver":  cfg.DBDriver,
			"cache_mode": store.CacheMode(),
			"lan_probe":  cfg.AllowLanProbe,
		})
	})

	// Enterprise Link Health Probe endpoint (authenticated via middleware in full handler set)
	mux.HandleFunc("/api/probe", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var req struct {
			URL string `json:"url"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&req); err != nil {
			http.Error(w, "invalid payload", http.StatusBadRequest)
			return
		}
		res := probe.Check(r.Context(), req.URL, cfg.AllowLanProbe)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(res)
	})

	// Multi-endpoint 4-state Health Probe endpoint
	mux.HandleFunc("/api/probe/endpoints", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var req struct {
			Endpoints []probe.EndpointCheckInput `json:"endpoints"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32768)).Decode(&req); err != nil {
			http.Error(w, "invalid payload", http.StatusBadRequest)
			return
		}
		if len(req.Endpoints) == 0 || len(req.Endpoints) > probe.MaxEndpointsPerProbe {
			http.Error(w, "endpoints count must be between 1 and 12", http.StatusBadRequest)
			return
		}
		results, agg := probe.CheckEndpoints(r.Context(), req.Endpoints, cfg.AllowLanProbe)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"results":   results,
			"aggregate": agg,
		})
	})

	// Serve embedded SPA frontend
	distFS, err := fs.Sub(embeddedWebFS, "web/dist")
	if err == nil {
		fileServer := http.FileServer(http.FS(distFS))
		mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
			clean := strings.TrimPrefix(filepath.Clean(r.URL.Path), "/")
			if clean == "" || clean == "." {
				clean = "index.html"
			}
			if _, statErr := fs.Stat(distFS, clean); statErr != nil {
				r2 := r.Clone(r.Context())
				r2.URL.Path = "/"
				fileServer.ServeHTTP(w, r2)
				return
			}
			fileServer.ServeHTTP(w, r)
		})
	}

	srv := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       90 * time.Second,
	}

	// Start background rolling backup & audit retention scheduler
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()
	go store.StartMaintenanceLoop(ctx, cfg.BackupRetentionCount)

	go func() {
		if cfg.TLSCertFile != "" && cfg.TLSKeyFile != "" {
			srv.TLSConfig = &tls.Config{MinVersion: tls.VersionTLS12}
			log.Printf("[nav] production HTTPS server listening on %s (cert=%s)", cfg.ListenAddr, cfg.TLSCertFile)
			if err := srv.ListenAndServeTLS(cfg.TLSCertFile, cfg.TLSKeyFile); err != nil && err != http.ErrServerClosed {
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
