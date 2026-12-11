// Package health implements the bookmark liveness probe.
//
// Probe rules (deliberately explicit):
//   - send a standards-compliant browser GET and close the body right after headers
//   - fall back to HEAD only when the server answers 405 or 501
//   - follow redirects manually so same-domain cookies survive, cross-domain cookies do not
//   - retry once for CDN 502/503/504/520-526 and connection resets
//   - TLS verification is skipped (homelab self-signed certificates)
//   - private/LAN targets are detected and can be disabled; cloud metadata is always blocked
package health

import (
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"nav/internal/util"
)

type Result struct {
	OK       bool     `json:"ok"`
	Status   int      `json:"status"`
	FinalURL string   `json:"final_url"`
	LAN      bool     `json:"lan"`
	Duration int64    `json:"duration_ms"`
	Error    string   `json:"error,omitempty"`
	Chain    []string `json:"chain"`
}

var transient = map[int]bool{
	502: true, 503: true, 504: true,
	520: true, 521: true, 522: true, 523: true, 524: true, 525: true, 526: true,
}

func browserHeaders(req *http.Request) {
	h := req.Header
	h.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
	h.Set("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8")
	h.Set("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8")
	h.Set("Accept-Encoding", "gzip, deflate, br")
	h.Set("Upgrade-Insecure-Requests", "1")
	h.Set("Sec-Fetch-Dest", "document")
	h.Set("Sec-Fetch-Mode", "navigate")
	h.Set("Sec-Fetch-Site", "none")
	h.Set("Sec-Fetch-User", "?1")
	h.Set("Connection", "keep-alive")
}

func client() *http.Client {
	return &http.Client{
		Timeout: 9 * time.Second,
		Transport: &http.Transport{
			TLSClientConfig:       &tls.Config{InsecureSkipVerify: true}, // intentional: LAN self-signed certs
			MaxIdleConns:          20,
			IdleConnTimeout:       30 * time.Second,
			ResponseHeaderTimeout: 8 * time.Second,
			DisableKeepAlives:     false,
		},
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse },
	}
}

// Probe checks a URL and returns the final result including redirect chain.
func Probe(raw string, allowLAN bool) Result {
	start := time.Now()
	res := Result{FinalURL: raw, Chain: []string{}}
	u, err := util.SafeURL(raw)
	if err != nil {
		res.Error = err.Error()
		return res
	}
	if strings.EqualFold(u.Hostname(), "169.254.169.254") || strings.EqualFold(u.Hostname(), "metadata.google.internal") {
		res.Error = "cloud metadata endpoint blocked"
		return res
	}
	res.LAN = util.IsPrivateTarget(u.Hostname())
	if res.LAN && !allowLAN {
		res.Error = "private/LAN target blocked by policy"
		return res
	}

	cookies := map[string][]string{} // host -> "k=v" pairs collected from Set-Cookie
	current := u
	cl := client()
	defer cl.CloseIdleConnections()
	for hop := 0; hop < 8; hop++ {
		res.Chain = append(res.Chain, current.String())
		result, next, hopCookies, hopErr := attempt(cl, current, cookies)
		for host, pairs := range hopCookies {
			cookies[host] = append(cookies[host], pairs...)
		}
		if hopErr != nil {
			res.Error = hopErr.Error()
			return res
		}
		if next != nil {
			current = next
			continue
		}
		res.Status = result.Status
		res.OK = result.Status >= 200 && result.Status < 400
		res.FinalURL = current.String()
		res.Duration = time.Since(start).Milliseconds()
		if !res.OK {
			res.Error = fmt.Sprintf("HTTP %d", result.Status)
		}
		return res
	}
	res.Error = "too many redirects"
	res.Duration = time.Since(start).Milliseconds()
	return res
}

type hopResult struct{ Status int }

func attempt(cl *http.Client, u *url.URL, cookies map[string][]string) (hopResult, *url.URL, map[string][]string, error) {
	var lastErr error
	for try := 0; try < 2; try++ { // initial + one retry
		method := http.MethodGet
		req, err := http.NewRequest(method, u.String(), nil)
		if err != nil {
			return hopResult{}, nil, nil, err
		}
		browserHeaders(req)
		for host, pairs := range cookies {
			if util.SameDomain(host, u.Hostname()) {
				for _, p := range pairs {
					req.AddCookie(&http.Cookie{Name: strings.SplitN(p, "=", 2)[0], Value: cookieValue(p)})
				}
			}
		}
		resp, err := cl.Do(req)
		if err == nil {
			status := resp.StatusCode
			collected := map[string][]string{}
			for _, sc := range resp.Header.Values("Set-Cookie") {
				name := strings.SplitN(sc, "=", 2)[0]
				if name == "" {
					continue
				}
				collected[u.Hostname()] = append(collected[u.Hostname()], sc)
			}
			// Headers are all we need: close the body immediately.
			_ = resp.Body.Close()

			if status == http.StatusMethodNotAllowed || status == http.StatusNotImplemented {
				headReq, herr := http.NewRequest(http.MethodHead, u.String(), nil)
				if herr == nil {
					browserHeaders(headReq)
					headResp, herr := cl.Do(headReq)
					if herr == nil {
						status = headResp.StatusCode
						_ = headResp.Body.Close()
					}
				}
			}
			if isRedirect(status) {
				loc := resp.Header.Get("Location")
				if loc != "" {
					next, perr := u.Parse(loc)
					if perr == nil {
						return hopResult{Status: status}, next, collected, nil
					}
				}
			}
			if transient[status] && try == 0 {
				lastErr = fmt.Errorf("transient HTTP %d", status)
				time.Sleep(120 * time.Millisecond)
				continue
			}
			return hopResult{Status: status}, nil, collected, nil
		}
		lastErr = err
		var netErr net.Error
		if errors.As(err, &netErr) || strings.Contains(strings.ToLower(err.Error()), "reset") {
			if try == 0 {
				time.Sleep(120 * time.Millisecond)
				continue
			}
		}
		return hopResult{}, nil, nil, err
	}
	return hopResult{}, nil, nil, lastErr
}

func isRedirect(code int) bool {
	return code == 301 || code == 302 || code == 303 || code == 307 || code == 308
}

func cookieValue(pair string) string {
	parts := strings.SplitN(pair, "=", 2)
	if len(parts) < 2 {
		return ""
	}
	return strings.Split(parts[1], ";")[0]
}

// Drain exists for callers that need to consume a body (metadata fetch uses it).
func Drain(r io.Reader, limit int64) { _, _ = io.Copy(io.Discard, io.LimitReader(r, limit)) }
