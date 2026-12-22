package api

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"html"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/wimotek/nav/internal/probe"
)

var (
	domainFqdnRe = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$`)
	netscapeARe  = regexp.MustCompile(`(?is)<a\b[^>]*href="([^"]+)"[^>]*>(.*?)</a>`)
	htmlTagRe    = regexp.MustCompile(`<[^>]+>`)
)

// ============================================================
// CUSTOM DOMAINS (/api/domains/me, /api/domain/resolve)
// ============================================================

type CustomDomainInfo struct {
	ID                int64   `json:"id"`
	Domain            string  `json:"domain"`
	Status            string  `json:"status"`
	VerificationToken string  `json:"verification_token"`
	TXTHost           string  `json:"txt_host"`
	TXTValue          string  `json:"txt_value"`
	CNAMEHost         string  `json:"cname_host"`
	CNAMETarget       string  `json:"cname_target"`
	VerifiedAt        *string `json:"verified_at"`
	LastCheckedAt     *string `json:"last_checked_at"`
	LastError         *string `json:"last_error"`
	CreatedAt         string  `json:"created_at"`
}

func (s *Server) extractTargetHost() string {
	raw := strings.TrimSpace(s.getSiteSettings().IssuerURL)
	if u, err := url.Parse(raw); err == nil && u.Hostname() != "" {
		return strings.ToLower(u.Hostname())
	}
	return "nav.example.com"
}

func (s *Server) getUserDomain(userID int64) *CustomDomainInfo {
	var d CustomDomainInfo
	var verAt, chkAt, lastErr sql.NullString
	err := s.store.SQL.QueryRow(
		`SELECT id, domain, status, verification_token, verified_at, last_checked_at, last_error, created_at
		 FROM custom_domains WHERE user_id = ?`, userID,
	).Scan(&d.ID, &d.Domain, &d.Status, &d.VerificationToken, &verAt, &chkAt, &lastErr, &d.CreatedAt)
	if err != nil {
		return nil
	}
	if verAt.Valid && verAt.String != "" {
		v := verAt.String
		d.VerifiedAt = &v
	}
	if chkAt.Valid && chkAt.String != "" {
		v := chkAt.String
		d.LastCheckedAt = &v
	}
	if lastErr.Valid && lastErr.String != "" {
		v := lastErr.String
		d.LastError = &v
	}
	d.TXTHost = "_nav-verify." + d.Domain
	d.TXTValue = d.VerificationToken
	d.CNAMEHost = d.Domain
	d.CNAMETarget = s.extractTargetHost()
	return &d
}

func (s *Server) handleGetMyDomain(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"domain":       s.getUserDomain(ctx.User.ID),
		"target_cname": s.extractTargetHost(),
	})
}

func (s *Server) handleBindMyDomain(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	var req struct {
		Domain string `json:"domain"`
	}
	if err := decodeJSON(r, &req, 4096); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid payload")
		return
	}
	dom := strings.TrimRight(strings.ToLower(strings.TrimSpace(req.Domain)), ".")
	if dom == "" || !domainFqdnRe.MatchString(dom) || strings.HasSuffix(dom, ".local") || strings.HasSuffix(dom, ".internal") {
		writeErr(w, http.StatusBadRequest, "请输入有效的公网域名（如 nav.yourdomain.com）")
		return
	}
	var taken int
	_ = s.store.SQL.QueryRow(`SELECT COUNT(*) FROM custom_domains WHERE domain = ? AND user_id != ?`, dom, ctx.User.ID).Scan(&taken)
	if taken > 0 {
		writeErr(w, http.StatusConflict, "该域名已被其他账号绑定")
		return
	}

	token := "nav-verify-" + randomHex(12)
	now := nowISO()
	_ = s.store.WithWriteLock(func() error {
		_, _ = s.store.SQL.Exec(`DELETE FROM custom_domains WHERE user_id = ?`, ctx.User.ID)
		_, e := s.store.SQL.Exec(
			`INSERT INTO custom_domains (user_id, domain, verification_token, status, created_at, updated_at) VALUES (?, ?, ?, 'pending', ?, ?)`,
			ctx.User.ID, dom, token, now, now,
		)
		return e
	})
	writeJSON(w, http.StatusOK, map[string]any{"domain": s.getUserDomain(ctx.User.ID)})
}

func (s *Server) handleVerifyMyDomain(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	dom := s.getUserDomain(ctx.User.ID)
	if dom == nil {
		writeErr(w, http.StatusNotFound, "尚未绑定自定义域名")
		return
	}

	verified := false
	method := ""
	detail := ""
	if cname, err := net.LookupCNAME(dom.Domain); err == nil {
		clean := strings.TrimRight(strings.ToLower(cname), ".")
		if clean == dom.CNAMETarget {
			verified = true
			method = "cname"
			detail = "CNAME 已正确指向 " + dom.CNAMETarget
		}
	}
	if !verified {
		if txts, err := net.LookupTXT(dom.TXTHost); err == nil {
			for _, t := range txts {
				if strings.TrimSpace(t) == dom.VerificationToken {
					verified = true
					method = "txt"
					detail = "TXT 校验记录匹配成功"
					break
				}
			}
		}
	}
	now := nowISO()
	if verified {
		_ = s.store.WithWriteLock(func() error {
			_, e := s.store.SQL.Exec(
				`UPDATE custom_domains SET status = 'verified', verified_at = ?, last_checked_at = ?, last_error = NULL, updated_at = ? WHERE user_id = ?`,
				now, now, now, ctx.User.ID,
			)
			return e
		})
	} else {
		detail = fmt.Sprintf("未检测到有效的 DNS 解析：请添加指向 %s 的 CNAME 记录，如开启 CDN 代理也可配置备用 TXT 记录（%s）验证", dom.CNAMETarget, dom.TXTHost)
		_ = s.store.WithWriteLock(func() error {
			_, e := s.store.SQL.Exec(
				`UPDATE custom_domains SET last_checked_at = ?, last_error = ?, updated_at = ? WHERE user_id = ?`,
				now, detail, now, ctx.User.ID,
			)
			return e
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"verified": verified,
		"method":   method,
		"detail":   detail,
		"domain":   s.getUserDomain(ctx.User.ID),
	})
}

func (s *Server) handleDeleteMyDomain(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	_ = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(`DELETE FROM custom_domains WHERE user_id = ?`, ctx.User.ID)
		return e
	})
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleResolveDomain(w http.ResponseWriter, r *http.Request) {
	ctx := s.authenticate(r)
	qDom := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("domain")))
	if qDom == "" {
		host := strings.ToLower(r.Host)
		if idx := strings.Index(host, ":"); idx > 0 {
			host = host[:idx]
		}
		qDom = host
	}
	if qDom == "" || qDom == "localhost" || qDom == "127.0.0.1" {
		writeJSON(w, http.StatusOK, map[string]any{"matched": false})
		return
	}
	var userID int64
	var status string
	err := s.store.SQL.QueryRow(`SELECT user_id, status FROM custom_domains WHERE domain = ? LIMIT 1`, qDom).Scan(&userID, &status)
	if err != nil || status != "verified" {
		writeJSON(w, http.StatusOK, map[string]any{"matched": false})
		return
	}
	u, err := s.getUserByID(userID)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"matched": false})
		return
	}
	isOwnerViewer := ctx.User != nil && ctx.User.ID == u.ID
	writeJSON(w, http.StatusOK, map[string]any{
		"matched":         true,
		"domain":          qDom,
		"user":            s.toPublicUser(u),
		"groups":          s.listGroups(u.ID),
		"bookmarks":       s.listBookmarks(u.ID, !isOwnerViewer),
		"is_owner_viewer": isOwnerViewer,
	})
}

