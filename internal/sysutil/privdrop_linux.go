//go:build linux

package sysutil

import (
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"syscall"
)

// EnsureDirOwnership creates dir if needed and, when running as root with a
// non-zero target uid/gid, updates ownership recursively so the process can
// read/write SQLite and backups after dropping privileges.
func EnsureDirOwnership(dir string, uid, gid int) error {
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return err
	}
	if os.Geteuid() != 0 || uid <= 0 || gid <= 0 {
		return nil
	}
	return filepath.WalkDir(dir, func(p string, _ fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return nil
		}
		_ = os.Lchown(p, uid, gid)
		return nil
	})
}

// DropPrivileges permanently drops root privileges to uid:gid on Linux.
// Since Go 1.16, syscall.Setgroups/Setgid/Setuid apply across all OS threads
// via allThreadsSyscall. Must be invoked after loading read-only root-owned
// TLS certificates into memory and preparing writable data directories.
func DropPrivileges(uid, gid int) error {
	if os.Geteuid() != 0 {
		return nil
	}
	if uid <= 0 || gid <= 0 {
		return nil
	}
	if err := syscall.Setgroups([]int{gid}); err != nil {
		return fmt.Errorf("setgroups(%d): %w", gid, err)
	}
	if err := syscall.Setgid(gid); err != nil {
		return fmt.Errorf("setgid(%d): %w", gid, err)
	}
	if err := syscall.Setuid(uid); err != nil {
		return fmt.Errorf("setuid(%d): %w", uid, err)
	}
	log.Printf("[nav] Dropped process privileges from root to uid=%d gid=%d", uid, gid)
	return nil
}
