package sqlite

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"french-learning-app/internal/domain"
)

var readingT0 = time.Date(2026, 12, 2, 9, 0, 0, 0, time.UTC)

func newTestReadingRepo(t *testing.T) *ReadingRepository {
	t.Helper()
	db, err := Open(filepath.Join(t.TempDir(), "reading.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	return NewReadingRepository(db)
}

func readingSegs(texts ...string) []domain.ReadingSegment {
	out := []domain.ReadingSegment{}
	for i, x := range texts {
		out = append(out, domain.ReadingSegment{ID: "s" + string(rune('1'+i)), Text: x})
	}
	return out
}

func learnerLesson(title string) domain.ReadingLesson {
	return domain.ReadingLesson{Title: title, Origin: domain.ReadingOriginLearner}
}

func authoredLesson(packID string) domain.ReadingLesson {
	return domain.ReadingLesson{Title: "Annonce", Origin: domain.ReadingOriginAuthored, PackPassageID: packID}
}

func readingContent(q string) domain.ReadingExerciseContent {
	return domain.ReadingExerciseContent{Items: []domain.ReadingItem{{ID: "q1", Kind: "detail", Question: q, ReferenceAnswer: "oui",
		AcceptedAlternatives: []string{"si"}, WrongAnswers: []domain.ReadingWrongAnswer{{Answer: "non", WhyWrongEN: "no", WhyWrongZH: "不"}},
		Evidence: []domain.ReadingEvidence{{Segment: "s1", Excerpt: "Bonjour"}}, ExplanationEN: "e", ExplanationZH: "解"}}}
}

func mustReadingLesson(t *testing.T, r *ReadingRepository, title string, texts ...string) (domain.ReadingLesson, domain.ReadingPassage) {
	t.Helper()
	l, p, err := r.CreateLesson(context.Background(), learnerLesson(title), readingSegs(texts...), readingT0)
	if err != nil {
		t.Fatalf("CreateLesson(%s): %v", title, err)
	}
	return l, p
}

func prep(op string, lesson int64, now time.Time, confirm bool) domain.NewReadingPreparation {
	return domain.NewReadingPreparation{OperationID: op, LessonID: lesson, Now: now, Deadline: now.Add(time.Minute), ConfirmUnknownRetry: confirm}
}

func TestReadingCreateLessonStoresLessonAndFirstPassageTogether(t *testing.T) {
	r := newTestReadingRepo(t)
	ctx := context.Background()
	in := learnerLesson("Mon texte")
	in.SourceURL = "https://example.org/a"
	l, p, err := r.CreateLesson(ctx, in, readingSegs("Bonjour.", "Salut."), readingT0)
	if err != nil {
		t.Fatal(err)
	}
	if l.ID == 0 || l.Title != "Mon texte" || l.Origin != domain.ReadingOriginLearner || l.SourceURL != "https://example.org/a" || l.PackPassageID != "" || !l.CreatedAt.Equal(readingT0) {
		t.Errorf("lesson = %+v", l)
	}
	if p.LessonID != l.ID || p.Version != 1 || len(p.Segments) != 2 || p.Segments[1].Text != "Salut." || p.Segments[1].ID != "s2" {
		t.Errorf("passage = %+v", p)
	}
	got, err := r.GetLesson(ctx, l.ID)
	if err != nil || got != l {
		t.Errorf("GetLesson = %+v, %v", got, err)
	}
	// Without a source URL the field reads back empty, not "NULL".
	plain, _ := mustReadingLesson(t, r, "Sans source", "x")
	if plain.SourceURL != "" {
		t.Errorf("source url = %q, want empty", plain.SourceURL)
	}
	if _, err := r.GetLesson(ctx, l.ID+100); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("missing lesson = %v, want ErrNotFound", err)
	}
}

func TestReadingAddPassageVersionsAreAppendOnlyAndLatestIsHighest(t *testing.T) {
	r := newTestReadingRepo(t)
	ctx := context.Background()
	l, first := mustReadingLesson(t, r, "T", "un")
	second, err := r.AddPassage(ctx, l.ID, readingSegs("deux"), readingT0.Add(time.Hour))
	if err != nil || second.Version != 2 || second.ID == first.ID {
		t.Fatalf("AddPassage = %+v, %v", second, err)
	}
	third, err := r.AddPassage(ctx, l.ID, readingSegs("trois"), readingT0.Add(2*time.Hour))
	if err != nil || third.Version != 3 {
		t.Fatalf("third = %+v, %v", third, err)
	}
	latest, err := r.LatestPassage(ctx, l.ID)
	if err != nil || latest.ID != third.ID || latest.Segments[0].Text != "trois" {
		t.Errorf("latest = %+v, %v", latest, err)
	}
	all, err := r.ListPassages(ctx, l.ID)
	if err != nil || len(all) != 3 || all[0].Version != 3 || all[1].Version != 2 || all[2].Version != 1 || all[2].Segments[0].Text != "un" {
		t.Errorf("passages = %+v, %v", all, err)
	}
	// Another lesson's versions are independent.
	other, op := mustReadingLesson(t, r, "U", "autre")
	if op.Version != 1 {
		t.Errorf("a new lesson's first version = %d", op.Version)
	}
	if got, _ := r.ListPassages(ctx, other.ID); len(got) != 1 {
		t.Errorf("other lesson has %d passages", len(got))
	}
	if _, err := r.AddPassage(ctx, 9999, readingSegs("x"), readingT0); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("AddPassage to a missing lesson = %v, want ErrNotFound", err)
	}
	if _, err := r.LatestPassage(ctx, 9999); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("LatestPassage of a missing lesson = %v, want ErrNotFound", err)
	}
	if got, err := r.ListPassages(ctx, 9999); err != nil || got == nil || len(got) != 0 {
		t.Errorf("ListPassages of a missing lesson = %#v, %v", got, err)
	}
}