// ============================================================
// API TOKENS (/api/tokens)
// ============================================================

func (s *Server) handleListTokens(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	rows, err := s.store.SQL.Query(
		`SELECT id, name, token_prefix, scopes, last_used_at, expires_at, created_at
		 FROM api_tokens WHERE user_id = ? ORDER BY id DESC`, ctx.User.ID,
	)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "Failed to list tokens")
		return
	}
	defer rows.Close()

	type tokInfo struct {
		ID          int64   `json:"id"`
		Name        string  `json:"name"`
		TokenPrefix string  `json:"token_prefix"`
		Scopes      string  `json:"scopes"`
		LastUsedAt  *string `json:"last_used_at"`
		ExpiresAt   *string `json:"expires_at"`
		CreatedAt   string  `json:"created_at"`
	}
	out := make([]tokInfo, 0)
	for rows.Next() {
		var t tokInfo
		var lastUsed, exp sql.NullString
		if rows.Scan(&t.ID, &t.Name, &t.TokenPrefix, &t.Scopes, &lastUsed, &exp, &t.CreatedAt) == nil {
			if lastUsed.Valid && lastUsed.String != "" {
				v := lastUsed.String
				t.LastUsedAt = &v
			}
			if exp.Valid && exp.String != "" {
				v := exp.String
				t.ExpiresAt = &v
			}
			out = append(out, t)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"tokens": out})
}

func (s *Server) handleCreateToken(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	if allowed, used, limit := s.checkPersonalQuota(ctx.User, "api_tokens"); !allowed {
		writeJSON(w, http.StatusForbidden, map[string]any{
			"code":  "quota_exceeded",
			"field": "api_tokens",
			"used":  used,
			"limit": limit,
			"error": "API token quota exceeded",
		})
		return
	}
	var req struct {
		Name   string `json:"name"`
		Scopes string `json:"scopes"`
	}
	if err := decodeJSON(r, &req, 4096); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid payload")
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = "API Token"
	}
	scopes := sanitizeTokenScopes(req.Scopes, ctx.User.Role)
	rawToken := "nav_pat_" + randomHex(24)
	prefix := rawToken[:14]
	hash := sha256Hex(rawToken)
	now := nowISO()
	var newID int64
	err := s.store.WithWriteLock(func() error {
		res, e := s.store.SQL.Exec(
			`INSERT INTO api_tokens (user_id, name, token_prefix, token_hash, scopes, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
			ctx.User.ID, name, prefix, hash, scopes, now,
		)
		if e != nil {
			return e
		}
		newID, _ = res.LastInsertId()
		return nil
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "Failed to create API token")
		return
	}
	s.writeAudit(&ctx.User.ID, ctx.User.Username, "token.created", "api_token", fmt.Sprintf("%d", newID),
		fmt.Sprintf("签发 API 令牌「%s」(%s... · %s)", name, prefix, scopes), clientIP(r))
	writeJSON(w, http.StatusCreated, map[string]any{
		"id":           newID,
		"name":         name,
		"token_prefix": prefix,
		"raw_token":    rawToken,
		"scopes":       scopes,
		"created_at":   now,
	})
}

func (s *Server) handleDeleteToken(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "Invalid token ID")
		return
	}
	_ = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(`DELETE FROM api_tokens WHERE id = ? AND user_id = ?`, id, ctx.User.ID)
		return e
	})
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// ============================================================
// IMPORT & EXPORT (/api/import, /api/export)
// ============================================================

func (s *Server) handleImport(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	var req struct {
		Format  string `json:"format"`
		Scope   string `json:"scope"`
		Content string `json:"content"`
		GroupID *int64 `json:"group_id"`
	}
	if err := decodeJSON(r, &req, 4*1024*1024); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid payload")
		return
	}
	targetUID := ctx.User.ID
	if req.Scope == "site" {
		if ctx.User.Role != "owner" && ctx.User.Role != "admin" {
			writeErr(w, http.StatusForbidden, "Admin privileges required")
			return
		}
		targetUID = 0
	}

	type importRow struct {
		Title       string
		URL         string
		Description string
	}
	var items []importRow
	if req.Format == "json" {
		var parsed struct {
			Bookmarks []struct {
				Title       string `json:"title"`
				URL         string `json:"url"`
				Description string `json:"description"`
			} `json:"bookmarks"`
		}
		if err := json.Unmarshal([]byte(req.Content), &parsed); err == nil {
			for _, b := range parsed.Bookmarks {
				items = append(items, importRow{Title: b.Title, URL: b.URL, Description: b.Description})
			}
		}
	} else {
		matches := netscapeARe.FindAllStringSubmatch(req.Content, -1)
		for _, m := range matches {
			if len(m) >= 3 {
				href := html.UnescapeString(strings.TrimSpace(m[1]))
				title := strings.TrimSpace(html.UnescapeString(htmlTagRe.ReplaceAllString(m[2], "")))
				items = append(items, importRow{Title: title, URL: href})
			}
		}
	}

	imported, skipped := 0, 0
	now := nowISO()
	_ = s.store.WithWriteLock(func() error {
		for _, it := range items {
			if !isValidHTTPURL(it.URL) {
				skipped++
				continue
			}
			canon := canonicalizeURL(it.URL)
			var exists int
			_ = s.store.SQL.QueryRow(`SELECT COUNT(*) FROM bookmarks WHERE user_id = ? AND canonical_url = ?`, targetUID, canon).Scan(&exists)
			if exists > 0 {
				skipped++
				continue
			}
			title := it.Title
			if title == "" {
				title = it.URL
			}
			res, err := s.store.SQL.Exec(
				`INSERT INTO bookmarks (user_id, title, url, canonical_url, description, icon_url, is_public, sort_order, health_status, created_at, updated_at)
				 VALUES (?, ?, ?, ?, ?, ?, 1, 0, 'unknown', ?, ?)`,
				targetUID, title, it.URL, canon, it.Description, generateInitialIconURI(title), now, now,
			)
			if err != nil {
				skipped++
				continue
			}
			newID, _ := res.LastInsertId()
			_ = s.syncBookmarkLinks(newID, it.URL, nil)
			if req.GroupID != nil && *req.GroupID > 0 {
				_, _ = s.store.SQL.Exec(`INSERT OR IGNORE INTO bookmark_groups (bookmark_id, group_id) VALUES (?, ?)`, newID, *req.GroupID)
			}
			imported++
		}
		return nil
	})
	writeJSON(w, http.StatusOK, map[string]int{"imported": imported, "skipped": skipped})
}

func (s *Server) handleExport(w http.ResponseWriter, r *http.Request) {
	ctx := s.authenticate(r)
	format := r.URL.Query().Get("format")
	scope := r.URL.Query().Get("scope")
	targetUID := int64(0)
	if scope == "mine" && ctx.User != nil {
		targetUID = ctx.User.ID
	}
	bms := s.listBookmarks(targetUID, false)
	groups := s.listGroups(targetUID)

	if format == "json" {
		w.Header().Set("Content-Disposition", `attachment; filename="nav-bookmarks.json"`)
		writeJSON(w, http.StatusOK, map[string]any{
			"exported_at": nowISO(),
			"groups":      groups,
			"bookmarks":   bms,
		})
		return
	}

	var buf bytes.Buffer
	buf.WriteString("<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV=\"Content-Type\" CONTENT=\"text/html; charset=UTF-8\">\n<TITLE>nav Bookmarks</TITLE>\n<H1>nav Bookmarks</H1>\n<DL><p>\n")
	for _, b := range bms {
		fmt.Fprintf(&buf, "  <DT><A HREF=\"%s\">%s</A>\n", html.EscapeString(b.URL), html.EscapeString(b.Title))
	}
	buf.WriteString("</DL><p>\n")
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="nav-bookmarks.html"`)
	_, _ = w.Write(buf.Bytes())
}

// ============================================================
// ADMIN CONSOLE (USERS, SETTINGS, ANALYTICS, AUDIT, CRONS, QUALITY, WEBHOOKS)
// ============================================================

func (s *Server) handleAdminListUsers(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	rows, err := s.store.SQL.Query(`SELECT ` + userSelectCols + ` FROM users ORDER BY id ASC`)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "Failed to list users")
		return
	}
	rawUsers := make([]*UserRecord, 0)
	for rows.Next() {
		if u, err := s.scanUser(rows); err == nil {
			rawUsers = append(rawUsers, u)
		}
	}
	// Release the SQLite connection BEFORE toPublicUser runs follow-up queries (prevents pool deadlock)
	_ = rows.Close()

	users := make([]PublicUser, 0, len(rawUsers))
	for _, u := range rawUsers {
		users = append(users, s.toPublicUser(u))
	}
	writeJSON(w, http.StatusOK, map[string]any{"users": users})
}

