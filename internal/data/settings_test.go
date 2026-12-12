package data

import (
	"testing"

	"nav/internal/config"
)

func openSettingsTestDB(t *testing.T) *DB {
	t.Helper()
	d, err := Open(config.Config{DataDir: t.TempDir(), DBMode: "sqlite", BackupKeep: 14})
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })
	return d
}

func TestOAuthEnabledGating(t *testing.T) {
	d := openSettingsTestDB(t)

	// Fresh install: no coordinates, not linked.
	if d.Settings().OAuthEnabled {
		t.Fatal("fresh install must not be linked")
	}

	// Coordinates without an explicit flag (upgraded install) stay linked so
	// an upgrade never silently removes a working login method.
	_ = d.SetSetting("oauth_issuer", "https://id.example.com")
	_ = d.SetSetting("oauth_client_id", "client-1")
	if !d.Settings().OAuthEnabled {
		t.Fatal("legacy configured install should remain linked")
	}

	// Explicit unlink disables it even with coordinates stored.
	_ = d.SetSetting("oauth_enabled", "0")
	if d.Settings().OAuthEnabled {
		t.Fatal("explicit oauth_enabled=0 must disable the provider")
	}

	// Re-link enables it again.
	_ = d.SetSetting("oauth_enabled", "1")
	if !d.Settings().OAuthEnabled {
		t.Fatal("explicit oauth_enabled=1 must enable the provider")
	}
}

func TestSettingsTiersFallback(t *testing.T) {
	d := openSettingsTestDB(t)

	// No stored catalogue: the runtime defaults are exposed to the console.
	if got := d.Settings().Tiers; len(got) != 3 {
		t.Fatalf("default tiers count = %d, want 3", len(got))
	}

	// A corrupt payload must not crash or expose a broken catalogue.
	_ = d.SetSetting("tiers", "{not json")
	if got := d.Settings().Tiers; len(got) != 3 {
		t.Fatalf("corrupt tiers should fall back to defaults, got %d", len(got))
	}
}
