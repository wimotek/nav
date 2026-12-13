// Package setup implements the first-run wizard. Installation is locked by
// settings.installed=1; the wizard routes are disabled from that moment on.
package setup

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"nav/internal/auth"
	"nav/internal/config"
	"nav/internal/data"
	"nav/internal/model"
	"nav/internal/util"

	_ "github.com/go-sql-driver/mysql"
	"github.com/redis/go-redis/v9"
)

type Handler struct {
	cfg config.Config
	db  *data.DB
}

func New(cfg config.Config, db *data.DB) *Handler { return &Handler{cfg: cfg, db: db} }

func (h *Handler) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/setup/status", h.status)
	mux.HandleFunc("POST /api/setup/test-db", h.testDB)
	mux.HandleFunc("POST /api/setup/test-redis", h.testRedis)
	mux.HandleFunc("POST /api/setup/finish", h.finish)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func decode(r *http.Request, v any) error {
	return json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<20)).Decode(v)
}

func (h *Handler) status(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, map[string]any{
		"installed": h.db.Settings().Installed,
		"db_mode":   h.cfg.DBMode,
		"issuer":    h.db.Settings().Issuer,
	})
}

type dbRequest struct {
	Mode string `json:"mode"`
	DSN  string `json:"dsn"`
}

func (h *Handler) testDB(w http.ResponseWriter, r *http.Request) {
	var req dbRequest
	if err := decode(r, &req); err != nil {
		writeJSON(w, 400, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	if req.Mode == "mysql" {
		if strings.TrimSpace(req.DSN) == "" {
			writeJSON(w, 400, map[string]any{"ok": false, "error": "DSN is required"})
			return
		}
		db, err := sql.Open("mysql", req.DSN)
		if err == nil {
			db.SetConnMaxLifetime(5 * time.Second)
			err = db.Ping()
			_ = db.Close()
		}
		if err != nil {
			writeJSON(w, 200, map[string]any{"ok": false, "error": err.Error()})
			return
		}
	} else {
		dir := h.cfg.DataDir
		if err := os.MkdirAll(dir, 0o750); err != nil {
			writeJSON(w, 200, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		probe := filepath.Join(dir, ".write-probe")
		if err := os.WriteFile(probe, []byte("ok"), 0o600); err != nil {
			writeJSON(w, 200, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		_ = os.Remove(probe)
	}
	writeJSON(w, 200, map[string]any{"ok": true})
}

type redisRequest struct {
	Addr     string `json:"addr"`
	Password string `json:"password"`
	DB       int    `json:"db"`
}

func (h *Handler) testRedis(w http.ResponseWriter, r *http.Request) {
	var req redisRequest
	if err := decode(r, &req); err != nil {
		writeJSON(w, 400, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	if strings.TrimSpace(req.Addr) == "" {
		writeJSON(w, 200, map[string]any{"ok": true, "skipped": true})
		return
	}
	c := redis.NewClient(&redis.Options{Addr: req.Addr, Password: req.Password, DB: req.DB, DialTimeout: 2 * time.Second})
	defer c.Close()
	if err := c.Ping(r.Context()).Err(); err != nil {
		writeJSON(w, 200, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true})
}

type finishRequest struct {
	DBMode        string `json:"db_mode"`
	MySQLDSN      string `json:"mysql_dsn"`
	RedisAddr     string `json:"redis_addr"`
	RedisPassword string `json:"redis_password"`
	RedisDB       int    `json:"redis_db"`
	Issuer        string `json:"issuer"`
	SiteName      string `json:"site_name"`
	AllowRegister bool   `json:"allow_register"`
	DefaultPublic *bool  `json:"default_public"`
	TurnstileSite string `json:"turnstile_site_key"`
	TurnstileSec  string `json:"turnstile_secret"`
	Username      string `json:"username"`
	Email         string `json:"email"`
	Password      string `json:"password"`
	Locale        string `json:"locale"`
}

func (h *Handler) finish(w http.ResponseWriter, r *http.Request) {
	if h.db.Settings().Installed {
		writeJSON(w, 409, map[string]any{"error": "already installed"})
		return
	}
	var req finishRequest
	if err := decode(r, &req); err != nil {
		writeJSON(w, 400, map[string]any{"error": err.Error()})
		return
	}
	if strings.TrimSpace(req.Username) == "" || strings.TrimSpace(req.Email) == "" || len(req.Password) < 8 {
		writeJSON(w, 400, map[string]any{"error": "username, email and password (min 8 chars) are required"})
		return
	}
	if req.DBMode == "" {
		req.DBMode = "sqlite"
	}
	defaultPublic := true
	if req.DefaultPublic != nil {
		defaultPublic = *req.DefaultPublic
	}
	if req.DBMode == "mysql" {
		db, err := sql.Open("mysql", req.MySQLDSN)
		if err != nil {
			writeJSON(w, 400, map[string]any{"error": err.Error()})
			return
		}
		err = db.Ping()
		_ = db.Close()
		if err != nil {
			writeJSON(w, 400, map[string]any{"error": "MySQL connection failed: " + err.Error()})
			return
		}
	}
	hash, err := auth.HashPassword(req.Password)
	if err != nil {
		writeJSON(w, 500, map[string]any{"error": err.Error()})
		return
	}
	u := model.User{
		Username: req.Username, Email: req.Email, Role: "owner", Level: "pro", Status: "active",
		Template: "grid", Locale: req.Locale, Theme: "system",
	}
	if u.Locale == "" {
		u.Locale = "zh-CN"
	}
	if err := h.db.CreateUser(&u, hash); err != nil {
		writeJSON(w, 409, map[string]any{"error": "admin account: " + err.Error()})
		return
	}
	set := map[string]string{
		"installed":          "1",
		"installed_at":       fmt.Sprint(util.Now()),
		"db_mode":            req.DBMode,
		"issuer":             req.Issuer,
		"site_name":          req.SiteName,
		"allow_register":     boolInt(req.AllowRegister),
		"default_public":     boolInt(defaultPublic),
		"turnstile_site_key": req.TurnstileSite,
		"turnstile_secret":   req.TurnstileSec,
		"signature_key":      util.Random(32),
		"oauth_allow_signup": "1",
	}
	for k, v := range set {
		if err := h.db.SetSetting(k, v); err != nil {
			writeJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
	}
	// Persist the chosen backend for the next process start (entrypoint sources it).
	env := fmt.Sprintf("NAV_DB_MODE=%s\nNAV_MYSQL_DSN=%s\nNAV_REDIS_ADDR=%s\nNAV_REDIS_PASSWORD=%s\nNAV_REDIS_DB=%d\nNAV_ISSUER=%s\n",
		req.DBMode, req.MySQLDSN, req.RedisAddr, req.RedisPassword, req.RedisDB, req.Issuer)
	if err := os.WriteFile(filepath.Join(h.cfg.DataDir, "nav.env"), []byte(env), 0o600); err != nil {
		writeJSON(w, 500, map[string]any{"error": err.Error()})
		return
	}
	_ = h.db.SeedTasks([]model.Task{
		{Name: "链接有效性检查", Kind: "health-check", Cron: "0 */6 * * *", Enabled: true},
		{Name: "图标与元数据更新", Kind: "meta-refresh", Cron: "20 3 * * *", Enabled: true},
		{Name: "评分自动维护", Kind: "auto-rate", Cron: "10 4 * * *", Enabled: true},
		{Name: "审计与点击滚动清理", Kind: "cleanup", Cron: "30 3 * * *", Enabled: true},
		{Name: "数据库备份", Kind: "backup", Cron: "0 4 * * *", Enabled: true},
	})
	_ = h.db.Audit(u.Username, "setup.complete", req.DBMode, "", util.ClientIP(r))
	restart := req.DBMode != h.cfg.DBMode || req.RedisAddr != h.cfg.RedisAddr
	writeJSON(w, 200, map[string]any{"ok": true, "restart_required": restart})
}

func boolInt(b bool) string {
	if b {
		return "1"
	}
	return "0"
}
