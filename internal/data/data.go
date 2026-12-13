// Package data owns the SQL layer. It supports SQLite (pure Go driver, single
// binary friendly) and MySQL with identical query construction.
package data

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"nav/internal/config"
	"nav/internal/model"
	"nav/internal/util"

	"github.com/go-sql-driver/mysql"
	_ "modernc.org/sqlite"
)

type DB struct {
	*sql.DB
	Mode string
	cfg  config.Config
}

func Open(cfg config.Config) (*DB, error) {
	var (
		db  *sql.DB
		err error
	)
	mode := strings.ToLower(cfg.DBMode)
	if mode == "mysql" {
		if cfg.MySQLDSN == "" {
			return nil, errors.New("NAV_MYSQL_DSN is empty")
		}
		db, err = sql.Open("mysql", cfg.MySQLDSN)
		mode = "mysql"
	} else {
		if err := os.MkdirAll(filepath.Dir(cfg.DBPath()), 0o750); err != nil {
			return nil, err
		}
		dsn := fmt.Sprintf("file:%s?_pragma=busy_timeout(10000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)&_pragma=synchronous(NORMAL)", cfg.DBPath())
		db, err = sql.Open("sqlite", dsn)
		mode = "sqlite"
	}
	if err != nil {
		return nil, err
	}
	if mode == "sqlite" {
		// One writer connection prevents SQLITE_BUSY spikes; WAL keeps readers fast.
		db.SetMaxOpenConns(1)
		db.SetMaxIdleConns(1)
	} else {
		db.SetMaxOpenConns(24)
		db.SetMaxIdleConns(8)
		db.SetConnMaxLifetime(30 * time.Minute)
	}
	d := &DB{DB: db, Mode: mode, cfg: cfg}
	if err := d.Migrate(); err != nil {
		db.Close()
		return nil, err
	}
	return d, nil
}

const sqliteSchema = `
CREATE TABLE IF NOT EXISTS settings (key VARCHAR(512) PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY AUTOINCREMENT, username VARCHAR(128) NOT NULL UNIQUE,
 email VARCHAR(256) NOT NULL UNIQUE, password_hash VARCHAR(512) NOT NULL DEFAULT '',
 role VARCHAR(32) NOT NULL DEFAULT 'user', level VARCHAR(32) NOT NULL DEFAULT 'free',
 status VARCHAR(32) NOT NULL DEFAULT 'active', template VARCHAR(64) NOT NULL DEFAULT 'grid',
 locale VARCHAR(32) NOT NULL DEFAULT 'zh-CN', theme VARCHAR(32) NOT NULL DEFAULT 'system',
 default_scope VARCHAR(16) NOT NULL DEFAULT 'mine', search_include_site INTEGER NOT NULL DEFAULT 1,
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS groups (
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL DEFAULT 0,
 name VARCHAR(256) NOT NULL, parent_id INTEGER NOT NULL DEFAULT 0, sort INTEGER NOT NULL DEFAULT 0,
 icon VARCHAR(512) NOT NULL DEFAULT '', source_group_id INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_groups_owner ON groups(user_id, parent_id, sort);
CREATE INDEX IF NOT EXISTS idx_groups_source ON groups(source_group_id);
CREATE TABLE IF NOT EXISTS bookmarks (
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL DEFAULT 0,
 url VARCHAR(4096) NOT NULL, title VARCHAR(512) NOT NULL DEFAULT '',
 description VARCHAR(4096) NOT NULL DEFAULT '', icon_url VARCHAR(4096) NOT NULL DEFAULT '',
 icon_mime VARCHAR(128) NOT NULL DEFAULT '', icon BLOB,
 is_public INTEGER NOT NULL DEFAULT 1, click_count INTEGER NOT NULL DEFAULT 0,
 rating INTEGER NOT NULL DEFAULT 0, pinned INTEGER NOT NULL DEFAULT 0, rating_manual INTEGER NOT NULL DEFAULT 0,
 last_status INTEGER NOT NULL DEFAULT 0, last_error VARCHAR(2048) NOT NULL DEFAULT '',
 last_checked_at INTEGER NOT NULL DEFAULT 0, metadata VARCHAR(8192) NOT NULL DEFAULT '{}',
 source_id INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_bookmarks_owner ON bookmarks(user_id, is_public);
CREATE INDEX IF NOT EXISTS idx_bookmarks_source ON bookmarks(source_id);
CREATE TABLE IF NOT EXISTS bookmark_groups (
 bookmark_id INTEGER NOT NULL, group_id INTEGER NOT NULL, PRIMARY KEY (bookmark_id, group_id));
CREATE INDEX IF NOT EXISTS idx_bg_group ON bookmark_groups(group_id);
CREATE TABLE IF NOT EXISTS clicks (
 id INTEGER PRIMARY KEY AUTOINCREMENT, bookmark_id INTEGER NOT NULL, user_id INTEGER NOT NULL DEFAULT 0,
 ip VARCHAR(128) NOT NULL DEFAULT '', country VARCHAR(128) NOT NULL DEFAULT '',
 region VARCHAR(128) NOT NULL DEFAULT '', city VARCHAR(128) NOT NULL DEFAULT '',
 referer VARCHAR(2048) NOT NULL DEFAULT '', ua VARCHAR(1024) NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_clicks_time ON clicks(created_at);
CREATE INDEX IF NOT EXISTS idx_clicks_bookmark ON clicks(bookmark_id);
CREATE TABLE IF NOT EXISTS audit_logs (
 id INTEGER PRIMARY KEY AUTOINCREMENT, actor VARCHAR(128) NOT NULL DEFAULT '',
 action VARCHAR(128) NOT NULL, target VARCHAR(512) NOT NULL DEFAULT '',
 detail VARCHAR(8192) NOT NULL DEFAULT '{}', ip VARCHAR(128) NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_audit_time ON audit_logs(created_at);
CREATE TABLE IF NOT EXISTS sessions (
 id VARCHAR(128) PRIMARY KEY, user_id INTEGER NOT NULL, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(expires_at);
CREATE TABLE IF NOT EXISTS oauth_accounts (
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, provider VARCHAR(64) NOT NULL,
 subject VARCHAR(512) NOT NULL, created_at INTEGER NOT NULL, UNIQUE(provider, subject));
CREATE TABLE IF NOT EXISTS user_oauth_identities (
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, provider VARCHAR(64) NOT NULL,
 provider_sub VARCHAR(512) NOT NULL, email VARCHAR(256) NOT NULL DEFAULT '', linked_at INTEGER NOT NULL,
 UNIQUE(provider, provider_sub));
CREATE INDEX IF NOT EXISTS idx_oauth_identities_user ON user_oauth_identities(user_id);
CREATE TABLE IF NOT EXISTS oauth_codes (
 code VARCHAR(256) PRIMARY KEY, client_id VARCHAR(256) NOT NULL, user_id INTEGER NOT NULL,
 redirect_uri VARCHAR(4096) NOT NULL, scope VARCHAR(1024) NOT NULL DEFAULT '',
 challenge VARCHAR(256) NOT NULL DEFAULT '', expires_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS oidc_clients (
 id VARCHAR(256) PRIMARY KEY, secret VARCHAR(512) NOT NULL DEFAULT '', name VARCHAR(256) NOT NULL DEFAULT '',
 redirect_uris VARCHAR(8192) NOT NULL DEFAULT '[]', grant_types VARCHAR(512) NOT NULL DEFAULT 'authorization_code',
 is_public INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS api_tokens (
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, name VARCHAR(256) NOT NULL,
 token_hash VARCHAR(256) NOT NULL UNIQUE, scopes VARCHAR(1024) NOT NULL DEFAULT 'read', created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS tasks (
 id INTEGER PRIMARY KEY AUTOINCREMENT, name VARCHAR(256) NOT NULL, kind VARCHAR(128) NOT NULL UNIQUE,
 cron VARCHAR(128) NOT NULL DEFAULT '0 */6 * * *', enabled INTEGER NOT NULL DEFAULT 1,
 last_run_at INTEGER NOT NULL DEFAULT 0, next_run_at INTEGER NOT NULL DEFAULT 0,
 payload VARCHAR(8192) NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS task_runs (
 id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INTEGER NOT NULL, started_at INTEGER NOT NULL,
 finished_at INTEGER NOT NULL DEFAULT 0, status VARCHAR(32) NOT NULL DEFAULT 'running', detail VARCHAR(8192) NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS idx_runs_task ON task_runs(task_id);
CREATE TABLE IF NOT EXISTS cache_store (key VARCHAR(512) PRIMARY KEY, value BLOB NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS import_jobs (
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, kind VARCHAR(64) NOT NULL,
 total INTEGER NOT NULL DEFAULT 0, imported INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0,
 status VARCHAR(32) NOT NULL DEFAULT 'running', created_at INTEGER NOT NULL);
`