func TestReadingListLessonsIsNewestFirstAndEmptyIsNotNull(t *testing.T) {
	r := newTestReadingRepo(t)
	ctx := context.Background()
	if got, err := r.ListLessons(ctx); err != nil || got == nil || len(got) != 0 {
		t.Fatalf("empty list = %#v, %v", got, err)
	}
	a, _ := mustReadingLesson(t, r, "A", "a")
	b, _ := mustReadingLesson(t, r, "B", "b")
	got, err := r.ListLessons(ctx)
	if err != nil || len(got) != 2 || got[0].ID != b.ID || got[1].ID != a.ID {
		t.Errorf("lessons = %+v, %v", got, err)
	}
}

func TestReadingImportAuthoredIsIdempotentAndRefusesChangedContent(t *testing.T) {
	r := newTestReadingRepo(t)
	ctx := context.Background()
	segs, content := readingSegs("Bonjour."), readingContent("Qui ?")
	l, replay, err := r.ImportAuthored(ctx, authoredLesson("pack/p1"), segs, content, readingT0)
	if err != nil || replay || l.Origin != domain.ReadingOriginAuthored || l.PackPassageID != "pack/p1" {
		t.Fatalf("import = %+v replay=%v err=%v", l, replay, err)
	}
	ex, err := r.ListExercises(ctx, l.ID)
	if err != nil || len(ex) != 1 || ex[0].Generator != domain.ReadingAuthoredGenerator || ex[0].Status != domain.ListeningExerciseCompleted ||
		ex[0].Content == nil || ex[0].Content.Items[0].Question != "Qui ?" || ex[0].Content.Items[0].WrongAnswers[0].WhyWrongZH != "不" {
		t.Fatalf("authored exercise = %+v, %v", ex, err)
	}
	again, replay, err := r.ImportAuthored(ctx, authoredLesson("pack/p1"), segs, content, readingT0.Add(time.Hour))
	if err != nil || !replay || again.ID != l.ID {
		t.Fatalf("re-import = %+v replay=%v err=%v", again, replay, err)
	}
	if lessons, _ := r.ListLessons(ctx); len(lessons) != 1 {
		t.Errorf("%d lessons after a re-import", len(lessons))
	}
	if ex, _ := r.ListExercises(ctx, l.ID); len(ex) != 1 {
		t.Errorf("%d exercises after a re-import", len(ex))
	}
	if _, _, err := r.ImportAuthored(ctx, authoredLesson("pack/p1"), segs, readingContent("Autre ?"), readingT0); !errors.Is(err, domain.ErrReadingPackConflict) {
		t.Errorf("changed exercise = %v, want ErrReadingPackConflict", err)
	}
	if _, _, err := r.ImportAuthored(ctx, authoredLesson("pack/p1"), readingSegs("Salut."), content, readingT0); !errors.Is(err, domain.ErrReadingPackConflict) {
		t.Errorf("changed passage = %v, want ErrReadingPackConflict", err)
	}
	renamed := authoredLesson("pack/p1")
	renamed.Title = "Autre titre"
	if _, _, err := r.ImportAuthored(ctx, renamed, segs, content, readingT0); !errors.Is(err, domain.ErrReadingPackConflict) {
		t.Errorf("changed title = %v, want ErrReadingPackConflict", err)
	}
	// A different pack passage is a separate lesson.
	if other, replay, err := r.ImportAuthored(ctx, authoredLesson("pack/p2"), segs, content, readingT0); err != nil || replay || other.ID == l.ID {
		t.Errorf("second passage = %+v replay=%v err=%v", other, replay, err)
	}
}

