package main

import (
	"database/sql"
	"encoding/json"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"testing"

	"french-learning-app/internal/storage/sqlite"
	"french-learning-app/migrations"
)

// newer returns a current database holding one entry whose ledger also
// records the given names, which this binary does not ship.
func newer(t *testing.T, names ...string) (path string, shipped int) {
	t.Helper()
	path = filepath.Join(t.TempDir(), "app.db")
	db, err := sqlite.OpenWithOptions(path, sqlite.OpenOptions{Migrate: sqlite.MigrateApply})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`INSERT INTO learning_entries (original_input, original_context, created_at, updated_at) VALUES ('x', '', '2026-11-22T00:00:00Z', '2026-11-22T00:00:00Z')`); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT COUNT(*) FROM schema_migrations`).Scan(&shipped); err != nil && err != sql.ErrNoRows {
		t.Fatal(err)
	}
	for _, n := range names {
		if _, err := db.Exec(`INSERT INTO schema_migrations (name) VALUES (?)`, n); err != nil {
			t.Fatal(err)
		}
	}
	return path, shipped
}

func TestFLHXOps001_StatusNamesUnknownMigrations(t *testing.T) {
	path, shipped := newer(t, "999_flhx_future.sql", "998_flhx_future.sql")
	code, out, errOut := runCmd("status", "-db", path)
	if code != 0 {
		t.Fatalf("code %d\n%s%s", code, out, errOut)
	}
	for _, want := range []string{
		"ledger: " + strconv.Itoa(shipped+2) + " applied, last 999_flhx_future.sql\n",
		"pending: 0 \n",
		"unknown to this binary: 998_flhx_future.sql 999_flhx_future.sql\n",
		"server would: up to date\n",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("status lacks %q:\n%s", want, out)
		}
	}
	code, out, _ = runCmd("status", "-db", path, "-json")
	var st struct {
		LedgerCount int      `json:"ledger_count"`
		Unknown     []string `json:"unknown"`
	}
	if err := json.Unmarshal([]byte(out), &st); err != nil || code != 0 {
		t.Fatalf("json: %d %v\n%s", code, err, out)
	}
	if st.LedgerCount != shipped+2 || strings.Join(st.Unknown, " ") != "998_flhx_future.sql 999_flhx_future.sql" {
		t.Errorf("json %+v, shipped %d", st, shipped)
	}

	known, _ := newer(t)
	code, out, _ = runCmd("status", "-db", known)
	if code != 0 || !strings.Contains(out, "unknown to this binary: none\n") {
		t.Errorf("known ledger: %d\n%s", code, out)
	}
	if _, out, _ = runCmd("status", "-db", known, "-json"); !strings.Contains(out, `"unknown": []`) {
		t.Errorf("known ledger json:\n%s", out)
	}
}

// A ledger name is database content: it must not forge a second status line.
func TestFLHXOps001_UnprintableLedgerNameStaysOnOneLine(t *testing.T) {
	path, _ := newer(t, "999_x.sql\nserver would: forged")
	_, out, _ := runCmd("status", "-db", path)
	if strings.Contains(out, "\nserver would: forged") || !strings.Contains(out, `unknown to this binary: "999_x.sql\nserver would: forged"`) {
		t.Errorf("status:\n%s", out)
	}
}

func TestFLHXOps002_MissingDatabaseStatusListsEveryMigration(t *testing.T) {
	entries, err := fs.ReadDir(migrations.Files, ".")
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".sql") {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)
	dir := t.TempDir()
	path := filepath.Join(dir, "app.db")
	code, out, errOut := runCmd("status", "-db", path)
	if code != 0 {
		t.Fatalf("code %d\n%s%s", code, out, errOut)
	}
	for _, want := range []string{
		"ledger: 0 applied, last none\n",
		"pending: " + strconv.Itoa(len(names)) + " " + strings.Join(names, " ") + "\n",
		"unknown to this binary: none\n",
		"server would: new database: migrations apply\n",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("status lacks %q:\n%s", want, out)
		}
	}
	code, out, _ = runCmd("status", "-db", path, "-json")
	if code != 0 || strings.Contains(out, "null") || !strings.Contains(out, `"unknown": []`) || !strings.Contains(out, names[0]) {
		t.Errorf("json: %d\n%s", code, out)
	}
	if left, _ := os.ReadDir(dir); len(left) != 0 {
		t.Errorf("status created %v", left)
	}
}
