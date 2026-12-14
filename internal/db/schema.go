package db

import (
	"fmt"
	"strings"
)

// EnsureSchema initializes and migrates all core tables including multi-endpoint
// bookmark_links, dashboard_item_links, and 4-state bookmark health_status.
func (s *Store) EnsureSchema() error {
	return s.WithWriteLock(func() error {
		if s.Driver == "mysql" {
			return s.ensureMySQLSchema()
		}
		return s.ensureSQLiteSchema()
	})
}

func (s *Store) ensureSQLiteSchema() error {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS settings (
			id INTEGER PRIMARY KEY CHECK (id = 1),
			initialized INTEGER NOT NULL DEFAULT 0,
			site_name TEXT NOT NULL DEFAULT 'nav',
			db_driver TEXT NOT NULL DEFAULT 'sqlite3',
			db_dsn TEXT NOT NULL DEFAULT '',
			redis_url TEXT NOT NULL DEFAULT '',
			issuer_url TEXT NOT NULL DEFAULT '',
			allow_lan_probe INTEGER NOT NULL DEFAULT 0,
			updated_at TEXT NOT NULL DEFAULT (datetime('now'))
		)`,
		`CREATE TABLE IF NOT EXISTS users (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			username TEXT NOT NULL UNIQUE,
			email TEXT NOT NULL UNIQUE,
			password_hash TEXT NOT NULL,
			display_name TEXT NOT NULL DEFAULT '',
			role TEXT NOT NULL DEFAULT 'user',
			tier TEXT NOT NULL DEFAULT 'free',
			homepage_template TEXT NOT NULL DEFAULT 'desktop',
			default_scope TEXT NOT NULL DEFAULT 'site',
			search_include_site INTEGER NOT NULL DEFAULT 1,
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			updated_at TEXT NOT NULL DEFAULT (datetime('now'))
		)`,
		`CREATE TABLE IF NOT EXISTS groups (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			user_id INTEGER NOT NULL DEFAULT 0,
			parent_id INTEGER,
			source_group_id INTEGER,
			name TEXT NOT NULL,
			description TEXT NOT NULL DEFAULT '',
			icon TEXT NOT NULL DEFAULT 'folder',
			sort_order INTEGER NOT NULL DEFAULT 0,
			is_public INTEGER NOT NULL DEFAULT 1,
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			updated_at TEXT NOT NULL DEFAULT (datetime('now'))
		)`,
		`CREATE TABLE IF NOT EXISTS bookmarks (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			user_id INTEGER NOT NULL DEFAULT 0,
			source_id INTEGER,
			title TEXT NOT NULL,
			url TEXT NOT NULL,
			canonical_url TEXT NOT NULL,
			description TEXT NOT NULL DEFAULT '',
			icon_url TEXT NOT NULL DEFAULT '',
			is_public INTEGER NOT NULL DEFAULT 1,
			is_pinned INTEGER NOT NULL DEFAULT 0,
			pin_source TEXT NOT NULL DEFAULT 'none',
			rating INTEGER NOT NULL DEFAULT 0,
			rating_source TEXT NOT NULL DEFAULT 'none',
			rating_note TEXT NOT NULL DEFAULT '',
			rated_at TEXT,
			rated_by INTEGER,
			sort_order INTEGER NOT NULL DEFAULT 0,
			health_status TEXT NOT NULL DEFAULT 'unknown' CHECK (health_status IN ('unknown','ok','degraded','unreachable')),
			health_code INTEGER,
			health_error TEXT,
			last_checked_at TEXT,
			click_count INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			updated_at TEXT NOT NULL DEFAULT (datetime('now'))
		)`,
		`CREATE TABLE IF NOT EXISTS bookmark_groups (
			bookmark_id INTEGER NOT NULL,
			group_id INTEGER NOT NULL,
			PRIMARY KEY (bookmark_id, group_id)
		)`,
		`CREATE TABLE IF NOT EXISTS bookmark_links (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			bookmark_id INTEGER NOT NULL,
			url TEXT NOT NULL,
			canonical_url TEXT NOT NULL,
			label TEXT NOT NULL DEFAULT '',
			note TEXT NOT NULL DEFAULT '',
			icon TEXT NOT NULL DEFAULT 'number',
			is_default INTEGER NOT NULL DEFAULT 0,
			sort_order INTEGER NOT NULL DEFAULT 0,
			skip_health_check INTEGER NOT NULL DEFAULT 0,
			health_status TEXT NOT NULL DEFAULT 'unknown' CHECK (health_status IN ('unknown','ok','unreachable','skipped')),
			health_code INTEGER,
			health_error TEXT,
			latency_ms INTEGER,
			last_checked_at TEXT,
			click_count INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			updated_at TEXT NOT NULL DEFAULT (datetime('now')),
			FOREIGN KEY (bookmark_id) REFERENCES bookmarks(id) ON DELETE CASCADE
		)`,
		`CREATE INDEX IF NOT EXISTS idx_bookmark_links_bm ON bookmark_links(bookmark_id, sort_order, id)`,
		`CREATE TABLE IF NOT EXISTS dashboard_desktops (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			user_id INTEGER NOT NULL,
			name TEXT NOT NULL,
			sort_order INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			updated_at TEXT NOT NULL DEFAULT (datetime('now'))
		)`,
		`CREATE TABLE IF NOT EXISTS dashboard_items (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			desktop_id INTEGER NOT NULL,
			user_id INTEGER NOT NULL,
			bookmark_id INTEGER,
			title TEXT NOT NULL,
			url TEXT NOT NULL,
			canonical_url TEXT NOT NULL,
			subtitle TEXT NOT NULL DEFAULT '',
			icon_url TEXT NOT NULL DEFAULT '',
			accent_color TEXT NOT NULL DEFAULT '',
			sort_order INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			updated_at TEXT NOT NULL DEFAULT (datetime('now')),
			FOREIGN KEY (desktop_id) REFERENCES dashboard_desktops(id) ON DELETE CASCADE
		)`,
		`CREATE TABLE IF NOT EXISTS dashboard_item_links (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			dashboard_item_id INTEGER NOT NULL,
			url TEXT NOT NULL,
			canonical_url TEXT NOT NULL,
			label TEXT NOT NULL DEFAULT '',
			note TEXT NOT NULL DEFAULT '',
			icon TEXT NOT NULL DEFAULT 'number',
			is_default INTEGER NOT NULL DEFAULT 0,
			sort_order INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			updated_at TEXT NOT NULL DEFAULT (datetime('now')),
			FOREIGN KEY (dashboard_item_id) REFERENCES dashboard_items(id) ON DELETE CASCADE
		)`,
		`CREATE INDEX IF NOT EXISTS idx_dashboard_item_links_item ON dashboard_item_links(dashboard_item_id, sort_order, id)`,
		`CREATE TABLE IF NOT EXISTS kv_cache (
			cache_key TEXT PRIMARY KEY,
			cache_value TEXT NOT NULL,
			expires_at INTEGER NOT NULL
		)`,
	}

	for _, stmt := range stmts {
		if _, err := s.SQL.Exec(stmt); err != nil {
			return fmt.Errorf("sqlite schema init failed: %w", err)
		}
	}

	if err := s.migrateSQLiteBookmarksHealthCheck(); err != nil {
		return err
	}
	return s.backfillSQLiteEndpoints()
}

// migrateSQLiteBookmarksHealthCheck upgrades legacy 3-state bookmarks CHECK constraint
// to include the 4th state 'degraded' without data loss.
func (s *Store) migrateSQLiteBookmarksHealthCheck() error {
	var tableSQL string
	err := s.SQL.QueryRow(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'bookmarks'`).Scan(&tableSQL)
	if err != nil || tableSQL == "" {
		return nil
	}
	if strings.Contains(tableSQL, "'degraded'") {
		return nil
	}
	if !strings.Contains(tableSQL, "health_status") {
		return nil
	}

	tx, err := s.SQL.Begin()
	if err != nil {
		return fmt.Errorf("begin bookmarks health migration: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.Exec(`PRAGMA foreign_keys = OFF`); err != nil {
		return err
	}
	if _, err := tx.Exec(`CREATE TABLE bookmarks_new (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		user_id INTEGER NOT NULL DEFAULT 0,
		source_id INTEGER,
		title TEXT NOT NULL,
		url TEXT NOT NULL,
		canonical_url TEXT NOT NULL,
		description TEXT NOT NULL DEFAULT '',
		icon_url TEXT NOT NULL DEFAULT '',
		is_public INTEGER NOT NULL DEFAULT 1,
		is_pinned INTEGER NOT NULL DEFAULT 0,
		pin_source TEXT NOT NULL DEFAULT 'none',
		rating INTEGER NOT NULL DEFAULT 0,
		rating_source TEXT NOT NULL DEFAULT 'none',
		rating_note TEXT NOT NULL DEFAULT '',
		rated_at TEXT,
		rated_by INTEGER,
		sort_order INTEGER NOT NULL DEFAULT 0,
		health_status TEXT NOT NULL DEFAULT 'unknown' CHECK (health_status IN ('unknown','ok','degraded','unreachable')),
		health_code INTEGER,
		health_error TEXT,
		last_checked_at TEXT,
		click_count INTEGER NOT NULL DEFAULT 0,
		created_at TEXT NOT NULL DEFAULT (datetime('now')),
		updated_at TEXT NOT NULL DEFAULT (datetime('now'))
	)`); err != nil {
		return fmt.Errorf("create bookmarks_new: %w", err)
	}
	if _, err := tx.Exec(`INSERT INTO bookmarks_new (
		id, user_id, source_id, title, url, canonical_url, description, icon_url,
		is_public, is_pinned, pin_source, rating, rating_source, rating_note, rated_at, rated_by,
		sort_order, health_status, health_code, health_error, last_checked_at, click_count, created_at, updated_at
	) SELECT
		id, user_id, source_id, title, url, canonical_url, description, icon_url,
		is_public, is_pinned, pin_source, rating, rating_source, rating_note, rated_at, rated_by,
		sort_order, health_status, health_code, health_error, last_checked_at, click_count, created_at, updated_at
	FROM bookmarks`); err != nil {
		return fmt.Errorf("copy bookmarks to bookmarks_new: %w", err)
	}
	if _, err := tx.Exec(`DROP TABLE bookmarks`); err != nil {
		return fmt.Errorf("drop legacy bookmarks: %w", err)
	}
	if _, err := tx.Exec(`ALTER TABLE bookmarks_new RENAME TO bookmarks`); err != nil {
		return fmt.Errorf("rename bookmarks_new: %w", err)
	}
	if _, err := tx.Exec(`PRAGMA foreign_keys = ON`); err != nil {
		return err
	}
	return tx.Commit()
}

