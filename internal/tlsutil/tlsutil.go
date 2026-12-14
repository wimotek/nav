package tlsutil

import (
	"bytes"
	"crypto/rand"
	"crypto/rsa"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"fmt"
	"log"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	maxCertFileBytes  = 2 * 1024 * 1024
	reloadMinInterval = 5 * time.Minute
)

type LoadOptions struct {
	ExplicitCertFile string
	ExplicitKeyFile  string
	CertsDir         string
	DataDir          string
	CommonName       string
}

// CertManager holds a loaded tls.Certificate in memory so the server can safely
// drop root privileges after reading root-owned (e.g. Baota/Let's Encrypt 0600)
// mounted certificates. If files remain readable after privilege drop, it also
// checks for certificate renewals periodically.
type CertManager struct {
	mu          sync.RWMutex
	cert        *tls.Certificate
	certPath    string
	keyPath     string
	source      string // "mounted" | "self-signed"
	lastModTime time.Time
	lastChecked time.Time
}

func (m *CertManager) CertPath() string { return m.certPath }
func (m *CertManager) KeyPath() string  { return m.keyPath }
func (m *CertManager) Source() string   { return m.source }

// GetCertificate satisfies tls.Config.GetCertificate and serves the in-memory certificate.
func (m *CertManager) GetCertificate(_ *tls.ClientHelloInfo) (*tls.Certificate, error) {
	m.mu.RLock()
	cert := m.cert
	lastChecked := m.lastChecked
	certPath := m.certPath
	keyPath := m.keyPath
	lastMod := m.lastModTime
	m.mu.RUnlock()

	if time.Since(lastChecked) >= reloadMinInterval && certPath != "" && keyPath != "" {
		m.maybeReload(certPath, keyPath, lastMod)
		m.mu.RLock()
		cert = m.cert
		m.mu.RUnlock()
	}

	if cert == nil {
		return nil, errors.New("no TLS certificate loaded")
	}
	return cert, nil
}

func (m *CertManager) maybeReload(certPath, keyPath string, prevMod time.Time) {
	m.mu.Lock()
	m.lastChecked = time.Now()
	m.mu.Unlock()

	stC, errC := os.Stat(certPath)
	stK, errK := os.Stat(keyPath)
	if errC != nil || errK != nil {
		// Expected after dropping privileges when mounted files are root:root 0600.
		return
	}
	latestMod := stC.ModTime()
	if stK.ModTime().After(latestMod) {
		latestMod = stK.ModTime()
	}
	if !latestMod.After(prevMod) {
		return
	}
	loaded, err := loadKeyPair(certPath, keyPath)
	if err != nil {
		return
	}
	m.mu.Lock()
	m.cert = loaded
	m.lastModTime = latestMod
	m.mu.Unlock()
	logLoadedCert("Reloaded updated TLS certificate", certPath, keyPath, loaded)
}

// LoadTLSManager discovers and loads mounted TLS certificates into memory,
// or falls back to generating/reusing a self-signed certificate in <DataDir>/certs.
// It never attempts to write to CertsDir.
func LoadTLSManager(opts LoadOptions) (*CertManager, error) {
	// 1. Explicit NAV_TLS_CERT_FILE / NAV_TLS_KEY_FILE
	if opts.ExplicitCertFile != "" || opts.ExplicitKeyFile != "" {
		if opts.ExplicitCertFile == "" || opts.ExplicitKeyFile == "" {
			return nil, errors.New("both NAV_TLS_CERT_FILE and NAV_TLS_KEY_FILE must be set together")
		}
		loaded, err := loadKeyPair(opts.ExplicitCertFile, opts.ExplicitKeyFile)
		if err != nil {
			return nil, fmt.Errorf("load explicit TLS cert/key (%s, %s): %w", opts.ExplicitCertFile, opts.ExplicitKeyFile, err)
		}
		logLoadedCert("Loaded explicit TLS certificate", opts.ExplicitCertFile, opts.ExplicitKeyFile, loaded)
		return newCertManager(loaded, opts.ExplicitCertFile, opts.ExplicitKeyFile, "mounted"), nil
	}

	// 2. Mounted read-only certificates in CertsDir (supports Baota, Let's Encrypt, 1Panel, Nginx, etc.)
	if strings.TrimSpace(opts.CertsDir) != "" {
		if certPath, keyPath, loaded, ok := discoverMountedPair(opts.CertsDir, opts.CommonName); ok {
			logLoadedCert("Loaded mounted TLS certificate", certPath, keyPath, loaded)
			return newCertManager(loaded, certPath, keyPath, "mounted"), nil
		}
	}

	// 3. Fallback: self-signed certificate inside writable <DataDir>/certs
	fallbackDir := filepath.Join(opts.DataDir, "certs")
	if err := os.MkdirAll(fallbackDir, 0o750); err != nil {
		return nil, fmt.Errorf("create fallback certs dir %s: %w", fallbackDir, err)
	}

	fallbackCert := filepath.Join(fallbackDir, "fullchain.pem")
	fallbackKey := filepath.Join(fallbackDir, "privkey.pem")
	if fileNonEmpty(fallbackCert) && fileNonEmpty(fallbackKey) {
		if loaded, err := loadKeyPair(fallbackCert, fallbackKey); err == nil {
			logLoadedCert("Using cached self-signed TLS certificate", fallbackCert, fallbackKey, loaded)
			return newCertManager(loaded, fallbackCert, fallbackKey, "self-signed"), nil
		}
	}

	cn := strings.TrimSpace(opts.CommonName)
	if cn == "" {
		cn = "nav.local"
	}

	log.Printf("[nav] No valid mounted certificates found in %s; generating self-signed TLS certificate in %s (CN=%s)...", opts.CertsDir, fallbackDir, cn)
	if err := generateSelfSignedCert(fallbackCert, fallbackKey, cn); err != nil {
		return nil, fmt.Errorf("generate self-signed TLS certificate: %w", err)
	}
	loaded, err := loadKeyPair(fallbackCert, fallbackKey)
	if err != nil {
		return nil, fmt.Errorf("load generated self-signed TLS certificate: %w", err)
	}
	logLoadedCert("Generated self-signed TLS certificate", fallbackCert, fallbackKey, loaded)
	return newCertManager(loaded, fallbackCert, fallbackKey, "self-signed"), nil
}