func mysqlSchema(s string) string {
	r := strings.NewReplacer(
		"INTEGER PRIMARY KEY AUTOINCREMENT", "BIGINT PRIMARY KEY AUTO_INCREMENT",
		"CREATE INDEX IF NOT EXISTS", "CREATE INDEX",
		"INTEGER NOT NULL", "BIGINT NOT NULL",
		"INTEGER NOT NULL DEFAULT", "BIGINT NOT NULL DEFAULT",
		"INTEGER DEFAULT", "BIGINT DEFAULT",
		"INTEGER,", "BIGINT,",
		"INTEGER)", "BIGINT)",
		"INTEGER NOT NULL,", "BIGINT NOT NULL,",
	)
	return r.Replace(s)
}

func (d *DB) Migrate() error {
	schema := sqliteSchema
	if d.Mode == "mysql" {
		schema = mysqlSchema(sqliteSchema)
	}
	// Partition the schema: CREATE INDEX statements are deferred until after
	// the legacy-column upgrades, because idx_groups_source / idx_bookmarks_source
	// reference columns that are added by the ALTERs below on databases created
	// before linked bookmarks / group mounting. On a fresh database the columns
	// already come from CREATE TABLE, so the ALTERs are ignored as duplicates and
	// the indexes build fine either way.
	var plain, indexes []string
	for _, stmt := range strings.Split(schema, ";") {
		stmt = strings.TrimSpace(stmt)
		if stmt == "" {
			continue
		}
		if strings.HasPrefix(strings.ToUpper(stmt), "CREATE INDEX") {
			indexes = append(indexes, stmt)
			continue
		}
		plain = append(plain, stmt)
	}
	exec := func(stmts []string) error {
		for _, stmt := range stmts {
			if _, err := d.Exec(stmt); err != nil {
				if d.Mode == "mysql" && (strings.Contains(err.Error(), "Duplicate key name") || strings.Contains(err.Error(), "already exists")) {
					continue
				}
				return fmt.Errorf("migrate %q: %w", stmt[:min(len(stmt), 60)], err)
			}
		}
		return nil
	}
	if err := exec(plain); err != nil {
		return err
	}
	if err := d.ensureUserPreferenceColumns(); err != nil {
		return err
	}
	if err := d.ensureMountColumns(); err != nil {
		return err
	}
	if err := d.ensureRatingColumns(); err != nil {
		return err
	}
	if err := exec(indexes); err != nil {
		return err
	}
	// Backfill the stricter identity table from the legacy adapter table.
	// Row-by-row keeps the statement portable between SQLite and MySQL.
	rows, err := d.Query("SELECT user_id,provider,subject FROM oauth_accounts")
	if err == nil {
		type legacy struct {
			uid               int64
			provider, subject string
		}
		var pending []legacy
		for rows.Next() {
			var v legacy
			if rows.Scan(&v.uid, &v.provider, &v.subject) == nil {
				pending = append(pending, v)
			}
		}
		_ = rows.Close()
		for _, v := range pending {
			_ = d.LinkIdentity(v.uid, v.provider, v.subject, "")
		}
	}
	return nil
}

// ensureUserPreferenceColumns upgrades databases created before per-user home
// preferences existed. Fresh installs already have the columns via CREATE TABLE,
// so the ALTER is best-effort: both SQLite ("duplicate column name: x") and
// MySQL ("Duplicate column name 'x'") report an existing column this way.
func (d *DB) ensureUserPreferenceColumns() error {
	for _, stmt := range []string{
		"ALTER TABLE users ADD COLUMN default_scope VARCHAR(16) NOT NULL DEFAULT 'mine'",
		"ALTER TABLE users ADD COLUMN search_include_site INTEGER NOT NULL DEFAULT 1",
	} {
		if _, err := d.Exec(stmt); err != nil {
			msg := strings.ToLower(err.Error())
			if !strings.Contains(msg, "duplicate column") && !strings.Contains(msg, "already exists") {
				return fmt.Errorf("user preference migration %q: %w", stmt, err)
			}
		}
	}
	return nil
}

// ensureMountColumns upgrades databases created before linked bookmarks and
// group mounting existed. Fresh installs already carry the columns via
// CREATE TABLE, so the ALTER is best-effort: both SQLite and MySQL report an
// existing column in a way we can ignore.
func (d *DB) ensureMountColumns() error {
	for _, stmt := range []string{
		"ALTER TABLE groups ADD COLUMN source_group_id INTEGER NOT NULL DEFAULT 0",
		"ALTER TABLE bookmarks ADD COLUMN source_id INTEGER NOT NULL DEFAULT 0",
	} {
		if _, err := d.Exec(stmt); err != nil {
			msg := strings.ToLower(err.Error())
			if !strings.Contains(msg, "duplicate column") && !strings.Contains(msg, "already exists") {
				return fmt.Errorf("mount migration %q: %w", stmt, err)
			}
		}
	}
	return nil
}

