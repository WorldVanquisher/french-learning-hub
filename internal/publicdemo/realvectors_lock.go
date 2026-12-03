package publicdemo

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Embed reads the work state once and rewrites it whole, so two runs on one
// work directory would overwrite each other's accounting and exceed the budget.
// <work>.lock, created exclusively, admits one at a time. It sits beside the
// directory because a new work directory must be empty. It is never taken over:
// a killed run leaves it, and the operator deletes it.

// workLockPath names the lock beside workDir; different spellings of one
// directory (a trailing slash, a relative path, a symlink) share it.
func workLockPath(workDir string) (string, error) {
	dir, err := filepath.Abs(workDir)
	if err != nil {
		return "", err
	}
	if real, err := filepath.EvalSymlinks(dir); err == nil {
		dir = real
	} else if parent, err := filepath.EvalSymlinks(filepath.Dir(dir)); err == nil {
		dir = filepath.Join(parent, filepath.Base(dir))
	}
	return dir + ".lock", nil
}

// lockWork creates the lock and returns the function that removes it.
func lockWork(workDir string) (func(), error) {
	path, err := workLockPath(workDir)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, fmt.Errorf("cannot create lock file %s; nothing was sent: %w", path, err)
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
	if errors.Is(err, os.ErrExist) {
		holder := "holder not recorded"
		if b, err := os.ReadFile(path); err == nil && len(b) <= 200 && strings.TrimSpace(string(b)) != "" {
			holder = strings.TrimSpace(string(b))
		}
		return nil, fmt.Errorf("lock file %s exists (%s): another embed run may be using this work directory. Nothing was sent. "+
			"Confirm that no embed run is still using it, then delete the lock file and rerun", path, holder)
	}
	if err != nil {
		return nil, fmt.Errorf("cannot create lock file %s; nothing was sent: %w", path, err)
	}
	_, err = fmt.Fprintf(f, "pid %d started %s\n", os.Getpid(), time.Now().UTC().Format(time.RFC3339))
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		_ = os.Remove(path)
		return nil, fmt.Errorf("cannot write lock file %s; nothing was sent: %w", path, err)
	}
	return func() { _ = os.Remove(path) }, nil
}
