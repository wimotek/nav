package api

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"math/big"
	"mime"
	"net"
	"net/http"
	"net/smtp"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
)

const (
	emailVerifyTTLMs           = 30 * 60 * 1000 // 30 minutes
	emailVerifyResendCooldownS = 60
)

type SMTPConfig struct {
	Enabled    bool
	Host       string
	Port       int
	Secure     string // "tls" | "starttls" | "none"
	User       string
	Pass       string
	PassSource string // "db" | "env" | "none"
	FromEmail  string
	FromName   string
	Ready      bool
}

type RedisConfig struct {
	Driver         string // "sql" | "redis"
	Host           string
	Port           int
	DB             int
	Username       string
	Password       string
	PasswordSource string // "db" | "env" | "none"
	TLS            bool
	KeyPrefix      string
	DefaultTTL     int
	MaskedURL      string
}

type RedisTestResult struct {
	OK        bool   `json:"ok"`
	LatencyMs int64  `json:"latencyMs"`
	Message   string `json:"message"`
	Fallback  string `json:"fallback"`
}

func (s *Server) getEncryptedSettingFromKV(kv map[string]string, settingKey, envFallback string) (string, string) {
	if enc := kv[settingKey]; enc != "" {
		if dec := decryptOAuthSecret(enc, s.oauthEncKey); dec != "" {
			return dec, "db"
		}
	}
	if envVal := strings.TrimSpace(envFallback); envVal != "" {
		return envVal, "env"
	}
	return "", "none"
}

func (s *Server) getEncryptedSetting(settingKey, envFallback string) (string, string) {
	return s.getEncryptedSettingFromKV(s.loadSettingsKV(), settingKey, envFallback)
}

func (s *Server) setEncryptedSetting(settingKey, plaintext string) error {
	clean := strings.TrimSpace(plaintext)
	if clean == "" {
		err := s.store.WithWriteLock(func() error {
			_, e := s.store.SQL.Exec("DELETE FROM site_settings WHERE `key` = ?", settingKey)
			return e
		})
		if err == nil {
			s.invalidateSettingsCache()
		}
		return err
	}
	enc, err := encryptOAuthSecret(clean, s.oauthEncKey)
	if err != nil {
		return err
	}
	return s.setSettingKV(map[string]string{settingKey: enc})
}

func normalizeSMTPSecure(raw string, port int) string {
	v := strings.ToLower(strings.TrimSpace(raw))
	if v == "tls" || v == "starttls" || v == "none" {
		return v
	}
	if port == 465 {
		return "tls"
	}
	if port == 25 {
		return "none"
	}
	return "starttls"
}

func clampPort(port, fallback int) int {
	if port < 1 || port > 65535 {
		return fallback
	}
	return port
}

func clampRedisDB(dbIdx int) int {
	if dbIdx < 0 {
		return 0
	}
	if dbIdx > 15 {
		return 15
	}
	return dbIdx
}

func clampRedisTTL(ttl int) int {
	if ttl < 10 {
		return 300
	}
	if ttl > 86400*30 {
		return 86400 * 30
	}
	return ttl
}

func sanitizeEmailHeader(raw string) string {
	return strings.TrimSpace(strings.NewReplacer("\r", "", "\n", "").Replace(raw))
}

func isValidEmailAddress(raw string) bool {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > 254 || strings.ContainsAny(trimmed, " \t\r\n") {
		return false
	}
	at := strings.Index(trimmed, "@")
	if at <= 0 || at >= len(trimmed)-1 {
		return false
	}
	domain := trimmed[at+1:]
	return strings.Contains(domain, ".") && !strings.HasPrefix(domain, ".") && !strings.HasSuffix(domain, ".")
}

func parseRedisURLParts(rawURL string) (host string, port int, dbIdx int, username string, password string, useTLS bool, ok bool) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return "", 6379, 0, "", "", false, false
	}
	if !strings.Contains(trimmed, "://") {
		trimmed = "redis://" + trimmed
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return "", 6379, 0, "", "", false, false
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "redis" && scheme != "rediss" {
		return "", 6379, 0, "", "", false, false
	}
	host = strings.TrimSpace(u.Hostname())
	if host == "" {
		return "", 6379, 0, "", "", false, false
	}
	port = 6379
	if pStr := u.Port(); pStr != "" {
		if p, err := strconv.Atoi(pStr); err == nil {
			port = clampPort(p, 6379)
		}
	}
	dbIdx = 0
	seg := strings.Split(strings.TrimLeft(u.Path, "/"), "/")[0]
	if seg != "" {
		if d, err := strconv.Atoi(seg); err == nil {
			dbIdx = clampRedisDB(d)
		}
	}
	if u.User != nil {
		username = u.User.Username()
		if pw, hasPw := u.User.Password(); hasPw && pw != "***" {
			password = pw
		}
	}
	useTLS = scheme == "rediss"
	return host, port, dbIdx, username, password, useTLS, true
}

