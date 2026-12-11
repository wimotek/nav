// Package meta enriches bookmarks: page title/description plus icon download.
// If no icon can be fetched, a deterministic SVG monogram is generated.
package meta

import (
	"crypto/tls"
	"fmt"
	"hash/fnv"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"golang.org/x/net/html"
)

type Info struct {
	Title       string `json:"title"`
	Description string `json:"description"`
	IconURL     string `json:"icon_url"`
	ImageURL    string `json:"image_url"`
}

type fetcher struct {
	c *http.Client
}

func newFetcher() *fetcher {
	return &fetcher{c: &http.Client{
		Timeout:       7 * time.Second,
		Transport:     &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}},
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return nil },
	}}
}

func (f *fetcher) get(raw string, limit int64) ([]byte, string, error) {
	req, err := http.NewRequest(http.MethodGet, raw, nil)
	if err != nil {
		return nil, "", err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36 NavBot/1.0")
	req.Header.Set("Accept", "text/html,image/avif,image/webp,image/png,image/svg+xml,*/*;q=0.8")
	resp, err := f.c.Do(req)
	if err != nil {
		return nil, "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 400 {
		return nil, "", fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	ct := resp.Header.Get("Content-Type")
	b, err := io.ReadAll(io.LimitReader(resp.Body, limit))
	return b, ct, err
}

// Fetch downloads a page and extracts OpenGraph / standard metadata.
func Fetch(raw string) Info {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return Info{}
	}
	f := newFetcher()
	b, ct, err := f.get(raw, 512*1024)
	if err != nil || !strings.Contains(ct, "html") {
		return Info{}
	}
	doc, err := html.Parse(strings.NewReader(string(b)))
	if err != nil {
		return Info{}
	}
	info := Info{}
	var walk func(*html.Node)
	walk = func(n *html.Node) {
		if n.Type == html.ElementNode {
			switch n.Data {
			case "title":
				if info.Title == "" {
					info.Title = text(n)
				}
			case "meta":
				key := attr(n, "property")
				if key == "" {
					key = attr(n, "name")
				}
				content := attr(n, "content")
				switch strings.ToLower(key) {
				case "description":
					if info.Description == "" {
						info.Description = content
					}
				case "og:title", "twitter:title":
					if info.Title == "" {
						info.Title = content
					}
				case "og:description", "twitter:description":
					if info.Description == "" {
						info.Description = content
					}
				case "og:image", "twitter:image":
					if info.ImageURL == "" {
						info.ImageURL = content
					}
				}
			case "link":
				rel := strings.ToLower(attr(n, "rel"))
				href := attr(n, "href")
				if href != "" && (strings.Contains(rel, "icon") || (rel == "apple-touch-icon")) {
					if info.IconURL == "" || strings.Contains(rel, "apple-touch-icon") {
						info.IconURL = href
					}
				}
			}
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
	}
	walk(doc)
	if info.IconURL != "" {
		if parsed, err := url.Parse(info.IconURL); err == nil {
			info.IconURL = u.ResolveReference(parsed).String()
		}
	}
	if info.ImageURL != "" {
		if parsed, err := url.Parse(info.ImageURL); err == nil {
			info.ImageURL = u.ResolveReference(parsed).String()
		}
	}
	return info
}

func attr(n *html.Node, key string) string {
	for _, a := range n.Attr {
		if strings.EqualFold(a.Key, key) {
			return strings.TrimSpace(a.Val)
		}
	}
	return ""
}

func text(n *html.Node) string {
	var b strings.Builder
	var walk func(*html.Node)
	walk = func(x *html.Node) {
		if x.Type == html.TextNode {
			b.WriteString(x.Data)
		}
		for c := x.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
	}
	walk(n)
	return strings.TrimSpace(strings.Join(strings.Fields(b.String()), " "))
}

// Icon tries known favicon locations, then returns a generated SVG.
func Icon(pageURL string, info Info) ([]byte, string) {
	u, err := url.Parse(pageURL)
	if err != nil {
		return Generate(info.Title), "image/svg+xml"
	}
	candidates := []string{}
	if info.IconURL != "" {
		candidates = append(candidates, info.IconURL)
	}
	candidates = append(candidates,
		u.Scheme+"://"+u.Host+"/favicon.ico",
		u.Scheme+"://"+u.Host+"/favicon.svg",
		u.Scheme+"://"+u.Host+"/apple-touch-icon.png",
	)
	f := newFetcher()
	seen := map[string]bool{}
	for _, c := range candidates {
		if seen[c] {
			continue
		}
		seen[c] = true
		b, ct, err := f.get(c, 256*1024)
		if err != nil || len(b) < 32 {
			continue
		}
		lower := strings.ToLower(ct)
		switch {
		case strings.Contains(lower, "svg") || strings.HasPrefix(string(b), "<svg") || strings.HasPrefix(string(b), "<?xml"):
			return b, "image/svg+xml"
		case strings.Contains(lower, "png"):
			return b, "image/png"
		case strings.Contains(lower, "webp"):
			return b, "image/webp"
		case strings.Contains(lower, "jpeg") || strings.Contains(lower, "jpg"):
			return b, "image/jpeg"
		case strings.Contains(lower, "icon") || strings.HasSuffix(strings.ToLower(c), ".ico"):
			return b, "image/x-icon"
		}
	}
	return Generate(info.Title), "image/svg+xml"
}

// Generate builds a stable, dependency-free SVG monogram.
func Generate(title string) []byte {
	title = strings.TrimSpace(title)
	if title == "" {
		title = "?"
	}
	h := fnv.New32a()
	_, _ = h.Write([]byte(title))
	hue := int(h.Sum32() % 360)
	initials := ""
	for _, word := range strings.Fields(title) {
		for _, r := range word {
			initials += strings.ToUpper(string(r))
			break
		}
		if len([]rune(initials)) >= 2 {
			break
		}
	}
	if len([]rune(initials)) > 2 {
		initials = string([]rune(initials)[:2])
	}
	svg := fmt.Sprintf(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" role="img" aria-label="%s"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="hsl(%d 72%% 60%%)"/><stop offset="1" stop-color="hsl(%d 72%% 42%%)"/></linearGradient></defs><rect width="128" height="128" rx="28" fill="url(#g)"/><text x="64" y="80" text-anchor="middle" font-family="system-ui,-apple-system,Segoe UI,sans-serif" font-size="52" font-weight="700" fill="white">%s</text></svg>`,
		escape(title), hue, (hue+28)%360, escape(initials))
	return []byte(svg)
}

func escape(s string) string {
	r := strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;", "'", "&apos;")
	return r.Replace(s)
}
