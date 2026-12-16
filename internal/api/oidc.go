package api

import (
	"context"
	"crypto"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const (
	oidcDiscoveryTTL   = 15 * time.Minute
	oidcJwksTTL        = 15 * time.Minute
	oidcPendingTTL     = 10 * time.Minute
	maxOidcPendingSize = 500
)

type OAuthIdentityInfo struct {
	ID          int64  `json:"id"`
	UserID      int64  `json:"user_id"`
	Provider    string `json:"provider"`
	ProviderSub string `json:"provider_sub"`
	Email       string `json:"email"`
	LinkedAt    string `json:"linked_at"`
}

type OAuthConfigCheckItem struct {
	ID     string `json:"id"`
	Label  string `json:"label"`
	OK     bool   `json:"ok"`
	Detail string `json:"detail"`
}

type OidcDiscoveryDocument struct {
	Issuer                string `json:"issuer"`
	AuthorizationEndpoint string `json:"authorization_endpoint"`
	TokenEndpoint         string `json:"token_endpoint"`
	UserinfoEndpoint      string `json:"userinfo_endpoint,omitempty"`
	JwksURI               string `json:"jwks_uri,omitempty"`
	EndSessionEndpoint    string `json:"end_session_endpoint,omitempty"`
}

type OAuthLiveValidationResult struct {
	OK        bool                   `json:"ok"`
	Error     string                 `json:"error,omitempty"`
	Checks    []OAuthConfigCheckItem `json:"checks"`
	Discovery *OidcDiscoveryDocument `json:"discovery,omitempty"`
}

type cachedDiscovery struct {
	doc       OidcDiscoveryDocument
	expiresAt time.Time
}

type jwkKey struct {
	Kty string `json:"kty"`
	Kid string `json:"kid"`
	Use string `json:"use"`
	Alg string `json:"alg"`
	N   string `json:"n"`
	E   string `json:"e"`
}

type cachedJWKS struct {
	keys      []jwkKey
	expiresAt time.Time
}

type pendingOidcProfile struct {
	Provider          string
	Sub               string
	Email             string
	Name              string
	PreferredUsername string
	IDToken           string
	ReturnTo          string
	ExpiresAt         time.Time
}

type effectiveOAuthConfig struct {
	Issuer                   string
	ClientID                 string
	ClientSecret             string
	ClientSecretSource       string // "db" | "env" | "none"
	RedirectURI              string
	CredentialsReady         bool
	Linked                   bool
	Configured               bool
	AllowNewUserRegistration bool
}

func setNoStoreAuthHeaders(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate, private")
	w.Header().Set("Pragma", "no-cache")
	w.Header().Set("Expires", "0")
	w.Header().Set("CDN-Cache-Control", "no-store")
}

func isBlockedInternalHost(hostname string) bool {
	host := strings.ToLower(strings.Trim(hostname, "[]"))
	if host == "" ||
		host == "localhost" ||
		host == "127.0.0.1" ||
		host == "::1" ||
		host == "0.0.0.0" ||
		host == "169.254.169.254" ||
		strings.HasPrefix(host, "127.") ||
		strings.HasPrefix(host, "169.254.") ||
		strings.HasPrefix(host, "10.") ||
		strings.HasPrefix(host, "192.168.") ||
		strings.HasSuffix(host, ".internal") ||
		strings.HasSuffix(host, ".local") ||
		strings.HasSuffix(host, ".localhost") {
		return true
	}
	if strings.HasPrefix(host, "172.") {
		parts := strings.Split(host, ".")
		if len(parts) >= 2 {
			if n, err := strconv.Atoi(parts[1]); err == nil && n >= 16 && n <= 31 {
				return true
			}
		}
	}
	return false
}

func validateOidcEndpointURL(raw string) (string, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", false
	}
	u, err := url.Parse(trimmed)
	if err != nil || !strings.EqualFold(u.Scheme, "https") || u.Host == "" || u.User != nil {
		return "", false
	}
	if isBlockedInternalHost(u.Hostname()) {
		return "", false
	}
	return u.String(), true
}

