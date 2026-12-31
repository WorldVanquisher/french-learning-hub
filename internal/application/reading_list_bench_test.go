package application_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"french-learning-app/internal/application"
	"french-learning-app/internal/domain"
	"french-learning-app/internal/reading"
	"french-learning-app/internal/storage/sqlite"
)

// F37E-005: GET /reading/lessons with thousands of lessons. seedReadingLessons
// stores n lessons straight into a fresh database: six paragraphs each, every
// second lesson a completed exercise (eight items), every fifth a second
// passage version, every seventh a failed exercise on its latest version,
// every eleventh an attempt still in progress and every thirteenth one whose
// outcome is unknown (its deadline passed).
func seedReadingLessons(tb testing.TB, n int) (*sql.DB, *application.ReadingService) {
	tb.Helper()
	db, err := sqlite.Open(filepath.Join(tb.TempDir(), "reading-list.db"))
	if err != nil {
		tb.Fatal(err)
	}
	tb.Cleanup(func() { _ = db.Close() })
	segs := make([]map[string]string, 6)
	for i := range segs {
		segs[i] = map[string]string{"id": fmt.Sprintf("p%d", i+1), "text": "Le marché ouvre à sept heures et les gens arrivent tôt pour acheter des légumes frais."}
	}
	segJSON, _ := json.Marshal(segs)
	shorter, _ := json.Marshal(segs[:3])
	items := make([]map[string]any, 8)
	for i := range items {
		items[i] = map[string]any{"kind": "detail", "question": "Quand le marché ouvre-t-il ?", "reference_answer": "À sept heures.", "evidence": []map[string]string{{"segment": "p1", "excerpt": "sept heures"}},
			"explanation_en": "The first paragraph says so.", "explanation_zh": "第一段这么说。"}
	}
	content, _ := json.Marshal(map[string]any{"items": items})
	const ts = "2026-12-01T08:00:00Z"
	tx, err := db.Begin()
	if err != nil {
		tb.Fatal(err)
	}
	exec := func(q string, args ...any) int64 {
		res, err := tx.Exec(q, args...)
		if err != nil {
			tb.Fatal(err)
		}
		id, _ := res.LastInsertId()
		return id
	}
	op := 0
	prep := func(lesson, passage int64, deadline string, outcome any, exercise any) {
		op++
		finished := any(nil)
		if outcome != nil {
			finished = ts
		}
		exec(`INSERT INTO reading_preparations (operation_id, lesson_id, passage_id, after_unknown, started_at, deadline_at, finished_at, outcome, exercise_id)
			VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?)`, fmt.Sprintf("op-%d", op), lesson, passage, ts, deadline, finished, outcome, exercise)
	}
	for i := 1; i <= n; i++ {
		lesson := exec(`INSERT INTO reading_lessons (title, origin, created_at) VALUES (?, 'learner', ?)`, fmt.Sprintf("Leçon %d", i), ts)
		passage := exec(`INSERT INTO reading_passages (lesson_id, version, segments, created_at) VALUES (?, 1, ?, ?)`, lesson, string(segJSON), ts)
		if i%2 == 0 {
			ex := exec(`INSERT INTO reading_exercises (lesson_id, passage_id, status, generator, content, created_at) VALUES (?, ?, 'completed', 'openai:bench', ?, ?)`, lesson, passage, string(content), ts)
			prep(lesson, passage, ts, "completed", ex)
		}
		if i%5 == 0 {
			passage = exec(`INSERT INTO reading_passages (lesson_id, version, segments, created_at) VALUES (?, 2, ?, ?)`, lesson, string(shorter), ts)
		}
		if i%7 == 0 {
			ex := exec(`INSERT INTO reading_exercises (lesson_id, passage_id, status, failure_code, generator, created_at) VALUES (?, ?, 'failed', 'provider_timeout', 'openai:bench', ?)`, lesson, passage, ts)
			prep(lesson, passage, ts, "failed", ex)
		}
		if i%11 == 0 {
			prep(lesson, passage, "2099-01-01T00:00:00Z", nil, nil)
		} else if i%13 == 0 {
			prep(lesson, passage, "2026-12-01T08:05:00Z", nil, nil)
		}
	}
	if err := tx.Commit(); err != nil {
		tb.Fatal(err)
	}
	svc, err := application.NewReadingService(sqlite.NewReadingRepository(db), nil, reading.ExamplePack(),
		application.WithReadingClock(func() time.Time { return time.Date(2026, 12, 2, 0, 0, 0, 0, time.UTC) }))
	if err != nil {
		tb.Fatal(err)
	}
	return db, svc
}

// The list says, for every lesson, exactly what opening the lesson says: its
// latest passage version, its paragraph count and its state.
func TestReadingListMatchesEachLesson(t *testing.T) {
	_, svc := seedReadingLessons(t, 300)
	ctx := context.Background()
	rows, err := svc.ListLessons(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 300 || rows[0].Lesson.ID != 300 || rows[299].Lesson.ID != 1 {
		t.Fatalf("got %d rows, first %d, last %d; want 300 newest first", len(rows), rows[0].Lesson.ID, rows[len(rows)-1].Lesson.ID)
	}
	states := map[string]int{}
	for _, row := range rows {
		v, err := svc.GetLesson(ctx, row.Lesson.ID)
		if err != nil {
			t.Fatal(err)
		}
		want := application.ReadingLessonSummary{Lesson: v.Lesson, PassageVersion: v.Passage.Version, Paragraphs: len(v.Passage.Segments), State: v.State, LastActivity: row.LastActivity}
		if !reflect.DeepEqual(row, want) {
			t.Fatalf("lesson %d: list %+v, lesson view %+v", row.Lesson.ID, row, want)
		}
		states[row.State]++
	}
	for _, s := range []string{domain.ReadingStateReady, domain.ReadingStatePrepared, domain.ReadingStateFailed, domain.ReadingStateInProgress, domain.ReadingStateUnknown} {
		if states[s] == 0 {
			t.Errorf("no lesson in state %q (%v): the seed should cover every state", s, states)
		}
	}
}

func BenchmarkReadingListLessons4000(b *testing.B) {
	_, svc := seedReadingLessons(b, 4000)
	ctx := context.Background()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		rows, err := svc.ListLessons(ctx)
		if err != nil || len(rows) != 4000 {
			b.Fatalf("%d rows, %v", len(rows), err)
		}
	}
}
