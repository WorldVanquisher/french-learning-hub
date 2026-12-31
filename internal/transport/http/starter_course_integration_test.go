package http_test

// Starter course end to end: the real handler and SQLite repositories with
// every provider off (no generator anywhere). Import twice, open every day in
// Reading, Listening and Writing, remove, and check that learner work is kept.

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"french-learning-app/internal/application"
	"french-learning-app/internal/reading"
	"french-learning-app/internal/starter"
	"french-learning-app/internal/storage/sqlite"
	transporthttp "french-learning-app/internal/transport/http"
	"french-learning-app/internal/writing"
)

type starterFixture struct {
	db     *sql.DB
	routes http.Handler
}

func newStarterFixture(t *testing.T) *starterFixture {
	t.Helper()
	db, err := sqlite.Open(filepath.Join(t.TempDir(), "starter.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	starterSvc, err := application.NewStarterService(sqlite.NewStarterRepository(db), starter.PackJSON())
	if err != nil {
		t.Fatal(err)
	}
	readingSvc, err := application.NewReadingService(sqlite.NewReadingRepository(db), nil, reading.ExamplePack())
	if err != nil {
		t.Fatal(err)
	}
	writingSvc, err := application.NewWritingService(sqlite.NewWritingRepository(db), nil, writing.ExamplePrompts())
	if err != nil {
		t.Fatal(err)
	}
	entryRepo := sqlite.NewEntryRepository(db)
	analysisRepo := sqlite.NewAnalysisRepository(db)
	feedbackRepo := sqlite.NewFeedbackRepository(db)
	knowledgeRepo := sqlite.NewKnowledgeRepository(db)
	conceptRepo := sqlite.NewConceptRepository(db)
	annotation := application.NewEffectiveAnnotationService(conceptRepo, conceptRepo)
	handler := transporthttp.NewHandler(
		application.NewEntryService(entryRepo), application.NewAnalysisService(entryRepo, analysisRepo, nil),
		application.NewFeedbackService(feedbackRepo), application.NewEffectiveAnalysisService(analysisRepo, feedbackRepo),
		application.NewInventoryService(sqlite.NewInventoryRepository(db)), application.NewCaptureService(sqlite.NewCaptureRepository(db)),
		application.NewKnowledgeService(entryRepo, analysisRepo, feedbackRepo, knowledgeRepo, sqlite.NewAdmissionRepository(db), nil),
		application.NewConceptService(knowledgeRepo, conceptRepo, conceptRepo), annotation,
		application.NewConceptAnnotationDatasetService(annotation, knowledgeRepo, conceptRepo),
		transporthttp.WithReading(readingSvc),
		transporthttp.WithWriting(writingSvc),
		transporthttp.WithListening(application.NewListeningService(sqlite.NewListeningRepository(db), nil)),
		transporthttp.WithStarterCourse(starterSvc),
		transporthttp.WithSavedPhrases(application.NewSavedPhraseService(sqlite.NewSavedPhraseRepository(db))),
	)
	return &starterFixture{db: db, routes: handler.Routes()}
}

func (f *starterFixture) do(t *testing.T, method, path string, body any) (int, map[string]any) {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatal(err)
		}
	}
	req := httptest.NewRequest(method, path, &buf)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	f.routes.ServeHTTP(rec, req)
	out := map[string]any{}
	if rec.Body.Len() > 0 {
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatalf("%s %s: not JSON: %s", method, path, rec.Body.String())
		}
	}
	return rec.Code, out
}

func (f *starterFixture) count(t *testing.T, query string) int {
	t.Helper()
	var n int
	if err := f.db.QueryRow(query).Scan(&n); err != nil {
		t.Fatalf("%s: %v", query, err)
	}
	return n
}

// tableCounts is every row the starter import may write.
func (f *starterFixture) tableCounts(t *testing.T) string {
	t.Helper()
	var parts []string
	for _, table := range []string{"reading_lessons", "reading_passages", "reading_exercises", "listening_materials",
		"listening_transcripts", "listening_exercises", "writing_tasks", "writing_drafts"} {
		parts = append(parts, fmt.Sprintf("%s=%d", table, f.count(t, "SELECT COUNT(*) FROM "+table)))
	}
	return strings.Join(parts, " ")
}

func starterDays(t *testing.T, body map[string]any) []map[string]any {
	t.Helper()
	raw, ok := body["days"].([]any)
	if !ok {
		t.Fatalf("no days in %v", body)
	}
	out := make([]map[string]any, len(raw))
	for i, d := range raw {
		out[i] = d.(map[string]any)
	}
	return out
}

func partID(t *testing.T, day map[string]any, part, field string) (int64, bool) {
	t.Helper()
	v := day[part].(map[string]any)[field]
	if v == nil {
		return 0, false
	}
	return int64(v.(float64)), true
}

