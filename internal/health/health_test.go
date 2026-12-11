package health

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestProbeGETAndClose(t *testing.T) {
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.Method != http.MethodGet {
			t.Errorf("first request must be GET, got %s", r.Method)
		}
		if r.Header.Get("User-Agent") == "" || r.Header.Get("Sec-Fetch-Mode") == "" {
			t.Error("browser headers missing")
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()
	res := Probe(srv.URL, true)
	if !res.OK || res.Status != 200 || calls != 1 {
		t.Fatalf("result=%+v calls=%d", res, calls)
	}
}

func TestProbeHeadFallback(t *testing.T) {
	var methods []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		methods = append(methods, r.Method)
		if r.Method == http.MethodGet {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()
	res := Probe(srv.URL, true)
	if !res.OK || len(methods) != 2 || methods[1] != http.MethodHead {
		t.Fatalf("result=%+v methods=%v", res, methods)
	}
}

func TestProbeTransientRetry(t *testing.T) {
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if calls == 1 {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()
	res := Probe(srv.URL, true)
	if !res.OK || calls != 2 {
		t.Fatalf("result=%+v calls=%d", res, calls)
	}
}

func TestProbeSameDomainCookie(t *testing.T) {
	sawCookie := false
	mux := http.NewServeMux()
	mux.HandleFunc("/start", func(w http.ResponseWriter, r *http.Request) {
		http.SetCookie(w, &http.Cookie{Name: "sid", Value: "abc"})
		http.Redirect(w, r, "/end", http.StatusFound)
	})
	mux.HandleFunc("/end", func(w http.ResponseWriter, r *http.Request) {
		if c, err := r.Cookie("sid"); err == nil && c.Value == "abc" {
			sawCookie = true
		}
		w.WriteHeader(http.StatusOK)
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()
	res := Probe(srv.URL+"/start", true)
	if !res.OK || len(res.Chain) != 2 || !sawCookie {
		t.Fatalf("result=%+v sawCookie=%v", res, sawCookie)
	}
}

func TestProbeBlocksMetadata(t *testing.T) {
	res := Probe("http://169.254.169.254/latest/meta-data", true)
	if res.OK || !strings.Contains(res.Error, "metadata") {
		t.Fatalf("metadata endpoint not blocked: %+v", res)
	}
}