func buildMaskedRedisURL(host string, port, dbIdx int, username string, hasPassword, useTLS bool) string {
	cleanHost := strings.TrimSpace(host)
	if cleanHost == "" {
		return ""
	}
	scheme := "redis"
	if useTLS {
		scheme = "rediss"
	}
	auth := ""
	if strings.TrimSpace(username) != "" && hasPassword {
		auth = url.QueryEscape(strings.TrimSpace(username)) + ":***@"
	} else if hasPassword {
		auth = ":***@"
	} else if strings.TrimSpace(username) != "" {
		auth = url.QueryEscape(strings.TrimSpace(username)) + "@"
	}
	hostPart := cleanHost
	if strings.Contains(cleanHost, ":") && !strings.HasPrefix(cleanHost, "[") {
		hostPart = "[" + cleanHost + "]"
	}
	return fmt.Sprintf("%s://%s%s:%d/%d", scheme, auth, hostPart, clampPort(port, 6379), clampRedisDB(dbIdx))
}

func (s *Server) getEffectiveSMTPConfigFromKV(kv map[string]string) SMTPConfig {
	getStr := func(k, def string) string {
		if v, ok := kv[k]; ok && strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
		return strings.TrimSpace(def)
	}
	getInt := func(k string, def int) int {
		if v, ok := kv[k]; ok {
			if n, err := strconv.Atoi(strings.TrimSpace(v)); err == nil {
				return n
			}
		}
		return def
	}
	getBool := func(k string, def bool) bool {
		if v, ok := kv[k]; ok {
			return v == "true" || v == "1"
		}
		return def
	}

	host := getStr("smtp_host", s.cfg.SMTPHost)
	port := clampPort(getInt("smtp_port", s.cfg.SMTPPort), 465)
	secure := normalizeSMTPSecure(getStr("smtp_secure", s.cfg.SMTPSecure), port)
	user := getStr("smtp_user", s.cfg.SMTPUser)
	pass, passSource := s.getEncryptedSettingFromKV(kv, "smtp_pass_enc", s.cfg.SMTPPass)
	fromEmail := getStr("smtp_from_email", s.cfg.SMTPFromEmail)
	if fromEmail == "" && isValidEmailAddress(user) {
		fromEmail = user
	}
	fromName := getStr("smtp_from_name", s.cfg.SMTPFromName)
	if fromName == "" {
		fromName = getStr("site_name", "nav")
	}
	defaultEnabled := s.cfg.SMTPHost != ""
	enabled := getBool("smtp_enabled", defaultEnabled)
	ready := enabled && host != "" && port > 0 && isValidEmailAddress(fromEmail)

	return SMTPConfig{
		Enabled:    enabled,
		Host:       host,
		Port:       port,
		Secure:     secure,
		User:       user,
		Pass:       pass,
		PassSource: passSource,
		FromEmail:  fromEmail,
		FromName:   fromName,
		Ready:      ready,
	}
}

func (s *Server) getEffectiveRedisConfigFromKV(kv map[string]string) RedisConfig {
	envHost, envPort, envDB, envUser, envPass, envTLS, _ := parseRedisURLParts(s.cfg.RedisURL)
	if envPass == "" {
		envPass = s.cfg.RedisPassword
	}
	kvURLHost, kvURLPort, kvURLDB, kvURLUser, kvURLPass, kvURLTLS, hasKVURL := parseRedisURLParts(kv["redis_url"])

	host := strings.TrimSpace(kv["redis_host"])
	if host == "" && hasKVURL {
		host = kvURLHost
	}
	if host == "" {
		host = envHost
	}

	port := envPort
	if hasKVURL {
		port = kvURLPort
	}
	if rawPort, ok := kv["redis_port"]; ok && strings.TrimSpace(rawPort) != "" {
		if n, err := strconv.Atoi(strings.TrimSpace(rawPort)); err == nil {
			port = clampPort(n, 6379)
		}
	}

	dbIdx := envDB
	if hasKVURL {
		dbIdx = kvURLDB
	}
	if rawDB, ok := kv["redis_db"]; ok && strings.TrimSpace(rawDB) != "" {
		if n, err := strconv.Atoi(strings.TrimSpace(rawDB)); err == nil {
			dbIdx = clampRedisDB(n)
		}
	}

	username := strings.TrimSpace(kv["redis_username"])
	if username == "" && hasKVURL {
		username = kvURLUser
	}
	if username == "" {
		username = envUser
	}

	useTLS := envTLS
	if hasKVURL {
		useTLS = kvURLTLS
	}
	if rawTLS, ok := kv["redis_tls"]; ok {
		useTLS = rawTLS == "true" || rawTLS == "1"
	}

	passFallback := envPass
	if passFallback == "" && kvURLPass != "" {
		passFallback = kvURLPass
	}
	password, passSource := s.getEncryptedSettingFromKV(kv, "redis_password_enc", passFallback)

	keyPrefix := strings.TrimSpace(kv["redis_key_prefix"])
	if keyPrefix == "" {
		keyPrefix = "nav:"
	}

	defaultTTL := 300
	if rawTTL, ok := kv["redis_default_ttl"]; ok && strings.TrimSpace(rawTTL) != "" {
		if n, err := strconv.Atoi(strings.TrimSpace(rawTTL)); err == nil {
			defaultTTL = clampRedisTTL(n)
		}
	}

	driver := "sql"
	if rawDriver, ok := kv["cache_driver"]; ok {
		if strings.EqualFold(strings.TrimSpace(rawDriver), "redis") {
			driver = "redis"
		}
	} else if s.store.CacheMode() == "redis" || host != "" {
		driver = "redis"
	}

	return RedisConfig{
		Driver:         driver,
		Host:           host,
		Port:           clampPort(port, 6379),
		DB:             clampRedisDB(dbIdx),
		Username:       username,
		Password:       password,
		PasswordSource: passSource,
		TLS:            useTLS,
		KeyPrefix:      keyPrefix,
		DefaultTTL:     defaultTTL,
		MaskedURL:      buildMaskedRedisURL(host, port, dbIdx, username, password != "", useTLS),
	}
}

