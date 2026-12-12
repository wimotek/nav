package model

import (
	"encoding/json"
	"fmt"
	"strings"
	"sync"
)

// Tier describes what a subscription level is allowed to own.
//
// A zero value means "no cap": paid tiers and staff accounts must never hit a
// synthetic wall, so free is the only level that needs explicit numbers.
//
// The catalogue starts from these defaults but can be replaced at runtime by
// the admin console (persisted in settings under the "tiers" key). Keeping the
// defaults here means a fresh install behaves identically to older releases,
// and a corrupt/blank stored value simply falls back instead of handing out
// unlimited storage.
type Tier struct {
	Level         string `json:"level"`
	Bookmarks     int    `json:"bookmarks"`      // personal bookmarks (user_id = account)
	Groups        int    `json:"groups"`         // personal groups, any depth
	Tokens        int    `json:"tokens"`         // API tokens for agents
	PublicProfile bool   `json:"public_profile"` // /u/{username} reachable
}

var defaultTiers = map[string]Tier{
	"free":       {Level: "free", Bookmarks: 200, Groups: 20, Tokens: 2, PublicProfile: true},
	"pro":        {Level: "pro", Bookmarks: 2000, Groups: 100, Tokens: 10, PublicProfile: true},
	"enterprise": {Level: "enterprise", Bookmarks: 0, Groups: 0, Tokens: 0, PublicProfile: true},
}

// tiersMu guards the live catalogue. TierFor is on every authenticated
// request while SetTiers happens only on a settings save, so reads use RLock.
var (
	tiersMu sync.RWMutex
	tiers   = cloneTierMap(defaultTiers)
)

func cloneTierMap(src map[string]Tier) map[string]Tier {
	out := make(map[string]Tier, len(src))
	for k, v := range src {
		out[k] = v
	}
	return out
}

// TierNames lists the levels in upgrade order; the admin console uses it to
// render level pickers without hardcoding the same slice in two languages.
func TierNames() []string { return []string{"free", "pro", "enterprise"} }

// ValidateTiers checks an admin-supplied catalogue before it can replace the
// live one. All three plans must be present and every quota must be >= 0
// (0 = unlimited). A malformed payload must never lock users out or grant
// unlimited storage by accident.
func ValidateTiers(list []Tier) error {
	seen := map[string]bool{}
	for _, t := range list {
		if !seen[t.Level] && !validTierLevel(t.Level) && t.Level != "staff" {
			return fmt.Errorf("invalid plan level %q", t.Level)
		}
		if seen[t.Level] {
			return fmt.Errorf("duplicate plan %q", t.Level)
		}
		seen[t.Level] = true
		if t.Bookmarks < 0 || t.Groups < 0 || t.Tokens < 0 {
			return fmt.Errorf("negative quota for plan %q", t.Level)
		}
	}
	for _, name := range TierNames() {
		if !seen[name] {
			return fmt.Errorf("missing plan %q", name)
		}
	}
	return nil
}

func validTierLevel(level string) bool {
	for _, name := range TierNames() {
		if level == name {
			return true
		}
	}
	return false
}

// SetTiers replaces the live catalogue. Callers must ValidateTiers first; the
// function re-checks defensively so a direct caller cannot corrupt state.
func SetTiers(list []Tier) error {
	if err := ValidateTiers(list); err != nil {
		return err
	}
	next := map[string]Tier{}
	for _, t := range list {
		if validTierLevel(t.Level) {
			next[t.Level] = t
		}
	}
	tiersMu.Lock()
	tiers = next
	tiersMu.Unlock()
	return nil
}

// SetTiersFromJSON applies a persisted catalogue. A blank value keeps the
// current (default) catalogue, which is what a fresh install sees.
func SetTiersFromJSON(raw string) error {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var list []Tier
	if err := json.Unmarshal([]byte(raw), &list); err != nil {
		return err
	}
	return SetTiers(list)
}

// Tiers returns a stable, ordered snapshot for the admin console.
func Tiers() []Tier {
	tiersMu.RLock()
	defer tiersMu.RUnlock()
	out := make([]Tier, 0, len(TierNames()))
	for _, name := range TierNames() {
		out = append(out, tiers[name])
	}
	return out
}

// StaffTier is what admins and owners effectively get: unlimited personal space
// plus public-content moderation, without a quota fighting their own tooling.
var StaffTier = Tier{Level: "staff", Bookmarks: 0, Groups: 0, Tokens: 0, PublicProfile: true}

// TierFor resolves a level name to its caps. Unknown or empty levels fall back
// to free so a typo in the admin console can never hand out unlimited storage.
func TierFor(level string) Tier {
	tiersMu.RLock()
	defer tiersMu.RUnlock()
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
