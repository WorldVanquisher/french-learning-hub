package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// A budget run reads OUT and OUT.ledger once and then counts in memory, so two
// runs on the same files would each spend the whole cap. OUT.lock, created
// exclusively before anything is read or repaired, admits one at a time. It is
// never taken over: a killed run leaves it, and the operator deletes it.

// A -out that is itself a symlink shares its target's lock.
func lockPath(outPath string) string {
	if fi, err := os.Lstat(outPath); err == nil && fi.Mode()&os.ModeSymlink != 0 {
		if real, err := filepath.EvalSymlinks(outPath); err == nil {
			outPath = real
		}
	}
	return outPath + ".lock"
}

// acquireLock creates OUT.lock and returns the function that removes it.
func acquireLock(outPath string, now time.Time) (func(), error) {
	path := lockPath(outPath)
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if errors.Is(err, os.ErrExist) {
		return nil, fmt.Errorf("lock file %s exists (%s): another budget-run may be using this -out. Nothing was sent. "+
			"Confirm that no budget-run is still using it, then delete the lock file and rerun", path, lockHolder(path))
	}
	if err != nil {
		return nil, fmt.Errorf("cannot create lock file %s; nothing was sent: %w", path, err)
	}
	_, err = fmt.Fprintf(f, "pid %d started %s\n", os.Getpid(), now.UTC().Format(time.RFC3339))
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		_ = os.Remove(path)
		return nil, fmt.Errorf("cannot write lock file %s; nothing was sent: %w", path, err)
	}
	return func() { _ = os.Remove(path) }, nil
}

// lockHolder is what the lock file says about the run that made it.
func lockHolder(path string) string {
	b, err := os.ReadFile(path)
	if s := strings.TrimSpace(string(b)); err == nil && s != "" && len(s) <= 200 {
		return s
	}
	return "holder not recorded"
}