// ensureRatingColumns upgrades databases created before the rating / pinning
// feature existed. Fresh installs already carry the columns via CREATE TABLE,
// so the ALTERs are best-effort: both SQLite and MySQL report an existing
// column in a way we can ignore.
func (d *DB) ensureRatingColumns() error {
	for _, stmt := range []string{
		"ALTER TABLE bookmarks ADD COLUMN rating INTEGER NOT NULL DEFAULT 0",
		"ALTER TABLE bookmarks ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0",
		"ALTER TABLE bookmarks ADD COLUMN rating_manual INTEGER NOT NULL DEFAULT 0",
	} {
		if _, err := d.Exec(stmt); err != nil {
			msg := strings.ToLower(err.Error())
			if !strings.Contains(msg, "duplicate column") && !strings.Contains(msg, "already exists") {
				return fmt.Errorf("rating migration %q: %w", stmt, err)
			}
		}
	}
	return nil
}

func min(a, b int) int {
	if a < b {
		return a
	}
	return b
}

// ---------- settings ----------

func (d *DB) Setting(key string) string {
	var v string
	if err := d.QueryRow("SELECT value FROM settings WHERE key=?", key).Scan(&v); err != nil {
		return ""
	}
	return v
}

// upsert keeps one statement portable across SQLite and MySQL 8.
func (d *DB) upsert(table, conflictCols, insertCols string, args []any, sqliteUpdates, mysqlUpdates string) error {
	placeholder := strings.TrimSuffix(strings.Repeat("?,", len(strings.Split(insertCols, ","))), ",")
	q := fmt.Sprintf("INSERT INTO %s(%s) VALUES(%s) ", table, insertCols, placeholder)
	if d.Mode == "mysql" {
		q += "ON DUPLICATE KEY UPDATE " + mysqlUpdates
	} else {
		q += "ON CONFLICT(" + conflictCols + ") DO UPDATE SET " + sqliteUpdates
	}
	_, err := d.Exec(q, args...)
	return err
}

func (d *DB) SetSetting(key, value string) error {
	return d.upsert("settings", "key", "key,value", []any{key, value},
		"value=excluded.value", "value=VALUES(value)")
}

func (d *DB) Settings() model.Settings {
	s := model.Settings{
		Installed:         d.Setting("installed") == "1",
		Issuer:            d.Setting("issuer"),
		SiteName:          d.Setting("site_name"),
		DBMode:            d.Setting("db_mode"),
		AllowRegister:     d.Setting("allow_register") != "0",
		DefaultPublic:     d.Setting("default_public") != "0",
		TurnstileSite:     d.Setting("turnstile_site_key"),
		TurnstileSecret:   d.Setting("turnstile_secret"),
		SignatureKey:      d.Setting("signature_key"),
		MaskedIP:          d.Setting("masked_ip") == "1",
		OAuthIssuer:       d.Setting("oauth_issuer"),
		OAuthClientID:     d.Setting("oauth_client_id"),
		OAuthClientSecret: d.Setting("oauth_client_secret"),
		OAuthRedirectURI:  d.Setting("oauth_redirect_uri"),
		OAuthAllowSignup:  d.Setting("oauth_allow_signup") != "0",
	}
	// Link gating: an explicit flag wins. Installs upgraded from a release
	// that had no flag but already stored valid coordinates stay linked, so an
	// upgrade never silently removes a working login method.
	if raw := d.Setting("oauth_enabled"); raw != "" {
		s.OAuthEnabled = raw == "1"
	} else {
		s.OAuthEnabled = s.OAuthIssuer != "" && s.OAuthClientID != ""
	}
	s.Tiers = model.Tiers()
	if raw := d.Setting("tiers"); raw != "" {
		var list []model.Tier
		if json.Unmarshal([]byte(raw), &list) == nil && model.ValidateTiers(list) == nil {
			s.Tiers = list
		}
	}
	if s.SiteName == "" {
		s.SiteName = "Nav"
	}
	return s
}

// ---------- users ----------

const userCols = `id,username,email,role,level,status,template,locale,theme,default_scope,search_include_site,created_at,updated_at,password_hash`

func scanUser(row interface{ Scan(...any) error }) (model.User, error) {
	var u model.User
	var includeSite int
	err := row.Scan(&u.ID, &u.Username, &u.Email, &u.Role, &u.Level, &u.Status,
		&u.Template, &u.Locale, &u.Theme, &u.DefaultScope, &includeSite,
		&u.CreatedAt, &u.UpdatedAt, &u.PasswordHash)
	u.SearchIncludeSite = includeSite != 0
	if u.DefaultScope != "site" {
		u.DefaultScope = "mine" // normalise legacy / empty values
	}
	return u, err
}

func (d *DB) UserByID(id int64) (model.User, error) {
	return scanUser(d.QueryRow("SELECT "+userCols+" FROM users WHERE id=?", id))
}
func (d *DB) UserByUsername(name string) (model.User, error) {
	return scanUser(d.QueryRow("SELECT "+userCols+" FROM users WHERE username=?", name))
}
func (d *DB) UserByEmail(email string) (model.User, error) {
	return scanUser(d.QueryRow("SELECT "+userCols+" FROM users WHERE email=?", email))
}

func (d *DB) CreateUser(u *model.User, passwordHash string) error {
	now := util.Now()
	res, err := d.Exec(`INSERT INTO users(username,email,password_hash,role,level,status,template,locale,theme,created_at,updated_at)
		VALUES(?,?,?,?,?,?,?,?,?,?,?)`, u.Username, u.Email, passwordHash, u.Role, u.Level, u.Status,
		u.Template, u.Locale, u.Theme, now, now)
	if err != nil {
		return err
	}
	u.ID, err = res.LastInsertId()
	u.CreatedAt, u.UpdatedAt = now, now
	return err
}

func (d *DB) UpdateUser(u *model.User) error {
	u.UpdatedAt = util.Now()
	// Home preferences are intentionally NOT written here: admin user edits
	// must never silently reset another account's personal preferences.
	_, err := d.Exec(`UPDATE users SET email=?,role=?,level=?,status=?,template=?,locale=?,theme=?,updated_at=? WHERE id=?`,
		u.Email, u.Role, u.Level, u.Status, u.Template, u.Locale, u.Theme, u.UpdatedAt, u.ID)
	return err
}

// UpdatePreferences is the only writer for per-user home preferences and is
// reachable exclusively from PUT /api/me (the signed-in account itself).
func (d *DB) UpdatePreferences(id int64, scope string, includeSite bool) error {
	if scope != "site" {
		scope = "mine"
	}
	include := 0
	if includeSite {
		include = 1
	}
	_, err := d.Exec(`UPDATE users SET default_scope=?,search_include_site=?,updated_at=? WHERE id=?`,
		scope, include, util.Now(), id)
	return err
}

func (d *DB) SetPassword(id int64, hash string) error {
	_, err := d.Exec("UPDATE users SET password_hash=?,updated_at=? WHERE id=?", hash, util.Now(), id)
	return err
}

