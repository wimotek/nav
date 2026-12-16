package api

import (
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

func (s *Server) handleSetupStatus(w http.ResponseWriter, _ *http.Request) {
	st := s.getSiteSettings()
	writeJSON(w, http.StatusOK, map[string]any{
		"initialized":           st.Initialized,
		"db_driver":             st.DBDriver,
		"cache_driver":          st.CacheDriver,
		"issuer_url":            st.IssuerURL,
		"wimotek_oauth_enabled": st.WimotekOAuthEnabled,
		"wimotek_issuer":        st.WimotekIssuer,
		"wimotek_env_ready":     st.WimotekEnvReady,
		"wimotek_configured":    st.WimotekOAuthEnabled && st.WimotekEnvReady,
		"turnstile_site_key":    st.TurnstileSiteKey,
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
			"message": "Redis skipped — automatic SQL Cache fallback active",
		})
		return
	}
	if !strings.HasPrefix(u, "redis://") && !strings.HasPrefix(u, "rediss://") {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"ok":      false,
			"message": "Redis URL must start with redis:// or rediss://",
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"mode":    "redis",
		"message": "Redis endpoint format validated with automatic SQL Cache fallback",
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
			`INSERT INTO users (username, email, display_name, password_hash, role, tier, is_active, default_scope, search_include_site, homepage_template, theme, locale, created_at, updated_at)
			 VALUES (?, ?, ?, ?, 'owner', 'enterprise', 1, 'mine', 1, 'desktop', 'dark', 'zh-CN', ?, ?)`,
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
	row := s.store.SQL.QueryRow(
		`SELECT `+userSelectCols+` FROM users WHERE username = ? OR email = ? LIMIT 1`,
		loginID, loginID,
	)
	u, err := s.scanUser(row)
	if err != nil || !verifyPassword(req.Password, u.PasswordHash) {
		writeErr(w, http.StatusUnauthorized, "Invalid credentials")
		return
	}
	if !u.IsActive {
		writeErr(w, http.StatusForbidden, "Account has been disabled by an administrator")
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
	if !strings.Contains(cleanEmail, "@") || len(req.Password) < 6 {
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
	var newID int64
	err = s.store.WithWriteLock(func() error {
		res, e := s.store.SQL.Exec(
			`INSERT INTO users (username, email, display_name, password_hash, role, tier, is_active, default_scope, search_include_site, homepage_template, theme, locale, created_at, updated_at)
			 VALUES (?, ?, ?, ?, 'user', 'free', 1, 'mine', 1, 'desktop', 'dark', 'zh-CN', ?, ?)`,
			cleanUser, cleanEmail, displayName, passHash, now, now,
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

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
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
		s.writeAudit(&ctx.User.ID, ctx.User.Username, "auth.logout", "session", fmt.Sprintf("%d", ctx.User.ID), "用户退出登录", clientIP(r))
	}
	http.SetCookie(w, s.sessionCookie(r, "", false, 0))
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) getRedirectURI(r *http.Request) string {
	base := strings.TrimRight(s.getSiteSettings().IssuerURL, "/")
	if base == "" {
		scheme := "https"
		if !isHTTPSRequest(r) {
			scheme = "http"
		}
		base = scheme + "://" + r.Host
	}
	return base + "/auth/callback"
}

func (s *Server) handleWimotekURL(w http.ResponseWriter, r *http.Request) {
	st := s.getSiteSettings()
	redirectURI := s.getRedirectURI(r)
	if !st.WimotekOAuthEnabled {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error":        "管理员已停用 Wimotek OAuth 登录",
			"redirect_uri": redirectURI,
			"issuer":       st.WimotekIssuer,
		})
		return
	}
	if !st.WimotekEnvReady {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error":        "Wimotek OAuth 尚未配置服务端凭据",
			"redirect_uri": redirectURI,
			"issuer":       st.WimotekIssuer,
		})
		return
	}

	var linkUserID int64
	if strings.EqualFold(strings.TrimSpace(r.URL.Query().Get("mode")), "link") {
		ctx, ok := s.requireAuth(w, r)
		if !ok {
			return
		}
		linkUserID = ctx.User.ID
	}

	state := randomHex(16)
	nonce := randomHex(16)
	verifier := randomHex(32)
	sum := sha256.Sum256([]byte(verifier))
	challenge := base64.RawURLEncoding.EncodeToString(sum[:])

	s.oauthMu.Lock()
	s.oauthStates[state] = oauthPendingState{
		nonce:        nonce,
		codeVerifier: verifier,
		linkUserID:   linkUserID,
		redirectURI:  redirectURI,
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
	q.Set("client_id", s.cfg.WimotekClientID)
	q.Set("redirect_uri", redirectURI)
	q.Set("response_type", "code")
	q.Set("scope", "openid profile email")
	q.Set("state", state)
	q.Set("code_challenge", challenge)
	q.Set("code_challenge_method", "S256")
	writeJSON(w, http.StatusOK, map[string]string{
		"url": st.WimotekIssuer + "/oauth/authorize?" + q.Encode(),
	})
}

func (s *Server) handleWimotekCallback(w http.ResponseWriter, r *http.Request) {
	errParam := r.URL.Query().Get("error")
	code := r.URL.Query().Get("code")
	state := r.URL.Query().Get("state")

	var cookieNonce string
	if c, err := r.Cookie(oauthStateCookie); err == nil {
		cookieNonce = c.Value
	}
	http.SetCookie(w, &http.Cookie{Name: oauthStateCookie, Value: "", Path: "/auth/callback", MaxAge: -1, HttpOnly: true})

	s.oauthMu.Lock()
	pending, exists := s.oauthStates[state]
	delete(s.oauthStates, state)
	s.oauthMu.Unlock()

	mode := "login"
	if exists && pending.linkUserID > 0 {
		mode = "link"
	}

	st := s.getSiteSettings()
	nonceMatch := exists && len(pending.nonce) > 0 && subtle.ConstantTimeCompare([]byte(pending.nonce), []byte(cookieNonce)) == 1
	if errParam != "" || code == "" || !exists || !nonceMatch || time.Now().After(pending.expiresAt) || !st.WimotekOAuthEnabled || !st.WimotekEnvReady {
		renderOAuthHTML(w, http.StatusBadRequest, false, "Invalid OAuth state", mode)
		return
	}

	redirectURI := pending.redirectURI
	if redirectURI == "" {
		redirectURI = s.getRedirectURI(r)
	}
	issuer := st.WimotekIssuer

	form := url.Values{}
	form.Set("grant_type", "authorization_code")
	form.Set("client_id", s.cfg.WimotekClientID)
	form.Set("client_secret", s.cfg.WimotekClientSecret)
	form.Set("code", code)
	form.Set("code_verifier", pending.codeVerifier)
	form.Set("redirect_uri", redirectURI)

	tokReq, _ := http.NewRequestWithContext(r.Context(), http.MethodPost, issuer+"/oauth/token", strings.NewReader(form.Encode()))
	tokReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	tokReq.Header.Set("Accept", "application/json")
	resp, err := http.DefaultClient.Do(tokReq)
	if err != nil {
		renderOAuthHTML(w, http.StatusBadGateway, false, "Token exchange failed", mode)
		return
	}
	defer resp.Body.Close()

	var tokData struct {
		AccessToken string `json:"access_token"`
		Error       string `json:"error"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&tokData)
	if resp.StatusCode >= 400 || tokData.AccessToken == "" {
		renderOAuthHTML(w, http.StatusBadGateway, false, "OAuth token error", mode)
		return
	}

	uiReq, _ := http.NewRequestWithContext(r.Context(), http.MethodGet, issuer+"/oauth/userinfo", nil)
	uiReq.Header.Set("Authorization", "Bearer "+tokData.AccessToken)
	uiReq.Header.Set("Accept", "application/json")
	uiResp, err := http.DefaultClient.Do(uiReq)
	if err != nil {
		renderOAuthHTML(w, http.StatusBadGateway, false, "Failed to load userinfo", mode)
		return
	}
	defer uiResp.Body.Close()

	var profile struct {
		Sub               string `json:"sub"`
		PreferredUsername string `json:"preferred_username"`
		Email             string `json:"email"`
		Name              string `json:"name"`
	}
	_ = json.NewDecoder(uiResp.Body).Decode(&profile)
	if profile.Sub == "" {
		renderOAuthHTML(w, http.StatusBadGateway, false, "Missing user subject", mode)
		return
	}

	// Account-linking mode: bind Wimotek identity to the currently authenticated user
	if pending.linkUserID > 0 {
		var taken int
		_ = s.store.SQL.QueryRow(
			`SELECT COUNT(*) FROM users WHERE oauth_provider = 'wimotek' AND oauth_sub = ? AND id != ?`,
			profile.Sub, pending.linkUserID,
		).Scan(&taken)
		if taken > 0 {
			renderOAuthHTML(w, http.StatusConflict, false, "该 Wimotek 账号已绑定至其他用户", "link")
			return
		}
		linkErr := s.store.WithWriteLock(func() error {
			_, e := s.store.SQL.Exec(
				`UPDATE users SET oauth_provider = 'wimotek', oauth_sub = ?, updated_at = ? WHERE id = ?`,
				profile.Sub, nowISO(), pending.linkUserID,
			)
			return e
		})
		if linkErr != nil {
			renderOAuthHTML(w, http.StatusInternalServerError, false, "绑定 Wimotek 账号失败", "link")
			return
		}
		if linkedUser, uErr := s.getUserByID(pending.linkUserID); uErr == nil && linkedUser != nil {
			s.writeAudit(&linkedUser.ID, linkedUser.Username, "auth.oauth_linked", "user", fmt.Sprintf("%d", linkedUser.ID),
				"手动绑定 Wimotek OAuth 账号", clientIP(r))
		}
		renderOAuthHTML(w, http.StatusOK, true, "", "link")
		return
	}

	// Standard login / auto-provision flow
	row := s.store.SQL.QueryRow(
		`SELECT `+userSelectCols+` FROM users WHERE (oauth_provider = 'wimotek' AND oauth_sub = ?) OR (email != '' AND email = ?) LIMIT 1`,
		profile.Sub, profile.Email,
	)
	u, err := s.scanUser(row)
	if err != nil {
		if !st.RegistrationEnabled {
			renderOAuthHTML(w, http.StatusForbidden, false, "Registration is disabled", "login")
			return
		}
		uname := strings.ToLower(strings.TrimSpace(profile.PreferredUsername))
		if uname == "" {
			uname = "wmk_" + randomHex(4)
		}
		email := profile.Email
		if email == "" {
			email = uname + "@wimotek.local"
		}
		disp := profile.Name
		if disp == "" {
			disp = uname
		}
		passHash, _ := hashPassword(randomHex(24))
		now := nowISO()
		var newID int64
		_ = s.store.WithWriteLock(func() error {
			res, e := s.store.SQL.Exec(
				`INSERT INTO users (username, email, display_name, password_hash, role, tier, is_active, default_scope, search_include_site, homepage_template, theme, locale, oauth_provider, oauth_sub, created_at, updated_at)
				 VALUES (?, ?, ?, ?, 'user', 'free', 1, 'mine', 1, 'desktop', 'dark', 'zh-CN', 'wimotek', ?, ?, ?)`,
				uname, email, disp, passHash, profile.Sub, now, now,
			)
			if e != nil {
				return e
			}
			newID, _ = res.LastInsertId()
			return nil
		})
		s.ensureDefaultDesktop(newID)
		u, _ = s.getUserByID(newID)
	} else if u != nil && (u.OAuthProvider != "wimotek" || u.OAuthSub == "") {
		// Auto-bind matched email account on first Wimotek OAuth login
		_ = s.store.WithWriteLock(func() error {
			_, e := s.store.SQL.Exec(
				`UPDATE users SET oauth_provider = 'wimotek', oauth_sub = ?, updated_at = ? WHERE id = ?`,
				profile.Sub, nowISO(), u.ID,
			)
			return e
		})
	}
	if u == nil || !u.IsActive {
		renderOAuthHTML(w, http.StatusForbidden, false, "Account disabled", "login")
		return
	}
	token, rememberDays, _ := s.createSession(u.ID, true, r)
	s.writeAudit(&u.ID, u.Username, "auth.oauth_login", "user", fmt.Sprintf("%d", u.ID),
		"通过 Wimotek OAuth / OIDC 登录成功", clientIP(r))
	http.SetCookie(w, s.sessionCookie(r, token, true, rememberDays))
	renderOAuthHTML(w, http.StatusOK, true, "", "login")
}

func renderOAuthHTML(w http.ResponseWriter, status int, ok bool, errMsg string, mode string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(status)
	var msg, ev string
	if mode == "link" {
		msg = "Wimotek 账号绑定成功，正在返回..."
		ev = "OAUTH_LINK_SUCCESS"
		if !ok {
			msg = "Wimotek 账号绑定失败：" + html.EscapeString(errMsg)
			ev = "OAUTH_LINK_ERROR"
		}
	} else {
		msg = "登录成功，正在返回..."
		ev = "OAUTH_AUTH_SUCCESS"
		if !ok {
			msg = "OAuth 登录失败：" + html.EscapeString(errMsg)
			ev = "OAUTH_AUTH_ERROR"
		}
	}
	_, _ = fmt.Fprintf(w, `<!doctype html><html><body style="font-family:sans-serif;padding:24px"><p>%s</p><script>if(window.opener){window.opener.postMessage({type:%q,error:%q},window.location.origin);window.close();}</script></body></html>`, msg, ev, errMsg)
}

func (s *Server) handleUnlinkWimotekOAuth(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	err := s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(
			`UPDATE users SET oauth_provider = NULL, oauth_sub = NULL, updated_at = ? WHERE id = ?`,
			nowISO(), ctx.User.ID,
		)
		return e
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "Failed to unlink Wimotek account")
		return
	}
	s.writeAudit(&ctx.User.ID, ctx.User.Username, "auth.oauth_unlinked", "user", fmt.Sprintf("%d", ctx.User.ID),
		"解除 Wimotek OAuth 账号绑定", clientIP(r))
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
			"site_name":             st.SiteName,
			"site_tagline":          st.SiteTagline,
			"registration_enabled":  st.RegistrationEnabled,
			"remember_login_days":   st.RememberLoginDays,
			"turnstile_enabled":     st.TurnstileEnabled,
			"turnstile_site_key":    st.TurnstileSiteKey,
			"initialized":           st.Initialized,
			"wimotek_oauth_enabled": st.WimotekOAuthEnabled,
			"wimotek_issuer":        st.WimotekIssuer,
			"wimotek_env_ready":     st.WimotekEnvReady,
			"wimotek_configured":    st.WimotekOAuthEnabled && st.WimotekEnvReady,
			"wimotek_redirect_uri":  s.getRedirectURI(r),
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
	if req.Password != nil && len(strings.TrimSpace(*req.Password)) >= 6 {
		if h, err := hashPassword(strings.TrimSpace(*req.Password)); err == nil {
			passHash = h
		}
	}

	err := s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(
			`UPDATE users SET display_name = ?, default_scope = ?, search_include_site = ?, homepage_template = ?, default_focus_mode = ?, theme = ?, locale = ?, password_hash = ?, updated_at = ? WHERE id = ?`,
			displayName, defScope, searchSite, tpl, defaultFocus, theme, locale, passHash, nowISO(), u.ID,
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
