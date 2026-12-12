package model

import (
	"reflect"
	"testing"
)

// withTiers isolates a test that mutates the global catalogue, restoring the
// defaults afterwards so package-level state never leaks between tests.
func withTiers(t *testing.T, list []Tier) {
	t.Helper()
	original := Tiers()
	_ = SetTiers(list)
	t.Cleanup(func() { _ = SetTiers(original) })
}

func TestValidateTiers(t *testing.T) {
	good := []Tier{
		{Level: "free", Bookmarks: 200, Groups: 20, Tokens: 2, PublicProfile: true},
		{Level: "pro", Bookmarks: 0, Groups: 0, Tokens: 0, PublicProfile: true},
		{Level: "enterprise", Bookmarks: 0, Groups: 0, Tokens: 0, PublicProfile: true},
	}
	if err := ValidateTiers(good); err != nil {
		t.Fatalf("valid catalogue rejected: %v", err)
	}
	cases := map[string][]Tier{
		"missing plan": good[:2],
		"negative cap": {
			{Level: "free", Bookmarks: -1},
			{Level: "pro"},
			{Level: "enterprise"},
		},
		"unknown level": {
			{Level: "free"}, {Level: "pro"}, {Level: "enterprise"}, {Level: "vip"},
		},
		"duplicate level": {
			{Level: "free"}, {Level: "free"}, {Level: "enterprise"},
		},
	}
	for name, list := range cases {
		if err := ValidateTiers(list); err == nil {
			t.Errorf("%s: expected validation error", name)
		}
	}
}

func TestSetTiersTakesEffectAndIsOrdered(t *testing.T) {
	custom := []Tier{
		{Level: "enterprise", Bookmarks: 0},
		{Level: "pro", Bookmarks: 9000, Groups: 90, Tokens: 9},
		{Level: "free", Bookmarks: 7, Groups: 3, Tokens: 1},
	}
	withTiers(t, custom)

	if got := TierFor("free").Bookmarks; got != 7 {
		t.Fatalf("TierFor(free).Bookmarks = %d, want 7", got)
	}
	if got := TierFor("pro").Tokens; got != 9 {
		t.Fatalf("TierFor(pro).Tokens = %d, want 9", got)
	}
	if got := TierFor("nope").Bookmarks; got != 7 {
		t.Fatalf("unknown level should fall back to free, got %d", got)
	}
	// Tiers() must always be in upgrade order regardless of insertion order.
	got := []string{}
	for _, x := range Tiers() {
		got = append(got, x.Level)
	}
	if want := []string{"free", "pro", "enterprise"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("Tiers() order = %v, want %v", got, want)
	}
}

func TestSetTiersRejectsBadPayloadWithoutMutating(t *testing.T) {
	before := TierFor("free")
	if err := SetTiers([]Tier{{Level: "free", Bookmarks: -5}}); err == nil {
		t.Fatal("expected error for negative cap")
	}
	if got := TierFor("free"); got != before {
		t.Fatalf("failed SetTiers mutated live catalogue: %+v -> %+v", before, got)
	}
}

func TestSetTiersFromJSON(t *testing.T) {
	withTiers(t, Tiers())
	raw := `[{"level":"free","bookmarks":11,"groups":2,"tokens":1,"public_profile":true},` +
		`{"level":"pro","bookmarks":22,"groups":3,"tokens":4,"public_profile":true},` +
		`{"level":"enterprise","bookmarks":0,"groups":0,"tokens":0,"public_profile":true}]`
	if err := SetTiersFromJSON(raw); err != nil {
		t.Fatalf("SetTiersFromJSON: %v", err)
	}
	if got := TierFor("pro").Bookmarks; got != 22 {
		t.Fatalf("pro bookmarks = %d, want 22", got)
	}
	// Blank input keeps the live catalogue (fresh-install behaviour).
	if err := SetTiersFromJSON("   "); err != nil {
		t.Fatalf("blank tiers should be a no-op: %v", err)
	}
	if got := TierFor("pro").Bookmarks; got != 22 {
		t.Fatalf("blank input changed catalogue: %d", got)
	}
}