func (s *Server) handleAdminCreateUser(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	var req struct {
		Username    string `json:"username"`
		Email       string `json:"email"`
		DisplayName string `json:"display_name"`
		Password    string `json:"password"`
		Role        string `json:"role"`
		Tier        string `json:"tier"`
	}
	if err := decodeJSON(r, &req, 16384); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid payload")
		return
	}
	uname := strings.ToLower(strings.TrimSpace(req.Username))
	email := strings.ToLower(strings.TrimSpace(req.Email))
	if uname == "" || !strings.Contains(email, "@") || len(req.Password) < 6 {
		writeErr(w, http.StatusBadRequest, "Valid username, email, and password (min 6 chars) required")
		return
	}
	role := "user"
	if req.Role == "admin" && ctx.User.Role == "owner" {
		role = "admin"
	}
	tier := "free"
	if req.Tier == "pro" || req.Tier == "enterprise" {
		tier = req.Tier
	}
	disp := strings.TrimSpace(req.DisplayName)
	if disp == "" {
		disp = uname
	}
	passHash, err := hashPassword(req.Password)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "Failed to hash password")
		return
	}
	now := nowISO()
	var newID int64
	err = s.store.WithWriteLock(func() error {
		res, e := s.store.SQL.Exec(
			`INSERT INTO users (username, email, display_name, password_hash, has_local_password, role, tier, is_active, default_scope, search_include_site, homepage_template, theme, locale, created_at, updated_at)
			 VALUES (?, ?, ?, ?, 1, ?, ?, 1, 'mine', 1, 'desktop', 'system', 'zh-CN', ?, ?)`,
			uname, email, disp, passHash, role, tier, now, now,
		)
		if e != nil {
			return e
		}
		newID, _ = res.LastInsertId()
		return nil
	})
	if err != nil {
		writeErr(w, http.StatusConflict, "Username or email already exists")
		return
	}
	s.ensureDefaultDesktop(newID)
	u, _ := s.getUserByID(newID)
	writeJSON(w, http.StatusCreated, map[string]any{"user": s.toPublicUser(u)})
}

func (s *Server) handleAdminUpdateUser(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "Invalid user ID")
		return
	}
	target, err := s.getUserByID(id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "User not found")
		return
	}
	if target.Role == "owner" && ctx.User.Role != "owner" {
		writeErr(w, http.StatusForbidden, "Cannot modify owner account")
		return
	}
	var req struct {
		DisplayName   *string `json:"display_name"`
		Role          *string `json:"role"`
		Tier          *string `json:"tier"`
		IsActive      *bool   `json:"is_active"`
		EmailVerified *bool   `json:"email_verified"`
		Password      *string `json:"password"`
	}
	if err := decodeJSON(r, &req, 16384); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid payload")
		return
	}
	if id == ctx.User.ID && req.IsActive != nil && !*req.IsActive {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"code":  "self_lockout",
			"error": "管理员不能禁用自己当前登录的账号",
		})
		return
	}
	now := nowISO()
	_ = s.store.WithWriteLock(func() error {
		if req.DisplayName != nil && strings.TrimSpace(*req.DisplayName) != "" {
			_, _ = s.store.SQL.Exec(`UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?`, strings.TrimSpace(*req.DisplayName), now, id)
		}
		if req.Role != nil && target.Role != "owner" && ctx.User.Role == "owner" {
			if *req.Role == "admin" || *req.Role == "user" {
				_, _ = s.store.SQL.Exec(`UPDATE users SET role = ?, updated_at = ? WHERE id = ?`, *req.Role, now, id)
			}
		}
		if req.Tier != nil && (*req.Tier == "free" || *req.Tier == "pro" || *req.Tier == "enterprise") {
			_, _ = s.store.SQL.Exec(`UPDATE users SET tier = ?, updated_at = ? WHERE id = ?`, *req.Tier, now, id)
		}
		if req.IsActive != nil && target.Role != "owner" {
			v := 0
			if *req.IsActive {
				v = 1
			}
			_, _ = s.store.SQL.Exec(`UPDATE users SET is_active = ?, updated_at = ? WHERE id = ?`, v, now, id)
			if v == 0 {
				_, _ = s.store.SQL.Exec(`DELETE FROM sessions WHERE user_id = ?`, id)
			}
		}
		if req.EmailVerified != nil {
			if *req.EmailVerified {
				_, _ = s.store.SQL.Exec(`UPDATE users SET email_verified = 1, email_verified_at = ?, updated_at = ? WHERE id = ?`, now, now, id)
			} else {
				_, _ = s.store.SQL.Exec(`UPDATE users SET email_verified = 0, email_verified_at = NULL, updated_at = ? WHERE id = ?`, now, id)
			}
		}
		if req.Password != nil && len(strings.TrimSpace(*req.Password)) >= 6 {
			if h, err := hashPassword(strings.TrimSpace(*req.Password)); err == nil {
				_, _ = s.store.SQL.Exec(`UPDATE users SET password_hash = ?, has_local_password = 1, updated_at = ? WHERE id = ?`, h, now, id)
			}
		}
		return nil
	})
	updated, _ := s.getUserByID(id)
	writeJSON(w, http.StatusOK, map[string]any{"user": s.toPublicUser(updated)})
}

func (s *Server) handleAdminVerifyUserEmail(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "Invalid user ID")
		return
	}
	target, err := s.getUserByID(id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "User not found")
		return
	}
	now := nowISO()
	_ = s.store.WithWriteLock(func() error {
		_, _ = s.store.SQL.Exec(`UPDATE users SET email_verified = 1, email_verified_at = ?, updated_at = ? WHERE id = ?`, now, now, id)
		_, _ = s.store.SQL.Exec(`UPDATE email_verification_tokens SET consumed_at = ? WHERE user_id = ? AND consumed_at IS NULL`, now, id)
		return nil
	})
	s.writeAudit(&ctx.User.ID, ctx.User.Username, "admin.user_email_verified", "user", fmt.Sprintf("%d", id),
		fmt.Sprintf("管理员手动通过用户 %s (%s) 的邮箱验证", target.Username, target.Email), clientIP(r))
	updated, _ := s.getUserByID(id)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "user": s.toPublicUser(updated)})
}

