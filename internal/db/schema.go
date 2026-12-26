package db

import (
	"context"
	"fmt"
	"strings"
	"time"
)

// EnsureSchema initializes and migrates all core tables including users, sessions,
// api_tokens, custom_domains, groups, bookmarks, multi-endpoint bookmark_links,
// dashboard desktops/items/links/settings, analytics, audit, crons, webhooks, and cache.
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
		`CREATE TABLE IF NOT EXISTS site_settings (
			key TEXT PRIMARY KEY,
			value TEXT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS users (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			username TEXT NOT NULL UNIQUE COLLATE NOCASE,
			email TEXT NOT NULL UNIQUE COLLATE NOCASE,
			display_name TEXT NOT NULL DEFAULT '',
			password_hash TEXT NOT NULL,
			has_local_password INTEGER NOT NULL DEFAULT 1,
			role TEXT NOT NULL DEFAULT 'user',
			tier TEXT NOT NULL DEFAULT 'free',
			is_active INTEGER NOT NULL DEFAULT 1,
			email_verified INTEGER NOT NULL DEFAULT 1,
			email_verified_at TEXT,
			default_scope TEXT NOT NULL DEFAULT 'mine',
			search_include_site INTEGER NOT NULL DEFAULT 1,
			homepage_template TEXT NOT NULL DEFAULT 'desktop',
			default_focus_mode INTEGER NOT NULL DEFAULT 0,
			theme TEXT NOT NULL DEFAULT 'system',
			locale TEXT NOT NULL DEFAULT 'zh-CN',
			oauth_provider TEXT,
			oauth_sub TEXT,
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			updated_at TEXT NOT NULL DEFAULT (datetime('now'))
		)`,
		`CREATE TABLE IF NOT EXISTS email_verification_tokens (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			email TEXT NOT NULL,
			token_hash TEXT NOT NULL UNIQUE,
			code_hash TEXT NOT NULL,
			expires_at INTEGER NOT NULL,
			consumed_at TEXT,
			created_at TEXT NOT NULL DEFAULT (datetime('now'))
		)`,
		`CREATE INDEX IF NOT EXISTS idx_email_verify_user ON email_verification_tokens(user_id, expires_at)`,
		`CREATE INDEX IF NOT EXISTS idx_email_verify_email ON email_verification_tokens(email, expires_at)`,
		`CREATE TABLE IF NOT EXISTS password_reset_tokens (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			email TEXT NOT NULL,
			token_hash TEXT NOT NULL UNIQUE,
			code_hash TEXT NOT NULL,
			expires_at INTEGER NOT NULL,
			consumed_at TEXT,
			ip TEXT NOT NULL DEFAULT '',
			created_at TEXT NOT NULL DEFAULT (datetime('now'))
		)`,
		`CREATE INDEX IF NOT EXISTS idx_pw_reset_user ON password_reset_tokens(user_id, expires_at)`,
		`CREATE INDEX IF NOT EXISTS idx_pw_reset_email ON password_reset_tokens(email, expires_at)`,
		`CREATE TABLE IF NOT EXISTS user_oauth_identities (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			provider TEXT NOT NULL,
			provider_sub TEXT NOT NULL,
			email TEXT NOT NULL DEFAULT '',
			linked_at TEXT NOT NULL DEFAULT (datetime('now')),
			UNIQUE(provider, provider_sub)
		)`,
		`CREATE INDEX IF NOT EXISTS idx_user_oauth_identities_user ON user_oauth_identities(user_id)`,
		`CREATE TABLE IF NOT EXISTS sessions (
			token_hash TEXT PRIMARY KEY,
			user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			expires_at INTEGER NOT NULL,
			remember_device INTEGER NOT NULL DEFAULT 0,
			device_name TEXT NOT NULL DEFAULT '',
			device_note TEXT NOT NULL DEFAULT '',
			ip TEXT NOT NULL DEFAULT '',
			oidc_id_token TEXT,
			last_seen_at TEXT,
			created_at TEXT NOT NULL DEFAULT (datetime('now'))
		)`,
		`CREATE TABLE IF NOT EXISTS api_tokens (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			name TEXT NOT NULL,
			token_prefix TEXT NOT NULL,
			token_hash TEXT NOT NULL UNIQUE,
			scopes TEXT NOT NULL DEFAULT 'personal:read,personal:write,mcp',
			last_used_at TEXT,
			expires_at TEXT,
			created_at TEXT NOT NULL DEFAULT (datetime('now'))
		)`,
		`CREATE TABLE IF NOT EXISTS custom_domains (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
			domain TEXT NOT NULL UNIQUE COLLATE NOCASE,
			verification_token TEXT NOT NULL,
			status TEXT NOT NULL DEFAULT 'pending',
			verified_at TEXT,
			last_checked_at TEXT,
			last_error TEXT,
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			updated_at TEXT NOT NULL DEFAULT (datetime('now'))
		)`,
		`CREATE INDEX IF NOT EXISTS idx_custom_domains_domain ON custom_domains(domain)`,
		`CREATE TABLE IF NOT EXISTS groups (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			user_id INTEGER NOT NULL DEFAULT 0,
			parent_id INTEGER,
			source_group_id INTEGER,
			name TEXT NOT NULL,
			description TEXT NOT NULL DEFAULT '',
			icon TEXT NOT NULL DEFAULT 'folder',
			sort_order INTEGER NOT NULL DEFAULT 0,
			alias_name TEXT,
			is_public INTEGER NOT NULL DEFAULT 1,
			is_locked INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			updated_at TEXT NOT NULL DEFAULT (datetime('now'))
		)`,
		`CREATE INDEX IF NOT EXISTS idx_groups_user ON groups(user_id, parent_id)`,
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
			is_locked INTEGER NOT NULL DEFAULT 0,
			pin_source TEXT NOT NULL DEFAULT 'none',
			rating INTEGER NOT NULL DEFAULT 0,
			rating_source TEXT NOT NULL DEFAULT 'none',
			rating_note TEXT NOT NULL DEFAULT '',
			rated_at TEXT,
			rated_by TEXT,
			sort_order INTEGER NOT NULL DEFAULT 0,
			health_status TEXT NOT NULL DEFAULT 'unknown' CHECK (health_status IN ('unknown','ok','degraded','unreachable')),
			health_code INTEGER,
			health_error TEXT,
			last_checked_at TEXT,
			click_count INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			updated_at TEXT NOT NULL DEFAULT (datetime('now'))
		)`,
		`CREATE INDEX IF NOT EXISTS idx_bookmarks_user ON bookmarks(user_id, canonical_url)`,
		`CREATE INDEX IF NOT EXISTS idx_bookmarks_source ON bookmarks(source_id)`,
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
			is_default INTEGER NOT NULL DEFAULT 0,
			is_locked INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			updated_at TEXT NOT NULL DEFAULT (datetime('now'))
		)`,
		`CREATE INDEX IF NOT EXISTS idx_dashboard_desktops_user ON dashboard_desktops(user_id, sort_order)`,
		`CREATE TABLE IF NOT EXISTS dashboard_items (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			desktop_id INTEGER NOT NULL,
			user_id INTEGER NOT NULL,
			bookmark_id INTEGER,
			title TEXT NOT NULL,
			url TEXT NOT NULL,
			canonical_url TEXT NOT NULL DEFAULT '',
			subtitle TEXT NOT NULL DEFAULT '',
			icon_url TEXT NOT NULL DEFAULT '',
			accent_color TEXT NOT NULL DEFAULT '',
			tile_style TEXT NOT NULL DEFAULT 'auto',
			open_in_new_tab INTEGER NOT NULL DEFAULT 1,
			is_locked INTEGER NOT NULL DEFAULT 0,
			sort_order INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			updated_at TEXT NOT NULL DEFAULT (datetime('now')),
			FOREIGN KEY (desktop_id) REFERENCES dashboard_desktops(id) ON DELETE CASCADE
		)`,
		`CREATE INDEX IF NOT EXISTS idx_dashboard_items_user ON dashboard_items(user_id, sort_order)`,
		`CREATE TABLE IF NOT EXISTS dashboard_item_links (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			dashboard_item_id INTEGER NOT NULL,
			url TEXT NOT NULL,
			canonical_url TEXT NOT NULL DEFAULT '',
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
		`CREATE TABLE IF NOT EXISTS dashboard_settings (
			user_id INTEGER PRIMARY KEY,
			wallpaper_preset TEXT NOT NULL DEFAULT 'system_theme',
			wallpaper_url TEXT NOT NULL DEFAULT '',
			wallpaper_dim INTEGER NOT NULL DEFAULT 28,
			wallpaper_blur INTEGER NOT NULL DEFAULT 0,
			card_palette TEXT NOT NULL DEFAULT 'auto',
			columns INTEGER NOT NULL DEFAULT 4,
			show_search INTEGER NOT NULL DEFAULT 1,
			show_clock INTEGER NOT NULL DEFAULT 0,
			card_density TEXT NOT NULL DEFAULT 'comfortable',
			shortcuts_json TEXT NOT NULL DEFAULT '',
			updated_at TEXT NOT NULL DEFAULT (datetime('now'))
		)`,
		`CREATE TABLE IF NOT EXISTS click_logs (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			bookmark_id INTEGER NOT NULL,
			bookmark_title TEXT NOT NULL,
			user_id INTEGER,
			ip TEXT NOT NULL DEFAULT '',
			country TEXT NOT NULL DEFAULT 'Internal',
			region TEXT NOT NULL DEFAULT 'Local',
			referrer TEXT NOT NULL DEFAULT '',
			user_agent TEXT NOT NULL DEFAULT '',
			created_at TEXT NOT NULL DEFAULT (datetime('now'))
		)`,
		`CREATE INDEX IF NOT EXISTS idx_clicks_time ON click_logs(created_at)`,
		`CREATE TABLE IF NOT EXISTS audit_logs (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			actor_id INTEGER,
			actor_username TEXT NOT NULL,
			action TEXT NOT NULL,
			target_type TEXT NOT NULL,
			target_id TEXT NOT NULL,
			detail TEXT NOT NULL,
			ip TEXT NOT NULL DEFAULT '',
			region TEXT NOT NULL DEFAULT '',
			created_at TEXT NOT NULL DEFAULT (datetime('now'))
		)`,
		`CREATE INDEX IF NOT EXISTS idx_audit_time ON audit_logs(created_at)`,
		`CREATE TABLE IF NOT EXISTS cron_jobs (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			schedule TEXT NOT NULL,
			enabled INTEGER NOT NULL DEFAULT 1,
			last_run_at TEXT,
			last_status TEXT NOT NULL DEFAULT 'idle',
			last_summary TEXT NOT NULL DEFAULT ''
		)`,
		`CREATE TABLE IF NOT EXISTS webhooks (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			name TEXT NOT NULL,
			url TEXT NOT NULL,
			events TEXT NOT NULL,
			secret TEXT NOT NULL DEFAULT '',
			enabled INTEGER NOT NULL DEFAULT 1,
			last_status INTEGER,
			last_triggered_at TEXT,
			created_at TEXT NOT NULL DEFAULT (datetime('now'))
		)`,
		`CREATE TABLE IF NOT EXISTS db_backups (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			filename TEXT NOT NULL,
			size_bytes INTEGER NOT NULL DEFAULT 0,
			reason TEXT NOT NULL DEFAULT 'manual',
			created_at TEXT NOT NULL DEFAULT (datetime('now'))
		)`,
		`CREATE TABLE IF NOT EXISTS kv_cache (
			cache_key TEXT PRIMARY KEY,
			cache_value TEXT NOT NULL,
			expires_at INTEGER NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS drop_mounts (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			name TEXT NOT NULL,
			driver TEXT NOT NULL DEFAULT 'local' CHECK (driver IN ('local','s3','webdav')),
			mount_path TEXT NOT NULL UNIQUE,
			endpoint TEXT NOT NULL DEFAULT '',
			bucket TEXT NOT NULL DEFAULT '',
			region TEXT NOT NULL DEFAULT 'auto',
			access_key TEXT NOT NULL DEFAULT '',
			secret_key TEXT NOT NULL DEFAULT '',
			user_dir_template TEXT NOT NULL DEFAULT '{username}',
			is_default INTEGER NOT NULL DEFAULT 0,
			enabled INTEGER NOT NULL DEFAULT 1,
			max_storage_mb INTEGER NOT NULL DEFAULT 0,
			note TEXT NOT NULL DEFAULT '',
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			updated_at TEXT NOT NULL DEFAULT (datetime('now'))
		)`,
		`CREATE TABLE IF NOT EXISTS drop_items (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			user_id INTEGER NOT NULL DEFAULT 0,
			username TEXT NOT NULL DEFAULT 'guest',
			guest_token_hash TEXT NOT NULL DEFAULT '',
			client_ip TEXT NOT NULL DEFAULT '',
			mount_id INTEGER NOT NULL REFERENCES drop_mounts(id) ON DELETE RESTRICT,
			share_code TEXT NOT NULL UNIQUE,
			pickup_code TEXT NOT NULL DEFAULT '',
			kind TEXT NOT NULL CHECK (kind IN ('text','file')),
			title TEXT NOT NULL DEFAULT '',
			text_format TEXT NOT NULL DEFAULT 'plain' CHECK (text_format IN ('plain','rich_html')),
			text_content TEXT NOT NULL DEFAULT '',
			html_content TEXT NOT NULL DEFAULT '',
			original_filename TEXT NOT NULL DEFAULT '',
			stored_rel_path TEXT NOT NULL DEFAULT '',
			virtual_path TEXT NOT NULL DEFAULT '',
			mime_type TEXT NOT NULL DEFAULT 'text/plain',
			size_bytes INTEGER NOT NULL DEFAULT 0,
			is_public INTEGER NOT NULL DEFAULT 1,
			password_hash TEXT NOT NULL DEFAULT '',
			burn_after_read INTEGER NOT NULL DEFAULT 0,
			max_downloads INTEGER NOT NULL DEFAULT 0,
			download_count INTEGER NOT NULL DEFAULT 0,
			view_count INTEGER NOT NULL DEFAULT 0,
			expires_at TEXT,
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			updated_at TEXT NOT NULL DEFAULT (datetime('now'))
		)`,
		`CREATE INDEX IF NOT EXISTS idx_drop_items_user ON drop_items(user_id, created_at)`,
		`CREATE INDEX IF NOT EXISTS idx_drop_items_share ON drop_items(share_code)`,
		`CREATE INDEX IF NOT EXISTS idx_drop_items_pickup ON drop_items(pickup_code)`,
		`CREATE INDEX IF NOT EXISTS idx_drop_items_expires ON drop_items(expires_at)`,
		`CREATE INDEX IF NOT EXISTS idx_drop_items_mount ON drop_items(mount_id)`,
		`CREATE INDEX IF NOT EXISTS idx_drop_items_guest_token ON drop_items(guest_token_hash, created_at)`,
		`CREATE INDEX IF NOT EXISTS idx_drop_items_ip_created ON drop_items(user_id, client_ip, created_at)`,
		`CREATE TABLE IF NOT EXISTS drop_share_attempts (
			share_code TEXT NOT NULL,
			client_ip TEXT NOT NULL,
			failed_count INTEGER NOT NULL DEFAULT 0,
			locked_until TEXT,
			last_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
			PRIMARY KEY (share_code, client_ip)
		)`,
		`CREATE INDEX IF NOT EXISTS idx_drop_share_attempts_locked ON drop_share_attempts(locked_until)`,
		`CREATE TABLE IF NOT EXISTS drop_upload_sessions (
			upload_id TEXT PRIMARY KEY,
			user_id INTEGER NOT NULL DEFAULT 0,
			username TEXT NOT NULL DEFAULT 'guest',
			guest_token_hash TEXT NOT NULL DEFAULT '',
			client_ip TEXT NOT NULL DEFAULT '',
			mount_id INTEGER NOT NULL REFERENCES drop_mounts(id) ON DELETE CASCADE,
			filename TEXT NOT NULL,
			mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
			total_size INTEGER NOT NULL,
			chunk_size INTEGER NOT NULL,
			total_chunks INTEGER NOT NULL,
			uploaded_chunks_json TEXT NOT NULL DEFAULT '[]',
			title TEXT NOT NULL DEFAULT '',
			is_public INTEGER NOT NULL DEFAULT 1,
			password_hash TEXT NOT NULL DEFAULT '',
			share_code TEXT NOT NULL DEFAULT '',
			expires_in_hours INTEGER,
			burn_after_read INTEGER NOT NULL DEFAULT 0,
			max_downloads INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			expires_at TEXT NOT NULL
		)`,
		`CREATE INDEX IF NOT EXISTS idx_drop_uploads_user ON drop_upload_sessions(user_id, expires_at)`,
		`CREATE INDEX IF NOT EXISTS idx_drop_uploads_guest ON drop_upload_sessions(guest_token_hash, expires_at)`,
		`CREATE TABLE IF NOT EXISTS drop_daily_usage (
			scope_key TEXT NOT NULL,
			day_key TEXT NOT NULL,
			count INTEGER NOT NULL DEFAULT 0,
			updated_at TEXT NOT NULL,
			PRIMARY KEY (scope_key, day_key)
		)`,
		`CREATE INDEX IF NOT EXISTS idx_drop_daily_usage_day ON drop_daily_usage(day_key)`,
	}

	for _, stmt := range stmts {
		if _, err := s.SQL.Exec(stmt); err != nil {
			return fmt.Errorf("sqlite schema init failed: %w", err)
		}
	}

	// Idempotent column upgrades for databases created by earlier schema versions
	colMigrations := []struct {
		table string
		col   string
		def   string
	}{
		{"users", "has_local_password", "INTEGER NOT NULL DEFAULT 1"},
		{"users", "is_active", "INTEGER NOT NULL DEFAULT 1"},
		{"users", "email_verified", "INTEGER NOT NULL DEFAULT 1"},
		{"users", "email_verified_at", "TEXT"},
		{"users", "default_focus_mode", "INTEGER NOT NULL DEFAULT 0"},
		{"users", "theme", "TEXT NOT NULL DEFAULT 'system'"},
		{"users", "locale", "TEXT NOT NULL DEFAULT 'zh-CN'"},
		{"users", "oauth_provider", "TEXT"},
		{"users", "oauth_sub", "TEXT"},
		{"sessions", "device_note", "TEXT NOT NULL DEFAULT ''"},
		{"sessions", "oidc_id_token", "TEXT"},
		{"groups", "alias_name", "TEXT"},
		{"groups", "is_locked", "INTEGER NOT NULL DEFAULT 0"},
		{"bookmarks", "is_locked", "INTEGER NOT NULL DEFAULT 0"},
		{"dashboard_desktops", "is_default", "INTEGER NOT NULL DEFAULT 0"},
		{"dashboard_desktops", "is_locked", "INTEGER NOT NULL DEFAULT 0"},
		{"dashboard_items", "tile_style", "TEXT NOT NULL DEFAULT 'auto'"},
		{"dashboard_items", "open_in_new_tab", "INTEGER NOT NULL DEFAULT 1"},
		{"dashboard_items", "is_locked", "INTEGER NOT NULL DEFAULT 0"},
		{"dashboard_settings", "shortcuts_json", "TEXT NOT NULL DEFAULT ''"},
		{"drop_items", "pickup_code", "TEXT NOT NULL DEFAULT ''"},
		{"drop_items", "burn_after_read", "INTEGER NOT NULL DEFAULT 0"},
		{"drop_items", "guest_token_hash", "TEXT NOT NULL DEFAULT ''"},
		{"drop_items", "client_ip", "TEXT NOT NULL DEFAULT ''"},
		{"drop_upload_sessions", "burn_after_read", "INTEGER NOT NULL DEFAULT 0"},
		{"drop_upload_sessions", "guest_token_hash", "TEXT NOT NULL DEFAULT ''"},
		{"drop_upload_sessions", "client_ip", "TEXT NOT NULL DEFAULT ''"},
	}
	for _, m := range colMigrations {
		if err := s.addSQLiteColumnIfMissing(m.table, m.col, m.def); err != nil {
			return err
		}
	}

	if err := s.migrateSQLiteBookmarksHealthCheck(); err != nil {
		return err
	}
	if err := s.backfillSQLiteEndpoints(); err != nil {
		return err
	}
	if err := s.migrateThemeAndOAuthIdentities(); err != nil {
		return err
	}
	if err := s.ensureDropDefaults(); err != nil {
		return err
	}
	return s.ensureDefaultCrons()
}

func (s *Store) addSQLiteColumnIfMissing(table, col, colDef string) error {
	rows, err := s.SQL.Query(fmt.Sprintf("PRAGMA table_info(%s)", table))
	if err != nil {
		return err
	}
	defer rows.Close()

	found := false
	for rows.Next() {
		var cid int
		var name, ctype string
		var notnull int
		var dflt any
		var pk int
		if err := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err == nil {
			if strings.EqualFold(name, col) {
				found = true
			}
		}
	}
	_ = rows.Close()
	if found {
		return nil
	}
	_, err = s.SQL.Exec(fmt.Sprintf("ALTER TABLE %s ADD COLUMN %s %s", table, col, colDef))
	return err
}

func (s *Store) ensureDefaultCrons() error {
	defaults := [][3]string{
		{"health_probe", "全站链接健康探测", "0 */6 * * *"},
		{"sqlite_backup", "数据库滚动备份", "0 3 * * *"},
		{"audit_cleanup", "审计日志滚动清理", "30 3 * * *"},
		{"quality_auto_score", "内容质量规则评分", "0 4 * * *"},
		{"drop_cleanup", "投递盒子过期文件定时清理", "0 * * * *"},
	}
	for _, d := range defaults {
		var exists int
		err := s.SQL.QueryRow(`SELECT COUNT(*) FROM cron_jobs WHERE id = ?`, d[0]).Scan(&exists)
		if err == nil && exists == 0 {
			_, _ = s.SQL.Exec(
				`INSERT INTO cron_jobs (id, name, schedule, enabled, last_status, last_summary) VALUES (?, ?, ?, 1, 'idle', '')`,
				d[0], d[1], d[2],
			)
		}
	}
	return nil
}

func (s *Store) ensureDropDefaults() error {
	var cnt int
	if err := s.SQL.QueryRow(`SELECT COUNT(*) FROM drop_mounts`).Scan(&cnt); err == nil && cnt == 0 {
		now := time.Now().UTC().Format(time.RFC3339)
		_, err = s.SQL.Exec(
			`INSERT INTO drop_mounts (name, driver, mount_path, endpoint, bucket, region, access_key, secret_key, user_dir_template, is_default, enabled, max_storage_mb, note, created_at, updated_at)
			 VALUES ('默认本地投递仓', 'local', '/drop', '', '', 'local', '', '', '{username}', 1, 1, 2048, '系统自动初始化的本地持久化投递存储挂载点', ?, ?)`,
			now, now,
		)
		if err != nil {
			return fmt.Errorf("seed default drop mount failed: %w", err)
		}
	}
	return nil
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

	// SQLite ignores PRAGMA foreign_keys inside a transaction; pin a single connection and toggle it outside BeginTx.
	ctx := context.Background()
	conn, err := s.SQL.Conn(ctx)
	if err != nil {
		return fmt.Errorf("acquire conn for bookmarks health migration: %w", err)
	}
	defer conn.Close()

	if _, err := conn.ExecContext(ctx, `PRAGMA foreign_keys = OFF`); err != nil {
		return err
	}
	defer func() { _, _ = conn.ExecContext(ctx, `PRAGMA foreign_keys = ON`) }()

	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin bookmarks health migration: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, `CREATE TABLE bookmarks_new (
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
		is_locked INTEGER NOT NULL DEFAULT 0,
		pin_source TEXT NOT NULL DEFAULT 'none',
		rating INTEGER NOT NULL DEFAULT 0,
		rating_source TEXT NOT NULL DEFAULT 'none',
		rating_note TEXT NOT NULL DEFAULT '',
		rated_at TEXT,
		rated_by TEXT,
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
	if _, err := tx.ExecContext(ctx, `INSERT INTO bookmarks_new (
		id, user_id, source_id, title, url, canonical_url, description, icon_url,
		is_public, is_pinned, is_locked, pin_source, rating, rating_source, rating_note, rated_at, rated_by,
		sort_order, health_status, health_code, health_error, last_checked_at, click_count, created_at, updated_at
	) SELECT
		id, user_id, source_id, title, url, canonical_url, description, icon_url,
		is_public, is_pinned, is_locked, pin_source, rating, rating_source, rating_note, rated_at, rated_by,
		sort_order, health_status, health_code, health_error, last_checked_at, click_count, created_at, updated_at
	FROM bookmarks`); err != nil {
		return fmt.Errorf("copy bookmarks to bookmarks_new: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DROP TABLE bookmarks`); err != nil {
		return fmt.Errorf("drop legacy bookmarks: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `ALTER TABLE bookmarks_new RENAME TO bookmarks`); err != nil {
		return fmt.Errorf("rename bookmarks_new: %w", err)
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
		`CREATE TABLE IF NOT EXISTS site_settings (
			` + "`key`" + ` VARCHAR(128) PRIMARY KEY,
			value TEXT NOT NULL
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS users (
			id BIGINT AUTO_INCREMENT PRIMARY KEY,
			username VARCHAR(64) NOT NULL UNIQUE,
			email VARCHAR(255) NOT NULL UNIQUE,
			display_name VARCHAR(128) NOT NULL DEFAULT '',
			password_hash VARCHAR(255) NOT NULL,
			has_local_password TINYINT(1) NOT NULL DEFAULT 1,
			role VARCHAR(24) NOT NULL DEFAULT 'user',
			tier VARCHAR(24) NOT NULL DEFAULT 'free',
			is_active TINYINT(1) NOT NULL DEFAULT 1,
			email_verified TINYINT(1) NOT NULL DEFAULT 1,
			email_verified_at VARCHAR(64) NULL,
			default_scope VARCHAR(16) NOT NULL DEFAULT 'mine',
			search_include_site TINYINT(1) NOT NULL DEFAULT 1,
			homepage_template VARCHAR(32) NOT NULL DEFAULT 'desktop',
			default_focus_mode TINYINT(1) NOT NULL DEFAULT 0,
			theme VARCHAR(16) NOT NULL DEFAULT 'system',
			locale VARCHAR(16) NOT NULL DEFAULT 'zh-CN',
			oauth_provider VARCHAR(64) NULL,
			oauth_sub VARCHAR(255) NULL,
			created_at VARCHAR(64) NOT NULL,
			updated_at VARCHAR(64) NOT NULL
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS email_verification_tokens (
			id BIGINT AUTO_INCREMENT PRIMARY KEY,
			user_id BIGINT NOT NULL,
			email VARCHAR(255) NOT NULL,
			token_hash VARCHAR(128) NOT NULL UNIQUE,
			code_hash VARCHAR(128) NOT NULL,
			expires_at BIGINT NOT NULL,
			consumed_at VARCHAR(64) NULL,
			created_at VARCHAR(64) NOT NULL,
			INDEX idx_email_verify_user (user_id, expires_at),
			INDEX idx_email_verify_email (email, expires_at)
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS password_reset_tokens (
			id BIGINT AUTO_INCREMENT PRIMARY KEY,
			user_id BIGINT NOT NULL,
			email VARCHAR(255) NOT NULL,
			token_hash VARCHAR(128) NOT NULL UNIQUE,
			code_hash VARCHAR(128) NOT NULL,
			expires_at BIGINT NOT NULL,
			consumed_at VARCHAR(64) NULL,
			ip VARCHAR(64) NOT NULL DEFAULT '',
			created_at VARCHAR(64) NOT NULL,
			INDEX idx_pw_reset_user (user_id, expires_at),
			INDEX idx_pw_reset_email (email, expires_at)
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS user_oauth_identities (
			id BIGINT AUTO_INCREMENT PRIMARY KEY,
			user_id BIGINT NOT NULL,
			provider VARCHAR(64) NOT NULL,
			provider_sub VARCHAR(255) NOT NULL,
			email VARCHAR(255) NOT NULL DEFAULT '',
			linked_at VARCHAR(64) NOT NULL,
			UNIQUE KEY uq_provider_sub (provider, provider_sub),
			INDEX idx_user_oauth_identities_user (user_id)
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS sessions (
			token_hash VARCHAR(128) PRIMARY KEY,
			user_id BIGINT NOT NULL,
			expires_at BIGINT NOT NULL,
			remember_device TINYINT(1) NOT NULL DEFAULT 0,
			device_name VARCHAR(128) NOT NULL DEFAULT '',
			device_note VARCHAR(128) NOT NULL DEFAULT '',
			ip VARCHAR(64) NOT NULL DEFAULT '',
			oidc_id_token TEXT NULL,
			last_seen_at VARCHAR(64) NULL,
			created_at VARCHAR(64) NOT NULL
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS api_tokens (
			id BIGINT AUTO_INCREMENT PRIMARY KEY,
			user_id BIGINT NOT NULL,
			name VARCHAR(128) NOT NULL,
			token_prefix VARCHAR(32) NOT NULL,
			token_hash VARCHAR(128) NOT NULL UNIQUE,
			scopes VARCHAR(255) NOT NULL DEFAULT 'personal:read,personal:write,mcp',
			last_used_at VARCHAR(64) NULL,
			expires_at VARCHAR(64) NULL,
			created_at VARCHAR(64) NOT NULL
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS custom_domains (
			id BIGINT AUTO_INCREMENT PRIMARY KEY,
			user_id BIGINT NOT NULL UNIQUE,
			domain VARCHAR(255) NOT NULL UNIQUE,
			verification_token VARCHAR(128) NOT NULL,
			status VARCHAR(24) NOT NULL DEFAULT 'pending',
			verified_at VARCHAR(64) NULL,
			last_checked_at VARCHAR(64) NULL,
			last_error VARCHAR(512) NULL,
			created_at VARCHAR(64) NOT NULL,
			updated_at VARCHAR(64) NOT NULL
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS ` + "`groups`" + ` (
			id BIGINT AUTO_INCREMENT PRIMARY KEY,
			user_id BIGINT NOT NULL DEFAULT 0,
			parent_id BIGINT NULL,
			source_group_id BIGINT NULL,
			name VARCHAR(128) NOT NULL,
			description VARCHAR(512) NOT NULL DEFAULT '',
			icon VARCHAR(64) NOT NULL DEFAULT 'folder',
			sort_order INT NOT NULL DEFAULT 0,
			alias_name VARCHAR(128) NULL,
			is_public TINYINT(1) NOT NULL DEFAULT 1,
			is_locked TINYINT(1) NOT NULL DEFAULT 0,
			created_at VARCHAR(64) NOT NULL,
			updated_at VARCHAR(64) NOT NULL
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS bookmarks (
			id BIGINT AUTO_INCREMENT PRIMARY KEY,
			user_id BIGINT NOT NULL DEFAULT 0,
			source_id BIGINT NULL,
			title VARCHAR(255) NOT NULL,
			url VARCHAR(2048) NOT NULL,
			canonical_url VARCHAR(2048) NOT NULL,
			description TEXT NOT NULL,
			icon_url TEXT NOT NULL,
			is_public TINYINT(1) NOT NULL DEFAULT 1,
			is_pinned TINYINT(1) NOT NULL DEFAULT 0,
			is_locked TINYINT(1) NOT NULL DEFAULT 0,
			pin_source VARCHAR(24) NOT NULL DEFAULT 'none',
			rating INT NOT NULL DEFAULT 0,
			rating_source VARCHAR(24) NOT NULL DEFAULT 'none',
			rating_note VARCHAR(512) NOT NULL DEFAULT '',
			rated_at VARCHAR(64) NULL,
			rated_by VARCHAR(64) NULL,
			sort_order INT NOT NULL DEFAULT 0,
			health_status VARCHAR(24) NOT NULL DEFAULT 'unknown',
			health_code INT NULL,
			health_error VARCHAR(512) NULL,
			last_checked_at VARCHAR(64) NULL,
			click_count INT NOT NULL DEFAULT 0,
			created_at VARCHAR(64) NOT NULL,
			updated_at VARCHAR(64) NOT NULL
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS bookmark_groups (
			bookmark_id BIGINT NOT NULL,
			group_id BIGINT NOT NULL,
			PRIMARY KEY (bookmark_id, group_id)
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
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
			created_at VARCHAR(64) NOT NULL,
			updated_at VARCHAR(64) NOT NULL,
			INDEX idx_bookmark_links_bm (bookmark_id, sort_order, id)
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS dashboard_desktops (
			id BIGINT AUTO_INCREMENT PRIMARY KEY,
			user_id BIGINT NOT NULL,
			name VARCHAR(128) NOT NULL,
			sort_order INT NOT NULL DEFAULT 0,
			is_default TINYINT(1) NOT NULL DEFAULT 0,
			is_locked TINYINT(1) NOT NULL DEFAULT 0,
			created_at VARCHAR(64) NOT NULL,
			updated_at VARCHAR(64) NOT NULL
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS dashboard_items (
			id BIGINT AUTO_INCREMENT PRIMARY KEY,
			desktop_id BIGINT NOT NULL,
			user_id BIGINT NOT NULL,
			bookmark_id BIGINT NULL,
			title VARCHAR(255) NOT NULL,
			url VARCHAR(2048) NOT NULL,
			canonical_url VARCHAR(2048) NOT NULL DEFAULT '',
			subtitle VARCHAR(512) NOT NULL DEFAULT '',
			icon_url TEXT NOT NULL,
			accent_color VARCHAR(32) NOT NULL DEFAULT '',
			tile_style VARCHAR(32) NOT NULL DEFAULT 'auto',
			open_in_new_tab TINYINT(1) NOT NULL DEFAULT 1,
			is_locked TINYINT(1) NOT NULL DEFAULT 0,
			sort_order INT NOT NULL DEFAULT 0,
			created_at VARCHAR(64) NOT NULL,
			updated_at VARCHAR(64) NOT NULL
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS dashboard_item_links (
			id BIGINT AUTO_INCREMENT PRIMARY KEY,
			dashboard_item_id BIGINT NOT NULL,
			url VARCHAR(2048) NOT NULL,
			canonical_url VARCHAR(2048) NOT NULL DEFAULT '',
			label VARCHAR(64) NOT NULL DEFAULT '',
			note VARCHAR(512) NOT NULL DEFAULT '',
			icon VARCHAR(32) NOT NULL DEFAULT 'number',
			is_default TINYINT(1) NOT NULL DEFAULT 0,
			sort_order INT NOT NULL DEFAULT 0,
			created_at VARCHAR(64) NOT NULL,
			updated_at VARCHAR(64) NOT NULL,
			INDEX idx_dashboard_item_links_item (dashboard_item_id, sort_order, id)
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS dashboard_settings (
			user_id BIGINT PRIMARY KEY,
			wallpaper_preset VARCHAR(64) NOT NULL DEFAULT 'system_theme',
			wallpaper_url MEDIUMTEXT NOT NULL,
			wallpaper_dim INT NOT NULL DEFAULT 28,
			wallpaper_blur INT NOT NULL DEFAULT 0,
			card_palette VARCHAR(64) NOT NULL DEFAULT 'auto',
			columns INT NOT NULL DEFAULT 4,
			show_search TINYINT(1) NOT NULL DEFAULT 1,
			show_clock TINYINT(1) NOT NULL DEFAULT 0,
			card_density VARCHAR(32) NOT NULL DEFAULT 'comfortable',
			shortcuts_json VARCHAR(4096) NOT NULL DEFAULT '',
			updated_at VARCHAR(64) NOT NULL
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS click_logs (
			id BIGINT AUTO_INCREMENT PRIMARY KEY,
			bookmark_id BIGINT NOT NULL,
			bookmark_title VARCHAR(255) NOT NULL,
			user_id BIGINT NULL,
			ip VARCHAR(64) NOT NULL DEFAULT '',
			country VARCHAR(64) NOT NULL DEFAULT '',
			region VARCHAR(64) NOT NULL DEFAULT '',
			referrer VARCHAR(255) NOT NULL DEFAULT '',
			user_agent VARCHAR(255) NOT NULL DEFAULT '',
			created_at VARCHAR(64) NOT NULL
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS audit_logs (
			id BIGINT AUTO_INCREMENT PRIMARY KEY,
			actor_id BIGINT NULL,
			actor_username VARCHAR(64) NOT NULL,
			action VARCHAR(64) NOT NULL,
			target_type VARCHAR(64) NOT NULL,
			target_id VARCHAR(64) NOT NULL,
			detail TEXT NOT NULL,
			ip VARCHAR(64) NOT NULL DEFAULT '',
			region VARCHAR(64) NOT NULL DEFAULT '',
			created_at VARCHAR(64) NOT NULL
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS cron_jobs (
			id VARCHAR(64) PRIMARY KEY,
			name VARCHAR(128) NOT NULL,
			schedule VARCHAR(64) NOT NULL,
			enabled TINYINT(1) NOT NULL DEFAULT 1,
			last_run_at VARCHAR(64) NULL,
			last_status VARCHAR(32) NOT NULL DEFAULT 'idle',
			last_summary TEXT NOT NULL
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS webhooks (
			id BIGINT AUTO_INCREMENT PRIMARY KEY,
			name VARCHAR(128) NOT NULL,
			url VARCHAR(1024) NOT NULL,
			events VARCHAR(255) NOT NULL,
			secret VARCHAR(255) NOT NULL DEFAULT '',
			enabled TINYINT(1) NOT NULL DEFAULT 1,
			last_status INT NULL,
			last_triggered_at VARCHAR(64) NULL,
			created_at VARCHAR(64) NOT NULL
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS db_backups (
			id BIGINT AUTO_INCREMENT PRIMARY KEY,
			filename VARCHAR(255) NOT NULL,
			size_bytes BIGINT NOT NULL DEFAULT 0,
			reason VARCHAR(64) NOT NULL DEFAULT 'manual',
			created_at VARCHAR(64) NOT NULL
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS kv_cache (
			cache_key VARCHAR(255) PRIMARY KEY,
			cache_value MEDIUMTEXT NOT NULL,
			expires_at BIGINT NOT NULL
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS drop_mounts (
			id BIGINT AUTO_INCREMENT PRIMARY KEY,
			name VARCHAR(128) NOT NULL,
			driver VARCHAR(24) NOT NULL DEFAULT 'local',
			mount_path VARCHAR(255) NOT NULL UNIQUE,
			endpoint VARCHAR(512) NOT NULL DEFAULT '',
			bucket VARCHAR(128) NOT NULL DEFAULT '',
			region VARCHAR(64) NOT NULL DEFAULT 'auto',
			access_key VARCHAR(255) NOT NULL DEFAULT '',
			secret_key VARCHAR(255) NOT NULL DEFAULT '',
			user_dir_template VARCHAR(128) NOT NULL DEFAULT '{username}',
			is_default TINYINT(1) NOT NULL DEFAULT 0,
			enabled TINYINT(1) NOT NULL DEFAULT 1,
			max_storage_mb INT NOT NULL DEFAULT 0,
			note VARCHAR(512) NOT NULL DEFAULT '',
			created_at VARCHAR(64) NOT NULL,
			updated_at VARCHAR(64) NOT NULL
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS drop_items (
			id BIGINT AUTO_INCREMENT PRIMARY KEY,
			user_id BIGINT NOT NULL DEFAULT 0,
			username VARCHAR(64) NOT NULL DEFAULT 'guest',
			guest_token_hash VARCHAR(128) NOT NULL DEFAULT '',
			client_ip VARCHAR(64) NOT NULL DEFAULT '',
			mount_id BIGINT NOT NULL,
			share_code VARCHAR(64) NOT NULL UNIQUE,
			pickup_code VARCHAR(16) NOT NULL DEFAULT '',
			kind VARCHAR(16) NOT NULL,
			title VARCHAR(255) NOT NULL DEFAULT '',
			text_format VARCHAR(24) NOT NULL DEFAULT 'plain',
			text_content MEDIUMTEXT NOT NULL,
			html_content MEDIUMTEXT NOT NULL,
			original_filename VARCHAR(255) NOT NULL DEFAULT '',
			stored_rel_path VARCHAR(512) NOT NULL DEFAULT '',
			virtual_path VARCHAR(512) NOT NULL DEFAULT '',
			mime_type VARCHAR(128) NOT NULL DEFAULT 'text/plain',
			size_bytes BIGINT NOT NULL DEFAULT 0,
			is_public TINYINT(1) NOT NULL DEFAULT 1,
			password_hash VARCHAR(255) NOT NULL DEFAULT '',
			burn_after_read TINYINT(1) NOT NULL DEFAULT 0,
			max_downloads INT NOT NULL DEFAULT 0,
			download_count INT NOT NULL DEFAULT 0,
			view_count INT NOT NULL DEFAULT 0,
			expires_at VARCHAR(64) NULL,
			created_at VARCHAR(64) NOT NULL,
			updated_at VARCHAR(64) NOT NULL,
			INDEX idx_drop_items_user (user_id, created_at),
			INDEX idx_drop_items_pickup (pickup_code),
			INDEX idx_drop_items_expires (expires_at),
			INDEX idx_drop_items_mount (mount_id),
			INDEX idx_drop_items_guest_token (guest_token_hash, created_at),
			INDEX idx_drop_items_ip_created (user_id, client_ip, created_at)
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS drop_share_attempts (
			share_code VARCHAR(64) NOT NULL,
			client_ip VARCHAR(64) NOT NULL,
			failed_count INT NOT NULL DEFAULT 0,
			locked_until VARCHAR(64) NULL,
			last_attempt_at VARCHAR(64) NOT NULL,
			PRIMARY KEY (share_code, client_ip),
			INDEX idx_drop_share_attempts_locked (locked_until)
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS drop_upload_sessions (
			upload_id VARCHAR(64) PRIMARY KEY,
			user_id BIGINT NOT NULL DEFAULT 0,
			username VARCHAR(64) NOT NULL DEFAULT 'guest',
			guest_token_hash VARCHAR(128) NOT NULL DEFAULT '',
			client_ip VARCHAR(64) NOT NULL DEFAULT '',
			mount_id BIGINT NOT NULL,
			filename VARCHAR(255) NOT NULL,
			mime_type VARCHAR(128) NOT NULL DEFAULT 'application/octet-stream',
			total_size BIGINT NOT NULL,
			chunk_size INT NOT NULL,
			total_chunks INT NOT NULL,
			uploaded_chunks_json TEXT NOT NULL,
			title VARCHAR(255) NOT NULL DEFAULT '',
			is_public TINYINT(1) NOT NULL DEFAULT 1,
			password_hash VARCHAR(255) NOT NULL DEFAULT '',
			share_code VARCHAR(64) NOT NULL DEFAULT '',
			expires_in_hours INT NULL,
			burn_after_read TINYINT(1) NOT NULL DEFAULT 0,
			max_downloads INT NOT NULL DEFAULT 0,
			created_at VARCHAR(64) NOT NULL,
			expires_at VARCHAR(64) NOT NULL,
			INDEX idx_drop_uploads_user (user_id, expires_at),
			INDEX idx_drop_uploads_guest (guest_token_hash, expires_at)
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS drop_daily_usage (
			scope_key VARCHAR(128) NOT NULL,
			day_key VARCHAR(16) NOT NULL,
			count INT NOT NULL DEFAULT 0,
			updated_at VARCHAR(64) NOT NULL,
			PRIMARY KEY (scope_key, day_key),
			INDEX idx_drop_daily_usage_day (day_key)
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
	}
	for _, stmt := range stmts {
		if _, err := s.SQL.Exec(stmt); err != nil {
			return fmt.Errorf("mysql schema init failed: %w", err)
		}
	}
	mysqlCols := []struct {
		table string
		col   string
		def   string
	}{
		{"users", "has_local_password", "TINYINT(1) NOT NULL DEFAULT 1"},
		{"users", "email_verified", "TINYINT(1) NOT NULL DEFAULT 1"},
		{"users", "email_verified_at", "VARCHAR(64) NULL"},
		{"users", "default_focus_mode", "TINYINT(1) NOT NULL DEFAULT 0"},
		{"sessions", "device_note", "VARCHAR(128) NOT NULL DEFAULT ''"},
		{"sessions", "oidc_id_token", "TEXT NULL"},
		{"groups", "is_locked", "TINYINT(1) NOT NULL DEFAULT 0"},
		{"bookmarks", "is_locked", "TINYINT(1) NOT NULL DEFAULT 0"},
		{"dashboard_desktops", "is_locked", "TINYINT(1) NOT NULL DEFAULT 0"},
		{"dashboard_items", "is_locked", "TINYINT(1) NOT NULL DEFAULT 0"},
		{"dashboard_settings", "shortcuts_json", "VARCHAR(4096) NOT NULL DEFAULT ''"},
		{"drop_items", "pickup_code", "VARCHAR(16) NOT NULL DEFAULT ''"},
		{"drop_items", "burn_after_read", "TINYINT(1) NOT NULL DEFAULT 0"},
		{"drop_items", "guest_token_hash", "VARCHAR(128) NOT NULL DEFAULT ''"},
		{"drop_items", "client_ip", "VARCHAR(64) NOT NULL DEFAULT ''"},
		{"drop_upload_sessions", "burn_after_read", "TINYINT(1) NOT NULL DEFAULT 0"},
		{"drop_upload_sessions", "guest_token_hash", "VARCHAR(128) NOT NULL DEFAULT ''"},
		{"drop_upload_sessions", "client_ip", "VARCHAR(64) NOT NULL DEFAULT ''"},
	}
	for _, m := range mysqlCols {
		if err := s.addMySQLColumnIfMissing(m.table, m.col, m.def); err != nil {
			return err
		}
	}
	if err := s.migrateThemeAndOAuthIdentities(); err != nil {
		return err
	}
	if err := s.ensureDropDefaults(); err != nil {
		return err
	}
	return s.ensureDefaultCrons()
}

func (s *Store) migrateThemeAndOAuthIdentities() error {
	// Backfill legacy users.oauth_provider / oauth_sub into user_oauth_identities
	if s.Driver == "mysql" {
		_, _ = s.SQL.Exec(`
			INSERT IGNORE INTO user_oauth_identities (user_id, provider, provider_sub, email, linked_at)
			SELECT id, oauth_provider, oauth_sub, email, updated_at
			FROM users
			WHERE oauth_provider IS NOT NULL AND oauth_provider != ''
			  AND oauth_sub IS NOT NULL AND oauth_sub != ''
		`)
	} else {
		_, _ = s.SQL.Exec(`
			INSERT OR IGNORE INTO user_oauth_identities (user_id, provider, provider_sub, email, linked_at)
			SELECT id, oauth_provider, oauth_sub, email, updated_at
			FROM users
			WHERE oauth_provider IS NOT NULL AND oauth_provider != ''
			  AND oauth_sub IS NOT NULL AND oauth_sub != ''
		`)
	}

	// One-time migration: switch legacy default 'dark' theme to 'system' (follow OS appearance)
	var migrated string
	err := s.SQL.QueryRow("SELECT value FROM site_settings WHERE `key` = 'migrated_default_theme_system'").Scan(&migrated)
	if err != nil || migrated != "true" {
		_, _ = s.SQL.Exec(`UPDATE users SET theme = 'system' WHERE theme = 'dark' OR theme = ''`)
		if s.Driver == "mysql" {
			_, _ = s.SQL.Exec("INSERT INTO site_settings (`key`, value) VALUES ('migrated_default_theme_system', 'true') ON DUPLICATE KEY UPDATE value = 'true'")
		} else {
			_, _ = s.SQL.Exec(`INSERT INTO site_settings (key, value) VALUES ('migrated_default_theme_system', 'true') ON CONFLICT(key) DO UPDATE SET value = 'true'`)
		}
	}
	// One-time migration: clean legacy default site_tagline copy
	var copyMigrated string
	errCopy := s.SQL.QueryRow("SELECT value FROM site_settings WHERE `key` = 'migrated_neutral_tagline_v1'").Scan(&copyMigrated)
	if errCopy != nil || copyMigrated != "true" {
		_, _ = s.SQL.Exec(
			"UPDATE site_settings SET value = '智能多用户导航入口平台' WHERE `key` = 'site_tagline' AND (value = 'Enterprise Navigation Portal' OR value LIKE '%企业%')",
		)
		if s.Driver == "mysql" {
			_, _ = s.SQL.Exec("INSERT INTO site_settings (`key`, value) VALUES ('migrated_neutral_tagline_v1', 'true') ON DUPLICATE KEY UPDATE value = 'true'")
		} else {
			_, _ = s.SQL.Exec(`INSERT INTO site_settings (key, value) VALUES ('migrated_neutral_tagline_v1', 'true') ON CONFLICT(key) DO UPDATE SET value = 'true'`)
		}
	}
	return nil
}

func (s *Store) addMySQLColumnIfMissing(table, col, colDef string) error {
	var cnt int
	err := s.SQL.QueryRow(
		`SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
		table, col,
	).Scan(&cnt)
	if err != nil || cnt > 0 {
		return nil
	}
	_, err = s.SQL.Exec(fmt.Sprintf("ALTER TABLE %s ADD COLUMN %s %s", table, col, colDef))
	return err
}