func TestStarterCourseImportIsIdempotentAndEveryDayOpensWithProvidersOff(t *testing.T) {
	f := newStarterFixture(t)
	code, ov := f.do(t, http.MethodGet, "/starter-course", nil)
	if code != http.StatusOK || ov["imported"].(float64) != 0 {
		t.Fatalf("empty overview = %d %v", code, ov)
	}
	days := starterDays(t, ov)
	if len(days) < starter.MinDays {
		t.Fatalf("%d days, want at least %d", len(days), starter.MinDays)
	}
	if ov["total"].(float64) != float64(3*len(days)) {
		t.Fatalf("total = %v for %d days", ov["total"], len(days))
	}

	code, first := f.do(t, http.MethodPost, "/starter-course/import", nil)
	if code != http.StatusCreated || first["added"].(float64) != float64(3*len(days)) || first["already_present"].(float64) != 0 {
		t.Fatalf("first import = %d added=%v present=%v", code, first["added"], first["already_present"])
	}
	afterFirst := f.tableCounts(t)

	code, second := f.do(t, http.MethodPost, "/starter-course/import", nil)
	if code != http.StatusOK || second["added"].(float64) != 0 || second["already_present"].(float64) != float64(3*len(days)) {
		t.Fatalf("second import = %d added=%v present=%v", code, second["added"], second["already_present"])
	}
	if got := f.tableCounts(t); got != afterFirst {
		t.Fatalf("second import changed rows:\n before %s\n after  %s", afterFirst, got)
	}

	for _, d := range starterDays(t, second) {
		n := int(d["day"].(float64))
		rid, ok := partID(t, d, "reading", "lesson_id")
		if !ok {
			t.Fatalf("day %d: no reading lesson", n)
		}
		code, lesson := f.do(t, http.MethodGet, fmt.Sprintf("/reading/lessons/%d", rid), nil)
		if code != http.StatusOK {
			t.Fatalf("day %d reading = %d %v", n, code, lesson)
		}
		ex := lesson["exercises"].([]any)
		if len(ex) != 1 || ex[0].(map[string]any)["generator"] != "authored:flh_starter_course_v1" {
			t.Fatalf("day %d reading exercises = %v", n, ex)
		}
		lid, ok := partID(t, d, "listening", "material_id")
		if !ok {
			t.Fatalf("day %d: no listening lesson", n)
		}
		code, lis := f.do(t, http.MethodGet, fmt.Sprintf("/listening/materials/%d", lid), nil)
		if code != http.StatusOK || lis["current_exercise_id"] == nil {
			t.Fatalf("day %d listening = %d current=%v", n, code, lis["current_exercise_id"])
		}
		wid, ok := partID(t, d, "writing", "task_id")
		if !ok {
			t.Fatalf("day %d: no writing task", n)
		}
		if code, task := f.do(t, http.MethodGet, fmt.Sprintf("/writing/tasks/%d", wid), nil); code != http.StatusOK {
			t.Fatalf("day %d writing = %d %v", n, code, task)
		}
	}
	// Day 1 is inserted last, so lists that show newest first start with it.
	d1, _ := partID(t, starterDays(t, second)[0], "reading", "lesson_id")
	d2, _ := partID(t, starterDays(t, second)[1], "reading", "lesson_id")
	if d1 <= d2 {
		t.Fatalf("day 1 lesson %d should be newer than day 2 lesson %d", d1, d2)
	}
}

func TestStarterCourseSourceNoticeInBothLanguages(t *testing.T) {
	f := newStarterFixture(t)
	_, ov := f.do(t, http.MethodGet, "/starter-course", nil)
	src := ov["source"].(map[string]any)
	if src["kind"] != "machine_authored" || !strings.Contains(src["notice_en"].(string), "not official exam material") ||
		!strings.Contains(src["notice_zh"].(string), "不是官方考试材料") {
		t.Fatalf("source = %v", src)
	}
	for _, d := range starterDays(t, ov) {
		for _, part := range []string{"reading", "listening", "writing"} {
			if title, _ := d[part].(map[string]any)["title"].(string); strings.TrimSpace(title) == "" {
				t.Fatalf("day %v %s has no title", d["day"], part)
			}
		}
	}
}

