package sqlite

import (
	"context"
	"testing"

	"french-learning-app/internal/domain"
)

// The export's read-only queries (R6-20261122-w7 WBN-006) on a migrated
// temporary database. Saved vocabulary is covered end to end with real
// Concepts in internal/transport/http/history_export_wbn_integration_test.go.

func TestHistoryExportReads_EntriesWithCapturesAndEmptyVocabulary(t *testing.T) {
	entries, _ := newTestDBRepos(t)
	ctx := context.Background()
	if es, err := entries.ListEntrySources(ctx); err != nil || es == nil || len(es) != 0 {
		t.Fatalf("empty: %v %v", es, err)
	}
	if vs, err := entries.ListSavedVocabulary(ctx); err != nil || vs == nil || len(vs) != 0 {
		t.Fatalf("empty vocabulary: %v %v", vs, err)
	}
	a, err := entries.Create(ctx, domain.NewEntryInput{OriginalInput: "Pourquoi « dont » ?", OriginalContext: "La personne dont je parle."})
	if err != nil {
		t.Fatal(err)
	}
	b, err := entries.Create(ctx, domain.NewEntryInput{OriginalInput: "Et « où » ?"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := entries.db.Exec(`INSERT INTO learning_captures (capture_id, entry_id, source, schema_version, content_fingerprint, created_at)
		VALUES ('cap-dont-01', ?, 'manual', 'learning_capture_v1', 'fp', '2026-11-23T09:00:00Z')`, b.ID); err != nil {
		t.Fatal(err)
	}
	es, err := entries.ListEntrySources(ctx)
	if err != nil || len(es) != 2 {
		t.Fatalf("list: %v %v", es, err)
	}
	if es[0].Entry.ID != a.ID || es[0].CaptureID != "" || es[0].Entry.OriginalContext != "La personne dont je parle." || !es[0].Entry.CreatedAt.Equal(a.CreatedAt) {
		t.Fatalf("first: %+v", es[0])
	}
	if es[1].Entry.ID != b.ID || es[1].CaptureID != "cap-dont-01" || es[1].Entry.OriginalInput != "Et « où » ?" {
		t.Fatalf("second: %+v", es[1])
	}
}
