package application

import (
	"context"
	"fmt"
	"testing"
	"time"
	_ "time/tzdata"

	"french-learning-app/internal/domain"
)

type rmSpeaking struct{}

func (rmSpeaking) ListExercises(context.Context) ([]domain.SpeakingExercise, error) {
	return []domain.SpeakingExercise{{ID: 1, Title: "Invitation"}}, nil
}
func (rmSpeaking) ListTakes(context.Context, int64) ([]domain.SpeakingTake, error) {
	return []domain.SpeakingTake{{ID: 1, Number: 1}}, nil
}
func (rmSpeaking) ListTranscripts(context.Context, int64) ([]domain.SpeakingTranscript, error) {
	return []domain.SpeakingTranscript{{ID: 5, TakeID: 1, Version: 1}, {ID: 6, TakeID: 1, Version: 2}}, nil
}
func (rmSpeaking) ListFeedback(context.Context, int64) ([]domain.SpeakingFeedback, error) {
	done := domain.ListeningExerciseCompleted
	return []domain.SpeakingFeedback{
		{ID: 200, ExerciseID: 1, TranscriptID: 6, Status: done, Generator: "openai", CreatedAt: time.Date(2026, 11, 18, 23, 30, 0, 0, time.UTC), // 11-19 00:30 in Paris
			Content: &domain.SpeakingFeedbackContent{Improvements: []domain.SpeakingImprovement{
				{Quote: "je veux que tu viens", Category: "grammar"}, {Quote: "tu", Category: "register"}}}},
		{ID: 201, ExerciseID: 1, TranscriptID: 6, Status: "failed", CreatedAt: time.Date(2026, 11, 19, 8, 0, 0, 0, time.UTC)},
		{ID: 202, ExerciseID: 1, TranscriptID: 5, Status: done, CreatedAt: time.Date(2026, 11, 10, 8, 0, 0, 0, time.UTC)}, // no readable content
		{ID: 203, ExerciseID: 1, TranscriptID: 5, Status: done, CreatedAt: time.Date(2026, 10, 20, 8, 0, 0, 0, time.UTC), // before the window
			Content: &domain.SpeakingFeedbackContent{Improvements: []domain.SpeakingImprovement{{Quote: "ancien", Category: "grammar"}}}},
	}, nil
}

type rmWriting struct{}

func (rmWriting) ListTasks(context.Context) ([]domain.WritingTask, error) {
	return []domain.WritingTask{{ID: 1, Title: "Lettre"}}, nil
}
func (rmWriting) ListDrafts(context.Context, int64) ([]domain.WritingDraft, error) {
	return []domain.WritingDraft{{ID: 10, TaskID: 1, Version: 1}, {ID: 11, TaskID: 1, Version: 2}}, nil
}
func (rmWriting) ListFeedback(context.Context, int64) ([]domain.WritingFeedback, error) {
	done := domain.ListeningExerciseCompleted
	wc := func(q, c string) domain.WritingCorrection { return domain.WritingCorrection{Quote: q, Category: c} }
	at := func(m, d int) time.Time { return time.Date(2026, time.Month(m), d, 9, 0, 0, 0, time.UTC) }
	return []domain.WritingFeedback{
		{ID: 100, TaskID: 1, DraftID: 10, Status: done, CreatedAt: at(10, 25), Content: &domain.WritingFeedbackContent{Corrections: []domain.WritingCorrection{wc("je suis allé", "grammar"), wc("chose", "vocabulary")}}},
		{ID: 101, TaskID: 1, DraftID: 10, Status: done, CreatedAt: at(11, 2), Content: &domain.WritingFeedbackContent{Corrections: []domain.WritingCorrection{wc("Je  suis allé", "grammar"), wc("un truc", "vocabulary")}}},
		{ID: 102, TaskID: 1, DraftID: 11, Status: done, CreatedAt: at(11, 15), Content: &domain.WritingFeedbackContent{Corrections: []domain.WritingCorrection{wc("il a mangé", "grammar"), wc("je suis allé", "grammar"), wc("tu veux", "register")}}},
	}, nil
}

type rmNotebook struct{}

