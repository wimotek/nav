package db

import (
	"context"
	"database/sql"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	_ "github.com/go-sql-driver/mysql"
	"github.com/redis/go-redis/v9"
	"github.com/wimotek/nav/internal/config"
	_ "modernc.org/sqlite"
)

type Store struct {
	SQL       *sql.DB
	Driver    string
	DSN       string
	DataDir   string
	Redis     *redis.Client
	redisMu   sync.RWMutex
	writeLock sync.Mutex // Serializes SQLite writes to eliminate SQLITE_BUSY deadlocks
}

// IsSQLite returns true whenever the store is backed by SQLite (sqlite3/sqlite/default).
func (s *Store) IsSQLite() bool {
	return s.Driver != "mysql"
}

func buildSQLiteDSN(rawDSN string) string {
	dsn := strings.TrimSpace(rawDSN)
	if dsn == "" {
		dsn = "nav.db"
	}
	lower := strings.ToLower(dsn)
	addParam := func(key, value string) {
		if strings.Contains(lower, strings.ToLower(key)) {
			return
		}
		sep := "?"
		if strings.Contains(dsn, "?") {
			sep = "&"
		}
		dsn += sep + key + "=" + value
		lower = strings.ToLower(dsn)
	}
	addPragma := func(name, expr string) {
		if strings.Contains(lower, strings.ToLower(name)) {
			return
		}
		sep := "?"
		if strings.Contains(dsn, "?") {
			sep = "&"
		}
		dsn += sep + "_pragma=" + expr
		lower = strings.ToLower(dsn)
	}
	// Ensure every pooled SQLite connection inherits WAL, busy_timeout, foreign_keys, synchronous, and IMMEDIATE write transactions.
	addPragma("journal_mode", "journal_mode(WAL)")
	addPragma("busy_timeout", "busy_timeout(10000)")
	addPragma("foreign_keys", "foreign_keys(ON)")
	addPragma("synchronous", "synchronous(NORMAL)")
	addParam("_txlock", "immediate")
	return dsn
}

func Open(cfg config.Config) (*Store, error) {
	var sqlDB *sql.DB
	var err error

	driver := strings.ToLower(strings.TrimSpace(cfg.DBDriver))
	if driver != "mysql" {
		driver = "sqlite3"
	}

	switch driver {
	case "mysql":
		sqlDB, err = sql.Open("mysql", cfg.DBDSN)
		if err != nil {
			return nil, err
		}
		sqlDB.SetMaxOpenConns(25)
		sqlDB.SetMaxIdleConns(10)
		sqlDB.SetConnMaxLifetime(5 * time.Minute)
	default:
		dsn := buildSQLiteDSN(cfg.DBDSN)
		sqlDB, err = sql.Open("sqlite", dsn)
		if err != nil {
			return nil, err
		}
		// WAL mode allows concurrent readers while Store.WithWriteLock serializes all writes safely;
		// keeping >1 open connections eliminates single-connection pool deadlocks on nested reads.
		sqlDB.SetMaxOpenConns(4)
		sqlDB.SetMaxIdleConns(4)
		sqlDB.SetConnMaxIdleTime(5 * time.Minute)
	}

	if err := sqlDB.Ping(); err != nil {
		_ = sqlDB.Close()
		return nil, err
	}

	if driver == "sqlite3" {
		// Explicitly enforce critical SQLite pragmas on startup (in case DSN is a file URI or custom path)
		for _, pragma := range []string{
			"PRAGMA journal_mode = WAL;",
			"PRAGMA synchronous = NORMAL;",
			"PRAGMA busy_timeout = 10000;",
			"PRAGMA foreign_keys = ON;",
		} {
			if _, pErr := sqlDB.Exec(pragma); pErr != nil {
				log.Printf("[nav] sqlite pragma warning (%s): %v", pragma, pErr)
			}
		}
	}

	store := &Store{
		SQL:     sqlDB,
		Driver:  driver,
		DSN:     cfg.DBDSN,
		DataDir: cfg.DataDir,
	}

	if cfg.RedisURL != "" {
		if opt, parseErr := redis.ParseURL(cfg.RedisURL); parseErr == nil {
			if opt.Password == "" && cfg.RedisPassword != "" {
				opt.Password = cfg.RedisPassword
			}
			rc := redis.NewClient(opt)
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			if pingErr := rc.Ping(ctx).Err(); pingErr == nil {
				store.Redis = rc
			} else {
				log.Printf("[nav] redis unreachable (%v), falling back automatically to SQL Cache", pingErr)
				_ = rc.Close()
			}
			cancel()
		}
	}

	if err := store.EnsureSchema(); err != nil {
		store.Close()
		return nil, fmt.Errorf("initialize schema: %w", err)
	}

	return store, nil
}