// backfillSQLiteEndpoints ensures non-soft-link bookmarks and standalone dashboard items
// always have at least one default endpoint row.
func (s *Store) backfillSQLiteEndpoints() error {
	if _, err := s.SQL.Exec(`
		INSERT INTO bookmark_links (
			bookmark_id, url, canonical_url, label, note, icon, is_default, sort_order,
			skip_health_check, health_status, health_code, health_error, last_checked_at, click_count, created_at, updated_at
		)
		SELECT
			b.id, b.url, b.canonical_url, '', '', 'number', 1, 1,
			0,
			CASE WHEN b.health_status IN ('ok','unreachable','unknown') THEN b.health_status ELSE 'unknown' END,
			b.health_code, b.health_error, b.last_checked_at, b.click_count, b.created_at, b.updated_at
		FROM bookmarks b
		WHERE b.source_id IS NULL
		  AND NOT EXISTS (SELECT 1 FROM bookmark_links bl WHERE bl.bookmark_id = b.id)
	`); err != nil {
		return fmt.Errorf("backfill bookmark_links: %w", err)
	}

	if _, err := s.SQL.Exec(`
		INSERT INTO dashboard_item_links (
			dashboard_item_id, url, canonical_url, label, note, icon, is_default, sort_order, created_at, updated_at
		)
		SELECT
			di.id, di.url, di.canonical_url, '', '', 'number', 1, 1, di.created_at, di.updated_at
		FROM dashboard_items di
		WHERE di.bookmark_id IS NULL
		  AND NOT EXISTS (SELECT 1 FROM dashboard_item_links dil WHERE dil.dashboard_item_id = di.id)
	`); err != nil {
		return fmt.Errorf("backfill dashboard_item_links: %w", err)
	}
	return nil
}

