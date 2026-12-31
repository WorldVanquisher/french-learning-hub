package sqlite

import (
	"database/sql"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"french-learning-app/migrations"
)

// A newer database is a current one whose ledger also records names this
// binary does not ship. The rows are synthetic; no file exists under
// migrations/ for them.
const (
	flhxFutureA = "998_flhx_future.sql"
	flhxFutureB = "999_flhx_future.sql"
)

// flhxExec runs statements on the database at path without migrating it.
func flhxExec(t *testing.T, path string, stmts ...string) {
	t.Helper()
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, q := range stmts {
		if _, err := db.Exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
}

// flhxRecord adds names to the ledger, in the order given.
func flhxRecord(t *testing.T, path string, names ...string) {
	t.Helper()
	for _, n := range names {
		flhxExec(t, path, `INSERT INTO schema_migrations (name) VALUES ('`+strings.ReplaceAll(n, "'", "''")+`')`)
	}
}

// flhxStatusJSON is the status as `flh-migrate status -json` encodes it.
func flhxStatusJSON(t *testing.T, st GateStatus) map[string]json.RawMessage {
	t.Helper()
	raw, err := json.Marshal(st)
	if err != nil {
		t.Fatal(err)
	}
	var out map[string]json.RawMessage
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestFLHXOps001_StatusCountsLedgerRowsAndNamesUnknown(t *testing.T) {
	at022 := embeddedCount(t)
	cases := []struct {
		name     string
		last     string
		rows     int
		extra    []string
		count    int
		wantLast string
		unknown  string
		decision string
	}{
		{"known ledger", at021, 1, nil, 21, at021, `[]`, "refused: migration_backup_required"},
		{"newer, unsorted rows", "zzz", 1, []string{flhxFutureB, flhxFutureA}, at022 + 2, flhxFutureB, `["998_flhx_future.sql","999_flhx_future.sql"]`, "up to date"},
		{"newer and pending", at021, 1, []string{flhxFutureB}, 22, flhxFutureB, `["999_flhx_future.sql"]`, "refused: migration_backup_required"},
		{"newer without learner data", "zzz", 0, []string{flhxFutureB}, at022 + 1, flhxFutureB, `["999_flhx_future.sql"]`, "up to date"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "app.db")
			buildAt(t, path, c.last, c.rows)
			flhxRecord(t, path, c.extra...)
			st, err := InspectGate(path, t.TempDir(), MigrateGate)
			if err != nil {
				t.Fatal(err)
			}
			if st.LedgerCount != c.count || st.LedgerLast != c.wantLast || st.Decision != c.decision {
				t.Errorf("count %d last %q decision %q, want %d %q %q", st.LedgerCount, st.LedgerLast, st.Decision, c.count, c.wantLast, c.decision)
			}
			if got := string(flhxStatusJSON(t, st)["unknown"]); got != c.unknown {
				t.Errorf("unknown = %s, want %s", got, c.unknown)
			}
		})
	}
}

func TestFLHXOps002_MissingDatabaseStatusIsComplete(t *testing.T) {
	shipped, err := fs.ReadDir(migrations.Files, ".")
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, e := range shipped {
		if strings.HasSuffix(e.Name(), ".sql") {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)
	want, _ := json.Marshal(names)
	for _, policy := range []MigratePolicy{MigrateGate, MigrateApply} {
		dir := t.TempDir()
		st, err := InspectGate(filepath.Join(dir, "app.db"), t.TempDir(), policy)
		if err != nil {
			t.Fatal(err)
		}
		got := flhxStatusJSON(t, st)
		for key, value := range map[string]string{
			"pending": string(want), "unknown": `[]`, "ledger_count": "0", "ledger_last": `""`,
			"learner_data": "false", "decision": `"new database: migrations apply"`,
		} {
			if string(got[key]) != value {
				t.Errorf("policy %d: %s = %s, want %s", policy, key, got[key], value)
			}
		}
		if left, _ := os.ReadDir(dir); len(left) != 0 {
			t.Errorf("status created %v", left)
		}
	}
}

func TestFLHXOps003_MarkerRecordsTheBackupsLedger(t *testing.T) {
	cases := []struct {
		name  string
		last  string
		extra []string
		count int
		want  string
	}{
		{"older database", at021, nil, 21, at021},
		{"newer database", "zzz", []string{flhxFutureB, flhxFutureA}, embeddedCount(t) + 2, flhxFutureB},
		{"newer with a migration pending", at021, []string{flhxFutureB}, 22, flhxFutureB},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, "app.db")
			buildAt(t, path, c.last, 1)
			flhxRecord(t, path, c.extra...)
			backup := filepath.Join(dir, "flh-20261125T000000Z")
			backupOf(t, path, backup)
			m, err := WriteBackupMarker(path, backup, t.TempDir(), time.Date(2026, 11, 25, 0, 0, 0, 0, time.UTC))
			if err != nil {
				t.Fatal(err)
			}
			if m.LedgerCount != c.count || m.LedgerLast != c.want {
				t.Errorf("marker ledger %d %q, want %d %q", m.LedgerCount, m.LedgerLast, c.count, c.want)
			}
			raw, err := os.ReadFile(MarkerPath(path))
			if err != nil {
				t.Fatal(err)
			}
			var stored BackupMarker
			if err := json.Unmarshal(raw, &stored); err != nil || stored.LedgerCount != c.count || stored.LedgerLast != c.want {
				t.Errorf("stored marker %s %v", raw, err)
			}
			// The format and the matching rule are unchanged.
			if stored.Format != BackupMarkerFormat || !CheckBackupMarker(path).Matches {
				t.Errorf("marker does not match: %+v", CheckBackupMarker(path))
			}
		})
	}
}