// EnsureTLSCertificates locates mounted read-only TLS certificates in roCertsDir,
// or falls back to a self-signed certificate stored inside writable <dataDir>/certs.
// Kept for compatibility with callers and tests expecting file paths.
func EnsureTLSCertificates(roCertsDir, dataDir, commonName string) (certPath string, keyPath string, err error) {
	mgr, err := LoadTLSManager(LoadOptions{
		CertsDir:   roCertsDir,
		DataDir:    dataDir,
		CommonName: commonName,
	})
	if err != nil {
		return "", "", err
	}
	return mgr.CertPath(), mgr.KeyPath(), nil
}

func newCertManager(cert *tls.Certificate, certPath, keyPath, source string) *CertManager {
	var modTime time.Time
	if st, err := os.Stat(certPath); err == nil {
		modTime = st.ModTime()
	}
	if st, err := os.Stat(keyPath); err == nil && st.ModTime().After(modTime) {
		modTime = st.ModTime()
	}
	return &CertManager{
		cert:        cert,
		certPath:    certPath,
		keyPath:     keyPath,
		source:      source,
		lastModTime: modTime,
		lastChecked: time.Now(),
	}
}

func discoverMountedPair(dir, commonName string) (string, string, *tls.Certificate, bool) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsPermission(err) {
			log.Printf("[nav] TLS WARNING: permission denied reading %s (euid=%d): %v. "+
				"Baota/Let's Encrypt certs are typically root:root 0600 — do NOT force 'user: 1000:1000' on the container "+
				"(nav reads mounted certs at startup and automatically drops privileges to PUID/PGID).",
				dir, os.Geteuid(), err)
		} else if !os.IsNotExist(err) {
			log.Printf("[nav] TLS WARNING: cannot inspect %s: %v", dir, err)
		}
		return "", "", nil, false
	}

	if c, k, loaded, ok := discoverPairInDir(dir); ok {
		return c, k, loaded, true
	}

	// Check 1-level subdirectories (e.g. user mounted /www/server/panel/vhost/cert directly)
	var subdirs []string
	for _, e := range entries {
		if e.IsDir() {
			subdirs = append(subdirs, e.Name())
		}
	}
	sort.Strings(subdirs)
	// Prioritize subdir matching configured CommonName if present
	if cn := strings.ToLower(strings.TrimSpace(commonName)); cn != "" {
		for i, name := range subdirs {
			if strings.EqualFold(name, cn) {
				subdirs[0], subdirs[i] = subdirs[i], subdirs[0]
				break
			}
		}
	}
	for _, sub := range subdirs {
		subPath := filepath.Join(dir, sub)
		if c, k, loaded, ok := discoverPairInDir(subPath); ok {
			return c, k, loaded, true
		}
	}
	return "", "", nil, false
}