func buildRedisOptions(cfg RedisConfig) *redis.Options {
	opt := &redis.Options{
		Addr:         net.JoinHostPort(strings.TrimSpace(cfg.Host), strconv.Itoa(clampPort(cfg.Port, 6379))),
		Username:     strings.TrimSpace(cfg.Username),
		Password:     cfg.Password,
		DB:           clampRedisDB(cfg.DB),
		DialTimeout:  3 * time.Second,
		ReadTimeout:  2 * time.Second,
		WriteTimeout: 2 * time.Second,
	}
	if cfg.TLS {
		opt.TLSConfig = &tls.Config{
			MinVersion: tls.VersionTLS12,
			ServerName: strings.TrimSpace(cfg.Host),
		}
	}
	return opt
}

func testRedisConnectivity(ctx context.Context, cfg RedisConfig) RedisTestResult {
	fallbackMsg := "若 Redis 不可用，系统将自动无缝回退到本地 SQL Cache 表"
	if strings.TrimSpace(cfg.Host) == "" {
		return RedisTestResult{
			OK:        false,
			LatencyMs: 0,
			Message:   "请先填写 Redis 主机地址（如 127.0.0.1 或 redis.internal）",
			Fallback:  fallbackMsg,
		}
	}

	rc := redis.NewClient(buildRedisOptions(cfg))
	defer func() { _ = rc.Close() }()

	pingCtx, cancel := context.WithTimeout(ctx, 3500*time.Millisecond)
	defer cancel()

	start := time.Now()
	pong, err := rc.Ping(pingCtx).Result()
	latency := time.Since(start).Milliseconds()
	if err != nil {
		return RedisTestResult{
			OK:        false,
			LatencyMs: latency,
			Message:   fmt.Sprintf("Redis 连接失败：%v", err),
			Fallback:  fallbackMsg,
		}
	}
	return RedisTestResult{
		OK:        true,
		LatencyMs: latency,
		Message:   fmt.Sprintf("Redis 连通性正常 (%s · DB %d · %dms)", pong, clampRedisDB(cfg.DB), latency),
		Fallback:  fallbackMsg,
	}
}

func (s *Server) syncStoreRedisClient(ctx context.Context, cfg RedisConfig) {
	if cfg.Driver != "redis" || strings.TrimSpace(cfg.Host) == "" {
		s.store.SetRedisClient(nil)
		return
	}
	rc := redis.NewClient(buildRedisOptions(cfg))
	pingCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	err := rc.Ping(pingCtx).Err()
	cancel()
	if err != nil {
		_ = rc.Close()
		s.store.SetRedisClient(nil)
		return
	}
	s.store.SetRedisClient(rc)
}

func validateSMTPConfig(cfg SMTPConfig) error {
	if strings.TrimSpace(cfg.Host) == "" {
		return errors.New("请先填写 SMTP 服务器地址 (smtp_host)")
	}
	if cfg.Port < 1 || cfg.Port > 65535 {
		return errors.New("SMTP 端口必须在 1-65535 之间")
	}
	if !isValidEmailAddress(cfg.FromEmail) {
		return errors.New("请填写有效的发件人邮箱地址 (smtp_from_email)")
	}
	return nil
}

