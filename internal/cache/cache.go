// Package cache provides Redis acceleration with automatic, transparent
// fallback to the SQL cache table. A Redis outage never breaks navigation.
package cache

import (
	"context"
	"sync/atomic"
	"time"

	"nav/internal/config"
	"nav/internal/data"

	"github.com/redis/go-redis/v9"
)

type Cache struct {
	r       *redis.Client
	db      *data.DB
	sqlMode atomic.Bool
	ctx     context.Context
}

func New(cfg config.Config, db *data.DB) *Cache {
	c := &Cache{db: db, ctx: context.Background()}
	if cfg.RedisAddr != "" {
		c.r = redis.NewClient(&redis.Options{
			Addr: cfg.RedisAddr, Password: cfg.RedisPassword, DB: cfg.RedisDB,
			DialTimeout: 800 * time.Millisecond, ReadTimeout: 500 * time.Millisecond,
			WriteTimeout: 500 * time.Millisecond, MaxRetries: 1,
		})
		ctx, cancel := context.WithTimeout(c.ctx, time.Second)
		defer cancel()
		if err := c.r.Ping(ctx).Err(); err != nil {
			c.sqlMode.Store(true)
			c.r.Close()
			c.r = nil
		}
	} else {
		c.sqlMode.Store(true)
	}
	return c
}

func (c *Cache) Mode() string {
	if c.sqlMode.Load() {
		return "sql"
	}
	return "redis"
}

func (c *Cache) demote() {
	c.sqlMode.Store(true)
}

func (c *Cache) Get(key string) ([]byte, bool) {
	if !c.sqlMode.Load() {
		v, err := c.r.Get(c.ctx, key).Bytes()
		if err == nil {
			return v, true
		}
		c.demote()
	}
	return c.db.CacheGet(key)
}

func (c *Cache) Set(key string, v []byte, ttl time.Duration) {
	if !c.sqlMode.Load() {
		if err := c.r.Set(c.ctx, key, v, ttl).Err(); err == nil {
			return
		}
		c.demote()
	}
	c.db.CacheSet(key, v, ttl)
}

func (c *Cache) Del(key string) {
	if !c.sqlMode.Load() {
		if err := c.r.Del(c.ctx, key).Err(); err != nil {
			c.demote()
		}
	}
	c.db.CacheDel(key)
}
