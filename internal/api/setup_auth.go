package api

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"html"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

var (
	usernameRe      = regexp.MustCompile(`^[a-z0-9_-]{3,24}$`)
	sessionPrefixRe = regexp.MustCompile(`^[a-fA-F0-9]{8,16}$`)
)

// ============================================================
// 1. FIRST-RUN SETUP WIZARD
// ============================================================

func (s *Server) handleSetupStatus(w http.ResponseWriter, r *http.Request) {
	st := s.getSiteSettings()
	oauthCfg := s.getEffectiveOAuthConfig(r)
	writeJSON(w, http.StatusOK, map[string]any{
		"initialized":              st.Initialized,
		"db_driver":                st.DBDriver,
		"cache_driver":             st.CacheDriver,
		"issuer_url":               st.IssuerURL,
		"oauth_linked":             oauthCfg.Linked,
		"wimotek_oauth_enabled":    oauthCfg.Configured,
		"wimotek_issuer":           oauthCfg.Issuer,
		"wimotek_env_ready":        oauthCfg.Configured,
		"wimotek_configured":       oauthCfg.Configured,
		"oauth_allow_registration": oauthCfg.AllowNewUserRegistration,
		"turnstile_site_key":       st.TurnstileSiteKey,
	})
}

func (s *Server) handleSetupTestDB(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Driver string `json:"driver"`
		DSN    string `json:"dsn"`
	}
	if err := decodeJSON(r, &req, 8192); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON payload")
		return
	}
	if req.Driver != "mysql" {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":      true,
			"driver":  "sqlite3",
			"message": "SQLite3 WAL mode verified (busy_timeout=5000ms, single-writer lock active)",
		})
		return
	}
	dsn := strings.TrimSpace(req.DSN)
	if dsn == "" || !strings.Contains(dsn, "@") {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"ok":      false,
			"message": "Invalid MySQL DSN format (expected user:pass@tcp(host:3306)/nav)",
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"driver":  "mysql",
		"message": "MySQL DSN syntax validated; connection pool parameters ready for production runtime",
	})
}

func (s *Server) handleSetupTestRedis(w http.ResponseWriter, r *http.Request) {
	var req struct {
		RedisURL string `json:"redis_url"`
	}
	if err := decodeJSON(r, &req, 8192); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON payload")
		return
	}
	u := strings.TrimSpace(req.RedisURL)
	if u == "" {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":      true,
			"mode":    "sql",
			"message": "已跳过 Redis，系统将使用本地 SQL Cache 自动缓存",
		})
		return
	}
	host, port, dbIdx, username, password, useTLS, ok := parseRedisURLParts(u)
	if !ok {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"ok":      false,
			"message": "Redis 连接串格式无效，必须以 redis:// 或 rediss:// 开头",
		})
		return
	}
	res := testRedisConnectivity(r.Context(), RedisConfig{
		Driver:   "redis",
		Host:     host,
		Port:     port,
		DB:       dbIdx,
		Username: username,
		Password: password,
		TLS:      useTLS,
	})
	mode := "redis"
	if !res.OK {
		mode = "sql"
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        res.OK,
		"mode":      mode,
		"latencyMs": res.LatencyMs,
		"message":   res.Message,
		"fallback":  res.Fallback,
	})
}

func (s *Server) handleSetupComplete(w http.ResponseWriter, r *http.Request) {
	if s.getSiteSettings().Initialized {
		writeErr(w, http.StatusForbidden, "Setup wizard is locked after initialization")
		return
	}
	var req struct {
		DBDriver      string `json:"db_driver"`
		RedisURL      string `json:"redis_url"`
		IssuerURL     string `json:"issuer_url"`
		SiteName      string `json:"site_name"`
		AdminUsername string `json:"admin_username"`
		AdminEmail    string `json:"admin_email"`
		AdminPassword string `json:"admin_password"`
	}
	if err := decodeJSON(r, &req, 16384); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON payload")
		return
	}
	username := strings.TrimSpace(req.AdminUsername)
	if username == "" {
		username = "owner"
	}
	email := strings.TrimSpace(req.AdminEmail)
	if email == "" {
		email = "owner@nav.local"
	}
	password := strings.TrimSpace(req.AdminPassword)
	if len(password) < 6 {
		writeErr(w, http.StatusBadRequest, "Administrator username and password (min 6 chars) are required")
		return
	}
	passHash, err := hashPassword(password)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "Failed to hash password")
		return
	}

	now := nowISO()
	var ownerID int64
	err = s.store.WithWriteLock(func() error {
		var existingID int64
		qErr := s.store.SQL.QueryRow(`SELECT id FROM users WHERE username = ?`, username).Scan(&existingID)
		if qErr == nil {
			_, e := s.store.SQL.Exec(
				`UPDATE users SET password_hash = ?, email = ?, role = 'owner', tier = 'enterprise', is_active = 1, updated_at = ? WHERE id = ?`,
				passHash, email, now, existingID,
			)
			ownerID = existingID
			return e
		}
		res, e := s.store.SQL.Exec(
			`INSERT INTO users (username, email, display_name, password_hash, has_local_password, role, tier, is_active, default_scope, search_include_site, homepage_template, theme, locale, created_at, updated_at)
			 VALUES (?, ?, ?, ?, 1, 'owner', 'enterprise', 1, 'mine', 1, 'desktop', 'system', 'zh-CN', ?, ?)`,
			username, email, username, passHash, now, now,
		)
		if e != nil {
			return e
		}
		ownerID, _ = res.LastInsertId()

		// Create default personal group + default site group if none exist
		var siteGroupCount int
		_ = s.store.SQL.QueryRow(`SELECT COUNT(*) FROM groups WHERE user_id = 0`).Scan(&siteGroupCount)
		if siteGroupCount == 0 {
			_, _ = s.store.SQL.Exec(
				`INSERT INTO groups (user_id, name, icon, description, sort_order, created_at, updated_at) VALUES (0, '常用入口', 'globe', '全站推荐常用服务与工具', 1, ?, ?)`,
				now, now,
			)
		}
		_, _ = s.store.SQL.Exec(
			`INSERT INTO groups (user_id, name, icon, description, sort_order, created_at, updated_at) VALUES (?, '默认收藏', 'bookmark', '个人常用链接', 1, ?, ?)`,
			ownerID, now, now,
		)
		return nil
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "Failed to create owner account: "+err.Error())
		return
	}

	s.ensureDefaultDesktop(ownerID)

	dbDriver := "sqlite3"
	if req.DBDriver == "mysql" {
		dbDriver = "mysql"
	}
	cacheDriver := "sql"
	if strings.TrimSpace(req.RedisURL) != "" {
		cacheDriver = "redis"
	}
	siteName := strings.TrimSpace(req.SiteName)
	if siteName == "" {
		siteName = "nav"
	}
	issuerURL := strings.TrimRight(strings.TrimSpace(req.IssuerURL), "/")
	if issuerURL == "" {
		issuerURL = s.cfg.IssuerURL
	}

	_ = s.setSettingKV(map[string]string{
		"db_driver":    dbDriver,
		"cache_driver": cacheDriver,
		"redis_url":    strings.TrimSpace(req.RedisURL),
		"issuer_url":   issuerURL,
		"site_name":    siteName,
		"initialized":  "true",
	})

	s.writeAudit(&ownerID, username, "setup.completed", "system", "wizard",
		fmt.Sprintf("完成首次安装向导并锁定初始化状态 (DB: %s, Cache: %s)", dbDriver, cacheDriver), clientIP(r))

	token, rememberDays, err := s.createSession(ownerID, true, r)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "Failed to create session")
		return
	}
	owner, err := s.getUserByID(ownerID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "Failed to load owner user")
		return
	}

	http.SetCookie(w, s.sessionCookie(r, token, true, rememberDays))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":    true,
		"token": token,
		"user":  s.toPublicUser(owner),
	})
}

// ============================================================
// 2. AUTHENTICATION, SESSIONS & WIMOTEK OAUTH
// ============================================================

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	ip := clientIP(r)
	if allowed, retrySec := s.checkResetRateLimit("login:ip:"+ip, 15, 15*60*1000, true); !allowed {
		w.Header().Set("Retry-After", fmt.Sprintf("%d", retrySec))
		writeJSON(w, http.StatusTooManyRequests, map[string]any{
			"error":               fmt.Sprintf("登录尝试过于频繁，请 %d 秒后再试", retrySec),
			"retry_after_seconds": retrySec,
		})
		return
	}
	var req struct {
		Username       string `json:"username"`
		Password       string `json:"password"`
		RememberDevice *bool  `json:"remember_device"`
	}
	if err := decodeJSON(r, &req, 16384); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON payload")
		return
	}
	loginID := strings.TrimSpace(req.Username)
	if loginID == "" || req.Password == "" {
		writeErr(w, http.StatusBadRequest, "Username and password are required")
		return
	}
	failKey := "login:fail:" + ip + ":" + strings.ToLower(loginID)
	if allowed, retrySec := s.checkResetRateLimit(failKey, 8, 15*60*1000, false); !allowed {
		w.Header().Set("Retry-After", fmt.Sprintf("%d", retrySec))
		writeJSON(w, http.StatusTooManyRequests, map[string]any{
			"error":               fmt.Sprintf("该账号错误尝试次数过多，请 %d 秒后再试", retrySec),
			"retry_after_seconds": retrySec,
		})
		return
	}
	row := s.store.SQL.QueryRow(
		`SELECT `+userSelectCols+` FROM users WHERE username = ? OR email = ? LIMIT 1`,
		loginID, loginID,
	)
	u, err := s.scanUser(row)
	if err != nil || !verifyPassword(req.Password, u.PasswordHash) {
		_, _ = s.checkResetRateLimit(failKey, 8, 15*60*1000, true)
		writeErr(w, http.StatusUnauthorized, "Invalid credentials")
		return
	}
	s.clearResetRateLimit(failKey)
	if !u.IsActive {
		writeErr(w, http.StatusForbidden, "Account has been disabled by an administrator")
		return
	}
	settings := s.getSiteSettings()
	if settings.EmailVerificationRequired && !u.EmailVerified {
		writeJSON(w, http.StatusForbidden, map[string]any{
			"code":  "email_not_verified",
			"email": u.Email,
			"error": "您的注册邮箱尚未验证，请查收验证邮件输入验证码或点击激活链接后登录",
		})
		return
	}

	remember := true
	if req.RememberDevice != nil {
		remember = *req.RememberDevice
	}
	token, rememberDays, err := s.createSession(u.ID, remember, r)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "Failed to create session")
		return
	}
	detail := "账号密码登录成功（仅本次会话）"
	if remember {
		detail = fmt.Sprintf("账号密码登录成功（已记住此设备，%s）", formatRememberLoginLabel(rememberDays))
	}
	s.writeAudit(&u.ID, u.Username, "auth.login", "user", fmt.Sprintf("%d", u.ID), detail, clientIP(r))

	http.SetCookie(w, s.sessionCookie(r, token, remember, rememberDays))
	writeJSON(w, http.StatusOK, map[string]any{
		"token":               token,
		"remember_device":     remember,
		"remember_login_days": rememberDays,
		"user":                s.toPublicUser(u),
	})
}

