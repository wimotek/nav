package tlsutil

import (
	"crypto/tls"
	"os"
	"path/filepath"
	"testing"
)

func TestEnsureTLSCertificatesGeneratesFallbackAndRespectsMounted(t *testing.T) {
	tmp := t.TempDir()
	roDir := filepath.Join(tmp, "certs")
	dataDir := filepath.Join(tmp, "data")
	if err := os.MkdirAll(roDir, 0o755); err != nil {
		t.Fatal(err)
	}

	// 1. Empty roDir -> generates valid self-signed pair inside dataDir/certs
	certPath, keyPath, err := EnsureTLSCertificates(roDir, dataDir, "nav.internal")
	if err != nil {
		t.Fatalf("unexpected error generating cert: %v", err)
	}
	if _, err := tls.LoadX509KeyPair(certPath, keyPath); err != nil {
		t.Fatalf("generated key pair failed to load: %v", err)
	}

	// 2. Second call reuses existing fallback cert without error
	certPath2, keyPath2, err := EnsureTLSCertificates(roDir, dataDir, "nav.internal")
	if err != nil {
		t.Fatalf("unexpected error reusing cert: %v", err)
	}
	if certPath != certPath2 || keyPath != keyPath2 {
		t.Fatalf("expected reused paths, got %s / %s", certPath2, keyPath2)
	}

	// 3. Mounted certs in roDir take precedence over fallback
	mountedCert := filepath.Join(roDir, "fullchain")
	mountedKey := filepath.Join(roDir, "prikey")
	certBytes, _ := os.ReadFile(certPath)
	keyBytes, _ := os.ReadFile(keyPath)
	if err := os.WriteFile(mountedCert, certBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(mountedKey, keyBytes, 0o600); err != nil {
		t.Fatal(err)
	}

	resolvedCert, resolvedKey, err := EnsureTLSCertificates(roDir, dataDir, "nav.internal")
	if err != nil {
		t.Fatalf("unexpected error resolving mounted cert: %v", err)
	}
	if resolvedCert != mountedCert || resolvedKey != mountedKey {
		t.Fatalf("expected mounted cert pair, got %s / %s", resolvedCert, resolvedKey)
	}

	// 4. Auto-detect custom domain-named PEM files inside a 1-level subdir (e.g. Baota cert parent mount)
	subRoot := filepath.Join(tmp, "bt-certs")
	domainDir := filepath.Join(subRoot, "nav.example.com")
	if err := os.MkdirAll(domainDir, 0o755); err != nil {
		t.Fatal(err)
	}
	customCert := filepath.Join(domainDir, "nav.example.com.pem")
	customKey := filepath.Join(domainDir, "nav.example.com.key")
	if err := os.WriteFile(customCert, certBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(customKey, keyBytes, 0o600); err != nil {
		t.Fatal(err)
	}

	mgr, err := LoadTLSManager(LoadOptions{
		CertsDir:   subRoot,
		DataDir:    dataDir,
		CommonName: "nav.example.com",
	})
	if err != nil {
		t.Fatalf("unexpected error loading subdir PEM cert: %v", err)
	}
	if mgr.Source() != "mounted" || mgr.CertPath() != customCert || mgr.KeyPath() != customKey {
		t.Fatalf("expected mounted subdir pair (%s, %s), got source=%s (%s, %s)",
			customCert, customKey, mgr.Source(), mgr.CertPath(), mgr.KeyPath())
	}
	if _, err := mgr.GetCertificate(nil); err != nil {
		t.Fatalf("expected in-memory GetCertificate to succeed: %v", err)
	}
}
