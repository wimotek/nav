package api

import (
	"fmt"
	"html"
	"net/url"
	"regexp"
	"strings"
)

var (
	htmlTitleTagRe = regexp.MustCompile(`(?is)<title>.*?</title>`)
	htmlHeadEndRe  = regexp.MustCompile(`(?i)</head>`)
)

func formatDocumentTitleForPath(siteName, siteTagline, requestPath string) string {
	name := strings.TrimSpace(siteName)
	if name == "" {
		name = "nav"
	}
	tagline := strings.TrimSpace(siteTagline)
	clean := strings.TrimSpace(requestPath)
	if idx := strings.IndexAny(clean, "?#"); idx >= 0 {
		clean = clean[:idx]
	}
	if clean == "" {
		clean = "/"
	}

	switch {
	case clean == "/admin" || strings.HasPrefix(clean, "/admin/"):
		return "管理后台 · " + name
	case clean == "/tools" || strings.HasPrefix(clean, "/tools/"):
		return "导入导出 · " + name
	case clean == "/setup" || strings.HasPrefix(clean, "/setup/"):
		return "初始化向导 · " + name
	case strings.HasPrefix(clean, "/d/"):
		return "远程投递分享 · " + name
	case strings.HasPrefix(clean, "/u/"):
		rest := strings.TrimPrefix(clean, "/u/")
		if slash := strings.IndexByte(rest, '/'); slash >= 0 {
			rest = rest[:slash]
		}
		if decoded, err := url.PathUnescape(rest); err == nil {
			rest = decoded
		}
		rest = strings.TrimSpace(rest)
		if rest != "" {
			return rest + " · " + name
		}
		return "公开导航 · " + name
	default:
		if tagline != "" {
			return name + " — " + tagline
		}
		return name
	}
}

func upsertHTMLMetaTag(doc, attr, key, content string) string {
	escaped := html.EscapeString(content)
	pattern := fmt.Sprintf(`(?i)<meta\s+[^>]*%s=["']%s["'][^>]*>`, regexp.QuoteMeta(attr), regexp.QuoteMeta(key))
	re := regexp.MustCompile(pattern)
	nextTag := fmt.Sprintf(`<meta %s="%s" content="%s" />`, attr, key, escaped)
	if re.MatchString(doc) {
		return re.ReplaceAllStringFunc(doc, func(_ string) string { return nextTag })
	}
	return htmlHeadEndRe.ReplaceAllStringFunc(doc, func(end string) string {
		return "    " + nextTag + "\n  " + end
	})
}

// RenderIndexHTML injects live site_name and site_tagline into <title> and mobile/social meta tags
// so mobile browsers, WebViews, home-screen shortcuts, and share cards immediately reflect settings.
func (s *Server) RenderIndexHTML(template []byte, requestPath string) []byte {
	st := s.getSiteSettings()
	name := strings.TrimSpace(st.SiteName)
	if name == "" {
		name = "nav"
	}
	tagline := strings.TrimSpace(st.SiteTagline)
	fullTitle := formatDocumentTitleForPath(name, tagline, requestPath)

	doc := string(template)
	titleTag := "<title>" + html.EscapeString(fullTitle) + "</title>"
	doc = htmlTitleTagRe.ReplaceAllStringFunc(doc, func(_ string) string { return titleTag })
	doc = upsertHTMLMetaTag(doc, "name", "application-name", name)
	doc = upsertHTMLMetaTag(doc, "name", "apple-mobile-web-app-title", name)
	doc = upsertHTMLMetaTag(doc, "property", "og:site_name", name)
	doc = upsertHTMLMetaTag(doc, "property", "og:title", fullTitle)
	doc = upsertHTMLMetaTag(doc, "name", "twitter:title", fullTitle)
	if tagline != "" {
		doc = upsertHTMLMetaTag(doc, "name", "description", tagline)
		doc = upsertHTMLMetaTag(doc, "property", "og:description", tagline)
		doc = upsertHTMLMetaTag(doc, "name", "twitter:description", tagline)
	}
	return []byte(doc)
}