func (rmNotebook) ListSources(context.Context) ([]domain.LearningCaptureSource, error) {
	ref := func(t string, id int64, item int) domain.CaptureSourceRef {
		return domain.CaptureSourceRef{Type: t, RecordID: id, Item: item}
	}
	return []domain.LearningCaptureSource{
		{EntryID: 1, Ref: ref(domain.SourceWritingCorrection, 102, 2), CreatedAt: time.Date(2026, 11, 16, 9, 0, 0, 0, time.UTC)},
		{EntryID: 2, Ref: ref(domain.SourceSpeakingImprovement, 200, 1), CreatedAt: time.Date(2026, 11, 19, 9, 0, 0, 0, time.UTC)},
		{EntryID: 3, Ref: ref(domain.SourceListeningItem, 7, 1), CreatedAt: time.Date(2026, 11, 10, 9, 0, 0, 0, time.UTC)},
		{EntryID: 4, Ref: ref(domain.SourceReadingItem, 8, 1), CreatedAt: time.Date(2026, 9, 1, 9, 0, 0, 0, time.UTC)},
	}, nil
}
func (rmNotebook) CurrentMarks(context.Context) (map[int64]domain.RetryMark, error) { return nil, nil }

func rmService(now time.Time) *LearningWeekService {
	s := NewLearningWeekService(rmSpeaking{}, rmWriting{}, rmNotebook{})
	s.now = func() time.Time { return now.UTC() }
	return s
}

// Worked out by hand from the records above; the week is 2026-11-13..19 in
// Paris and the window 2026-10-23..11-19 (four weeks of seven days).
func TestRepeatedMistakes_HandCounted(t *testing.T) {
	paris, _ := time.LoadLocation("Europe/Paris")
	s := rmService(time.Date(2026, 11, 19, 10, 0, 0, 0, paris))
	got, err := s.RepeatedMistakes(context.Background(), paris, 0)
	if err != nil {
		t.Fatal(err)
	}
	if got.From != "2026-10-23" || got.To != "2026-11-19" || got.WeekFrom != "2026-11-13" {
		t.Fatalf("window: %+v", got)
	}
	// 8 distinct mistakes: grammar 4, vocabulary 2, register 2; one report
	// item repeated the same quote on the same draft; vocabulary did not
	// recur this week, so it is not listed.
	if got.Categorised != 8 || got.Duplicates != 1 || len(got.Rows) != 2 || got.Unlisted != 1 || got.TooFew {
		t.Fatalf("totals: %+v", got)
	}
	if got.Uncategorised != 1 || got.Unreadable != 1 {
		t.Fatalf("uncategorised %d unreadable %d", got.Uncategorised, got.Unreadable)
	}
	g := got.Rows[0]
	if g.Category != "grammar" || g.Total != 4 || g.ThisWeek != 3 || fmt.Sprint(g.PerWeek) != "[1 0 0 3]" || g.Confirmed != 2 || g.ModelOnly != 2 || g.More != 0 || len(g.Items) != 4 {
		t.Fatalf("grammar: %+v", g)
	}
	r := got.Rows[1]
	if r.Category != "register" || r.Total != 2 || r.ThisWeek != 2 || fmt.Sprint(r.PerWeek) != "[0 0 0 2]" || r.Confirmed != 0 || r.ModelOnly != 2 {
		t.Fatalf("register: %+v", r)
	}
	// Newest first, each with the exact record to reopen.
	i0, i1, i3 := g.Items[0], g.Items[1], g.Items[3]
	if i0.Skill != "speaking" || i0.FeedbackID != 200 || i0.Item != 1 || i0.ExerciseID != 1 || i0.TakeNumber != 1 || i0.TranscriptID != 6 || i0.Version != 2 || i0.Quote != "je veux que tu viens" || !i0.Confirmed || i0.Day != "2026-11-19" {
		t.Fatalf("item0: %+v", i0)
	}
	if i1.Skill != "writing" || i1.FeedbackID != 102 || i1.Item != 2 || i1.TaskID != 1 || i1.DraftID != 11 || i1.Version != 2 || !i1.Confirmed {
		t.Fatalf("item1: %+v", i1)
	}
	if i3.FeedbackID != 100 || i3.Version != 1 || i3.Confirmed || i3.Day != "2026-10-25" {
		t.Fatalf("item3: %+v", i3)
	}
	// A second read of the same records gives the same answer.
	again, _ := s.RepeatedMistakes(context.Background(), paris, 0)
	if fmt.Sprint(again) != fmt.Sprint(got) {
		t.Fatal("not stable")
	}
}

