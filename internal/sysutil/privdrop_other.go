//go:build !linux

package sysutil

import "os"

func EnsureDirOwnership(dir string, _, _ int) error {
	return os.MkdirAll(dir, 0o750)
}

func DropPrivileges(_, _ int) error {
	return nil
}