func (s *Server) handleAdminUnlinkUserOAuth(w http.ResponseWriter, r *http.Request) {
	setNoStoreAuthHeaders(w)
	ctx, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	userID, ok1 := parsePathID(r, "id")
	identityID, ok2 := parsePathID(r, "identityId")
	if !ok1 || !ok2 {
		writeErr(w, http.StatusBadRequest, "Invalid user or identity id")
		return
	}
	target, err := s.getUserByID(userID)
	if err != nil {
		writeErr(w, http.StatusNotFound, "User not found")
		return
	}
	var prov, sub, email string
	if err := s.store.SQL.QueryRow(
		`SELECT provider, provider_sub, email FROM user_oauth_identities WHERE id = ? AND user_id = ?`,
		identityID, userID,
	).Scan(&prov, &sub, &email); err != nil {
		writeErr(w, http.StatusNotFound, "OIDC identity binding not found")
		return
	}
	var linkedCnt int
	_ = s.store.SQL.QueryRow(`SELECT COUNT(*) FROM user_oauth_identities WHERE user_id = ?`, userID).Scan(&linkedCnt)
	canUnlink, errCode, errMsg := canUnlinkOAuthIdentity(target.HasLocalPassword, linkedCnt)
	if !canUnlink {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"code":  errCode,
			"error": errMsg,
		})
		return
	}
	_ = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(`DELETE FROM user_oauth_identities WHERE id = ? AND user_id = ?`, identityID, userID)
		return e
	})
	s.syncLegacyUserOAuthColumns(userID)
	label := email
	if label == "" {
		label = sub
	}
	s.writeAudit(&ctx.User.ID, ctx.User.Username, "admin.oauth_unlinked", "user", fmt.Sprintf("%d", userID),
		fmt.Sprintf("管理员解除用户 %s 的 OIDC 绑定 (%s:%s)", target.Username, prov, label), clientIP(r))
	updated, _ := s.getUserByID(userID)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "user": s.toPublicUser(updated)})
}

func (s *Server) handleAdminDeleteUser(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "Invalid user ID")
		return
	}
	if id == ctx.User.ID {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"code":  "self_lockout",
			"error": "管理员不能删除自己当前登录的账号",
		})
		return
	}
	target, err := s.getUserByID(id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "User not found")
		return
	}
	if target.Role == "owner" {
		writeErr(w, http.StatusForbidden, "Cannot delete owner account")
		return
	}
	_ = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(`DELETE FROM users WHERE id = ?`, id)
		return e
	})
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleAdminGetSettings(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"settings": s.getSiteSettingsForRequest(r)})
}

func (s *Server) handleAdminUpdateSettings(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	before := s.getSiteSettings()
	var req map[string]any
	if err := decodeJSON(r, &req, 65536); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid payload")
		return
	}
	allowed := map[string]bool{
		"site_name": true, "site_tagline": true, "issuer_url": true,
		"registration_enabled": true, "email_verification_required": true,
		"free_user_limit": true, "remember_login_days": true, "allow_lan_probe": true,
		"audit_retention_days": true, "audit_max_rows": true, "backup_retention_count": true,
		"turnstile_enabled": true, "turnstile_site_key": true,
		"wimotek_issuer": true, "oauth_issuer": true, "oauth_client_id": true,
		"oauth_redirect_uri": true, "oauth_allow_registration": true,
		"cache_driver": true, "redis_url": true, "redis_host": true, "redis_port": true,
		"redis_db": true, "redis_username": true, "redis_tls": true,
		"redis_key_prefix": true, "redis_default_ttl": true,
		"smtp_enabled": true, "smtp_host": true, "smtp_port": true, "smtp_secure": true,
		"smtp_user": true, "smtp_from_email": true, "smtp_from_name": true,
		"quotas": true,
	}
	kv := map[string]string{}
	oauthConnChanged := false
	redisChanged := false

	parseBoolVal := func(val any) bool {
		if b, ok := val.(bool); ok {
			return b
		}
		sVal := strings.ToLower(strings.TrimSpace(fmt.Sprintf("%v", val)))
		return sVal == "true" || sVal == "1"
	}
	parseIntVal := func(val any, def int) int {
		switch tv := val.(type) {
		case float64:
			return int(tv)
		case string:
			if n, err := strconv.Atoi(strings.TrimSpace(tv)); err == nil {
				return n
			}
		}
		return def
	}

	for k, v := range req {
		if !allowed[k] {
			continue
		}
		switch k {
		case "quotas":
			if b, err := json.Marshal(v); err == nil {
				kv[k] = string(b)
			}
		case "remember_login_days":
			days := normalizeRememberLoginDays(parseIntVal(v, defaultRememberLoginDays))
			kv[k] = strconv.Itoa(days)
		case "wimotek_issuer", "oauth_issuer":
			clean := sanitizeWimotekIssuer(fmt.Sprintf("%v", v), s.cfg.WimotekIssuer)
			if clean != before.OAuthIssuer {
				oauthConnChanged = true
			}
			kv["oauth_issuer"] = clean
			kv["wimotek_issuer"] = clean
			s.clearOidcDiscoveryCache()
		case "oauth_client_id":
			clean := strings.TrimSpace(fmt.Sprintf("%v", v))
			if clean != before.OAuthClientID {
				oauthConnChanged = true
			}
			kv["oauth_client_id"] = clean
		case "oauth_redirect_uri":
			rawURI := strings.TrimSpace(fmt.Sprintf("%v", v))
			if rawURI != "" {
				san := sanitizeRedirectURI(rawURI)
				if san == "" {
					writeErr(w, http.StatusBadRequest, "OAUTH_REDIRECT_URI 格式无效（需为有效的 https:// 回调地址）")
					return
				}
				if san != before.OAuthRedirectURI {
					oauthConnChanged = true
				}
				kv["oauth_redirect_uri"] = san
			} else {
				if before.OAuthRedirectURI != "" {
					oauthConnChanged = true
				}
				kv["oauth_redirect_uri"] = ""
			}
		case "registration_enabled", "email_verification_required", "allow_lan_probe", "turnstile_enabled", "smtp_enabled":
			if parseBoolVal(v) {
				kv[k] = "true"
			} else {
				kv[k] = "false"
			}
		case "oauth_allow_registration":
			if parseBoolVal(v) {
				kv[k] = "true"
			} else {
				kv[k] = "false"
			}
		case "cache_driver":
			drv := strings.ToLower(strings.TrimSpace(fmt.Sprintf("%v", v)))
			if drv != "redis" {
				drv = "sql"
			}
			kv["cache_driver"] = drv
			redisChanged = true
		case "redis_host":
			kv["redis_host"] = strings.TrimSpace(fmt.Sprintf("%v", v))
			redisChanged = true
		case "redis_port":
			kv["redis_port"] = strconv.Itoa(clampPort(parseIntVal(v, 6379), 6379))
			redisChanged = true
		case "redis_db":
			kv["redis_db"] = strconv.Itoa(clampRedisDB(parseIntVal(v, 0)))
			redisChanged = true
		case "redis_username":
			kv["redis_username"] = strings.TrimSpace(fmt.Sprintf("%v", v))
			redisChanged = true
		case "redis_tls":
			if parseBoolVal(v) {
				kv["redis_tls"] = "true"
			} else {
				kv["redis_tls"] = "false"
			}
			redisChanged = true
		case "redis_key_prefix":
			pref := strings.TrimSpace(fmt.Sprintf("%v", v))
			if pref == "" {
				pref = "nav:"
			}
			kv["redis_key_prefix"] = pref
			redisChanged = true
		case "redis_default_ttl":
			kv["redis_default_ttl"] = strconv.Itoa(clampRedisTTL(parseIntVal(v, 300)))
			redisChanged = true
		case "redis_url":
			rawURL := strings.TrimSpace(fmt.Sprintf("%v", v))
			if rawURL == "" {
				kv["redis_url"] = ""
			} else if h, p, d, u, pw, tlsOn, parsedOK := parseRedisURLParts(rawURL); parsedOK {
				kv["redis_host"] = h
				kv["redis_port"] = strconv.Itoa(p)
				kv["redis_db"] = strconv.Itoa(d)
				kv["redis_username"] = u
				if tlsOn {
					kv["redis_tls"] = "true"
				} else {
					kv["redis_tls"] = "false"
				}
				if pw != "" {
					_ = s.setEncryptedSetting("redis_password_enc", pw)
				}
			}
			redisChanged = true
		case "smtp_host":
			kv["smtp_host"] = strings.TrimSpace(fmt.Sprintf("%v", v))
		case "smtp_port":
			kv["smtp_port"] = strconv.Itoa(clampPort(parseIntVal(v, 465), 465))
		case "smtp_secure":
			portHint := before.SMTPPort
			if pRaw, ok := req["smtp_port"]; ok {
				portHint = clampPort(parseIntVal(pRaw, 465), 465)
			}
			kv["smtp_secure"] = normalizeSMTPSecure(fmt.Sprintf("%v", v), portHint)
		case "smtp_user", "smtp_from_email", "smtp_from_name", "turnstile_site_key":
			kv[k] = strings.TrimSpace(fmt.Sprintf("%v", v))
		default:
			kv[k] = fmt.Sprintf("%v", v)
		}
	}

	// Write-only encrypted secrets handling (OAuth Client Secret, SMTP Password, Redis Password)
	if clearVal, ok := req["clear_oauth_client_secret"].(bool); ok && clearVal {
		_ = s.setOAuthClientSecret("")
		oauthConnChanged = true
	} else if rawSec, ok := req["oauth_client_secret"].(string); ok && strings.TrimSpace(rawSec) != "" {
		_ = s.setOAuthClientSecret(strings.TrimSpace(rawSec))
		oauthConnChanged = true
	}
	if clearVal, ok := req["clear_smtp_pass"].(bool); ok && clearVal {
		_ = s.setEncryptedSetting("smtp_pass_enc", "")
	} else if rawPass, ok := req["smtp_pass"].(string); ok && strings.TrimSpace(rawPass) != "" {
		_ = s.setEncryptedSetting("smtp_pass_enc", strings.TrimSpace(rawPass))
	}
	if clearVal, ok := req["clear_redis_password"].(bool); ok && clearVal {
		_ = s.setEncryptedSetting("redis_password_enc", "")
		redisChanged = true
	} else if rawPass, ok := req["redis_password"].(string); ok && strings.TrimSpace(rawPass) != "" {
		_ = s.setEncryptedSetting("redis_password_enc", strings.TrimSpace(rawPass))
		redisChanged = true
	}
	if clearVal, ok := req["clear_turnstile_secret_key"].(bool); ok && clearVal {
		_ = s.setEncryptedSetting("turnstile_secret_key_enc", "")
	} else if rawSec, ok := req["turnstile_secret_key"].(string); ok && strings.TrimSpace(rawSec) != "" {
		_ = s.setEncryptedSetting("turnstile_secret_key_enc", strings.TrimSpace(rawSec))
	}

	// Synchronize OIDC new-user registration with public registration toggle
	effectiveRegEnabled := before.RegistrationEnabled
	if regStr, exists := kv["registration_enabled"]; exists {
		effectiveRegEnabled = regStr == "true"
	}
	if !effectiveRegEnabled {
		kv["oauth_allow_registration"] = "false"
	}

	// Auto-unlink if OAuth connection parameters changed so admin re-verifies before enabling
	if oauthConnChanged && before.OAuthLinked {
		kv["oauth_linked"] = "false"
		kv["wimotek_oauth_enabled"] = "false"
	}

	if len(kv) > 0 {
		_ = s.setSettingKV(kv)
	}

	// Keep masked redis_url in sync and reconnect live Redis client if needed
	if redisChanged {
		curKV := s.loadSettingsKV()
		rCfg := s.getEffectiveRedisConfigFromKV(curKV)
		_ = s.setSettingKV(map[string]string{"redis_url": rCfg.MaskedURL})
		s.syncStoreRedisClient(r.Context(), rCfg)
	}

	updated := s.getSiteSettingsForRequest(r)
	if updated.OAuthLinked && !updated.OAuthCredentialsReady {
		_ = s.setSettingKV(map[string]string{"oauth_linked": "false", "wimotek_oauth_enabled": "false"})
		updated = s.getSiteSettingsForRequest(r)
	}
	s.writeAudit(&ctx.User.ID, ctx.User.Username, "admin.settings_updated", "site_settings", "global",
		fmt.Sprintf("更新站点配置 (注册=%v, 邮箱验证=%v, OIDC注册=%v, SMTP=%v, Cache=%s)",
			updated.RegistrationEnabled, updated.EmailVerificationRequired, updated.OAuthAllowRegistration, updated.SMTPReady, updated.CacheDriver),
		clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"settings": updated})
}

