//go:build sim

package server

import (
	"log"
	"net/http"
	"os"

	"nav/internal/config"
)

// simBuild is a compile-time constant. Production binaries carry no code that
// can open a plaintext listener or relax the framing policy.
const simBuild = true

// simHTTP serves the whole application over plain HTTP for local previews.
// It requires BOTH the sim build tag and NAV_SIM=1 plus an explicit address,
// so a production binary can never expose it even if variables leak.
func simHTTP(cfg config.Config, h http.Handler) {
	if !cfg.Sim {
		return
	}
	addr := os.Getenv("NAV_SIM_HTTP_ADDR")
	if addr == "" {
		return
	}
	go func() {
		log.Printf("[SIM] plaintext debug UI on http://%s (simulation build only)", addr)
		if err := http.ListenAndServe(addr, h); err != nil {
			log.Printf("[SIM] http listener stopped: %v", err)
		}
	}()
}
