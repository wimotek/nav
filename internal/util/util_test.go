package util

import "testing"

func TestSameDomain(t *testing.T) {
	cases := []struct {
		a, b string
		want bool
	}{
		{"example.com", "example.com", true},
		{"a.example.com", "example.com", true},
		{"a.example.com", "b.example.com", true},
		{"example.com", "evil-example.com", false},
		{"127.0.0.1:8080", "127.0.0.1:9090", true},
	}
	for _, c := range cases {
		if got := SameDomain(c.a, c.b); got != c.want {
			t.Errorf("SameDomain(%q,%q)=%v want %v", c.a, c.b, got, c.want)
		}
	}
}

func TestSafeURL(t *testing.T) {
	if _, err := SafeURL("javascript:alert(1)"); err == nil {
		t.Fatal("javascript: must be rejected")
	}
	if _, err := SafeURL("https://example.com"); err != nil {
		t.Fatalf("https URL rejected: %v", err)
	}
}

func TestMaskIP(t *testing.T) {
	if got := MaskIP("203.0.113.42"); got != "203.0.0.0" {
		t.Fatalf("MaskIP = %q", got)
	}
}