func TestFLHXOps004_OpeningANewerDatabaseWarnsOnce(t *testing.T) {
	// warnings returns the logged lines that name an unknown migration.
	open := func(t *testing.T, path string, policy MigratePolicy) (lines []string, err error) {
		t.Helper()
		log := &logSink{}
		db, err := OpenWithOptions(path, OpenOptions{Migrate: policy, Logf: log.logf})
		if err == nil {
			db.Close()
		}
		return log.lines, err
	}
	checkWarning := func(t *testing.T, line, path string) {
		t.Helper()
		for _, want := range []string{"2 migration(s) unknown to this program", flhxFutureA + ", " + flhxFutureB} {
			if !strings.Contains(line, want) {
				t.Errorf("warning lacks %q: %q", want, line)
			}
		}
		// No path and no row content.
		for _, banned := range []string{path, filepath.Dir(path), "app.db", "synthetic 0", "\n"} {
			if strings.Contains(line, banned) {
				t.Errorf("warning contains %q: %q", banned, line)
			}
		}
	}

	t.Run("newer database", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "app.db")
		buildAt(t, path, "zzz", 1)
		flhxRecord(t, path, flhxFutureB, flhxFutureA)
		before := ledgerNames(t, path)
		for _, policy := range []MigratePolicy{MigrateGate, MigrateApply} {
			lines, err := open(t, path, policy)
			if err != nil {
				t.Fatalf("newer database refused: %v", err)
			}
			if len(lines) != 1 {
				t.Fatalf("want one line, got %q", lines)
			}
			checkWarning(t, lines[0], path)
		}
		if after := ledgerNames(t, path); strings.Join(after, ",") != strings.Join(before, ",") {
			t.Errorf("ledger changed: %v -> %v", before, after)
		}
		// A nil Logf is fine.
		db, err := OpenWithOptions(path, OpenOptions{Migrate: MigrateGate})
		if err != nil {
			t.Fatal(err)
		}
		db.Close()
	})

	// With a migration also pending the gate decides as before, either way
	// after the one warning.
	t.Run("newer and pending, refused", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "app.db")
		buildAt(t, path, at021, 1)
		flhxRecord(t, path, flhxFutureA, flhxFutureB)
		lines, err := open(t, path, MigrateGate)
		var refused *MigrationRefusedError
		if !errors.As(err, &refused) || len(refused.Pending) != 3 {
			t.Fatalf("want a refusal for 022, 025 and 026, got %v", err)
		}
		if len(lines) != 1 {
			t.Fatalf("want one line, got %q", lines)
		}
		checkWarning(t, lines[0], path)
	})
	t.Run("newer and pending, applied", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "app.db")
		buildAt(t, path, at021, 1)
		flhxRecord(t, path, flhxFutureA, flhxFutureB)
		lines, err := open(t, path, MigrateApply)
		if err != nil {
			t.Fatal(err)
		}
		if len(lines) != 2 || !strings.Contains(lines[1], "without a backup check") {
			t.Fatalf("want the warning and the gate's line, got %q", lines)
		}
		checkWarning(t, lines[0], path)
	})

	t.Run("unprintable name stays on one line", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "app.db")
		buildAt(t, path, "zzz", 0)
		flhxRecord(t, path, "999_x.sql\nforged line")
		lines, err := open(t, path, MigrateGate)
		if err != nil || len(lines) != 1 || strings.Contains(lines[0], "\n") {
			t.Fatalf("lines %q err %v", lines, err)
		}
	})

	t.Run("known ledgers are silent", func(t *testing.T) {
		fresh := filepath.Join(t.TempDir(), "new.db")
		for range 2 { // a new file, then the same file up to date
			if lines, err := open(t, fresh, MigrateGate); err != nil || len(lines) != 0 {
				t.Fatalf("lines %q err %v", lines, err)
			}
		}
		older := filepath.Join(t.TempDir(), "older.db")
		buildAt(t, older, at021, 0)
		if lines, err := open(t, older, MigrateGate); err != nil || len(lines) != 0 {
			t.Fatalf("older: lines %q err %v", lines, err)
		}
	})
}
