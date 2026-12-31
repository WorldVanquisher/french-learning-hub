package sqlite

import (
	"context"
	"database/sql"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"french-learning-app/internal/domain"
	"french-learning-app/migrations"
)

// The REAL 025 and 026 (not stand-ins), with rows, then a 023 that arrives late: every row is
// unchanged and the append-only triggers still refuse an update and a delete.
func TestMigrate_Real025And026RowsSurviveALate023(t *testing.T) {
	db, err := sql.Open("sqlite", "file:"+filepath.Join(t.TempDir(), "real.db")+"?_pragma=foreign_keys(ON)")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	files := fstest.MapFS{}
	all, _ := fs.ReadDir(migrations.Files, ".")
	for _, e := range all {
		if n := e.Name(); strings.HasSuffix(n, ".sql") {
			files[n] = &fstest.MapFile{Data: realMigration(t, n)}
		}
	}
	if err := migrateFS(db, files); err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		`INSERT INTO content_error_reports (report_id, kind, content_id, title, location, category, note, excerpt, created_at)
			VALUES ('rep-0001-abcd', 'reading', '3', 'U05', 'q4', 'typo', 'faute', 'Où est Paul ?', 't1')`,
		`INSERT INTO saved_phrases (phrase, phrase_key, sentence, sentence_key, source_kind, source_id, source_position, created_at)
			VALUES ('l’hiver', 'l''hiver', 'Il aime l’hiver.', 'il aime l''hiver.', 'listening', 9, '4', 't2')`,
		`INSERT INTO saved_phrase_events (phrase_id, saved, created_at) VALUES (1, 1, 't2'), (1, 0, 't3')`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	tables := []string{"content_error_reports", "saved_phrases", "saved_phrase_events", "vocabulary_marks"}
	before := map[string]string{}
	for _, tb := range tables {
		before[tb] = dumpTable(t, db, tb)
	}
	files["023_late_flashcards.sql"] = &fstest.MapFile{Data: []byte(`CREATE TABLE late_flashcards (id INTEGER PRIMARY KEY, front TEXT);`)}
	if err := migrateFS(db, files); err != nil {
		t.Fatalf("a late 023: %v", err)
	}
	var n int
	if err := db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE name = 'late_flashcards'`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("the late 023 was not applied: %d %v", n, err)
	}
	for _, tb := range tables {
		if after := dumpTable(t, db, tb); after != before[tb] {
			t.Errorf("%s changed:\nbefore %s\nafter  %s", tb, before[tb], after)
		}
	}
	for _, q := range []string{
		`UPDATE content_error_reports SET note = 'x'`, `DELETE FROM content_error_reports`,
		`UPDATE saved_phrases SET phrase = 'x'`, `DELETE FROM saved_phrases`,
		`UPDATE saved_phrase_events SET saved = 1`, `DELETE FROM saved_phrase_events`,
	} {
		if _, err := db.Exec(q); err == nil || !strings.Contains(err.Error(), "append-only") {
			t.Errorf("%s must be refused as append-only, got %v", q, err)
		}
	}
}

// The documented backup is a file copy of app.db (docs/RELEASE.md). A copy taken after the new
// features wrote must carry their rows and their guards when opened as a restored database.
func TestBackupCopyCarriesReportsAndSavedPhrases(t *testing.T) {
	dir := t.TempDir()
	live := filepath.Join(dir, "app.db")
	db, err := Open(live)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	now := time.Date(2026, 12, 31, 9, 0, 0, 0, time.UTC)
	if _, _, err := NewContentErrorReportRepository(db).Create(ctx, domain.ContentErrorReport{ReportID: "rep-0001-abcd", Kind: "reading",
		ContentID: "3", Title: "t", Location: "l", Category: "typo", Note: "n", Excerpt: "e"}, now); err != nil {
		t.Fatal(err)
	}
	seedPhraseSources(t, db)
	p, err := domain.NewSavedPhrase("l’hiver", "Il aime l'hiver.", "reading", 3, "p2")
	if err != nil {
		t.Fatal(err)
	}
	saved, _, err := NewSavedPhraseRepository(db).Save(ctx, p, now)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := NewSavedPhraseRepository(db).Remove(ctx, saved.ID, now.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	// Copy the way the runbook does: app.db plus its -wal and -shm, taken while the server is up.
	backup := filepath.Join(dir, "backup")
	if err := os.Mkdir(backup, 0o700); err != nil {
		t.Fatal(err)
	}
	for _, suffix := range []string{"", "-wal", "-shm"} {
		b, err := os.ReadFile(live + suffix)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(backup, "app.db"+suffix), b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	db.Close()
	restored, err := Open(filepath.Join(backup, "app.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer restored.Close()
	reports, err := NewContentErrorReportRepository(restored).List(ctx)
	if err != nil || len(reports) != 1 || reports[0].ReportID != "rep-0001-abcd" {
		t.Fatalf("restored reports: %v %v", reports, err)
	}
	var events int
	if err := restored.QueryRow(`SELECT COUNT(*) FROM saved_phrase_events WHERE phrase_id = ?`, saved.ID).Scan(&events); err != nil || events != 2 {
		t.Fatalf("restored saved phrase events: %d %v", events, err)
	}
	list, err := NewSavedPhraseRepository(restored).List(ctx)
	if err != nil || len(list) != 0 {
		t.Fatalf("a removed phrase must stay removed after a restore: %v %v", list, err)
	}
	if _, err := restored.Exec(`DELETE FROM saved_phrases`); err == nil {
		t.Error("the append-only guard did not survive the restore")
	}
}