func (s *Server) handleAdminTestSMTP(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	var req struct {
		ToEmail       string `json:"to_email"`
		SMTPHost      string `json:"smtp_host"`
		SMTPPort      int    `json:"smtp_port"`
		SMTPSecure    string `json:"smtp_secure"`
		SMTPUser      string `json:"smtp_user"`
		SMTPPass      string `json:"smtp_pass"`
		ClearSMTPPass bool   `json:"clear_smtp_pass"`
		SMTPFromEmail string `json:"smtp_from_email"`
		SMTPFromName  string `json:"smtp_from_name"`
	}
	if err := decodeJSON(r, &req, 16384); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid payload")
		return
	}
	baseCfg := s.getEffectiveSMTPConfigFromKV(s.loadSettingsKV())
	cfg := baseCfg
	cfg.Enabled = true
	if strings.TrimSpace(req.SMTPHost) != "" {
		cfg.Host = strings.TrimSpace(req.SMTPHost)
	}
	if req.SMTPPort > 0 {
		cfg.Port = clampPort(req.SMTPPort, 465)
	}
	if strings.TrimSpace(req.SMTPSecure) != "" {
		cfg.Secure = normalizeSMTPSecure(req.SMTPSecure, cfg.Port)
	}
	if strings.TrimSpace(req.SMTPUser) != "" {
		cfg.User = strings.TrimSpace(req.SMTPUser)
	}
	if req.ClearSMTPPass {
		cfg.Pass = ""
	} else if strings.TrimSpace(req.SMTPPass) != "" {
		cfg.Pass = strings.TrimSpace(req.SMTPPass)
	}
	if strings.TrimSpace(req.SMTPFromEmail) != "" {
		cfg.FromEmail = strings.TrimSpace(req.SMTPFromEmail)
	} else if cfg.FromEmail == "" && isValidEmailAddress(cfg.User) {
		cfg.FromEmail = cfg.User
	}
	if strings.TrimSpace(req.SMTPFromName) != "" {
		cfg.FromName = strings.TrimSpace(req.SMTPFromName)
	}

	toEmail := strings.TrimSpace(req.ToEmail)
	if toEmail == "" {
		toEmail = ctx.User.Email
	}
	st := s.getSiteSettings()
	if err := sendSMTPTestEmail(r.Context(), cfg, toEmail, st.SiteName); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": err.Error(),
		})
		return
	}
	s.writeAudit(&ctx.User.ID, ctx.User.Username, "admin.smtp_tested", "site_settings", "smtp",
		fmt.Sprintf("SMTP 测试邮件发送成功 -> %s (%s:%d)", toEmail, cfg.Host, cfg.Port), clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"message": fmt.Sprintf("测试邮件已发送至 %s，请查收邮箱确认", toEmail),
	})
}

