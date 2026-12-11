package model

// Tier describes what a subscription level is allowed to own.
//
// A zero value means "no cap": paid tiers and staff accounts must never hit a
// synthetic wall, so free is the only level that needs explicit numbers.
//
// These caps are the product's freemium line, not a technical limit. Keep them
// in one place so the admin console, /api/me and the enforcement points all
// agree — a mismatch here is how "free users quietly get enterprise storage"
// bugs happen.
type Tier struct {
	Level         string `json:"level"`
	Bookmarks     int    `json:"bookmarks"`      // personal bookmarks (user_id = account)
	Groups        int    `json:"groups"`         // personal groups, any depth
	Tokens        int    `json:"tokens"`         // API tokens for agents
	PublicProfile bool   `json:"public_profile"` // /u/{username} reachable
}

var tiers = map[string]Tier{
	"free":       {Level: "free", Bookmarks: 200, Groups: 20, Tokens: 2, PublicProfile: true},
	"pro":        {Level: "pro", Bookmarks: 2000, Groups: 100, Tokens: 10, PublicProfile: true},
	"enterprise": {Level: "enterprise", Bookmarks: 0, Groups: 0, Tokens: 0, PublicProfile: true},
}

// StaffTier is what admins and owners effectively get: unlimited personal space
// plus public-content moderation, without a quota fighting their own tooling.
var StaffTier = Tier{Level: "staff", Bookmarks: 0, Groups: 0, Tokens: 0, PublicProfile: true}

// TierFor resolves a level name to its caps. Unknown or empty levels fall back
// to free so a typo in the admin console can never hand out unlimited storage.
func TierFor(level string) Tier {
	if t, ok := tiers[level]; ok {
		return t
	}
	return tiers["free"]
}

// Tier returns the effective tier for a signed-in account.
func (u User) Tier() Tier {
	if u.IsAdmin() {
		return StaffTier
	}
	return TierFor(u.Level)
}

// TierNames lists the levels in upgrade order; the admin console uses it to
// render level pickers without hardcoding the same slice in two languages.
func TierNames() []string { return []string{"free", "pro", "enterprise"} }

// Usage is the per-account consumption snapshot shown in the profile and the
// admin user table.
type Usage struct {
	Bookmarks int `json:"bookmarks"`
	Groups    int `json:"groups"`
	Tokens    int `json:"tokens"`
}

// Within reports whether one more item of the given kind still fits.
// Negative caps are treated as unlimited so callers cannot accidentally lock a
// user out by passing a bad number.
func (t Tier) Within(kind string, used int) bool {
	var cap int
	switch kind {
	case "bookmarks":
		cap = t.Bookmarks
	case "groups":
		cap = t.Groups
	case "tokens":
		cap = t.Tokens
	default:
		return true
	}
	return cap <= 0 || used < cap
}

// Cap returns the limit for a kind of resource (0 = unlimited).
func (t Tier) Cap(kind string) int {
	switch kind {
	case "bookmarks":
		return t.Bookmarks
	case "groups":
		return t.Groups
	case "tokens":
		return t.Tokens
	}
	return 0
}

// Count reads the usage figure that matches a quota kind.
func (u Usage) Count(kind string) int {
	switch kind {
	case "bookmarks":
		return u.Bookmarks
	case "groups":
		return u.Groups
	case "tokens":
		return u.Tokens
	}
	return 0
}