func TestReadingImportAuthoredComparesJSONByValueNotBytes(t *testing.T) {
	r := newTestReadingRepo(t)
	ctx := context.Background()
	content := readingContent("Qui ?")
	if _, _, err := r.ImportAuthored(ctx, authoredLesson("pack/p1"), readingSegs("a"), content, readingT0); err != nil {
		t.Fatal(err)
	}
	// The stored text is rewritten with other key order and spacing; the same content still replays.
	if _, err := r.db.Exec(`UPDATE reading_exercises SET content = ?`,
		`{ "items": [ {"question":"Qui ?","id":"q1","kind":"detail","reference_answer":"oui","accepted_alternatives":["si"],`+
			`"wrong_answers":[{"answer":"non","why_wrong_en":"no","why_wrong_zh":"不"}],"evidence":[{"segment":"s1","excerpt":"Bonjour"}],`+
			`"explanation_en":"e","explanation_zh":"解"} ] }`); err != nil {
		t.Fatal(err)
	}
	if _, replay, err := r.ImportAuthored(ctx, authoredLesson("pack/p1"), readingSegs("a"), content, readingT0); err != nil || !replay {
		t.Errorf("same content, other bytes = replay %v, %v; want a replay", replay, err)
	}
	if _, err := r.db.Exec(`UPDATE reading_exercises SET content = 'not json'`); err != nil {
		t.Fatal(err)
	}
	if _, _, err := r.ImportAuthored(ctx, authoredLesson("pack/p1"), readingSegs("a"), content, readingT0); !errors.Is(err, domain.ErrReadingPackConflict) {
		t.Errorf("unreadable stored content = %v, want ErrReadingPackConflict", err)
	}
}

func TestReadingAuthoredLessonTextCannotGainAVersion(t *testing.T) {
	r := newTestReadingRepo(t)
	ctx := context.Background()
	l, _, err := r.ImportAuthored(ctx, authoredLesson("pack/p1"), readingSegs("a"), readingContent("Q"), readingT0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := r.AddPassage(ctx, l.ID, readingSegs("b"), readingT0); !errors.Is(err, domain.ErrValidation) {
		t.Errorf("AddPassage to an authored lesson = %v, want ErrValidation", err)
	}
	if ps, _ := r.ListPassages(ctx, l.ID); len(ps) != 1 {
		t.Errorf("%d passages after a refused edit", len(ps))
	}
}

func TestReadingStartPreparationRecordsAttemptOnTheLatestPassage(t *testing.T) {
	r := newTestReadingRepo(t)
	ctx := context.Background()
	l, _ := mustReadingLesson(t, r, "T", "un")
	second, _ := r.AddPassage(ctx, l.ID, readingSegs("deux"), readingT0)
	p, passage, replay, err := r.StartPreparation(ctx, prep("op-1", l.ID, readingT0, false))
	if err != nil || replay || passage == nil || passage.ID != second.ID {
		t.Fatalf("start = %+v passage=%+v replay=%v err=%v", p, passage, replay, err)
	}
	if p.PassageID != second.ID || p.AfterUnknown || p.FinishedAt != nil || p.Outcome != "" || p.ExerciseID != nil ||
		!p.StartedAt.Equal(readingT0) || !p.DeadlineAt.Equal(readingT0.Add(time.Minute)) || p.State(readingT0) != domain.ListeningStateInProgress {
		t.Errorf("preparation = %+v", p)
	}
	byOp, err := r.GetPreparationByOperation(ctx, "op-1")
	if err != nil || byOp.ID != p.ID {
		t.Errorf("by operation = %+v, %v", byOp, err)
	}
	if _, err := r.GetPreparationByOperation(ctx, "nope"); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("unknown operation = %v, want ErrNotFound", err)
	}
	if _, _, _, err := r.StartPreparation(ctx, prep("op-x", 9999, readingT0, false)); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("start on a missing lesson = %v, want ErrNotFound", err)
	}
}

