package data

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"nav/internal/config"
)

// The test binary doubles as a fake mysqldump: no external database is needed
// to verify that a real dump file is produced atomically.
func TestMain(m *testing.M) {
	if os.Getenv("NAV_FAKE_DUMP") == "1" {
		_, _ = os.Stdout.WriteString("-- fake consistent dump\n")
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func TestMySQLBackupCreatesDump(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "nav-test.sql")
	d := &DB{cfg: config.Config{
		MySQLDSN:      "nav:p%40ss@tcp(127.0.0.1:3306)/nav",
		MySQLDumpPath: os.Args[0],
	}}
	t.Setenv("NAV_FAKE_DUMP", "1")
	if err := d.mysqlBackup(path); err != nil {
		t.Fatalf("mysqlBackup: %v", err)
	}
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read dump: %v", err)
	}
	if !strings.Contains(string(b), "fake consistent dump") {
		t.Fatalf("unexpected dump content: %q", b)
	}
	if _, err := os.Stat(path + ".tmp"); !os.IsNotExist(err) {
		t.Fatalf("temporary dump file was not removed")
	}
}
