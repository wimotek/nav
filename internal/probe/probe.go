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

const MaxEndpointsPerProbe = 12

type EndpointCheckInput struct {
	ID              int64  `json:"id,omitempty"`
	URL             string `json:"url"`
	Label           string `json:"label,omitempty"`
	IsDefault       bool   `json:"is_default"`
	SkipHealthCheck bool   `json:"skip_health_check"`
}

type EndpointCheckResult struct {
	ID              int64  `json:"id,omitempty"`
	URL             string `json:"url"`
	Label           string `json:"label,omitempty"`
	IsDefault       bool   `json:"is_default"`
	SkipHealthCheck bool   `json:"skip_health_check"`
	HealthStatus    string `json:"health_status"` // ok | unreachable | skipped | unknown
	StatusCode      int    `json:"status_code,omitempty"`
	FinalURL        string `json:"final_url,omitempty"`
	MethodUsed      string `json:"method_used,omitempty"`
	Retried         bool   `json:"retried,omitempty"`
	LatencyMS       int64  `json:"latency_ms,omitempty"`
	Error           string `json:"error,omitempty"`
}

type AggregatedHealth struct {
	Status             string `json:"status"` // ok | degraded | unreachable | unknown
	Code               *int   `json:"code"`
	Error              string `json:"error,omitempty"`
	Total              int    `json:"total"`
	OKCount            int    `json:"ok_count"`
	UnreachableCount   int    `json:"unreachable_count"`
	SkippedCount       int    `json:"skipped_count"`
	UnknownCount       int    `json:"unknown_count"`
	DefaultUnreachable bool   `json:"default_unreachable"`
}

// AggregateHealth computes the 4-state bookmark health status:
// - all evaluated ok -> "ok"
// - mix of ok and unreachable -> "degraded" (4th state)
// - all evaluated unreachable -> "unreachable"
// - none evaluated (all skipped/unknown) -> "unknown"
func AggregateHealth(results []EndpointCheckResult) AggregatedHealth {
	agg := AggregatedHealth{
		Status: "unknown",
		Total:  len(results),
	}
	if len(results) == 0 {
		return agg
	}

	var defaultEp *EndpointCheckResult
	var firstErr string
	var firstCode *int

	for i := range results {
		ep := &results[i]
		if ep.IsDefault && defaultEp == nil {
			defaultEp = ep
		}
		if ep.SkipHealthCheck || ep.HealthStatus == "skipped" {
			agg.SkippedCount++
			continue
		}
		switch ep.HealthStatus {
		case "ok":
			agg.OKCount++
		case "unreachable":
			agg.UnreachableCount++
			if ep.IsDefault {
				agg.DefaultUnreachable = true
			}
			if firstErr == "" {
				if ep.Error != "" {
					firstErr = ep.Error
				} else if ep.StatusCode > 0 {
					firstErr = fmt.Sprintf("HTTP %d", ep.StatusCode)
				} else {
					firstErr = "unreachable"
				}
			}
			if firstCode == nil && ep.StatusCode > 0 {
				c := ep.StatusCode
				firstCode = &c
			}
		default:
			agg.UnknownCount++
		}
	}

	if defaultEp == nil {
		defaultEp = &results[0]
	}

	if agg.OKCount > 0 && agg.UnreachableCount > 0 {
		agg.Status = "degraded"
		if agg.DefaultUnreachable && defaultEp.StatusCode > 0 {
			c := defaultEp.StatusCode
			agg.Code = &c
		} else {
			agg.Code = firstCode
		}
		if agg.DefaultUnreachable {
			agg.Error = fmt.Sprintf("默认线路异常（%d/%d 可用）", agg.OKCount, agg.OKCount+agg.UnreachableCount)
		} else {
			agg.Error = fmt.Sprintf("部分备用线路异常（%d/%d 可用）", agg.OKCount, agg.OKCount+agg.UnreachableCount)
		}
		return agg
	}

	if agg.OKCount > 0 && agg.UnreachableCount == 0 {
		agg.Status = "ok"
		if defaultEp.StatusCode > 0 {
			c := defaultEp.StatusCode
			agg.Code = &c
		}
		return agg
	}

	if agg.UnreachableCount > 0 && agg.OKCount == 0 {
		agg.Status = "unreachable"
		agg.Code = firstCode
		agg.Error = firstErr
		return agg
	}

	agg.Status = "unknown"
	return agg
}

// CheckEndpoints probes up to MaxEndpointsPerProbe URLs, honoring SkipHealthCheck and allowLan,
// and returns per-endpoint results together with their 4-state aggregated health summary.
func CheckEndpoints(ctx context.Context, inputs []EndpointCheckInput, allowLan bool) ([]EndpointCheckResult, AggregatedHealth) {
	limit := len(inputs)
	if limit > MaxEndpointsPerProbe {
		limit = MaxEndpointsPerProbe
	}
	results := make([]EndpointCheckResult, 0, limit)
	for i := 0; i < limit; i++ {
		in := inputs[i]
		if in.SkipHealthCheck {
			results = append(results, EndpointCheckResult{
				ID:              in.ID,
				URL:             in.URL,
				Label:           in.Label,
				IsDefault:       in.IsDefault,
				SkipHealthCheck: true,
				HealthStatus:    "skipped",
				Error:           "skip_health_check",
			})
			continue
		}
		res := Check(ctx, in.URL, allowLan)
		status := "unreachable"
		if res.OK {
			status = "ok"
		}
		results = append(results, EndpointCheckResult{
			ID:              in.ID,
			URL:             in.URL,
			Label:           in.Label,
			IsDefault:       in.IsDefault,
			SkipHealthCheck: false,
			HealthStatus:    status,
			StatusCode:      res.StatusCode,
			FinalURL:        res.FinalURL,
			MethodUsed:      res.MethodUsed,
			Retried:         res.Retried,
			LatencyMS:       res.LatencyMS,
			Error:           res.Error,
		})
	}
	return results, AggregateHealth(results)
}