func TestReadingStartPreparationReplaysItsKeyAndRefusesItForAnotherLesson(t *testing.T) {
	r := newTestReadingRepo(t)
	ctx := context.Background()
	a, _ := mustReadingLesson(t, r, "A", "a")
	b, _ := mustReadingLesson(t, r, "B", "b")
	first, _, _, err := r.StartPreparation(ctx, prep("op-1", a.ID, readingT0, false))
	if err != nil {
		t.Fatal(err)
	}
	// The key replays even while the attempt is in progress, and a replay adds a row to nothing.
	got, passage, replay, err := r.StartPreparation(ctx, prep("op-1", a.ID, readingT0.Add(5*time.Second), false))
	if err != nil || !replay || got.ID != first.ID || passage == nil {
		t.Fatalf("replay = %+v replay=%v err=%v", got, replay, err)
	}
	if _, _, _, err := r.StartPreparation(ctx, prep("op-1", b.ID, readingT0, false)); !errors.Is(err, domain.ErrReadingOperationConflict) {
		t.Errorf("key for another lesson = %v, want ErrReadingOperationConflict", err)
	}
	if ps, _ := r.ListPreparations(ctx, a.ID); len(ps) != 1 {
		t.Errorf("%d attempts after a replay", len(ps))
	}
	if ps, _ := r.ListPreparations(ctx, b.ID); len(ps) != 0 {
		t.Errorf("a refused key left %d attempts on the other lesson", len(ps))
	}
}

