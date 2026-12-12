// Package auth contains local sessions, the built-in OIDC provider core,
// pluggable social login adapters and Cloudflare Turnstile verification.
package auth

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/bcrypt"
	"nav/internal/config"
	"nav/internal/data"
	"nav/internal/model"
	"nav/internal/util"
)

type ctxKey struct{}

type Manager struct {
	db     *data.DB
	cfg    config.Config
	key    *rsa.PrivateKey
	kid    string
	social map[string]SocialProvider

	wmMu      sync.Mutex
	wmDisc    *wimotekDiscovery
	wmDiscAt  time.Time
	wmStates  map[string]wimotekState
	wmPending map[string]wimotekPending
}

const wimotekProviderName = "wimotek"

func New(cfg config.Config, db *data.DB) (*Manager, error) {
	m := &Manager{db: db, cfg: cfg, social: map[string]SocialProvider{},
		wmStates: map[string]wimotekState{}, wmPending: map[string]wimotekPending{}}
	if err := m.loadKey(); err != nil {
		return nil, err
	}
	m.reloadSocial()
	return m, nil
}

func (m *Manager) loadKey() error {
	path := m.cfg.KeyPath()
	var key *rsa.PrivateKey
	if b, err := os.ReadFile(path); err == nil {
		if block, _ := pem.Decode(b); block != nil {
			if parsed, err := x509.ParsePKCS1PrivateKey(block.Bytes); err == nil {
				key = parsed
			}
		}
	}
	if key == nil {
		var err error
		key, err = rsa.GenerateKey(rand.Reader, 2048)
		if err != nil {
			return err
		}
		if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
			return err
		}
		pemBytes := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)})
		if err := os.WriteFile(path, pemBytes, 0o600); err != nil {
			return err
		}
	}
	m.key = key
	pub := sha256.Sum256(x509.MarshalPKCS1PublicKey(&key.PublicKey))
	m.kid = base64.RawURLEncoding.EncodeToString(pub[:8])
	return nil
}

// ---------- passwords and sessions ----------

func HashPassword(p string) (string, error) {
	b, err := bcrypt.GenerateFromPassword([]byte(p), bcrypt.DefaultCost)
	return string(b), err
}
func CheckPassword(hash, p string) bool {
	return bcrypt.CompareHashAndPassword([]byte(hash), []byte(p)) == nil
}

// secureCookie keeps sessions HTTPS-only. Production is always served over TLS.
func (m *Manager) secureCookie() bool { return true }

func (m *Manager) Login(w http.ResponseWriter, r *http.Request, u model.User) error {
	sid := util.RandomB64(32)
	if err := m.db.CreateSession(sid, u.ID, 30*24*time.Hour); err != nil {
		return err
	}
	http.SetCookie(w, &http.Cookie{
		Name: "nav_session", Value: sid, Path: "/", HttpOnly: true, Secure: m.secureCookie(),
		SameSite: http.SameSiteLaxMode, MaxAge: int((30 * 24 * time.Hour).Seconds()),
	})
	return nil
}

func (m *Manager) Logout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie("nav_session"); err == nil {
		_ = m.db.DeleteSession(c.Value)
	}
	http.SetCookie(w, &http.Cookie{Name: "nav_session", Value: "", Path: "/", MaxAge: -1, HttpOnly: true, Secure: m.secureCookie()})
}

// Middleware annotates the request with the current user; it never rejects by
// itself so public pages still work.
func (m *Manager) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if c, err := r.Cookie("nav_session"); err == nil && c.Value != "" {
			if uid, err := m.db.SessionUser(c.Value); err == nil {
				if u, err := m.db.UserByID(uid); err == nil && u.IsActive() {
					r = r.WithContext(context.WithValue(r.Context(), ctxKey{}, u))
				}
			}
		} else if h := r.Header.Get("Authorization"); strings.HasPrefix(h, "Bearer ") {
			token := strings.TrimPrefix(h, "Bearer ")
			sum := sha256.Sum256([]byte(token))
			if uid, _, err := m.db.TokenOwner(base64.RawURLEncoding.EncodeToString(sum[:])); err == nil {
				if u, err := m.db.UserByID(uid); err == nil && u.IsActive() {
					r = r.WithContext(context.WithValue(r.Context(), ctxKey{}, u))
				}
			}
		}
		next.ServeHTTP(w, r)
	})
}