func sendSMTPEmail(ctx context.Context, cfg SMTPConfig, toEmail, subject, textBody, htmlBody string) error {
	if err := validateSMTPConfig(cfg); err != nil {
		return err
	}
	cleanTo := sanitizeEmailHeader(toEmail)
	if !isValidEmailAddress(cleanTo) {
		return errors.New("收件人邮箱格式无效")
	}

	host := strings.TrimSpace(cfg.Host)
	addr := net.JoinHostPort(host, strconv.Itoa(cfg.Port))
	dialer := &net.Dialer{Timeout: 8 * time.Second}

	var conn net.Conn
	var err error
	if cfg.Secure == "tls" {
		tlsDialer := &tls.Dialer{
			NetDialer: dialer,
			Config:    &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12},
		}
		conn, err = tlsDialer.DialContext(ctx, "tcp", addr)
	} else {
		conn, err = dialer.DialContext(ctx, "tcp", addr)
	}
	if err != nil {
		return fmt.Errorf("连接 SMTP 服务器失败: %w", err)
	}
	_ = conn.SetDeadline(time.Now().Add(15 * time.Second))

	client, err := smtp.NewClient(conn, host)
	if err != nil {
		_ = conn.Close()
		return fmt.Errorf("SMTP 握手失败: %w", err)
	}
	defer func() {
		_ = client.Quit()
	}()

	if cfg.Secure == "starttls" {
		if ok, _ := client.Extension("STARTTLS"); ok {
			if err := client.StartTLS(&tls.Config{ServerName: host, MinVersion: tls.VersionTLS12}); err != nil {
				return fmt.Errorf("STARTTLS 升级失败: %w", err)
			}
		}
	}

	if strings.TrimSpace(cfg.User) != "" {
		auth := smtp.PlainAuth("", strings.TrimSpace(cfg.User), cfg.Pass, host)
		if err := client.Auth(auth); err != nil {
			return fmt.Errorf("SMTP 身份认证失败: %w", err)
		}
	}

	fromEmail := sanitizeEmailHeader(cfg.FromEmail)
	fromName := sanitizeEmailHeader(cfg.FromName)
	if fromName == "" {
		fromName = "nav"
	}
	encodedFromName := mime.BEncoding.Encode("utf-8", fromName)
	encodedSubject := mime.BEncoding.Encode("utf-8", sanitizeEmailHeader(subject))
	boundary := "nav-mime-" + randomHex(12)

	var msg strings.Builder
	msg.WriteString(fmt.Sprintf("From: %s <%s>\r\n", encodedFromName, fromEmail))
	msg.WriteString(fmt.Sprintf("To: <%s>\r\n", cleanTo))
	msg.WriteString(fmt.Sprintf("Subject: %s\r\n", encodedSubject))
	msg.WriteString(fmt.Sprintf("Date: %s\r\n", time.Now().UTC().Format(time.RFC1123Z)))
	msg.WriteString("MIME-Version: 1.0\r\n")
	msg.WriteString(fmt.Sprintf("Content-Type: multipart/alternative; boundary=%q\r\n", boundary))
	msg.WriteString("\r\n")
	msg.WriteString(fmt.Sprintf("--%s\r\n", boundary))
	msg.WriteString("Content-Type: text/plain; charset=UTF-8\r\n")
	msg.WriteString("Content-Transfer-Encoding: 8bit\r\n\r\n")
	msg.WriteString(textBody)
	msg.WriteString("\r\n")
	msg.WriteString(fmt.Sprintf("--%s\r\n", boundary))
	msg.WriteString("Content-Type: text/html; charset=UTF-8\r\n")
	msg.WriteString("Content-Transfer-Encoding: 8bit\r\n\r\n")
	msg.WriteString(htmlBody)
	msg.WriteString("\r\n")
	msg.WriteString(fmt.Sprintf("--%s--\r\n", boundary))

	if err := client.Mail(fromEmail); err != nil {
		return fmt.Errorf("SMTP MAIL FROM 失败: %w", err)
	}
	if err := client.Rcpt(cleanTo); err != nil {
		return fmt.Errorf("SMTP RCPT TO 失败: %w", err)
	}
	wc, err := client.Data()
	if err != nil {
		return fmt.Errorf("SMTP DATA 失败: %w", err)
	}
	if _, err := wc.Write([]byte(msg.String())); err != nil {
		_ = wc.Close()
		return fmt.Errorf("SMTP 写入邮件正文失败: %w", err)
	}
	if err := wc.Close(); err != nil {
		return fmt.Errorf("SMTP 提交邮件失败: %w", err)
	}
	return nil
}

func sendSMTPTestEmail(ctx context.Context, cfg SMTPConfig, toEmail, siteName string) error {
	cleanSite := sanitizeEmailHeader(siteName)
	if cleanSite == "" {
		cleanSite = "nav"
	}
	subject := fmt.Sprintf("[%s] SMTP 邮件服务连通性测试", cleanSite)
	nowStr := nowISO()
	textBody := fmt.Sprintf(
		"您好，\n\n这是一封来自 %s 管理后台的 SMTP 连通性测试邮件。\n发送时间：%s\n服务器：%s:%d (%s)\n\n收到此邮件说明您的 SMTP 邮件服务已配置正确。",
		cleanSite, nowStr, cfg.Host, cfg.Port, strings.ToUpper(cfg.Secure),
	)
	htmlBody := fmt.Sprintf(
		`<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#0f172a;background:#f8fafc;border-radius:12px;border:1px solid #e2e8f0">`+
			`<h2 style="margin:0 0 12px;font-size:18px;color:#0f172a">%s · SMTP 测试成功</h2>`+
			`<p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#334155">这是一封来自管理后台的 SMTP 连通性测试邮件。收到此邮件说明您的邮件发送配置工作正常。</p>`+
			`<p style="margin:0;font-size:12px;color:#64748b">服务器：%s:%d (%s) · 时间：%s</p>`+
			`</div>`,
		html.EscapeString(cleanSite), html.EscapeString(cfg.Host), cfg.Port, html.EscapeString(strings.ToUpper(cfg.Secure)), html.EscapeString(nowStr),
	)
	return sendSMTPEmail(ctx, cfg, toEmail, subject, textBody, htmlBody)
}