func sanitizeRedirectURI(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	u, err := url.Parse(trimmed)
	if err != nil || u.Host == "" || u.User != nil || u.Fragment != "" {
		return ""
	}
	formatNorm := func(scheme string) string {
		pathPart := u.Path
		if pathPart == "/" && !strings.HasSuffix(trimmed, "/") {
			pathPart = ""
		}
		out := scheme + "://" + u.Host + pathPart
		if u.RawQuery != "" {
			out += "?" + u.RawQuery
		}
		return out
	}
	if strings.EqualFold(u.Scheme, "https") {
		return formatNorm("https")
	}
	host := strings.ToLower(u.Hostname())
	if strings.EqualFold(u.Scheme, "http") && (host == "localhost" || host == "127.0.0.1") {
		return formatNorm("http")
	}
	return ""
}

func sanitizeReturnTo(raw, fallback string) string {
	if fallback == "" {
		fallback = "/"
	}
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || !strings.HasPrefix(trimmed, "/") {
		return fallback
	}
	if strings.HasPrefix(trimmed, "//") || strings.HasPrefix(trimmed, `/\`) {
		return fallback
	}
	if strings.ContainsAny(trimmed, "\r\n\x00") {
		return fallback
	}
	u, err := url.Parse(trimmed)
	if err != nil || u.Scheme != "" || u.Host != "" {
		return fallback
	}
	out := u.Path
	if out == "" {
		out = "/"
	}
	if u.RawQuery != "" {
		out += "?" + u.RawQuery
	}
	if u.Fragment != "" {
		out += "#" + u.Fragment
	}
	return out
}

func resolveOAuthEncryptionKey(envKey, dataDir string) []byte {
	if k := strings.TrimSpace(envKey); k != "" {
		sum := sha256.Sum256([]byte(k))
		return sum[:]
	}
	if dataDir != "" {
		keyPath := filepath.Join(dataDir, ".oauth-master.key")
		if raw, err := os.ReadFile(keyPath); err == nil {
			hexStr := strings.TrimSpace(string(raw))
			if len(hexStr) == 64 {
				if decoded, decErr := hex.DecodeString(hexStr); decErr == nil && len(decoded) == 32 {
					return decoded
				}
			}
		}
		_ = os.MkdirAll(dataDir, 0o755)
		generated := make([]byte, 32)
		_, _ = rand.Read(generated)
		_ = os.WriteFile(keyPath, []byte(hex.EncodeToString(generated)), 0o600)
		return generated
	}
	generated := make([]byte, 32)
	_, _ = rand.Read(generated)
	return generated
}

func encryptOAuthSecret(plaintext string, key []byte) (string, error) {
	clean := strings.TrimSpace(plaintext)
	if clean == "" {
		return "", nil
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	iv := make([]byte, 12)
	if _, err := io.ReadFull(rand.Reader, iv); err != nil {
		return "", err
	}
	sealed := gcm.Seal(nil, iv, []byte(clean), nil)
	tagSize := gcm.Overhead()
	if len(sealed) < tagSize {
		return "", errors.New("encryption failed")
	}
	ct := sealed[:len(sealed)-tagSize]
	tag := sealed[len(sealed)-tagSize:]
	return fmt.Sprintf("v1:%s:%s:%s",
		base64.StdEncoding.EncodeToString(iv),
		base64.StdEncoding.EncodeToString(tag),
		base64.StdEncoding.EncodeToString(ct),
	), nil
}

func decryptOAuthSecret(ciphertext string, key []byte) string {
	parts := strings.Split(ciphertext, ":")
	if len(parts) != 4 || parts[0] != "v1" {
		return ""
	}
	iv, err1 := base64.StdEncoding.DecodeString(parts[1])
	tag, err2 := base64.StdEncoding.DecodeString(parts[2])
	ct, err3 := base64.StdEncoding.DecodeString(parts[3])
	if err1 != nil || err2 != nil || err3 != nil {
		return ""
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return ""
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return ""
	}
	combined := append(ct, tag...)
	plain, err := gcm.Open(nil, iv, combined, nil)
	if err != nil {
		return ""
	}
	return string(plain)
}

func (s *Server) getOAuthClientSecret() (string, string) {
	var enc string
	if err := s.store.SQL.QueryRow("SELECT value FROM site_settings WHERE `key` = 'oauth_client_secret_enc'").Scan(&enc); err == nil && enc != "" {
		if dec := decryptOAuthSecret(enc, s.oauthEncKey); dec != "" {
			return dec, "db"
		}
	}
	if envSec := strings.TrimSpace(s.cfg.WimotekClientSecret); envSec != "" {
		return envSec, "env"
	}
	return "", "none"
}

func (s *Server) setOAuthClientSecret(plaintext string) error {
	clean := strings.TrimSpace(plaintext)
	if clean == "" {
		return s.store.WithWriteLock(func() error {
			_, e := s.store.SQL.Exec("DELETE FROM site_settings WHERE `key` = 'oauth_client_secret_enc'")
			return e
		})
	}
	enc, err := encryptOAuthSecret(clean, s.oauthEncKey)
	if err != nil {
		return err
	}
	return s.setSettingKV(map[string]string{"oauth_client_secret_enc": enc})
}

func (s *Server) clearOidcDiscoveryCache() {
	s.oauthMu.Lock()
	s.oidcDiscovery = make(map[string]cachedDiscovery)
	s.oidcJwks = make(map[string]cachedJWKS)
	s.oauthMu.Unlock()
}

func (s *Server) discoverOidcMetadata(ctx context.Context, issuer string, forceRefresh bool) (OidcDiscoveryDocument, error) {
	normalized := strings.TrimRight(strings.TrimSpace(issuer), "/")
	if _, ok := validateOidcEndpointURL(normalized); !ok {
		return OidcDiscoveryDocument{}, errors.New("OIDC Issuer 必须是有效的 HTTPS 公开地址")
	}
	if !forceRefresh {
		s.oauthMu.Lock()
		if cached, ok := s.oidcDiscovery[normalized]; ok && time.Now().Before(cached.expiresAt) {
			s.oauthMu.Unlock()
			return cached.doc, nil
		}
		s.oauthMu.Unlock()
	}

	reqCtx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, normalized+"/.well-known/openid-configuration", nil)
	if err != nil {
		return OidcDiscoveryDocument{}, err
	}
	req.Header.Set("Accept", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return OidcDiscoveryDocument{}, fmt.Errorf("OIDC Discovery 请求失败: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return OidcDiscoveryDocument{}, fmt.Errorf("OIDC Discovery 请求失败 (HTTP %d)", resp.StatusCode)
	}

	var raw OidcDiscoveryDocument
	if err := json.NewDecoder(io.LimitReader(resp.Body, 256*1024)).Decode(&raw); err != nil {
		return OidcDiscoveryDocument{}, fmt.Errorf("OIDC Discovery 响应解析失败: %w", err)
	}
	authEP, ok1 := validateOidcEndpointURL(raw.AuthorizationEndpoint)
	tokEP, ok2 := validateOidcEndpointURL(raw.TokenEndpoint)
	if !ok1 || !ok2 {
		return OidcDiscoveryDocument{}, errors.New("OIDC Discovery 缺少有效的 authorization_endpoint 或 token_endpoint")
	}
	userEP, _ := validateOidcEndpointURL(raw.UserinfoEndpoint)
	jwksURI, _ := validateOidcEndpointURL(raw.JwksURI)
	endSess, _ := validateOidcEndpointURL(raw.EndSessionEndpoint)
	iss := strings.TrimRight(strings.TrimSpace(raw.Issuer), "/")
	if iss == "" {
		iss = normalized
	}

	doc := OidcDiscoveryDocument{
		Issuer:                iss,
		AuthorizationEndpoint: authEP,
		TokenEndpoint:         tokEP,
		UserinfoEndpoint:      userEP,
		JwksURI:               jwksURI,
		EndSessionEndpoint:    endSess,
	}

	s.oauthMu.Lock()
	s.oidcDiscovery[normalized] = cachedDiscovery{doc: doc, expiresAt: time.Now().Add(oidcDiscoveryTTL)}
	s.oauthMu.Unlock()
	return doc, nil
}

func (s *Server) fetchJWKSKeys(ctx context.Context, jwksURI string, forceRefresh bool) ([]jwkKey, error) {
	if !forceRefresh {
		s.oauthMu.Lock()
		if cached, ok := s.oidcJwks[jwksURI]; ok && time.Now().Before(cached.expiresAt) {
			s.oauthMu.Unlock()
			return cached.keys, nil
		}
		s.oauthMu.Unlock()
	}
	reqCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, jwksURI, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("JWKS 请求失败: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("JWKS 请求失败 (HTTP %d)", resp.StatusCode)
	}
	var payload struct {
		Keys []jwkKey `json:"keys"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 256*1024)).Decode(&payload); err != nil {
		return nil, fmt.Errorf("JWKS 解析失败: %w", err)
	}
	s.oauthMu.Lock()
	s.oidcJwks[jwksURI] = cachedJWKS{keys: payload.Keys, expiresAt: time.Now().Add(oidcJwksTTL)}
	s.oauthMu.Unlock()
	return payload.Keys, nil
}