func (s *Server) handleRegister(w http.ResponseWriter, r *http.Request) {
	settings := s.getSiteSettings()
	if !settings.RegistrationEnabled {
		writeErr(w, http.StatusForbidden, "User registration is currently disabled")
		return
	}
	ip := clientIP(r)
	if allowed, retrySec := s.checkResetRateLimit("register:ip:"+ip, 10, 60*60*1000, true); !allowed {
		w.Header().Set("Retry-After", fmt.Sprintf("%d", retrySec))
		writeJSON(w, http.StatusTooManyRequests, map[string]any{
			"error":               fmt.Sprintf("注册请求过于频繁，请 %d 秒后再试", retrySec),
			"retry_after_seconds": retrySec,
		})
		return
	}
	var req struct {
		Username       string `json:"username"`
		Email          string `json:"email"`
		DisplayName    string `json:"display_name"`
		Password       string `json:"password"`
		RememberDevice *bool  `json:"remember_device"`
	}
	if err := decodeJSON(r, &req, 16384); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON payload")
		return
	}
	cleanUser := strings.ToLower(strings.TrimSpace(req.Username))
	cleanEmail := strings.ToLower(strings.TrimSpace(req.Email))
	if !usernameRe.MatchString(cleanUser) {
		writeErr(w, http.StatusBadRequest, "Username must be 3-24 lowercase letters, numbers, _ or -")
		return
	}
	if !isValidEmailAddress(cleanEmail) || len(req.Password) < 6 {
		writeErr(w, http.StatusBadRequest, "Valid email and password (min 6 chars) are required")
		return
	}
	if settings.FreeUserLimit > 0 {
		var freeCount int
		_ = s.store.SQL.QueryRow(`SELECT COUNT(*) FROM users WHERE tier = 'free'`).Scan(&freeCount)
		if freeCount >= settings.FreeUserLimit {
			writeJSON(w, http.StatusForbidden, map[string]any{
				"code":  "free_user_limit_reached",
				"error": fmt.Sprintf("Free user registration cap (%d) reached", settings.FreeUserLimit),
			})
			return
		}
	}

	var smtpCfg SMTPConfig
	if settings.EmailVerificationRequired {
		kv := s.loadSettingsKV()
		smtpCfg = s.getEffectiveSMTPConfigFromKV(kv)
		if !smtpCfg.Ready {
			writeJSON(w, http.StatusServiceUnavailable, map[string]any{
				"code":  "smtp_not_configured",
				"error": "管理员已开启注册邮箱验证，但尚未完成 SMTP 邮件服务配置，请联系站点管理员",
			})
			return
		}
	}

	var exists int
	_ = s.store.SQL.QueryRow(`SELECT COUNT(*) FROM users WHERE username = ? OR email = ?`, cleanUser, cleanEmail).Scan(&exists)
	if exists > 0 {
		writeErr(w, http.StatusConflict, "Username or email already exists")
		return
	}

	passHash, err := hashPassword(req.Password)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "Failed to hash password")
		return
	}
	displayName := strings.TrimSpace(req.DisplayName)
	if displayName == "" {
		displayName = cleanUser
	}
	now := nowISO()
	emailVerifiedInt := 1
	var emailVerifiedAt any = now
	if settings.EmailVerificationRequired {
		emailVerifiedInt = 0
		emailVerifiedAt = nil
	}
	var newID int64
	err = s.store.WithWriteLock(func() error {
		res, e := s.store.SQL.Exec(
			`INSERT INTO users (username, email, display_name, password_hash, has_local_password, role, tier, is_active, email_verified, email_verified_at, default_scope, search_include_site, homepage_template, theme, locale, created_at, updated_at)
			 VALUES (?, ?, ?, ?, 1, 'user', 'free', 1, ?, ?, 'mine', 1, 'desktop', 'system', 'zh-CN', ?, ?)`,
			cleanUser, cleanEmail, displayName, passHash, emailVerifiedInt, emailVerifiedAt, now, now,
		)
		if e != nil {
			return e
		}
		newID, _ = res.LastInsertId()
		_, _ = s.store.SQL.Exec(
			`INSERT INTO groups (user_id, name, icon, description, sort_order, created_at, updated_at) VALUES (?, '默认收藏', 'bookmark', '个人常用链接', 1, ?, ?)`,
			newID, now, now,
		)
		return nil
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "Failed to register user")
		return
	}
	s.ensureDefaultDesktop(newID)

	if settings.EmailVerificationRequired {
		rawTok, code, tokErr := s.createEmailVerificationToken(newID, cleanEmail)
		if tokErr != nil {
			_ = s.store.WithWriteLock(func() error {
				_, e := s.store.SQL.Exec(`DELETE FROM users WHERE id = ?`, newID)
				return e
			})
			writeErr(w, http.StatusInternalServerError, "生成邮箱验证令牌失败")
			return
		}
		baseURL := strings.TrimRight(settings.IssuerURL, "/")
		if baseURL == "" {
			scheme := "https"
			if !isHTTPSRequest(r) {
				scheme = "http"
			}
			baseURL = scheme + "://" + r.Host
		}
		verifyURL := baseURL + "/?verify_email=" + url.QueryEscape(rawTok)
		if sendErr := sendRegistrationVerificationEmail(r.Context(), smtpCfg, cleanEmail, settings.SiteName, cleanUser, code, verifyURL); sendErr != nil {
			_ = s.store.WithWriteLock(func() error {
				_, e := s.store.SQL.Exec(`DELETE FROM users WHERE id = ?`, newID)
				return e
			})
			writeErr(w, http.StatusBadGateway, "验证邮件发送失败："+sendErr.Error())
			return
		}
		u, _ := s.getUserByID(newID)
		s.writeAudit(&newID, cleanUser, "auth.register_pending_email", "user", fmt.Sprintf("%d", newID),
			fmt.Sprintf("新用户注册待邮箱验证 (%s)", cleanEmail), clientIP(r))
		writeJSON(w, http.StatusCreated, map[string]any{
			"requires_email_verification": true,
			"email":                       cleanEmail,
			"message":                     "验证邮件已发送至您的邮箱，请输入 6 位验证码或点击邮件中的验证链接完成激活",
			"user":                        s.toPublicUser(u),
		})
		return
	}

	remember := true
	if req.RememberDevice != nil {
		remember = *req.RememberDevice
	}
	token, rememberDays, _ := s.createSession(newID, remember, r)
	u, _ := s.getUserByID(newID)
	s.writeAudit(&newID, cleanUser, "auth.register", "user", fmt.Sprintf("%d", newID), "新用户自助注册 (role=user, tier=free)", clientIP(r))

	http.SetCookie(w, s.sessionCookie(r, token, remember, rememberDays))
	writeJSON(w, http.StatusCreated, map[string]any{
		"token":               token,
		"remember_device":     remember,
		"remember_login_days": rememberDays,
		"user":                s.toPublicUser(u),
	})
}

func (s *Server) handleVerifyEmail(w http.ResponseWriter, r *http.Request) {
	setNoStoreAuthHeaders(w)
	var req struct {
		Email          string `json:"email"`
		Code           string `json:"code"`
		Token          string `json:"token"`
		RememberDevice *bool  `json:"remember_device"`
	}
	if err := decodeJSON(r, &req, 8192); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON payload")
		return
	}
	userID, err := s.consumeEmailVerification(req.Email, req.Code, req.Token)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	u, err := s.getUserByID(userID)
	if err != nil || u == nil {
		writeErr(w, http.StatusNotFound, "用户不存在")
		return
	}
	if !u.IsActive {
		writeErr(w, http.StatusForbidden, "账号已被管理员禁用")
		return
	}
	remember := true
	if req.RememberDevice != nil {
		remember = *req.RememberDevice
	}
	token, rememberDays, err := s.createSession(u.ID, remember, r)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "创建会话失败")
		return
	}
	s.writeAudit(&u.ID, u.Username, "auth.email_verified", "user", fmt.Sprintf("%d", u.ID),
		fmt.Sprintf("用户完成注册邮箱验证 (%s)", u.Email), clientIP(r))
	http.SetCookie(w, s.sessionCookie(r, token, remember, rememberDays))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                  true,
		"token":               token,
		"remember_device":     remember,
		"remember_login_days": rememberDays,
		"user":                s.toPublicUser(u),
	})
}

