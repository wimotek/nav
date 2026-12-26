package api

import (
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wimotek/nav/internal/config"
	"github.com/wimotek/nav/internal/db"
	"github.com/wimotek/nav/internal/probe"
	"golang.org/x/crypto/bcrypt"
)

const (
	sessionCookieName        = "nav_session"
	oauthStateCookie         = "nav_oauth_state"
	defaultRememberLoginDays = 0 // 0 = permanent by default
	maxRememberLoginDays     = 3650
	maxDeviceNoteLength      = 60
	cookiePermanentMaxAgeSec = 400 * 24 * 3600 // Browser max (400d), refreshed on /api/me
)

type Server struct {
	cfg   config.Config
	store *db.Store

	oauthMu       sync.Mutex
	oauthStates   map[string]oauthPendingState
	oidcDiscovery map[string]cachedDiscovery
	oidcJwks      map[string]cachedJWKS
	oidcPending   map[string]pendingOidcProfile
	oauthEncKey   []byte

	touchMu        sync.Mutex
	sessionTouched map[string]time.Time
	tokenTouched   map[int64]time.Time

	settingsMu      sync.RWMutex
	settingsCache   map[string]string
	settingsCacheAt time.Time

	resetRateMu      sync.Mutex
	resetRateBuckets map[string][]int64

	httpClient *http.Client
}

type oauthPendingState struct {
	nonce        string
	oidcNonce    string
	codeVerifier string
	linkUserID   int64
	redirectURI  string
	returnTo     string
	expiresAt    time.Time
}

func NewServer(cfg config.Config, store *db.Store) *Server {
	return &Server{
		cfg:            cfg,
		store:          store,
		oauthStates:    make(map[string]oauthPendingState),
		oidcDiscovery:  make(map[string]cachedDiscovery),
		oidcJwks:       make(map[string]cachedJWKS),
		oidcPending:    make(map[string]pendingOidcProfile),
		oauthEncKey:    resolveOAuthEncryptionKey(cfg.OAuthEncryptionKey, cfg.DataDir),
		sessionTouched:   make(map[string]time.Time),
		tokenTouched:     make(map[int64]time.Time),
		resetRateBuckets: make(map[string][]int64),
		httpClient: &http.Client{
			Timeout: 8 * time.Second,
		},
	}
}

type UserRecord struct {
	ID                int64
	Username          string
	Email             string
	DisplayName       string
	PasswordHash      string
	HasLocalPassword  bool
	Role              string
	Tier              string
	IsActive          bool
	EmailVerified     bool
	DefaultScope      string
	SearchIncludeSite bool
	HomepageTemplate  string
	DefaultFocusMode  bool
	Theme             string
	Locale            string
	OAuthProvider     string
	OAuthSub          string
	CreatedAt         string
	UpdatedAt         string
}

type AuthContext struct {
	User                  *UserRecord
	Method                string // "session" | "api_token" | ""
	TokenScopes           string
	SessionTokenHash      string
	SessionExpiresAt      int64
	SessionRememberDevice bool
	SessionOidcIDToken    string
}

type TierQuota struct {
	Bookmarks int `json:"bookmarks"`
	Groups    int `json:"groups"`
	APITokens int `json:"api_tokens"`
}

type PlanQuotas struct {
	Free       TierQuota `json:"free"`
	Pro        TierQuota `json:"pro"`
	Enterprise TierQuota `json:"enterprise"`
}

type SiteSettings struct {
	SiteName                      string     `json:"site_name"`
	SiteTagline                   string     `json:"site_tagline"`
	IssuerURL                     string     `json:"issuer_url"`
	RegistrationEnabled           bool       `json:"registration_enabled"`
	EmailVerificationRequired     bool       `json:"email_verification_required"`
	FreeUserLimit                 int        `json:"free_user_limit"`
	RememberLoginDays             int        `json:"remember_login_days"`
	AllowLanProbe                 bool       `json:"allow_lan_probe"`
	AuditRetentionDays            int        `json:"audit_retention_days"`
	AuditMaxRows                  int        `json:"audit_max_rows"`
	BackupRetentionCount          int        `json:"backup_retention_count"`
	TurnstileEnabled              bool       `json:"turnstile_enabled"`
	TurnstileSiteKey              string     `json:"turnstile_site_key"`
	TurnstileSecretKeyConfigured  bool       `json:"turnstile_secret_key_configured"`
	TurnstileSecretKeySource      string     `json:"turnstile_secret_key_source"`
	WimotekOAuthEnabled           bool       `json:"wimotek_oauth_enabled"`
	WimotekIssuer                 string     `json:"wimotek_issuer"`
	OAuthIssuer                   string     `json:"oauth_issuer"`
	OAuthClientID                 string     `json:"oauth_client_id"`
	OAuthRedirectURI              string     `json:"oauth_redirect_uri"`
	OAuthAllowRegistration        bool       `json:"oauth_allow_registration"`
	OAuthLinked                   bool       `json:"oauth_linked"`
	OAuthCredentialsReady         bool       `json:"oauth_credentials_ready"`
	OAuthClientSecretConfigured   bool       `json:"oauth_client_secret_configured"`
	OAuthClientSecretSource       string     `json:"oauth_client_secret_source"`
	WimotekEnvReady               bool       `json:"wimotek_env_ready"`
	WimotekRedirectURI            string     `json:"wimotek_redirect_uri,omitempty"`
	WimotekClientIDConfigured     bool       `json:"wimotek_client_id_configured"`
	WimotekClientSecretConfigured bool       `json:"wimotek_client_secret_configured"`
	DBDriver                      string     `json:"db_driver"`
	CacheDriver                   string     `json:"cache_driver"`
	RedisURL                      string     `json:"redis_url"`
	RedisHost                     string     `json:"redis_host"`
	RedisPort                     int        `json:"redis_port"`
	RedisDB                       int        `json:"redis_db"`
	RedisUsername                 string     `json:"redis_username"`
	RedisTLS                      bool       `json:"redis_tls"`
	RedisKeyPrefix                string     `json:"redis_key_prefix"`
	RedisDefaultTTL               int        `json:"redis_default_ttl"`
	RedisPasswordConfigured       bool       `json:"redis_password_configured"`
	RedisPasswordSource           string     `json:"redis_password_source"`
	SQLCacheEntries               int        `json:"sql_cache_entries"`
	SMTPEnabled                   bool       `json:"smtp_enabled"`
	SMTPHost                      string     `json:"smtp_host"`
	SMTPPort                      int        `json:"smtp_port"`
	SMTPSecure                    string     `json:"smtp_secure"`
	SMTPUser                      string     `json:"smtp_user"`
	SMTPFromEmail                 string     `json:"smtp_from_email"`
	SMTPFromName                  string     `json:"smtp_from_name"`
	SMTPPassConfigured            bool       `json:"smtp_pass_configured"`
	SMTPPassSource                string     `json:"smtp_pass_source"`
	SMTPReady                     bool       `json:"smtp_ready"`
	Initialized                   bool       `json:"initialized"`
	Quotas                        PlanQuotas `json:"quotas"`
}

