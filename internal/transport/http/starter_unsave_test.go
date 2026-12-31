package http_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
)

// Removing a saved word is not the learner's latest action on a lesson (F35A,
// finding 1): a word saved on day 1 and one on day 9, then the day 1 word
// removed, leaves day 9 as the latest. last_activity_at counts only saves
// (saved_phrase_events.saved = 1); the day stays done, as before, because the
// removed word was saved there first.
func TestStarterCourseUnsavedWordIsNotTheLatestAction(t *testing.T) {
	f := newStarterFixture(t)
	_, imp := f.do(t, http.MethodPost, "/starter-course/import", nil)
	days := starterDays(t, imp)
	saveWord := func(day int) int64 {
		t.Helper()
		material, _ := partID(t, days[day-1], "listening", "material_id")
		var transcriptID int64
		var segments string
		if err := f.db.QueryRow(`SELECT id, segments FROM listening_transcripts WHERE material_id = ?`, material).Scan(&transcriptID, &segments); err != nil {
			t.Fatal(err)
		}
		var segs []struct {
			Text string `json:"text"`
		}
		if err := json.Unmarshal([]byte(segments), &segs); err != nil || len(segs) == 0 {
			t.Fatalf("segments %s: %v", segments, err)
		}
		code, body := f.do(t, http.MethodPost, "/saved-phrases", map[string]any{"phrase": strings.Fields(segs[0].Text)[0], "sentence": segs[0].Text,
			"source_kind": "listening", "source_id": transcriptID, "position": "1"})
		if code != http.StatusOK {
			t.Fatalf("save word day %d = %d %v", day, code, body)
		}
		return int64(body["item"].(map[string]any)["id"].(float64))
	}
	day1 := saveWord(1)
	time.Sleep(5 * time.Millisecond)
	_ = saveWord(9)
	time.Sleep(5 * time.Millisecond)
	if code, body := f.do(t, http.MethodDelete, fmt.Sprintf("/saved-phrases/%d", day1), nil); code != http.StatusOK || body["saved"] != false {
		t.Fatalf("remove day 1 word = %d %v", code, body)
	}
	_, ov := f.do(t, http.MethodGet, "/starter-course", nil)
	got := starterDays(t, ov)
	at := func(day int) time.Time {
		t.Helper()
		d := got[day-1]
		if d["done"] != true {
			t.Fatalf("day %d done = %#v, want true (a word was saved there)", day, d["done"])
		}
		v, _ := d["listening"].(map[string]any)["last_activity_at"].(string)
		ts, err := time.Parse(time.RFC3339Nano, v)
		if err != nil {
			t.Fatalf("day %d listening last_activity_at = %q: %v", day, v, err)
		}
		return ts
	}
	if a1, a9 := at(1), at(9); !a9.After(a1) {
		t.Fatalf("day 1 last_activity_at %v is not before day 9's %v: removing the day 1 word counted as an action", a1, a9)
	}
}
