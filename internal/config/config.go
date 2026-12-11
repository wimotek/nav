// Package config loads runtime configuration from environment variables.
// Production keeps its state only in /data and /certs; nothing is baked into the binary.
package config

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

type Config struct {
	Addr            string
	HTTPAddr        string
	DataDir         string
	CertDir         string
	Issuer          string
	DBMode          string // sqlite | mysql
	MySQLDSN        string
	RedisAddr       string
	RedisPassword   string
	RedisDB         int
	LogLevel        string
	Sim             bool
	TurnstileSecret string
	MaxFreeUsers    int
	BackupKeep      int
	AuditRetention  int // days
	ClickRetention  int // days
	AllowLANProbe   bool
	MySQLDumpPath   string

	// Optional bootstrap values for unified SSO; persisted into settings once,
	// then editable in the admin console.
	OAuthIssuer       string
	OAuthClientID     string
	OAuthClientSecret string
	OAuthRedirectURI  string
}

func get(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func getInt(key string, fallback int) int {
	v, err := strconv.Atoi(strings.TrimSpace(os.Getenv(key)))
	if err != nil {
		return fallback
	}
	return v
}

func getBool(key string, fallback bool) bool {
	v := strings.TrimSpace(strings.ToLower(os.Getenv(key)))
	if v == "" {
		return fallback
	}
	return v == "1" || v == "true" || v == "yes" || v == "on"
}

// ApplyFile loads KEY=VALUE pairs written by the setup wizard without
// overriding values explicitly supplied by the container environment.
func ApplyFile(path string) {
	b, err := os.ReadFile(path)
	if err != nil {
		return
	}
	for _, line := range strings.Split(string(b), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") || !strings.Contains(line, "=") {
			continue
		}
		parts := strings.SplitN(line, "=", 2)
		key, value := strings.TrimSpace(parts[0]), strings.TrimSpace(parts[1])
		if key != "" && os.Getenv(key) == "" {
			_ = os.Setenv(key, value)
		}
	}
}

func Load() Config {
	return Config{
		Addr:              get("NAV_ADDR", ":8443"),
		HTTPAddr:          get("NAV_HTTP_ADDR", ""),
		DataDir:           get("NAV_DATA_DIR", "/data"),
		CertDir:           get("NAV_CERT_DIR", "/certs"),
		Issuer:            get("NAV_ISSUER", ""),
		DBMode:            strings.ToLower(get("NAV_DB_MODE", "sqlite")),
		MySQLDSN:          get("NAV_MYSQL_DSN", ""),
		RedisAddr:         get("NAV_REDIS_ADDR", ""),
		RedisPassword:     get("NAV_REDIS_PASSWORD", ""),
		RedisDB:           getInt("NAV_REDIS_DB", 0),
		LogLevel:          get("NAV_LOG_LEVEL", "info"),
		Sim:               getBool("NAV_SIM", false),
		TurnstileSecret:   get("NAV_TURNSTILE_SECRET", ""),
		MaxFreeUsers:      getInt("NAV_MAX_FREE_USERS", 99),
		BackupKeep:        getInt("NAV_BACKUP_KEEP", 14),
		AuditRetention:    getInt("NAV_AUDIT_RETENTION_DAYS", 365),
		ClickRetention:    getInt("NAV_CLICK_RETENTION_DAYS", 180),
		AllowLANProbe:     getBool("NAV_ALLOW_LAN_PROBE", true),
		MySQLDumpPath:     get("NAV_MYSQLDUMP_PATH", ""),
		OAuthIssuer:       get("NAV_OAUTH_ISSUER", ""),
		OAuthClientID:     get("NAV_OAUTH_CLIENT_ID", ""),
		OAuthClientSecret: get("NAV_OAUTH_CLIENT_SECRET", ""),
		OAuthRedirectURI:  get("NAV_OAUTH_REDIRECT_URI", ""),
	}
}

func (c Config) DBPath() string  { return filepath.Join(c.DataDir, "nav.db") }
func (c Config) KeyPath() string { return filepath.Join(c.DataDir, "oidc.key") }
func (c Config) GeoPath() string { return filepath.Join(c.DataDir, "GeoLite2-City.mmdb") }
func (c Config) BackupDir() string {
	return filepath.Join(c.DataDir, "backups")
}
func (c Config) IconDir() string { return filepath.Join(c.DataDir, "icons") }
