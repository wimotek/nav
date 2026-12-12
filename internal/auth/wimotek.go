// wimotek.go implements the wimotek/Oauth unified SSO adapter.
// All endpoints are resolved from the issuer discovery document; only the
// issuer, client id, client secret and redirect URI are configurable.
package auth

import (
	"crypto"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/url"
	"strings"
	"time"

	"nav/internal/model"
	"nav/internal/util"
)

type wimotekDiscovery struct {
	Issuer                string   `json:"issuer"`
	AuthorizationEndpoint string   `json:"authorization_endpoint"`
	TokenEndpoint         string   `json:"token_endpoint"`
	UserInfoEndpoint      string   `json:"userinfo_endpoint"`
	JWKSURI               string   `json:"jwks_uri"`
	EndSessionEndpoint    string   `json:"end_session_endpoint"`
	CodeChallengeMethods  []string `json:"code_challenge_methods_supported"`
}

type wimotekState struct {
	Verifier string
	Redirect string
	Created  time.Time
}

type wimotekPending struct {
	Subject string
	Email   string
	Name    string
	Created time.Time
}

type wimotekProvider struct {
	m        *Manager
	settings model.Settings
}

func (p *wimotekProvider) Name() string { return wimotekProviderName }

func (p *wimotekProvider) AuthURL(state, redirect string) string {
	return p.m.wimotekAuthURL(p.settings, state, redirect, false, nil)
}

func (p *wimotekProvider) Exchange(code, redirect string) (*SocialUser, error) {
	disc, err := p.m.wimotekDiscover(p.settings)
	if err != nil {
		return nil, err
	}
	profile, err := p.m.wimotekExchange(p.settings, disc, code, redirect, "")
	if err != nil {
		return nil, err
	}
	get := func(keys ...string) string {
		for _, k := range keys {
			if v, ok := profile[k]; ok && v != nil {
				return fmt.Sprint(v)
			}
		}
		return ""
	}
	return &SocialUser{Subject: get("sub", "id"), Email: get("email"), Name: get("name", "preferred_username")}, nil
}

const wimotekDiscoveryTTL = 10 * time.Minute
const wimotekPendingTTL = 10 * time.Minute

func noStore(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate, private")
}

func (m *Manager) wimotekDiscover(s model.Settings) (wimotekDiscovery, error) {
	m.wmMu.Lock()
	if m.wmDisc != nil && time.Since(m.wmDiscAt) < wimotekDiscoveryTTL && m.wmDisc.Issuer == strings.TrimRight(s.OAuthIssuer, "/") {
		d := *m.wmDisc
		m.wmMu.Unlock()
		return d, nil
	}
	m.wmMu.Unlock()

	issuer := strings.TrimRight(s.OAuthIssuer, "/")
	if issuer == "" {
		return wimotekDiscovery{}, errors.New("oauth_issuer is not configured")
	}
	client := &http.Client{Timeout: 8 * time.Second}
	resp, err := client.Get(issuer + "/.well-known/openid-configuration")
	if err != nil {
		return wimotekDiscovery{}, fmt.Errorf("OIDC discovery: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return wimotekDiscovery{}, fmt.Errorf("OIDC discovery HTTP %d", resp.StatusCode)
	}
	var d wimotekDiscovery
	if err := json.NewDecoder(io.LimitReader(resp.Body, 256*1024)).Decode(&d); err != nil {
		return wimotekDiscovery{}, fmt.Errorf("decode discovery: %w", err)
	}
	if d.AuthorizationEndpoint == "" || d.TokenEndpoint == "" || d.UserInfoEndpoint == "" || d.JWKSURI == "" {
		return wimotekDiscovery{}, errors.New("discovery document is incomplete")
	}
	if d.Issuer != issuer {
		return wimotekDiscovery{}, fmt.Errorf("discovery issuer mismatch: %q", d.Issuer)
	}
	if d.EndSessionEndpoint == "" {
		d.EndSessionEndpoint = issuer + "/oauth/logout"
	}
	m.wmMu.Lock()
	m.wmDisc, m.wmDiscAt = &d, time.Now()
	m.wmMu.Unlock()
	return d, nil
}

// requestOrigin returns the externally visible origin of the incoming request,
// including a non-default port. It honours reverse-proxy headers so a browser
// hitting https://host:2096 does not get bounced back to a stored issuer that
// silently dropped ":2096". m.issuer() stays fixed for token signing; only
// browser round-trip URLs use this value.
func requestOrigin(r *http.Request) string {
	if r == nil {
		return ""
	}
	scheme := "https"
	if r.TLS == nil {
		scheme = "http"
	}
	host := r.Host
	if forwarded := strings.TrimSpace(r.Header.Get("X-Forwarded-Host")); forwarded != "" {
		host = strings.TrimSpace(strings.Split(forwarded, ",")[0])
	}
	if forwarded := strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")); forwarded != "" {
		scheme = strings.TrimSpace(strings.Split(forwarded, ",")[0])
	}
	if host == "" {
		return ""
	}
	return scheme + "://" + host
}

