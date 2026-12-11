package util

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

func Now() int64 { return time.Now().Unix() }

func Random(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func RandomB64(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func JSON(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

// ClientIP prefers trusted proxy headers, falling back to RemoteAddr.
func ClientIP(r *http.Request) string {
	for _, h := range []string{"CF-Connecting-IP", "X-Forwarded-For", "X-Real-IP"} {
		v := strings.TrimSpace(r.Header.Get(h))
		if v == "" {
			continue
		}
		if h == "X-Forwarded-For" {
			v = strings.Split(v, ",")[0]
		}
		return strings.TrimSpace(v)
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// MaskIP keeps only coarse location information for analytics.
func MaskIP(ip string) string {
	p := net.ParseIP(ip)
	if p == nil {
		return ""
	}
	if v4 := p.To4(); v4 != nil {
		return fmt.Sprintf("%d.%d.0.0", v4[0], v4[1])
	}
	parts := strings.Split(p.String(), ":")
	if len(parts) > 3 {
		parts = parts[:3]
	}
	return strings.Join(parts, ":") + "::"
}

// registrableDomain approximates eTLD+1 without an external public-suffix list.
// It is used only to decide whether a redirect hop may receive a collected cookie.
func registrableDomain(host string) string {
	host = strings.ToLower(strings.Trim(strings.Split(host, ":")[0], "."))
	if net.ParseIP(host) != nil || host == "" {
		return host
	}
	labels := strings.Split(host, ".")
	if len(labels) <= 2 {
		return host
	}
	last2 := strings.Join(labels[len(labels)-2:], ".")
	multi := map[string]bool{
		"co.uk": true, "org.uk": true, "ac.uk": true, "gov.uk": true,
		"com.cn": true, "net.cn": true, "org.cn": true, "gov.cn": true, "edu.cn": true,
		"co.jp": true, "ne.jp": true, "or.jp": true,
		"com.au": true, "net.au": true, "org.au": true,
		"com.br": true, "com.mx": true, "com.ar": true,
		"co.nz": true, "co.in": true, "co.kr": true, "com.sg": true,
		"com.hk": true, "com.tw": true, "com.tr": true,
		"github.io": true, "pages.dev": true, "vercel.app": true, "netlify.app": true,
	}
	if multi[last2] && len(labels) >= 3 {
		return strings.Join(labels[len(labels)-3:], ".")
	}
	return last2
}

// SameDomain reports whether two hosts share a registrable domain.
func SameDomain(a, b string) bool {
	ra, rb := registrableDomain(a), registrableDomain(b)
	return ra != "" && ra == rb
}

// SafeURL validates a user supplied URL, allowing http/https only.
func SafeURL(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return nil, err
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return nil, fmt.Errorf("unsupported scheme %q, only http/https allowed", u.Scheme)
	}
	if u.Host == "" {
		return nil, fmt.Errorf("missing host")
	}
	return u, nil
}

// IsPrivateTarget flags loopback/private/link-local addresses. Metadata endpoints
// (169.254.169.254) are always rejected by the probe layer.
func IsPrivateTarget(host string) bool {
	ip := net.ParseIP(host)
	if ip != nil {
		return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast()
	}
	return strings.EqualFold(host, "localhost") || strings.HasSuffix(strings.ToLower(host), ".local") ||
		strings.HasSuffix(strings.ToLower(host), ".lan") || strings.HasSuffix(strings.ToLower(host), ".internal")
}