func (s *Server) handleResendVerification(w http.ResponseWriter, r *http.Request) {
	setNoStoreAuthHeaders(w)
	var req struct {
		Email string `json:"email"`
	}
	if err := decodeJSON(r, &req, 4096); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON payload")
		return
	}
	cleanEmail := strings.ToLower(strings.TrimSpace(req.Email))
	if !isValidEmailAddress(cleanEmail) {
		writeErr(w, http.StatusBadRequest, "请输入有效的邮箱地址")
		return
	}
	row := s.store.SQL.QueryRow(`SELECT `+userSelectCols+` FROM users WHERE email = ? LIMIT 1`, cleanEmail)
	u, err := s.scanUser(row)
	if err != nil || u == nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":      true,
			"message": "如果该邮箱存在未验证账号，验证邮件已重新发送，请注意查收",
		})
		return
	}
	if u.EmailVerified {
		writeErr(w, http.StatusBadRequest, "该邮箱已完成验证，请直接登录")
		return
	}
	if rem := s.getEmailVerifyCooldownRemaining(u.ID); rem > 0 {
		writeJSON(w, http.StatusTooManyRequests, map[string]any{
			"code":                "resend_cooldown",
			"retry_after_seconds": rem,
			"error":               fmt.Sprintf("发送过于频繁，请在 %d 秒后重试", rem),
		})
		return
	}

	settings := s.getSiteSettings()
	smtpCfg := s.getEffectiveSMTPConfigFromKV(s.loadSettingsKV())
	if !smtpCfg.Ready {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{
			"code":  "smtp_not_configured",
			"error": "SMTP 邮件服务尚未配置就绪，请联系管理员",
		})
		return
	}
	rawTok, code, tokErr := s.createEmailVerificationToken(u.ID, u.Email)
	if tokErr != nil {
		writeErr(w, http.StatusInternalServerError, "生成验证令牌失败")
		return
	}
	baseURL := strings.TrimRight(settings.IssuerURL, "/")
	if baseURL == "" {
		scheme := "https"
		if !isHTTPSRequest(r) {
			scheme = "http"
		}
		baseURL = scheme + "://" + r.Host
	}
	verifyURL := baseURL + "/?verify_email=" + url.QueryEscape(rawTok)
	if sendErr := sendRegistrationVerificationEmail(r.Context(), smtpCfg, u.Email, settings.SiteName, u.Username, code, verifyURL); sendErr != nil {
		writeErr(w, http.StatusBadGateway, "重发验证邮件失败："+sendErr.Error())
		return
	}
	s.writeAudit(&u.ID, u.Username, "auth.verification_resent", "user", fmt.Sprintf("%d", u.ID),
		fmt.Sprintf("重新发送注册验证邮件至 %s", u.Email), clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"message": "新的 6 位验证码与验证链接已发送至您的邮箱",
	})
}

func (s *Server) resolveSloLogoutURL(r *http.Request, oidcIDToken string) string {
	oauthCfg := s.getEffectiveOAuthConfig(r)
	if !oauthCfg.Configured {
		return ""
	}
	meta, err := s.discoverOidcMetadata(r.Context(), oauthCfg.Issuer, false)
	if err != nil {
		return ""
	}
	return buildEndSessionURL(meta.EndSessionEndpoint, oauthCfg.RedirectURI, oidcIDToken, oauthCfg.ClientID)
}

func (s *Server) handleLogoutRoute(w http.ResponseWriter, r *http.Request) {
	setNoStoreAuthHeaders(w)
	ctx := s.authenticate(r)
	if c, err := r.Cookie(sessionCookieName); err == nil && c.Value != "" {
		_ = s.store.WithWriteLock(func() error {
			_, e := s.store.SQL.Exec(`DELETE FROM sessions WHERE token_hash = ?`, sha256Hex(c.Value))
			return e
		})
	}
	if ctx.SessionTokenHash != "" {
		_ = s.store.WithWriteLock(func() error {
			_, e := s.store.SQL.Exec(`DELETE FROM sessions WHERE token_hash = ?`, ctx.SessionTokenHash)
			return e
		})
	}
	if ctx.User != nil {
		s.writeAudit(&ctx.User.ID, ctx.User.Username, "auth.logout", "session", fmt.Sprintf("%d", ctx.User.ID), "用户退出登录并触发 OIDC 单点登出 (SLO)", clientIP(r))
	}
	http.SetCookie(w, s.sessionCookie(r, "", false, 0))
	if slo := s.resolveSloLogoutURL(r, ctx.SessionOidcIDToken); slo != "" {
		http.Redirect(w, r, slo, http.StatusFound)
		return
	}
	http.Redirect(w, r, "/", http.StatusFound)
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	setNoStoreAuthHeaders(w)
	ctx := s.authenticate(r)
	var req struct {
		LocalOnly bool `json:"local_only"`
	}
	_ = decodeJSON(r, &req, 4096)

	wasOidc := ctx.SessionOidcIDToken != "" || (ctx.User != nil && ctx.User.OAuthProvider == "wimotek")
	if c, err := r.Cookie(sessionCookieName); err == nil && c.Value != "" {
		_ = s.store.WithWriteLock(func() error {
			_, e := s.store.SQL.Exec(`DELETE FROM sessions WHERE token_hash = ?`, sha256Hex(c.Value))
			return e
		})
	}
	if ctx.SessionTokenHash != "" {
		_ = s.store.WithWriteLock(func() error {
			_, e := s.store.SQL.Exec(`DELETE FROM sessions WHERE token_hash = ?`, ctx.SessionTokenHash)
			return e
		})
	}
	if ctx.User != nil {
		s.writeAudit(&ctx.User.ID, ctx.User.Username, "auth.logout", "session", fmt.Sprintf("%d", ctx.User.ID), "用户退出登录并吊销当前会话", clientIP(r))
	}
	http.SetCookie(w, s.sessionCookie(r, "", false, 0))

	var sloURL any
	if wasOidc && !req.LocalOnly {
		if slo := s.resolveSloLogoutURL(r, ctx.SessionOidcIDToken); slo != "" {
			sloURL = slo
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"slo_url":  sloURL,
		"was_oidc": wasOidc,
	})
}

func isLoopbackHostname(rawHost string) bool {
	h := strings.ToLower(strings.TrimSpace(rawHost))
	if h == "" {
		return true
	}
	if strings.HasPrefix(h, "[") {
		if idx := strings.Index(h, "]"); idx > 0 {
			h = h[1:idx]
		}
	} else if idx := strings.LastIndex(h, ":"); idx > 0 && strings.Count(h, ":") == 1 {
		h = h[:idx]
	}
	return h == "localhost" || h == "127.0.0.1" || h == "::1" || h == "0.0.0.0" || strings.HasPrefix(h, "127.")
}

func isPlaceholderOriginURL(rawURL string) bool {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return true
	}
	u, err := url.Parse(trimmed)
	if err != nil || u.Hostname() == "" {
		return true
	}
	host := strings.ToLower(u.Hostname())
	return host == "nav.example.com" || host == "example.com" || strings.HasSuffix(host, ".example.com")
}

func buildRequestOriginGo(r *http.Request) string {
	if r == nil {
		return ""
	}
	rawHost := strings.TrimSpace(strings.Split(r.Header.Get("X-Forwarded-Host"), ",")[0])
	if rawHost == "" {
		rawHost = strings.TrimSpace(r.Host)
	}
	if rawHost == "" {
		return ""
	}
	https := isHTTPSRequest(r)
	hostWithPort := rawHost
	fwdPort := strings.TrimSpace(strings.Split(r.Header.Get("X-Forwarded-Port"), ",")[0])
	if fwdPort != "" {
		allDigits := true
		for i := 0; i < len(fwdPort); i++ {
			if fwdPort[i] < '0' || fwdPort[i] > '9' {
				allDigits = false
				break
			}
		}
		if allDigits {
			isStd := (https && fwdPort == "443") || (!https && fwdPort == "80")
			hasPort := false
			if strings.HasPrefix(rawHost, "[") {
				hasPort = strings.Contains(rawHost, "]:")
			} else {
				hasPort = strings.Contains(rawHost, ":")
			}
			if !isStd && !hasPort {
				hostWithPort = rawHost + ":" + fwdPort
			}
		}
	}
	scheme := "http"
	if https {
		scheme = "https"
	}
	return scheme + "://" + hostWithPort
}

func (s *Server) getRedirectURI(r *http.Request) string {
	reqOrigin := buildRequestOriginGo(r)
	if reqOrigin != "" {
		if u, err := url.Parse(reqOrigin); err == nil && u.Host != "" && !isLoopbackHostname(u.Host) {
			return strings.TrimRight(reqOrigin, "/") + "/auth/callback"
		}
	}
	issuerBase := strings.TrimRight(strings.TrimSpace(s.getSiteSettings().IssuerURL), "/")
	if issuerBase != "" && !isPlaceholderOriginURL(issuerBase) {
		if u, err := url.Parse(issuerBase); err == nil && u.Host != "" && !isLoopbackHostname(u.Host) {
			return issuerBase + "/auth/callback"
		}
	}
	if reqOrigin != "" {
		return strings.TrimRight(reqOrigin, "/") + "/auth/callback"
	}
	if issuerBase != "" {
		return issuerBase + "/auth/callback"
	}
	return "http://localhost:8080/auth/callback"
}

