package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"french-learning-app/internal/domain"
)

var notebookT0 = time.Date(2026, 12, 7, 9, 0, 0, 0, time.UTC)

type notebookRig struct {
	db       *sql.DB
	captures *CaptureRepository
	repo     *NotebookRepository
}

func newNotebookRig(t *testing.T) *notebookRig {
	t.Helper()
	db, err := Open(filepath.Join(t.TempDir(), "notebook.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	return &notebookRig{db: db, captures: NewCaptureRepository(db), repo: NewNotebookRepository(db)}
}

// capture saves a record with a structured source (or none when ref is nil)
// and returns its entry id.
func (r *notebookRig) capture(t *testing.T, captureID string, ref *domain.CaptureSourceRef) int64 {
	t.Helper()
	res, err := r.captures.Create(context.Background(), domain.PreparedLearningCapture{
		CaptureID: captureID, Source: domain.CaptureSource("manual"), SchemaVersion: "learning_capture_v1",
		OriginalInput: "text " + captureID, ContentFingerprint: "fp-" + captureID, SourceRef: ref,
	})
	if err != nil {
		t.Fatalf("capture %s: %v", captureID, err)
	}
	return res.EntryID
}

func (r *notebookRig) marks(t *testing.T, entryID int64) int {
	t.Helper()
	var n int
	if err := r.db.QueryRow(`SELECT COUNT(*) FROM mistake_retry_marks WHERE entry_id = ?`, entryID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestNotebookListSourcesEmptyIsNonNilAndNewestFirst(t *testing.T) {
	r := newNotebookRig(t)
	ctx := context.Background()
	got, err := r.repo.ListSources(ctx)
	if err != nil || got == nil || len(got) != 0 {
		t.Fatalf("empty list = %#v, %v; want a non-nil empty slice", got, err)
	}
	a := r.capture(t, "cap-a", &domain.CaptureSourceRef{Type: "reading_item", RecordID: 1, Item: 1})
	r.capture(t, "plain", nil) // no structured source: never listed
	b := r.capture(t, "cap-b", &domain.CaptureSourceRef{Type: "writing_correction", RecordID: 2, Item: 3})
	got, err = r.repo.ListSources(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0].EntryID != b || got[1].EntryID != a {
		t.Fatalf("sources = %+v, want entries [%d %d] (newest capture first, plain record absent)", got, b, a)
	}
	if got[0].CaptureID != "cap-b" || got[0].Ref.Type != "writing_correction" || got[0].Ref.RecordID != 2 || got[0].Ref.Item != 3 {
		t.Errorf("source did not round-trip: %+v", got[0])
	}
}

func TestNotebookAttemptIsKeptOnlyWhenTheLearnerIncludedIt(t *testing.T) {
	r := newNotebookRig(t)
	ctx := context.Background()
	with := r.capture(t, "with", &domain.CaptureSourceRef{Type: "listening_item", RecordID: 5, Item: 2, Attempt: "je vais"})
	without := r.capture(t, "without", &domain.CaptureSourceRef{Type: "listening_item", RecordID: 5, Item: 3})
	s1, err := r.repo.GetSourceByEntry(ctx, with)
	if err != nil || s1.Ref.Attempt != "je vais" || s1.CreatedAt.IsZero() {
		t.Fatalf("with attempt: %+v %v", s1, err)
	}
	s2, err := r.repo.GetSourceByEntry(ctx, without)
	if err != nil || s2.Ref.Attempt != "" {
		t.Fatalf("a NULL attempt must read back empty: %+v %v", s2, err)
	}
}

func TestNotebookGetSourceByEntryMissingAndPlainRecordAreNotFound(t *testing.T) {
	r := newNotebookRig(t)
	plain := r.capture(t, "plain", nil)
	for _, id := range []int64{plain, plain + 1000} {
		if _, err := r.repo.GetSourceByEntry(context.Background(), id); !errors.Is(err, domain.ErrNotFound) {
			t.Errorf("GetSourceByEntry(%d) = %v, want ErrNotFound", id, err)
		}
	}
}

func TestNotebookSetMarkAppendsOnlyChangesOfState(t *testing.T) {
	r := newNotebookRig(t)
	ctx := context.Background()
	id := r.capture(t, "c", &domain.CaptureSourceRef{Type: "reading_item", RecordID: 1, Item: 1})

	// No row means "not marked": removing a mark that was never set changes nothing.
	m, added, err := r.repo.SetMark(ctx, id, false, notebookT0)
	if err != nil || added || m.Marked || r.marks(t, id) != 0 {
		t.Fatalf("unmark of unmarked: %+v added=%v err=%v rows=%d", m, added, err, r.marks(t, id))
	}
	m, added, err = r.repo.SetMark(ctx, id, true, notebookT0)
	if err != nil || !added || !m.Marked || !m.At.Equal(notebookT0) || m.EntryID != id {
		t.Fatalf("mark: %+v added=%v err=%v", m, added, err)
	}
	// Repeating the same decision, even later, keeps the first row and its time.
	m, added, err = r.repo.SetMark(ctx, id, true, notebookT0.Add(time.Hour))
	if err != nil || added || !m.Marked || !m.At.Equal(notebookT0) || r.marks(t, id) != 1 {
		t.Fatalf("repeat mark: %+v added=%v err=%v rows=%d", m, added, err, r.marks(t, id))
	}
	m, added, err = r.repo.SetMark(ctx, id, false, notebookT0.Add(2*time.Hour))
	if err != nil || !added || m.Marked || r.marks(t, id) != 2 {
		t.Fatalf("unmark: %+v added=%v err=%v rows=%d", m, added, err, r.marks(t, id))
	}
	if _, added, _ = r.repo.SetMark(ctx, id, true, notebookT0.Add(3*time.Hour)); !added || r.marks(t, id) != 3 {
		t.Errorf("re-marking after removal must append a third row, rows=%d", r.marks(t, id))
	}
}

func TestNotebookSetMarkRefusesARecordWithoutAStructuredSource(t *testing.T) {
	r := newNotebookRig(t)
	plain := r.capture(t, "plain", nil)
	for _, id := range []int64{plain, plain + 1000} {
		_, added, err := r.repo.SetMark(context.Background(), id, true, notebookT0)
		if !errors.Is(err, domain.ErrNotFound) || added {
			t.Errorf("SetMark(%d) = added %v, err %v; want ErrNotFound and no write", id, added, err)
		}
		if r.marks(t, id) != 0 {
			t.Errorf("a refused mark must leave no row for %d", id)
		}
	}
}

func TestNotebookCurrentMarksTakesTheLatestRowPerEntry(t *testing.T) {
	r := newNotebookRig(t)
	ctx := context.Background()
	got, err := r.repo.CurrentMarks(ctx)
	if err != nil || got == nil || len(got) != 0 {
		t.Fatalf("empty marks = %#v, %v; want a non-nil empty map", got, err)
	}
	a := r.capture(t, "a", &domain.CaptureSourceRef{Type: "reading_item", RecordID: 1, Item: 1})
	b := r.capture(t, "b", &domain.CaptureSourceRef{Type: "reading_item", RecordID: 1, Item: 2})
	c := r.capture(t, "c", &domain.CaptureSourceRef{Type: "reading_item", RecordID: 1, Item: 3})
	// a: marked then unmarked. b: marked, unmarked, marked. c: never touched.
	for _, step := range []struct {
		id     int64
		marked bool
		min    int
	}{{a, true, 0}, {b, true, 1}, {a, false, 2}, {b, false, 3}, {b, true, 4}} {
		if _, _, err := r.repo.SetMark(ctx, step.id, step.marked, notebookT0.Add(time.Duration(step.min)*time.Minute)); err != nil {
			t.Fatal(err)
		}
	}
	got, err = r.repo.CurrentMarks(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("marks = %+v, want entries a and b only (c has no row)", got)
	}
	if m := got[a]; m.Marked || !m.At.Equal(notebookT0.Add(2*time.Minute)) {
		t.Errorf("a = %+v, want unmarked at +2m", m)
	}
	if m := got[b]; !m.Marked || !m.At.Equal(notebookT0.Add(4*time.Minute)) {
		t.Errorf("b = %+v, want marked at +4m", m)
	}
	if _, ok := got[c]; ok {
		t.Error("an entry never marked must be absent, not present as unmarked")
	}
}

func TestNotebookMarkColumnRejectsValuesOutsideZeroAndOne(t *testing.T) {
	r := newNotebookRig(t)
	id := r.capture(t, "c", &domain.CaptureSourceRef{Type: "reading_item", RecordID: 1, Item: 1})
	if _, err := r.db.Exec(`INSERT INTO mistake_retry_marks (entry_id, marked, created_at) VALUES (?, 2, 'x')`, id); err == nil {
		t.Error("marked = 2 must violate the CHECK constraint")
	}
}