func (s *Server) verifyOAuthConfigurationLive(ctx context.Context, issuer, clientID, clientSecret, redirectURI, effectiveRedirectURI string) OAuthLiveValidationResult {
	checks := make([]OAuthConfigCheckItem, 0, 7)
	rawIssuer := strings.TrimRight(strings.TrimSpace(issuer), "/")
	_, validIssuer := validateOidcEndpointURL(rawIssuer)
	if validIssuer {
		checks = append(checks, OAuthConfigCheckItem{
			ID:     "issuer",
			Label:  "OIDC Issuer 地址",
			OK:     true,
			Detail: "有效 HTTPS 地址：" + rawIssuer,
		})
	} else {
		checks = append(checks, OAuthConfigCheckItem{
			ID:     "issuer",
			Label:  "OIDC Issuer 地址",
			OK:     false,
			Detail: "必须为有效的公网 HTTPS 地址（禁止内网或非 HTTPS）",
		})
	}

	cleanCID := strings.TrimSpace(clientID)
	checks = append(checks, OAuthConfigCheckItem{
		ID:    "client_id",
		Label: "Client ID (OAUTH_CLIENT_ID)",
		OK:    cleanCID != "",
		Detail: func() string {
			if cleanCID != "" {
				return fmt.Sprintf("已配置（%s）", cleanCID)
			}
			return "缺少 OAUTH_CLIENT_ID"
		}(),
	})

	cleanSec := strings.TrimSpace(clientSecret)
	checks = append(checks, OAuthConfigCheckItem{
		ID:    "client_secret",
		Label: "Client Secret (OAUTH_CLIENT_SECRET)",
		OK:    cleanSec != "",
		Detail: func() string {
			if cleanSec != "" {
				return "已配置密钥（服务端加密保管）"
			}
			return "缺少 OAUTH_CLIENT_SECRET"
		}(),
	})

	rawRedir := strings.TrimSpace(redirectURI)
	sanRedir := sanitizeRedirectURI(rawRedir)
	resolvedRedir := sanRedir
	if resolvedRedir == "" {
		resolvedRedir = strings.TrimSpace(effectiveRedirectURI)
	}
	redirOK := rawRedir == "" || sanRedir != ""
	redirDetail := "使用当前站点自动推导 /auth/callback"
	if rawRedir == "" && resolvedRedir != "" {
		redirDetail = "当前站点自动推导生效地址：" + resolvedRedir
	} else if rawRedir != "" {
		if sanRedir != "" {
			redirDetail = "有效回调地址：" + sanRedir
		} else {
			redirDetail = "回调地址格式无效（需为有效的 https:// 回调地址）"
		}
	}
	checks = append(checks, OAuthConfigCheckItem{
		ID:     "redirect_uri",
		Label:  "回调地址 (OAUTH_REDIRECT_URI)",
		OK:     redirOK,
		Detail: redirDetail,
	})

	var disc *OidcDiscoveryDocument
	if validIssuer {
		doc, err := s.discoverOidcMetadata(ctx, rawIssuer, true)
		if err != nil {
			checks = append(checks, OAuthConfigCheckItem{
				ID:     "discovery",
				Label:  "OIDC 自动发现 (.well-known/openid-configuration)",
				OK:     false,
				Detail: err.Error(),
			})
		} else {
			disc = &doc
			checks = append(checks, OAuthConfigCheckItem{
				ID:     "discovery",
				Label:  "OIDC 自动发现 (.well-known/openid-configuration)",
				OK:     true,
				Detail: fmt.Sprintf("已发现授权端点 %s 与令牌端点 %s", doc.AuthorizationEndpoint, doc.TokenEndpoint),
			})
		}
	} else {
		checks = append(checks, OAuthConfigCheckItem{
			ID:     "discovery",
			Label:  "OIDC 自动发现 (.well-known/openid-configuration)",
			OK:     false,
			Detail: "由于 OIDC Issuer 无效，已跳过发现探测",
		})
	}

	if disc != nil && disc.JwksURI != "" {
		keys, err := s.fetchJWKSKeys(ctx, disc.JwksURI, true)
		if err != nil {
			checks = append(checks, OAuthConfigCheckItem{
				ID:     "jwks",
				Label:  "JWKS 签名公钥集",
				OK:     false,
				Detail: err.Error(),
			})
		} else if len(keys) == 0 {
			checks = append(checks, OAuthConfigCheckItem{
				ID:     "jwks",
				Label:  "JWKS 签名公钥集",
				OK:     false,
				Detail: "JWKS 端点返回空密钥列表",
			})
		} else {
			checks = append(checks, OAuthConfigCheckItem{
				ID:     "jwks",
				Label:  "JWKS 签名公钥集",
				OK:     true,
				Detail: fmt.Sprintf("已获取 %d 把验签公钥（%s）", len(keys), disc.JwksURI),
			})
		}
	} else if disc != nil {
		checks = append(checks, OAuthConfigCheckItem{
			ID:     "jwks",
			Label:  "JWKS 签名公钥集",
			OK:     true,
			Detail: "Discovery 未声明 jwks_uri，登录时将通过 UserInfo 校验",
		})
	}

	if disc != nil && disc.AuthorizationEndpoint != "" && cleanCID != "" && resolvedRedir != "" && redirOK {
		oauthErrCodes := map[string]bool{
			"invalid_request":       true,
			"invalid_client":        true,
			"unauthorized_client":   true,
			"redirect_uri_mismatch": true,
		}
		probeCheck := OAuthConfigCheckItem{
			ID:     "authorize_probe",
			Label:  "授权端点 Client ID 与回调地址预检",
			OK:     true,
			Detail: fmt.Sprintf("已就绪（登录时将发送 redirect_uri=%s）", resolvedRedir),
		}
		if probeU, parseErr := url.Parse(disc.AuthorizationEndpoint); parseErr == nil {
			verifier := randomHex(24)
			sum := sha256.Sum256([]byte(verifier))
			challenge := base64.RawURLEncoding.EncodeToString(sum[:])
			pq := probeU.Query()
			pq.Set("client_id", cleanCID)
			pq.Set("redirect_uri", resolvedRedir)
			pq.Set("response_type", "code")
			pq.Set("scope", "openid profile email")
			pq.Set("state", "probe_"+randomHex(8))
			pq.Set("code_challenge", challenge)
			pq.Set("code_challenge_method", "S256")
			probeU.RawQuery = pq.Encode()

			reqCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			defer cancel()
			if req, reqErr := http.NewRequestWithContext(reqCtx, http.MethodGet, probeU.String(), nil); reqErr == nil {
				req.Header.Set("Accept", "application/json, text/html")
				noRedirClient := &http.Client{
					Timeout: 5 * time.Second,
					CheckRedirect: func(*http.Request, []*http.Request) error {
						return http.ErrUseLastResponse
					},
				}
				if resp, doErr := noRedirClient.Do(req); doErr == nil {
					defer resp.Body.Close()
					detectedErr := ""
					detectedDesc := ""
					if resp.StatusCode >= 300 && resp.StatusCode < 400 {
						if loc := resp.Header.Get("Location"); loc != "" {
							if locU, lErr := url.Parse(loc); lErr == nil {
								errCode := strings.TrimSpace(locU.Query().Get("error"))
								if oauthErrCodes[errCode] {
									detectedErr = errCode
									detectedDesc = strings.TrimSpace(locU.Query().Get("error_description"))
								}
							}
						}
					} else if resp.StatusCode >= 200 && resp.StatusCode < 500 {
						ct := strings.ToLower(resp.Header.Get("Content-Type"))
						if strings.Contains(ct, "application/json") {
							var errBody struct {
								Error            string `json:"error"`
								ErrorDescription string `json:"error_description"`
							}
							if json.NewDecoder(io.LimitReader(resp.Body, 16384)).Decode(&errBody) == nil {
								if oauthErrCodes[errBody.Error] {
									detectedErr = errBody.Error
									detectedDesc = errBody.ErrorDescription
								}
							}
						}
					}
					if detectedErr != "" {
						descSuffix := ""
						if detectedDesc != "" {
							descSuffix = ": " + detectedDesc
						}
						probeCheck.OK = false
						probeCheck.Detail = fmt.Sprintf("OAuth 平台拒绝参数 (%s%s)。请确认平台已精确注册 client_id=%s 且回调地址完全等于 %s",
							detectedErr, descSuffix, cleanCID, resolvedRedir)
					} else {
						probeCheck.OK = true
						probeCheck.Detail = fmt.Sprintf("授权端点校验通过（client_id=%s，redirect_uri=%s）", cleanCID, resolvedRedir)
					}
				}
			}
		}
		checks = append(checks, probeCheck)
	}

	for _, c := range checks {
		if !c.OK {
			return OAuthLiveValidationResult{
				OK:        false,
				Error:     fmt.Sprintf("%s 校验未通过：%s", c.Label, c.Detail),
				Checks:    checks,
				Discovery: disc,
			}
		}
	}
	return OAuthLiveValidationResult{
		OK:        true,
		Checks:    checks,
		Discovery: disc,
	}
}