func UserFrom(r *http.Request) (model.User, bool) {
	u, ok := r.Context().Value(ctxKey{}).(model.User)
	return u, ok
}

func RequireUser(u model.User, ok bool) (model.User, error) {
	if !ok || !u.IsActive() {
		return model.User{}, errors.New("authentication required")
	}
	return u, nil
}

// ---------- OIDC provider core ----------

func (m *Manager) issuer() string {
	if s := m.db.Setting("issuer"); s != "" {
		return strings.TrimRight(s, "/")
	}
	return strings.TrimRight(m.cfg.Issuer, "/")
}

func (m *Manager) RegisterRoutes(mux *http.ServeMux) {
	mux.HandleFunc("/.well-known/openid-configuration", m.discovery)
	mux.HandleFunc("/oauth/authorize", m.authorize)
	mux.HandleFunc("/oauth/token", m.token)
	mux.HandleFunc("/oauth/userinfo", m.userinfo)
	mux.HandleFunc("/oauth/jwks", m.jwks)
	mux.HandleFunc("/oauth/logout", m.oauthLogout)
	mux.HandleFunc("/auth/social/", m.socialHandler)
	mux.HandleFunc("/auth/callback", m.socialHandler)
	mux.HandleFunc("GET /logout", m.sloHandler)
	mux.HandleFunc("/api/oauth/wimotek/status", m.wimotekStatus)
	mux.HandleFunc("POST /api/oauth/wimotek/bind", m.wimotekBind)
	mux.HandleFunc("POST /api/oauth/wimotek/register", m.wimotekRegister)
	mux.HandleFunc("/api/setup/turnstile", m.turnstileProbe)
}

func (m *Manager) writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func (m *Manager) discovery(w http.ResponseWriter, r *http.Request) {
	iss := m.issuer()
	m.writeJSON(w, 200, map[string]any{
		"issuer":                                iss,
		"authorization_endpoint":                iss + "/oauth/authorize",
		"token_endpoint":                        iss + "/oauth/token",
		"userinfo_endpoint":                     iss + "/oauth/userinfo",
		"jwks_uri":                              iss + "/oauth/jwks",
		"end_session_endpoint":                  iss + "/oauth/logout",
		"response_types_supported":              []string{"code"},
		"grant_types_supported":                 []string{"authorization_code", "refresh_token"},
		"subject_types_supported":               []string{"public"},
		"id_token_signing_alg_values_supported": []string{"RS256"},
		"code_challenge_methods_supported":      []string{"S256"},
		"scopes_supported":                      []string{"openid", "profile", "email"},
	})
}

func (m *Manager) jwks(w http.ResponseWriter, r *http.Request) {
	n := base64.RawURLEncoding.EncodeToString(m.key.PublicKey.N.Bytes())
	e := base64.RawURLEncoding.EncodeToString(big.NewInt(int64(m.key.PublicKey.E)).Bytes())
	m.writeJSON(w, 200, map[string]any{"keys": []any{map[string]string{
		"kty": "RSA", "use": "sig", "alg": "RS256", "kid": m.kid, "n": n, "e": e,
	}}})
}

func (m *Manager) authorize(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	client, err := m.db.OIDCClient(q.Get("client_id"))
	if err != nil || q.Get("response_type") != "code" {
		http.Error(w, "invalid client or response_type", 400)
		return
	}
	redirect := q.Get("redirect_uri")
	if !allowedRedirect(client, redirect) {
		http.Error(w, "invalid redirect_uri", 400)
		return
	}
	u, ok := UserFrom(r)
	if !ok {
		back := url.QueryEscape(r.URL.RequestURI())
		http.Redirect(w, r, "/login?next="+back, 302)
		return
	}
	code := util.RandomB64(32)
	ttl := 5 * time.Minute
	if err := m.db.CreateCode(code, client.ID, u.ID, redirect, q.Get("scope"), q.Get("code_challenge"), ttl); err != nil {
		http.Error(w, "cannot create code", 500)
		return
	}
	to, err := url.Parse(redirect)
	if err != nil {
		http.Error(w, "invalid redirect", 400)
		return
	}
	p := to.Query()
	p.Set("code", code)
	if state := q.Get("state"); state != "" {
		p.Set("state", state)
	}
	to.RawQuery = p.Encode()
	http.Redirect(w, r, to.String(), 302)
}

