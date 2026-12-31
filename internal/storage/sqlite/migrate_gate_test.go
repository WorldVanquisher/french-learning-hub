package sqlite

import (
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"french-learning-app/migrations"
)

// openApplying opens a test database with FLH_MIGRATE=apply semantics: the
// upgrade tests migrate populated older databases on purpose.
func openApplying(t *testing.T, path string) (*sql.DB, error) {
	t.Helper()
	return OpenWithOptions(path, OpenOptions{Migrate: MigrateApply})
}

// buildAt creates a database at path with every migration up to and
// including last applied and recorded, and rows learning entries.
func buildAt(t *testing.T, path, last string, rows int) {
	t.Helper()
	db, err := sql.Open("sqlite", fmt.Sprintf("file:%s?_pragma=journal_mode(WAL)&_pragma=foreign_keys(ON)", path))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(`CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`); err != nil {
		t.Fatal(err)
	}
	entries, err := fs.ReadDir(migrations.Files, ".")
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".sql") && e.Name() <= last {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)
	for _, n := range names {
		b, _ := fs.ReadFile(migrations.Files, n)
		if _, err := db.Exec(string(b)); err != nil {
			t.Fatalf("%s: %v", n, err)
		}
		if _, err := db.Exec(`INSERT INTO schema_migrations (name) VALUES (?)`, n); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < rows; i++ {
		if _, err := db.Exec(`INSERT INTO learning_entries (original_input, original_context, created_at, updated_at) VALUES (?, '', '2026-11-22T00:00:00Z', '2026-11-22T00:00:00Z')`,
			fmt.Sprintf("synthetic %d", i)); err != nil {
			t.Fatal(err)
		}
	}
	// Close checkpoints the WAL, like a stopped server.
}

const at021 = "021_listening_authored_scripts.sql"

func ledgerNames(t *testing.T, path string) []string {
	t.Helper()
	db, err := sql.Open("sqlite", "file:"+path+"?mode=ro")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	rows, err := db.Query(`SELECT name FROM schema_migrations ORDER BY name`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var n string
		rows.Scan(&n)
		out = append(out, n)
	}
	return out
}

func embeddedCount(t *testing.T) int {
	t.Helper()
	entries, _ := fs.ReadDir(migrations.Files, ".")
	n := 0
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".sql") {
			n++
		}
	}
	return n
}

// backupOf copies the stopped database files into dir with a SHA256SUMS
// file, like flh-daily.sh backup.
func backupOf(t *testing.T, dbPath, dir string) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	var sums strings.Builder
	for _, suffix := range []string{"", "-wal", "-shm"} {
		src := dbPath + suffix
		if _, err := os.Stat(src); err != nil {
			continue
		}
		dst := filepath.Join(dir, filepath.Base(src))
		if err := copyFile(src, dst); err != nil {
			t.Fatal(err)
		}
		s, _ := fileSHA256(dst)
		fmt.Fprintf(&sums, "%s  %s\n", s, filepath.Base(src))
	}
	if err := os.WriteFile(filepath.Join(dir, "SHA256SUMS"), []byte(sums.String()), 0o600); err != nil {
		t.Fatal(err)
	}
}

type logSink struct{ lines []string }

func (l *logSink) logf(format string, args ...any) {
	l.lines = append(l.lines, fmt.Sprintf(format, args...))
}

func TestMigrationGate_NewDatabaseMigrates(t *testing.T) {
	path := filepath.Join(t.TempDir(), "new.db")
	db, err := OpenWithOptions(path, OpenOptions{Migrate: MigrateGate})
	if err != nil {
		t.Fatalf("new database refused: %v", err)
	}
	db.Close()
	if got := len(ledgerNames(t, path)); got != embeddedCount(t) {
		t.Fatalf("ledger %d, want %d", got, embeddedCount(t))
	}
}

