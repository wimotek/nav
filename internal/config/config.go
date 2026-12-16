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
	PUID                 int
	PGID                 int
	KeepRoot             bool
	DBDriver             string // sqlite3 | mysql
	DBDSN                string
	RedisURL             string
	IssuerURL            string
	AllowLanProbe        bool
	BackupRetentionCount int
	WimotekIssuer        string
	WimotekClientID      string
	WimotekClientSecret  string
	OAuthRedirectURI     string
	OAuthEncryptionKey   string
	TurnstileSiteKey     string
	TurnstileSecretKey   string
	GeminiAPIKey         string
}

func Load() Config {
	dataDir := getEnv("NAV_DATA_DIR", "/data")
	certsDir := getEnv("NAV_CERTS_DIR", "/certs")

	retention, _ := strconv.Atoi(getEnv("NAV_BACKUP_RETENTION", "7"))
	if retention < 1 {
		retention = 7
	}

	puid := getIntEnv("PUID", 1000)
	pgid := getIntEnv("PGID", 1000)

	oauthIssuer := getEnv("OAUTH_ISSUER", getEnv("WIMOTEK_ISSUER", "https://auth.wimotek.com"))
	oauthClientID := getEnv("OAUTH_CLIENT_ID", strings.TrimSpace(os.Getenv("WIMOTEK_CLIENT_ID")))
	oauthClientSecret := getEnv("OAUTH_CLIENT_SECRET", strings.TrimSpace(os.Getenv("WIMOTEK_CLIENT_SECRET")))

	return Config{
		ListenAddr:           getEnv("NAV_LISTEN_ADDR", ":8443"),
		DataDir:              dataDir,
		CertsDir:             certsDir,
		TLSCommonName:        getEnv("NAV_TLS_CN", "nav.local"),
		DisableTLS:           strings.EqualFold(os.Getenv("NAV_DISABLE_TLS"), "true"),
		TLSCertFile:          strings.TrimSpace(os.Getenv("NAV_TLS_CERT_FILE")),
		TLSKeyFile:           strings.TrimSpace(os.Getenv("NAV_TLS_KEY_FILE")),
		PUID:                 puid,
		PGID:                 pgid,
		KeepRoot:             strings.EqualFold(os.Getenv("NAV_KEEP_ROOT"), "true"),
		DBDriver:             strings.ToLower(getEnv("NAV_DB_DRIVER", "sqlite3")),
		DBDSN:                getEnv("NAV_DB_DSN", filepath.Join(dataDir, "nav.db")),
		RedisURL:             os.Getenv("NAV_REDIS_URL"),
		IssuerURL:            strings.TrimRight(getEnv("APP_URL", "https://localhost:8443"), "/"),
		AllowLanProbe:        strings.EqualFold(os.Getenv("NAV_ALLOW_LAN_PROBE"), "true"),
		BackupRetentionCount: retention,
		WimotekIssuer:        strings.TrimRight(oauthIssuer, "/"),
		WimotekClientID:      oauthClientID,
		WimotekClientSecret:  oauthClientSecret,
		OAuthRedirectURI:     strings.TrimRight(strings.TrimSpace(os.Getenv("OAUTH_REDIRECT_URI")), "/"),
		OAuthEncryptionKey:   strings.TrimSpace(os.Getenv("OAUTH_ENCRYPTION_KEY")),
		TurnstileSiteKey:     os.Getenv("TURNSTILE_SITE_KEY"),
		TurnstileSecretKey:   os.Getenv("TURNSTILE_SECRET_KEY"),
		GeminiAPIKey:         strings.TrimSpace(os.Getenv("GEMINI_API_KEY")),
	}
}

func getEnv(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func getIntEnv(key string, fallback int) int {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < 0 {
		return fallback
	}
	return n
}