func allowedRedirect(c model.OIDCClient, redirect string) bool {
	var list []string
	_ = json.Unmarshal([]byte(c.RedirectURIs), &list)
	for _, item := range list {
		if item == redirect {
			return true
		}
	}
	return false
}

func (m *Manager) token(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		m.writeJSON(w, 400, map[string]string{"error": "invalid_request"})
		return
	}
	grant := r.PostForm.Get("grant_type")
	if grant == "refresh_token" {
		claims, err := m.verifyJWT(r.PostForm.Get("refresh_token"))
		if err != nil || claims["typ"] != "refresh" {
			m.writeJSON(w, 401, map[string]string{"error": "invalid_grant"})
			return
		}
		uid := int64(claims["sub"].(float64))
		u, err := m.db.UserByID(uid)
		if err != nil {
			m.writeJSON(w, 401, map[string]string{"error": "invalid_grant"})
			return
		}
		m.issueTokens(w, u, r.PostForm.Get("client_id"))
		return
	}
	if grant != "authorization_code" {
		m.writeJSON(w, 400, map[string]string{"error": "unsupported_grant_type"})
		return
	}
	client, err := m.db.OIDCClient(r.PostForm.Get("client_id"))
	if err != nil {
		m.writeJSON(w, 401, map[string]string{"error": "invalid_client"})
		return
	}
	if !client.Public {
		secret := r.PostForm.Get("client_secret")
		if secret == "" {
			secret, _, _ = r.BasicAuth()
		}
		if secret != client.Secret {
			m.writeJSON(w, 401, map[string]string{"error": "invalid_client"})
			return
		}
	}
	uid, scope, challenge, err := m.db.ConsumeCode(r.PostForm.Get("code"), client.ID, r.PostForm.Get("redirect_uri"))
	if err != nil {
		m.writeJSON(w, 400, map[string]string{"error": "invalid_grant"})
		return
	}
	if challenge != "" {
		verifier := r.PostForm.Get("code_verifier")
		sum := sha256.Sum256([]byte(verifier))
		if base64.RawURLEncoding.EncodeToString(sum[:]) != challenge {
			m.writeJSON(w, 400, map[string]string{"error": "invalid_grant", "error_description": "PKCE verification failed"})
			return
		}
	}
	u, err := m.db.UserByID(uid)
	if err != nil {
		m.writeJSON(w, 400, map[string]string{"error": "invalid_grant"})
		return
	}
	_ = scope
	m.issueTokens(w, u, client.ID)
}

func (m *Manager) issueTokens(w http.ResponseWriter, u model.User, clientID string) {
	now := time.Now()
	base := map[string]any{
		"iss": m.issuer(), "sub": u.ID, "aud": clientID,
		"iat": now.Unix(), "auth_time": now.Unix(),
	}
	id := clone(base)
	id["exp"] = now.Add(time.Hour).Unix()
	id["name"] = u.Username
	id["preferred_username"] = u.Username
	id["email"] = u.Email
	id["email_verified"] = true
	access := clone(base)
	access["exp"] = now.Add(time.Hour).Unix()
	access["typ"] = "access"
	refresh := clone(base)
	refresh["exp"] = now.Add(30 * 24 * time.Hour).Unix()
	refresh["typ"] = "refresh"
	m.writeJSON(w, 200, map[string]any{
		"access_token": m.signJWT(access), "id_token": m.signJWT(id),
		"refresh_token": m.signJWT(refresh), "token_type": "Bearer", "expires_in": 3600,
		"scope": "openid profile email",
	})
}

func clone(m map[string]any) map[string]any {
	out := map[string]any{}
	for k, v := range m {
		out[k] = v
	}
	return out
}

