package model

import (
	"fmt"
	"math"
)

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
	// OAuthEnabled is set only after an admin successfully links (probes) the
	// provider. The SSO button stays hidden until then. See data.Settings for
	// the backwards-compatible default applied to pre-link installs.
	OAuthEnabled bool   `json:"oauth_enabled"`
	Tiers        []Tier `json:"tiers"` // editable plan catalogue (admin console)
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
	ID         int64  `json:"id"`
	UserID     int64  `json:"user_id"`
	Name       string `json:"name"`
	ParentID   int64  `json:"parent_id"`
	Sort       int    `json:"sort"`
	Icon       string `json:"icon"`
	CreatedAt  int64  `json:"created_at"`
	// SourceGroupID is the group this one is mounted from (0 = standalone).
	SourceGroupID int64 `json:"source_group_id,omitempty"`
}

// ResolvedGroup augments a stored Group with the metadata of the group it is
// mounted from (source_group_id). Projected groups are synthetic children
// surfaced inside a mounted group and never exist in the database.
type ResolvedGroup struct {
	Group
	SourceName    string `json:"source_name,omitempty"`
	SourceOwner   string `json:"source_owner,omitempty"`
	SourceMissing bool   `json:"source_missing,omitempty"`
	Projected     bool   `json:"projected,omitempty"`
}

// Resolve fills the mount metadata from a group map. Missing sources are
// flagged instead of failing so a stale mount degrades gracefully.
func (g *ResolvedGroup) Resolve(groups map[int64]Group, ownerLabel func(int64) string) {
	if g.SourceGroupID > 0 {
		if src, ok := groups[g.SourceGroupID]; ok {
			g.SourceName = src.Name
			g.SourceOwner = ownerLabel(src.UserID)
			if g.Name == "" {
				g.Name = src.Name
			}
			if g.Icon == "" {
				g.Icon = src.Icon
			}
		} else {
			g.SourceMissing = true
			if g.Name == "" {
				g.Name = fmt.Sprintf("#%d", g.SourceGroupID)
			}
		}
	}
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
	// Rating is the quality score (higher = better). It drives the default
	// card ordering together with pinned. See model.ComputeRating for the
	// automatic rule and the manual/agent override (RatingManual).
	Rating       int    `json:"rating"`
	Pinned       bool   `json:"pinned"`
	RatingManual bool   `json:"rating_manual"`
	// RatingSet / PinnedSet are update-only inputs: a nil pointer means the
	// client did not send the field, so the stored value is preserved.
	// Applying RatingSet also marks the rating as manual (admin/agent curation).
	RatingSet *int  `json:"rating_set,omitempty"`
	PinnedSet *bool `json:"pinned_set,omitempty"`
	// RatingAutoSet hands the rating back to the automatic job (rating_manual=0).
	RatingAutoSet *bool `json:"rating_auto_set,omitempty"`
	LastStatus   int    `json:"last_status"`
	LastError   string  `json:"last_error"`
	LastChecked int64   `json:"last_checked_at"`
	Metadata    string  `json:"metadata"`
	CreatedAt   int64   `json:"created_at"`
	UpdatedAt   int64   `json:"updated_at"`
	GroupIDs    []int64 `json:"group_ids,omitempty"`
	// SourceID links this bookmark to a canonical entry. When set, the
	// bookmark is a live symlink: URL/title/icon/health are inherited from the
	// source and this row only stores local overrides (empty strings mean
	// "inherit"). A nil pointer means "not provided" on update; 0 means
	// standalone. Projected bookmarks (mounted-group sync) never exist in the
	// database and carry SourceID = the canonical id with a negative ID.
	SourceID *int64 `json:"source_id,omitempty"`
}

// ResolvedBookmark is the view returned to clients. For a symlink it carries
// the source's live fields plus canonical bookkeeping; otherwise it mirrors
// the stored row with canonical_id == id.
type ResolvedBookmark struct {
	Bookmark
	CanonicalID  int64  `json:"canonical_id,omitempty"`
	SourceUserID int64  `json:"source_user_id,omitempty"`
	Linked       bool   `json:"linked,omitempty"`
	Projected    bool   `json:"projected,omitempty"`
}

// Resolve fills the canonical bookkeeping for a bookmark given a map of all
// stored bookmarks (needed to follow symlinks). For a symlink it copies the
// source's live fields; otherwise canonical_id == id.
func (b *ResolvedBookmark) Resolve(bookmarks map[int64]Bookmark) {
	if b.SourceID != nil && *b.SourceID > 0 {
		if src, ok := bookmarks[*b.SourceID]; ok {
			b.URL = src.URL
			if b.Title == "" {
				b.Title = src.Title
			}
			if b.Description == "" {
				b.Description = src.Description
			}
			b.IconURL = src.IconURL
			b.IconMIME = src.IconMIME
		b.ClickCount = src.ClickCount
		b.Rating = src.Rating
		b.Pinned = src.Pinned
		b.LastStatus = src.LastStatus
			b.LastError = src.LastError
			b.LastChecked = src.LastChecked
			b.CanonicalID = src.ID
			b.SourceUserID = src.UserID
			b.Linked = true
			return
		}
	}
	b.CanonicalID = b.ID
	b.SourceUserID = b.UserID
	b.Linked = false
}

// Source returns the source id or 0 when the bookmark is standalone.
func (b Bookmark) Source() int64 {
	if b.SourceID != nil {
		return *b.SourceID
	}
	return 0
}

// IsSymlink reports whether the bookmark references a canonical source.
func (b Bookmark) IsSymlink() bool { return b.Source() > 0 }

// ComputeRating derives an automatic quality score in [0,100] from signals the
// system already tracks, so a fresh install needs no manual curation:
//
//   - reachability  (last_status)  up to 40 points; an unreachable or unknown
//     link earns no health points, which keeps broken sites at the bottom.
//   - popularity    (click_count)  up to 40 points, logarithmic (log10) and
//     capped so a single viral link cannot outrank an otherwise solid set.
//   - freshness     (last_checked) up to 20 points, full marks when checked
//     within the last week, decaying to zero after a month.
//
// The result is deliberately independent of any manual rating: callers that
// store it set RatingManual=false so an admin or agent can still override it
// later without the scheduled job fighting them for the value.
func ComputeRating(lastStatus int, clickCount int64, lastCheckedAt, now int64) int {
	score := 0
	switch {
	case lastStatus >= 400 || lastStatus == 599:
		// unreachable: no health credit
	case lastStatus == 0:
		score += 20 // never probed: give neutral credit, not a full pass
	default:
		score += 40 // reachable
	}
	// popularity: log10(1+clicks) * ~13.3, capped at 40 (≈1000 clicks).
	if clickCount > 0 {
		pts := math.Log10(1 + float64(clickCount)) * 40 / 3
		if pts > 40 {
			pts = 40
		}
		score += int(pts)
	}
	// freshness: 20 pts when checked this week, linear decay to 0 over 30 days
	if lastCheckedAt > 0 && now > lastCheckedAt {
		ageDays := float64(now-lastCheckedAt) / 86400
		if ageDays <= 7 {
			score += 20
		} else if ageDays >= 30 {
			// no freshness credit
		} else {
			score += int(20 * (30 - ageDays) / 23)
		}
	}
	if score < 0 {
		score = 0
	}
	if score > 100 {
		score = 100
	}
	return score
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
