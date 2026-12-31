package http_test

import (
	"bytes"
	"context"
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"french-learning-app/internal/application"
	"french-learning-app/internal/starter"
	"french-learning-app/internal/storage/sqlite"
)

// Day 7's listening explanation said "borrows two books" for « ces deux romans »; the
// pack now says "novels". A library that imported the earlier pack must survive the
// upgrade: the server starts with the new pack, a later import (Home → Starter course)
// adds nothing, nothing is duplicated and the learner's records are kept. The import
// only adds missing rows and never rewrites a stored one, so an already-imported day 7
// keeps the earlier wording; only a library that imports day 7 afterwards (a new one,
// or after removing an untouched day) gets "novels". No migration.
func TestStarterCourseContentFixUpgradesWithoutDuplicatesAndKeepsLearnerRecords(t *testing.T) {
	const fixed, earlier = "She gets a card and borrows two novels.", "She gets a card and borrows two books."
	current := starter.PackJSON()
	if bytes.Count(current, []byte(fixed)) != 1 || bytes.Contains(current, []byte(earlier)) {
		t.Fatalf("the embedded pack should say %q once and never %q", fixed, earlier)
	}
	old := bytes.Replace(current, []byte(fixed), []byte(earlier), 1)

	ctx := context.Background()
	db, err := sqlite.Open(filepath.Join(t.TempDir(), "upgrade.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	repo := sqlite.NewStarterRepository(db)
	before, err := application.NewStarterService(repo, old)
	if err != nil {
		t.Fatalf("earlier pack: %v", err)
	}
	if counts, _, err := before.Import(ctx); err != nil || counts.Added != 45 {
		t.Fatalf("import with the earlier pack = %+v, %v", counts, err)
	}
	// The learner works on day 7: a writing version and a saved mistake from its listening.
	ov, err := before.Overview(ctx)
	if err != nil {
		t.Fatal(err)
	}
	day7 := ov.Days[6]
	if _, err := sqlite.NewWritingRepository(db).AddDraft(ctx, *day7.WritingTaskID, "Bonjour Madame, je voudrais participer au club.", 8, time.Now()); err != nil {
		t.Fatal(err)
	}
	conn, err := db.Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := conn.ExecContext(ctx, `PRAGMA foreign_keys = OFF`); err != nil {
		t.Fatal(err)
	}
	if _, err := conn.ExecContext(ctx, `INSERT INTO learning_capture_sources (capture_row_id, entry_id, source_type, record_id, item, attempt, created_at)
		VALUES (9201, 9201, 'listening_item', (SELECT id FROM listening_exercises WHERE material_id = ?), 1, 'deux livres', '2026-12-30T09:00:00Z')`, *day7.ListeningMaterialID); err != nil {
		t.Fatal(err)
	}
	_, _ = conn.ExecContext(ctx, `PRAGMA foreign_keys = ON`)
	_ = conn.Close()
	rows := func() string {
		t.Helper()
		var out string
		for _, table := range []string{"reading_lessons", "reading_passages", "reading_exercises", "listening_materials", "listening_transcripts",
			"listening_exercises", "writing_tasks", "writing_drafts", "learning_capture_sources"} {
			var n int
			if err := db.QueryRow("SELECT COUNT(*) FROM " + table).Scan(&n); err != nil {
				t.Fatal(err)
			}
			out += fmt.Sprintf("%s=%d ", table, n)
		}
		return out
	}
	worked := rows()

	// Restart with the new pack (startup validates it), then the learner presses import again.
	after, err := application.NewStarterService(repo, current)
	if err != nil {
		t.Fatalf("new pack at startup: %v", err)
	}
	counts, ov2, err := after.Import(ctx)
	if err != nil || counts.Added != 0 || counts.Present != 45 {
		t.Fatalf("import with the new pack = %+v, %v", counts, err)
	}
	if got := rows(); got != worked {
		t.Fatalf("upgrade changed rows:\n before %s\n after  %s", worked, got)
	}
	if ov2.Days[6].ListeningMaterialID == nil || *ov2.Days[6].ListeningMaterialID != *day7.ListeningMaterialID || !ov2.Days[6].Done {
		t.Fatalf("day 7 after upgrade = %+v", ov2.Days[6])
	}
	var attempt string
	if err := db.QueryRow(`SELECT attempt FROM learning_capture_sources WHERE entry_id = 9201`).Scan(&attempt); err != nil || attempt != "deux livres" {
		t.Fatalf("saved mistake after upgrade = %q, %v", attempt, err)
	}
	var content string
	if err := db.QueryRow(`SELECT content FROM listening_exercises WHERE material_id = ?`, *day7.ListeningMaterialID).Scan(&content); err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains([]byte(content), []byte(earlier)) || bytes.Contains([]byte(content), []byte(fixed)) {
		t.Fatalf("an imported day keeps its stored wording; content = %s", content)
	}

	// A library that imports day 7 with the new pack gets "novels".
	fresh, err := sqlite.Open(filepath.Join(t.TempDir(), "fresh.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = fresh.Close() })
	svc, err := application.NewStarterService(sqlite.NewStarterRepository(fresh), current)
	if err != nil {
		t.Fatal(err)
	}
	_, ov3, err := svc.Import(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := fresh.QueryRow(`SELECT content FROM listening_exercises WHERE material_id = ?`, *ov3.Days[6].ListeningMaterialID).Scan(&content); err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains([]byte(content), []byte(fixed)) {
		t.Fatalf("a new import should say %q; content = %s", fixed, content)
	}
}
