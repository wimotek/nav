package data

import (
	"database/sql"
	"path/filepath"
	"testing"

	"nav/internal/config"
	"nav/internal/model"
)

func openPrefTestDB(t *testing.T, dir string) *DB {
	t.Helper()
	d, err := Open(config.Config{DataDir: dir, DBMode: "sqlite", BackupKeep: 14})
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })
	return d
}

// A database created before home preferences existed has no default_scope /
// search_include_site columns. Migrate must add them without losing users.
func TestMigrateUpgradesLegacyUsersTable(t *testing.T) {
	dir := t.TempDir()
	raw, err := sql.Open("sqlite", "file:"+filepath.Join(dir, "nav.db"))
	if err != nil {
		t.Fatal(err)
	}
	_, err = raw.Exec(`CREATE TABLE users (
	 id INTEGER PRIMARY KEY AUTOINCREMENT, username VARCHAR(128) NOT NULL UNIQUE,
	 email VARCHAR(256) NOT NULL UNIQUE, password_hash VARCHAR(512) NOT NULL DEFAULT '',
	 role VARCHAR(32) NOT NULL DEFAULT 'user', level VARCHAR(32) NOT NULL DEFAULT 'free',
	 status VARCHAR(32) NOT NULL DEFAULT 'active', template VARCHAR(64) NOT NULL DEFAULT 'grid',
	 locale VARCHAR(32) NOT NULL DEFAULT 'zh-CN', theme VARCHAR(32) NOT NULL DEFAULT 'system',
	 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
	 INSERT INTO users(username,email,password_hash,created_at,updated_at)
	 VALUES('legacy','legacy@example.com','hash',1,1)`)
	if err != nil {
		t.Fatalf("seed legacy schema: %v", err)
	}
	_ = raw.Close()

	d := openPrefTestDB(t, dir)
	u, err := d.UserByUsername("legacy")
	if err != nil {
		t.Fatalf("legacy user survived migration: %v", err)
	}
	if u.DefaultScope != "mine" || !u.SearchIncludeSite {
		t.Fatalf("legacy preferences defaults: scope=%q include=%v", u.DefaultScope, u.SearchIncludeSite)
	}
	// Repeated migrations are a no-op (duplicate-column errors are tolerated).
	if err := d.Migrate(); err != nil {
		t.Fatalf("second migration must be idempotent: %v", err)
	}
}

func TestUserPreferencesAreIsolatedFromAdminEdits(t *testing.T) {
	d := openPrefTestDB(t, t.TempDir())
	u := model.User{Username: "pref", Email: "pref@example.com", Role: "user",
		Level: "free", Status: "active", Template: "grid", Locale: "zh-CN", Theme: "system"}
	if err := d.CreateUser(&u, "hash"); err != nil {
		t.Fatalf("create user: %v", err)
	}
	got, err := d.UserByID(u.ID)
	if err != nil || got.DefaultScope != "mine" || !got.SearchIncludeSite {
		t.Fatalf("new user defaults: %+v err=%v", got, err)
	}

	if err := d.UpdatePreferences(u.ID, "site", false); err != nil {
		t.Fatalf("update preferences: %v", err)
	}
	got, _ = d.UserByID(u.ID)
	if got.DefaultScope != "site" || got.SearchIncludeSite {
		t.Fatalf("preferences not persisted: %+v", got)
	}

	// Simulate an admin editing the profile with a payload that omits both
	// preference fields. Preferences must stay untouched.
	got.Template = "canvas"
	got.DefaultScope = ""
	got.SearchIncludeSite = false
	if err := d.UpdateUser(&got); err != nil {
		t.Fatalf("admin-style update: %v", err)
	}
	after, _ := d.UserByID(u.ID)
	if after.Template != "canvas" || after.DefaultScope != "site" || after.SearchIncludeSite {
		t.Fatalf("profile update corrupted preferences: %+v", after)
	}

	// Unknown scope values are normalised rather than stored verbatim.
	if err := d.UpdatePreferences(u.ID, "bogus", true); err != nil {
		t.Fatal(err)
	}
	after, _ = d.UserByID(u.ID)
	if after.DefaultScope != "mine" || !after.SearchIncludeSite {
		t.Fatalf("scope not normalised: %+v", after)
	}
}

func TestAnonymousSiteBookmarksArePublicOnly(t *testing.T) {
	d := openPrefTestDB(t, t.TempDir())
	g := model.Group{UserID: model.ScopeSite, Name: "public group", Sort: 1}
	if err := d.CreateGroup(&g); err != nil {
		t.Fatal(err)
	}
	for _, b := range []model.Bookmark{
		{UserID: model.ScopeSite, URL: "https://public.example", Title: "Public", IsPublic: true, Metadata: "{}", GroupIDs: []int64{g.ID}},
		{UserID: model.ScopeSite, URL: "https://private.example", Title: "Private site entry", IsPublic: false, Metadata: "{}"},
		{UserID: 42, URL: "https://user.example", Title: "Someone's favourite", IsPublic: true, Metadata: "{}"},
	} {
		item := b
		if err := d.CreateBookmark(&item); err != nil {
			t.Fatalf("create bookmark: %v", err)
		}
	}
	items, err := d.ListSitePublicBookmarks()
	if err != nil {
		t.Fatalf("list public site bookmarks: %v", err)
	}
	if len(items) != 1 || items[0].Title != "Public" {
		t.Fatalf("anonymous response leaked data: %+v", items)
	}
	if len(items[0].GroupIDs) != 1 || items[0].GroupIDs[0] != g.ID {
		t.Fatalf("group membership missing: %+v", items[0].GroupIDs)
	}
}