func TestReadingStartPreparationRefusesWhileInProgressAndAfterAnUnknownOutcomeUntilConfirmed(t *testing.T) {
	r := newTestReadingRepo(t)
	ctx := context.Background()
	l, _ := mustReadingLesson(t, r, "T", "un")
	first, _, _, err := r.StartPreparation(ctx, prep("op-1", l.ID, readingT0, false))
	if err != nil {
		t.Fatal(err)
	}
	during := readingT0.Add(30 * time.Second)
	if latest, _, _, err := r.StartPreparation(ctx, prep("op-2", l.ID, during, false)); !errors.Is(err, domain.ErrReadingPreparationInProgress) || latest.ID != first.ID {
		t.Errorf("second start while running = %+v, %v; want ErrReadingPreparationInProgress with the running attempt", latest, err)
	}
	// Even a confirmation cannot start a second attempt while one is running.
	if _, _, _, err := r.StartPreparation(ctx, prep("op-2", l.ID, during, true)); !errors.Is(err, domain.ErrReadingPreparationInProgress) {
		t.Errorf("confirmed start while running = %v", err)
	}
	// At the deadline the unfinished attempt is unknown: refused unless confirmed.
	after := readingT0.Add(time.Minute)
	if latest, _, _, err := r.StartPreparation(ctx, prep("op-3", l.ID, after, false)); !errors.Is(err, domain.ErrReadingOutcomeUnknown) || latest.ID != first.ID {
		t.Errorf("start after an unknown outcome = %+v, %v; want ErrReadingOutcomeUnknown", latest, err)
	}
	second, _, replay, err := r.StartPreparation(ctx, prep("op-3", l.ID, after, true))
	if err != nil || replay || !second.AfterUnknown || second.ID == first.ID {
		t.Fatalf("confirmed retry = %+v replay=%v err=%v", second, replay, err)
	}
	if n := len(mustPreps(t, r, l.ID)); n != 2 {
		t.Errorf("%d attempts, want 2 (refusals write nothing)", n)
	}
	// Only the newest attempt decides: once the confirmed retry has finished,
	// the older unknown one no longer blocks a plain start.
	content := readingContent("Où ?")
	p0, _ := r.LatestPassage(ctx, l.ID)
	if _, _, err := r.FinishPreparation(ctx, second.ID, domain.ListeningOutcomeCompleted,
		domain.ReadingExercise{LessonID: l.ID, PassageID: p0.ID, Status: domain.ListeningExerciseCompleted, Generator: "g", Content: &content}, after.Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := r.StartPreparation(ctx, prep("op-4", l.ID, after.Add(time.Hour), false)); err != nil {
		t.Errorf("start after the retry finished = %v; the older unknown attempt must not count", err)
	}
}

func mustPreps(t *testing.T, r *ReadingRepository, lesson int64) []domain.ReadingPreparation {
	t.Helper()
	ps, err := r.ListPreparations(context.Background(), lesson)
	if err != nil {
		t.Fatal(err)
	}
	return ps
}

func TestReadingFinishPreparationStoresTheExerciseOnceAndLinksIt(t *testing.T) {
	r := newTestReadingRepo(t)
	ctx := context.Background()
	l, passage := mustReadingLesson(t, r, "T", "un")
	p, _, _, _ := r.StartPreparation(ctx, prep("op-1", l.ID, readingT0, false))
	content := readingContent("Où ?")
	at := readingT0.Add(10 * time.Second)
	done, ex, err := r.FinishPreparation(ctx, p.ID, domain.ListeningOutcomeCompleted,
		domain.ReadingExercise{LessonID: l.ID, PassageID: passage.ID, Status: domain.ListeningExerciseCompleted, Generator: "fake-model", Content: &content}, at)
	if err != nil {
		t.Fatal(err)
	}
	if done.Outcome != domain.ListeningOutcomeCompleted || done.FinishedAt == nil || !done.FinishedAt.Equal(at) || done.ExerciseID == nil || *done.ExerciseID != ex.ID ||
		done.State(at.Add(time.Hour)) != domain.ListeningOutcomeCompleted {
		t.Errorf("finished = %+v", done)
	}
	if ex.Content == nil || ex.Content.Items[0].Question != "Où ?" || ex.Generator != "fake-model" || !ex.CreatedAt.Equal(at) || ex.FailureCode != "" {
		t.Errorf("exercise = %+v", ex)
	}
	if _, _, err := r.FinishPreparation(ctx, p.ID, domain.ListeningOutcomeCompleted, domain.ReadingExercise{LessonID: l.ID, PassageID: passage.ID,
		Status: domain.ListeningExerciseCompleted, Generator: "g", Content: &content}, at); err == nil {
		t.Error("an attempt was finished twice")
	}
	if exs, _ := r.ListExercises(ctx, l.ID); len(exs) != 1 {
		t.Errorf("%d exercises after a refused second finish, want 1 (the insert must roll back)", len(exs))
	}
	// Finished attempts no longer block a new start.
	if _, _, _, err := r.StartPreparation(ctx, prep("op-2", l.ID, at, false)); err != nil {
		t.Errorf("start after a finished attempt = %v", err)
	}
}

func TestReadingFinishPreparationKeepsAFailureCodeAndNoContent(t *testing.T) {
	r := newTestReadingRepo(t)
	ctx := context.Background()
	l, passage := mustReadingLesson(t, r, "T", "un")
	p, _, _, _ := r.StartPreparation(ctx, prep("op-1", l.ID, readingT0, false))
	done, ex, err := r.FinishPreparation(ctx, p.ID, domain.ListeningOutcomeFailed,
		domain.ReadingExercise{LessonID: l.ID, PassageID: passage.ID, Status: domain.ListeningExerciseFailed, FailureCode: "invalid_output", Generator: "fake-model"}, readingT0.Add(time.Second))
	if err != nil {
		t.Fatal(err)
	}
	if ex.Status != domain.ListeningExerciseFailed || ex.FailureCode != "invalid_output" || ex.Content != nil || done.Outcome != domain.ListeningOutcomeFailed {
		t.Errorf("failed attempt = %+v / %+v", done, ex)
	}
	got, err := r.GetExercise(ctx, ex.ID)
	if err != nil || got.Content != nil || got.FailureCode != "invalid_output" {
		t.Errorf("GetExercise = %+v, %v", got, err)
	}
	if _, err := r.GetExercise(ctx, ex.ID+100); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("missing exercise = %v, want ErrNotFound", err)
	}
	if _, _, err := r.FinishPreparation(ctx, 9999, domain.ListeningOutcomeFailed, domain.ReadingExercise{LessonID: l.ID, PassageID: passage.ID,
		Status: domain.ListeningExerciseFailed, Generator: "g"}, readingT0); err == nil {
		t.Error("finished an attempt that does not exist")
	}
	if exs, _ := r.ListExercises(ctx, l.ID); len(exs) != 1 {
		t.Errorf("a refused finish left %d exercises, want 1", len(exs))
	}
}

