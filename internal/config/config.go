package config

import (
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

type Config struct {
	ListenAddr           string
	HTTPAddr             string
	HTTPSAddr            string
	HTTPRedirectHTTPS    bool
	BindHost             string
	ListenConfigErr      error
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

func isPortDisabled(raw string) bool {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "0", "off", "false", "disabled", "disable", "none", "close", "closed", "-1":
		return true
	default:
		return false
	}
}

func normalizeListenAddr(raw string, bindHost string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if isPortDisabled(trimmed) {
		return "", nil
	}

	host := strings.TrimSpace(bindHost)
	portStr := trimmed

	if strings.HasPrefix(trimmed, ":") {
		portStr = strings.TrimPrefix(trimmed, ":")
	} else if strings.Contains(trimmed, ":") {
		h, p, err := net.SplitHostPort(trimmed)
		if err != nil {
			return "", fmt.Errorf("invalid listen address %q: %w", raw, err)
		}
		host = strings.TrimSpace(h)
		portStr = strings.TrimSpace(p)
	}

	if isPortDisabled(portStr) {
		return "", nil
	}
	portNum, err := strconv.Atoi(portStr)
	if err != nil || portNum < 1 || portNum > 65535 {
		return "", fmt.Errorf("invalid port %q (expected 1-65535 or off/0 to disable)", raw)
	}
	return net.JoinHostPort(host, strconv.Itoa(portNum)), nil
}

// ResolveListenAddrs resolves customizable and independently closable HTTP/HTTPS
// listen addresses while remaining backward-compatible with NAV_LISTEN_ADDR and NAV_DISABLE_TLS.
func ResolveListenAddrs(lookup func(string) (string, bool)) (httpAddr string, httpsAddr string, err error) {
	bindHost := ""
	if v, ok := lookup("NAV_BIND_HOST"); ok {
		bindHost = strings.TrimSpace(v)
	}

	rawHTTP, hasHTTP := lookup("NAV_HTTP_PORT")
	rawHTTPS, hasHTTPS := lookup("NAV_HTTPS_PORT")
	rawLegacy, hasLegacy := lookup("NAV_LISTEN_ADDR")
	rawDisableTLS, _ := lookup("NAV_DISABLE_TLS")
	legacyDisableTLS := strings.EqualFold(strings.TrimSpace(rawDisableTLS), "true")

	if hasHTTP || hasHTTPS {
		if hasHTTP {
			httpAddr, err = normalizeListenAddr(rawHTTP, bindHost)
			if err != nil {
				return "", "", fmt.Errorf("NAV_HTTP_PORT: %w", err)
			}
		} else {
			httpAddr, err = normalizeListenAddr("8080", bindHost)
			if err != nil {
				return "", "", fmt.Errorf("NAV_HTTP_PORT: %w", err)
			}
		}

		if hasHTTPS {
			httpsAddr, err = normalizeListenAddr(rawHTTPS, bindHost)
			if err != nil {
				return "", "", fmt.Errorf("NAV_HTTPS_PORT: %w", err)
			}
		} else if !legacyDisableTLS {
			httpsAddr, err = normalizeListenAddr("8443", bindHost)
			if err != nil {
				return "", "", fmt.Errorf("NAV_HTTPS_PORT: %w", err)
			}
		}
	} else if legacyDisableTLS {
		target := "8080"
		if hasLegacy && strings.TrimSpace(rawLegacy) != "" {
			target = rawLegacy
		}
		httpAddr, err = normalizeListenAddr(target, bindHost)
		if err != nil {
			return "", "", fmt.Errorf("NAV_LISTEN_ADDR: %w", err)
		}
		httpsAddr = ""
	} else if hasLegacy && strings.TrimSpace(rawLegacy) != "" {
		httpsAddr, err = normalizeListenAddr(rawLegacy, bindHost)
		if err != nil {
			return "", "", fmt.Errorf("NAV_LISTEN_ADDR: %w", err)
		}
		httpAddr = ""
	} else {
		httpAddr, err = normalizeListenAddr("8080", bindHost)
		if err != nil {
			return "", "", err
		}
		httpsAddr, err = normalizeListenAddr("8443", bindHost)
		if err != nil {
			return "", "", err
		}
	}

	if httpAddr == "" && httpsAddr == "" {
		return "", "", fmt.Errorf("both HTTP and HTTPS ports are disabled; enable at least one of NAV_HTTP_PORT or NAV_HTTPS_PORT")
	}
	if httpAddr != "" && httpsAddr != "" && httpAddr == httpsAddr {
		return "", "", fmt.Errorf("NAV_HTTP_PORT and NAV_HTTPS_PORT cannot use the same address (%s)", httpAddr)
	}
	return httpAddr, httpsAddr, nil
}

// HealthcheckTargetURL builds the loopback /healthz probe URL for whichever port is active.
func (c Config) HealthcheckTargetURL() (string, error) {
	scheme := "http"
	addr := c.HTTPAddr
	if addr == "" {
		scheme = "https"
		addr = c.HTTPSAddr
	}
	if addr == "" {
		return "", fmt.Errorf("no enabled listen address for healthcheck")
	}
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return "", err
	}
	if host == "" || host == "0.0.0.0" || host == "::" {
		host = "127.0.0.1"
	}
	return fmt.Sprintf("%s://%s/healthz", scheme, net.JoinHostPort(host, port)), nil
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

	httpAddr, httpsAddr, listenErr := ResolveListenAddrs(os.LookupEnv)
	primaryAddr := httpsAddr
	if primaryAddr == "" {
		primaryAddr = httpAddr
	}
	defaultIssuer := "https://localhost:8443"
	if httpsAddr == "" && httpAddr != "" {
		if _, p, err := net.SplitHostPort(httpAddr); err == nil && p != "" {
			defaultIssuer = "http://localhost:" + p
		} else {
			defaultIssuer = "http://localhost:8080"
		}
	} else if httpsAddr != "" {
		if _, p, err := net.SplitHostPort(httpsAddr); err == nil && p != "" {
			defaultIssuer = "https://localhost:" + p
		}
	}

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
		ListenAddr:           primaryAddr,
		HTTPAddr:             httpAddr,
		HTTPSAddr:            httpsAddr,
		HTTPRedirectHTTPS:    strings.EqualFold(strings.TrimSpace(os.Getenv("NAV_HTTP_REDIRECT_HTTPS")), "true"),
		BindHost:             strings.TrimSpace(os.Getenv("NAV_BIND_HOST")),
		ListenConfigErr:      listenErr,
		DataDir:              dataDir,
		CertsDir:             certsDir,
		TLSCommonName:        getEnv("NAV_TLS_CN", "nav.local"),
		DisableTLS:           httpsAddr == "",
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
		IssuerURL:            strings.TrimRight(getEnv("APP_URL", defaultIssuer), "/"),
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