// One week earlier: the window is 10-16..11-12 and the selected week 11-06..12.
func TestRepeatedMistakes_PastWeek(t *testing.T) {
	paris, _ := time.LoadLocation("Europe/Paris")
	s := rmService(time.Date(2026, 11, 19, 10, 0, 0, 0, paris))
	got, _ := s.RepeatedMistakes(context.Background(), paris, 1)
	// 4 distinct: grammar "ancien" (10-20) and "je suis allé" (10-25), vocabulary
	// "chose" (10-25) and "un truc" (11-02); none falls in 11-06..12.
	if got.WeekFrom != "2026-11-06" || got.To != "2026-11-12" || got.From != "2026-10-16" {
		t.Fatalf("window: %+v", got)
	}
	if len(got.Rows) != 0 || got.Categorised != 4 || got.Unlisted != 2 {
		t.Fatalf("rows %d categorised %d unlisted %d", len(got.Rows), got.Categorised, got.Unlisted)
	}
	if got.Uncategorised != 1 || !got.TooFew {
		t.Fatalf("uncategorised %d", got.Uncategorised)
	}
}

// The zone decides the week's edge: 23:30 UTC on 11-12 is 00:30 on 11-13 in Paris.
func TestBuildRepeatedMistakes_ZoneEdge(t *testing.T) {
	paris, _ := time.LoadLocation("Europe/Paris")
	items := []MistakeItem{
		{Skill: "writing", Category: "grammar", Quote: "a", FeedbackID: 1, Item: 1, TaskID: 1, Version: 1, At: time.Date(2026, 11, 12, 23, 30, 0, 0, time.UTC)},
		{Skill: "writing", Category: "grammar", Quote: "b", FeedbackID: 2, Item: 1, TaskID: 1, Version: 1, At: time.Date(2026, 11, 19, 8, 0, 0, 0, time.UTC)},
	}
	now := time.Date(2026, 11, 19, 12, 0, 0, 0, time.UTC)
	p := BuildRepeatedMistakes(items, now, paris)
	u := BuildRepeatedMistakes(items, now, time.UTC)
	if len(p.Rows) != 1 || p.Rows[0].ThisWeek != 2 || fmt.Sprint(p.Rows[0].PerWeek) != "[0 0 0 2]" {
		t.Fatalf("paris: %+v", p.Rows)
	}
	if len(u.Rows) != 1 || u.Rows[0].ThisWeek != 1 || fmt.Sprint(u.Rows[0].PerWeek) != "[0 0 1 1]" {
		t.Fatalf("utc: %+v", u.Rows)
	}
}

func TestBuildRepeatedMistakes_ItemCapAndTooFew(t *testing.T) {
	var items []MistakeItem
	for i := 0; i < 12; i++ {
		items = append(items, MistakeItem{Skill: "writing", Category: "spelling", Quote: fmt.Sprint("q", i), FeedbackID: int64(i + 1), Item: 1, TaskID: 1, Version: 1,
			At: time.Date(2026, 11, 10+i%9, 8, 0, 0, 0, time.UTC)})
	}
	got := BuildRepeatedMistakes(items, time.Date(2026, 11, 19, 12, 0, 0, 0, time.UTC), time.UTC)
	r := got.Rows[0]
	if r.Total != 12 || len(r.Items) != RepeatedMistakesMaxItems || r.More != 2 || got.TooFew {
		t.Fatalf("%+v", r)
	}
	few := BuildRepeatedMistakes(items[5:7], time.Date(2026, 11, 19, 12, 0, 0, 0, time.UTC), time.UTC)
	if !few.TooFew || len(few.Rows) != 1 {
		t.Fatalf("few: %+v", few)
	}
	if empty := BuildRepeatedMistakes(nil, time.Now(), time.UTC); !empty.TooFew || len(empty.Rows) != 0 {
		t.Fatalf("empty: %+v", empty)
	}
}

// bigWriting serves many tasks, each with one draft and one report of three
// corrections, spread over the 28 days before 2026-11-19.
type bigWriting struct{ tasks int }

func (b bigWriting) ListTasks(context.Context) ([]domain.WritingTask, error) {
	out := make([]domain.WritingTask, b.tasks)
	for i := range out {
		out[i] = domain.WritingTask{ID: int64(i + 1), Title: fmt.Sprint("Task ", i+1)}
	}
	return out, nil
}
func (bigWriting) ListDrafts(_ context.Context, id int64) ([]domain.WritingDraft, error) {
	return []domain.WritingDraft{{ID: id, TaskID: id, Version: 1}}, nil
}
func (bigWriting) ListFeedback(_ context.Context, id int64) ([]domain.WritingFeedback, error) {
	cats := []string{"grammar", "vocabulary", "spelling", "register", "punctuation", "organisation"}
	at := time.Date(2026, 11, 19, 9, 0, 0, 0, time.UTC).Add(-time.Duration(id%28) * 24 * time.Hour)
	var cs []domain.WritingCorrection
	for k := 0; k < 3; k++ {
		cs = append(cs, domain.WritingCorrection{Quote: fmt.Sprint("quote ", id, " ", k), Category: cats[int(id+int64(k))%len(cats)]})
	}
	return []domain.WritingFeedback{{ID: id, TaskID: id, DraftID: id, Status: domain.ListeningExerciseCompleted, CreatedAt: at, Content: &domain.WritingFeedbackContent{Corrections: cs}}}, nil
}