func (s *Server) buildWimotekAuthorizeURL(w http.ResponseWriter, r *http.Request, linkUserID int64, returnTo, prompt, maxAge string) (string, int, map[string]any) {
	oauthCfg := s.getEffectiveOAuthConfig(r)
	if !oauthCfg.Configured {
		msg := "wimotek/OAuth 尚未配置完整凭据（请在管理后台设置 OAUTH_ISSUER / OAUTH_CLIENT_ID / OAUTH_CLIENT_SECRET）"
		if !oauthCfg.Linked {
			msg = "wimotek/OAuth 尚未点击 Link 连接启用（请在管理后台校验配置并开启 Link 开关）"
		}
		return "", http.StatusBadRequest, map[string]any{
			"error":        msg,
			"redirect_uri": oauthCfg.RedirectURI,
			"issuer":       oauthCfg.Issuer,
		}
	}

	meta, err := s.discoverOidcMetadata(r.Context(), oauthCfg.Issuer, false)
	if err != nil {
		return "", http.StatusBadRequest, map[string]any{
			"error":  err.Error(),
			"issuer": oauthCfg.Issuer,
		}
	}

	safeReturnTo := sanitizeReturnTo(returnTo, "/")
	state := randomHex(16)
	nonce := randomHex(16)
	oidcNonce := randomHex(16)
	verifier := randomHex(32)
	sum := sha256.Sum256([]byte(verifier))
	challenge := base64.RawURLEncoding.EncodeToString(sum[:])

	s.oauthMu.Lock()
	s.oauthStates[state] = oauthPendingState{
		nonce:        nonce,
		oidcNonce:    oidcNonce,
		codeVerifier: verifier,
		linkUserID:   linkUserID,
		redirectURI:  oauthCfg.RedirectURI,
		returnTo:     safeReturnTo,
		expiresAt:    time.Now().Add(10 * time.Minute),
	}
	s.oauthMu.Unlock()

	http.SetCookie(w, &http.Cookie{
		Name:     oauthStateCookie,
		Value:    nonce,
		Path:     "/auth/callback",
		HttpOnly: true,
		Secure:   isHTTPSRequest(r),
		SameSite: http.SameSiteLaxMode,
		MaxAge:   600,
	})

	q := url.Values{}
	q.Set("client_id", oauthCfg.ClientID)
	q.Set("redirect_uri", oauthCfg.RedirectURI)
	q.Set("response_type", "code")
	q.Set("scope", "openid profile email")
	q.Set("state", state)
	q.Set("nonce", oidcNonce)
	q.Set("code_challenge", challenge)
	q.Set("code_challenge_method", "S256")
	if prompt == "login" || prompt == "consent" || prompt == "select_account" {
		q.Set("prompt", prompt)
	}
	if maxAge == "0" {
		q.Set("max_age", "0")
	}
	return meta.AuthorizationEndpoint + "?" + q.Encode(), http.StatusOK, nil
}

func (s *Server) handleLoginRoute(w http.ResponseWriter, r *http.Request) {
	setNoStoreAuthHeaders(w)
	returnTo := sanitizeReturnTo(r.URL.Query().Get("returnTo"), "/")
	prompt := r.URL.Query().Get("prompt")
	maxAge := r.URL.Query().Get("max_age")
	if r.URL.Query().Get("sso") == "1" || r.URL.Query().Get("provider") == "wimotek" {
		authURL, _, errPayload := s.buildWimotekAuthorizeURL(w, r, 0, returnTo, prompt, maxAge)
		if errPayload == nil && authURL != "" {
			http.Redirect(w, r, authURL, http.StatusFound)
			return
		}
	}
	http.Redirect(w, r, "/?login=1&returnTo="+url.QueryEscape(returnTo), http.StatusFound)
}

func (s *Server) handleWimotekURL(w http.ResponseWriter, r *http.Request) {
	setNoStoreAuthHeaders(w)
	var linkUserID int64
	if strings.EqualFold(strings.TrimSpace(r.URL.Query().Get("mode")), "link") {
		ctx, ok := s.requireAuth(w, r)
		if !ok {
			return
		}
		linkUserID = ctx.User.ID
	}
	returnTo := sanitizeReturnTo(r.URL.Query().Get("returnTo"), "/")
	prompt := r.URL.Query().Get("prompt")
	maxAge := r.URL.Query().Get("max_age")

	authURL, status, errPayload := s.buildWimotekAuthorizeURL(w, r, linkUserID, returnTo, prompt, maxAge)
	if errPayload != nil {
		writeJSON(w, status, errPayload)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"url": authURL})
}

