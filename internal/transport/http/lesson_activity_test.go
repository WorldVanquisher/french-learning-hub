package http_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
)

// GET /listening/materials and GET /reading/lessons give each lesson's
// last_activity_at: the learner's latest saved word (or saved mistake) on it,
// null before the first, so Continue can order the learner's own lessons by
// their latest action as it does starter days (review of F35A finding 2).
// Removing a word is not an action, as for starter days.
func TestLessonListsGiveTheLatestActionTime(t *testing.T) {
	f := newStarterFixture(t)
	_, imp := f.do(t, http.MethodPost, "/starter-course/import", nil)
	days := starterDays(t, imp)
	listening, _ := partID(t, days[0], "listening", "material_id")
	reading, _ := partID(t, days[0], "reading", "lesson_id")
	firstWord := func(segments string) (string, string) {
		t.Helper()
		var segs []struct {
			Text string `json:"text"`
		}
		if err := json.Unmarshal([]byte(segments), &segs); err != nil || len(segs) == 0 {
			t.Fatalf("segments %s: %v", segments, err)
		}
		return strings.Fields(segs[0].Text)[0], segs[0].Text
	}
	save := func(kind string, sourceID int64, phrase, sentence string) (int64, time.Time) {
		t.Helper()
		before := time.Now().UTC()
		code, body := f.do(t, http.MethodPost, "/saved-phrases", map[string]any{"phrase": phrase, "sentence": sentence,
			"source_kind": kind, "source_id": sourceID, "position": "1"})
		if code != http.StatusOK {
			t.Fatalf("save %s word = %d %v", kind, code, body)
		}
		return int64(body["item"].(map[string]any)["id"].(float64)), before
	}
	activity := func(path, list, key string, id int64) any {
		t.Helper()
		code, body := f.do(t, http.MethodGet, path, nil)
		if code != http.StatusOK {
			t.Fatalf("GET %s = %d", path, code)
		}
		for _, r := range body[list].([]any) {
			row := r.(map[string]any)
			if int64(row[key].(map[string]any)["id"].(float64)) == id {
				v, ok := row["last_activity_at"]
				if !ok {
					t.Fatalf("GET %s row %d has no last_activity_at", path, id)
				}
				return v
			}
		}
		t.Fatalf("GET %s: no row %d", path, id)
		return nil
	}
	if v := activity("/listening/materials", "materials", "material", listening); v != nil {
		t.Fatalf("listening last_activity_at before any action = %#v, want null", v)
	}
	if v := activity("/reading/lessons", "lessons", "lesson", reading); v != nil {
		t.Fatalf("reading last_activity_at before any action = %#v, want null", v)
	}

	var transcriptID, passageID int64
	var tSegs, pSegs string
	if err := f.db.QueryRow(`SELECT id, segments FROM listening_transcripts WHERE material_id = ?`, listening).Scan(&transcriptID, &tSegs); err != nil {
		t.Fatal(err)
	}
	if err := f.db.QueryRow(`SELECT id, segments FROM reading_passages WHERE lesson_id = ?`, reading).Scan(&passageID, &pSegs); err != nil {
		t.Fatal(err)
	}
	lp, ls := firstWord(tSegs)
	wordID, savedAt := save("listening", transcriptID, lp, ls)
	rp, rs := firstWord(pSegs)
	_, readAt := save("reading", passageID, rp, rs)

	parse := func(v any) time.Time {
		t.Helper()
		s, _ := v.(string)
		at, err := time.Parse(time.RFC3339Nano, s)
		if err != nil {
			t.Fatalf("last_activity_at = %#v: %v", v, err)
		}
		return at
	}
	la := parse(activity("/listening/materials", "materials", "material", listening))
	if la.Before(savedAt.Add(-time.Second)) {
		t.Fatalf("listening last_activity_at %v is before the save at %v", la, savedAt)
	}
	if ra := parse(activity("/reading/lessons", "lessons", "lesson", reading)); ra.Before(readAt.Add(-time.Second)) {
		t.Fatalf("reading last_activity_at %v is before the save at %v", ra, readAt)
	}

	time.Sleep(5 * time.Millisecond)
	if code, body := f.do(t, http.MethodDelete, fmt.Sprintf("/saved-phrases/%d", wordID), nil); code != http.StatusOK || body["saved"] != false {
		t.Fatalf("remove word = %d %v", code, body)
	}
	if after := parse(activity("/listening/materials", "materials", "material", listening)); !after.Equal(la) {
		t.Fatalf("listening last_activity_at after removing the word = %v, want %v (removing is not an action)", after, la)
	}
}