func TestMigrationGate_UpToDateDatabaseOpens(t *testing.T) {
	path := filepath.Join(t.TempDir(), "current.db")
	db, err := OpenWithOptions(path, OpenOptions{Migrate: MigrateApply})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO learning_entries (original_input, original_context, created_at, updated_at) VALUES ('x', '', '2026-11-22T00:00:00Z', '2026-11-22T00:00:00Z')`); err != nil {
		t.Fatal(err)
	}
	db.Close()
	log := &logSink{}
	db, err = OpenWithOptions(path, OpenOptions{Migrate: MigrateGate, Logf: log.logf})
	if err != nil {
		t.Fatalf("up-to-date database with data refused: %v", err)
	}
	db.Close()
	if len(log.lines) != 0 {
		t.Fatalf("no pending migration should log nothing, got %q", log.lines)
	}
}

func TestMigrationGate_PopulatedWithoutBackupIsRefused(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "app.db")
	buildAt(t, path, at021, 3)
	before := ledgerNames(t, path)

	db, err := OpenWithOptions(path, OpenOptions{Migrate: MigrateGate})
	if err == nil {
		db.Close()
		t.Fatal("populated database with pending migrations opened without a backup")
	}
	var refused *MigrationRefusedError
	if !errors.As(err, &refused) {
		t.Fatalf("want *MigrationRefusedError, got %T %v", err, err)
	}
	if refused.ReadinessReason() != "migration_backup_required" {
		t.Fatalf("reason %q", refused.ReadinessReason())
	}
	if len(refused.Pending) != 3 || refused.Pending[0] != "022_vocabulary.sql" || refused.Pending[1] != "025_content_error_reports.sql" || refused.Pending[2] != "026_saved_phrases.sql" {
		t.Fatalf("pending %v", refused.Pending)
	}
	msg := err.Error()
	for _, want := range []string{"022_vocabulary.sql", "bash scripts/daily/flh-daily.sh backup", "go run ./cmd/flh-migrate mark-backup -db " + path + " -backup <BACKUP_DIR>", "FLH_MIGRATE=apply", "no backup marker"} {
		if !strings.Contains(msg, want) {
			t.Errorf("refusal message lacks %q:\n%s", want, msg)
		}
	}
	if after := ledgerNames(t, path); strings.Join(after, ",") != strings.Join(before, ",") {
		t.Fatalf("refused open changed the ledger: %v -> %v", before, after)
	}
}

func TestMigrationGate_PopulatedWithMatchingBackupMigrates(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "data", "app.db")
	os.MkdirAll(filepath.Dir(path), 0o700)
	buildAt(t, path, at021, 3)
	backup := filepath.Join(dir, "data.backups", "flh-20261122T000000Z")
	backupOf(t, path, backup)

	m, err := WriteBackupMarker(path, backup, t.TempDir(), time.Date(2026, 11, 22, 0, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatalf("mark: %v", err)
	}
	if m.LedgerLast != at021 || m.LedgerCount != 21 || m.Backup != "flh-20261122T000000Z" {
		t.Fatalf("marker %+v", m)
	}
	st, _ := os.Stat(MarkerPath(path))
	if st.Mode().Perm() != 0o600 {
		t.Fatalf("marker mode %v", st.Mode().Perm())
	}
	log := &logSink{}
	db, err := OpenWithOptions(path, OpenOptions{Migrate: MigrateGate, Logf: log.logf})
	if err != nil {
		t.Fatalf("matching backup marker refused: %v", err)
	}
	var n int
	db.QueryRow(`SELECT COUNT(*) FROM learning_entries`).Scan(&n)
	db.Close()
	if n != 3 {
		t.Fatalf("entries %d", n)
	}
	if got := len(ledgerNames(t, path)); got != embeddedCount(t) {
		t.Fatalf("ledger %d after upgrade", got)
	}
	if len(log.lines) != 1 || !strings.Contains(log.lines[0], "verified backup marker (backup flh-20261122T000000Z)") {
		t.Fatalf("log %q", log.lines)
	}
}

func TestMigrationGate_ExplicitApplyMigrates(t *testing.T) {
	path := filepath.Join(t.TempDir(), "app.db")
	buildAt(t, path, at021, 2)
	log := &logSink{}
	db, err := OpenWithOptions(path, OpenOptions{Migrate: MigrateApply, Logf: log.logf})
	if err != nil {
		t.Fatalf("FLH_MIGRATE=apply refused: %v", err)
	}
	db.Close()
	if got := len(ledgerNames(t, path)); got != embeddedCount(t) {
		t.Fatalf("ledger %d", got)
	}
	if len(log.lines) != 1 || !strings.Contains(log.lines[0], "FLH_MIGRATE=apply") || !strings.Contains(log.lines[0], "without a backup check") {
		t.Fatalf("log %q", log.lines)
	}
}

func TestMigrationGate_EmptyOlderDatabaseMigrates(t *testing.T) {
	path := filepath.Join(t.TempDir(), "app.db")
	buildAt(t, path, at021, 0)
	db, err := OpenWithOptions(path, OpenOptions{Migrate: MigrateGate})
	if err != nil {
		t.Fatalf("schema without rows refused: %v", err)
	}
	db.Close()
}

func TestMigrationGate_StaleMarkerIsRefused(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "app.db")
	buildAt(t, path, at021, 1)
	backup := filepath.Join(dir, "b")
	backupOf(t, path, backup)
	if _, err := WriteBackupMarker(path, backup, t.TempDir(), time.Now()); err != nil {
		t.Fatal(err)
	}
	// A write after the backup: the marker must stop matching.
	raw, _ := sql.Open("sqlite", "file:"+path)
	if _, err := raw.Exec(`INSERT INTO learning_entries (original_input, original_context, created_at, updated_at) VALUES ('later', '', '2026-11-22T01:00:00Z', '2026-11-22T01:00:00Z')`); err != nil {
		t.Fatal(err)
	}
	raw.Close()
	_, err := OpenWithOptions(path, OpenOptions{Migrate: MigrateGate})
	var refused *MigrationRefusedError
	if !errors.As(err, &refused) || !strings.Contains(refused.Marker, "does not match") {
		t.Fatalf("stale marker: %v", err)
	}
}

func TestMigrationGate_PolicyFromEnv(t *testing.T) {
	for v, want := range map[string]MigratePolicy{"": MigrateGate, " ": MigrateGate, "apply": MigrateApply} {
		got, err := MigratePolicyFromEnv(func(string) string { return v })
		if err != nil || got != want {
			t.Errorf("%q -> %v %v", v, got, err)
		}
	}
	for _, v := range []string{"auto", "APPLY", "yes", "1"} {
		if _, err := MigratePolicyFromEnv(func(string) string { return v }); err == nil {
			t.Errorf("%q accepted", v)
		}
	}
}

func TestWriteBackupMarker_RefusesBadBackups(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "app.db")
	buildAt(t, path, at021, 1)

	cases := map[string]func(b string){
		"no SHA256SUMS": func(b string) { os.Remove(filepath.Join(b, "SHA256SUMS")) },
		"byte changed": func(b string) {
			raw, _ := os.ReadFile(filepath.Join(b, "app.db"))
			raw[len(raw)-1] ^= 0xff
			os.WriteFile(filepath.Join(b, "app.db"), raw, 0o600)
		},
		"path in SHA256SUMS": func(b string) {
			os.WriteFile(filepath.Join(b, "SHA256SUMS"), []byte(strings.Repeat("a", 64)+"  ../app.db\n"), 0o600)
		},
		"not the live database": func(b string) {
			other := filepath.Join(t.TempDir(), "app.db")
			buildAt(t, other, at021, 5)
			os.RemoveAll(b)
			backupOf(t, other, b)
		},
	}
	for name, spoil := range cases {
		t.Run(name, func(t *testing.T) {
			b := filepath.Join(t.TempDir(), "backup")
			backupOf(t, path, b)
			spoil(b)
			if _, err := WriteBackupMarker(path, b, t.TempDir(), time.Now()); err == nil {
				t.Fatal("bad backup marked")
			}
			if _, err := os.Stat(MarkerPath(path)); err == nil {
				t.Fatal("marker written for a bad backup")
			}
		})
	}
}

func TestInspectGate_Decisions(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "app.db")
	if st, err := InspectGate(path, t.TempDir(), MigrateGate); err != nil || !strings.HasPrefix(st.Decision, "new database") {
		t.Fatalf("new: %+v %v", st, err)
	}
	buildAt(t, path, at021, 1)
	before, _ := fileSHA256(path)
	st, err := InspectGate(path, t.TempDir(), MigrateGate)
	if err != nil || st.Decision != "refused: migration_backup_required" || !st.LearnerData || st.LedgerLast != at021 || len(st.Pending) != 3 {
		t.Fatalf("refused: %+v %v", st, err)
	}
	if after, _ := fileSHA256(path); after != before {
		t.Fatal("InspectGate changed the database")
	}
	if st, _ := InspectGate(path, t.TempDir(), MigrateApply); !strings.HasPrefix(st.Decision, "FLH_MIGRATE=apply") {
		t.Fatalf("apply: %+v", st)
	}
}
