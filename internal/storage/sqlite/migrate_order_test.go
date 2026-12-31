package sqlite

import (
	"database/sql"
	"fmt"
	"io/fs"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"

	"french-learning-app/migrations"
)

// The migrator applies, in file-name order, every file the ledger lacks. A database that
// already holds 022 + 025 + 026 (the daily one will) must still take a 023 that arrives
// later, and 025's and 026's rows must be exactly as they were. The fake 023 and 025 only
// create one small unrelated table each.

func realMigration(t *testing.T, name string) []byte {
	t.Helper()
	b, err := fs.ReadFile(migrations.Files, name)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// dumpTable returns every row of the table, in id order, as text.
func dumpTable(t *testing.T, db *sql.DB, table string) string {
	t.Helper()
	rows, err := db.Query(`SELECT * FROM ` + table + ` ORDER BY 1`)
	if err != nil {
		t.Fatalf("%s: %v", table, err)
	}
	defer rows.Close()
	cols, _ := rows.Columns()
	var out []string
	for rows.Next() {
		vals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			t.Fatal(err)
		}
		out = append(out, fmt.Sprintf("%v", vals))
	}
	return strings.Join(out, "\n")
}

func TestMigrate_A023ThatArrivesAfter022_025_026Applies(t *testing.T) {
	db, err := sql.Open("sqlite", fmt.Sprintf("file:%s?_pragma=journal_mode(WAL)&_pragma=foreign_keys(ON)", filepath.Join(t.TempDir(), "order.db")))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)

	files := fstest.MapFS{}
	all, _ := fs.ReadDir(migrations.Files, ".")
	for _, e := range all {
		if n := e.Name(); strings.HasSuffix(n, ".sql") && n <= "022_vocabulary.sql" {
			files[n] = &fstest.MapFile{Data: realMigration(t, n)}
		}
	}
	files["025_fake_reports.sql"] = &fstest.MapFile{Data: []byte(`CREATE TABLE fake_reports (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL);`)}
	files["026_saved_phrases.sql"] = &fstest.MapFile{Data: realMigration(t, "026_saved_phrases.sql")}

	// The daily database as it will be: 001-022, 025 and 026 applied, no 023.
	if err := migrateFS(db, files); err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		`INSERT INTO learning_entries (original_input, original_context, created_at, updated_at) VALUES ('Où est la gare ?', 'à Lyon', 't', 't')`,
		`INSERT INTO fake_reports (body) VALUES ('une faute dans le texte'), ('un lien mort')`,
		`INSERT INTO saved_phrases (phrase, phrase_key, sentence, sentence_key, source_kind, source_id, source_position, created_at)
			VALUES ('rendez-vous', 'rendez-vous', 'On a pris un rendez-vous.', 'on a pris un rendez-vous.', 'reading', 3, 'p2', 't1'),
			       ('l’hiver', 'l''hiver', 'Il aime l’hiver.', 'il aime l''hiver.', 'listening', 9, '4', 't2')`,
		`INSERT INTO saved_phrase_events (phrase_id, saved, created_at) VALUES (1, 1, 't1'), (2, 1, 't2'), (2, 0, 't3')`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	tables := []string{"learning_entries", "fake_reports", "saved_phrases", "saved_phrase_events", "vocabulary_marks"}
	before := map[string]string{}
	for _, tb := range tables {
		before[tb] = dumpTable(t, db, tb)
	}
	ledgerBefore := dumpTable(t, db, "schema_migrations")
	if strings.Contains(ledgerBefore, "023_") {
		t.Fatal("setup: 023 is already recorded")
	}

	// A 023 that fails is rolled back whole: not recorded, its table absent, nothing else touched.
	broken := fstest.MapFS{}
	for k, v := range files {
		broken[k] = v
	}
	broken["023_broken.sql"] = &fstest.MapFile{Data: []byte(`CREATE TABLE half_made (id INTEGER); THIS IS NOT SQL;`)}
	if err := migrateFS(db, broken); err == nil || !strings.Contains(err.Error(), "023_broken.sql") {
		t.Fatalf("a broken 023 must fail naming its file, got %v", err)
	}
	var n int
	if err := db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE name = 'half_made'`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("a failed migration left its table behind: %d %v", n, err)
	}
	if got := dumpTable(t, db, "schema_migrations"); strings.Contains(got, "023_broken") {
		t.Fatal("a failed migration was recorded")
	}

	// The real 023 arrives: applied, and 025/026 and the older tables are row-for-row the same.
	files["023_fake_flashcards.sql"] = &fstest.MapFile{Data: []byte(`CREATE TABLE fake_flashcards (id INTEGER PRIMARY KEY, front TEXT);`)}
	if err := migrateFS(db, files); err != nil {
		t.Fatalf("a 023 after 025 and 026: %v", err)
	}
	if err := db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE name = 'fake_flashcards'`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("023 was not applied: %d %v", n, err)
	}
	for _, tb := range tables {
		if after := dumpTable(t, db, tb); after != before[tb] {
			t.Errorf("%s changed:\nbefore:\n%s\nafter:\n%s", tb, before[tb], after)
		}
	}
	if got := dumpTable(t, db, "schema_migrations"); !strings.Contains(got, "023_fake_flashcards.sql") ||
		!strings.Contains(got, "025_fake_reports.sql") || !strings.Contains(got, "026_saved_phrases.sql") {
		t.Fatalf("ledger: %s", got)
	}

	// Running again changes nothing.
	ledger := dumpTable(t, db, "schema_migrations")
	if err := migrateFS(db, files); err != nil {
		t.Fatal(err)
	}
	if dumpTable(t, db, "schema_migrations") != ledger {
		t.Error("a second run changed the ledger")
	}
}
