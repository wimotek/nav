package probe

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const browserUA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

type Result struct {
	OK         bool   `json:"ok"`
	StatusCode int    `json:"status_code"`
	FinalURL   string `json:"final_url"`
	MethodUsed string `json:"method_used"`
	Retried    bool   `json:"retried"`
	LatencyMS  int64  `json:"latency_ms"`
	Error      string `json:"error,omitempty"`
}

func isCloudMetadata(host string) bool {
	h := strings.ToLower(strings.Trim(host, "[]"))
	if h == "169.254.169.254" || h == "169.254.170.2" || h == "100.100.100.200" ||
		h == "metadata.google.internal" || h == "metadata.goog" || h == "fd00:ec2::254" {
		return true
	}
	return strings.HasPrefix(h, "169.254.")
}

func isPrivateIP(ip net.IP) bool {
	if ip == nil {
		return false
	}
	return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsUnspecified()
}

func validateTarget(rawURL string, allowLan bool) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return nil, errors.New("invalid_url")
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return nil, errors.New("invalid_scheme")
	}
	host := u.Hostname()
	if isCloudMetadata(host) {
		return nil, errors.New("cloud_metadata_blocked")
	}
	if ip := net.ParseIP(host); ip != nil {
		if ip.IsLinkLocalUnicast() {
			return nil, errors.New("cloud_metadata_blocked")
		}
		if !allowLan && isPrivateIP(ip) {
			return nil, errors.New("lan_probe_disabled")
		}
	} else if !allowLan && (strings.EqualFold(host, "localhost") || strings.HasSuffix(strings.ToLower(host), ".local")) {
		return nil, errors.New("lan_probe_disabled")
	}
	return u, nil
}

func isCDNRetryStatus(code int) bool {
	return code == 502 || code == 503 || code == 504 || (code >= 520 && code <= 526)
}

// Check executes a browser-UA GET probe (closing response body immediately upon headers),
// falls back to HEAD only on 405/501, follows redirects manually carrying cookies strictly
// within the same domain, ignores TLS certificate errors, and retries once on CDN 502-526 or ECONNRESET.
func Check(ctx context.Context, rawURL string, allowLan bool) Result {
	start := time.Now()
	curURL, err := validateTarget(rawURL, allowLan)
	if err != nil {
		return Result{OK: false, FinalURL: rawURL, MethodUsed: http.MethodGet, LatencyMS: time.Since(start).Milliseconds(), Error: err.Error()}
	}

	transport := &http.Transport{
		TLSClientConfig:       &tls.Config{InsecureSkipVerify: true}, //nolint:gosec // Explicitly required for self-signed enterprise intranet links
		DisableKeepAlives:     true,
		ResponseHeaderTimeout: 6 * time.Second,
	}
	client := &http.Client{
		Transport: transport,
		Timeout:   8 * time.Second,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}

	domainCookies := map[string]map[string]string{}
	methodUsed := http.MethodGet
	retried := false

	for hop := 0; hop <= 8; hop++ {
		if _, err := validateTarget(curURL.String(), allowLan); err != nil {
			return Result{OK: false, FinalURL: curURL.String(), MethodUsed: methodUsed, Retried: retried, LatencyMS: time.Since(start).Milliseconds(), Error: "redirect_blocked:" + err.Error()}
		}

		doReq := func(method string) (*http.Response, error) {
			req, err := http.NewRequestWithContext(ctx, method, curURL.String(), nil)
			if err != nil {
				return nil, err
			}
			req.Header.Set("User-Agent", browserUA)
			req.Header.Set("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
			req.Header.Set("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8")
			// Send cookies strictly to the exact same host (never leak cross-domain)
			if hostJar := domainCookies[strings.ToLower(curURL.Hostname())]; len(hostJar) > 0 {
				var parts []string
				for k, v := range hostJar {
					parts = append(parts, k+"="+v)
				}
				req.Header.Set("Cookie", strings.Join(parts, "; "))
			}
			return client.Do(req)
		}

		resp, reqErr := doReq(http.MethodGet)
		if reqErr != nil {
			if !retried && strings.Contains(strings.ToLower(reqErr.Error()), "connection reset") {
				retried = true
				resp, reqErr = doReq(http.MethodGet)
			}
			if reqErr != nil {
				return Result{OK: false, FinalURL: curURL.String(), MethodUsed: methodUsed, Retried: retried, LatencyMS: time.Since(start).Milliseconds(), Error: reqErr.Error()}
			}
		}
		// Immediately close body stream after headers arrive
		_ = resp.Body.Close()

		if isCDNRetryStatus(resp.StatusCode) && !retried {
			retried = true
			if retryResp, err2 := doReq(http.MethodGet); err2 == nil {
				_ = retryResp.Body.Close()
				resp = retryResp
			}
		}

		if resp.StatusCode == http.StatusMethodNotAllowed || resp.StatusCode == http.StatusNotImplemented {
			methodUsed = http.MethodHead
			if headResp, err2 := doReq(http.MethodHead); err2 == nil {
				_ = headResp.Body.Close()
				resp = headResp
			}
		}

		hostKey := strings.ToLower(curURL.Hostname())
		if domainCookies[hostKey] == nil {
			domainCookies[hostKey] = map[string]string{}
		}
		for _, c := range resp.Cookies() {
			domainCookies[hostKey][c.Name] = c.Value
		}

		if resp.StatusCode >= 300 && resp.StatusCode < 400 {
			loc := resp.Header.Get("Location")
			if loc != "" {
				next, parseErr := curURL.Parse(loc)
				if parseErr == nil {
					curURL = next
					continue
				}
			}
		}

		ok := resp.StatusCode >= 200 && resp.StatusCode < 400
		errStr := ""
		if !ok {
			errStr = fmt.Sprintf("HTTP %d", resp.StatusCode)
		}
		return Result{
			OK:         ok,
			StatusCode: resp.StatusCode,
			FinalURL:   curURL.String(),
			MethodUsed: methodUsed,
			Retried:    retried,
			LatencyMS:  time.Since(start).Milliseconds(),
			Error:      errStr,
		}
	}

	return Result{OK: false, FinalURL: curURL.String(), MethodUsed: methodUsed, Retried: retried, LatencyMS: time.Since(start).Milliseconds(), Error: "too_many_redirects"}
}