func decodeBase64URLJSON(seg string) (map[string]any, error) {
	b, err := base64.RawURLEncoding.DecodeString(seg)
	if err != nil {
		return nil, err
	}
	var out map[string]any
	if err := json.Unmarshal(b, &out); err != nil {
		return nil, err
	}
	return out, nil
}

func (s *Server) verifyOidcIDToken(ctx context.Context, idToken string, meta OidcDiscoveryDocument, clientID, expectedNonce string) (map[string]any, error) {
	parts := strings.Split(idToken, ".")
	if len(parts) != 3 {
		return nil, errors.New("malformed ID token")
	}
	header, err := decodeBase64URLJSON(parts[0])
	if err != nil {
		return nil, err
	}
	payload, err := decodeBase64URLJSON(parts[1])
	if err != nil {
		return nil, err
	}
	if alg, _ := header["alg"].(string); alg != "RS256" {
		return nil, errors.New("unsupported ID token alg")
	}

	iss, _ := payload["iss"].(string)
	if strings.TrimRight(iss, "/") != strings.TrimRight(meta.Issuer, "/") {
		return nil, errors.New("ID token issuer mismatch")
	}
	audOK := false
	switch aud := payload["aud"].(type) {
	case string:
		audOK = aud == clientID
	case []any:
		for _, item := range aud {
			if sVal, ok := item.(string); ok && sVal == clientID {
				audOK = true
				break
			}
		}
	}
	if !audOK {
		return nil, errors.New("ID token audience mismatch")
	}
	expFloat, _ := payload["exp"].(float64)
	if expFloat <= 0 || int64(expFloat*1000) <= time.Now().UnixMilli()-30000 {
		return nil, errors.New("ID token expired")
	}
	if expectedNonce != "" {
		if tokNonce, ok := payload["nonce"].(string); ok && tokNonce != "" && tokNonce != expectedNonce {
			return nil, errors.New("ID token nonce mismatch")
		}
	}
	if meta.JwksURI == "" {
		return payload, nil
	}

	keys, err := s.fetchJWKSKeys(ctx, meta.JwksURI, false)
	if err != nil {
		return nil, err
	}
	kid, _ := header["kid"].(string)
	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return nil, err
	}
	hashed := sha256.Sum256([]byte(parts[0] + "." + parts[1]))

	for _, k := range keys {
		if kid != "" && k.Kid != "" && k.Kid != kid {
			continue
		}
		if k.Kty != "RSA" || k.N == "" || k.E == "" {
			continue
		}
		nBytes, err1 := base64.RawURLEncoding.DecodeString(k.N)
		eBytes, err2 := base64.RawURLEncoding.DecodeString(k.E)
		if err1 != nil || err2 != nil {
			continue
		}
		pub := &rsa.PublicKey{
			N: new(big.Int).SetBytes(nBytes),
			E: int(new(big.Int).SetBytes(eBytes).Int64()),
		}
		if pub.E <= 0 {
			continue
		}
		if rsa.VerifyPKCS1v15(pub, crypto.SHA256, hashed[:], sig) == nil {
			return payload, nil
		}
	}
	return nil, errors.New("ID token signature verification failed")
}

