package api

import (
	"errors"
	"net/url"
	"regexp"
	"strings"
)

const maxSVGBytes = 32 * 1024

var (
	svgXMLDeclRe        = regexp.MustCompile(`(?is)<\?xml[\s\S]*?\?>`)
	svgCommentRe        = regexp.MustCompile(`(?is)<!--[\s\S]*?-->`)
	svgRootOpenRe       = regexp.MustCompile(`(?is)^<svg\b([^>]*)>`)
	svgRootCloseRe      = regexp.MustCompile(`(?is)</svg>\s*$`)
	svgForbiddenTagRe   = regexp.MustCompile(`(?i)<\s*(script|foreignobject|iframe|object|embed|style|link|meta|base|audio|video|image|use|animate|set)\b`)
	svgForbiddenTokenRe = regexp.MustCompile(`(?i)(<!doctype|<!entity|\bon[a-z]+\s*=|javascript:|vbscript:|data\s*:\s*text/html|expression\s*\()`)
	svgExternalHrefRe   = regexp.MustCompile(`(?i)(?:xlink:)?href\s*=\s*["']\s*(?:https?:|//|javascript:|data:)`)
	svgTagNameRe        = regexp.MustCompile(`<\s*/?\s*([a-zA-Z][a-zA-Z0-9:-]*)`)
)

var allowedSVGTags = map[string]bool{
	"svg": true, "g": true, "path": true, "circle": true, "rect": true,
	"line": true, "polyline": true, "polygon": true, "ellipse": true,
	"defs": true, "lineargradient": true, "radialgradient": true, "stop": true,
	"clippath": true, "mask": true, "title": true, "desc": true,
	"text": true, "tspan": true, "symbol": true,
}

// sanitizeSVGIcon validates an SVG snippet strictly against XSS vectors and returns a safe data URI.
func sanitizeSVGIcon(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", errors.New("SVG 内容不能为空")
	}
	if len(trimmed) > maxSVGBytes {
		return "", errors.New("SVG 大小不能超过 32KB")
	}
	if svgForbiddenTokenRe.MatchString(trimmed) {
		return "", errors.New("SVG 包含禁止的脚本、事件或实体声明")
	}

	cleaned := svgXMLDeclRe.ReplaceAllString(trimmed, "")
	cleaned = svgCommentRe.ReplaceAllString(cleaned, "")
	cleaned = strings.TrimSpace(cleaned)

	if !svgRootOpenRe.MatchString(cleaned) || !svgRootCloseRe.MatchString(cleaned) {
		return "", errors.New("图标必须是完整的 <svg>...</svg> 标签")
	}
	if svgForbiddenTagRe.MatchString(cleaned) {
		return "", errors.New("SVG 包含不安全的元素标签（如 script/foreignObject/image/use）")
	}
	if svgExternalHrefRe.MatchString(cleaned) {
		return "", errors.New("SVG 禁止引用外部或脚本链接")
	}

	matches := svgTagNameRe.FindAllStringSubmatch(cleaned, -1)
	for _, m := range matches {
		if len(m) >= 2 {
			tag := strings.ToLower(m[1])
			if !allowedSVGTags[tag] {
				return "", errors.New("SVG 包含未允许的标签: " + tag)
			}
		}
	}

	openMatch := svgRootOpenRe.FindStringSubmatch(cleaned)
	if len(openMatch) >= 2 && !strings.Contains(strings.ToLower(openMatch[1]), "xmlns=") {
		cleaned = svgRootOpenRe.ReplaceAllString(cleaned, `<svg xmlns="http://www.w3.org/2000/svg"$1>`)
	}

	encoded := strings.ReplaceAll(url.QueryEscape(cleaned), "+", "%20")
	return "data:image/svg+xml;charset=utf-8," + encoded, nil
}

// resolveIconInput normalizes icon_svg (strictly sanitized) or icon_url for storage.
func resolveIconInput(iconURL, iconSVG, fallbackTitle string) (string, error) {
	if strings.TrimSpace(iconSVG) != "" {
		return sanitizeSVGIcon(iconSVG)
	}
	trimmed := strings.TrimSpace(iconURL)
	if trimmed == "" {
		if fallbackTitle != "" {
			return generateInitialIconURI(fallbackTitle), nil
		}
		return "", nil
	}
	if strings.HasPrefix(strings.ToLower(trimmed), "<svg") {
		return sanitizeSVGIcon(trimmed)
	}
	low := strings.ToLower(trimmed)
	if strings.HasPrefix(low, "javascript:") || strings.HasPrefix(low, "vbscript:") || strings.HasPrefix(low, "data:text/html") {
		return "", errors.New("不支持不安全的图标地址")
	}
	return trimmed, nil
}