func (s *Server) handleAdminTestRedis(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	var req struct {
		RedisHost          string `json:"redis_host"`
		RedisPort          int    `json:"redis_port"`
		RedisDB            *int   `json:"redis_db"`
		RedisUsername      string `json:"redis_username"`
		RedisTLS           *bool  `json:"redis_tls"`
		RedisPassword      string `json:"redis_password"`
		ClearRedisPassword bool   `json:"clear_redis_password"`
	}
	if err := decodeJSON(r, &req, 16384); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid payload")
		return
	}
	cfg := s.getEffectiveRedisConfigFromKV(s.loadSettingsKV())
	cfg.Driver = "redis"
	if strings.TrimSpace(req.RedisHost) != "" {
		cfg.Host = strings.TrimSpace(req.RedisHost)
	}
	if req.RedisPort > 0 {
		cfg.Port = clampPort(req.RedisPort, 6379)
	}
	if req.RedisDB != nil {
		cfg.DB = clampRedisDB(*req.RedisDB)
	}
	if req.RedisUsername != "" {
		cfg.Username = strings.TrimSpace(req.RedisUsername)
	}
	if req.RedisTLS != nil {
		cfg.TLS = *req.RedisTLS
	}
	if req.ClearRedisPassword {
		cfg.Password = ""
	} else if strings.TrimSpace(req.RedisPassword) != "" {
		cfg.Password = strings.TrimSpace(req.RedisPassword)
	}

	res := testRedisConnectivity(r.Context(), cfg)
	s.writeAudit(&ctx.User.ID, ctx.User.Username, "admin.redis_tested", "site_settings", "redis",
		fmt.Sprintf("Redis 连通性检测 (%s:%d/db%d) -> ok=%v (%dms)", cfg.Host, cfg.Port, cfg.DB, res.OK, res.LatencyMs), clientIP(r))
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleAdminFlushCache(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	cleared, err := s.store.FlushSQLCache()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "清空 SQL Cache 失败")
		return
	}
	s.clearOidcDiscoveryCache()
	s.writeAudit(&ctx.User.ID, ctx.User.Username, "admin.cache_flushed", "site_settings", "cache",
		fmt.Sprintf("清空本地缓存条目 %d 条并刷新 OIDC 元数据缓存", cleared), clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                true,
		"cleared":           cleared,
		"sql_cache_entries": s.store.CountSQLCache(),
		"message":           fmt.Sprintf("已清空 %d 条本地缓存记录并刷新元数据缓存", cleared),
	})
}

func (s *Server) handleAdminLinkOAuth(w http.ResponseWriter, r *http.Request) {
	setNoStoreAuthHeaders(w)
	ctx, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	var req struct {
		OAuthIssuer            *string `json:"oauth_issuer"`
		OAuthClientID          *string `json:"oauth_client_id"`
		OAuthClientSecret      *string `json:"oauth_client_secret"`
		ClearOAuthClientSecret bool    `json:"clear_oauth_client_secret"`
		OAuthRedirectURI       *string `json:"oauth_redirect_uri"`
		OAuthAllowRegistration *bool   `json:"oauth_allow_registration"`
	}
	if err := decodeJSON(r, &req, 32768); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid payload")
		return
	}

	current := s.getSiteSettings()
	existingSec, _ := s.getOAuthClientSecret()

	rawIssuer := current.OAuthIssuer
	if req.OAuthIssuer != nil {
		rawIssuer = strings.TrimSpace(*req.OAuthIssuer)
	}
	rawClientID := current.OAuthClientID
	if req.OAuthClientID != nil {
		rawClientID = strings.TrimSpace(*req.OAuthClientID)
	}
	rawRedirectURI := current.OAuthRedirectURI
	if req.OAuthRedirectURI != nil {
		rawRedirectURI = strings.TrimSpace(*req.OAuthRedirectURI)
	}
	candidateSecret := existingSec
	if req.ClearOAuthClientSecret {
		candidateSecret = ""
	} else if req.OAuthClientSecret != nil && strings.TrimSpace(*req.OAuthClientSecret) != "" {
		candidateSecret = strings.TrimSpace(*req.OAuthClientSecret)
	}

	effectiveRedirect := sanitizeRedirectURI(rawRedirectURI)
	if effectiveRedirect == "" && rawRedirectURI == "" {
		effectiveRedirect = s.getRedirectURI(r)
	}

	validation := s.verifyOAuthConfigurationLive(r.Context(), rawIssuer, rawClientID, candidateSecret, rawRedirectURI, effectiveRedirect)
	if !validation.OK {
		if current.OAuthLinked {
			_ = s.setSettingKV(map[string]string{"oauth_linked": "false", "wimotek_oauth_enabled": "false"})
		}
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"ok":        false,
			"error":     validation.Error,
			"checks":    validation.Checks,
			"discovery": validation.Discovery,
			"settings":  s.getSiteSettingsForRequest(r),
		})
		return
	}

	normIssuer := strings.TrimRight(rawIssuer, "/")
	normRedirect := ""
	if rawRedirectURI != "" {
		normRedirect = sanitizeRedirectURI(rawRedirectURI)
	}
	if req.OAuthClientSecret != nil && strings.TrimSpace(*req.OAuthClientSecret) != "" {
		_ = s.setOAuthClientSecret(strings.TrimSpace(*req.OAuthClientSecret))
	}
	allowReg := "true"
	if !current.RegistrationEnabled {
		allowReg = "false"
	} else if req.OAuthAllowRegistration != nil && !*req.OAuthAllowRegistration {
		allowReg = "false"
	} else if req.OAuthAllowRegistration == nil && !current.OAuthAllowRegistration {
		allowReg = "false"
	}

	_ = s.setSettingKV(map[string]string{
		"oauth_issuer":             normIssuer,
		"wimotek_issuer":           normIssuer,
		"oauth_client_id":          rawClientID,
		"oauth_redirect_uri":       normRedirect,
		"oauth_allow_registration": allowReg,
		"oauth_linked":             "true",
		"wimotek_oauth_enabled":    "true",
	})

	s.writeAudit(&ctx.User.ID, ctx.User.Username, "admin.oauth_linked", "site_settings", "wimotek_oauth",
		fmt.Sprintf("校验通过并启用 wimotek/OAuth 统一单点登录 (Issuer=%s, ClientID=%s)", normIssuer, rawClientID),
		clientIP(r))

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"checks":    validation.Checks,
		"discovery": validation.Discovery,
		"settings":  s.getSiteSettingsForRequest(r),
	})
}

func (s *Server) handleAdminUnlinkOAuth(w http.ResponseWriter, r *http.Request) {
	setNoStoreAuthHeaders(w)
	ctx, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	_ = s.setSettingKV(map[string]string{
		"oauth_linked":          "false",
		"wimotek_oauth_enabled": "false",
	})
	s.writeAudit(&ctx.User.ID, ctx.User.Username, "admin.oauth_unlinked", "site_settings", "wimotek_oauth",
		"管理员断开 wimotek/OAuth 统一单点登录（保留已配置参数，登录入口已关闭）", clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"settings": s.getSiteSettingsForRequest(r),
	})
}