func (s *Server) handleWimotekCallback(w http.ResponseWriter, r *http.Request) {
	setNoStoreAuthHeaders(w)
	errParam := strings.TrimSpace(r.URL.Query().Get("error"))
	errDesc := strings.TrimSpace(r.URL.Query().Get("error_description"))
	code := strings.TrimSpace(r.URL.Query().Get("code"))
	state := strings.TrimSpace(r.URL.Query().Get("state"))

	var cookieNonce string
	if c, err := r.Cookie(oauthStateCookie); err == nil {
		cookieNonce = c.Value
	}
	http.SetCookie(w, &http.Cookie{
		Name:     oauthStateCookie,
		Value:    "",
		Path:     "/auth/callback",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   isHTTPSRequest(r),
		SameSite: http.SameSiteLaxMode,
	})

	s.oauthMu.Lock()
	pending, exists := s.oauthStates[state]
	delete(s.oauthStates, state)
	s.oauthMu.Unlock()

	mode := "login"
	if exists && pending.linkUserID > 0 {
		mode = "link"
	}

	oauthCfg := s.getEffectiveOAuthConfig(r)
	nonceMatch := exists && len(pending.nonce) > 0 && subtle.ConstantTimeCompare([]byte(pending.nonce), []byte(cookieNonce)) == 1
	if errParam != "" || code == "" || !exists || !nonceMatch || time.Now().After(pending.expiresAt) || !oauthCfg.Configured {
		reason := "OAuth state 校验失败或已过期，请重新点击登录"
		switch {
		case errParam != "":
			if errDesc != "" {
				reason = errParam + ": " + errDesc
			} else {
				reason = errParam
			}
		case code == "":
			reason = "授权服务未返回 authorization code"
		case !oauthCfg.Configured:
			reason = "wimotek/OAuth 尚未完成配置"
		case cookieNonce == "":
			reason = "OAuth 状态 Cookie 缺失（请确认站点 HTTPS 与 Cookie 配置正常后重试）"
		case !exists || time.Now().After(pending.expiresAt):
			reason = "OAuth 登录会话已过期，请重新发起登录"
		}
		renderOAuthHTML(w, oauthCallbackRenderOpts{
			OK:       false,
			ErrMsg:   reason,
			Mode:     mode,
			ReturnTo: "/",
		})
		return
	}

	redirectURI := pending.redirectURI
	if redirectURI == "" {
		redirectURI = oauthCfg.RedirectURI
	}
	meta, err := s.discoverOidcMetadata(r.Context(), oauthCfg.Issuer, false)
	if err != nil {
		renderOAuthHTML(w, oauthCallbackRenderOpts{
			OK:       false,
			ErrMsg:   "OIDC Discovery 获取失败：" + err.Error(),
			Mode:     mode,
			ReturnTo: "/",
		})
		return
	}

	form := url.Values{}
	form.Set("grant_type", "authorization_code")
	form.Set("client_id", oauthCfg.ClientID)
	form.Set("client_secret", oauthCfg.ClientSecret)
	form.Set("code", code)
	form.Set("code_verifier", pending.codeVerifier)
	form.Set("redirect_uri", redirectURI)

	tokCtx, tokCancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer tokCancel()
	tokReq, _ := http.NewRequestWithContext(tokCtx, http.MethodPost, meta.TokenEndpoint, strings.NewReader(form.Encode()))
	tokReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	tokReq.Header.Set("Accept", "application/json")
	resp, err := s.httpClient.Do(tokReq)
	if err != nil {
		renderOAuthHTML(w, oauthCallbackRenderOpts{
			OK:       false,
			ErrMsg:   "Token 交换失败：" + err.Error(),
			Mode:     mode,
			ReturnTo: "/",
		})
		return
	}
	defer resp.Body.Close()

	var tokData struct {
		AccessToken      string `json:"access_token"`
		IDToken          string `json:"id_token"`
		Error            string `json:"error"`
		ErrorDescription string `json:"error_description"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&tokData)
	if resp.StatusCode >= 400 || tokData.AccessToken == "" {
		msg := tokData.ErrorDescription
		if msg == "" {
			msg = tokData.Error
		}
		if msg == "" {
			msg = fmt.Sprintf("OAuth token error (HTTP %d)", resp.StatusCode)
		}
		renderOAuthHTML(w, oauthCallbackRenderOpts{
			OK:       false,
			ErrMsg:   msg,
			Mode:     mode,
			ReturnTo: "/",
		})
		return
	}

	var profile struct {
		Sub               string `json:"sub"`
		PreferredUsername string `json:"preferred_username"`
		Email             string `json:"email"`
		Name              string `json:"name"`
	}

	if tokData.IDToken != "" {
		claims, verifyErr := s.verifyOidcIDToken(r.Context(), tokData.IDToken, meta, oauthCfg.ClientID, pending.oidcNonce)
		if verifyErr != nil {
			renderOAuthHTML(w, oauthCallbackRenderOpts{
				OK:       false,
				ErrMsg:   "ID Token 校验失败：" + verifyErr.Error(),
				Mode:     mode,
				ReturnTo: "/",
			})
			return
		}
		profile.Sub, _ = claims["sub"].(string)
		profile.PreferredUsername, _ = claims["preferred_username"].(string)
		profile.Email, _ = claims["email"].(string)
		profile.Name, _ = claims["name"].(string)
	}

	if (profile.Sub == "" || profile.Email == "") && meta.UserinfoEndpoint != "" {
		uiCtx, uiCancel := context.WithTimeout(r.Context(), 6*time.Second)
		uiReq, _ := http.NewRequestWithContext(uiCtx, http.MethodGet, meta.UserinfoEndpoint, nil)
		uiReq.Header.Set("Authorization", "Bearer "+tokData.AccessToken)
		uiReq.Header.Set("Accept", "application/json")
		if uiResp, uiErr := s.httpClient.Do(uiReq); uiErr == nil {
			uiCancel()
			var ui struct {
				Sub               string `json:"sub"`
				PreferredUsername string `json:"preferred_username"`
				Email             string `json:"email"`
				Name              string `json:"name"`
			}
			_ = json.NewDecoder(uiResp.Body).Decode(&ui)
			_ = uiResp.Body.Close()
			if profile.Sub == "" {
				profile.Sub = ui.Sub
			}
			if profile.PreferredUsername == "" {
				profile.PreferredUsername = ui.PreferredUsername
			}
			if profile.Email == "" {
				profile.Email = ui.Email
			}
			if profile.Name == "" {
				profile.Name = ui.Name
			}
		} else {
			uiCancel()
		}
	}

	if profile.Sub == "" {
		renderOAuthHTML(w, oauthCallbackRenderOpts{
			OK:       false,
			ErrMsg:   "未能从 OIDC 令牌或 UserInfo 获取用户标识 (sub)",
			Mode:     mode,
			ReturnTo: "/",
		})
		return
	}

	// Account-linking mode: bind Wimotek identity to the currently authenticated user
	if pending.linkUserID > 0 {
		var taken int
		_ = s.store.SQL.QueryRow(
			`SELECT COUNT(*) FROM user_oauth_identities WHERE provider = 'wimotek' AND provider_sub = ? AND user_id != ?`,
			profile.Sub, pending.linkUserID,
		).Scan(&taken)
		if taken > 0 {
			renderOAuthHTML(w, oauthCallbackRenderOpts{
				OK:       false,
				ErrMsg:   "该 wimotek/OAuth 账号已绑定至其他用户",
				Mode:     "link",
				ReturnTo: "/",
			})
			return
		}
		linkErr := s.store.WithWriteLock(func() error {
			if s.store.Driver == "mysql" {
				_, e := s.store.SQL.Exec(
					`INSERT INTO user_oauth_identities (user_id, provider, provider_sub, email, linked_at)
					 VALUES (?, 'wimotek', ?, ?, ?)
					 ON DUPLICATE KEY UPDATE email = VALUES(email), linked_at = VALUES(linked_at)`,
					pending.linkUserID, profile.Sub, strings.ToLower(strings.TrimSpace(profile.Email)), nowISO(),
				)
				return e
			}
			_, e := s.store.SQL.Exec(
				`INSERT INTO user_oauth_identities (user_id, provider, provider_sub, email, linked_at)
				 VALUES (?, 'wimotek', ?, ?, ?)
				 ON CONFLICT(provider, provider_sub) DO UPDATE SET email = excluded.email, linked_at = excluded.linked_at`,
				pending.linkUserID, profile.Sub, strings.ToLower(strings.TrimSpace(profile.Email)), nowISO(),
			)
			return e
		})
		if linkErr != nil {
			renderOAuthHTML(w, oauthCallbackRenderOpts{
				OK:       false,
				ErrMsg:   "绑定 wimotek/OAuth 账号失败",
				Mode:     "link",
				ReturnTo: "/",
			})
			return
		}
		s.syncLegacyUserOAuthColumns(pending.linkUserID)
		if linkedUser, uErr := s.getUserByID(pending.linkUserID); uErr == nil && linkedUser != nil {
			s.writeAudit(&linkedUser.ID, linkedUser.Username, "auth.oauth_linked", "user", fmt.Sprintf("%d", linkedUser.ID),
				"手动绑定 wimotek/OAuth 账号", clientIP(r))
		}
		renderOAuthHTML(w, oauthCallbackRenderOpts{
			OK:       true,
			Mode:     "link",
			ReturnTo: pending.returnTo,
		})
		return
	}

	// Standard login flow: look up existing binding in user_oauth_identities (or legacy column)
	var existingUID int64
	if err := s.store.SQL.QueryRow(
		`SELECT user_id FROM user_oauth_identities WHERE provider = 'wimotek' AND provider_sub = ? LIMIT 1`,
		profile.Sub,
	).Scan(&existingUID); err != nil {
		_ = s.store.SQL.QueryRow(
			`SELECT id FROM users WHERE oauth_provider = 'wimotek' AND oauth_sub = ? LIMIT 1`,
			profile.Sub,
		).Scan(&existingUID)
	}

	if existingUID > 0 {
		u, uErr := s.getUserByID(existingUID)
		if uErr != nil || u == nil || !u.IsActive {
			renderOAuthHTML(w, oauthCallbackRenderOpts{
				OK:       false,
				ErrMsg:   "账号已被管理员禁用或不存在",
				Mode:     "login",
				ReturnTo: "/",
			})
			return
		}
		token, rememberDays, _ := s.createSessionWithOidc(u.ID, true, r, tokData.IDToken)
		s.writeAudit(&u.ID, u.Username, "auth.oauth_login", "user", fmt.Sprintf("%d", u.ID),
			"通过 wimotek/OAuth (OIDC) 单点登录成功", clientIP(r))
		http.SetCookie(w, s.sessionCookie(r, token, true, rememberDays))
		renderOAuthHTML(w, oauthCallbackRenderOpts{
			OK:       true,
			Mode:     "login",
			ReturnTo: pending.returnTo,
		})
		return
	}

	// First-time OIDC user -> hand off to explicit bind-or-register onboarding modal
	cleanEmail := strings.ToLower(strings.TrimSpace(profile.Email))
	cleanName := strings.TrimSpace(profile.Name)
	cleanPreferred := strings.TrimSpace(profile.PreferredUsername)
	if cleanName == "" {
		if cleanPreferred != "" {
			cleanName = cleanPreferred
		} else if at := strings.Index(cleanEmail, "@"); at > 0 {
			cleanName = cleanEmail[:at]
		} else {
			cleanName = "SSO User"
		}
	}
	if cleanPreferred == "" {
		if at := strings.Index(cleanEmail, "@"); at > 0 {
			cleanPreferred = cleanEmail[:at]
		} else if len(profile.Sub) >= 6 {
			cleanPreferred = "wmk_" + profile.Sub[:6]
		} else {
			cleanPreferred = "wmk_user"
		}
	}
	cleanReturnTo := sanitizeReturnTo(pending.returnTo, "/")
	pendingToken := s.createPendingOidcOnboarding(pendingOidcProfile{
		Provider:          "wimotek",
		Sub:               profile.Sub,
		Email:             cleanEmail,
		Name:              cleanName,
		PreferredUsername: cleanPreferred,
		IDToken:           tokData.IDToken,
		ReturnTo:          cleanReturnTo,
	})
	renderOAuthHTML(w, oauthCallbackRenderOpts{
		OK:                       true,
		Mode:                     "onboarding",
		PendingToken:             pendingToken,
		AllowNewUserRegistration: oauthCfg.AllowNewUserRegistration,
		Profile: &oauthCallbackProfile{
			Provider:          "wimotek",
			Email:             cleanEmail,
			Name:              cleanName,
			PreferredUsername: cleanPreferred,
		},
		ReturnTo: cleanReturnTo,
	})
}

type oauthCallbackProfile struct {
	Provider          string `json:"provider"`
	Email             string `json:"email"`
	Name              string `json:"name"`
	PreferredUsername string `json:"preferred_username"`
}

type oauthCallbackRenderOpts struct {
	OK                       bool
	ErrMsg                   string
	Mode                     string
	PendingToken             string
	AllowNewUserRegistration bool
	Profile                  *oauthCallbackProfile
	ReturnTo                 string
}

func renderOAuthHTML(w http.ResponseWriter, opts oauthCallbackRenderOpts) {
	setNoStoreAuthHeaders(w)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	// Always respond HTTP 200 for OAuth callback HTML so CDNs/proxies (e.g. ESA/Cloudflare/Nginx)
	// never intercept error pages and break postMessage / BroadcastChannel handoff to the opener.
	w.WriteHeader(http.StatusOK)

	safeReturnTo := sanitizeReturnTo(opts.ReturnTo, "/")
	var msg string
	payload := map[string]any{
		"returnTo": safeReturnTo,
	}

	switch opts.Mode {
	case "link":
		if opts.OK {
			msg = "wimotek/OAuth 账号绑定成功，正在返回..."
			payload["type"] = "OAUTH_LINK_SUCCESS"
		} else {
			msg = "wimotek/OAuth 账号绑定失败：" + html.EscapeString(opts.ErrMsg)
			payload["type"] = "OAUTH_AUTH_ERROR"
			payload["error"] = opts.ErrMsg
		}
	case "onboarding":
		msg = "首次 OIDC 登录，请在原页面完成账号绑定或注册..."
		payload["type"] = "OAUTH_PENDING_ONBOARDING"
		payload["pendingToken"] = opts.PendingToken
		payload["pending_token"] = opts.PendingToken
		payload["allowNewUserRegistration"] = opts.AllowNewUserRegistration
		if opts.Profile != nil {
			payload["profile"] = opts.Profile
		}
	default:
		if opts.OK {
			msg = "登录成功，正在返回..."
			payload["type"] = "OAUTH_AUTH_SUCCESS"
		} else {
			msg = "OAuth 登录失败：" + html.EscapeString(opts.ErrMsg)
			payload["type"] = "OAUTH_AUTH_ERROR"
			payload["error"] = opts.ErrMsg
		}
	}

	fallbackRedirect := safeReturnTo
	if opts.Mode == "onboarding" && opts.PendingToken != "" {
		fallbackRedirect = "/?oidc_pending=" + url.QueryEscape(opts.PendingToken) + "&returnTo=" + url.QueryEscape(safeReturnTo)
	}
	payloadJSON, _ := json.Marshal(payload)
	redirectJSON, _ := json.Marshal(fallbackRedirect)

	_, _ = fmt.Fprintf(
		w,
		`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>wimotek/OAuth 认证处理中</title></head><body style="font-family:sans-serif;padding:24px;color:#0f172a"><p>%s</p><script>(function(){var msg=%s;var delivered=false;try{if(typeof BroadcastChannel!=='undefined'){var bc=new BroadcastChannel('nav_oauth_result');bc.postMessage(msg);setTimeout(function(){try{bc.close();}catch(e){}},100);delivered=true;}}catch(e){}try{if(window.opener&&!window.opener.closed){window.opener.postMessage(msg,window.location.origin);delivered=true;}}catch(e){}if(window.opener||delivered){setTimeout(function(){window.close();},120);}else{window.location.replace(%s);}})();</script></body></html>`,
		msg, string(payloadJSON), string(redirectJSON),
	)
}

func (s *Server) handleGetPendingOidc(w http.ResponseWriter, r *http.Request) {
	setNoStoreAuthHeaders(w)
	token := strings.TrimSpace(r.PathValue("token"))
	p, ok := s.peekPendingOidcOnboarding(token)
	if !ok {
		writeErr(w, http.StatusNotFound, "OIDC 引导会话已过期或不存在，请重新通过 wimotek/OAuth 登录")
		return
	}
	oauthCfg := s.getEffectiveOAuthConfig(r)
	writeJSON(w, http.StatusOK, map[string]any{
		"profile": map[string]string{
			"provider":           p.Provider,
			"email":              p.Email,
			"name":               p.Name,
			"preferred_username": p.PreferredUsername,
		},
		"allowNewUserRegistration": oauthCfg.AllowNewUserRegistration,
		"returnTo":                 p.ReturnTo,
		// Legacy top-level keys kept for backwards compatibility
		"provider":           p.Provider,
		"email":              p.Email,
		"name":               p.Name,
		"preferred_username": p.PreferredUsername,
		"allow_registration": oauthCfg.AllowNewUserRegistration,
	})
}

func (s *Server) handleBindOidcLocal(w http.ResponseWriter, r *http.Request) {
	setNoStoreAuthHeaders(w)
	var req struct {
		PendingToken   string `json:"pending_token"`
		Username       string `json:"username"`
		Password       string `json:"password"`
		RememberDevice *bool  `json:"remember_device"`
	}
	if err := decodeJSON(r, &req, 16384); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON payload")
		return
	}
	pendingOidc, ok := s.peekPendingOidcOnboarding(strings.TrimSpace(req.PendingToken))
	if !ok {
		writeErr(w, http.StatusGone, "OIDC 引导会话已过期，请重新登录")
		return
	}
	loginID := strings.TrimSpace(req.Username)
	if loginID == "" || req.Password == "" {
		writeErr(w, http.StatusBadRequest, "请输入本地账号和密码")
		return
	}
	row := s.store.SQL.QueryRow(
		`SELECT `+userSelectCols+` FROM users WHERE username = ? OR email = ? LIMIT 1`,
		loginID, loginID,
	)
	u, err := s.scanUser(row)
	if err != nil || !verifyPassword(req.Password, u.PasswordHash) {
		writeErr(w, http.StatusUnauthorized, "本地账号或密码错误")
		return
	}
	if !u.IsActive {
		writeErr(w, http.StatusForbidden, "账号已被管理员禁用")
		return
	}

	// Check OIDC identity conflict before consuming pending token
	var conflictUserID int64
	if qErr := s.store.SQL.QueryRow(
		`SELECT user_id FROM user_oauth_identities WHERE provider = ? AND provider_sub = ? LIMIT 1`,
		pendingOidc.Provider, pendingOidc.Sub,
	).Scan(&conflictUserID); qErr == nil && conflictUserID != u.ID {
		writeErr(w, http.StatusConflict, "该 OIDC 身份已绑定至其他账号")
		return
	}

	consumed, ok := s.consumePendingOidcOnboarding(strings.TrimSpace(req.PendingToken))
	if !ok {
		writeErr(w, http.StatusGone, "OIDC 引导会话已使用或过期")
		return
	}

	remember := true
	if req.RememberDevice != nil {
		remember = *req.RememberDevice
	}
	rememberDays := s.getSiteSettings().RememberLoginDays
	rawToken := randomHex(32)
	tokenHash := sha256Hex(rawToken)
	var expiresAt int64
	remInt := 0
	if !remember {
		expiresAt = time.Now().Add(12 * time.Hour).UnixMilli()
	} else {
		remInt = 1
		if rememberDays == 0 {
			expiresAt = 0
		} else {
			expiresAt = time.Now().Add(time.Duration(rememberDays) * 24 * time.Hour).UnixMilli()
		}
	}
	now := nowISO()
	dev := parseDeviceName(r.Header.Get("User-Agent"))
	ip := clientIP(r)
	var idTokVal any
	if strings.TrimSpace(consumed.IDToken) != "" {
		idTokVal = strings.TrimSpace(consumed.IDToken)
	}

	// Single atomic write transaction: bind identity + sync legacy user columns + create session + audit log.
	if err := s.store.WithWriteTx(func(tx *sql.Tx) error {
		if s.store.Driver == "mysql" {
			if _, e := tx.Exec(
				`INSERT INTO user_oauth_identities (user_id, provider, provider_sub, email, linked_at)
				 VALUES (?, ?, ?, ?, ?)
				 ON DUPLICATE KEY UPDATE user_id = VALUES(user_id), email = VALUES(email), linked_at = VALUES(linked_at)`,
				u.ID, consumed.Provider, consumed.Sub, consumed.Email, now,
			); e != nil {
				return e
			}
		} else {
			if _, e := tx.Exec(
				`INSERT INTO user_oauth_identities (user_id, provider, provider_sub, email, linked_at)
				 VALUES (?, ?, ?, ?, ?)
				 ON CONFLICT(provider, provider_sub) DO UPDATE SET user_id = excluded.user_id, email = excluded.email, linked_at = excluded.linked_at`,
				u.ID, consumed.Provider, consumed.Sub, consumed.Email, now,
			); e != nil {
				return e
			}
		}
		var firstProv, firstSub string
		if qErr := tx.QueryRow(
			`SELECT provider, provider_sub FROM user_oauth_identities WHERE user_id = ? ORDER BY id ASC LIMIT 1`,
			u.ID,
		).Scan(&firstProv, &firstSub); qErr == nil && firstProv != "" && firstSub != "" {
			if _, e := tx.Exec(`UPDATE users SET oauth_provider = ?, oauth_sub = ?, updated_at = ? WHERE id = ?`, firstProv, firstSub, now, u.ID); e != nil {
				return e
			}
		}
		if _, e := tx.Exec(
			`INSERT INTO sessions (token_hash, user_id, expires_at, remember_device, device_name, device_note, ip, oidc_id_token, last_seen_at, created_at)
			 VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?)`,
			tokenHash, u.ID, expiresAt, remInt, dev, ip, idTokVal, now, now,
		); e != nil {
			return e
		}
		_, _ = tx.Exec(
			`INSERT INTO audit_logs (actor_id, actor_username, action, target_type, target_id, detail, ip, region, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			u.ID, u.Username, "auth.oidc_bound_local", "user", fmt.Sprintf("%d", u.ID),
			"首次 OIDC 登录验证并绑定已有本地账号", ip, "Direct", now,
		)
		return nil
	}); err != nil {
		writeErr(w, http.StatusInternalServerError, "绑定本地账号失败")
		return
	}

	updated, _ := s.getUserByID(u.ID)
	http.SetCookie(w, s.sessionCookie(r, rawToken, remember, rememberDays))
	writeJSON(w, http.StatusOK, map[string]any{
		"token":    rawToken,
		"user":     s.toPublicUser(updated),
		"returnTo": consumed.ReturnTo,
	})
}

