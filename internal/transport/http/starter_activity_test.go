package http_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
)

// A day of the starter course is "done" once the learner did something on it,
// read from rows already stored: a saved writing version, a saved mistake from
// its reading or listening exercise, or a word saved (or unsaved) from its
// passage or transcript. Each part's last_activity_at is the time of the latest
// such row. Importing, re-importing or removing the course is not an action.
func TestStarterCourseDoneAndLastActivityComeFromLearnerRows(t *testing.T) {
	f := newStarterFixture(t)
	_, imp := f.do(t, http.MethodPost, "/starter-course/import", nil)
	days := starterDays(t, imp)
	assertNoActivity := func(label string, body map[string]any, except map[int]bool) {
		t.Helper()
		for _, d := range starterDays(t, body) {
			n := int(d["day"].(float64))
			if except[n] {
				continue
			}
			if done, ok := d["done"].(bool); !ok || done {
				t.Fatalf("%s: day %d done = %#v, want false", label, n, d["done"])
			}
			for _, part := range []string{"reading", "listening", "writing"} {
				if v, ok := d[part].(map[string]any)["last_activity_at"]; !ok || v != nil {
					t.Fatalf("%s: day %d %s last_activity_at = %#v (present %v), want null", label, n, part, v, ok)
				}
			}
		}
	}
	assertNoActivity("after import", imp, nil)
	_, again := f.do(t, http.MethodPost, "/starter-course/import", nil)
	assertNoActivity("after a second import", again, nil)

	// Day 2: a saved writing version.
	task2, _ := partID(t, days[1], "writing", "task_id")
	if code, body := f.do(t, http.MethodPost, fmt.Sprintf("/writing/tasks/%d/drafts", task2), map[string]any{"text": "Bonjour, je voudrais réserver une table pour deux."}); code != http.StatusCreated {
		t.Fatalf("draft = %d %v", code, body)
	}
	// Day 3: a saved mistake from the reading exercise (stored as POST /captures stores it).
	lesson3, _ := partID(t, days[2], "reading", "lesson_id")
	// Two saved mistakes; the later one has a fraction, so it sorts first as text.
	const earlierAt, mistakeAt = "2026-12-29T10:00:00Z", "2026-12-29T10:00:00.5Z"
	conn, err := f.db.Conn(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := conn.ExecContext(context.Background(), `PRAGMA foreign_keys = OFF`); err != nil {
		t.Fatal(err)
	}
	if _, err := conn.ExecContext(context.Background(), `INSERT INTO learning_capture_sources (capture_row_id, entry_id, source_type, record_id, item, created_at)
		VALUES (9101, 9101, 'reading_item', (SELECT id FROM reading_exercises WHERE lesson_id = ?1), 1, ?2),
		       (9102, 9102, 'reading_item', (SELECT id FROM reading_exercises WHERE lesson_id = ?1), 2, ?3)`, lesson3, mistakeAt, earlierAt); err != nil {
		t.Fatal(err)
	}
	_, _ = conn.ExecContext(context.Background(), `PRAGMA foreign_keys = ON`)
	_ = conn.Close()
	// Day 4: a word saved from the listening transcript.
	material4, _ := partID(t, days[3], "listening", "material_id")
	var transcriptID int64
	var segments string
	if err := f.db.QueryRow(`SELECT id, segments FROM listening_transcripts WHERE material_id = ?`, material4).Scan(&transcriptID, &segments); err != nil {
		t.Fatal(err)
	}
	var segs []struct {
		Text string `json:"text"`
	}
	if err := json.Unmarshal([]byte(segments), &segs); err != nil || len(segs) == 0 {
		t.Fatalf("segments %s: %v", segments, err)
	}
	word := strings.Fields(segs[0].Text)[0]
	if code, body := f.do(t, http.MethodPost, "/saved-phrases", map[string]any{"phrase": word, "sentence": segs[0].Text, "source_kind": "listening", "source_id": transcriptID, "position": "1"}); code != http.StatusOK {
		t.Fatalf("saved phrase = %d %v", code, body)
	}

	code, ov := f.do(t, http.MethodGet, "/starter-course", nil)
	if code != http.StatusOK {
		t.Fatalf("overview = %d", code)
	}
	got := starterDays(t, ov)
	assertNoActivity("after work on days 2-4", ov, map[int]bool{2: true, 3: true, 4: true})
	last := func(day int, part string) string {
		t.Helper()
		d := got[day-1]
		if d["done"] != true {
			t.Fatalf("day %d done = %#v, want true", day, d["done"])
		}
		v, _ := d[part].(map[string]any)["last_activity_at"].(string)
		if _, err := time.Parse(time.RFC3339Nano, v); err != nil {
			t.Fatalf("day %d %s last_activity_at = %q: %v", day, part, v, err)
		}
		return v
	}
	_ = last(2, "writing")
	if v := last(3, "reading"); v != mistakeAt {
		t.Fatalf("day 3 reading last_activity_at = %q, want %q", v, mistakeAt)
	}
	_ = last(4, "listening")
	for day, quiet := range map[int][]string{2: {"reading", "listening"}, 3: {"listening", "writing"}, 4: {"reading", "writing"}} {
		for _, part := range quiet {
			if v := got[day-1][part].(map[string]any)["last_activity_at"]; v != nil {
				t.Fatalf("day %d %s last_activity_at = %v, want null", day, part, v)
			}
		}
	}

	// Removing the course keeps the worked-on days and is not an action either.
	_, rem := f.do(t, http.MethodPost, "/starter-course/remove", nil)
	assertNoActivity("after remove", rem, map[int]bool{2: true, 3: true, 4: true})
	if after := starterDays(t, rem); after[2]["reading"].(map[string]any)["last_activity_at"] != mistakeAt || after[1]["done"] != true {
		t.Fatalf("after remove: day 3 = %v, day 2 = %v", after[2], after[1])
	}
}
