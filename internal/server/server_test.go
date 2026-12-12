package server

import "testing"

func TestHTTPSRedirectURL(t *testing.T) {
	cases := []struct {
		name       string
		addr       string // NAV_ADDR
		host       string // inbound Host header
		requestURI string
		want       string
	}{
		{
			name: "host with port keeps hostname but swaps to TLS port",
			addr: ":8443", host: "example.com:8080", requestURI: "/path?a=1",
			want: "https://example.com:8443/path?a=1",
		},
		{
			name: "bare host gets TLS port appended",
			addr: ":8443", host: "example.com", requestURI: "/",
			want: "https://example.com:8443/",
		},
		{
			name: "explicit bind address still yields TLS port",
			addr: "0.0.0.0:8443", host: "nav.local:9000", requestURI: "/login",
			want: "https://nav.local:8443/login",
		},
		{
			name: "localhost with custom port",
			addr: ":8443", host: "localhost:18090", requestURI: "/go/12",
			want: "https://localhost:8443/go/12",
		},
		{
			name: "IPv6 literal with port",
			addr: ":8443", host: "[::1]:18090", requestURI: "/",
			want: "https://[::1]:8443/",
		},
		{
			name: "unparseable addr falls back to host verbatim",
			addr: "not-a-addr", host: "example.com:8080", requestURI: "/x",
			want: "https://example.com:8080/x",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := httpsRedirectURL(tc.addr, tc.host, tc.requestURI); got != tc.want {
				t.Fatalf("httpsRedirectURL(%q, %q, %q) = %q, want %q", tc.addr, tc.host, tc.requestURI, got, tc.want)
			}
		})
	}
}
