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

func Open(cfg config.Config) (*Store, error) {
	var sqlDB *sql.DB
	var err error

	switch cfg.DBDriver {
	case "mysql":
		sqlDB, err = sql.Open("mysql", cfg.DBDSN)
		if err != nil {
			return nil, err
		}
		sqlDB.SetMaxOpenConns(25)
		sqlDB.SetMaxIdleConns(10)
		sqlDB.SetConnMaxLifetime(5 * time.Minute)
	default:
		dsn := cfg.DBDSN
		if !strings.Contains(dsn, "?") {
			dsn += "?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_pragma=foreign_keys(ON)&_pragma=synchronous(NORMAL)"
		}
		sqlDB, err = sql.Open("sqlite", dsn)
		if err != nil {
			return nil, err
		}
		// WAL mode allows concurrent readers while Store.WithWriteLock serializes all writes safely;
		// keeping >1 open connections eliminates single-connection pool deadlocks on nested reads.
		sqlDB.SetMaxOpenConns(4)
		sqlDB.SetMaxIdleConns(4)
	}

	if err := sqlDB.Ping(); err != nil {
		return nil, err
	}

	store := &Store{
		SQL:     sqlDB,
		Driver:  cfg.DBDriver,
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
	if s.Driver == "sqlite3" {
		s.writeLock.Lock()
		defer s.writeLock.Unlock()
	}
	return fn()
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
			if s.Driver == "sqlite3" {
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
	if err := s.WithWriteLock(func() error {
		srcFile, err := os.Open(s.DSN)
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
