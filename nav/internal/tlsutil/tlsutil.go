package tlsutil

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"fmt"
	"log"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// EnsureTLSCertificates locates mounted read-only TLS certificates in roCertsDir,
// or falls back to a self-signed certificate stored inside writable <dataDir>/certs.
// It never attempts to write to roCertsDir.
func EnsureTLSCertificates(roCertsDir, dataDir, commonName string) (certPath string, keyPath string, err error) {
	if c, k, ok := findExistingPair(roCertsDir); ok {
		log.Printf("[nav] Using mounted TLS certificates from %s (read-only).", roCertsDir)
		return c, k, nil
	}

	fallbackDir := filepath.Join(dataDir, "certs")
	if err := os.MkdirAll(fallbackDir, 0o750); err != nil {
		return "", "", fmt.Errorf("create fallback certs dir %s: %w", fallbackDir, err)
	}

	fallbackCert := filepath.Join(fallbackDir, "fullchain.pem")
	fallbackKey := filepath.Join(fallbackDir, "privkey.pem")
	if fileNonEmpty(fallbackCert) && fileNonEmpty(fallbackKey) {
		log.Printf("[nav] Using cached self-signed TLS certificate in %s.", fallbackDir)
		return fallbackCert, fallbackKey, nil
	}

	cn := strings.TrimSpace(commonName)
	if cn == "" {
		cn = "nav.local"
	}

	log.Printf("[nav] No certificates found in %s; generating self-signed TLS certificate in %s (CN=%s)...", roCertsDir, fallbackDir, cn)
	if err := generateSelfSignedCert(fallbackCert, fallbackKey, cn); err != nil {
		return "", "", fmt.Errorf("generate self-signed TLS certificate: %w", err)
	}
	return fallbackCert, fallbackKey, nil
}

func findExistingPair(dir string) (string, string, bool) {
	if strings.TrimSpace(dir) == "" {
		return "", "", false
	}
	candidates := [][2]string{
		{filepath.Join(dir, "fullchain.pem"), filepath.Join(dir, "privkey.pem")},
		{filepath.Join(dir, "fullchain"), filepath.Join(dir, "prikey")},
	}
	for _, pair := range candidates {
		if fileNonEmpty(pair[0]) && fileNonEmpty(pair[1]) {
			return pair[0], pair[1], true
		}
	}
	return "", "", false
}

func generateSelfSignedCert(certPath, keyPath, cn string) error {
	priv, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		return fmt.Errorf("generate RSA key: %w", err)
	}

	serialLimit := new(big.Int).Lsh(big.NewInt(1), 128)
	serialNumber, err := rand.Int(rand.Reader, serialLimit)
	if err != nil {
		return fmt.Errorf("generate certificate serial: %w", err)
	}

	now := time.Now().UTC()
	dnsNames := []string{"localhost"}
	ipAddrs := []net.IP{net.ParseIP("127.0.0.1"), net.ParseIP("::1")}

	if ip := net.ParseIP(cn); ip != nil {
		if !ip.Equal(net.ParseIP("127.0.0.1")) && !ip.Equal(net.ParseIP("::1")) {
			ipAddrs = append(ipAddrs, ip)
		}
	} else if !strings.EqualFold(cn, "localhost") {
		dnsNames = append(dnsNames, cn)
	}

	tmpl := &x509.Certificate{
		SerialNumber: serialNumber,
		Subject: pkix.Name{
			CommonName:   cn,
			Organization: []string{"nav Enterprise Portal"},
		},
		NotBefore:             now.Add(-5 * time.Minute),
		NotAfter:              now.Add(365 * 24 * time.Hour),
		KeyUsage:              x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true,
		DNSNames:              dnsNames,
		IPAddresses:           ipAddrs,
	}

	derBytes, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &priv.PublicKey, priv)
	if err != nil {
		return fmt.Errorf("create X.509 certificate: %w", err)
	}

	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: derBytes})
	keyDER := x509.MarshalPKCS1PrivateKey(priv)
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: keyDER})

	if err := writeFileAtomic(keyPath, keyPEM, 0o600); err != nil {
		return fmt.Errorf("write private key: %w", err)
	}
	if err := writeFileAtomic(certPath, certPEM, 0o644); err != nil {
		return fmt.Errorf("write certificate: %w", err)
	}
	return nil
}

func writeFileAtomic(target string, data []byte, perm os.FileMode) error {
	tmp := target + ".tmp"
	if err := os.WriteFile(tmp, data, perm); err != nil {
		return err
	}
	if err := os.Chmod(tmp, perm); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, target)
}

func fileNonEmpty(p string) bool {
	st, err := os.Stat(p)
	return err == nil && !st.IsDir() && st.Size() > 0
}