func (s *Store) ensureMySQLSchema() error {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS bookmark_links (
			id BIGINT AUTO_INCREMENT PRIMARY KEY,
			bookmark_id BIGINT NOT NULL,
			url VARCHAR(2048) NOT NULL,
			canonical_url VARCHAR(2048) NOT NULL,
			label VARCHAR(64) NOT NULL DEFAULT '',
			note VARCHAR(512) NOT NULL DEFAULT '',
			icon VARCHAR(32) NOT NULL DEFAULT 'number',
			is_default TINYINT(1) NOT NULL DEFAULT 0,
			sort_order INT NOT NULL DEFAULT 0,
			skip_health_check TINYINT(1) NOT NULL DEFAULT 0,
			health_status VARCHAR(24) NOT NULL DEFAULT 'unknown',
			health_code INT NULL,
			health_error VARCHAR(512) NULL,
			latency_ms INT NULL,
			last_checked_at VARCHAR(64) NULL,
			click_count INT NOT NULL DEFAULT 0,
			created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
			updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
			INDEX idx_bookmark_links_bm (bookmark_id, sort_order, id)
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS dashboard_item_links (
			id BIGINT AUTO_INCREMENT PRIMARY KEY,
			dashboard_item_id BIGINT NOT NULL,
			url VARCHAR(2048) NOT NULL,
			canonical_url VARCHAR(2048) NOT NULL,
			label VARCHAR(64) NOT NULL DEFAULT '',
			note VARCHAR(512) NOT NULL DEFAULT '',
			icon VARCHAR(32) NOT NULL DEFAULT 'number',
			is_default TINYINT(1) NOT NULL DEFAULT 0,
			sort_order INT NOT NULL DEFAULT 0,
			created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
			updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
			INDEX idx_dashboard_item_links_item (dashboard_item_id, sort_order, id)
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
	}
	for _, stmt := range stmts {
		if _, err := s.SQL.Exec(stmt); err != nil {
			return fmt.Errorf("mysql schema init failed: %w", err)
		}
	}
	return nil
}