func buildEndSessionURL(endSessionEndpoint, registeredRedirectURI, idTokenHint, clientID string) string {
	ep, ok := validateOidcEndpointURL(endSessionEndpoint)
	if !ok {
		return ""
	}
	ru, err := url.Parse(registeredRedirectURI)
	if err != nil || ru.Scheme == "" || ru.Host == "" {
		return ""
	}
	eu, err := url.Parse(ep)
	if err != nil {
		return ""
	}
	q := eu.Query()
	q.Set("post_logout_redirect_uri", ru.Scheme+"://"+ru.Host+"/")
	if clientID != "" {
		q.Set("client_id", clientID)
	}
	if idTokenHint != "" {
		q.Set("id_token_hint", idTokenHint)
	}
	eu.RawQuery = q.Encode()
	return eu.String()
}

func canUnlinkOAuthIdentity(hasLocalPassword bool, linkedIdentityCount int) (bool, string, string) {
	if !hasLocalPassword && linkedIdentityCount <= 1 {
		return false, "cannot_unlink_sole_login_method", "无法解绑：该 OIDC 身份是此账号唯一的登录方式，请先设置本地密码后再执行解绑"
	}
	return true, "", ""
}

func (s *Server) getEffectiveOAuthConfig(r *http.Request) effectiveOAuthConfig {
	st := s.getSiteSettings()
	issuer := sanitizeWimotekIssuer(st.OAuthIssuer, s.cfg.WimotekIssuer)
	clientID := strings.TrimSpace(st.OAuthClientID)
	secret, secretSrc := s.getOAuthClientSecret()
	redirectURI := sanitizeRedirectURI(st.OAuthRedirectURI)
	if redirectURI == "" {
		redirectURI = s.getRedirectURI(r)
	}
	credsReady := issuer != "" && clientID != "" && secret != ""
	linked := st.OAuthLinked
	return effectiveOAuthConfig{
		Issuer:                   issuer,
		ClientID:                 clientID,
		ClientSecret:             secret,
		ClientSecretSource:       secretSrc,
		RedirectURI:              redirectURI,
		CredentialsReady:         credsReady,
		Linked:                   linked,
		Configured:               linked && credsReady,
		AllowNewUserRegistration: st.RegistrationEnabled && st.OAuthAllowRegistration,
	}
}