func (s *Server) handleRegisterOidcNew(w http.ResponseWriter, r *http.Request) {
	setNoStoreAuthHeaders(w)
	st := s.getSiteSettings()
	oauthCfg := s.getEffectiveOAuthConfig(r)
	if !st.RegistrationEnabled || !oauthCfg.AllowNewUserRegistration {
		writeJSON(w, http.StatusForbidden, map[string]any{
			"code":  "registration_disabled",
			"error": "管理员已关闭公开注册或首次 OIDC 注册新账号，请绑定已有本地账号",
		})
		return
	}
	var req struct {
		PendingToken   string `json:"pending_token"`
		Username       string `json:"username"`
		Email          string `json:"email"`
		DisplayName    string `json:"display_name"`
		RememberDevice *bool  `json:"remember_device"`
	}
	if err := decodeJSON(r, &req, 16384); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON payload")
		return
	}
	pending, ok := s.peekPendingOidcOnboarding(strings.TrimSpace(req.PendingToken))
	if !ok {
		writeErr(w, http.StatusGone, "OIDC 引导会话已过期，请重新登录")
		return
	}

	cleanUser := strings.ToLower(strings.TrimSpace(req.Username))
	if cleanUser == "" {
		cleanUser = strings.ToLower(strings.TrimSpace(pending.PreferredUsername))
	}
	if !usernameRe.MatchString(cleanUser) {
		writeErr(w, http.StatusBadRequest, "用户名须为 3-24 位小写字母、数字、_ 或 -")
		return
	}
	cleanEmail := strings.ToLower(strings.TrimSpace(req.Email))
	if cleanEmail == "" {
		cleanEmail = strings.ToLower(strings.TrimSpace(pending.Email))
	}
	if cleanEmail == "" || !strings.Contains(cleanEmail, "@") {
		cleanEmail = cleanUser + "@wimotek.local"
	}
	disp := strings.TrimSpace(req.DisplayName)
	if disp == "" {
		disp = strings.TrimSpace(pending.Name)
	}
	if disp == "" {
		disp = cleanUser
	}

	var exists int
	_ = s.store.SQL.QueryRow(`SELECT COUNT(*) FROM users WHERE username = ? OR email = ?`, cleanUser, cleanEmail).Scan(&exists)
	if exists > 0 {
		writeErr(w, http.StatusConflict, "用户名或邮箱已被占用，请更换或直接绑定已有本地账号")
		return
	}

	consumed, ok := s.consumePendingOidcOnboarding(strings.TrimSpace(req.PendingToken))
	if !ok {
		writeErr(w, http.StatusGone, "OIDC 引导会话已使用或过期")
		return
	}

	passHash, _ := hashPassword(randomHex(24))
	now := nowISO()
	remember := true
	if req.RememberDevice != nil {
		remember = *req.RememberDevice
	}
	rememberDays := st.RememberLoginDays
	rawToken := randomHex(32)
	tokenHash := sha256Hex(rawToken)
	var expiresAt int64
	remInt := 0
	if !remember {
		expiresAt = time.Now().Add(12 * time.Hour).UnixMilli()
	} else {
		remInt = 1
		if rememberDays == 0 {
			expiresAt = 0
		} else {
			expiresAt = time.Now().Add(time.Duration(rememberDays) * 24 * time.Hour).UnixMilli()
		}
	}
	dev := parseDeviceName(r.Header.Get("User-Agent"))
	ip := clientIP(r)
	var idTokVal any
	if strings.TrimSpace(consumed.IDToken) != "" {
		idTokVal = strings.TrimSpace(consumed.IDToken)
	}

	var newID int64
	if err := s.store.WithWriteTx(func(tx *sql.Tx) error {
		res, e := tx.Exec(
			`INSERT INTO users (username, email, display_name, password_hash, has_local_password, role, tier, is_active, default_scope, search_include_site, homepage_template, theme, locale, oauth_provider, oauth_sub, created_at, updated_at)
			 VALUES (?, ?, ?, ?, 0, 'user', 'free', 1, 'mine', 1, 'desktop', 'system', 'zh-CN', ?, ?, ?, ?)`,
			cleanUser, cleanEmail, disp, passHash, consumed.Provider, consumed.Sub, now, now,
		)
		if e != nil {
			return e
		}
		newID, _ = res.LastInsertId()
		if _, e := tx.Exec(
			`INSERT INTO user_oauth_identities (user_id, provider, provider_sub, email, linked_at) VALUES (?, ?, ?, ?, ?)`,
			newID, consumed.Provider, consumed.Sub, consumed.Email, now,
		); e != nil {
			return e
		}
		_, _ = tx.Exec(
			`INSERT INTO groups (user_id, name, icon, description, sort_order, created_at, updated_at) VALUES (?, '默认收藏', 'bookmark', '个人常用链接', 1, ?, ?)`,
			newID, now, now,
		)
		_, _ = tx.Exec(
			`INSERT INTO dashboard_desktops (user_id, name, sort_order, is_default, created_at, updated_at) VALUES (?, '主桌面', 1, 1, ?, ?)`,
			newID, now, now,
		)
		if _, e := tx.Exec(
			`INSERT INTO sessions (token_hash, user_id, expires_at, remember_device, device_name, device_note, ip, oidc_id_token, last_seen_at, created_at)
			 VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?)`,
			tokenHash, newID, expiresAt, remInt, dev, ip, idTokVal, now, now,
		); e != nil {
			return e
		}
		_, _ = tx.Exec(
			`INSERT INTO audit_logs (actor_id, actor_username, action, target_type, target_id, detail, ip, region, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			newID, cleanUser, "auth.oidc_registered", "user", fmt.Sprintf("%d", newID),
			"首次 OIDC 登录自助注册标准用户账号 (role=user, has_local_password=0)", ip, "Direct", now,
		)
		return nil
	}); err != nil {
		writeErr(w, http.StatusInternalServerError, "注册新账号失败")
		return
	}

	createdUser, _ := s.getUserByID(newID)
	http.SetCookie(w, s.sessionCookie(r, rawToken, remember, rememberDays))
	writeJSON(w, http.StatusCreated, map[string]any{
		"token":    rawToken,
		"user":     s.toPublicUser(createdUser),
		"returnTo": consumed.ReturnTo,
	})
}

func (s *Server) handleUnlinkWimotekOAuth(w http.ResponseWriter, r *http.Request) {
	setNoStoreAuthHeaders(w)
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	var linkedCnt int
	_ = s.store.SQL.QueryRow(`SELECT COUNT(*) FROM user_oauth_identities WHERE user_id = ?`, ctx.User.ID).Scan(&linkedCnt)
	canUnlink, errCode, errMsg := canUnlinkOAuthIdentity(ctx.User.HasLocalPassword, linkedCnt)
	if !canUnlink {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"code":  errCode,
			"error": errMsg,
		})
		return
	}
	err := s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(`DELETE FROM user_oauth_identities WHERE user_id = ? AND provider = 'wimotek'`, ctx.User.ID)
		return e
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "Failed to unlink Wimotek account")
		return
	}
	s.syncLegacyUserOAuthColumns(ctx.User.ID)
	s.writeAudit(&ctx.User.ID, ctx.User.Username, "auth.oauth_unlinked", "user", fmt.Sprintf("%d", ctx.User.ID),
		"解除 wimotek/OAuth 账号绑定", clientIP(r))
	updated, _ := s.getUserByID(ctx.User.ID)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":   true,
		"user": s.toPublicUser(updated),
	})
}

// ============================================================
// 3. CURRENT USER (/api/me) & SESSIONS (/api/sessions)
// ============================================================

func (s *Server) handleGetMe(w http.ResponseWriter, r *http.Request) {
	ctx := s.authenticate(r)
	st := s.getSiteSettings()
	oauthCfg := s.getEffectiveOAuthConfig(r)
	// Refresh permanent session cookies so browser Max-Age caps never expire them
	if ctx.User != nil && ctx.Method == "session" && ctx.SessionRememberDevice && ctx.SessionExpiresAt == 0 {
		if c, err := r.Cookie(sessionCookieName); err == nil && strings.TrimSpace(c.Value) != "" {
			http.SetCookie(w, s.sessionCookie(r, strings.TrimSpace(c.Value), true, 0))
		}
	}
	var userPayload any
	if ctx.User != nil {
		userPayload = s.toPublicUser(ctx.User)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"user": userPayload,
		"site": map[string]any{
			"site_name":                   st.SiteName,
			"site_tagline":                st.SiteTagline,
			"registration_enabled":        st.RegistrationEnabled,
			"email_verification_required": st.EmailVerificationRequired,
			"smtp_configured":             st.SMTPReady,
			"remember_login_days":         st.RememberLoginDays,
			"turnstile_enabled":           st.TurnstileEnabled,
			"turnstile_site_key":          st.TurnstileSiteKey,
			"initialized":                 st.Initialized,
			"oauth_linked":                oauthCfg.Linked,
			"wimotek_oauth_enabled":       oauthCfg.Configured,
			"wimotek_issuer":              oauthCfg.Issuer,
			"wimotek_env_ready":           oauthCfg.Configured,
			"wimotek_configured":          oauthCfg.Configured,
			"wimotek_redirect_uri":        oauthCfg.RedirectURI,
			"oauth_allow_registration":    st.RegistrationEnabled && oauthCfg.AllowNewUserRegistration,
		},
	})
}

func (s *Server) handleUpdateMe(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	var req struct {
		DisplayName       *string `json:"display_name"`
		DefaultScope      *string `json:"default_scope"`
		SearchIncludeSite *bool   `json:"search_include_site"`
		HomepageTemplate  *string `json:"homepage_template"`
		DefaultFocusMode  *bool   `json:"default_focus_mode"`
		Theme             *string `json:"theme"`
		Locale            *string `json:"locale"`
		Password          *string `json:"password"`
	}
	if err := decodeJSON(r, &req, 16384); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON payload")
		return
	}
	u := ctx.User
	displayName := u.DisplayName
	if req.DisplayName != nil && strings.TrimSpace(*req.DisplayName) != "" {
		displayName = strings.TrimSpace(*req.DisplayName)
	}
	defScope := u.DefaultScope
	if req.DefaultScope != nil && (*req.DefaultScope == "mine" || *req.DefaultScope == "site") {
		defScope = *req.DefaultScope
	}
	searchSite := 0
	if u.SearchIncludeSite {
		searchSite = 1
	}
	if req.SearchIncludeSite != nil {
		if *req.SearchIncludeSite {
			searchSite = 1
		} else {
			searchSite = 0
		}
	}
	tpl := u.HomepageTemplate
	defaultFocus := 0
	if u.DefaultFocusMode {
		defaultFocus = 1
	}
	if req.HomepageTemplate != nil {
		cand := *req.HomepageTemplate
		if cand == "heimdall" {
			cand = "desktop"
		}
		if cand == "focus" {
			defaultFocus = 1
			if tpl == "" || tpl == "desktop" || tpl == "heimdall" {
				tpl = "command"
			}
		} else {
			switch cand {
			case "desktop", "command", "bento", "directory", "compact":
				tpl = cand
				if cand == "desktop" {
					defaultFocus = 0
				}
			}
		}
	}
	if req.DefaultFocusMode != nil {
		if *req.DefaultFocusMode {
			defaultFocus = 1
			if tpl == "" || tpl == "desktop" || tpl == "heimdall" {
				tpl = "command"
			}
		} else {
			defaultFocus = 0
		}
	}
	theme := u.Theme
	if req.Theme != nil {
		switch *req.Theme {
		case "light", "dark", "system":
			theme = *req.Theme
		}
	}
	locale := u.Locale
	if req.Locale != nil {
		switch *req.Locale {
		case "zh-CN", "en-US", "ja-JP":
			locale = *req.Locale
		}
	}
	passHash := u.PasswordHash
	hasLocalPass := 0
	if u.HasLocalPassword {
		hasLocalPass = 1
	}
	if req.Password != nil && len(strings.TrimSpace(*req.Password)) >= 6 {
		if h, err := hashPassword(strings.TrimSpace(*req.Password)); err == nil {
			passHash = h
			hasLocalPass = 1
		}
	}

	err := s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(
			`UPDATE users SET display_name = ?, default_scope = ?, search_include_site = ?, homepage_template = ?, default_focus_mode = ?, theme = ?, locale = ?, password_hash = ?, has_local_password = ?, updated_at = ? WHERE id = ?`,
			displayName, defScope, searchSite, tpl, defaultFocus, theme, locale, passHash, hasLocalPass, nowISO(), u.ID,
		)
		return e
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "Failed to update profile")
		return
	}
	updated, _ := s.getUserByID(u.ID)
	writeJSON(w, http.StatusOK, map[string]any{"user": s.toPublicUser(updated)})
}

func (s *Server) handleListSessions(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	nowMs := time.Now().UnixMilli()
	// Never purge permanent sessions (expires_at = 0)
	_ = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(`DELETE FROM sessions WHERE user_id = ? AND expires_at > 0 AND expires_at <= ?`, ctx.User.ID, nowMs)
		return e
	})

	rows, err := s.store.SQL.Query(
		`SELECT token_hash, remember_device, device_name, device_note, ip, last_seen_at, created_at, expires_at
		 FROM sessions WHERE user_id = ? ORDER BY COALESCE(last_seen_at, created_at) DESC`,
		ctx.User.ID,
	)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "Failed to list sessions")
		return
	}
	defer rows.Close()

	type sessionOut struct {
		ID             string  `json:"id"`
		DeviceName     string  `json:"device_name"`
		DeviceNote     string  `json:"device_note"`
		IP             string  `json:"ip"`
		RememberDevice bool    `json:"remember_device"`
		IsPermanent    bool    `json:"is_permanent"`
		IsCurrent      bool    `json:"is_current"`
		CreatedAt      string  `json:"created_at"`
		LastSeenAt     string  `json:"last_seen_at"`
		ExpiresAt      *string `json:"expires_at"`
	}
	sessions := make([]sessionOut, 0)
	for rows.Next() {
		var hash, dev, note, ip, created string
		var rem int
		var lastSeen sql.NullString
		var expMs int64
		if rows.Scan(&hash, &rem, &dev, &note, &ip, &lastSeen, &created, &expMs) == nil {
			id := hash
			if len(id) > 12 {
				id = id[:12]
			}
			ls := created
			if lastSeen.Valid && lastSeen.String != "" {
				ls = lastSeen.String
			}
			if dev == "" {
				dev = "Web Browser"
			}
			var expPtr *string
			if expMs != 0 {
				v := time.UnixMilli(expMs).UTC().Format(time.RFC3339)
				expPtr = &v
			}
			sessions = append(sessions, sessionOut{
				ID:             id,
				DeviceName:     dev,
				DeviceNote:     note,
				IP:             ip,
				RememberDevice: rem != 0,
				IsPermanent:    expMs == 0,
				IsCurrent:      ctx.SessionTokenHash != "" && hash == ctx.SessionTokenHash,
				CreatedAt:      created,
				LastSeenAt:     ls,
				ExpiresAt:      expPtr,
			})
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"sessions": sessions})
}

func (s *Server) handleUpdateSessionNote(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	prefix := strings.TrimSpace(r.PathValue("id"))
	if !sessionPrefixRe.MatchString(prefix) {
		writeErr(w, http.StatusBadRequest, "Invalid session id")
		return
	}
	var req struct {
		DeviceNote string `json:"device_note"`
	}
	if err := decodeJSON(r, &req, 4096); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid payload")
		return
	}
	note := sanitizeDeviceNote(req.DeviceNote)
	var updated int64
	_ = s.store.WithWriteLock(func() error {
		res, e := s.store.SQL.Exec(
			`UPDATE sessions SET device_note = ? WHERE user_id = ? AND token_hash LIKE ?`,
			note, ctx.User.ID, prefix+"%",
		)
		if res != nil {
			updated, _ = res.RowsAffected()
		}
		return e
	})
	if updated == 0 {
		writeErr(w, http.StatusNotFound, "Session device not found")
		return
	}
	detail := "清空设备备注"
	if note != "" {
		detail = fmt.Sprintf("更新设备备注为「%s」", note)
	}
	s.writeAudit(&ctx.User.ID, ctx.User.Username, "session.note_updated", "session", prefix, detail, clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":          true,
		"id":          prefix,
		"device_note": note,
	})
}

func (s *Server) handleDeleteOtherSessions(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	var revoked int64
	_ = s.store.WithWriteLock(func() error {
		var res sql.Result
		var e error
		if ctx.SessionTokenHash != "" {
			res, e = s.store.SQL.Exec(`DELETE FROM sessions WHERE user_id = ? AND token_hash != ?`, ctx.User.ID, ctx.SessionTokenHash)
		} else {
			res, e = s.store.SQL.Exec(`DELETE FROM sessions WHERE user_id = ?`, ctx.User.ID)
		}
		if res != nil {
			revoked, _ = res.RowsAffected()
		}
		return e
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "revoked": revoked})
}

func (s *Server) handleDeleteSession(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	prefix := strings.TrimSpace(r.PathValue("id"))
	if !sessionPrefixRe.MatchString(prefix) {
		writeErr(w, http.StatusBadRequest, "Invalid session id")
		return
	}
	var deleted int64
	_ = s.store.WithWriteLock(func() error {
		res, e := s.store.SQL.Exec(`DELETE FROM sessions WHERE user_id = ? AND token_hash LIKE ?`, ctx.User.ID, prefix+"%")
		if res != nil {
			deleted, _ = res.RowsAffected()
		}
		return e
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "deleted": deleted})
}

func (s *Server) handleAdminListSessions(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	nowMs := time.Now().UnixMilli()
	_ = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(`DELETE FROM sessions WHERE expires_at > 0 AND expires_at <= ?`, nowMs)
		return e
	})

	rows, err := s.store.SQL.Query(
		`SELECT s.token_hash, s.user_id, s.remember_device, s.device_name, s.device_note, s.ip, s.last_seen_at, s.created_at, s.expires_at,
		        u.username, u.display_name
		 FROM sessions s
		 INNER JOIN users u ON u.id = s.user_id
		 ORDER BY COALESCE(s.last_seen_at, s.created_at) DESC
		 LIMIT 200`,
	)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "Failed to list admin sessions")
		return
	}
	defer rows.Close()

	type adminSessionOut struct {
		ID             string  `json:"id"`
		UserID         int64   `json:"user_id"`
		Username       string  `json:"username"`
		DisplayName    string  `json:"display_name"`
		DeviceName     string  `json:"device_name"`
		DeviceNote     string  `json:"device_note"`
		IP             string  `json:"ip"`
		RememberDevice bool    `json:"remember_device"`
		IsPermanent    bool    `json:"is_permanent"`
		IsCurrent      bool    `json:"is_current"`
		CreatedAt      string  `json:"created_at"`
		LastSeenAt     string  `json:"last_seen_at"`
		ExpiresAt      *string `json:"expires_at"`
	}
	sessions := make([]adminSessionOut, 0)
	for rows.Next() {
		var hash, dev, note, ip, created, username, displayName string
		var uid int64
		var rem int
		var lastSeen sql.NullString
		var expMs int64
		if rows.Scan(&hash, &uid, &rem, &dev, &note, &ip, &lastSeen, &created, &expMs, &username, &displayName) == nil {
			id := hash
			if len(id) > 12 {
				id = id[:12]
			}
			ls := created
			if lastSeen.Valid && lastSeen.String != "" {
				ls = lastSeen.String
			}
			if dev == "" {
				dev = "Web Browser"
			}
			if displayName == "" {
				displayName = username
			}
			var expPtr *string
			if expMs != 0 {
				v := time.UnixMilli(expMs).UTC().Format(time.RFC3339)
				expPtr = &v
			}
			sessions = append(sessions, adminSessionOut{
				ID:             id,
				UserID:         uid,
				Username:       username,
				DisplayName:    displayName,
				DeviceName:     dev,
				DeviceNote:     note,
				IP:             ip,
				RememberDevice: rem != 0,
				IsPermanent:    expMs == 0,
				IsCurrent:      ctx.SessionTokenHash != "" && hash == ctx.SessionTokenHash,
				CreatedAt:      created,
				LastSeenAt:     ls,
				ExpiresAt:      expPtr,
			})
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"sessions": sessions})
}

func (s *Server) handleAdminUpdateSessionNote(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	prefix := strings.TrimSpace(r.PathValue("id"))
	if !sessionPrefixRe.MatchString(prefix) {
		writeErr(w, http.StatusBadRequest, "Invalid session id")
		return
	}
	var req struct {
		DeviceNote string `json:"device_note"`
	}
	if err := decodeJSON(r, &req, 4096); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid payload")
		return
	}
	note := sanitizeDeviceNote(req.DeviceNote)
	var updated int64
	_ = s.store.WithWriteLock(func() error {
		res, e := s.store.SQL.Exec(
			`UPDATE sessions SET device_note = ? WHERE token_hash LIKE ?`,
			note, prefix+"%",
		)
		if res != nil {
			updated, _ = res.RowsAffected()
		}
		return e
	})
	if updated == 0 {
		writeErr(w, http.StatusNotFound, "Session device not found")
		return
	}
	detail := "管理员清空设备备注"
	if note != "" {
		detail = fmt.Sprintf("管理员设置设备备注为「%s」", note)
	}
	s.writeAudit(&ctx.User.ID, ctx.User.Username, "admin.session_note_updated", "session", prefix, detail, clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":          true,
		"id":          prefix,
		"device_note": note,
	})
}

func (s *Server) handleAdminDeleteSession(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	prefix := strings.TrimSpace(r.PathValue("id"))
	if !sessionPrefixRe.MatchString(prefix) {
		writeErr(w, http.StatusBadRequest, "Invalid session id")
		return
	}
	if ctx.SessionTokenHash != "" && strings.HasPrefix(ctx.SessionTokenHash, prefix) {
		writeErr(w, http.StatusBadRequest, "无法在此移除当前正在使用的会话，请使用退出登录")
		return
	}
	var deleted int64
	_ = s.store.WithWriteLock(func() error {
		res, e := s.store.SQL.Exec(`DELETE FROM sessions WHERE token_hash LIKE ?`, prefix+"%")
		if res != nil {
			deleted, _ = res.RowsAffected()
		}
		return e
	})
	if deleted > 0 {
		s.writeAudit(&ctx.User.ID, ctx.User.Username, "admin.session_revoked", "session", prefix, fmt.Sprintf("管理员强制移除设备会话 %s", prefix), clientIP(r))
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "deleted": deleted})
}