func discoverPairInDir(dir string) (string, string, *tls.Certificate, bool) {
	namedCandidates := [][2]string{
		{"fullchain.pem", "privkey.pem"},
		{"fullchain.cer", "privkey.key"},
		{"fullchain.cer", "privkey.pem"},
		{"fullchain", "prikey"},
		{"cert.pem", "key.pem"},
		{"ssl.pem", "ssl.key"},
		{"server.crt", "server.key"},
		{"server.pem", "server.key"},
		{"tls.crt", "tls.key"},
		{"certificate.crt", "private.key"},
	}

	for _, pair := range namedCandidates {
		cPath := filepath.Join(dir, pair[0])
		kPath := filepath.Join(dir, pair[1])
		cExists := inspectCandidatePath(cPath)
		kExists := inspectCandidatePath(kPath)
		if !cExists || !kExists {
			continue
		}
		loaded, err := loadKeyPair(cPath, kPath)
		if err != nil {
			log.Printf("[nav] TLS WARNING: found certificate pair (%s, %s) but failed to load (euid=%d): %v",
				cPath, kPath, os.Geteuid(), err)
			continue
		}
		return cPath, kPath, loaded, true
	}

	// Dynamic PEM scan fallback: supports domain-named certs like example.com.pem + example.com.key
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsPermission(err) {
			log.Printf("[nav] TLS WARNING: permission denied reading %s (euid=%d): %v", dir, os.Geteuid(), err)
		}
		return "", "", nil, false
	}

	type pemFile struct {
		path string
		data []byte
	}
	var certFiles []pemFile
	var keyFiles []pemFile

	scanned := 0
	for _, e := range entries {
		if e.IsDir() || scanned >= 64 {
			continue
		}
		p := filepath.Join(dir, e.Name())
		st, statErr := os.Stat(p)
		if statErr != nil {
			if os.IsPermission(statErr) {
				log.Printf("[nav] TLS WARNING: permission denied accessing %s (euid=%d): %v", p, os.Geteuid(), statErr)
			} else if lstat, lerr := os.Lstat(p); lerr == nil && lstat.Mode()&os.ModeSymlink != 0 {
				log.Printf("[nav] TLS WARNING: dangling symlink %s (if mounting Certbot live/, also mount archive/ or copy dereferenced files)", p)
			}
			continue
		}
		if st.IsDir() || st.Size() == 0 || st.Size() > maxCertFileBytes {
			continue
		}
		scanned++
		data, readErr := os.ReadFile(p)
		if readErr != nil {
			if os.IsPermission(readErr) {
				log.Printf("[nav] TLS WARNING: permission denied reading %s (euid=%d): %v", p, os.Geteuid(), readErr)
			}
			continue
		}
		if bytes.Contains(data, []byte("BEGIN CERTIFICATE")) {
			certFiles = append(certFiles, pemFile{path: p, data: data})
		}
		if bytes.Contains(data, []byte("PRIVATE KEY-----")) {
			keyFiles = append(keyFiles, pemFile{path: p, data: data})
		}
	}

	for _, cf := range certFiles {
		for _, kf := range keyFiles {
			pair, err := tls.X509KeyPair(cf.data, kf.data)
			if err != nil {
				continue
			}
			return cf.path, kf.path, &pair, true
		}
	}

	return "", "", nil, false
}

func inspectCandidatePath(p string) bool {
	st, err := os.Stat(p)
	if err == nil {
		return !st.IsDir() && st.Size() > 0
	}
	if os.IsPermission(err) {
		log.Printf("[nav] TLS WARNING: permission denied accessing %s (euid=%d): %v", p, os.Geteuid(), err)
		return false
	}
	if lstat, lerr := os.Lstat(p); lerr == nil && lstat.Mode()&os.ModeSymlink != 0 {
		log.Printf("[nav] TLS WARNING: dangling symlink at %s — target is missing inside container", p)
	}
	return false
}

func loadKeyPair(certPath, keyPath string) (*tls.Certificate, error) {
	certPEM, err := os.ReadFile(certPath)
	if err != nil {
		return nil, err
	}
	keyPEM, err := os.ReadFile(keyPath)
	if err != nil {
		return nil, err
	}
	pair, err := tls.X509KeyPair(certPEM, keyPEM)
	if err != nil {
		return nil, err
	}
	if len(pair.Certificate) > 0 {
		if leaf, parseErr := x509.ParseCertificate(pair.Certificate[0]); parseErr == nil {
			pair.Leaf = leaf
		}
	}
	return &pair, nil
}

func logLoadedCert(prefix, certPath, keyPath string, cert *tls.Certificate) {
	cn := "unknown"
	issuer := "unknown"
	expires := "unknown"
	if cert != nil {
		leaf := cert.Leaf
		if leaf == nil && len(cert.Certificate) > 0 {
			leaf, _ = x509.ParseCertificate(cert.Certificate[0])
		}
		if leaf != nil {
			cn = leaf.Subject.CommonName
			if cn == "" && len(leaf.DNSNames) > 0 {
				cn = leaf.DNSNames[0]
			}
			issuer = leaf.Issuer.CommonName
			if issuer == "" && len(leaf.Issuer.Organization) > 0 {
				issuer = leaf.Issuer.Organization[0]
			}
			expires = leaf.NotAfter.UTC().Format("2006-01-02")
		}
	}
	log.Printf("[nav] %s (cert=%s, key=%s, CN=%s, Issuer=%s, Expires=%s)", prefix, certPath, keyPath, cn, issuer, expires)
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