func (s *Server) handleAdminAnalytics(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	var totalClicks, totalBms, unreachableCnt, activeUsers int
	_ = s.store.SQL.QueryRow(`SELECT COALESCE(SUM(click_count), 0) FROM bookmarks`).Scan(&totalClicks)
	_ = s.store.SQL.QueryRow(`SELECT COUNT(*) FROM bookmarks`).Scan(&totalBms)
	_ = s.store.SQL.QueryRow(`SELECT COUNT(*) FROM bookmarks WHERE health_status = 'unreachable'`).Scan(&unreachableCnt)
	_ = s.store.SQL.QueryRow(`SELECT COUNT(*) FROM users WHERE is_active = 1`).Scan(&activeUsers)

	type regionStat struct {
		Country string `json:"country"`
		Region  string `json:"region"`
		Count   int    `json:"count"`
	}
	byRegion := make([]regionStat, 0)
	if rows, err := s.store.SQL.Query(`SELECT country, region, COUNT(*) as c FROM click_logs GROUP BY country, region ORDER BY c DESC LIMIT 10`); err == nil {
		for rows.Next() {
			var it regionStat
			if rows.Scan(&it.Country, &it.Region, &it.Count) == nil {
				byRegion = append(byRegion, it)
			}
		}
		_ = rows.Close()
	}

	type refStat struct {
		Referrer string `json:"referrer"`
		Count    int    `json:"count"`
	}
	byRef := make([]refStat, 0)
	if rows, err := s.store.SQL.Query(`SELECT referrer, COUNT(*) as c FROM click_logs GROUP BY referrer ORDER BY c DESC LIMIT 10`); err == nil {
		for rows.Next() {
			var it refStat
			if rows.Scan(&it.Referrer, &it.Count) == nil {
				byRef = append(byRef, it)
			}
		}
		_ = rows.Close()
	}

	type topBm struct {
		ID           int64  `json:"id"`
		Title        string `json:"title"`
		URL          string `json:"url"`
		ClickCount   int    `json:"click_count"`
		HealthStatus string `json:"health_status"`
		UserID       int64  `json:"user_id"`
	}
	topBms := make([]topBm, 0)
	if rows, err := s.store.SQL.Query(`SELECT id, title, url, click_count, health_status, user_id FROM bookmarks ORDER BY click_count DESC LIMIT 12`); err == nil {
		for rows.Next() {
			var it topBm
			if rows.Scan(&it.ID, &it.Title, &it.URL, &it.ClickCount, &it.HealthStatus, &it.UserID) == nil {
				topBms = append(topBms, it)
			}
		}
		_ = rows.Close()
	}

	type recentClick struct {
		ID            int64  `json:"id"`
		BookmarkTitle string `json:"bookmark_title"`
		Country       string `json:"country"`
		Region        string `json:"region"`
		Referrer      string `json:"referrer"`
		CreatedAt     string `json:"created_at"`
	}
	recent := make([]recentClick, 0)
	if rows, err := s.store.SQL.Query(`SELECT id, bookmark_title, country, region, referrer, created_at FROM click_logs ORDER BY id DESC LIMIT 20`); err == nil {
		for rows.Next() {
			var it recentClick
			if rows.Scan(&it.ID, &it.BookmarkTitle, &it.Country, &it.Region, &it.Referrer, &it.CreatedAt) == nil {
				recent = append(recent, it)
			}
		}
		_ = rows.Close()
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"summary": map[string]int{
			"total_clicks":      totalClicks,
			"total_bookmarks":   totalBms,
			"unreachable_count": unreachableCnt,
			"active_users":      activeUsers,
		},
		"by_region":     byRegion,
		"by_referrer":   byRef,
		"top_bookmarks": topBms,
		"recent_clicks": recent,
	})
}

func (s *Server) handleAdminAudit(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	var rows *sql.Rows
	var err error
	if q != "" {
		like := "%" + q + "%"
		rows, err = s.store.SQL.Query(
			`SELECT id, actor_id, actor_username, action, target_type, target_id, detail, ip, region, created_at
			 FROM audit_logs WHERE actor_username LIKE ? OR action LIKE ? OR detail LIKE ? ORDER BY id DESC LIMIT 100`,
			like, like, like,
		)
	} else {
		rows, err = s.store.SQL.Query(
			`SELECT id, actor_id, actor_username, action, target_type, target_id, detail, ip, region, created_at
			 FROM audit_logs ORDER BY id DESC LIMIT 100`,
		)
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "Failed to query audit logs")
		return
	}
	defer rows.Close()

	type auditItem struct {
		ID            int64  `json:"id"`
		ActorID       *int64 `json:"actor_id"`
		ActorUsername string `json:"actor_username"`
		Action        string `json:"action"`
		TargetType    string `json:"target_type"`
		TargetID      string `json:"target_id"`
		Detail        string `json:"detail"`
		IP            string `json:"ip"`
		Region        string `json:"region"`
		CreatedAt     string `json:"created_at"`
	}
	logs := make([]auditItem, 0)
	for rows.Next() {
		var it auditItem
		var aid sql.NullInt64
		if rows.Scan(&it.ID, &aid, &it.ActorUsername, &it.Action, &it.TargetType, &it.TargetID, &it.Detail, &it.IP, &it.Region, &it.CreatedAt) == nil {
			if aid.Valid {
				v := aid.Int64
				it.ActorID = &v
			}
			logs = append(logs, it)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"logs": logs})
}

func (s *Server) handleAdminListCrons(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	type cronItem struct {
		ID          string  `json:"id"`
		Name        string  `json:"name"`
		Schedule    string  `json:"schedule"`
		Enabled     int     `json:"enabled"`
		LastRunAt   *string `json:"last_run_at"`
		LastStatus  string  `json:"last_status"`
		LastSummary string  `json:"last_summary"`
	}
	crons := make([]cronItem, 0)
	if rows, err := s.store.SQL.Query(`SELECT id, name, schedule, enabled, last_run_at, last_status, last_summary FROM cron_jobs ORDER BY id ASC`); err == nil {
		for rows.Next() {
			var c cronItem
			var lr sql.NullString
			if rows.Scan(&c.ID, &c.Name, &c.Schedule, &c.Enabled, &lr, &c.LastStatus, &c.LastSummary) == nil {
				if lr.Valid && lr.String != "" {
					v := lr.String
					c.LastRunAt = &v
				}
				crons = append(crons, c)
			}
		}
		_ = rows.Close()
	}
	type backupItem struct {
		Filename  string `json:"filename"`
		SizeBytes int64  `json:"sizeBytes"`
		CreatedAt string `json:"createdAt"`
	}
	backups := make([]backupItem, 0)
	if rows, err := s.store.SQL.Query(`SELECT filename, size_bytes, created_at FROM db_backups ORDER BY id DESC LIMIT 20`); err == nil {
		for rows.Next() {
			var b backupItem
			if rows.Scan(&b.Filename, &b.SizeBytes, &b.CreatedAt) == nil {
				backups = append(backups, b)
			}
		}
		_ = rows.Close()
	}
	writeJSON(w, http.StatusOK, map[string]any{"jobs": crons, "crons": crons, "backups": backups})
}

func (s *Server) handleAdminUpdateCron(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	var req struct {
		Enabled  *bool   `json:"enabled"`
		Schedule *string `json:"schedule"`
	}
	if err := decodeJSON(r, &req, 4096); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid payload")
		return
	}
	_ = s.store.WithWriteLock(func() error {
		if req.Enabled != nil {
			v := 0
			if *req.Enabled {
				v = 1
			}
			_, _ = s.store.SQL.Exec(`UPDATE cron_jobs SET enabled = ? WHERE id = ?`, v, id)
		}
		if req.Schedule != nil && strings.TrimSpace(*req.Schedule) != "" {
			_, _ = s.store.SQL.Exec(`UPDATE cron_jobs SET schedule = ? WHERE id = ?`, strings.TrimSpace(*req.Schedule), id)
		}
		return nil
	})
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleAdminRunCron(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	summary := "任务执行完成"
	status := "ok"

	switch id {
	case "sqlite_backup":
		if s.store.Driver == "sqlite3" {
			if err := s.store.BackupSQLite(s.getSiteSettings().BackupRetentionCount); err != nil {
				status = "error"
				summary = "备份失败: " + err.Error()
			} else {
				summary = "已完成 SQLite3 滚动备份"
			}
		} else {
			summary = "MySQL 模式下跳过本地 SQLite 备份"
		}
	case "quality_auto_score":
		_, updated, skipped := s.runAutoScoreSite()
		summary = fmt.Sprintf("规则评分完成：更新 %d 条，保护跳过 %d 条人工精修条目", updated, skipped)
	case "health_probe":
		bms := s.listBookmarks(0, false)
		allowLan := s.getSiteSettings().AllowLanProbe || s.cfg.AllowLanProbe
		checked := 0
		for _, bm := range bms {
			if checked >= 20 {
				break
			}
			res := probe.Check(r.Context(), bm.URL, allowLan)
			st := "unreachable"
			if res.OK {
				st = "ok"
			}
			_ = s.store.WithWriteLock(func() error {
				_, e := s.store.SQL.Exec(`UPDATE bookmarks SET health_status = ?, last_checked_at = ? WHERE id = ?`, st, nowISO(), bm.ID)
				return e
			})
			checked++
		}
		summary = fmt.Sprintf("完成 %d 条站点书签健康探测", checked)
	case "drop_cleanup":
		_, _, _, _, dropSummary := s.runDropCleanup()
		summary = dropSummary
	}

	_ = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(`UPDATE cron_jobs SET last_run_at = ?, last_status = ?, last_summary = ? WHERE id = ?`, nowISO(), status, summary, id)
		return e
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": status == "ok", "summary": summary})
}

