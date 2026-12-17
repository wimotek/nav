package config

import "testing"

func mapLookup(env map[string]string) func(string) (string, bool) {
	return func(k string) (string, bool) {
		v, ok := env[k]
		return v, ok
	}
}

func TestResolveListenAddrs(t *testing.T) {
	t.Run("defaults enable both HTTP 8080 and HTTPS 8443", func(t *testing.T) {
		httpAddr, httpsAddr, err := ResolveListenAddrs(mapLookup(map[string]string{}))
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if httpAddr != ":8080" || httpsAddr != ":8443" {
			t.Fatalf("got http=%q https=%q, want :8080 and :8443", httpAddr, httpsAddr)
		}
	})

	t.Run("custom ports and bind host", func(t *testing.T) {
		httpAddr, httpsAddr, err := ResolveListenAddrs(mapLookup(map[string]string{
			"NAV_BIND_HOST":  "127.0.0.1",
			"NAV_HTTP_PORT":  "3000",
			"NAV_HTTPS_PORT": "9443",
		}))
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if httpAddr != "127.0.0.1:3000" || httpsAddr != "127.0.0.1:9443" {
			t.Fatalf("got http=%q https=%q", httpAddr, httpsAddr)
		}
	})

	t.Run("close HTTP port only", func(t *testing.T) {
		httpAddr, httpsAddr, err := ResolveListenAddrs(mapLookup(map[string]string{
			"NAV_HTTP_PORT":  "off",
			"NAV_HTTPS_PORT": "8443",
		}))
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if httpAddr != "" || httpsAddr != ":8443" {
			t.Fatalf("got http=%q https=%q", httpAddr, httpsAddr)
		}
	})

	t.Run("close HTTPS port only", func(t *testing.T) {
		httpAddr, httpsAddr, err := ResolveListenAddrs(mapLookup(map[string]string{
			"NAV_HTTP_PORT":  "8080",
			"NAV_HTTPS_PORT": "0",
		}))
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if httpAddr != ":8080" || httpsAddr != "" {
			t.Fatalf("got http=%q https=%q", httpAddr, httpsAddr)
		}
	})

	t.Run("closing both ports fails", func(t *testing.T) {
		if _, _, err := ResolveListenAddrs(mapLookup(map[string]string{
			"NAV_HTTP_PORT":  "off",
			"NAV_HTTPS_PORT": "off",
		})); err == nil {
			t.Fatal("expected error when both HTTP and HTTPS ports are disabled")
		}
	})

	t.Run("duplicate port fails", func(t *testing.T) {
		if _, _, err := ResolveListenAddrs(mapLookup(map[string]string{
			"NAV_HTTP_PORT":  "8443",
			"NAV_HTTPS_PORT": "8443",
		})); err == nil {
			t.Fatal("expected error when HTTP and HTTPS use the same address")
		}
	})

	t.Run("legacy NAV_DISABLE_TLS with NAV_LISTEN_ADDR", func(t *testing.T) {
		httpAddr, httpsAddr, err := ResolveListenAddrs(mapLookup(map[string]string{
			"NAV_DISABLE_TLS": "true",
			"NAV_LISTEN_ADDR": ":3000",
		}))
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if httpAddr != ":3000" || httpsAddr != "" {
			t.Fatalf("got http=%q https=%q", httpAddr, httpsAddr)
		}
	})
}