func sendRegistrationVerificationEmail(ctx context.Context, cfg SMTPConfig, toEmail, siteName, username, code, verifyURL string) error {
	cleanSite := sanitizeEmailHeader(siteName)
	if cleanSite == "" {
		cleanSite = "nav"
	}
	subject := fmt.Sprintf("[%s] 请验证您的注册邮箱（验证码：%s）", cleanSite, code)
	textBody := fmt.Sprintf(
		"您好 %s，\n\n欢迎注册 %s！请在 30 分钟内完成邮箱认证：\n\n6 位验证码：%s\n或直接点击验证链接：%s\n\n如果这不是您的操作，请忽略此邮件。",
		username, cleanSite, code, verifyURL,
	)
	htmlBody := fmt.Sprintf(
		`<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#0f172a;background:#f8fafc;border-radius:12px;border:1px solid #e2e8f0">`+
			`<h2 style="margin:0 0 12px;font-size:18px;color:#0f172a">验证您的 %s 账号邮箱</h2>`+
			`<p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#334155">您好 <strong>%s</strong>，感谢注册。请在 30 分钟内输入下方 6 位验证码，或点击按钮完成邮箱认证：</p>`+
			`<div style="margin:0 0 18px;padding:14px 18px;text-align:center;font-size:28px;font-weight:700;letter-spacing:6px;font-family:monospace;background:#ffffff;border:1px solid #cbd5e1;border-radius:10px;color:#1d4ed8">%s</div>`+
			`<p style="margin:0 0 16px;text-align:center"><a href="%s" style="display:inline-block;padding:10px 22px;background:#2563eb;color:#ffffff;text-decoration:none;border-radius:8px;font-size:14px;font-weight:600">立即验证并登录</a></p>`+
			`<p style="margin:0;font-size:12px;color:#64748b">如果按钮无法点击，请复制链接到浏览器打开：%s</p>`+
			`</div>`,
		html.EscapeString(cleanSite), html.EscapeString(username), html.EscapeString(code),
		html.EscapeString(verifyURL), html.EscapeString(verifyURL),
	)
	return sendSMTPEmail(ctx, cfg, toEmail, subject, textBody, htmlBody)
}

func generateSixDigitCode() string {
	n, err := rand.Int(rand.Reader, big.NewInt(900000))
	if err != nil {
		return "100000"
	}
	return fmt.Sprintf("%06d", 100000+n.Int64())
}

func (s *Server) createEmailVerificationToken(userID int64, email string) (rawToken string, code string, err error) {
	rawToken = randomHex(24)
	code = generateSixDigitCode()
	tokenHash := sha256Hex(rawToken)
	codeHash := sha256Hex(strings.ToLower(strings.TrimSpace(email)) + ":" + code)
	expiresAt := time.Now().UnixMilli() + emailVerifyTTLMs
	now := nowISO()

	err = s.store.WithWriteLock(func() error {
		_, _ = s.store.SQL.Exec(`DELETE FROM email_verification_tokens WHERE user_id = ? AND consumed_at IS NULL`, userID)
		_, e := s.store.SQL.Exec(
			`INSERT INTO email_verification_tokens (user_id, email, token_hash, code_hash, expires_at, created_at)
			 VALUES (?, ?, ?, ?, ?, ?)`,
			userID, strings.ToLower(strings.TrimSpace(email)), tokenHash, codeHash, expiresAt, now,
		)
		return e
	})
	return rawToken, code, err
}

func (s *Server) getEmailVerifyCooldownRemaining(userID int64) int {
	var createdStr string
	err := s.store.SQL.QueryRow(
		`SELECT created_at FROM email_verification_tokens WHERE user_id = ? ORDER BY id DESC LIMIT 1`,
		userID,
	).Scan(&createdStr)
	if err != nil || createdStr == "" {
		return 0
	}
	ts, parseErr := time.Parse(time.RFC3339, createdStr)
	if parseErr != nil {
		return 0
	}
	elapsed := int(time.Since(ts).Seconds())
	if elapsed < emailVerifyResendCooldownS {
		rem := emailVerifyResendCooldownS - elapsed
		if rem > 0 {
			return rem
		}
	}
	return 0
}

func (s *Server) consumeEmailVerification(email, code, token string) (int64, error) {
	nowMs := time.Now().UnixMilli()
	var rowID, userID int64
	var expiresAt int64
	var consumedAt sql.NullString
	var err error

	cleanTok := strings.TrimSpace(token)
	cleanCode := strings.TrimSpace(code)
	cleanEmail := strings.ToLower(strings.TrimSpace(email))

	if cleanTok != "" {
		err = s.store.SQL.QueryRow(
			`SELECT id, user_id, expires_at, consumed_at FROM email_verification_tokens WHERE token_hash = ? LIMIT 1`,
			sha256Hex(cleanTok),
		).Scan(&rowID, &userID, &expiresAt, &consumedAt)
	} else if cleanEmail != "" && cleanCode != "" {
		err = s.store.SQL.QueryRow(
			`SELECT id, user_id, expires_at, consumed_at FROM email_verification_tokens WHERE email = ? AND code_hash = ? ORDER BY id DESC LIMIT 1`,
			cleanEmail, sha256Hex(cleanEmail+":"+cleanCode),
		).Scan(&rowID, &userID, &expiresAt, &consumedAt)
	} else {
		return 0, errors.New("请提供有效的邮箱验证码或验证链接令牌")
	}

	if err != nil {
		return 0, errors.New("验证码或验证链接无效，请检查后重试")
	}
	if consumedAt.Valid && consumedAt.String != "" {
		return 0, errors.New("该验证链接或验证码已使用")
	}
	if expiresAt <= nowMs {
		return 0, errors.New("验证码或验证链接已过期，请重新发送验证邮件")
	}

	now := nowISO()
	if err := s.store.WithWriteLock(func() error {
		if _, e := s.store.SQL.Exec(`UPDATE email_verification_tokens SET consumed_at = ? WHERE id = ?`, now, rowID); e != nil {
			return e
		}
		if _, e := s.store.SQL.Exec(`UPDATE users SET email_verified = 1, email_verified_at = ?, updated_at = ? WHERE id = ?`, now, now, userID); e != nil {
			return e
		}
		return nil
	}); err != nil {
		return 0, errors.New("邮箱验证状态写入失败")
	}
	return userID, nil
}

