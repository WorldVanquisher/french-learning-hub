package http_test

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
)

// Removal must keep a starter reading lesson or listening lesson once the
// learner's own record is attached to it: a new passage or transcript version,
// a generated exercise, or a saved mistake. Each case touches one day.
func TestStarterCourseRemoveKeepsReadingAndListeningWithLearnerRows(t *testing.T) {
	f := newStarterFixture(t)
	_, imp := f.do(t, http.MethodPost, "/starter-course/import", nil)
	days := starterDays(t, imp)
	lesson := func(i int) int64 { id, _ := partID(t, days[i], "reading", "lesson_id"); return id }
	material := func(i int) int64 { id, _ := partID(t, days[i], "listening", "material_id"); return id }
	exec := func(q string, a ...any) {
		t.Helper()
		if _, err := f.db.Exec(q, a...); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	const ts = "2026-12-31T00:00:00Z"
	// Day 1 reading: a new passage version. Day 2 reading: a generated exercise.
	exec(`INSERT INTO reading_passages (lesson_id, version, segments, created_at) VALUES (?, 2, '[{"id":"p1","text":"Mon texte."}]', ?)`, lesson(0), ts)
	exec(`INSERT INTO reading_exercises (lesson_id, passage_id, status, failure_code, generator, created_at)
		VALUES (?, (SELECT id FROM reading_passages WHERE lesson_id = ? LIMIT 1), 'failed', 'invalid_output', 'openai:x:reading_exercise_v1', ?)`, lesson(1), lesson(1), ts)
	// Day 3 listening: a new transcript version. Day 4 listening: a generated exercise.
	exec(`INSERT INTO listening_transcripts (material_id, version, segments, has_timestamps, created_at) VALUES (?, 2, '[]', 0, ?)`, material(2), ts)
	exec(`INSERT INTO listening_exercises (material_id, transcript_id, status, failure_code, generator, created_at)
		VALUES (?, (SELECT id FROM listening_transcripts WHERE material_id = ? LIMIT 1), 'failed', 'invalid_output', 'openai:x:listening_exercise_v1', ?)`, material(3), material(3), ts)
	// Day 5 reading: a saved mistake that names the starter exercise.
	conn, err := f.db.Conn(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := conn.ExecContext(context.Background(), `PRAGMA foreign_keys = OFF`); err != nil {
		t.Fatal(err)
	}
	if _, err := conn.ExecContext(context.Background(), `INSERT INTO learning_capture_sources (capture_row_id, entry_id, source_type, record_id, item, created_at)
		VALUES (9001, 9001, 'reading_item', (SELECT id FROM reading_exercises WHERE lesson_id = ? AND generator = 'authored:flh_starter_course_v1'), 1, ?)`, lesson(4), ts); err != nil {
		t.Fatal(err)
	}
	// Turn the pragma back on and return the connection to the pool before the server uses it.
	_, _ = conn.ExecContext(context.Background(), `PRAGMA foreign_keys = ON`)
	_ = conn.Close()

	code, rem := f.do(t, http.MethodPost, "/starter-course/remove", nil)
	if code != http.StatusOK {
		t.Fatalf("remove = %d %v", code, rem)
	}
	var kept []string
	for _, k := range rem["kept"].([]any) {
		kept = append(kept, k.(string))
	}
	want := []string{"flh_starter_course_v1/d01-reading", "flh_starter_course_v1/d02-reading", "flh_starter_course_v1/d03-listening", "flh_starter_course_v1/d04-listening", "flh_starter_course_v1/d05-reading"}
	slices.Sort(want)
	if !slices.Equal(kept, want) {
		t.Fatalf("kept = %v\nwant   %v", kept, want)
	}
	if got := len(rem["removed"].([]any)); got != 3*len(days)-len(want) {
		t.Fatalf("removed %d, want %d", got, 3*len(days)-len(want))
	}
	for _, id := range []int64{lesson(0), lesson(1), lesson(4)} {
		if c, _ := f.do(t, http.MethodGet, fmt.Sprintf("/reading/lessons/%d", id), nil); c != http.StatusOK {
			t.Fatalf("kept reading lesson %d = %d", id, c)
		}
	}
}

// A word saved from a starter passage or transcript, and a content error report about a starter
// lesson, are the learner's own records that name it. Removal must keep that day, or the saved
// phrase would point at a passage that no longer exists. Days 6-7 carry no such record and go.
func TestStarterCourseRemoveKeepsDaysNamedBySavedPhrasesAndReports(t *testing.T) {
	f := newStarterFixture(t)
	_, imp := f.do(t, http.MethodPost, "/starter-course/import", nil)
	days := starterDays(t, imp)
	exec := func(q string, a ...any) {
		t.Helper()
		if _, err := f.db.Exec(q, a...); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	const ts = "2026-12-31T00:00:00Z"
	lesson, _ := partID(t, days[0], "reading", "lesson_id")
	material, _ := partID(t, days[1], "listening", "material_id")
	reportedLesson, _ := partID(t, days[2], "reading", "lesson_id")
	reportedMaterial, _ := partID(t, days[3], "listening", "material_id")
	// Day 1 reading: a phrase saved from its passage. Day 2 listening: a phrase saved from its transcript.
	exec(`INSERT INTO saved_phrases (phrase, phrase_key, sentence, sentence_key, source_kind, source_id, source_position, created_at)
		VALUES ('mot', 'mot', 'Un mot.', 'un mot.', 'reading', (SELECT id FROM reading_passages WHERE lesson_id = ? LIMIT 1), 'p1', ?)`, lesson, ts)
	exec(`INSERT INTO saved_phrase_events (phrase_id, saved, created_at) VALUES (1, 1, ?)`, ts)
	exec(`INSERT INTO saved_phrases (phrase, phrase_key, sentence, sentence_key, source_kind, source_id, source_position, created_at)
		VALUES ('mot', 'mot', 'Un autre mot.', 'un autre mot.', 'listening', (SELECT id FROM listening_transcripts WHERE material_id = ? LIMIT 1), '1', ?)`, material, ts)
	exec(`INSERT INTO saved_phrase_events (phrase_id, saved, created_at) VALUES (2, 1, ?)`, ts)
	// Day 3 reading and day 4 listening: a content error report.
	exec(`INSERT INTO content_error_reports (report_id, kind, content_id, title, location, category, note, excerpt, created_at)
		VALUES ('rep-0000-0001', 'reading', ?, 't', 'l', 'typo', 'n', 'e', ?)`, fmt.Sprint(reportedLesson), ts)
	exec(`INSERT INTO content_error_reports (report_id, kind, content_id, title, location, category, note, excerpt, created_at)
		VALUES ('rep-0000-0002', 'listening', ?, 't', 'l', 'typo', 'n', 'e', ?)`, fmt.Sprint(reportedMaterial), ts)

	code, rem := f.do(t, http.MethodPost, "/starter-course/remove", nil)
	if code != http.StatusOK {
		t.Fatalf("remove = %d %v", code, rem)
	}
	var kept []string
	for _, k := range rem["kept"].([]any) {
		kept = append(kept, k.(string))
	}
	want := []string{"flh_starter_course_v1/d01-reading", "flh_starter_course_v1/d02-listening", "flh_starter_course_v1/d03-reading", "flh_starter_course_v1/d04-listening"}
	slices.Sort(want)
	if !slices.Equal(kept, want) {
		t.Fatalf("kept = %v\nwant   %v", kept, want)
	}
	if got := f.count(t, `SELECT COUNT(*) FROM saved_phrases WHERE source_kind = 'reading' AND source_id NOT IN (SELECT id FROM reading_passages)`); got != 0 {
		t.Fatalf("%d saved phrases point at a removed passage", got)
	}
}

// A starter passage or transcript removed while its page is still open on screen: a word
// selected there cannot be saved any more. The server refuses it with 410 and says why,
// instead of keeping a saved phrase whose text no longer exists.
func TestStarterCourseRemovedTextRefusesNewSavedPhrases(t *testing.T) {
	f := newStarterFixture(t)
	_, imp := f.do(t, http.MethodPost, "/starter-course/import", nil)
	days := starterDays(t, imp)
	lesson, _ := partID(t, days[0], "reading", "lesson_id")
	material, _ := partID(t, days[0], "listening", "material_id")
	var passage, transcript int64
	if err := f.db.QueryRow(`SELECT id FROM reading_passages WHERE lesson_id = ?`, lesson).Scan(&passage); err != nil {
		t.Fatal(err)
	}
	if err := f.db.QueryRow(`SELECT id FROM listening_transcripts WHERE material_id = ?`, material).Scan(&transcript); err != nil {
		t.Fatal(err)
	}
	if code, rem := f.do(t, http.MethodPost, "/starter-course/remove", nil); code != http.StatusOK {
		t.Fatalf("remove = %d %v", code, rem)
	}
	for kind, id := range map[string]int64{"reading": passage, "listening": transcript} {
		code, body := f.do(t, http.MethodPost, "/saved-phrases", map[string]any{"phrase": "mot", "sentence": "Un mot.", "source_kind": kind, "source_id": id, "position": "p1"})
		msg, _ := body["error"].(string)
		if code != http.StatusGone || !strings.Contains(msg, "no longer exists") {
			t.Fatalf("%s save after removal = %d %v, want 410 naming the removed text", kind, code, body)
		}
	}
	if got := f.count(t, `SELECT COUNT(*) FROM saved_phrases`); got != 0 {
		t.Fatalf("%d saved phrases written for removed texts", got)
	}
}
