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

	certFile, keyFile := resolveTLSPair(certsDir, filepath.Join(dataDir, "certs"))
	retention, _ := strconv.Atoi(getEnv("NAV_BACKUP_RETENTION", "7"))
	if retention < 1 {
		retention = 7
	}

	return Config{
		ListenAddr:           getEnv("NAV_LISTEN_ADDR", ":8443"),
		DataDir:              dataDir,
		CertsDir:             certsDir,
		TLSCertFile:          certFile,
		TLSKeyFile:           keyFile,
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

func resolveTLSPair(roCertsDir, fallbackDir string) (string, string) {
	candidates := [][2]string{
		{filepath.Join(roCertsDir, "fullchain.pem"), filepath.Join(roCertsDir, "privkey.pem")},
		{filepath.Join(roCertsDir, "fullchain"), filepath.Join(roCertsDir, "prikey")},
		{filepath.Join(fallbackDir, "fullchain.pem"), filepath.Join(fallbackDir, "privkey.pem")},
	}
	for _, pair := range candidates {
		if fileNonEmpty(pair[0]) && fileNonEmpty(pair[1]) {
			return pair[0], pair[1]
		}
	}
	return "", ""
}

func fileNonEmpty(p string) bool {
	st, err := os.Stat(p)
	return err == nil && !st.IsDir() && st.Size() > 0
}

func getEnv(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}