func TestReadingListExercisesAndPreparationsAreNewestFirstPerLesson(t *testing.T) {
	r := newTestReadingRepo(t)
	ctx := context.Background()
	l, passage := mustReadingLesson(t, r, "T", "un")
	other, _ := mustReadingLesson(t, r, "U", "deux")
	if got, err := r.ListExercises(ctx, l.ID); err != nil || got == nil || len(got) != 0 {
		t.Errorf("no exercises = %#v, %v", got, err)
	}
	if got, err := r.ListPreparations(ctx, l.ID); err != nil || got == nil || len(got) != 0 {
		t.Errorf("no preparations = %#v, %v", got, err)
	}
	var ids []int64
	for i, op := range []string{"op-1", "op-2", "op-3"} {
		now := readingT0.Add(time.Duration(i) * time.Hour)
		p, _, _, err := r.StartPreparation(ctx, prep(op, l.ID, now, false))
		if err != nil {
			t.Fatal(err)
		}
		_, _, err = r.FinishPreparation(ctx, p.ID, domain.ListeningOutcomeFailed,
			domain.ReadingExercise{LessonID: l.ID, PassageID: passage.ID, Status: domain.ListeningExerciseFailed, FailureCode: "provider_timeout", Generator: "g"}, now.Add(time.Second))
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, p.ID)
	}
	ps := mustPreps(t, r, l.ID)
	if len(ps) != 3 || ps[0].ID != ids[2] || ps[2].ID != ids[0] {
		t.Errorf("preparations = %+v", ps)
	}
	exs, _ := r.ListExercises(ctx, l.ID)
	if len(exs) != 3 || exs[0].ID < exs[1].ID || exs[1].ID < exs[2].ID {
		t.Errorf("exercises not newest first: %+v", exs)
	}
	if len(mustPreps(t, r, other.ID)) != 0 {
		t.Error("another lesson's list shows these attempts")
	}
}

func TestReadingReadsRefuseCorruptStoredJSON(t *testing.T) {
	r := newTestReadingRepo(t)
	ctx := context.Background()
	l, passage := mustReadingLesson(t, r, "T", "un")
	content := readingContent("Q")
	p, _, _, _ := r.StartPreparation(ctx, prep("op-1", l.ID, readingT0, false))
	_, ex, err := r.FinishPreparation(ctx, p.ID, domain.ListeningOutcomeCompleted,
		domain.ReadingExercise{LessonID: l.ID, PassageID: passage.ID, Status: domain.ListeningExerciseCompleted, Generator: "g", Content: &content}, readingT0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := r.db.Exec(`UPDATE reading_passages SET segments = 'nope'`); err != nil {
		t.Fatal(err)
	}
	if _, err := r.LatestPassage(ctx, l.ID); err == nil {
		t.Error("a corrupt passage was read")
	}
	if _, err := r.db.Exec(`UPDATE reading_exercises SET content = 'nope' WHERE id = ?`, ex.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := r.GetExercise(ctx, ex.ID); err == nil {
		t.Error("a corrupt exercise was read")
	}
}
