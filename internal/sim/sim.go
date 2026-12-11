//go:build sim

// Package sim contains debugging-only routes. This file is compiled ONLY with
// -tags sim; production binaries cannot expose these endpoints at all.
package sim

import (
	"archive/zip"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"nav/internal/auth"
	"nav/internal/config"
	"nav/internal/data"
	"nav/internal/model"
	"nav/internal/util"
)

type Deps struct {
	DB   *data.DB
	Auth *auth.Manager
	Cfg  config.Config
}

func Register(mux *http.ServeMux, d Deps) {
	if !d.Cfg.Sim {
		return // double guard: tag AND environment flag
	}
	mux.HandleFunc("GET /__sim/", panelHandler(d))
	mux.HandleFunc("GET /__sim/login", func(w http.ResponseWriter, r *http.Request) {
		name := r.URL.Query().Get("user")
		var u model.User
		var err error
		if name == "" {
			users, e := d.DB.ListUsers()
			if e != nil || len(users) == 0 {
				http.Error(w, "no users; run setup first", 500)
				return
			}
			u = users[0]
			for _, candidate := range users {
				if candidate.Role == "owner" {
					u = candidate
					break
				}
			}
		} else {
			u, err = d.DB.UserByUsername(name)
			if err != nil {
				http.Error(w, "unknown user", 404)
				return
			}
		}
		if err := d.Auth.Login(w, r, u); err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		http.Redirect(w, r, "/", 302)
	})
	mux.HandleFunc("POST /__sim/seed", func(w http.ResponseWriter, r *http.Request) {
		if _, err := d.DB.UserByUsername("admin"); err != nil {
			users, _ := d.DB.ListUsers()
			if len(users) == 0 {
				http.Error(w, "no users", 500)
				return
			}
		}
		g := model.Group{UserID: 0, Name: "示例分组", Sort: 1, Icon: "★"}
		if err := d.DB.CreateGroup(&g); err == nil {
			for _, item := range []struct{ url, title string }{
				{"https://github.com", "GitHub"},
				{"https://www.example.com", "Example"},
				{"https://cloudflare.com", "Cloudflare"},
			} {
				b := model.Bookmark{UserID: 0, URL: item.url, Title: item.title, IsPublic: true, GroupIDs: []int64{g.ID}, Metadata: "{}"}
				_ = d.DB.CreateBookmark(&b)
			}
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"ok":true,"seeded":3}`)
	})
	mux.HandleFunc("GET /__sim/download", func(w http.ResponseWriter, r *http.Request) {
		root := os.Getenv("NAV_SOURCE_DIR")
		if root == "" {
			root = "."
		}
		abs, _ := filepath.Abs(root)
		w.Header().Set("Content-Type", "application/zip")
		w.Header().Set("Content-Disposition", `attachment; filename="nav-source.zip"`)
		zw := zip.NewWriter(w)
		_ = filepath.WalkDir(abs, func(path string, entry os.DirEntry, err error) error {
			if err != nil || entry.IsDir() {
				return nil
			}
			rel, e := filepath.Rel(abs, path)
			if e != nil {
				return nil
			}
			lower := strings.ToLower(filepath.ToSlash(rel))
			// Never ship build artefacts, live databases, keys or simulation
			// state in the source bundle; only source and configuration files.
			for _, skip := range []string{
				"node_modules/", ".git/", "bin/", ".data/", ".simdata/",
				"backups/", "certs/", "web/dist/", "oidc.key",
			} {
				if strings.Contains(lower, skip) {
					return nil
				}
			}
			for _, ext := range []string{".db", ".zip", ".exe", ".mmdb", ".env", ".log"} {
				if strings.HasSuffix(lower, ext) {
					return nil
				}
			}
			f, e := os.Open(path)
			if e != nil {
				return nil
			}
			defer f.Close()
			out, e := zw.Create(filepath.ToSlash(rel))
			if e != nil {
				return nil
			}
			_, _ = io.Copy(out, f)
			return nil
		})
		_ = zw.Close()
	})
	mux.HandleFunc("GET /__sim/info", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"sim":true,"source_dir":%s,"installed":%t,"time":%d}`,
			util.JSON(os.Getenv("NAV_SOURCE_DIR")), d.DB.Settings().Installed, util.Now())
	})
}