func (m *Manager) signJWT(claims map[string]any) string {
	header := map[string]string{"alg": "RS256", "typ": "JWT", "kid": m.kid}
	hb, _ := json.Marshal(header)
	cb, _ := json.Marshal(claims)
	unsigned := base64.RawURLEncoding.EncodeToString(hb) + "." + base64.RawURLEncoding.EncodeToString(cb)
	sum := sha256.Sum256([]byte(unsigned))
	sig, err := rsa.SignPKCS1v15(rand.Reader, m.key, crypto.SHA256, sum[:])
	if err != nil {
		return ""
	}
	return unsigned + "." + base64.RawURLEncoding.EncodeToString(sig)
}

func (m *Manager) verifyJWT(token string) (map[string]any, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return nil, errors.New("malformed token")
	}
	hb, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return nil, err
	}
	var header map[string]string
	if err := json.Unmarshal(hb, &header); err != nil || header["alg"] != "RS256" {
		return nil, errors.New("unexpected alg")
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return nil, err
	}
	sum := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	if err := rsa.VerifyPKCS1v15(&m.key.PublicKey, crypto.SHA256, sum[:], sig); err != nil {
		return nil, err
	}
	cb, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return nil, err
	}
	var claims map[string]any
	if err := json.Unmarshal(cb, &claims); err != nil {
		return nil, err
	}
	if exp, ok := claims["exp"].(float64); ok && int64(exp) < time.Now().Unix() {
		return nil, errors.New("token expired")
	}
	return claims, nil
}

func (m *Manager) userinfo(w http.ResponseWriter, r *http.Request) {
	h := r.Header.Get("Authorization")
	if !strings.HasPrefix(h, "Bearer ") {
		w.Header().Set("WWW-Authenticate", "Bearer")
		m.writeJSON(w, 401, map[string]string{"error": "invalid_token"})
		return
	}
	claims, err := m.verifyJWT(strings.TrimPrefix(h, "Bearer "))
	if err != nil || claims["typ"] == "refresh" {
		m.writeJSON(w, 401, map[string]string{"error": "invalid_token"})
		return
	}
	uid := int64(claims["sub"].(float64))
	u, err := m.db.UserByID(uid)
	if err != nil {
		m.writeJSON(w, 401, map[string]string{"error": "invalid_token"})
		return
	}
	m.writeJSON(w, 200, map[string]any{
		"sub": uid, "name": u.Username, "preferred_username": u.Username,
		"email": u.Email, "email_verified": true,
	})
}

func (m *Manager) oauthLogout(w http.ResponseWriter, r *http.Request) {
	m.Logout(w, r)
	q := r.URL.Query()
	if redirect := q.Get("post_logout_redirect_uri"); redirect != "" {
		http.Redirect(w, r, redirect, 302)
		return
	}
	m.writeJSON(w, 200, map[string]bool{"ok": true})
}

// ---------- social login adapters ----------

type SocialUser struct {
	Subject string
	Email   string
	Name    string
}

type SocialProvider interface {
	Name() string
	AuthURL(state, redirect string) string
	Exchange(code, redirect string) (*SocialUser, error)
}

type socialConfig struct {
	Name         string   `json:"name"`
	Type         string   `json:"type"` // github | oidc | oauth2 (e.g. the wimotek adapter)
	ClientID     string   `json:"client_id"`
	ClientSecret string   `json:"client_secret"`
	AuthURL      string   `json:"auth_url"`
	TokenURL     string   `json:"token_url"`
	UserInfoURL  string   `json:"userinfo_url"`
	Scopes       []string `json:"scopes"`
}

// Reload refreshes social adapters after admin settings change.
func (m *Manager) Reload() { m.reloadSocial() }