func (s *Server) runAutoScoreSite() (evaluated int, updated int, skippedManual int) {
	bms := s.listBookmarks(0, false)
	now := nowISO()
	_ = s.store.WithWriteLock(func() error {
		for _, bm := range bms {
			evaluated++
			if bm.RatingSource == "manual" {
				skippedManual++
				continue
			}
			r, note := computeAutoRating(bm)
			_, _ = s.store.SQL.Exec(
				`UPDATE bookmarks SET rating = ?, rating_source = 'auto', rating_note = ?, rated_at = ?, rated_by = 'rule-engine', updated_at = ? WHERE id = ?`,
				r, note, now, now, bm.ID,
			)
			updated++
		}
		return nil
	})
	return
}

func (s *Server) handleAdminQualityOverview(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	bms := s.listBookmarks(0, false)
	groups := s.listGroups(0)
	dist := map[string]int{"0": 0, "1": 0, "2": 0, "3": 0, "4": 0, "5": 0}
	ratedCount, ratingSum, manualCnt, aiCnt, autoCnt, pinCnt, manualPinCnt := 0, 0, 0, 0, 0, 0, 0
	for _, b := range bms {
		r := b.Rating
		if r < 0 {
			r = 0
		}
		if r > 5 {
			r = 5
		}
		dist[strconv.Itoa(r)]++
		if r > 0 {
			ratedCount++
			ratingSum += r
		}
		switch b.RatingSource {
		case "manual":
			manualCnt++
		case "ai":
			aiCnt++
		case "auto":
			autoCnt++
		}
		if b.IsPinned {
			pinCnt++
			if b.PinSource == "manual" {
				manualPinCnt++
			}
		}
	}
	avg := 0.0
	if ratedCount > 0 {
		avg = float64(int(float64(ratingSum)/float64(ratedCount)*10+0.5)) / 10
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"summary": map[string]any{
			"total":               len(bms),
			"rated_count":         ratedCount,
			"unrated_count":       len(bms) - ratedCount,
			"manual_count":        manualCnt,
			"ai_count":            aiCnt,
			"auto_count":          autoCnt,
			"pinned_count":        pinCnt,
			"manual_pinned_count": manualPinCnt,
			"avg_rating":          avg,
			"distribution":        dist,
		},
		"bookmarks":     bms,
		"groups":        groups,
		"ai_configured": s.cfg.GeminiAPIKey != "",
	})
}

func (s *Server) handleAdminAutoScore(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	ev, up, sk := s.runAutoScoreSite()
	writeJSON(w, http.StatusOK, map[string]int{
		"evaluated":     ev,
		"updated":       up,
		"skippedManual": sk,
	})
}

func (s *Server) handleAdminAIScore(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	ev, up, sk := s.runAutoScoreSite()
	writeJSON(w, http.StatusOK, map[string]any{
		"evaluated":     ev,
		"updated":       up,
		"skippedManual": sk,
		"model":         "rule-fallback",
	})
}

func (s *Server) handleAdminListWebhooks(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	type whItem struct {
		ID              int64   `json:"id"`
		Name            string  `json:"name"`
		URL             string  `json:"url"`
		Events          string  `json:"events"`
		Secret          string  `json:"secret"`
		Enabled         int     `json:"enabled"`
		LastStatus      *int    `json:"last_status"`
		LastTriggeredAt *string `json:"last_triggered_at"`
		CreatedAt       string  `json:"created_at"`
	}
	list := make([]whItem, 0)
	if rows, err := s.store.SQL.Query(`SELECT id, name, url, events, secret, enabled, last_status, last_triggered_at, created_at FROM webhooks ORDER BY id DESC`); err == nil {
		defer rows.Close()
		for rows.Next() {
			var it whItem
			var ls sql.NullInt64
			var lt sql.NullString
			if rows.Scan(&it.ID, &it.Name, &it.URL, &it.Events, &it.Secret, &it.Enabled, &ls, &lt, &it.CreatedAt) == nil {
				if ls.Valid {
					v := int(ls.Int64)
					it.LastStatus = &v
				}
				if lt.Valid && lt.String != "" {
					v := lt.String
					it.LastTriggeredAt = &v
				}
				list = append(list, it)
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"webhooks": list})
}

func (s *Server) handleAdminCreateWebhook(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	var req struct {
		Name   string `json:"name"`
		URL    string `json:"url"`
		Events string `json:"events"`
		Secret string `json:"secret"`
	}
	if err := decodeJSON(r, &req, 8192); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid payload")
		return
	}
	if !isValidHTTPURL(req.URL) {
		writeErr(w, http.StatusBadRequest, "Valid webhook URL is required")
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = "Webhook"
	}
	events := strings.TrimSpace(req.Events)
	if events == "" {
		events = "*"
	}
	_ = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(
			`INSERT INTO webhooks (name, url, events, secret, enabled, created_at) VALUES (?, ?, ?, ?, 1, ?)`,
			name, strings.TrimSpace(req.URL), events, strings.TrimSpace(req.Secret), nowISO(),
		)
		return e
	})
	writeJSON(w, http.StatusCreated, map[string]bool{"ok": true})
}

func (s *Server) handleAdminTestWebhook(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "Invalid webhook ID")
		return
	}
	var targetURL, secret string
	if err := s.store.SQL.QueryRow(`SELECT url, secret FROM webhooks WHERE id = ?`, id).Scan(&targetURL, &secret); err != nil {
		writeErr(w, http.StatusNotFound, "Webhook not found")
		return
	}
	bodyBytes, _ := json.Marshal(map[string]any{"event": "webhook.test", "timestamp": nowISO()})
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write(bodyBytes)
	sig := hex.EncodeToString(mac.Sum(nil))

	req, _ := http.NewRequestWithContext(r.Context(), http.MethodPost, targetURL, bytes.NewReader(bodyBytes))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Nav-Event", "webhook.test")
	req.Header.Set("X-Nav-Signature", "sha256="+sig)
	client := &http.Client{Timeout: 5 * time.Second}
	status := 0
	if resp, err := client.Do(req); err == nil {
		status = resp.StatusCode
		_ = resp.Body.Close()
	}
	_ = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(`UPDATE webhooks SET last_status = ?, last_triggered_at = ? WHERE id = ?`, status, nowISO(), id)
		return e
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": status >= 200 && status < 300, "status": status})
}

func (s *Server) handleAdminDeleteWebhook(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "Invalid webhook ID")
		return
	}
	_ = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(`DELETE FROM webhooks WHERE id = ?`, id)
		return e
	})
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