func (s *Server) listUserOAuthIdentities(userID int64) []OAuthIdentityInfo {
	out := make([]OAuthIdentityInfo, 0)
	rows, err := s.store.SQL.Query(
		`SELECT id, user_id, provider, provider_sub, email, linked_at FROM user_oauth_identities WHERE user_id = ? ORDER BY id ASC`,
		userID,
	)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var item OAuthIdentityInfo
		if rows.Scan(&item.ID, &item.UserID, &item.Provider, &item.ProviderSub, &item.Email, &item.LinkedAt) == nil {
			out = append(out, item)
		}
	}
	return out
}

func (s *Server) syncLegacyUserOAuthColumns(userID int64) {
	var prov, sub string
	err := s.store.SQL.QueryRow(
		`SELECT provider, provider_sub FROM user_oauth_identities WHERE user_id = ? ORDER BY id ASC LIMIT 1`,
		userID,
	).Scan(&prov, &sub)
	_ = s.store.WithWriteLock(func() error {
		if err == nil && prov != "" && sub != "" {
			_, e := s.store.SQL.Exec(`UPDATE users SET oauth_provider = ?, oauth_sub = ?, updated_at = ? WHERE id = ?`, prov, sub, nowISO(), userID)
			return e
		}
		_, e := s.store.SQL.Exec(`UPDATE users SET oauth_provider = NULL, oauth_sub = NULL, updated_at = ? WHERE id = ?`, nowISO(), userID)
		return e
	})
}