type PublicUser struct {
	ID                   int64               `json:"id"`
	Username             string              `json:"username"`
	Email                string              `json:"email"`
	DisplayName          string              `json:"display_name"`
	Role                 string              `json:"role"`
	Tier                 string              `json:"tier"`
	IsActive             bool                `json:"is_active"`
	EmailVerified        bool                `json:"email_verified"`
	HasLocalPassword     bool                `json:"has_local_password"`
	DefaultScope         string              `json:"default_scope"`
	SearchIncludeSite    bool                `json:"search_include_site"`
	HomepageTemplate     string              `json:"homepage_template"`
	DefaultFocusMode     bool                `json:"default_focus_mode"`
	Theme                string              `json:"theme"`
	Locale               string              `json:"locale"`
	OAuthProvider        *string             `json:"oauth_provider"`
	OAuthIdentities      []OAuthIdentityInfo `json:"oauth_identities"`
	CustomDomain         *string             `json:"custom_domain"`
	CustomDomainVerified bool                `json:"custom_domain_verified"`
	CreatedAt            string              `json:"created_at"`
	Usage                *UserUsage          `json:"usage,omitempty"`
	Limits               *TierQuota          `json:"limits,omitempty"`
}

type UserUsage struct {
	Bookmarks int `json:"bookmarks"`
	Groups    int `json:"groups"`
	APITokens int `json:"api_tokens"`
}

func defaultQuotas() PlanQuotas {
	return PlanQuotas{
		Free:       TierQuota{Bookmarks: 200, Groups: 20, APITokens: 2},
		Pro:        TierQuota{Bookmarks: 2000, Groups: 100, APITokens: 10},
		Enterprise: TierQuota{Bookmarks: 0, Groups: 0, APITokens: 0},
	}
}