func TestStarterCourseRemoveKeepsLearnerWorkAndTouchedDays(t *testing.T) {
	f := newStarterFixture(t)
	// The learner's own records, made before the import.
	code, own := f.do(t, http.MethodPost, "/reading/lessons", map[string]any{"title": "Mon article", "text": "Un paragraphe à moi."})
	if code != http.StatusCreated {
		t.Fatalf("learner reading = %d %v", code, own)
	}
	code, ownTask := f.do(t, http.MethodPost, "/writing/tasks", map[string]any{"title": "Ma tâche", "prompt": "Écrire à un ami.", "requirements": []string{}, "word_min": 10, "word_max": 50})
	if code != http.StatusCreated {
		t.Fatalf("learner writing = %d %v", code, ownTask)
	}
	before := f.tableCounts(t)

	_, imp := f.do(t, http.MethodPost, "/starter-course/import", nil)
	days := starterDays(t, imp)
	day1Task, _ := partID(t, days[0], "writing", "task_id")
	if code, body := f.do(t, http.MethodPost, fmt.Sprintf("/writing/tasks/%d/drafts", day1Task), map[string]any{"text": "Bonjour Madame Tremblay, merci pour votre message."}); code != http.StatusCreated {
		t.Fatalf("draft = %d %v", code, body)
	}

	code, rem := f.do(t, http.MethodPost, "/starter-course/remove", nil)
	if code != http.StatusOK {
		t.Fatalf("remove = %d %v", code, rem)
	}
	kept := rem["kept"].([]any)
	if len(kept) != 1 || kept[0] != "flh_starter_course_v1/d01-writing" {
		t.Fatalf("kept = %v", kept)
	}
	if got := len(rem["removed"].([]any)); got != 3*len(days)-1 {
		t.Fatalf("removed %d, want %d", got, 3*len(days)-1)
	}
	if rem["imported"].(float64) != 1 {
		t.Fatalf("imported after remove = %v", rem["imported"])
	}
	// Only the learner's rows and the touched day-1 task (with its draft) remain.
	want := strings.NewReplacer("writing_tasks=1", "writing_tasks=2", "writing_drafts=0", "writing_drafts=1").Replace(before)
	if got := f.tableCounts(t); got != want {
		t.Fatalf("after remove:\n got  %s\n want %s", got, want)
	}
	if code, _ := f.do(t, http.MethodGet, fmt.Sprintf("/reading/lessons/%d", int64(own["lesson"].(map[string]any)["id"].(float64))), nil); code != http.StatusOK {
		t.Fatalf("learner lesson after remove = %d", code)
	}

	// Import again restores the removed days and leaves the kept task as it is.
	code, again := f.do(t, http.MethodPost, "/starter-course/import", nil)
	if code != http.StatusCreated || again["added"].(float64) != float64(3*len(days)-1) {
		t.Fatalf("re-import = %d added=%v", code, again["added"])
	}
	if id, _ := partID(t, starterDays(t, again)[0], "writing", "task_id"); id != day1Task {
		t.Fatalf("day 1 task changed from %d to %d", day1Task, id)
	}
}

func TestStarterCourseUnavailableWithoutService(t *testing.T) {
	f := newReadingFixture(t, false, "", nil, 0)
	resp, err := http.Get(f.srv.URL + "/starter-course")
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503", resp.StatusCode)
	}
}

// The Listening page reads exercise.content.annotations.length when the learner presses "Reveal answers and
// evidence". An authored script has no vocabulary notes, and the stored content said "annotations":null, so the
// page crashed to a blank screen on the first reveal of the first listening lesson (found by the first-use walk).
// The API must send an array, including for content stored before this fix.
func TestStarterListeningContentAnnotationsIsAnArray(t *testing.T) {
	f := newStarterFixture(t)
	if code, _ := f.do(t, http.MethodPost, "/starter-course/import", nil); code != http.StatusCreated {
		t.Fatalf("import = %d", code)
	}
	code, ov := f.do(t, http.MethodGet, "/starter-course", nil)
	if code != http.StatusOK {
		t.Fatalf("overview = %d", code)
	}
	lid, ok := partID(t, starterDays(t, ov)[0], "listening", "material_id")
	if !ok {
		t.Fatal("day 1 has no listening lesson")
	}
	// The same shape as a database written before the fix: null annotations in the stored JSON.
	if _, err := f.db.Exec(`UPDATE listening_exercises SET content = json_set(content, '$.annotations', json('null')) WHERE material_id = ?`, lid); err != nil {
		t.Fatal(err)
	}
	_, lis := f.do(t, http.MethodGet, fmt.Sprintf("/listening/materials/%d", lid), nil)
	exercises, _ := lis["exercises"].([]any)
	if len(exercises) == 0 {
		t.Fatalf("no exercises in %v", lis)
	}
	for _, e := range exercises {
		content, _ := e.(map[string]any)["content"].(map[string]any)
		if content == nil {
			continue
		}
		if _, isArray := content["annotations"].([]any); !isArray {
			t.Fatalf("content.annotations = %#v, want an array", content["annotations"])
		}
	}
}
