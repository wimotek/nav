//go:build !sim

// Production build: the simulation namespace simply does not exist.
package sim

import (
	"net/http"

	"nav/internal/auth"
	"nav/internal/config"
	"nav/internal/data"
)

type Deps struct {
	DB   *data.DB
	Auth *auth.Manager
	Cfg  config.Config
}

func Register(_ *http.ServeMux, _ Deps) {}