func (s *Server) RegisterRoutes(mux *http.ServeMux) {
	// Health & Link Probes
	mux.HandleFunc("GET /healthz", s.handleHealthz)
	mux.HandleFunc("POST /api/probe", s.handleProbe)
	mux.HandleFunc("POST /api/probe/endpoints", s.handleProbeEndpoints)

	// Setup Wizard
	mux.HandleFunc("GET /api/setup/status", s.handleSetupStatus)
	mux.HandleFunc("POST /api/setup/test-db", s.handleSetupTestDB)
	mux.HandleFunc("POST /api/setup/test-redis", s.handleSetupTestRedis)
	mux.HandleFunc("POST /api/setup/complete", s.handleSetupComplete)

	// Auth & Sessions & Profile
	mux.HandleFunc("GET /login", s.handleLoginRoute)
	mux.HandleFunc("GET /logout", s.handleLogoutRoute)
	mux.HandleFunc("POST /api/auth/login", s.handleLogin)
	mux.HandleFunc("POST /api/auth/register", s.handleRegister)
	mux.HandleFunc("POST /api/auth/verify-email", s.handleVerifyEmail)
	mux.HandleFunc("POST /api/auth/resend-verification", s.handleResendVerification)
	mux.HandleFunc("POST /api/auth/forgot-password", s.handleForgotPassword)
	mux.HandleFunc("POST /api/auth/reset-password", s.handleResetPassword)
	mux.HandleFunc("POST /api/auth/logout", s.handleLogout)
	mux.HandleFunc("GET /api/auth/wimotek/url", s.handleWimotekURL)
	mux.HandleFunc("GET /auth/callback", s.handleWimotekCallback)
	mux.HandleFunc("GET /auth/callback/", s.handleWimotekCallback)
	mux.HandleFunc("GET /api/auth/oidc/pending/{token}", s.handleGetPendingOidc)
	mux.HandleFunc("POST /api/auth/oidc/bind", s.handleBindOidcLocal)
	mux.HandleFunc("POST /api/auth/oidc/register", s.handleRegisterOidcNew)
	mux.HandleFunc("GET /api/me", s.handleGetMe)
	mux.HandleFunc("PUT /api/me", s.handleUpdateMe)
	mux.HandleFunc("DELETE /api/me/oauth/wimotek", s.handleUnlinkWimotekOAuth)
	mux.HandleFunc("GET /api/sessions", s.handleListSessions)
	mux.HandleFunc("PUT /api/sessions/{id}", s.handleUpdateSessionNote)
	mux.HandleFunc("DELETE /api/sessions/others", s.handleDeleteOtherSessions)
	mux.HandleFunc("DELETE /api/sessions/{id}", s.handleDeleteSession)

	// Navigation, Search, Public Profiles, Redirects, Bookmarks & Groups
	mux.HandleFunc("GET /api/nav", s.handleGetNav)
	mux.HandleFunc("GET /api/search", s.handleSearch)
	mux.HandleFunc("GET /api/profiles/{username}", s.handleGetProfile)
	mux.HandleFunc("GET /go/{id}", s.handleGoRedirect)

	mux.HandleFunc("POST /api/bookmarks/fetch-meta", s.handleFetchMeta)
	mux.HandleFunc("POST /api/bookmarks", s.handleCreateBookmark)
	mux.HandleFunc("POST /api/bookmarks/reorder", s.handleReorderBookmarks)
	mux.HandleFunc("POST /api/bookmarks/{id}/save", s.handleSaveSoftLink)
	mux.HandleFunc("PUT /api/bookmarks/{id}", s.handleUpdateBookmark)
	mux.HandleFunc("DELETE /api/bookmarks/{id}", s.handleDeleteBookmark)
	mux.HandleFunc("PUT /api/bookmarks/{id}/default-link", s.handleSetDefaultLink)
	mux.HandleFunc("PUT /api/bookmarks/{id}/rating", s.handleRateBookmark)
	mux.HandleFunc("DELETE /api/bookmarks/{id}/rating/lock", s.handleUnlockRating)
	mux.HandleFunc("PUT /api/bookmarks/{id}/pin", s.handlePinBookmark)
	mux.HandleFunc("PUT /api/bookmarks/{id}/lock", s.handleSetBookmarkLock)
	mux.HandleFunc("PUT /api/bookmarks/{id}/icon", s.handleSetBookmarkIcon)
	mux.HandleFunc("POST /api/bookmarks/{id}/probe", s.handleProbeBookmark)

	mux.HandleFunc("POST /api/groups", s.handleCreateGroup)
	mux.HandleFunc("PUT /api/groups/{id}", s.handleUpdateGroup)
	mux.HandleFunc("PUT /api/groups/{id}/lock", s.handleSetGroupLock)
	mux.HandleFunc("DELETE /api/groups/{id}", s.handleDeleteGroup)
	mux.HandleFunc("POST /api/groups/{id}/detach", s.handleDetachGroup)

	// Personal Multi-Desktop Dashboard
	mux.HandleFunc("GET /api/dashboard", s.handleGetDashboard)
	mux.HandleFunc("POST /api/dashboard/desktops", s.handleCreateDesktop)
	mux.HandleFunc("PUT /api/dashboard/desktops/{id}", s.handleUpdateDesktop)
	mux.HandleFunc("DELETE /api/dashboard/desktops/{id}", s.handleDeleteDesktop)
	mux.HandleFunc("POST /api/dashboard/items", s.handleCreateDashboardItem)
	mux.HandleFunc("POST /api/dashboard/items/from-bookmark", s.handleAddDashboardFromBookmark)
	mux.HandleFunc("PUT /api/dashboard/items/{id}", s.handleUpdateDashboardItem)
	mux.HandleFunc("PUT /api/dashboard/items/{id}/lock", s.handleSetDashboardItemLock)
	mux.HandleFunc("PUT /api/dashboard/items/{id}/icon", s.handleSetDashboardItemIcon)
	mux.HandleFunc("DELETE /api/dashboard/items/{id}", s.handleDeleteDashboardItem)
	mux.HandleFunc("POST /api/dashboard/reorder", s.handleReorderDashboard)
	mux.HandleFunc("PUT /api/dashboard/settings", s.handleUpdateDashboardSettings)

	// Custom Domains, API Tokens, Import & Export
	mux.HandleFunc("GET /api/domains/me", s.handleGetMyDomain)
	mux.HandleFunc("POST /api/domains/me", s.handleBindMyDomain)
	mux.HandleFunc("DELETE /api/domains/me", s.handleDeleteMyDomain)
	mux.HandleFunc("POST /api/domains/me/verify", s.handleVerifyMyDomain)
	mux.HandleFunc("GET /api/domain/resolve", s.handleResolveDomain)

	mux.HandleFunc("GET /api/tokens", s.handleListTokens)
	mux.HandleFunc("POST /api/tokens", s.handleCreateToken)
	mux.HandleFunc("DELETE /api/tokens/{id}", s.handleDeleteToken)

	mux.HandleFunc("POST /api/import", s.handleImport)
	mux.HandleFunc("GET /api/export", s.handleExport)

	// Admin Console & Quality & Webhooks & MCP
	mux.HandleFunc("GET /api/admin/users", s.handleAdminListUsers)
	mux.HandleFunc("POST /api/admin/users", s.handleAdminCreateUser)
	mux.HandleFunc("PUT /api/admin/users/{id}", s.handleAdminUpdateUser)
	mux.HandleFunc("POST /api/admin/users/{id}/verify-email", s.handleAdminVerifyUserEmail)
	mux.HandleFunc("DELETE /api/admin/users/{id}/oauth/{identityId}", s.handleAdminUnlinkUserOAuth)
	mux.HandleFunc("DELETE /api/admin/users/{id}", s.handleAdminDeleteUser)
	mux.HandleFunc("GET /api/admin/sessions", s.handleAdminListSessions)
	mux.HandleFunc("PUT /api/admin/sessions/{id}", s.handleAdminUpdateSessionNote)
	mux.HandleFunc("DELETE /api/admin/sessions/{id}", s.handleAdminDeleteSession)
	mux.HandleFunc("GET /api/admin/settings", s.handleAdminGetSettings)
	mux.HandleFunc("PUT /api/admin/settings", s.handleAdminUpdateSettings)
	mux.HandleFunc("POST /api/admin/smtp/test", s.handleAdminTestSMTP)
	mux.HandleFunc("POST /api/admin/redis/test", s.handleAdminTestRedis)
	mux.HandleFunc("POST /api/admin/cache/flush", s.handleAdminFlushCache)
	mux.HandleFunc("POST /api/admin/oauth/link", s.handleAdminLinkOAuth)
	mux.HandleFunc("POST /api/admin/oauth/unlink", s.handleAdminUnlinkOAuth)
	mux.HandleFunc("GET /api/admin/analytics", s.handleAdminAnalytics)
	mux.HandleFunc("GET /api/admin/audit", s.handleAdminAudit)
	mux.HandleFunc("GET /api/admin/crons", s.handleAdminListCrons)
	mux.HandleFunc("PUT /api/admin/crons/{id}", s.handleAdminUpdateCron)
	mux.HandleFunc("POST /api/admin/crons/{id}/run", s.handleAdminRunCron)
	mux.HandleFunc("GET /api/admin/quality/overview", s.handleAdminQualityOverview)
	mux.HandleFunc("POST /api/admin/quality/auto-score", s.handleAdminAutoScore)
	mux.HandleFunc("POST /api/admin/quality/ai-score", s.handleAdminAIScore)
	mux.HandleFunc("GET /api/admin/webhooks", s.handleAdminListWebhooks)
	mux.HandleFunc("POST /api/admin/webhooks", s.handleAdminCreateWebhook)
	mux.HandleFunc("POST /api/admin/webhooks/{id}/test", s.handleAdminTestWebhook)
	mux.HandleFunc("DELETE /api/admin/webhooks/{id}", s.handleAdminDeleteWebhook)

	// Remote Delivery Box (User, Guest, Chunked Upload, Share, Pickup & Admin Mounts)
	mux.HandleFunc("GET /api/drop/summary", s.handleDropSummary)
	mux.HandleFunc("POST /api/drop/text", s.handleDropCreateText)
	mux.HandleFunc("POST /api/drop/file", s.handleDropUploadFile)
	mux.HandleFunc("POST /api/drop/uploads/init", s.handleDropUploadInit)
	mux.HandleFunc("GET /api/drop/uploads/{uploadId}/status", s.handleDropUploadStatus)
	mux.HandleFunc("PUT /api/drop/uploads/{uploadId}/chunk/{index}", s.handleDropUploadChunk)
	mux.HandleFunc("POST /api/drop/uploads/{uploadId}/complete", s.handleDropUploadComplete)
	mux.HandleFunc("DELETE /api/drop/uploads/{uploadId}", s.handleDropUploadCancel)
	mux.HandleFunc("PATCH /api/drop/items/{id}", s.handleDropUpdateItem)
	mux.HandleFunc("DELETE /api/drop/items/{id}", s.handleDropDeleteItem)
	mux.HandleFunc("GET /api/drop/items/{id}/download", s.handleDropOwnerDownload)
	mux.HandleFunc("GET /api/drop/pickup/{pickupCode}", s.handleDropPickup)
	mux.HandleFunc("GET /api/drop/share/{code}", s.handleDropShareGet)
	mux.HandleFunc("POST /api/drop/share/{code}/reveal", s.handleDropShareReveal)
	mux.HandleFunc("POST /api/drop/share/{code}/verify", s.handleDropShareVerify)
	mux.HandleFunc("GET /api/drop/share/{code}/download", s.handleDropShareDownload)
	mux.HandleFunc("GET /api/admin/drop/overview", s.handleAdminDropOverview)
	mux.HandleFunc("POST /api/admin/drop/mounts", s.handleAdminDropCreateMount)
	mux.HandleFunc("PUT /api/admin/drop/mounts/{id}", s.handleAdminDropUpdateMount)
	mux.HandleFunc("DELETE /api/admin/drop/mounts/{id}", s.handleAdminDropDeleteMount)
	mux.HandleFunc("POST /api/admin/drop/mounts/{id}/test", s.handleAdminDropTestMount)
	mux.HandleFunc("PUT /api/admin/drop/policy", s.handleAdminDropUpdatePolicy)
	mux.HandleFunc("POST /api/admin/drop/lockouts/clear", s.handleAdminDropClearLockouts)
	mux.HandleFunc("POST /api/admin/drop/purge-guests", s.handleAdminDropPurgeGuests)
	mux.HandleFunc("POST /api/admin/drop/cleanup", s.handleAdminDropCleanup)
	mux.HandleFunc("DELETE /api/admin/drop/items/{id}", s.handleAdminDropDeleteItem)

	mux.HandleFunc("POST /api/mcp", s.handleMCP)
	mux.HandleFunc("GET /api/mcp", s.handleMCPMethodNotAllowed)
	mux.HandleFunc("DELETE /api/mcp", s.handleMCPDelete)

	// Strict JSON 404 fallback for any unknown /api/* route (never serve index.html to /api/)
	mux.HandleFunc("/api/", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "API endpoint not found"})
	})
}