func (m *Manager) wimotekRedirectURI(s model.Settings, r *http.Request) string {
	if s.OAuthRedirectURI != "" {
		return s.OAuthRedirectURI
	}
	if origin := requestOrigin(r); origin != "" {
		return origin + "/auth/callback"
	}
	return m.issuer() + "/auth/callback"
}

func (m *Manager) wimotekAuthURL(s model.Settings, state, redirect string, forceLogin bool, r *http.Request) string {
	d, err := m.wimotekDiscover(s)
	if err != nil {
		return ""
	}
	q := url.Values{}
	q.Set("client_id", s.OAuthClientID)
	q.Set("redirect_uri", m.wimotekRedirectURI(s, r))
	q.Set("response_type", "code")
	q.Set("scope", "openid profile email")
	q.Set("state", state)
	q.Set("code_challenge", wimotekChallenge(state))
	q.Set("code_challenge_method", "S256")
	if forceLogin {
		q.Set("prompt", "login")
		q.Set("max_age", "0")
	}
	_ = redirect
	return d.AuthorizationEndpoint + "?" + q.Encode()
}

// The PKCE verifier is derived from the server-side state record, so no
// additional cookie is required beyond the state cookie.
func wimotekChallenge(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func validReturnTo(s string) string {
	if s == "" || !strings.HasPrefix(s, "/") || strings.HasPrefix(s, "//") || strings.Contains(s, "\\") {
		return "/"
	}
	return s
}

func (m *Manager) wimotekOAuth(w http.ResponseWriter, r *http.Request) {
	noStore(w)
	s := m.db.Settings()
	if !s.OAuthEnabled || s.OAuthIssuer == "" || s.OAuthClientID == "" {
		http.Error(w, "wimotek/OAuth is not linked", 503)
		return
	}
	if r.URL.Query().Get("code") == "" {
		m.wimotekStart(w, r, s)
		return
	}
	m.wimotekCallback(w, r, s)
}

func (m *Manager) wimotekStart(w http.ResponseWriter, r *http.Request, s model.Settings) {
	d, err := m.wimotekDiscover(s)
	if err != nil {
		http.Error(w, err.Error(), 502)
		return
	}
	state := util.RandomB64(24)
	verifier := util.RandomB64(48)
	redirect := validReturnTo(r.URL.Query().Get("redirect"))
	m.wmMu.Lock()
	for k, v := range m.wmStates {
		if time.Since(v.Created) > wimotekPendingTTL {
			delete(m.wmStates, k)
		}
	}
	m.wmStates[state] = wimotekState{Verifier: verifier, Redirect: redirect, Created: time.Now()}
	m.wmMu.Unlock()
	http.SetCookie(w, &http.Cookie{Name: "nav_wm_state", Value: state, Path: "/", HttpOnly: true,
		Secure: m.secureCookie(), SameSite: http.SameSiteLaxMode, MaxAge: 600})

	q := url.Values{}
	q.Set("client_id", s.OAuthClientID)
	q.Set("redirect_uri", m.wimotekRedirectURI(s, r))
	q.Set("response_type", "code")
	q.Set("scope", "openid profile email")
	q.Set("state", state)
	q.Set("code_challenge", wimotekChallenge(verifier))
	q.Set("code_challenge_method", "S256")
	if r.URL.Query().Get("prompt") == "login" || r.URL.Query().Get("max_age") == "0" {
		q.Set("prompt", "login")
		q.Set("max_age", "0")
	}
	http.Redirect(w, r, d.AuthorizationEndpoint+"?"+q.Encode(), http.StatusFound)
}

func (m *Manager) wimotekCallback(w http.ResponseWriter, r *http.Request, s model.Settings) {
	cookie, err := r.Cookie("nav_wm_state")
	if err != nil || cookie.Value == "" || cookie.Value != r.URL.Query().Get("state") {
		http.Error(w, "invalid OAuth state", 400)
		return
	}
	m.wmMu.Lock()
	st, ok := m.wmStates[cookie.Value]
	delete(m.wmStates, cookie.Value)
	m.wmMu.Unlock()
	if !ok || time.Since(st.Created) > wimotekPendingTTL {
		http.Error(w, "OAuth state expired", 400)
		return
	}
	http.SetCookie(w, &http.Cookie{Name: "nav_wm_state", Value: "", Path: "/", MaxAge: -1, HttpOnly: true, Secure: m.secureCookie()})

	d, err := m.wimotekDiscover(s)
	if err != nil {
		http.Error(w, err.Error(), 502)
		return
	}
	profile, err := m.wimotekExchange(s, d, r.URL.Query().Get("code"), m.wimotekRedirectURI(s, r), st.Verifier)
	if err != nil {
		http.Error(w, "OAuth exchange failed: "+err.Error(), 502)
		return
	}
	get := func(keys ...string) string {
		for _, k := range keys {
			if v, ok := profile[k]; ok && v != nil {
				return fmt.Sprint(v)
			}
		}
		return ""
	}
	subject := get("sub")
	if subject == "" {
		http.Error(w, "identity provider returned no subject", 502)
		return
	}
	if verified, ok := profile["email_verified"].(bool); ok && !verified {
		http.Error(w, "email is not verified by the identity provider", 403)
		return
	}
	email := get("email")
	name := get("name", "preferred_username", "nickname")

	uid, lookupErr := m.db.IdentityUser(wimotekProviderName, subject)
	if lookupErr == nil && uid > 0 {
		u, e := m.db.UserByID(uid)
		if e != nil || !u.IsActive() {
			http.Error(w, "account disabled", 403)
			return
		}
		_ = m.db.Audit(u.Username, "login.sso", wimotekProviderName, "", util.ClientIP(r))
		if err := m.Login(w, r, u); err != nil {
			http.Error(w, "session error", 500)
			return
		}
		http.Redirect(w, r, st.Redirect, http.StatusFound)
		return
	}

	// First login: keep the verified profile server-side and let the user bind
	// an existing local account or register a new one on the login page.
	token := util.RandomB64(32)
	m.wmMu.Lock()
	for k, v := range m.wmPending {
		if time.Since(v.Created) > wimotekPendingTTL {
			delete(m.wmPending, k)
		}
	}
	m.wmPending[token] = wimotekPending{Subject: subject, Email: email, Name: name, Created: time.Now()}
	m.wmMu.Unlock()
	http.Redirect(w, r, "/login?oauth_pending="+url.QueryEscape(token)+"&next="+url.QueryEscape(st.Redirect), http.StatusFound)
}

func (m *Manager) wimotekExchange(s model.Settings, d wimotekDiscovery, code, redirect, verifier string) (map[string]any, error) {
	form := url.Values{}
	form.Set("grant_type", "authorization_code")
	form.Set("code", code)
	form.Set("redirect_uri", redirect)
	form.Set("client_id", s.OAuthClientID)
	if s.OAuthClientSecret != "" {
		form.Set("client_secret", s.OAuthClientSecret)
	}
	if verifier != "" {
		form.Set("code_verifier", verifier)
	}
	req, _ := http.NewRequest(http.MethodPost, d.TokenEndpoint, strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
	if resp.StatusCode >= 400 {
		return nil, fmt.Errorf("token endpoint HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	var token struct {
		AccessToken string `json:"access_token"`
		IDToken     string `json:"id_token"`
	}
	if err := json.Unmarshal(body, &token); err != nil {
		return nil, err
	}
	if token.AccessToken == "" {
		return nil, errors.New("token endpoint returned no access_token")
	}

	var claims map[string]any
	if token.IDToken != "" {
		claims, err = m.wimotekVerifyIDToken(token.IDToken, s.OAuthClientID, d)
		if err != nil {
			return nil, fmt.Errorf("id_token: %w", err)
		}
	}
	req2, _ := http.NewRequest(http.MethodGet, d.UserInfoEndpoint, nil)
	req2.Header.Set("Authorization", "Bearer "+token.AccessToken)
	req2.Header.Set("Accept", "application/json")
	resp2, err := client.Do(req2)
	if err != nil {
		if claims != nil {
			return claims, nil
		}
		return nil, err
	}
	defer resp2.Body.Close()
	b2, _ := io.ReadAll(io.LimitReader(resp2.Body, 256*1024))
	if resp2.StatusCode >= 400 {
		if claims != nil {
			return claims, nil
		}
		return nil, fmt.Errorf("userinfo HTTP %d", resp2.StatusCode)
	}
	var info map[string]any
	if err := json.Unmarshal(b2, &info); err != nil {
		if claims != nil {
			return claims, nil
		}
		return nil, err
	}
	if claims == nil {
		return info, nil
	}
	for k, v := range info {
		if _, exists := claims[k]; !exists {
			claims[k] = v
		}
	}
	return claims, nil
}

func (m *Manager) wimotekVerifyIDToken(raw, clientID string, d wimotekDiscovery) (map[string]any, error) {
	parts := strings.Split(raw, ".")
	if len(parts) != 3 {
		return nil, errors.New("malformed id_token")
	}
	decode := func(s string) ([]byte, error) { return base64.RawURLEncoding.DecodeString(s) }
	headBytes, err := decode(parts[0])
	if err != nil {
		return nil, err
	}
	var head struct {
		Alg string `json:"alg"`
		Kid string `json:"kid"`
	}
	if err := json.Unmarshal(headBytes, &head); err != nil {
		return nil, err
	}
	if head.Alg != "RS256" {
		return nil, fmt.Errorf("unsupported id_token alg %q", head.Alg)
	}
	client := &http.Client{Timeout: 8 * time.Second}
	resp, err := client.Get(d.JWKSURI)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var jwks struct {
		Keys []struct {
			Kty string `json:"kty"`
			Kid string `json:"kid"`
			N   string `json:"n"`
			E   string `json:"e"`
		} `json:"keys"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 256*1024)).Decode(&jwks); err != nil {
		return nil, err
	}
	var pub *rsa.PublicKey
	for _, k := range jwks.Keys {
		if k.Kty != "RSA" || (head.Kid != "" && k.Kid != head.Kid) {
			continue
		}
		n, e1 := decode(k.N)
		e, e2 := decode(k.E)
		if e1 != nil || e2 != nil || len(n) == 0 || len(e) == 0 {
			continue
		}
		ei := new(big.Int).SetBytes(e).Int64()
		if ei <= 0 || ei > 1<<31 {
			continue
		}
		pub = &rsa.PublicKey{N: new(big.Int).SetBytes(n), E: int(ei)}
		break
	}
	if pub == nil {
		return nil, errors.New("no matching JWKS key")
	}
	sig, err := decode(parts[2])
	if err != nil {
		return nil, err
	}
	signed := []byte(parts[0] + "." + parts[1])
	sum := sha256.Sum256(signed)
	if err := rsa.VerifyPKCS1v15(pub, crypto.SHA256, sum[:], sig); err != nil {
		return nil, errors.New("id_token signature invalid")
	}
	payload, err := decode(parts[1])
	if err != nil {
		return nil, err
	}
	var claims map[string]any
	if err := json.Unmarshal(payload, &claims); err != nil {
		return nil, err
	}
	if claims["iss"] != d.Issuer {
		return nil, errors.New("id_token issuer mismatch")
	}
	aud := claims["aud"]
	matched := false
	switch v := aud.(type) {
	case string:
		matched = v == clientID
	case []any:
		for _, a := range v {
			if fmt.Sprint(a) == clientID {
				matched = true
			}
		}
	}
	if !matched {
		return nil, errors.New("id_token audience mismatch")
	}
	if exp, ok := claims["exp"].(float64); ok && int64(exp) < time.Now().Unix() {
		return nil, errors.New("id_token expired")
	}
	return claims, nil
}

func (m *Manager) pendingProfile(token string) (wimotekPending, bool) {
	m.wmMu.Lock()
	defer m.wmMu.Unlock()
	p, ok := m.wmPending[token]
	if !ok || time.Since(p.Created) > wimotekPendingTTL {
		delete(m.wmPending, token)
		return wimotekPending{}, false
	}
	return p, true
}

func (m *Manager) wimotekStatus(w http.ResponseWriter, r *http.Request) {
	noStore(w)
	p, ok := m.pendingProfile(r.URL.Query().Get("token"))
	if !ok {
		m.writeJSON(w, 200, map[string]any{"active": false})
		return
	}
	m.writeJSON(w, 200, map[string]any{"active": true, "provider": wimotekProviderName,
		"name": p.Name, "email": p.Email})
}

func (m *Manager) wimotekBind(w http.ResponseWriter, r *http.Request) {
	noStore(w)
	var req struct {
		Token    string `json:"token"`
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<20)).Decode(&req); err != nil {
		m.writeJSON(w, 400, map[string]any{"error": err.Error()})
		return
	}
	p, ok := m.pendingProfile(req.Token)
	if !ok {
		m.writeJSON(w, 400, map[string]any{"error": "SSO profile expired"})
		return
	}
	u, err := m.db.UserByUsername(strings.TrimSpace(req.Username))
	if err != nil {
		u, err = m.db.UserByEmail(strings.TrimSpace(req.Username))
	}
	if err != nil || !CheckPassword(u.PasswordHash, req.Password) {
		m.writeJSON(w, 401, map[string]any{"error": "invalid local credentials"})
		return
	}
	if !u.IsActive() {
		m.writeJSON(w, 403, map[string]any{"error": "account disabled"})
		return
	}
	if err := m.db.LinkIdentity(u.ID, wimotekProviderName, p.Subject, p.Email); err != nil {
		m.writeJSON(w, 500, map[string]any{"error": err.Error()})
		return
	}
	m.clearPending(req.Token)
	_ = m.db.Audit(u.Username, "sso.bind", wimotekProviderName, "", util.ClientIP(r))
	if err := m.Login(w, r, u); err != nil {
		m.writeJSON(w, 500, map[string]any{"error": err.Error()})
		return
	}
	m.writeJSON(w, 200, map[string]any{"user": u})
}

func (m *Manager) wimotekRegister(w http.ResponseWriter, r *http.Request) {
	noStore(w)
	s := m.db.Settings()
	if !s.OAuthAllowSignup {
		m.writeJSON(w, 403, map[string]any{"error": "registration_disabled"})
		return
	}
	var req struct {
		Token    string `json:"token"`
		Username string `json:"username"`
		Email    string `json:"email"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<20)).Decode(&req); err != nil {
		m.writeJSON(w, 400, map[string]any{"error": err.Error()})
		return
	}
	p, ok := m.pendingProfile(req.Token)
	if !ok {
		m.writeJSON(w, 400, map[string]any{"error": "SSO profile expired"})
		return
	}
	username := sanitizeUsername(req.Username)
	if username == "" {
		m.writeJSON(w, 400, map[string]any{"error": "invalid username"})
		return
	}
	email := strings.TrimSpace(req.Email)
	if email == "" {
		email = p.Email
	}
	if email == "" {
		m.writeJSON(w, 400, map[string]any{"error": "email is required"})
		return
	}
	if _, err := m.db.UserByEmail(email); err == nil {
		m.writeJSON(w, 409, map[string]any{"error": "email already registered"})
		return
	}
	if _, err := m.db.UserByUsername(username); err == nil {
		m.writeJSON(w, 409, map[string]any{"error": "username already registered"})
		return
	}
	if count, _ := m.db.CountUsers("free"); count >= m.cfg.MaxFreeUsers {
		m.writeJSON(w, 403, map[string]any{"error": "user quota reached"})
		return
	}
	u := model.User{Username: username, Email: email, Role: "user", Level: "free", Status: "active",
		Template: "grid", Locale: "zh-CN", Theme: "system"}
	// SSO-only accounts have no local password; the empty hash is also the
	// lockout signal used when unlinking the last identity.
	if err := m.db.CreateUser(&u, ""); err != nil {
		m.writeJSON(w, 500, map[string]any{"error": err.Error()})
		return
	}
	if err := m.db.LinkIdentity(u.ID, wimotekProviderName, p.Subject, email); err != nil {
		m.writeJSON(w, 500, map[string]any{"error": err.Error()})
		return
	}
	m.clearPending(req.Token)
	_ = m.db.Audit(u.Username, "sso.register", wimotekProviderName, "", util.ClientIP(r))
	if err := m.Login(w, r, u); err != nil {
		m.writeJSON(w, 500, map[string]any{"error": err.Error()})
		return
	}
	m.writeJSON(w, 200, map[string]any{"user": u})
}

func (m *Manager) clearPending(token string) {
	m.wmMu.Lock()
	delete(m.wmPending, token)
	m.wmMu.Unlock()
}

func (m *Manager) sloHandler(w http.ResponseWriter, r *http.Request) {
	noStore(w)
	m.Logout(w, r)
	s := m.db.Settings()
	returnTo := m.issuer() + "/"
	if origin := requestOrigin(r); origin != "" {
		returnTo = origin + "/"
	}
	if s.OAuthRedirectURI != "" {
		if u, err := url.Parse(s.OAuthRedirectURI); err == nil && u.Scheme != "" && u.Host != "" {
			returnTo = u.Scheme + "://" + u.Host + "/"
		}
	}
	if s.OAuthIssuer == "" || s.OAuthClientID == "" {
		http.Redirect(w, r, returnTo, http.StatusFound)
		return
	}
	d, err := m.wimotekDiscover(s)
	if err != nil || d.EndSessionEndpoint == "" {
		http.Redirect(w, r, returnTo, http.StatusFound)
		return
	}
	q := url.Values{}
	q.Set("post_logout_redirect_uri", returnTo)
	q.Set("state", util.RandomB64(16))
	http.Redirect(w, r, d.EndSessionEndpoint+"?"+q.Encode(), http.StatusFound)
}

// UnlinkIdentity refuses to remove the last remaining login method.
func (m *Manager) UnlinkIdentity(userID int64, provider, subject string) error {
	u, err := m.db.UserByID(userID)
	if err != nil {
		return err
	}
	identities, err := m.db.UserIdentities(userID)
	if err != nil {
		return err
	}
	if u.PasswordHash == "" && len(identities) <= 1 {
		return errors.New("cannot unlink the only remaining login method")
	}
	if err := m.db.DeleteIdentity(userID, provider, subject); err != nil {
		return err
	}
	_, _ = m.db.Exec("DELETE FROM oauth_accounts WHERE user_id=? AND provider=? AND subject=?", userID, provider, subject)
	return nil
}

// ProbeDiscovery resolves an issuer's well-known document for the admin
// console's "test connection" button. It deliberately drops the cached copy so
// the result reflects the network right now, not what was true five minutes ago.
// Returns the resolved endpoints and how long the round trip took.
func (m *Manager) ProbeDiscovery(issuer string) (map[string]any, int64, error) {
	issuer = strings.TrimRight(strings.TrimSpace(issuer), "/")
	if issuer == "" {
		return nil, 0, errors.New("oauth_issuer is not configured")
	}
	m.wmMu.Lock()
	m.wmDisc, m.wmDiscAt = nil, time.Time{}
	m.wmMu.Unlock()

	start := time.Now()
	d, err := m.wimotekDiscover(model.Settings{OAuthIssuer: issuer})
	took := time.Since(start).Milliseconds()
	if err != nil {
		return nil, took, err
	}
	return map[string]any{
		"issuer":                 d.Issuer,
		"authorization_endpoint": d.AuthorizationEndpoint,
		"token_endpoint":         d.TokenEndpoint,
		"userinfo_endpoint":      d.UserInfoEndpoint,
		"jwks_uri":               d.JWKSURI,
		"end_session_endpoint":   d.EndSessionEndpoint,
		"pkce":                   d.CodeChallengeMethods,
	}, took, nil
}

// ProviderInfo describes the built-in OIDC provider (this app acting as an IdP
// for agents and external systems). Kept next to the routes it advertises so the
// console can never show an endpoint the server does not actually serve.
func (m *Manager) ProviderInfo() map[string]any {
	iss := m.issuer()
	return map[string]any{
		"issuer":                 iss,
		"discovery":              iss + "/.well-known/openid-configuration",
		"authorization_endpoint": iss + "/oauth/authorize",
		"token_endpoint":         iss + "/oauth/token",
		"userinfo_endpoint":      iss + "/oauth/userinfo",
		"jwks_uri":               iss + "/oauth/jwks",
		"end_session_endpoint":   iss + "/oauth/logout",
		"signing":                "RS256",
		"pkce":                   "S256",
		"scopes":                 []string{"openid", "profile", "email"},
	}
}
