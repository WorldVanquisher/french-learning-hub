package main

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"french-learning-app/internal/storage/sqlite"
)

// populated returns a current database holding one entry, after rolling its
// ledger back by one row so exactly two migrations (022, 025) look pending.
func populated(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "app.db")
	db, err := sqlite.OpenWithOptions(path, sqlite.OpenOptions{Migrate: sqlite.MigrateApply})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO learning_entries (original_input, original_context, created_at, updated_at) VALUES ('x', '', '2026-11-22T00:00:00Z', '2026-11-22T00:00:00Z')`); err != nil {
		t.Fatal(err)
	}
	// Drop 022's, 025's and 026's tables and ledger rows: the database is then at 021.
	for _, q := range []string{`DROP TABLE saved_phrase_events`, `DROP TABLE saved_phrases`, `DROP TABLE vocabulary_examples`, `DROP TABLE vocabulary_marks`, `DROP TABLE content_error_reports`, `DELETE FROM schema_migrations WHERE name IN ('022_vocabulary.sql', '025_content_error_reports.sql', '026_saved_phrases.sql')`} {
		if _, err := db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	db.Close()
	return path
}

func runCmd(args ...string) (int, string, string) {
	var out, errb bytes.Buffer
	code := run(args, &out, &errb, func(string) string { return "" }, func() time.Time { return time.Date(2026, 11, 22, 0, 0, 0, 0, time.UTC) })
	return code, out.String(), errb.String()
}

func TestStatusReportsRefusal(t *testing.T) {
	path := populated(t)
	code, out, _ := runCmd("status", "-db", path)
	if code != 1 || !strings.Contains(out, "pending: 3 022_vocabulary.sql 025_content_error_reports.sql 026_saved_phrases.sql") || !strings.Contains(out, "server would: refused: migration_backup_required") {
		t.Fatalf("code %d\n%s", code, out)
	}
}

func TestMarkBackupThenStatusAllows(t *testing.T) {
	path := populated(t)
	backup := filepath.Join(t.TempDir(), "flh-20261122T000000Z")
	os.Mkdir(backup, 0o700)
	var sums strings.Builder
	for _, suffix := range []string{"", "-wal"} {
		raw, err := os.ReadFile(path + suffix)
		if err != nil {
			continue
		}
		os.WriteFile(filepath.Join(backup, "app.db"+suffix), raw, 0o600)
	}
	// sha256sum-style lines.
	for _, n := range []string{"app.db", "app.db-wal"} {
		p := filepath.Join(backup, n)
		if _, err := os.Stat(p); err != nil {
			continue
		}
		fmt.Fprintf(&sums, "%s  %s\n", sha(t, p), n)
	}
	os.WriteFile(filepath.Join(backup, "SHA256SUMS"), []byte(sums.String()), 0o600)

	code, out, errOut := runCmd("mark-backup", "-db", path, "-backup", backup)
	if code != 0 || !strings.Contains(out, "verified backup flh-20261122T000000Z (ledger 21, last 021_listening_authored_scripts.sql)") {
		t.Fatalf("mark: %d %s %s", code, out, errOut)
	}
	code, out, _ = runCmd("status", "-db", path)
	if code != 0 || !strings.Contains(out, "backup marker matches: migrations apply") {
		t.Fatalf("status after mark: %d\n%s", code, out)
	}
}

func TestUsageAndBadEnv(t *testing.T) {
	if code, _, _ := runCmd(); code != 2 {
		t.Fatal("no args")
	}
	if code, _, _ := runCmd("mark-backup", "-db", "x"); code != 2 {
		t.Fatal("mark without -backup")
	}
	var out, errb bytes.Buffer
	if code := run([]string{"status", "-db", "x"}, &out, &errb, func(string) string { return "yes" }, time.Now); code != 2 {
		t.Fatalf("bad FLH_MIGRATE: %d", code)
	}
}

func sha(t *testing.T, p string) string {
	t.Helper()
	raw, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	return fmt.Sprintf("%x", sha256.Sum256(raw))
}