func (s *Server) handleHealthz(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"status":     "ok",
		"db_driver":  s.cfg.DBDriver,
		"cache_mode": s.store.CacheMode(),
		"lan_probe":  s.cfg.AllowLanProbe,
	})
}

func (s *Server) handleProbe(w http.ResponseWriter, r *http.Request) {
	var req struct {
		URL string `json:"url"`
	}
	if err := decodeJSON(r, &req, 8192); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid payload")
		return
	}
	allowLan := s.getSiteSettings().AllowLanProbe || s.cfg.AllowLanProbe
	res := probe.Check(r.Context(), req.URL, allowLan)
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleProbeEndpoints(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Endpoints []probe.EndpointCheckInput `json:"endpoints"`
	}
	if err := decodeJSON(r, &req, 32768); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid payload")
		return
	}
	if len(req.Endpoints) == 0 || len(req.Endpoints) > probe.MaxEndpointsPerProbe {
		writeErr(w, http.StatusBadRequest, "endpoints count must be between 1 and 12")
		return
	}
	allowLan := s.getSiteSettings().AllowLanProbe || s.cfg.AllowLanProbe
	results, agg := probe.CheckEndpoints(r.Context(), req.Endpoints, allowLan)
	writeJSON(w, http.StatusOK, map[string]any{
		"results":   results,
		"aggregate": agg,
	})
}

// ============================================================
// Common Helpers (JSON, Auth, Settings, Hashing, Formatting)
// ============================================================

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func decodeJSON(r *http.Request, dst any, maxBytes int64) error {
	if maxBytes <= 0 {
		maxBytes = 2 * 1024 * 1024
	}
	defer r.Body.Close()
	dec := json.NewDecoder(http.MaxBytesReader(nil, r.Body, maxBytes))
	return dec.Decode(dst)
}

func nowISO() string {
	return time.Now().UTC().Format(time.RFC3339)
}

