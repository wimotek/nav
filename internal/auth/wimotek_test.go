package auth

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"nav/internal/config"
	"nav/internal/data"
)

// RFC 7636 Appendix B test vector.
func TestWimotekPKCEChallenge(t *testing.T) {
	verifier := "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
	want := "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
	if got := wimotekChallenge(verifier); got != want {
		t.Fatalf("challenge = %q, want %q", got, want)
	}
}

func TestValidReturnTo(t *testing.T) {
	cases := map[string]string{
		"/":                       "/",
		"/my/path?x=1":            "/my/path?x=1",
		"":                        "/",
		"//evil.example":          "/",
		"//evil.example/phish":    "/",
		"https://evil.example":    "/",
		"javascript:alert(1)":     "/",
		"/\\evil":                 "/",
		"/ok\\..\\evil":           "/",
		"/%2f%2fevil.example":     "/%2f%2fevil.example", // still a relative path, safe
	}
	for in, want := range cases {
		if got := validReturnTo(in); got != want {
			t.Fatalf("validReturnTo(%q) = %q, want %q", in, got, want)
		}
	}
}

// fakeSocialProvider keeps the test off the network while still exercising the
// real /auth/social/{name} handler.
type fakeSocialProvider struct{}

func (fakeSocialProvider) Name() string { return "fake" }
func (fakeSocialProvider) AuthURL(state, redirect string) string {
	return "https://idp.example/authorize?state=" + url.QueryEscape(state) + "&redirect_uri=" + url.QueryEscape(redirect)
}
func (fakeSocialProvider) Exchange(code, redirect string) (*SocialUser, error) {
	return &SocialUser{Subject: "sub-1"}, nil
}

// Regression: the generic social branch used to trust the redirect query value
// verbatim, store it in a cookie and bounce the browser off-site after login.
// It must now reuse the same strict same-origin check as the wimotek branch.
func TestSocialHandlerRejectsOpenRedirect(t *testing.T) {
	cfg := config.Config{DataDir: t.TempDir(), Issuer: "http://127.0.0.1"}
	db, err := data.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	m, err := New(cfg, db)
	if err != nil {
		t.Fatal(err)
	}
	m.social["fake"] = fakeSocialProvider{}

	cases := map[string]string{
		"":                     "/",
		"//evil.example":       "/",
		"https://evil.example": "/",
		"javascript:alert(1)":  "/",
		"/my/path?x=1":         "/my/path?x=1",
	}
	for raw, want := range cases {
		req := httptest.NewRequest(http.MethodGet, "/auth/social/fake?redirect="+url.QueryEscape(raw), nil)
		rec := httptest.NewRecorder()
		m.socialHandler(rec, req)
		if rec.Code != http.StatusFound {
			t.Fatalf("redirect=%q status=%d, want 302", raw, rec.Code)
		}
		var got string
		for _, c := range rec.Result().Cookies() {
			if c.Name == "nav_oauth_redirect" {
				got = c.Value
			}
		}
		if got != want {
			t.Fatalf("redirect=%q stored nav_oauth_redirect=%q, want %q", raw, got, want)
		}
	}
}