func (m *Manager) reloadSocial() {
	m.social = map[string]SocialProvider{}
	// Only expose the wimotek/OAuth button after an admin has linked the
	// provider successfully. Storing coordinates alone is not enough.
	if s := m.db.Settings(); s.OAuthEnabled && s.OAuthIssuer != "" && s.OAuthClientID != "" {
		m.social[wimotekProviderName] = &wimotekProvider{m: m, settings: s}
	}
	var list []socialConfig
	if err := json.Unmarshal([]byte(m.db.Setting("social_providers")), &list); err != nil {
		return
	}
	for _, c := range list {
		if c.ClientID == "" {
			continue
		}
		if _, exists := m.social[c.Name]; exists {
			continue
		}
		if c.Type == "github" {
			c.AuthURL = "https://github.com/login/oauth/authorize"
			c.TokenURL = "https://github.com/login/oauth/access_token"
			c.UserInfoURL = "https://api.github.com/user"
			if len(c.Scopes) == 0 {
				c.Scopes = []string{"read:user", "user:email"}
			}
		}
		m.social[c.Name] = &genericProvider{cfg: c}
	}
}

func (m *Manager) SocialProviders() []map[string]string {
	out := []map[string]string{}
	names := make([]string, 0, len(m.social))
	for name := range m.social {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		label := "wimotek/OAuth"
		if name != wimotekProviderName {
			label = name
		}
		out = append(out, map[string]string{"name": name, "label": label, "url": "/auth/social/" + name})
	}
	return out
}

func (m *Manager) socialHandler(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimPrefix(r.URL.Path, "/auth/social/")
	if r.URL.Path == "/auth/callback" {
		name = wimotekProviderName
	}
	p, ok := m.social[name]
	if !ok {
		http.Error(w, "unknown provider", 404)
		return
	}
	if name == wimotekProviderName {
		m.wimotekOAuth(w, r)
		return
	}
	// The redirect query value is attacker-controlled. Reuse the same strict
	// same-origin check as the wimotek branch so a crafted "//evil.com" or
	// absolute URL can never turn a successful login into an open redirect.
	redirect := validReturnTo(r.URL.Query().Get("redirect"))
	callback := m.issuer() + "/auth/social/" + name
	if origin := requestOrigin(r); origin != "" {
		callback = origin + "/auth/social/" + name
	}
	if r.URL.Query().Get("code") == "" {
		state := util.RandomB64(16)
		http.SetCookie(w, &http.Cookie{Name: "nav_oauth_state", Value: state, Path: "/", HttpOnly: true, Secure: m.secureCookie(), SameSite: http.SameSiteLaxMode, MaxAge: 600})
		http.SetCookie(w, &http.Cookie{Name: "nav_oauth_redirect", Value: redirect, Path: "/", HttpOnly: true, Secure: m.secureCookie(), SameSite: http.SameSiteLaxMode, MaxAge: 600})
		http.Redirect(w, r, p.AuthURL(state, callback), 302)
		return
	}
	stateCookie, e1 := r.Cookie("nav_oauth_state")
	redirectCookie, e2 := r.Cookie("nav_oauth_redirect")
	if e1 != nil || e2 != nil || stateCookie.Value != r.URL.Query().Get("state") {
		http.Error(w, "invalid state", 400)
		return
	}
	su, err := p.Exchange(r.URL.Query().Get("code"), callback)
	if err != nil {
		http.Error(w, "oauth exchange failed: "+err.Error(), 502)
		return
	}
	uid, oauthErr := m.db.OAuthUser(name, su.Subject)
	if oauthErr != nil {
		settings := m.db.Settings()
		count, _ := m.db.CountUsers("free")
		if !settings.AllowRegister || count >= m.cfg.MaxFreeUsers {
			http.Error(w, "registration is closed", 403)
			return
		}
		username := sanitizeUsername(su.Name)
		if username == "" {
			username = "user" + util.Random(4)
		}
		u := model.User{Username: username, Email: su.Email, Role: "user", Level: "free", Status: "active", Template: "grid", Locale: "zh-CN", Theme: "system"}
		if su.Email == "" {
			u.Email = username + "@oauth.local"
		}
		if err := m.db.CreateUser(&u, util.Random(32)); err != nil {
			http.Error(w, "cannot create user", 500)
			return
		}
		uid = u.ID
	}
	if uid == 0 {
		http.Error(w, "user mapping error", 500)
		return
	}
	_ = m.db.LinkOAuth(uid, name, su.Subject)
	u, err := m.db.UserByID(uid)
	if err != nil || !u.IsActive() {
		http.Error(w, "account disabled", 403)
		return
	}
	_ = m.db.Audit(u.Username, "login.social", name, "", util.ClientIP(r))
	if err := m.Login(w, r, u); err != nil {
		http.Error(w, "session error", 500)
		return
	}
	// Defence in depth: re-validate the cookie value before the final bounce.
	http.Redirect(w, r, validReturnTo(redirectCookie.Value), 302)
}