func sha256Hex(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

func randomHex(nBytes int) string {
	b := make([]byte, nBytes)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func hashPassword(plain string) (string, error) {
	b, err := bcrypt.GenerateFromPassword([]byte(plain), bcrypt.DefaultCost)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

func verifyPassword(plain, hashed string) bool {
	if hashed == "" {
		return false
	}
	return bcrypt.CompareHashAndPassword([]byte(hashed), []byte(plain)) == nil
}

func parsePathID(r *http.Request, name string) (int64, bool) {
	raw := strings.TrimSpace(r.PathValue(name))
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id <= 0 {
		return 0, false
	}
	return id, true
}

func clampClientIP(raw string) string {
	ip := strings.TrimSpace(raw)
	if ip == "" {
		return "127.0.0.1"
	}
	if len(ip) > 64 {
		return ip[:64]
	}
	return ip
}

func clientIP(r *http.Request) string {
	if fwd := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); fwd != "" {
		parts := strings.Split(fwd, ",")
		if p := strings.TrimSpace(parts[0]); p != "" {
			return clampClientIP(p)
		}
	}
	if rip := strings.TrimSpace(r.Header.Get("X-Real-IP")); rip != "" {
		return clampClientIP(rip)
	}
	host := r.RemoteAddr
	if idx := strings.LastIndex(host, ":"); idx > 0 {
		return clampClientIP(strings.Trim(host[:idx], "[]"))
	}
	if host == "" {
		return "127.0.0.1"
	}
	return clampClientIP(host)
}

func isHTTPSRequest(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	for _, hdr := range []string{"X-Forwarded-Proto", "X-Forwarded-Scheme", "X-Scheme"} {
		if val := strings.TrimSpace(r.Header.Get(hdr)); val != "" {
			first := strings.TrimSpace(strings.Split(val, ",")[0])
			if strings.EqualFold(first, "https") {
				return true
			}
		}
	}
	if strings.EqualFold(strings.TrimSpace(r.Header.Get("Front-End-Https")), "on") {
		return true
	}
	if fwd := strings.ToLower(r.Header.Get("Forwarded")); strings.Contains(fwd, "proto=https") {
		return true
	}
	return false
}

func normalizeRememberLoginDays(raw int) int {
	if raw == 0 {
		return 0
	}
	if raw < 0 {
		return defaultRememberLoginDays
	}
	if raw > maxRememberLoginDays {
		return maxRememberLoginDays
	}
	return raw
}

func formatRememberLoginLabel(days int) string {
	d := normalizeRememberLoginDays(days)
	if d == 0 {
		return "永久免登录"
	}
	return fmt.Sprintf("%d 天免登录", d)
}

func sanitizeDeviceNote(raw string) string {
	cleaned := strings.NewReplacer("\r", " ", "\n", " ", "\t", " ").Replace(raw)
	cleaned = strings.Join(strings.Fields(cleaned), " ")
	runes := []rune(cleaned)
	if len(runes) > maxDeviceNoteLength {
		runes = runes[:maxDeviceNoteLength]
	}
	return string(runes)
}

func computeCookieMaxAgeSec(rememberDevice bool, rememberDays int) int {
	if !rememberDevice {
		return 0
	}
	d := normalizeRememberLoginDays(rememberDays)
	if d == 0 {
		return cookiePermanentMaxAgeSec
	}
	sec := d * 24 * 3600
	if sec > cookiePermanentMaxAgeSec {
		return cookiePermanentMaxAgeSec
	}
	return sec
}

func (s *Server) sessionCookie(r *http.Request, value string, rememberDevice bool, rememberDays int) *http.Cookie {
	secure := isHTTPSRequest(r)
	c := &http.Cookie{
		Name:     sessionCookieName,
		Value:    value,
		Path:     "/",
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteLaxMode,
	}
	if value == "" {
		c.MaxAge = -1
		c.Expires = time.Unix(0, 0)
	} else if maxAge := computeCookieMaxAgeSec(rememberDevice, rememberDays); maxAge > 0 {
		c.MaxAge = maxAge
		c.Expires = time.Now().Add(time.Duration(maxAge) * time.Second)
	}
	return c
}

func parseDeviceName(ua string) string {
	if strings.TrimSpace(ua) == "" {
		return "Unknown Device"
	}
	low := strings.ToLower(ua)
	osName := "Desktop"
	switch {
	case strings.Contains(low, "iphone"):
		osName = "iPhone"
	case strings.Contains(low, "ipad"):
		osName = "iPad"
	case strings.Contains(low, "android"):
		osName = "Android"
	case strings.Contains(low, "mac os x") || strings.Contains(low, "macintosh"):
		osName = "macOS"
	case strings.Contains(low, "windows nt"):
		osName = "Windows"
	case strings.Contains(low, "linux"):
		osName = "Linux"
	}
	browser := "Browser"
	switch {
	case strings.Contains(low, "edg/"):
		browser = "Edge"
	case strings.Contains(low, "chrome/") && !strings.Contains(low, "chromium/"):
		browser = "Chrome"
	case strings.Contains(low, "firefox/"):
		browser = "Firefox"
	case strings.Contains(low, "safari/") && !strings.Contains(low, "chrome/"):
		browser = "Safari"
	}
	return osName + " · " + browser
}

func (s *Server) authenticate(r *http.Request) AuthContext {
	var ctx AuthContext

	authHeader := strings.TrimSpace(r.Header.Get("Authorization"))
	var bearer string
	if strings.HasPrefix(authHeader, "Bearer ") {
		bearer = strings.TrimSpace(strings.TrimPrefix(authHeader, "Bearer "))
	}

	if bearer != "" {
		if u, scopes := s.lookupAPIToken(bearer); u != nil {
			ctx.User = u
			ctx.Method = "api_token"
			ctx.TokenScopes = scopes
			return ctx
		}
		if u, hash, expAt, rem, oidcTok := s.lookupSession(bearer); u != nil {
			ctx.User = u
			ctx.Method = "session"
			ctx.SessionTokenHash = hash
			ctx.SessionExpiresAt = expAt
			ctx.SessionRememberDevice = rem
			ctx.SessionOidcIDToken = oidcTok
			return ctx
		}
	}

	if c, err := r.Cookie(sessionCookieName); err == nil && strings.TrimSpace(c.Value) != "" {
		if u, hash, expAt, rem, oidcTok := s.lookupSession(strings.TrimSpace(c.Value)); u != nil {
			ctx.User = u
			ctx.Method = "session"
			ctx.SessionTokenHash = hash
			ctx.SessionExpiresAt = expAt
			ctx.SessionRememberDevice = rem
			ctx.SessionOidcIDToken = oidcTok
		}
	}

	return ctx
}

func (s *Server) requireAuth(w http.ResponseWriter, r *http.Request) (AuthContext, bool) {
	ctx := s.authenticate(r)
	if ctx.User == nil {
		writeErr(w, http.StatusUnauthorized, "Authentication required")
		return ctx, false
	}
	return ctx, true
}

func (s *Server) requireAdmin(w http.ResponseWriter, r *http.Request) (AuthContext, bool) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return ctx, false
	}
	if ctx.User.Role != "owner" && ctx.User.Role != "admin" {
		writeErr(w, http.StatusForbidden, "Admin privileges required")
		return ctx, false
	}
	return ctx, true
}

func (s *Server) scanUser(row interface {
	Scan(dest ...any) error
}) (*UserRecord, error) {
	var u UserRecord
	var hasLocalPass, isActive, emailVerified, searchInclude, defaultFocus int
	var oauthProv, oauthSub sql.NullString
	err := row.Scan(
		&u.ID, &u.Username, &u.Email, &u.DisplayName, &u.PasswordHash, &hasLocalPass,
		&u.Role, &u.Tier, &isActive, &emailVerified, &u.DefaultScope, &searchInclude,
		&u.HomepageTemplate, &defaultFocus, &u.Theme, &u.Locale, &oauthProv, &oauthSub,
		&u.CreatedAt, &u.UpdatedAt,
	)
	if err != nil {
		return nil, err
	}
	u.HasLocalPassword = hasLocalPass != 0
	u.IsActive = isActive != 0
	u.EmailVerified = emailVerified != 0
	u.SearchIncludeSite = searchInclude != 0
	u.DefaultFocusMode = defaultFocus != 0
	u.OAuthProvider = oauthProv.String
	u.OAuthSub = oauthSub.String
	return &u, nil
}

const userSelectCols = `id, username, email, display_name, password_hash, has_local_password, role, tier, is_active, COALESCE(email_verified, 1), default_scope, search_include_site, homepage_template, default_focus_mode, theme, locale, oauth_provider, oauth_sub, created_at, updated_at`

func (s *Server) getUserByID(id int64) (*UserRecord, error) {
	row := s.store.SQL.QueryRow(`SELECT `+userSelectCols+` FROM users WHERE id = ?`, id)
	return s.scanUser(row)
}

func (s *Server) touchSessionAsync(hash string, lastSeenAt sql.NullString) {
	now := time.Now()
	if lastSeenAt.Valid && lastSeenAt.String != "" {
		if ts, err := time.Parse(time.RFC3339, lastSeenAt.String); err == nil && now.Sub(ts) < 60*time.Second {
			return
		}
	}
	s.touchMu.Lock()
	if prev, ok := s.sessionTouched[hash]; ok && now.Sub(prev) < 60*time.Second {
		s.touchMu.Unlock()
		return
	}
	if len(s.sessionTouched) > 2048 {
		for k, ts := range s.sessionTouched {
			if now.Sub(ts) >= 2*time.Minute {
				delete(s.sessionTouched, k)
			}
		}
	}
	s.sessionTouched[hash] = now
	s.touchMu.Unlock()

	// Update last_seen_at off the hot read path so concurrent GET requests never block on writeLock.
	go func(h string) {
		_ = s.store.WithWriteLock(func() error {
			_, e := s.store.SQL.Exec(`UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?`, nowISO(), h)
			return e
		})
	}(hash)
}

