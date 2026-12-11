// Package geo resolves visitor IP to coarse region information.
// Drop GeoLite2-City.mmdb into /data to enable full City database lookups.
// Without it the service degrades to CDN country headers instead of failing.
package geo

import (
	"net"
	"strings"
	"sync"

	"github.com/oschwald/geoip2-golang"
)

type Geo struct {
	mu sync.RWMutex
	r  *geoip2.Reader
}

func New(path string) *Geo {
	g := &Geo{}
	if path == "" {
		return g
	}
	if r, err := geoip2.Open(path); err == nil {
		g.r = r
	}
	return g
}

func (g *Geo) Reload(path string) error {
	r, err := geoip2.Open(path)
	if err != nil {
		return err
	}
	g.mu.Lock()
	old := g.r
	g.r = r
	g.mu.Unlock()
	if old != nil {
		_ = old.Close()
	}
	return nil
}

func (g *Geo) Loaded() bool {
	g.mu.RLock()
	defer g.mu.RUnlock()
	return g.r != nil
}

func (g *Geo) Close() {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.r != nil {
		_ = g.r.Close()
		g.r = nil
	}
}

// Lookup returns ISO country code, region name and city (all best-effort).
func (g *Geo) Lookup(ip string) (country, region, city string) {
	parsed := net.ParseIP(strings.TrimSpace(ip))
	if parsed == nil {
		return "", "", ""
	}
	g.mu.RLock()
	r := g.r
	g.mu.RUnlock()
	if r == nil {
		return "", "", ""
	}
	rec, err := r.City(parsed)
	if err != nil {
		countryRec, cerr := r.Country(parsed)
		if cerr != nil {
			return "", "", ""
		}
		return countryRec.Country.IsoCode, "", ""
	}
	if len(rec.Subdivisions) > 0 {
		region = rec.Subdivisions[0].Names["en"]
		if region == "" {
			for _, v := range rec.Subdivisions[0].Names {
				region = v
				break
			}
		}
	}
	city = rec.City.Names["en"]
	if city == "" {
		for _, v := range rec.City.Names {
			city = v
			break
		}
	}
	return rec.Country.IsoCode, region, city
}