// Thousands of reports are read and counted in well under a second of CPU; the
// bound only catches a quadratic mistake. The measured time is logged.
func TestRepeatedMistakes_Large(t *testing.T) {
	const tasks = 5000
	s := NewLearningWeekService(nil, bigWriting{tasks}, nil)
	s.now = func() time.Time { return time.Date(2026, 11, 19, 12, 0, 0, 0, time.UTC) }
	start := time.Now()
	got, err := s.RepeatedMistakes(context.Background(), time.UTC, 0)
	took := time.Since(start)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("%d reports, %d correction items -> %d distinct in the window, %d rows, read and counted in %v", tasks, tasks*3, got.Categorised, len(got.Rows), took)
	if got.Categorised != tasks*3 || len(got.Rows) != 6 || got.Duplicates != 0 {
		t.Fatalf("categorised %d rows %d dup %d", got.Categorised, len(got.Rows), got.Duplicates)
	}
	total := 0
	for _, r := range got.Rows {
		total += r.Total
		if len(r.Items) != RepeatedMistakesMaxItems || r.More != r.Total-RepeatedMistakesMaxItems {
			t.Fatalf("%s: %d items, more %d of %d", r.Category, len(r.Items), r.More, r.Total)
		}
	}
	if total != tasks*3 {
		t.Fatalf("rows add up to %d", total)
	}
	if took > 5*time.Second {
		t.Fatalf("too slow: %v", took)
	}
}

// A quote the provider wrote that is not in the draft ("not_found") is not the
// learner's words: it is neither counted nor listed, and is said apart. The
// same words with a typographic or a straight apostrophe are one mistake.
func TestBuildRepeatedMistakes_UngroundedAndApostrophes(t *testing.T) {
	at := func(d int) time.Time { return time.Date(2026, 11, d, 9, 0, 0, 0, time.UTC) }
	items := []MistakeItem{
		{Skill: "writing", Category: "grammar", Quote: "j’ai allé", FeedbackID: 1, Item: 1, TaskID: 1, Version: 1, At: at(10)},
		{Skill: "writing", Category: "grammar", Quote: "j'ai allé", FeedbackID: 2, Item: 1, TaskID: 1, Version: 1, At: at(18)},
		{Skill: "writing", Category: "grammar", Quote: "invented", FeedbackID: 3, Item: 1, TaskID: 1, Version: 1, At: at(18), Ungrounded: true},
		{Skill: "writing", Category: "grammar", Quote: "autre", FeedbackID: 4, Item: 1, TaskID: 2, Version: 1, At: at(19)},
	}
	got := BuildRepeatedMistakes(items, time.Date(2026, 11, 19, 12, 0, 0, 0, time.UTC), time.UTC)
	if got.Categorised != 2 || got.Duplicates != 1 || got.Ungrounded != 1 {
		t.Fatalf("categorised %d duplicates %d ungrounded %d", got.Categorised, got.Duplicates, got.Ungrounded)
	}
	if len(got.Rows) != 1 || got.Rows[0].Total != 2 {
		t.Fatalf("rows %+v", got.Rows)
	}
	for _, it := range got.Rows[0].Items {
		if it.Quote == "invented" {
			t.Fatal("an ungrounded quote was listed")
		}
	}
}

// A category seen once, even this week, is not "repeated": it is not listed
// and is counted among the unlisted categories.
func TestBuildRepeatedMistakes_OnceIsNotRepeated(t *testing.T) {
	at := time.Date(2026, 11, 19, 9, 0, 0, 0, time.UTC)
	items := []MistakeItem{{Skill: "writing", Category: "grammar", Quote: "a", FeedbackID: 1, Item: 1, TaskID: 1, Version: 1, At: at}}
	got := BuildRepeatedMistakes(items, at, time.UTC)
	if len(got.Rows) != 0 || got.Unlisted != 1 || got.Categorised != 1 {
		t.Fatalf("rows %d unlisted %d categorised %d", len(got.Rows), got.Unlisted, got.Categorised)
	}
}