func (s *Server) touchAPITokenAsync(tokenID int64) {
	now := time.Now()
	s.touchMu.Lock()
	if prev, ok := s.tokenTouched[tokenID]; ok && now.Sub(prev) < 60*time.Second {
		s.touchMu.Unlock()
		return
	}
	if len(s.tokenTouched) > 2048 {
		for k, ts := range s.tokenTouched {
			if now.Sub(ts) >= 2*time.Minute {
				delete(s.tokenTouched, k)
			}
		}
	}
	s.tokenTouched[tokenID] = now
	s.touchMu.Unlock()

	go func(id int64) {
		_ = s.store.WithWriteLock(func() error {
			_, e := s.store.SQL.Exec(`UPDATE api_tokens SET last_used_at = ? WHERE id = ?`, nowISO(), id)
			return e
		})
	}(tokenID)
}

func (s *Server) lookupSession(rawToken string) (*UserRecord, string, int64, bool, string) {
	hash := sha256Hex(rawToken)
	var userID int64
	var expiresAt int64
	var remInt int
	var lastSeenAt sql.NullString
	var oidcIDTok sql.NullString
	err := s.store.SQL.QueryRow(`SELECT user_id, expires_at, remember_device, last_seen_at, oidc_id_token FROM sessions WHERE token_hash = ?`, hash).Scan(&userID, &expiresAt, &remInt, &lastSeenAt, &oidcIDTok)
	if err != nil {
		return nil, "", 0, false, ""
	}
	// expiresAt == 0 means permanent session (never expires until revoked/disabled)
	if expiresAt != 0 && expiresAt <= time.Now().UnixMilli() {
		go func(h string) {
			_ = s.store.WithWriteLock(func() error {
				_, e := s.store.SQL.Exec(`DELETE FROM sessions WHERE token_hash = ?`, h)
				return e
			})
		}(hash)
		return nil, "", 0, false, ""
	}
	u, err := s.getUserByID(userID)
	if err != nil || !u.IsActive {
		return nil, "", 0, false, ""
	}
	s.touchSessionAsync(hash, lastSeenAt)
	return u, hash, expiresAt, remInt != 0, oidcIDTok.String
}

func (s *Server) lookupAPIToken(rawToken string) (*UserRecord, string) {
	hash := sha256Hex(rawToken)
	var tokenID, userID int64
	var scopes string
	var expiresAt sql.NullString
	err := s.store.SQL.QueryRow(
		`SELECT id, user_id, scopes, expires_at FROM api_tokens WHERE token_hash = ?`, hash,
	).Scan(&tokenID, &userID, &scopes, &expiresAt)
	if err != nil {
		return nil, ""
	}
	if expiresAt.Valid && expiresAt.String != "" {
		if t, parseErr := time.Parse(time.RFC3339, expiresAt.String); parseErr == nil && !t.After(time.Now()) {
			return nil, ""
		}
	}
	u, err := s.getUserByID(userID)
	if err != nil || !u.IsActive {
		return nil, ""
	}
	s.touchAPITokenAsync(tokenID)
	if scopes == "" {
		scopes = "personal:read,personal:write,mcp"
	}
	return u, scopes
}

func (s *Server) createSession(userID int64, rememberDevice bool, r *http.Request) (string, int, error) {
	return s.createSessionWithOidc(userID, rememberDevice, r, "")
}

func (s *Server) createSessionWithOidc(userID int64, rememberDevice bool, r *http.Request, oidcIDToken string) (string, int, error) {
	rawToken := randomHex(32)
	hash := sha256Hex(rawToken)
	rememberDays := s.getSiteSettings().RememberLoginDays
	var expiresAt int64
	remInt := 0
	if !rememberDevice {
		expiresAt = time.Now().Add(12 * time.Hour).UnixMilli()
	} else {
		remInt = 1
		if rememberDays == 0 {
			expiresAt = 0 // Permanent session
		} else {
			expiresAt = time.Now().Add(time.Duration(rememberDays) * 24 * time.Hour).UnixMilli()
		}
	}
	now := nowISO()
	dev := parseDeviceName(r.Header.Get("User-Agent"))
	ip := clientIP(r)
	var idTokVal any
	if strings.TrimSpace(oidcIDToken) != "" {
		idTokVal = strings.TrimSpace(oidcIDToken)
	}
	err := s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(
			`INSERT INTO sessions (token_hash, user_id, expires_at, remember_device, device_name, device_note, ip, oidc_id_token, last_seen_at, created_at)
			 VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?)`,
			hash, userID, expiresAt, remInt, dev, ip, idTokVal, now, now,
		)
		return e
	})
	return rawToken, rememberDays, err
}

func (s *Server) toPublicUser(u *UserRecord) PublicUser {
	identities := s.listUserOAuthIdentities(u.ID)
	var oauthPtr *string
	if u.OAuthProvider != "" {
		v := u.OAuthProvider
		oauthPtr = &v
	} else if len(identities) > 0 {
		v := identities[0].Provider
		oauthPtr = &v
	}

	var domPtr *string
	domVerified := false
	var dName, dStatus string
	if err := s.store.SQL.QueryRow(`SELECT domain, status FROM custom_domains WHERE user_id = ?`, u.ID).Scan(&dName, &dStatus); err == nil && dName != "" {
		v := dName
		domPtr = &v
		domVerified = dStatus == "verified"
	}

	var bmCount, grpCount, tokCount int
	_ = s.store.SQL.QueryRow(`SELECT COUNT(*) FROM bookmarks WHERE user_id = ?`, u.ID).Scan(&bmCount)
	_ = s.store.SQL.QueryRow(`SELECT COUNT(*) FROM groups WHERE user_id = ?`, u.ID).Scan(&grpCount)
	_ = s.store.SQL.QueryRow(`SELECT COUNT(*) FROM api_tokens WHERE user_id = ?`, u.ID).Scan(&tokCount)

	settings := s.getSiteSettings()
	limit := settings.Quotas.Free
	switch u.Tier {
	case "pro":
		limit = settings.Quotas.Pro
	case "enterprise":
		limit = settings.Quotas.Enterprise
	}

	displayName := u.DisplayName
	if displayName == "" {
		displayName = u.Username
	}
	tpl := u.HomepageTemplate
	if tpl == "" || tpl == "heimdall" {
		tpl = "desktop"
	}
	theme := u.Theme
	if theme == "" {
		theme = "system"
	}
	locale := u.Locale
	if locale == "" {
		locale = "zh-CN"
	}
	scope := u.DefaultScope
	if scope != "site" && scope != "mine" {
		scope = "mine"
	}

	return PublicUser{
		ID:                   u.ID,
		Username:             u.Username,
		Email:                u.Email,
		DisplayName:          displayName,
		Role:                 u.Role,
		Tier:                 u.Tier,
		IsActive:             u.IsActive,
		EmailVerified:        u.EmailVerified,
		HasLocalPassword:     u.HasLocalPassword,
		DefaultScope:         scope,
		SearchIncludeSite:    u.SearchIncludeSite,
		HomepageTemplate:     tpl,
		DefaultFocusMode:     u.DefaultFocusMode,
		Theme:                theme,
		Locale:               locale,
		OAuthProvider:        oauthPtr,
		OAuthIdentities:      identities,
		CustomDomain:         domPtr,
		CustomDomainVerified: domVerified,
		CreatedAt:            u.CreatedAt,
		Usage: &UserUsage{
			Bookmarks: bmCount,
			Groups:    grpCount,
			APITokens: tokCount,
		},
		Limits: &limit,
	}
}

