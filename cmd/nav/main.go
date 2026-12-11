package main

import (
	"context"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"nav/internal/auth"
	"nav/internal/cache"
	"nav/internal/config"
	"nav/internal/data"
	"nav/internal/geo"
	"nav/internal/sched"
	"nav/internal/server"
)

func main() {
	log.SetFlags(log.LstdFlags | log.LUTC)
	if dataDir := os.Getenv("NAV_DATA_DIR"); dataDir != "" {
		config.ApplyFile(filepath.Join(dataDir, "nav.env"))
	} else {
		config.ApplyFile("/data/nav.env")
	}
	cfg := config.Load()
	if err := os.MkdirAll(cfg.DataDir, 0o750); err != nil {
		log.Fatalf("create data dir: %v", err)
	}

	db, err := data.Open(cfg)
	if err != nil {
		log.Fatalf("database: %v", err)
	}
	defer db.Close()

	// Environment values bootstrap the four SSO parameters once. Admin settings
	// remain the source of truth afterwards, so secrets are never baked in.
	for k, v := range map[string]string{
		"oauth_issuer": cfg.OAuthIssuer, "oauth_client_id": cfg.OAuthClientID,
		"oauth_client_secret": cfg.OAuthClientSecret, "oauth_redirect_uri": cfg.OAuthRedirectURI,
	} {
		if v != "" && db.Setting(k) == "" {
			_ = db.SetSetting(k, v)
		}
	}
	if db.Setting("oauth_allow_signup") == "" {
		_ = db.SetSetting("oauth_allow_signup", "1")
	}

	c := cache.New(cfg, db)
	am, err := auth.New(cfg, db)
	if err != nil {
		log.Fatalf("auth: %v", err)
	}
	g := geo.New(cfg.GeoPath())
	defer g.Close()
	s := sched.New(db)
	if err := s.Start(); err != nil {
		log.Printf("scheduler: %v", err)
	}
	defer s.Stop()

	srv := server.New(cfg, db, c, am, g, s)
	errCh := make(chan error, 1)
	go func() { errCh <- srv.Run() }()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	select {
	case sig := <-stop:
		log.Printf("received %s, shutting down", sig)
	case err := <-errCh:
		if err != nil {
			log.Fatalf("server: %v", err)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	_ = ctx
}
