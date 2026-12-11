package model

// Scope constants: 0 is the site-wide public navigation managed by admins/AI,
// any other value is the user id and means personal favourites.
const (
	ScopeSite = 0
)

type Settings struct {
	Installed       bool   `json:"installed"`
	Issuer          string `json:"issuer"`
	SiteName        string `json:"site_name"`
	DBMode          string `json:"db_mode"`
	AllowRegister   bool   `json:"allow_register"`
	DefaultPublic   bool   `json:"default_public"`
	TurnstileSite   string `json:"turnstile_site_key"`
	TurnstileSecret string `json:"turnstile_secret"`
	SignatureKey    string `json:"signature_key"`
	MaskedIP        bool   `json:"masked_ip"`

	// wimotek unified SSO: only these four parameters are configurable.
	// Every OIDC endpoint is resolved from the issuer discovery document.
	OAuthIssuer       string `json:"oauth_issuer"`
	OAuthClientID     string `json:"oauth_client_id"`
	OAuthClientSecret string `json:"oauth_client_secret"`
	OAuthRedirectURI  string `json:"oauth_redirect_uri"`
	OAuthAllowSignup  bool   `json:"oauth_allow_signup"`
}

// Identity is a linked external login method.
type Identity struct {
	ID       int64  `json:"id"`
	UserID   int64  `json:"user_id"`
	Provider string `json:"provider"`
	Subject  string `json:"subject"`
	Email    string `json:"email"`
	LinkedAt int64  `json:"linked_at"`
}

type User struct {
	ID       int64  `json:"id"`
	Username string `json:"username"`
	Email    string `json:"email"`
	Role     string `json:"role"`  // owner | admin | user
	Level    string `json:"level"` // free | pro | enterprise
	Status   string `json:"status"`
	Template string `json:"template"`
	Locale   string `json:"locale"`
	Theme    string `json:"theme"`

	// Per-user home preferences. DefaultScope controls the landing scope after
	// sign-in ("mine" or "site"); SearchIncludeSite appends public hits below
	// personal search results. Both are private to the account.
	DefaultScope      string `json:"default_scope"`       // mine | site
	SearchIncludeSite bool   `json:"search_include_site"` // default true (DB default 1)

	CreatedAt    int64  `json:"created_at"`
	UpdatedAt    int64  `json:"updated_at"`
	PasswordHash string `json:"-"`
}

func (u User) IsAdmin() bool  { return u.Role == "owner" || u.Role == "admin" }
func (u User) IsActive() bool { return u.Status == "active" }

type Group struct {
	ID        int64  `json:"id"`
	UserID    int64  `json:"user_id"`
	Name      string `json:"name"`
	ParentID  int64  `json:"parent_id"`
	Sort      int    `json:"sort"`
	Icon      string `json:"icon"`
	CreatedAt int64  `json:"created_at"`
}

type GroupNode struct {
	Group
	Children    []*GroupNode `json:"children,omitempty"`
	BookmarkIDs []int64      `json:"bookmark_ids,omitempty"`
}

type Bookmark struct {
	ID          int64   `json:"id"`
	UserID      int64   `json:"user_id"`
	URL         string  `json:"url"`
	Title       string  `json:"title"`
	Description string  `json:"description"`
	IconURL     string  `json:"icon_url"`
	IconMIME    string  `json:"icon_mime"`
	Icon        []byte  `json:"-"`
	IsPublic    bool    `json:"is_public"`
	ClickCount  int64   `json:"click_count"`
	LastStatus  int     `json:"last_status"`
	LastError   string  `json:"last_error"`
	LastChecked int64   `json:"last_checked_at"`
	Metadata    string  `json:"metadata"`
	CreatedAt   int64   `json:"created_at"`
	UpdatedAt   int64   `json:"updated_at"`
	GroupIDs    []int64 `json:"group_ids,omitempty"`
}

type Click struct {
	ID         int64  `json:"id"`
	BookmarkID int64  `json:"bookmark_id"`
	UserID     int64  `json:"user_id"`
	IP         string `json:"ip"`
	Country    string `json:"country"`
	Region     string `json:"region"`
	City       string `json:"city"`
	Referer    string `json:"referer"`
	UA         string `json:"ua"`
	CreatedAt  int64  `json:"created_at"`
}

type Audit struct {
	ID        int64  `json:"id"`
	Actor     string `json:"actor"`
	Action    string `json:"action"`
	Target    string `json:"target"`
	Detail    string `json:"detail"`
	IP        string `json:"ip"`
	CreatedAt int64  `json:"created_at"`
}

type Task struct {
	ID        int64  `json:"id"`
	Name      string `json:"name"`
	Kind      string `json:"kind"`
	Cron      string `json:"cron"`
	Enabled   bool   `json:"enabled"`
	LastRunAt int64  `json:"last_run_at"`
	NextRunAt int64  `json:"next_run_at"`
	Payload   string `json:"payload"`
}

type APIToken struct {
	ID        int64  `json:"id"`
	UserID    int64  `json:"user_id"`
	Name      string `json:"name"`
	TokenHash string `json:"token_hash"`
	Scopes    string `json:"scopes"`
	CreatedAt int64  `json:"created_at"`
}

type OIDCClient struct {
	ID           string `json:"id"`
	Secret       string `json:"secret"`
	Name         string `json:"name"`
	RedirectURIs string `json:"redirect_uris"` // JSON array
	GrantTypes   string `json:"grant_types"`
	Public       bool   `json:"is_public"`
}
