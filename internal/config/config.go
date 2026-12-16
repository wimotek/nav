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
	RedisPassword        string
	SMTPHost             string
	SMTPPort             int
	SMTPSecure           string // tls | starttls | none
	SMTPUser             string
	SMTPPass             string
	SMTPFromEmail        string
	SMTPFromName         string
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

	smtpPort := getIntEnv("SMTP_PORT", 465)
	if smtpPort < 1 || smtpPort > 65535 {
		smtpPort = 465
	}
	smtpSecure := strings.ToLower(strings.TrimSpace(os.Getenv("SMTP_SECURE")))
	if smtpSecure != "tls" && smtpSecure != "starttls" && smtpSecure != "none" {
		if smtpPort == 465 {
			smtpSecure = "tls"
		} else if smtpPort == 25 {
			smtpSecure = "none"
		} else {
			smtpSecure = "starttls"
		}
	}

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
		RedisURL:             strings.TrimSpace(os.Getenv("NAV_REDIS_URL")),
		RedisPassword:        strings.TrimSpace(os.Getenv("NAV_REDIS_PASSWORD")),
		SMTPHost:             strings.TrimSpace(os.Getenv("SMTP_HOST")),
		SMTPPort:             smtpPort,
		SMTPSecure:           smtpSecure,
		SMTPUser:             strings.TrimSpace(os.Getenv("SMTP_USER")),
		SMTPPass:             strings.TrimSpace(os.Getenv("SMTP_PASS")),
		SMTPFromEmail:        strings.TrimSpace(os.Getenv("SMTP_FROM_EMAIL")),
		SMTPFromName:         getEnv("SMTP_FROM_NAME", "nav"),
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
