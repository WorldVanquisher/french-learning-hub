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

var vocabT0 = time.Date(2026, 12, 7, 9, 0, 0, 0, time.UTC)

type vocabRig struct {
	db        *sql.DB
	entries   *EntryRepository
	knowledge *KnowledgeRepository
	concepts  *ConceptRepository
	repo      *VocabularyRepository
}

func newVocabRig(t *testing.T) *vocabRig {
	t.Helper()
	db, err := Open(filepath.Join(t.TempDir(), "vocab.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	return &vocabRig{db: db, entries: NewEntryRepository(db), knowledge: NewKnowledgeRepository(db),
		concepts: NewConceptRepository(db), repo: NewVocabularyRepository(db)}
}

// example seeds a fresh entry and extraction with two units and returns an
// example for the first unit of the given Concept.
func (r *vocabRig) example(t *testing.T, conceptID int64, canonical string) domain.VocabularyExample {
	t.Helper()
	view := seedExtractionWithUnits(t, r.entries, r.knowledge, []domain.ExtractedUnit{grammarUnit(canonical)})
	return domain.VocabularyExample{ConceptID: conceptID, UnitID: view.Units[0].Unit.ID, EntryID: view.Extraction.EntryID,
		ExtractionID: view.Extraction.ID, ExtractionVersion: int64(view.Extraction.Version)}
}

func (r *vocabRig) count(t *testing.T, table string, conceptID int64) int {
	t.Helper()
	var n int
	if err := r.db.QueryRow(`SELECT COUNT(*) FROM `+table+` WHERE concept_id = ?`, conceptID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestVocabularySaveFirstTimeAddsMarkAndExample(t *testing.T) {
	r := newVocabRig(t)
	c := mustConcept(t, r.concepts, domain.ConceptIdentity{Target: "se souvenir", PedagogicalIntent: "vocab"})
	ex := r.example(t, c.ID, "se souvenir de")
	mark, saved, added, err := r.repo.Save(context.Background(), ex, vocabT0)
	if err != nil || !saved || !added {
		t.Fatalf("Save = %+v saved=%v added=%v err=%v", mark, saved, added, err)
	}
	if !mark.Saved || mark.ConceptID != c.ID || !mark.At.Equal(vocabT0) || !mark.FirstAt.Equal(vocabT0) {
		t.Errorf("mark = %+v, want saved at and first saved at %v", mark, vocabT0)
	}
}

func TestVocabularySaveIsIdempotentPerConceptAndUnit(t *testing.T) {
	r := newVocabRig(t)
	ctx := context.Background()
	c := mustConcept(t, r.concepts, domain.ConceptIdentity{Target: "se souvenir", PedagogicalIntent: "vocab"})
	ex := r.example(t, c.ID, "u1")
	if _, _, _, err := r.repo.Save(ctx, ex, vocabT0); err != nil {
		t.Fatal(err)
	}
	// Same unit again: nothing new, and the first save time is kept.
	mark, saved, added, err := r.repo.Save(ctx, ex, vocabT0.Add(time.Hour))
	if err != nil || saved || added {
		t.Fatalf("repeat Save saved=%v added=%v err=%v, want neither", saved, added, err)
	}
	if !mark.At.Equal(vocabT0) || r.count(t, "vocabulary_marks", c.ID) != 1 || r.count(t, "vocabulary_examples", c.ID) != 1 {
		t.Errorf("repeat changed state: mark %+v marks=%d examples=%d", mark, r.count(t, "vocabulary_marks", c.ID), r.count(t, "vocabulary_examples", c.ID))
	}
	// A different unit of the same, already saved, Concept: example only, no new mark.
	ex2 := r.example(t, c.ID, "u2")
	mark, saved, added, err = r.repo.Save(ctx, ex2, vocabT0.Add(2*time.Hour))
	if err != nil || saved || !added || !mark.Saved {
		t.Fatalf("second unit: %+v saved=%v added=%v err=%v, want example only", mark, saved, added, err)
	}
	if r.count(t, "vocabulary_marks", c.ID) != 1 || r.count(t, "vocabulary_examples", c.ID) != 2 {
		t.Errorf("rows: marks=%d examples=%d, want 1 and 2", r.count(t, "vocabulary_marks", c.ID), r.count(t, "vocabulary_examples", c.ID))
	}
}

func TestVocabularyRemoveThenSaveAgainKeepsFirstAtAndExamples(t *testing.T) {
	r := newVocabRig(t)
	ctx := context.Background()
	c := mustConcept(t, r.concepts, domain.ConceptIdentity{Target: "se souvenir", PedagogicalIntent: "vocab"})
	ex := r.example(t, c.ID, "u1")
	if _, _, _, err := r.repo.Save(ctx, ex, vocabT0); err != nil {
		t.Fatal(err)
	}
	mark, changed, err := r.repo.Remove(ctx, c.ID, vocabT0.Add(time.Hour))
	if err != nil || !changed || mark.Saved || !mark.At.Equal(vocabT0.Add(time.Hour)) || !mark.FirstAt.Equal(vocabT0) {
		t.Fatalf("Remove = %+v changed=%v err=%v", mark, changed, err)
	}
	// A removal keeps every example.
	if r.count(t, "vocabulary_examples", c.ID) != 1 {
		t.Error("removal must keep the examples")
	}
	// Saving again records a new mark but the first-saved time stays the original.
	mark, saved, added, err := r.repo.Save(ctx, ex, vocabT0.Add(2*time.Hour))
	if err != nil || !saved || added {
		t.Fatalf("re-save saved=%v added=%v err=%v, want mark only (example already there)", saved, added, err)
	}
	if !mark.Saved || !mark.At.Equal(vocabT0.Add(2*time.Hour)) || !mark.FirstAt.Equal(vocabT0) {
		t.Errorf("re-save mark = %+v, want At +2h and FirstAt original", mark)
	}
	if r.count(t, "vocabulary_marks", c.ID) != 3 {
		t.Errorf("marks = %d, want 3 appended rows (save, remove, save)", r.count(t, "vocabulary_marks", c.ID))
	}
}

func TestVocabularyRemoveNeverSavedIsNotFoundAndSecondRemoveChangesNothing(t *testing.T) {
	r := newVocabRig(t)
	ctx := context.Background()
	c := mustConcept(t, r.concepts, domain.ConceptIdentity{Target: "se souvenir", PedagogicalIntent: "vocab"})
	if _, changed, err := r.repo.Remove(ctx, c.ID, vocabT0); !errors.Is(err, domain.ErrNotFound) || changed {
		t.Fatalf("Remove of never saved = changed %v err %v, want ErrNotFound", changed, err)
	}
	if _, _, _, err := r.repo.Save(ctx, r.example(t, c.ID, "u1"), vocabT0); err != nil {
		t.Fatal(err)
	}
	if _, changed, err := r.repo.Remove(ctx, c.ID, vocabT0.Add(time.Hour)); err != nil || !changed {
		t.Fatalf("first Remove changed=%v err=%v", changed, err)
	}
	mark, changed, err := r.repo.Remove(ctx, c.ID, vocabT0.Add(2*time.Hour))
	if err != nil || changed || mark.Saved || !mark.At.Equal(vocabT0.Add(time.Hour)) {
		t.Fatalf("second Remove = %+v changed=%v err=%v, want unchanged removal at +1h", mark, changed, err)
	}
	if r.count(t, "vocabulary_marks", c.ID) != 2 {
		t.Errorf("marks = %d, want 2", r.count(t, "vocabulary_marks", c.ID))
	}
}

func TestVocabularyFailedExampleInsertRollsBackTheMark(t *testing.T) {
	r := newVocabRig(t)
	c := mustConcept(t, r.concepts, domain.ConceptIdentity{Target: "se souvenir", PedagogicalIntent: "vocab"})
	ex := r.example(t, c.ID, "u1")
	ex.UnitID += 900 // a real Concept but no such unit: the example insert fails after the mark insert
	if _, _, _, err := r.repo.Save(context.Background(), ex, vocabT0); err == nil {
		t.Fatal("Save with a missing unit must fail")
	}
	for _, table := range []string{"vocabulary_marks", "vocabulary_examples"} {
		if n := r.count(t, table, c.ID); n != 0 {
			t.Errorf("%s has %d rows after a failed Save; the mark and the example are one transaction", table, n)
		}
	}
	if marks, err := r.repo.Marks(context.Background()); err != nil || len(marks) != 0 {
		t.Errorf("Marks = %+v, %v; want none", marks, err)
	}
}

func TestVocabularySaveForUnknownConceptFails(t *testing.T) {
	r := newVocabRig(t)
	c := mustConcept(t, r.concepts, domain.ConceptIdentity{Target: "se souvenir", PedagogicalIntent: "vocab"})
	ex := r.example(t, c.ID, "u1")
	ex.ConceptID = c.ID + 500
	if _, _, _, err := r.repo.Save(context.Background(), ex, vocabT0); err == nil {
		t.Fatal("Save for a missing Concept must fail (foreign key)")
	}
	if n := r.count(t, "vocabulary_marks", ex.ConceptID); n != 0 {
		t.Errorf("marks for a missing Concept = %d", n)
	}
}

func TestVocabularyMarksReturnsLatestDecisionPerConcept(t *testing.T) {
	r := newVocabRig(t)
	ctx := context.Background()
	if m, err := r.repo.Marks(ctx); err != nil || m == nil || len(m) != 0 {
		t.Fatalf("empty Marks = %#v, %v; want a non-nil empty map", m, err)
	}
	a := mustConcept(t, r.concepts, domain.ConceptIdentity{Target: "a", PedagogicalIntent: "vocab"})
	b := mustConcept(t, r.concepts, domain.ConceptIdentity{Target: "b", PedagogicalIntent: "vocab"})
	mustConcept(t, r.concepts, domain.ConceptIdentity{Target: "never", PedagogicalIntent: "vocab"})
	r.repo.Save(ctx, r.example(t, a.ID, "ua"), vocabT0)
	r.repo.Save(ctx, r.example(t, b.ID, "ub"), vocabT0.Add(time.Minute))
	r.repo.Remove(ctx, a.ID, vocabT0.Add(2*time.Minute))
	got, err := r.repo.Marks(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("Marks = %+v, want only the two Concepts ever saved", got)
	}
	if m := got[a.ID]; m.Saved || !m.At.Equal(vocabT0.Add(2*time.Minute)) || !m.FirstAt.Equal(vocabT0) {
		t.Errorf("a = %+v, want removed at +2m, first saved at t0", m)
	}
	if m := got[b.ID]; !m.Saved || !m.At.Equal(vocabT0.Add(time.Minute)) || !m.FirstAt.Equal(vocabT0.Add(time.Minute)) {
		t.Errorf("b = %+v, want saved at +1m", m)
	}
}

func TestVocabularyExamplesGroupedByConceptOldestFirst(t *testing.T) {
	r := newVocabRig(t)
	ctx := context.Background()
	if got, err := r.repo.Examples(ctx, nil); err != nil || got == nil || len(got) != 0 {
		t.Fatalf("Examples(nil) = %#v, %v; want a non-nil empty map without querying", got, err)
	}
	a := mustConcept(t, r.concepts, domain.ConceptIdentity{Target: "a", PedagogicalIntent: "vocab"})
	b := mustConcept(t, r.concepts, domain.ConceptIdentity{Target: "b", PedagogicalIntent: "vocab"})
	c := mustConcept(t, r.concepts, domain.ConceptIdentity{Target: "c", PedagogicalIntent: "vocab"})
	a1, a2, b1 := r.example(t, a.ID, "a1"), r.example(t, a.ID, "a2"), r.example(t, b.ID, "b1")
	c1 := r.example(t, c.ID, "c1")
	for i, ex := range []domain.VocabularyExample{a1, b1, a2, c1} {
		if _, _, _, err := r.repo.Save(ctx, ex, vocabT0.Add(time.Duration(i)*time.Minute)); err != nil {
			t.Fatal(err)
		}
	}
	got, err := r.repo.Examples(ctx, []int64{a.ID, b.ID, a.ID + 900})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || len(got[a.ID]) != 2 || len(got[b.ID]) != 1 {
		t.Fatalf("Examples = %+v, want 2 for a, 1 for b and nothing for the others", got)
	}
	if got[a.ID][0].UnitID != a1.UnitID || got[a.ID][1].UnitID != a2.UnitID {
		t.Errorf("a examples = %+v, want oldest first (a1 then a2)", got[a.ID])
	}
	e := got[b.ID][0]
	if e.UnitID != b1.UnitID || e.EntryID != b1.EntryID || e.ExtractionID != b1.ExtractionID || e.ExtractionVersion != b1.ExtractionVersion || e.ID == 0 || e.CreatedAt.IsZero() {
		t.Errorf("b example did not round-trip: %+v vs %+v", e, b1)
	}
	if _, present := got[c.ID]; present {
		t.Error("a Concept that was not requested must not appear")
	}
}

func TestVocabularyHistoryIsAppendOnlyInTheSchema(t *testing.T) {
	r := newVocabRig(t)
	c := mustConcept(t, r.concepts, domain.ConceptIdentity{Target: "a", PedagogicalIntent: "vocab"})
	if _, _, _, err := r.repo.Save(context.Background(), r.example(t, c.ID, "u"), vocabT0); err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		`UPDATE vocabulary_marks SET saved = 0`, `DELETE FROM vocabulary_marks`,
		`UPDATE vocabulary_examples SET extraction_version = 9`, `DELETE FROM vocabulary_examples`,
	} {
		if _, err := r.db.Exec(q); err == nil {
			t.Errorf("%q must be refused by the append-only trigger", q)
		}
	}
}