func (s *Server) invalidateSettingsCache() {
	s.settingsMu.Lock()
	s.settingsCache = nil
	s.settingsCacheAt = time.Time{}
	s.settingsMu.Unlock()
}

func (s *Server) loadSettingsKV() map[string]string {
	s.settingsMu.RLock()
	if s.settingsCache != nil && time.Since(s.settingsCacheAt) < 15*time.Second {
		cp := make(map[string]string, len(s.settingsCache))
		for k, v := range s.settingsCache {
			cp[k] = v
		}
		s.settingsMu.RUnlock()
		return cp
	}
	s.settingsMu.RUnlock()

	kv := make(map[string]string)
	rows, err := s.store.SQL.Query("SELECT `key`, value FROM site_settings")
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var k, v string
			if rows.Scan(&k, &v) == nil {
				kv[k] = v
			}
		}
		s.settingsMu.Lock()
		cached := make(map[string]string, len(kv))
		for k, v := range kv {
			cached[k] = v
		}
		s.settingsCache = cached
		s.settingsCacheAt = time.Now()
		s.settingsMu.Unlock()
	}
	return kv
}

func (s *Server) getSiteSettings() SiteSettings {
	kv := s.loadSettingsKV()

	quotas := defaultQuotas()
	if rawQ, ok := kv["quotas"]; ok && rawQ != "" {
		_ = json.Unmarshal([]byte(rawQ), &quotas)
	}

	getStr := func(k, def string) string {
		if v, ok := kv[k]; ok && v != "" {
			return v
		}
		return def
	}
	getInt := func(k string, def int) int {
		if v, ok := kv[k]; ok {
			if n, e := strconv.Atoi(v); e == nil {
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

	// If any admin/owner user already exists in DB, treat as initialized even if setting wasn't written yet
	initialized := getBool("initialized", false)
	if !initialized {
		var ownerCount int
		if s.store.SQL.QueryRow(`SELECT COUNT(*) FROM users WHERE role IN ('owner','admin')`).Scan(&ownerCount) == nil && ownerCount > 0 {
			initialized = true
		}
	}

	rawIssuer := getStr("oauth_issuer", getStr("wimotek_issuer", s.cfg.WimotekIssuer))
	oauthIssuer := sanitizeWimotekIssuer(rawIssuer, s.cfg.WimotekIssuer)
	oauthClientID := strings.TrimSpace(getStr("oauth_client_id", s.cfg.WimotekClientID))
	oauthRedirectURI := strings.TrimSpace(getStr("oauth_redirect_uri", s.cfg.OAuthRedirectURI))
	secretVal, secretSrc := s.getOAuthClientSecret()
	clientIDConfigured := oauthClientID != ""
	clientSecretConfigured := secretVal != ""
	credentialsReady := oauthIssuer != "" && clientIDConfigured && clientSecretConfigured
	oauthLinked := getBool("oauth_linked", false)
	active := oauthLinked && credentialsReady

	registrationEnabled := getBool("registration_enabled", true)
	oauthAllowReg := registrationEnabled && getBool("oauth_allow_registration", true)
	emailVerifyRequired := getBool("email_verification_required", false)

	smtpCfg := s.getEffectiveSMTPConfigFromKV(kv)
	redisCfg := s.getEffectiveRedisConfigFromKV(kv)
	tsSecret, tsSecretSrc := s.getEncryptedSettingFromKV(kv, "turnstile_secret_key_enc", s.cfg.TurnstileSecretKey)

	return SiteSettings{
		SiteName:                      getStr("site_name", "nav"),
		SiteTagline:                   getStr("site_tagline", "智能多用户导航入口平台"),
		IssuerURL:                     getStr("issuer_url", s.cfg.IssuerURL),
		RegistrationEnabled:           registrationEnabled,
		EmailVerificationRequired:     emailVerifyRequired,
		FreeUserLimit:                 getInt("free_user_limit", 99),
		RememberLoginDays:             normalizeRememberLoginDays(getInt("remember_login_days", defaultRememberLoginDays)),
		AllowLanProbe:                 getBool("allow_lan_probe", s.cfg.AllowLanProbe),
		AuditRetentionDays:            getInt("audit_retention_days", 90),
		AuditMaxRows:                  getInt("audit_max_rows", 5000),
		BackupRetentionCount:          getInt("backup_retention_count", s.cfg.BackupRetentionCount),
		TurnstileEnabled:              getBool("turnstile_enabled", false),
		TurnstileSiteKey:              getStr("turnstile_site_key", s.cfg.TurnstileSiteKey),
		TurnstileSecretKeyConfigured:  tsSecret != "",
		TurnstileSecretKeySource:      tsSecretSrc,
		WimotekOAuthEnabled:           active,
		WimotekIssuer:                 oauthIssuer,
		OAuthIssuer:                   oauthIssuer,
		OAuthClientID:                 oauthClientID,
		OAuthRedirectURI:              oauthRedirectURI,
		OAuthAllowRegistration:        oauthAllowReg,
		OAuthLinked:                   oauthLinked,
		OAuthCredentialsReady:         credentialsReady,
		OAuthClientSecretConfigured:   clientSecretConfigured,
		OAuthClientSecretSource:       secretSrc,
		WimotekEnvReady:               active,
		WimotekClientIDConfigured:     clientIDConfigured,
		WimotekClientSecretConfigured: clientSecretConfigured,
		DBDriver:                      getStr("db_driver", s.cfg.DBDriver),
		CacheDriver:                   redisCfg.Driver,
		RedisURL:                      redisCfg.MaskedURL,
		RedisHost:                     redisCfg.Host,
		RedisPort:                     redisCfg.Port,
		RedisDB:                       redisCfg.DB,
		RedisUsername:                 redisCfg.Username,
		RedisTLS:                      redisCfg.TLS,
		RedisKeyPrefix:                redisCfg.KeyPrefix,
		RedisDefaultTTL:               redisCfg.DefaultTTL,
		RedisPasswordConfigured:       redisCfg.Password != "",
		RedisPasswordSource:           redisCfg.PasswordSource,
		SQLCacheEntries:               s.store.CountSQLCache(),
		SMTPEnabled:                   smtpCfg.Enabled,
		SMTPHost:                      smtpCfg.Host,
		SMTPPort:                      smtpCfg.Port,
		SMTPSecure:                    smtpCfg.Secure,
		SMTPUser:                      smtpCfg.User,
		SMTPFromEmail:                 smtpCfg.FromEmail,
		SMTPFromName:                  smtpCfg.FromName,
		SMTPPassConfigured:            smtpCfg.Pass != "",
		SMTPPassSource:                smtpCfg.PassSource,
		SMTPReady:                     smtpCfg.Ready,
		Initialized:                   initialized,
		Quotas:                        quotas,
	}
}

func (s *Server) getSiteSettingsForRequest(r *http.Request) SiteSettings {
	st := s.getSiteSettings()
	st.WimotekRedirectURI = s.getEffectiveOAuthConfig(r).RedirectURI
	return st
}

func sanitizeWimotekIssuer(raw, fallback string) string {
	def := strings.TrimRight(strings.TrimSpace(fallback), "/")
	if def == "" {
		def = "https://auth.wimotek.com"
	}
	cand := strings.TrimRight(strings.TrimSpace(raw), "/")
	if cand == "" {
		return def
	}
	u, err := url.Parse(cand)
	if err != nil || !strings.EqualFold(u.Scheme, "https") || u.Host == "" || u.User != nil {
		return def
	}
	if isBlockedInternalHost(u.Hostname()) {
		return def
	}
	return strings.TrimRight(u.Scheme+"://"+u.Host+u.Path, "/")
}

func (s *Server) setSettingKV(pairs map[string]string) error {
	err := s.store.WithWriteTx(func(tx *sql.Tx) error {
		for k, v := range pairs {
			var err error
			if s.store.Driver == "mysql" {
				_, err = tx.Exec(
					"INSERT INTO site_settings (`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)",
					k, v,
				)
			} else {
				_, err = tx.Exec(
					`INSERT INTO site_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
					k, v,
				)
			}
			if err != nil {
				return err
			}
		}
		return nil
	})
	if err == nil {
		s.invalidateSettingsCache()
	}
	return err
}

func (s *Server) writeAudit(actorID *int64, actorUsername, action, targetType, targetID, detail, ip string) {
	_ = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(
			`INSERT INTO audit_logs (actor_id, actor_username, action, target_type, target_id, detail, ip, region, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			actorID, actorUsername, action, targetType, targetID, detail, ip, "Direct", nowISO(),
		)
		return e
	})
}

func isValidHTTPURL(raw string) bool {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return false
	}
	return (u.Scheme == "http" || u.Scheme == "https") && u.Host != ""
}

func canonicalizeURL(raw string) string {
	trimmed := strings.TrimSpace(raw)
	u, err := url.Parse(trimmed)
	if err != nil {
		return strings.ToLower(trimmed)
	}
	u.Scheme = strings.ToLower(u.Scheme)
	u.Host = strings.ToLower(u.Host)
	if (u.Scheme == "http" && strings.HasSuffix(u.Host, ":80")) ||
		(u.Scheme == "https" && strings.HasSuffix(u.Host, ":443")) {
		u.Host = u.Hostname()
	}
	u.Fragment = ""
	if u.Path == "/" {
		u.Path = ""
	} else {
		u.Path = strings.TrimRight(u.Path, "/")
	}
	return u.String()
}

func generateInitialIconURI(title string) string {
	clean := strings.TrimSpace(title)
	ch := "N"
	for _, r := range clean {
		ch = strings.ToUpper(string(r))
		break
	}
	palette := []string{"#2563eb", "#0891b2", "#059669", "#7c3aed", "#d97706", "#e11d48"}
	sum := 0
	for i := 0; i < len(clean); i++ {
		sum += int(clean[i])
	}
	bg := palette[sum%len(palette)]
	svg := fmt.Sprintf(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="%s"/><text x="50%%" y="53%%" dominant-baseline="middle" text-anchor="middle" fill="#ffffff" font-family="system-ui,sans-serif" font-size="28" font-weight="700">%s</text></svg>`, bg, ch)
	return "data:image/svg+xml;base64," + base64.StdEncoding.EncodeToString([]byte(svg))
}

func normalizeEndpointIcon(icon string) string {
	allowed := map[string]bool{
		"number": true, "home": true, "globe": true, "cloud": true, "server": true,
		"shield": true, "terminal": true, "book": true, "git": true, "database": true, "link": true,
	}
	v := strings.ToLower(strings.TrimSpace(icon))
	if allowed[v] {
		return v
	}
	return "number"
}

func sanitizeTokenScopes(raw, role string) string {
	isAdmin := role == "owner" || role == "admin"
	allowed := map[string]bool{
		"site:read":      true,
		"personal:read":  true,
		"personal:write": true,
		"mcp":            true,
	}
	if isAdmin {
		allowed["site:write"] = true
	}
	var out []string
	seen := map[string]bool{}
	for _, part := range strings.Split(raw, ",") {
		p := strings.TrimSpace(part)
		if p == "bookmarks:read" {
			p = "personal:read"
		} else if p == "bookmarks:write" {
			p = "personal:write"
		}
		if allowed[p] && !seen[p] {
			seen[p] = true
			out = append(out, p)
		}
	}
	if len(out) == 0 {
		if isAdmin {
			return "site:read,site:write,personal:read,personal:write,mcp"
		}
		return "site:read,personal:read,personal:write,mcp"
	}
	sort.Strings(out)
	return strings.Join(out, ",")
}

func (s *Server) checkPersonalQuota(u *UserRecord, field string) (bool, int, int) {
	if u.Role == "owner" || u.Tier == "enterprise" {
		return true, 0, 0
	}
	settings := s.getSiteSettings()
	q := settings.Quotas.Free
	if u.Tier == "pro" {
		q = settings.Quotas.Pro
	}
	var limit int
	var used int
	switch field {
	case "bookmarks":
		limit = q.Bookmarks
		_ = s.store.SQL.QueryRow(`SELECT COUNT(*) FROM bookmarks WHERE user_id = ?`, u.ID).Scan(&used)
	case "groups":
		limit = q.Groups
		_ = s.store.SQL.QueryRow(`SELECT COUNT(*) FROM groups WHERE user_id = ?`, u.ID).Scan(&used)
	case "api_tokens":
		limit = q.APITokens
		_ = s.store.SQL.QueryRow(`SELECT COUNT(*) FROM api_tokens WHERE user_id = ?`, u.ID).Scan(&used)
	}
	if limit > 0 && used >= limit {
		return false, used, limit
	}
	return true, used, limit
}