func (s *Server) createPendingOidcOnboarding(p pendingOidcProfile) string {
	now := time.Now()
	p.ExpiresAt = now.Add(oidcPendingTTL)
	tok := randomHex(32)
	s.oauthMu.Lock()
	for k, v := range s.oidcPending {
		if now.After(v.ExpiresAt) {
			delete(s.oidcPending, k)
		}
	}
	if len(s.oidcPending) >= maxOidcPendingSize {
		for k := range s.oidcPending {
			delete(s.oidcPending, k)
			if len(s.oidcPending) < maxOidcPendingSize {
				break
			}
		}
	}
	s.oidcPending[tok] = p
	s.oauthMu.Unlock()
	return tok
}

func (s *Server) peekPendingOidcOnboarding(token string) (pendingOidcProfile, bool) {
	s.oauthMu.Lock()
	defer s.oauthMu.Unlock()
	p, ok := s.oidcPending[token]
	if !ok {
		return pendingOidcProfile{}, false
	}
	if time.Now().After(p.ExpiresAt) {
		delete(s.oidcPending, token)
		return pendingOidcProfile{}, false
	}
	return p, true
}

func (s *Server) consumePendingOidcOnboarding(token string) (pendingOidcProfile, bool) {
	s.oauthMu.Lock()
	defer s.oauthMu.Unlock()
	p, ok := s.oidcPending[token]
	if !ok {
		return pendingOidcProfile{}, false
	}
	delete(s.oidcPending, token)
	if time.Now().After(p.ExpiresAt) {
		return pendingOidcProfile{}, false
	}
	return p, true
}