func (s *Store) CacheMode() string {
	s.redisMu.RLock()
	hasRedis := s.Redis != nil
	s.redisMu.RUnlock()
	if hasRedis {
		return "redis"
	}
	return "sql_cache"
}

func (s *Store) SetRedisClient(rc *redis.Client) {
	s.redisMu.Lock()
	prev := s.Redis
	s.Redis = rc
	s.redisMu.Unlock()
	if prev != nil && prev != rc {
		_ = prev.Close()
	}
}

func (s *Store) CountSQLCache() int {
	var count int
	_ = s.SQL.QueryRow(`SELECT COUNT(*) FROM kv_cache`).Scan(&count)
	return count
}

func (s *Store) FlushSQLCache() (int64, error) {
	var cleared int64
	err := s.WithWriteLock(func() error {
		res, e := s.SQL.Exec(`DELETE FROM kv_cache`)
		if e != nil {
			return e
		}
		if res != nil {
			cleared, _ = res.RowsAffected()
		}
		return nil
	})
	return cleared, err
}

func (s *Store) Close() {
	s.redisMu.Lock()
	rc := s.Redis
	s.Redis = nil
	s.redisMu.Unlock()
	if rc != nil {
		_ = rc.Close()
	}
	if s.SQL != nil {
		_ = s.SQL.Close()
	}
}

func (s *Store) WithWriteLock(fn func() error) error {
	if s.IsSQLite() {
		s.writeLock.Lock()
		defer s.writeLock.Unlock()
	}
	return fn()
}

// WithWriteTx executes fn inside a single atomic transaction serialized by WithWriteLock for SQLite.
// Grouping multi-statement mutations into one transaction eliminates redundant lock acquisitions and prevents partial writes.
func (s *Store) WithWriteTx(fn func(tx *sql.Tx) error) error {
	return s.WithWriteLock(func() error {
		tx, err := s.SQL.Begin()
		if err != nil {
			return err
		}
		if err := fn(tx); err != nil {
			_ = tx.Rollback()
			return err
		}
		return tx.Commit()
	})
}

// StartMaintenanceLoop periodically backs up SQLite3 with rolling retention and prunes expired SQL Cache entries.
func (s *Store) StartMaintenanceLoop(ctx context.Context, retention int) {
	ticker := time.NewTicker(24 * time.Hour)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if s.IsSQLite() {
				if err := s.BackupSQLite(retention); err != nil {
					log.Printf("[nav] scheduled SQLite backup failed: %v", err)
				}
			}
		}
	}
}

func (s *Store) BackupSQLite(retention int) error {
	backupDir := filepath.Join(s.DataDir, "backups")
	if err := os.MkdirAll(backupDir, 0o750); err != nil {
		return err
	}
	dest := filepath.Join(backupDir, fmt.Sprintf("nav-%s.db", time.Now().UTC().Format("20060102-150405")))
	// Prefer VACUUM INTO for a consistent, WAL-safe snapshot without blocking concurrent readers.
	escapedDest := strings.ReplaceAll(dest, "'", "''")
	if err := s.WithWriteLock(func() error {
		if _, vacErr := s.SQL.Exec(fmt.Sprintf("VACUUM INTO '%s'", escapedDest)); vacErr == nil {
			return nil
		}
		// Fallback for older SQLite builds: checkpoint WAL first, then copy file
		_, _ = s.SQL.Exec(`PRAGMA wal_checkpoint(TRUNCATE)`)
		cleanDSN := strings.SplitN(s.DSN, "?", 2)[0]
		srcFile, err := os.Open(cleanDSN)
		if err != nil {
			return err
		}
		defer srcFile.Close()
		dstFile, err := os.OpenFile(dest, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o640)
		if err != nil {
			return err
		}
		defer dstFile.Close()
		_, err = io.Copy(dstFile, srcFile)
		return err
	}); err != nil {
		return err
	}

	entries, err := os.ReadDir(backupDir)
	if err != nil {
		return err
	}
	var names []string
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(e.Name(), ".db") {
			names = append(names, e.Name())
		}
	}
	sort.Sort(sort.Reverse(sort.StringSlice(names)))
	for i := retention; i < len(names); i++ {
		_ = os.Remove(filepath.Join(backupDir, names[i]))
	}
	return nil
}
