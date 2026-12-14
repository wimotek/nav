package config

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

type Config struct {
	ListenAddr           string
	DataDir              string
	CertsDir             string
	TLSCommonName        string
	DisableTLS           bool
	TLSCertFile          string
	TLSKeyFile           string
	DBDriver             string // sqlite3 | mysql
	DBDSN                string
	RedisURL             string
	IssuerURL            string
	AllowLanProbe        bool
	BackupRetentionCount int
	WimotekIssuer        string
	WimotekClientID      string
	WimotekClientSecret  string
	TurnstileSiteKey     string
	TurnstileSecretKey   string
}

func Load() Config {
	dataDir := getEnv("NAV_DATA_DIR", "/data")
	certsDir := getEnv("NAV_CERTS_DIR", "/certs")

	retention, _ := strconv.Atoi(getEnv("NAV_BACKUP_RETENTION", "7"))
	if retention < 1 {
		retention = 7
	}

	return Config{
		ListenAddr:           getEnv("NAV_LISTEN_ADDR", ":8443"),
		DataDir:              dataDir,
		CertsDir:             certsDir,
		TLSCommonName:        getEnv("NAV_TLS_CN", "nav.local"),
		DisableTLS:           strings.EqualFold(os.Getenv("NAV_DISABLE_TLS"), "true"),
		DBDriver:             strings.ToLower(getEnv("NAV_DB_DRIVER", "sqlite3")),
		DBDSN:                getEnv("NAV_DB_DSN", filepath.Join(dataDir, "nav.db")),
		RedisURL:             os.Getenv("NAV_REDIS_URL"),
		IssuerURL:            strings.TrimRight(getEnv("APP_URL", "https://localhost:8443"), "/"),
		AllowLanProbe:        strings.EqualFold(os.Getenv("NAV_ALLOW_LAN_PROBE"), "true"),
		BackupRetentionCount: retention,
		WimotekIssuer:        strings.TrimRight(getEnv("WIMOTEK_ISSUER", "https://auth.wimotek.com"), "/"),
		WimotekClientID:      os.Getenv("WIMOTEK_CLIENT_ID"),
		WimotekClientSecret:  os.Getenv("WIMOTEK_CLIENT_SECRET"),
		TurnstileSiteKey:     os.Getenv("TURNSTILE_SITE_KEY"),
		TurnstileSecretKey:   os.Getenv("TURNSTILE_SECRET_KEY"),
	}
}

func getEnv(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}