// ============================================================
// Forgot Password / Reset Password (Anti-Spam Protected)
// ============================================================

const (
	passwordResetTTLMs          = 15 * 60 * 1000 // 15 minutes
	genericForgotPasswordPrompt = "如果该邮箱已注册，我们已向其发送 6 位重置验证码与重置链接，请在 15 分钟内查收邮箱"
)

var sixDigitCodeRe = regexp.MustCompile(`^[0-9]{6}$`)

func (s *Server) verifyTurnstileToken(ctx context.Context, token, ip string) bool {
	settings := s.getSiteSettings()
	kv := s.loadSettingsKV()
	secret, _ := s.getEncryptedSettingFromKV(kv, "turnstile_secret_key_enc", s.cfg.TurnstileSecretKey)
	if !settings.TurnstileEnabled || secret == "" {
		return true
	}
	cleanTok := strings.TrimSpace(token)
	if cleanTok == "" {
		return false
	}
	form := url.Values{}
	form.Set("secret", secret)
	form.Set("response", cleanTok)
	if ip != "" {
		form.Set("remoteip", ip)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://challenges.cloudflare.com/turnstile/v0/siteverify", strings.NewReader(form.Encode()))
	if err != nil {
		return false
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	client := s.httpClient
	if client == nil {
		client = &http.Client{Timeout: 8 * time.Second}
	}
	resp, err := client.Do(req)
	if err != nil {
		return false
	}
	defer func() { _ = resp.Body.Close() }()
	var out struct {
		Success bool `json:"success"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return false
	}
	return out.Success
}

func (s *Server) checkResetRateLimit(key string, maxCount int, windowMs int64, record bool) (bool, int) {
	now := time.Now().UnixMilli()
	cutoff := now - windowMs
	s.resetRateMu.Lock()
	defer s.resetRateMu.Unlock()

	if s.resetRateBuckets == nil {
		s.resetRateBuckets = make(map[string][]int64)
	}
	raw := s.resetRateBuckets[key]
	kept := raw[:0]
	for _, ts := range raw {
		if ts > cutoff {
			kept = append(kept, ts)
		}
	}
	if len(kept) >= maxCount {
		s.resetRateBuckets[key] = kept
		retrySec := int((kept[0] + windowMs - now + 999) / 1000)
		if retrySec < 1 {
			retrySec = 1
		}
		return false, retrySec
	}
	if record {
		kept = append(kept, now)
		s.resetRateBuckets[key] = kept
		if len(s.resetRateBuckets) > 2000 {
			for k, list := range s.resetRateBuckets {
				fresh := list[:0]
				for _, ts := range list {
					if ts > cutoff {
						fresh = append(fresh, ts)
					}
				}
				if len(fresh) == 0 {
					delete(s.resetRateBuckets, k)
				} else {
					s.resetRateBuckets[k] = fresh
				}
			}
		}
	} else {
		s.resetRateBuckets[key] = kept
	}
	return true, 0
}

func (s *Server) clearResetRateLimit(key string) {
	s.resetRateMu.Lock()
	delete(s.resetRateBuckets, key)
	s.resetRateMu.Unlock()
}

func sendPasswordResetEmail(ctx context.Context, cfg SMTPConfig, toEmail, siteName, username, code, resetURL string, expiresMinutes int) error {
	cleanSite := sanitizeEmailHeader(siteName)
	if cleanSite == "" {
		cleanSite = "nav"
	}
	if expiresMinutes <= 0 {
		expiresMinutes = 15
	}
	subject := fmt.Sprintf("[%s] 重置您的登录密码（验证码：%s）", cleanSite, code)
	textBody := fmt.Sprintf(
		"您好 %s，\n\n我们收到了您的 %s 账号密码重置请求。请在 %d 分钟内使用以下 6 位验证码或点击链接重置密码：\n\n6 位验证码：%s\n或打开重置链接：%s\n\n如果这不是您的操作，请忽略此邮件，您的账号密码不会被修改。",
		username, cleanSite, expiresMinutes, code, resetURL,
	)
	htmlBody := fmt.Sprintf(
		`<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#0f172a;background:#f8fafc;border-radius:12px;border:1px solid #e2e8f0">`+
			`<h2 style="margin:0 0 12px;font-size:18px;color:#0f172a">重置您的 %s 登录密码</h2>`+
			`<p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#334155">您好 <strong>%s</strong>，我们收到了密码重置请求。请在 %d 分钟内输入下方 6 位验证码，或点击按钮直接设置新密码：</p>`+
			`<div style="margin:0 0 18px;padding:14px 18px;text-align:center;font-size:28px;font-weight:700;letter-spacing:6px;font-family:monospace;background:#ffffff;border:1px solid #cbd5e1;border-radius:10px;color:#1d4ed8">%s</div>`+
			`<p style="margin:0 0 16px;text-align:center"><a href="%s" style="display:inline-block;padding:10px 22px;background:#2563eb;color:#ffffff;text-decoration:none;border-radius:8px;font-size:14px;font-weight:600">立即重置密码</a></p>`+
			`<p style="margin:0 0 8px;font-size:12px;color:#64748b">如果按钮无法点击，请复制链接到浏览器打开：%s</p>`+
			`<p style="margin:0;font-size:12px;color:#94a3b8">如非本人操作请忽略本邮件，原有密码不会发生变更。</p>`+
			`</div>`,
		html.EscapeString(cleanSite), html.EscapeString(username), expiresMinutes,
		html.EscapeString(code), html.EscapeString(resetURL), html.EscapeString(resetURL),
	)
	return sendSMTPEmail(ctx, cfg, toEmail, subject, textBody, htmlBody)
}

func (s *Server) handleForgotPassword(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	ip := clientIP(r)
	var req struct {
		Email          string `json:"email"`
		TurnstileToken string `json:"turnstile_token"`
	}
	if err := decodeJSON(r, &req, 16384); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON payload")
		return
	}

	if !s.verifyTurnstileToken(r.Context(), req.TurnstileToken, ip) {
		writeErr(w, http.StatusBadRequest, "Cloudflare Turnstile 人机验证失败，请重新完成验证")
		return
	}

	cleanEmail := strings.ToLower(strings.TrimSpace(req.Email))
	if !isValidEmailAddress(cleanEmail) {
		writeErr(w, http.StatusBadRequest, "请输入有效的邮箱地址")
		return
	}

	if ok, retry := s.checkResetRateLimit("forgot:ip:"+ip, 5, 15*60*1000, true); !ok {
		writeJSON(w, http.StatusTooManyRequests, map[string]any{
			"retry_after_seconds": retry,
			"error":               fmt.Sprintf("请求过于频繁，请在 %d 秒后重试", retry),
		})
		return
	}
	if ok, retry := s.checkResetRateLimit("forgot:email-cd:"+cleanEmail, 1, 60*1000, true); !ok {
		writeJSON(w, http.StatusTooManyRequests, map[string]any{
			"retry_after_seconds": retry,
			"error":               fmt.Sprintf("发送过于频繁，请在 %d 秒后重试", retry),
		})
		return
	}
	if ok, retry := s.checkResetRateLimit("forgot:email:"+cleanEmail, 3, 15*60*1000, true); !ok {
		writeJSON(w, http.StatusTooManyRequests, map[string]any{
			"retry_after_seconds": retry,
			"error":               fmt.Sprintf("该邮箱请求次数已达上限，请在 %d 秒后重试", retry),
		})
		return
	}

	kv := s.loadSettingsKV()
	smtpCfg := s.getEffectiveSMTPConfigFromKV(kv)
	if !smtpCfg.Ready {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{
			"code":  "smtp_not_configured",
			"error": "站点尚未启用并配置 SMTP 邮件服务，请联系管理员重置密码",
		})
		return
	}

	// Non-enumeration: identical response whether account exists or is inactive
	row := s.store.SQL.QueryRow(
		`SELECT `+userSelectCols+` FROM users WHERE LOWER(email) = ? LIMIT 1`,
		cleanEmail,
	)
	u, err := s.scanUser(row)
	if err != nil || u == nil || !u.IsActive {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":                  true,
			"expires_in_seconds":  900,
			"retry_after_seconds": 60,
			"message":             genericForgotPasswordPrompt,
		})
		return
	}

	rawToken := randomHex(24)
	code := generateSixDigitCode()
	tokenHash := sha256Hex(rawToken)
	codeHash := sha256Hex(cleanEmail + ":" + code)
	expiresAt := time.Now().UnixMilli() + passwordResetTTLMs
	now := nowISO()

	if err := s.store.WithWriteLock(func() error {
		_, _ = s.store.SQL.Exec(`UPDATE password_reset_tokens SET consumed_at = ? WHERE user_id = ? AND consumed_at IS NULL`, now, u.ID)
		_, e := s.store.SQL.Exec(
			`INSERT INTO password_reset_tokens (user_id, email, token_hash, code_hash, expires_at, ip, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`,
			u.ID, cleanEmail, tokenHash, codeHash, expiresAt, ip, now,
		)
		return e
	}); err != nil {
		writeErr(w, http.StatusInternalServerError, "生成密码重置令牌失败")
		return
	}

	settings := s.getSiteSettings()
	baseURL := strings.TrimRight(settings.IssuerURL, "/")
	if baseURL == "" {
		scheme := "https"
		if !isHTTPSRequest(r) {
			scheme = "http"
		}
		baseURL = scheme + "://" + r.Host
	}
	resetURL := baseURL + "/?reset_password=" + url.QueryEscape(rawToken)

	if sendErr := sendPasswordResetEmail(r.Context(), smtpCfg, cleanEmail, settings.SiteName, u.Username, code, resetURL, 15); sendErr != nil {
		_ = s.store.WithWriteLock(func() error {
			_, e := s.store.SQL.Exec(`UPDATE password_reset_tokens SET consumed_at = ? WHERE token_hash = ?`, now, tokenHash)
			return e
		})
		writeErr(w, http.StatusBadGateway, "重置邮件发送失败："+sendErr.Error())
		return
	}

	s.writeAudit(&u.ID, u.Username, "auth.password_reset_requested", "user", fmt.Sprintf("%d", u.ID),
		fmt.Sprintf("申请找回密码，已发送重置验证码 (%s)", cleanEmail), ip)

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                  true,
		"expires_in_seconds":  900,
		"retry_after_seconds": 60,
		"message":             genericForgotPasswordPrompt,
	})
}

