package sqlite

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"french-learning-app/internal/domain"
)

func TestContentErrorReportRepository(t *testing.T) {
	ctx := context.Background()
	db, err := Open(filepath.Join(t.TempDir(), "r.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	repo := NewContentErrorReportRepository(db)
	t0 := time.Date(2026, 12, 31, 9, 0, 0, 0, time.UTC)
	in := domain.ContentErrorReport{ReportID: "rep-0001-abcd", Kind: "reading", ContentID: "3", Title: "T", Location: "passage v1", Category: "typo", Note: "n", Excerpt: "e"}
	got, created, err := repo.Create(ctx, in, t0)
	if err != nil || !created || got.ID == 0 || !got.CreatedAt.Equal(t0) {
		t.Fatalf("Create = %+v %v %v", got, created, err)
	}
	again, created, err := repo.Create(ctx, in, t0.Add(time.Hour))
	if err != nil || created || again.ID != got.ID || !again.CreatedAt.Equal(t0) {
		t.Fatalf("replay = %+v %v %v, want the original row", again, created, err)
	}
	in.Note = "changed"
	if _, _, err := repo.Create(ctx, in, t0); !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("changed content = %v, want ErrConflict", err)
	}
	// Append-only: the database itself refuses an edit or a delete.
	if _, err := db.ExecContext(ctx, `UPDATE content_error_reports SET note = 'x'`); err == nil {
		t.Error("UPDATE succeeded, want the append-only trigger to abort it")
	}
	if _, err := db.ExecContext(ctx, `DELETE FROM content_error_reports`); err == nil {
		t.Error("DELETE succeeded, want the append-only trigger to abort it")
	}
	in.ReportID, in.Note = "rep-0002-abcd", "second"
	if _, _, err := repo.Create(ctx, in, t0.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	list, err := repo.List(ctx)
	if err != nil || len(list) != 2 || list[0].ReportID != "rep-0002-abcd" {
		t.Fatalf("List = %+v %v, want newest first", list, err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO content_error_reports (report_id, kind, content_id, title, location, category, note, excerpt, created_at) VALUES ('rep-0003-abcd','reading','1','','','bogus','','','t')`); err == nil {
		t.Error("an unknown category was accepted by the table")
	}
}

// A database at migration 021 (what a v1.4.1 install holds, with 023 and 024 possibly absent) gains
// the table and keeps every row (F22D-002).
func TestContentErrorReportMigrationUpgradesAPopulatedDatabase(t *testing.T) {
	path := filepath.Join(t.TempDir(), "app.db")
	buildAt(t, path, at021, 3)
	db, err := OpenWithOptions(path, OpenOptions{Migrate: MigrateApply})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var entries, reports, ledger int
	if err := db.QueryRow(`SELECT (SELECT count(*) FROM learning_entries), (SELECT count(*) FROM content_error_reports),
		(SELECT count(*) FROM schema_migrations WHERE name = '025_content_error_reports.sql')`).Scan(&entries, &reports, &ledger); err != nil {
		t.Fatal(err)
	}
	if entries != 3 || reports != 0 || ledger != 1 {
		t.Fatalf("entries=%d reports=%d ledger=%d, want 3 0 1", entries, reports, ledger)
	}
}