func sanitizeUsername(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	var b strings.Builder
	for _, r := range s {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '_' || r == '-' {
			b.WriteRune(r)
		}
		if b.Len() >= 32 {
			break
		}
	}
	return b.String()
}

type genericProvider struct{ cfg socialConfig }

func (g *genericProvider) Name() string { return g.cfg.Name }

func (g *genericProvider) AuthURL(state, redirect string) string {
	u, err := url.Parse(g.cfg.AuthURL)
	if err != nil {
		return ""
	}
	q := u.Query()
	q.Set("client_id", g.cfg.ClientID)
	q.Set("redirect_uri", redirect)
	q.Set("response_type", "code")
	q.Set("state", state)
	if strings.EqualFold(g.cfg.Type, "oidc") {
		q.Set("scope", strings.Join(append(g.cfg.Scopes, "openid", "email", "profile"), " "))
	} else {
		q.Set("scope", strings.Join(g.cfg.Scopes, " "))
	}
	u.RawQuery = q.Encode()
	return u.String()
}

func (g *genericProvider) Exchange(code, redirect string) (*SocialUser, error) {
	form := url.Values{}
	form.Set("grant_type", "authorization_code")
	form.Set("code", code)
	form.Set("redirect_uri", redirect)
	form.Set("client_id", g.cfg.ClientID)
	form.Set("client_secret", g.cfg.ClientSecret)
	req, _ := http.NewRequest(http.MethodPost, g.cfg.TokenURL, strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	client := &http.Client{Timeout: 8 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
	if resp.StatusCode >= 400 {
		return nil, fmt.Errorf("token endpoint HTTP %d: %s", resp.StatusCode, string(body))
	}
	var token struct {
		AccessToken string `json:"access_token"`
		IDToken     string `json:"id_token"`
	}
	if err := json.Unmarshal(body, &token); err != nil {
		return nil, err
	}
	req2, _ := http.NewRequest(http.MethodGet, g.cfg.UserInfoURL, nil)
	req2.Header.Set("Authorization", "Bearer "+token.AccessToken)
	req2.Header.Set("Accept", "application/json")
	resp2, err := client.Do(req2)
	if err != nil {
		return nil, err
	}
	defer resp2.Body.Close()
	b2, _ := io.ReadAll(io.LimitReader(resp2.Body, 256*1024))
	var info map[string]any
	if err := json.Unmarshal(b2, &info); err != nil {
		return nil, err
	}
	get := func(keys ...string) string {
		for _, k := range keys {
			if v, ok := info[k]; ok {
				return fmt.Sprint(v)
			}
		}
		return ""
	}
	sub := get("sub", "id", "login", "userid", "user_id")
	if sub == "" {
		return nil, errors.New("userinfo missing subject")
	}
	return &SocialUser{Subject: g.cfg.Name + ":" + sub, Email: get("email"), Name: get("name", "login", "username", "nickname")}, nil
}

// ---------- Turnstile ----------

func (m *Manager) VerifyTurnstile(token, remoteIP string) bool {
	secret := m.db.Setting("turnstile_secret")
	if secret == "" {
		secret = m.cfg.TurnstileSecret
	}
	if secret == "" {
		return true // not configured
	}
	if token == "" {
		return false
	}
	form := url.Values{"secret": {secret}, "response": {token}, "remoteip": {remoteIP}}
	resp, err := http.PostForm("https://challenges.cloudflare.com/turnstile/v0/siteverify", form)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	var out struct {
		Success bool `json:"success"`
	}
	_ = json.NewDecoder(io.LimitReader(resp.Body, 64*1024)).Decode(&out)
	return out.Success
}

func (m *Manager) turnstileProbe(w http.ResponseWriter, r *http.Request) {
	m.writeJSON(w, 200, map[string]any{"enabled": m.db.Setting("turnstile_secret") != "" || m.cfg.TurnstileSecret != ""})
}