func (s *Server) handleResetPassword(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	ip := clientIP(r)
	var req struct {
		Email       string `json:"email"`
		Code        string `json:"code"`
		Token       string `json:"token"`
		NewPassword string `json:"new_password"`
	}
	if err := decodeJSON(r, &req, 16384); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON payload")
		return
	}

	if ok, retry := s.checkResetRateLimit("reset:ip:"+ip, 10, 15*60*1000, true); !ok {
		writeJSON(w, http.StatusTooManyRequests, map[string]any{
			"retry_after_seconds": retry,
			"error":               fmt.Sprintf("尝试次数过多，请在 %d 秒后重试", retry),
		})
		return
	}

	cleanToken := strings.TrimSpace(req.Token)
	cleanEmail := strings.ToLower(strings.TrimSpace(req.Email))
	cleanCode := strings.TrimSpace(req.Code)
	if len(req.NewPassword) < 6 {
		writeErr(w, http.StatusBadRequest, "新密码长度至少为 6 位")
		return
	}

	failKey := "reset:fail:tok:" + ip
	if cleanEmail != "" {
		failKey = "reset:fail:" + cleanEmail
	}
	if ok, retry := s.checkResetRateLimit(failKey, 5, 15*60*1000, false); !ok {
		writeJSON(w, http.StatusTooManyRequests, map[string]any{
			"retry_after_seconds": retry,
			"error":               fmt.Sprintf("验证码错误次数过多，已暂时锁定，请在 %d 秒后重试", retry),
		})
		return
	}

	var rowID, userID int64
	var recEmail string
	var expiresAt int64
	var consumedAt sql.NullString
	var err error

	if cleanToken != "" {
		err = s.store.SQL.QueryRow(
			`SELECT id, user_id, email, expires_at, consumed_at
			 FROM password_reset_tokens
			 WHERE token_hash = ?
			 ORDER BY id DESC LIMIT 1`,
			sha256Hex(cleanToken),
		).Scan(&rowID, &userID, &recEmail, &expiresAt, &consumedAt)
	} else if cleanEmail != "" && sixDigitCodeRe.MatchString(cleanCode) {
		err = s.store.SQL.QueryRow(
			`SELECT id, user_id, email, expires_at, consumed_at
			 FROM password_reset_tokens
			 WHERE email = ? AND code_hash = ?
			 ORDER BY id DESC LIMIT 1`,
			cleanEmail, sha256Hex(cleanEmail+":"+cleanCode),
		).Scan(&rowID, &userID, &recEmail, &expiresAt, &consumedAt)
	} else {
		writeErr(w, http.StatusBadRequest, "请提供有效的邮箱与 6 位验证码，或点击邮件中的重置链接")
		return
	}

	if err != nil || (consumedAt.Valid && consumedAt.String != "") {
		_, _ = s.checkResetRateLimit(failKey, 5, 15*60*1000, true)
		writeErr(w, http.StatusBadRequest, "重置验证码或链接无效，请核对或重新获取")
		return
	}
	if expiresAt < time.Now().UnixMilli() {
		writeErr(w, http.StatusBadRequest, "重置验证码或链接已过期，请重新获取")
		return
	}

	u, uErr := s.getUserByID(userID)
	if uErr != nil || u == nil || !u.IsActive {
		writeErr(w, http.StatusBadRequest, "对应账号不可用，请联系管理员")
		return
	}

	passHash, hErr := hashPassword(req.NewPassword)
	if hErr != nil {
		writeErr(w, http.StatusInternalServerError, "密码加密失败")
		return
	}
	now := nowISO()
	if err := s.store.WithWriteLock(func() error {
		if _, e := s.store.SQL.Exec(`UPDATE password_reset_tokens SET consumed_at = ? WHERE user_id = ? AND consumed_at IS NULL`, now, u.ID); e != nil {
			return e
		}
		if _, e := s.store.SQL.Exec(`UPDATE users SET password_hash = ?, has_local_password = 1, updated_at = ? WHERE id = ?`, passHash, now, u.ID); e != nil {
			return e
		}
		// Revoke all existing sessions after password reset
		_, _ = s.store.SQL.Exec(`DELETE FROM sessions WHERE user_id = ?`, u.ID)
		return nil
	}); err != nil {
		writeErr(w, http.StatusInternalServerError, "密码重置写入失败")
		return
	}

	http.SetCookie(w, s.sessionCookie(r, "", false, 0))
	s.writeAudit(&u.ID, u.Username, "auth.password_reset_completed", "user", fmt.Sprintf("%d", u.ID),
		fmt.Sprintf("通过邮箱验证重置密码并注销全部旧会话 (%s)", recEmail), ip)

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"message": "密码已重置成功，旧登录会话已全部注销，请使用新密码登录",
	})
}

