//go:build !sim

package server

import (
	"net/http"

	"nav/internal/config"
)

const simBuild = false

// No plaintext debug listener exists in a production binary.
func simHTTP(config.Config, http.Handler) {}