func (d *DB) AllUsers() (map[int64]model.User, error) {
	rows, err := d.Query("SELECT " + userCols + " FROM users")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]model.User{}
	for rows.Next() {
		u, err := scanUser(rows)
		if err != nil {
			return nil, err
		}
		out[u.ID] = u
	}
	return out, rows.Err()
}

func (d *DB) ListUsers() ([]model.User, error) {
	rows, err := d.Query("SELECT " + userCols + " FROM users ORDER BY id")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.User{}
	for rows.Next() {
		u, err := scanUser(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

func (d *DB) CountUsers(level string) (int, error) {
	var n int
	err := d.QueryRow("SELECT COUNT(*) FROM users WHERE level=?", level).Scan(&n)
	return n, err
}

// Usage returns the per-account consumption used for tier enforcement and for
// the admin user table. Public site content (user_id = 0) is deliberately
// excluded: it is staff-managed and must not eat a user's personal quota.
func (d *DB) Usage(userID int64) (model.Usage, error) {
	var u model.Usage
	err := d.QueryRow(`SELECT
		(SELECT COUNT(*) FROM bookmarks WHERE user_id=?),
		(SELECT COUNT(*) FROM groups WHERE user_id=?),
		(SELECT COUNT(*) FROM api_tokens WHERE user_id=?)`,
		userID, userID, userID).Scan(&u.Bookmarks, &u.Groups, &u.Tokens)
	return u, err
}

// AdminUpdateUser writes only the fields an administrator may change. Personal
// preferences (template/locale/theme/default_scope) are intentionally excluded:
// editing a user in the console must never reset that account's home page.
func (d *DB) AdminUpdateUser(id int64, email, role, level, status string) error {
	_, err := d.Exec(`UPDATE users SET email=?,role=?,level=?,status=?,updated_at=? WHERE id=?`,
		email, role, level, status, util.Now(), id)
	return err
}

// DeleteUser removes an account and everything it owns in one transaction.
// Audit rows are kept on purpose: they are the security trail and must outlive
// the account they mention.
func (d *DB) DeleteUser(id int64) error {
	tx, err := d.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	stmts := []string{
		`DELETE FROM bookmark_groups WHERE bookmark_id IN (SELECT id FROM bookmarks WHERE user_id=?)`,
		`DELETE FROM clicks WHERE bookmark_id IN (SELECT id FROM bookmarks WHERE user_id=?)`,
		`DELETE FROM bookmarks WHERE user_id=?`,
		`DELETE FROM groups WHERE user_id=?`,
		`DELETE FROM api_tokens WHERE user_id=?`,
		`DELETE FROM sessions WHERE user_id=?`,
		`DELETE FROM oauth_accounts WHERE user_id=?`,
		`DELETE FROM user_oauth_identities WHERE user_id=?`,
		`DELETE FROM users WHERE id=?`,
	}
	for _, q := range stmts {
		if _, err := tx.Exec(q, id); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// ---------- groups ----------

func scanGroup(row interface{ Scan(...any) error }) (model.Group, error) {
	var g model.Group
	err := row.Scan(&g.ID, &g.UserID, &g.Name, &g.ParentID, &g.Sort, &g.Icon, &g.SourceGroupID, &g.CreatedAt)
	return g, err
}

// QueryGroupByID returns a single group by id regardless of owner.
func (d *DB) QueryGroupByID(id int64) (model.Group, error) {
	return scanGroup(d.QueryRow("SELECT id,user_id,name,parent_id,sort,icon,source_group_id,created_at FROM groups WHERE id=?", id))
}

func (d *DB) ListGroups(userID int64) ([]model.Group, error) {
	rows, err := d.Query("SELECT id,user_id,name,parent_id,sort,icon,source_group_id,created_at FROM groups WHERE user_id=? ORDER BY sort,id", userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.Group{}
	for rows.Next() {
		g, err := scanGroup(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

// AllGroups loads every group (all owners) for projection and cycle checks.
func (d *DB) AllGroups() (map[int64]model.Group, error) {
	rows, err := d.Query("SELECT id,user_id,name,parent_id,sort,icon,source_group_id,created_at FROM groups")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]model.Group{}
	for rows.Next() {
		g, err := scanGroup(rows)
		if err != nil {
			return nil, err
		}
		out[g.ID] = g
	}
	return out, rows.Err()
}

// AllBookmarks loads every bookmark (all owners) for projection and symlink
// resolution. It is intentionally a full scan: nav collections are small and
// this keeps the overlay logic a single, auditable pass.
func (d *DB) AllBookmarks() (map[int64]model.Bookmark, error) {
	rows, err := d.Query("SELECT " + bookmarkCols + " FROM bookmarks")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []model.Bookmark{}
	for rows.Next() {
		b, err := scanBookmark(rows)
		if err != nil {
			return nil, err
		}
		list = append(list, b)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	// Group membership lives in the bookmark_groups junction, not the
	// bookmarks row; attach it so the projection can index items by group.
	if list, err = d.attachGroups(list); err != nil {
		return nil, err
	}
	out := map[int64]model.Bookmark{}
	for _, b := range list {
		out[b.ID] = b
	}
	return out, nil
}

func (d *DB) CreateGroup(g *model.Group) error {
	if g.UserID == 0 {
		g.UserID = model.ScopeSite
	}
	now := util.Now()
	res, err := d.Exec(`INSERT INTO groups(user_id,name,parent_id,sort,icon,source_group_id,created_at) VALUES(?,?,?,?,?,?,?)`,
		g.UserID, g.Name, g.ParentID, g.Sort, g.Icon, g.SourceGroupID, now)
	if err != nil {
		return err
	}
	g.ID, err = res.LastInsertId()
	g.CreatedAt = now
	return err
}

func (d *DB) UpdateGroup(g *model.Group) error {
	_, err := d.Exec("UPDATE groups SET name=?,parent_id=?,sort=?,icon=?,source_group_id=? WHERE id=? AND user_id=?",
		g.Name, g.ParentID, g.Sort, g.Icon, g.SourceGroupID, g.ID, g.UserID)
	return err
}

func (d *DB) DeleteGroup(id, userID int64) error {
	_, err := d.Exec("DELETE FROM groups WHERE id=? AND user_id=?", id, userID)
	if err != nil {
		return err
	}
	_, err = d.Exec("DELETE FROM bookmark_groups WHERE group_id=?", id)
	_, _ = d.Exec("UPDATE groups SET parent_id=0 WHERE parent_id=?", id)
	return err
}

// ---------- bookmarks ----------

func scanBookmark(row interface{ Scan(...any) error }) (model.Bookmark, error) {
	var b model.Bookmark
	var icon []byte
	var pub, pinned, ratingManual int
	err := row.Scan(&b.ID, &b.UserID, &b.URL, &b.Title, &b.Description, &b.IconURL,
		&b.IconMIME, &icon, &pub, &b.ClickCount, &b.Rating, &pinned, &ratingManual,
		&b.LastStatus, &b.LastError,
		&b.LastChecked, &b.Metadata, &b.SourceID, &b.CreatedAt, &b.UpdatedAt)
	b.IsPublic = pub == 1
	b.Pinned = pinned == 1
	b.RatingManual = ratingManual == 1
	return b, err
}

const bookmarkCols = `id,user_id,url,title,description,icon_url,icon_mime,icon,is_public,click_count,rating,pinned,rating_manual,last_status,last_error,last_checked_at,metadata,source_id,created_at,updated_at`

func (d *DB) BookmarkByID(id int64) (model.Bookmark, error) {
	return scanBookmark(d.QueryRow("SELECT "+bookmarkCols+" FROM bookmarks WHERE id=?", id))
}

// ListBookmarks returns site navigation (userID=0) plus the user's own items
// when includeSite is true. onlyPublic restricts to public personal items.
func (d *DB) ListBookmarks(userID int64, onlyPublic bool) ([]model.Bookmark, error) {
	q := "SELECT " + bookmarkCols + " FROM bookmarks WHERE user_id=0 OR user_id=?"
	args := []any{userID}
	if onlyPublic {
		q += " AND (user_id=0 OR is_public=1)"
	}
	q += " ORDER BY user_id DESC, id DESC"
	rows, err := d.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.Bookmark{}
	for rows.Next() {
		b, err := scanBookmark(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return d.attachGroups(out)
}

// ListSitePublicBookmarks powers the anonymous home page. It deliberately
// excludes private site entries and never touches user-owned rows, so a
// visitor without a session cannot enumerate anyone's favourites.
func (d *DB) ListSitePublicBookmarks() ([]model.Bookmark, error) {
	rows, err := d.Query("SELECT " + bookmarkCols + " FROM bookmarks WHERE user_id=0 AND is_public=1 ORDER BY id DESC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.Bookmark{}
	for rows.Next() {
		b, err := scanBookmark(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return d.attachGroups(out)
}

// ListPublicUserBookmarks powers /:username for anonymous visitors.
func (d *DB) ListPublicUserBookmarks(userID int64) ([]model.Bookmark, error) {
	rows, err := d.Query("SELECT "+bookmarkCols+" FROM bookmarks WHERE user_id=? AND is_public=1 ORDER BY id DESC", userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.Bookmark{}
	for rows.Next() {
		b, err := scanBookmark(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	return d.attachGroups(out)
}

func (d *DB) ListUserBookmarks(userID int64) ([]model.Bookmark, error) {
	rows, err := d.Query("SELECT "+bookmarkCols+" FROM bookmarks WHERE user_id=? ORDER BY id DESC", userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.Bookmark{}
	for rows.Next() {
		b, err := scanBookmark(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	return d.attachGroups(out)
}

func (d *DB) attachGroups(items []model.Bookmark) ([]model.Bookmark, error) {
	if len(items) == 0 {
		return items, nil
	}
	rows, err := d.Query("SELECT bookmark_id,group_id FROM bookmark_groups")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	m := map[int64][]int64{}
	for rows.Next() {
		var b, g int64
		if err := rows.Scan(&b, &g); err != nil {
			return nil, err
		}
		m[b] = append(m[b], g)
	}
	for i := range items {
		items[i].GroupIDs = m[items[i].ID]
	}
	return items, nil
}

func (d *DB) CreateBookmark(b *model.Bookmark) error {
	now := util.Now()
	pub := 0
	if b.IsPublic {
		pub = 1
	}
	pinned, rmanual := 0, 0
	if b.Pinned {
		pinned = 1
	}
	if b.RatingManual {
		rmanual = 1
	}
	res, err := d.Exec(`INSERT INTO bookmarks(user_id,url,title,description,icon_url,icon_mime,icon,is_public,
		metadata,source_id,rating,pinned,rating_manual,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		b.UserID, b.URL, b.Title, b.Description, b.IconURL, b.IconMIME, b.Icon, pub, b.Metadata, b.Source(),
		b.Rating, pinned, rmanual, now, now)
	if err != nil {
		return err
	}
	b.ID, err = res.LastInsertId()
	b.CreatedAt, b.UpdatedAt = now, now
	if err == nil {
		err = d.SetBookmarkGroups(b.ID, b.GroupIDs)
	}
	return err
}

func (d *DB) UpdateBookmark(b *model.Bookmark) error {
	pub := 0
	if b.IsPublic {
		pub = 1
	}
	_, err := d.Exec(`UPDATE bookmarks SET url=?,title=?,description=?,icon_url=?,icon_mime=?,icon=?,
		is_public=?,metadata=?,updated_at=? WHERE id=?`,
		b.URL, b.Title, b.Description, b.IconURL, b.IconMIME, b.Icon, pub, b.Metadata, util.Now(), b.ID)
	if err != nil {
		return err
	}
	// source_id is a pointer so a client can explicitly detach (set 0) without
	// clobbering it on a plain metadata edit (left nil).
	if b.SourceID != nil {
		if _, err := d.Exec("UPDATE bookmarks SET source_id=? WHERE id=?", *b.SourceID, b.ID); err != nil {
			return err
		}
	}
	// Rating / pinning follow the same pointer pattern: a nil pointer means
	// "not sent, keep the stored value". Setting a rating always marks it as
	// manual so the automatic rating job leaves curated values alone.
	// RatingAutoSet hands the rating back to the automatic job and recomputes
	// it immediately from the current health / popularity / freshness.
	if b.RatingSet != nil || b.PinnedSet != nil || b.RatingAutoSet != nil {
		rating, rmanual, pinned := b.Rating, 0, 0
		if b.RatingManual {
			rmanual = 1
		}
		if b.RatingSet != nil {
			rating, rmanual = *b.RatingSet, 1
		} else if b.RatingAutoSet != nil && *b.RatingAutoSet {
			rating, rmanual = model.ComputeRating(b.LastStatus, b.ClickCount, b.LastChecked, util.Now()), 0
		}
		if b.PinnedSet != nil {
			if *b.PinnedSet {
				pinned = 1
			}
		} else {
			if b.Pinned {
				pinned = 1
			}
		}
		if _, err := d.Exec("UPDATE bookmarks SET rating=?, rating_manual=?, pinned=? WHERE id=?",
			rating, rmanual, pinned, b.ID); err != nil {
			return err
		}
	}
	if b.GroupIDs != nil {
		return d.SetBookmarkGroups(b.ID, b.GroupIDs)
	}
	return nil
}

func (d *DB) SetBookmarkGroups(bookmarkID int64, groupIDs []int64) error {
	if _, err := d.Exec("DELETE FROM bookmark_groups WHERE bookmark_id=?", bookmarkID); err != nil {
		return err
	}
	verb := "INSERT OR IGNORE"
	if d.Mode == "mysql" {
		verb = "INSERT IGNORE"
	}
	for _, g := range groupIDs {
		if _, err := d.Exec(verb+" INTO bookmark_groups(bookmark_id,group_id) VALUES(?,?)", bookmarkID, g); err != nil {
			return err
		}
	}
	return nil
}

func (d *DB) DeleteBookmark(id, userID int64) error {
	_, err := d.Exec("DELETE FROM bookmarks WHERE id=? AND user_id=?", id, userID)
	if err != nil {
		return err
	}
	_, err = d.Exec("DELETE FROM bookmark_groups WHERE bookmark_id=?", id)
	return err
}

// MaterializeSymlinksOf copies every live symlink that points at sourceID over
// with the source's stored fields and clears its source_id, so deleting a
// canonical entry never silently drops the items other users linked to it.
func (d *DB) MaterializeSymlinksOf(sourceID int64) error {
	src, err := d.BookmarkByID(sourceID)
	if err != nil {
		return err
	}
	rows, err := d.Query("SELECT id FROM bookmarks WHERE source_id=?", sourceID)
	if err != nil {
		return err
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if rows.Scan(&id) == nil {
			ids = append(ids, id)
		}
	}
	rows.Close()
	for _, id := range ids {
		if _, err := d.Exec(`UPDATE bookmarks SET url=?,title=?,description=?,icon_url=?,icon_mime=?,
			last_status=?,last_error=?,last_checked_at=?,source_id=0,updated_at=? WHERE id=?`,
			src.URL, src.Title, src.Description, src.IconURL, src.IconMIME,
			src.LastStatus, src.LastError, src.LastChecked, util.Now(), id); err != nil {
			return err
		}
	}
	return nil
}

func (d *DB) UpdateProbe(id int64, status int, errText string, when int64) error {
	_, err := d.Exec("UPDATE bookmarks SET last_status=?,last_error=?,last_checked_at=? WHERE id=?", status, errText, when, id)
	return err
}

func (d *DB) UpdateIcon(id int64, data []byte, mime, iconURL string) error {
	_, err := d.Exec("UPDATE bookmarks SET icon=?,icon_mime=?,icon_url=?,updated_at=? WHERE id=?", data, mime, iconURL, util.Now(), id)
	return err
}

func (d *DB) RecordClick(c *model.Click) error {
	_, err := d.Exec(`INSERT INTO clicks(bookmark_id,user_id,ip,country,region,city,referer,ua,created_at)
		VALUES(?,?,?,?,?,?,?,?,?)`, c.BookmarkID, c.UserID, c.IP, c.Country, c.Region, c.City, c.Referer, c.UA, c.CreatedAt)
	if err != nil {
		return err
	}
	_, err = d.Exec("UPDATE bookmarks SET click_count=click_count+1 WHERE id=?", c.BookmarkID)
	return err
}

// ---------- audit ----------

func (d *DB) Audit(actor, action, target, detail, ip string) error {
	_, err := d.Exec(`INSERT INTO audit_logs(actor,action,target,detail,ip,created_at) VALUES(?,?,?,?,?,?)`,
		actor, action, target, detail, ip, util.Now())
	return err
}

func (d *DB) ListAudit(since int64, limit int) ([]model.Audit, error) {
	rows, err := d.Query(`SELECT id,actor,action,target,detail,ip,created_at FROM audit_logs
		WHERE created_at>=? ORDER BY id DESC LIMIT ?`, since, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.Audit{}
	for rows.Next() {
		var a model.Audit
		if err := rows.Scan(&a.ID, &a.Actor, &a.Action, &a.Target, &a.Detail, &a.IP, &a.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

func (d *DB) ListClicks(since int64, limit int, bookmarkID int64) ([]model.Click, error) {
	q := `SELECT id,bookmark_id,user_id,ip,country,region,city,referer,ua,created_at FROM clicks
		WHERE created_at>=?`
	args := []any{since}
	if bookmarkID > 0 {
		q += " AND bookmark_id=?"
		args = append(args, bookmarkID)
	}
	q += " ORDER BY id DESC LIMIT ?"
	args = append(args, limit)
	rows, err := d.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.Click{}
	for rows.Next() {
		var c model.Click
		if err := rows.Scan(&c.ID, &c.BookmarkID, &c.UserID, &c.IP, &c.Country, &c.Region, &c.City, &c.Referer, &c.UA, &c.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func (d *DB) Cleanup(retentionDays int) (map[string]int64, error) {
	cutoff := util.Now() - int64(retentionDays)*86400
	res := map[string]int64{}
	for _, table := range []string{"clicks", "audit_logs", "task_runs", "sessions"} {
		r, err := d.Exec("DELETE FROM "+table+" WHERE created_at<?", cutoff)
		if err != nil {
			if table == "task_runs" || table == "sessions" {
				continue // those tables use different time columns
			}
			return nil, err
		}
		n, _ := r.RowsAffected()
		res[table] = n
	}
	_, _ = d.Exec("DELETE FROM sessions WHERE expires_at<?", cutoff)
	_, _ = d.Exec("DELETE FROM oauth_codes WHERE expires_at<?", cutoff)
	_, _ = d.Exec("DELETE FROM cache_store WHERE expires_at<?", util.Now())
	return res, nil
}

// ---------- sessions ----------

func (d *DB) CreateSession(id string, userID int64, ttl time.Duration) error {
	_, err := d.Exec("INSERT INTO sessions(id,user_id,expires_at,created_at) VALUES(?,?,?,?)",
		id, userID, util.Now()+int64(ttl.Seconds()), util.Now())
	return err
}
func (d *DB) SessionUser(id string) (int64, error) {
	var uid int64
	err := d.QueryRow("SELECT user_id FROM sessions WHERE id=? AND expires_at>?", id, util.Now()).Scan(&uid)
	return uid, err
}
func (d *DB) DeleteSession(id string) error {
	_, err := d.Exec("DELETE FROM sessions WHERE id=?", id)
	return err
}

// DeleteSessionsForUser drops every session of one account. Used when an admin
// disables a user or resets their password: the credential change must take
// effect immediately, not when the 30 day cookie happens to expire.
func (d *DB) DeleteSessionsForUser(userID int64) error {
	_, err := d.Exec("DELETE FROM sessions WHERE user_id=?", userID)
	return err
}

// CountActiveOwners guards the installation anchor: an owner account must not
// be disabled or deleted while it is the only one left, or nobody can recover
// the console.
func (d *DB) CountActiveOwners() (int, error) {
	var n int
	err := d.QueryRow("SELECT COUNT(*) FROM users WHERE role='owner' AND status='active'").Scan(&n)
	return n, err
}

// ---------- oauth ----------

func (d *DB) LinkOAuth(userID int64, provider, subject string) error {
	return d.upsert("oauth_accounts", "provider,subject", "user_id,provider,subject,created_at",
		[]any{userID, provider, subject, util.Now()},
		"user_id=excluded.user_id", "user_id=VALUES(user_id)")
}
func (d *DB) OAuthUser(provider, subject string) (int64, error) {
	var uid int64
	err := d.QueryRow("SELECT user_id FROM oauth_accounts WHERE provider=? AND subject=?", provider, subject).Scan(&uid)
	return uid, err
}

// LinkIdentity stores a verified external identity. Email is only filled when
// the provider disclosed one, so backfills never erase a known address.
func (d *DB) LinkIdentity(userID int64, provider, subject, email string) error {
	if email == "" {
		return d.upsert("user_oauth_identities", "provider,provider_sub",
			"user_id,provider,provider_sub,email,linked_at",
			[]any{userID, provider, subject, "", util.Now()},
			"user_id=excluded.user_id",
			"user_id=VALUES(user_id)")
	}
	return d.upsert("user_oauth_identities", "provider,provider_sub",
		"user_id,provider,provider_sub,email,linked_at",
		[]any{userID, provider, subject, email, util.Now()},
		"user_id=excluded.user_id,email=excluded.email",
		"user_id=VALUES(user_id),email=VALUES(email)")
}

func (d *DB) IdentityUser(provider, subject string) (int64, error) {
	var uid int64
	err := d.QueryRow("SELECT user_id FROM user_oauth_identities WHERE provider=? AND provider_sub=?", provider, subject).Scan(&uid)
	return uid, err
}

func (d *DB) UserIdentities(userID int64) ([]model.Identity, error) {
	rows, err := d.Query("SELECT id,user_id,provider,provider_sub,email,linked_at FROM user_oauth_identities WHERE user_id=? ORDER BY id", userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.Identity{}
	for rows.Next() {
		var v model.Identity
		if err := rows.Scan(&v.ID, &v.UserID, &v.Provider, &v.Subject, &v.Email, &v.LinkedAt); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

func (d *DB) DeleteIdentity(userID int64, provider, subject string) error {
	_, err := d.Exec("DELETE FROM user_oauth_identities WHERE user_id=? AND provider=? AND provider_sub=?", userID, provider, subject)
	return err
}

func (d *DB) CreateCode(code, clientID string, userID int64, redirectURI, scope, challenge string, ttl time.Duration) error {
	_, err := d.Exec(`INSERT INTO oauth_codes(code,client_id,user_id,redirect_uri,scope,challenge,expires_at)
		VALUES(?,?,?,?,?,?,?)`, code, clientID, userID, redirectURI, scope, challenge, util.Now()+int64(ttl.Seconds()))
	return err
}
func (d *DB) ConsumeCode(code, clientID, redirectURI string) (int64, string, string, error) {
	var uid int64
	var scope, challenge, storedRedirect string
	var used int
	var expires int64
	err := d.QueryRow(`SELECT user_id,scope,challenge,used,expires_at,redirect_uri FROM oauth_codes WHERE code=? AND client_id=?`,
		code, clientID).Scan(&uid, &scope, &challenge, &used, &expires, &storedRedirect)
	if err != nil {
		return 0, "", "", err
	}
	if used != 0 || expires < util.Now() || storedRedirect != redirectURI {
		return 0, "", "", errors.New("code expired, already used, or redirect_uri mismatch")
	}
	_, err = d.Exec("UPDATE oauth_codes SET used=1 WHERE code=?", code)
	return uid, scope, challenge, err
}

func (d *DB) OIDCClient(id string) (model.OIDCClient, error) {
	var c model.OIDCClient
	var pub int
	err := d.QueryRow(`SELECT id,secret,name,redirect_uris,grant_types,is_public FROM oidc_clients WHERE id=?`, id).
		Scan(&c.ID, &c.Secret, &c.Name, &c.RedirectURIs, &c.GrantTypes, &pub)
	c.Public = pub == 1
	return c, err
}

func (d *DB) UpsertOIDCClient(c model.OIDCClient) error {
	pub := 0
	if c.Public {
		pub = 1
	}
	updates := "secret=excluded.secret,name=excluded.name,redirect_uris=excluded.redirect_uris,grant_types=excluded.grant_types,is_public=excluded.is_public"
	mysqlUpdates := "secret=VALUES(secret),name=VALUES(name),redirect_uris=VALUES(redirect_uris),grant_types=VALUES(grant_types),is_public=VALUES(is_public)"
	return d.upsert("oidc_clients", "id", "id,secret,name,redirect_uris,grant_types,is_public",
		[]any{c.ID, c.Secret, c.Name, c.RedirectURIs, c.GrantTypes, pub}, updates, mysqlUpdates)
}
func (d *DB) ListOIDCClients() ([]model.OIDCClient, error) {
	rows, err := d.Query("SELECT id,secret,name,redirect_uris,grant_types,is_public FROM oidc_clients ORDER BY id")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.OIDCClient{}
	for rows.Next() {
		var c model.OIDCClient
		var pub int
		if err := rows.Scan(&c.ID, &c.Secret, &c.Name, &c.RedirectURIs, &c.GrantTypes, &pub); err != nil {
			return nil, err
		}
		c.Public = pub == 1
		out = append(out, c)
	}
	return out, rows.Err()
}

// DeleteOIDCClient removes a registered relying party. Codes already issued to
// it stay until they expire; the client simply cannot start a new flow.
func (d *DB) DeleteOIDCClient(id string) error {
	_, err := d.Exec("DELETE FROM oidc_clients WHERE id=?", id)
	return err
}

// CountBoundUsers reports how many accounts have linked a given external
// provider — the console uses it as the "is SSO actually in use" signal.
func (d *DB) CountBoundUsers(provider string) (int, error) {
	var n int
	err := d.QueryRow("SELECT COUNT(DISTINCT user_id) FROM user_oauth_identities WHERE provider=?", provider).Scan(&n)
	return n, err
}

// ---------- api tokens ----------

func (d *DB) CreateToken(userID int64, name, hash, scopes string) (int64, error) {
	res, err := d.Exec("INSERT INTO api_tokens(user_id,name,token_hash,scopes,created_at) VALUES(?,?,?,?,?)",
		userID, name, hash, scopes, util.Now())
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}
func (d *DB) TokenOwner(hash string) (int64, string, error) {
	var uid int64
	var scopes string
	err := d.QueryRow("SELECT user_id,scopes FROM api_tokens WHERE token_hash=?", hash).Scan(&uid, &scopes)
	return uid, scopes, err
}
func (d *DB) ListTokens(userID int64) ([]model.APIToken, error) {
	rows, err := d.Query("SELECT id,user_id,name,token_hash,scopes,created_at FROM api_tokens WHERE user_id=? ORDER BY id", userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.APIToken{}
	for rows.Next() {
		var t model.APIToken
		if err := rows.Scan(&t.ID, &t.UserID, &t.Name, &t.TokenHash, &t.Scopes, &t.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}
func (d *DB) DeleteToken(id, userID int64) error {
	_, err := d.Exec("DELETE FROM api_tokens WHERE id=? AND user_id=?", id, userID)
	return err
}

// ---------- tasks ----------

func (d *DB) ListTasks() ([]model.Task, error) {
	rows, err := d.Query("SELECT id,name,kind,cron,enabled,last_run_at,next_run_at,payload FROM tasks ORDER BY id")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.Task{}
	for rows.Next() {
		var t model.Task
		var en int
		if err := rows.Scan(&t.ID, &t.Name, &t.Kind, &t.Cron, &en, &t.LastRunAt, &t.NextRunAt, &t.Payload); err != nil {
			return nil, err
		}
		t.Enabled = en == 1
		out = append(out, t)
	}
	return out, rows.Err()
}
func (d *DB) SeedTasks(defs []model.Task) error {
	for _, t := range defs {
		en := 0
		if t.Enabled {
			en = 1
		}
		if _, err := d.Exec(`INSERT INTO tasks(name,kind,cron,enabled,payload) SELECT ?,?,?,?,?
			WHERE NOT EXISTS(SELECT 1 FROM tasks WHERE kind=?)`, t.Name, t.Kind, t.Cron, en, t.Payload, t.Kind); err != nil {
			return err
		}
	}
	return nil
}
func (d *DB) UpdateTask(t *model.Task) error {
	en := 0
	if t.Enabled {
		en = 1
	}
	_, err := d.Exec("UPDATE tasks SET cron=?,enabled=? WHERE id=?", t.Cron, en, t.ID)
	return err
}
func (d *DB) StartRun(taskID int64) int64 {
	res, err := d.Exec("INSERT INTO task_runs(task_id,started_at) VALUES(?,?)", taskID, util.Now())
	if err != nil {
		return 0
	}
	id, _ := res.LastInsertId()
	return id
}
func (d *DB) FinishRun(id int64, status, detail string) {
	_, _ = d.Exec("UPDATE task_runs SET finished_at=?,status=?,detail=? WHERE id=?", util.Now(), status, detail, id)
	_, _ = d.Exec("UPDATE tasks SET last_run_at=? WHERE id=(SELECT task_id FROM task_runs WHERE id=?)", util.Now(), id)
}

// ---------- cache fallback ----------

func (d *DB) CacheGet(key string) ([]byte, bool) {
	var v []byte
	var exp int64
	err := d.QueryRow("SELECT value,expires_at FROM cache_store WHERE key=?", key).Scan(&v, &exp)
	if err != nil || exp < util.Now() {
		return nil, false
	}
	return v, true
}
func (d *DB) CacheSet(key string, v []byte, ttl time.Duration) {
	_ = d.upsert("cache_store", "key", "key,value,expires_at",
		[]any{key, v, util.Now() + int64(ttl.Seconds())},
		"value=excluded.value,expires_at=excluded.expires_at",
		"value=VALUES(value),expires_at=VALUES(expires_at)")
}
func (d *DB) CacheDel(key string) { _, _ = d.Exec("DELETE FROM cache_store WHERE key=?", key) }

// ---------- backup ----------

func (d *DB) Backup() (string, error) {
	if err := os.MkdirAll(d.cfg.BackupDir(), 0o750); err != nil {
		return "", err
	}
	ext := d.Mode
	if d.Mode == "mysql" {
		ext = "sql"
	}
	name := fmt.Sprintf("nav-%s.%s", time.Now().Format("20060102-150405"), ext)
	path := filepath.Join(d.cfg.BackupDir(), name)
	if d.Mode == "sqlite" {
		// VACUUM INTO does not accept bind parameters; the path is generated internally.
		escaped := strings.ReplaceAll(path, "'", "''")
		if _, err := d.Exec("VACUUM INTO '" + escaped + "'"); err != nil {
			return "", err
		}
	} else {
		if err := d.mysqlBackup(path); err != nil {
			return "", err
		}
	}
	files, _ := os.ReadDir(d.cfg.BackupDir())
	names := []string{}
	for _, f := range files {
		names = append(names, f.Name())
	}
	sort.Strings(names)
	for len(names) > d.cfg.BackupKeep {
		_ = os.Remove(filepath.Join(d.cfg.BackupDir(), names[0]))
		names = names[1:]
	}
	return path, nil
}

// mysqlBackup runs a real consistent logical dump. --single-transaction gives
// an InnoDB-consistent snapshot without blocking writers; the password never
// appears in the process argument list (it lives in a 0600 defaults file).
func (d *DB) mysqlBackup(path string) error {
	dsn, err := mysql.ParseDSN(d.cfg.MySQLDSN)
	if err != nil {
		return fmt.Errorf("parse MySQL DSN: %w", err)
	}
	binary := d.cfg.MySQLDumpPath
	if binary == "" {
		for _, candidate := range []string{"mysqldump", "mariadb-dump"} {
			if p, e := exec.LookPath(candidate); e == nil {
				binary = p
				break
			}
		}
	}
	if binary == "" {
		return errors.New("mysqldump (or mariadb-dump) not found; set NAV_MYSQLDUMP_PATH")
	}
	dir := filepath.Dir(path)
	defaults, err := os.CreateTemp(dir, ".mysqldump-*.cnf")
	if err != nil {
		return err
	}
	defer os.Remove(defaults.Name())
	if err := defaults.Chmod(0o600); err != nil {
		_ = defaults.Close()
		return err
	}
	// Escape backslashes, quotes and newlines so a complex password stays one
	// literal value inside the INI-style defaults file.
	pw := strings.NewReplacer(`\`, `\\`, `"`, `\"`, "\n", `\n`, "\r", `\r`).Replace(dsn.Passwd)
	if _, err := fmt.Fprintf(defaults, "[client]\npassword=\"%s\"\n", pw); err != nil {
		_ = defaults.Close()
		return err
	}
	if err := defaults.Close(); err != nil {
		return err
	}

	args := []string{"--defaults-extra-file=" + defaults.Name(), "--single-transaction", "--quick",
		"--routines", "--triggers", "--events", "--hex-blob", "--no-tablespaces"}
	if dsn.Net == "unix" {
		args = append(args, "--protocol=socket", "--socket="+dsn.Addr)
	} else {
		host, port := dsn.Addr, "3306"
		if h, p, e := net.SplitHostPort(dsn.Addr); e == nil {
			host, port = h, p
		}
		args = append(args, "--protocol=TCP", "--host="+host, "--port="+port)
	}
	if dsn.User != "" {
		args = append(args, "--user="+dsn.User)
	}
	args = append(args, dsn.DBName)

	tmp := path + ".tmp"
	out, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	var stderr bytes.Buffer
	cmd := exec.Command(binary, args...)
	cmd.Stdout = out
	cmd.Stderr = &stderr
	err = cmd.Run()
	_ = out.Close()
	if err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("mysqldump: %w: %s", err, strings.TrimSpace(stderr.String()))
	}
	return os.Rename(tmp, path)
}
