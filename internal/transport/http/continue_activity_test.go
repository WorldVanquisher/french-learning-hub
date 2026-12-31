package http_test

import (
	"fmt"
	"net/http"
	"testing"
	"time"
)

// Continue where you left off orders the learner's own records by their latest
// action (F35A finding 2), so the writing and speaking lists name it:
// last_activity_at is the latest saved version or take, or null before the
// first one. Fields are only added; the rest of each item is unchanged.
func TestWritingListGivesTheLatestSavedVersionTime(t *testing.T) {
	f := newStarterFixture(t)
	code, created := f.do(t, http.MethodPost, "/writing/tasks", map[string]any{"title": "Ma lettre", "prompt": "Écrivez à un ami.", "word_min": 10, "word_max": 80})
	if code != http.StatusCreated {
		t.Fatalf("create task = %d %v", code, created)
	}
	id := int64(created["task"].(map[string]any)["id"].(float64))
	activity := func() (any, bool) {
		t.Helper()
		_, list := f.do(t, http.MethodGet, "/writing/tasks", nil)
		for _, row := range list["tasks"].([]any) {
			m := row.(map[string]any)
			if int64(m["task"].(map[string]any)["id"].(float64)) == id {
				v, ok := m["last_activity_at"]
				return v, ok
			}
		}
		t.Fatalf("task %d not listed", id)
		return nil, false
	}
	if v, ok := activity(); !ok || v != nil {
		t.Fatalf("before a version: last_activity_at = %#v (present %v), want null", v, ok)
	}
	var last string
	for _, text := range []string{"Salut Paul, je t'écris pour te raconter mes vacances.", "Salut Paul, je t'écris pour te raconter mes belles vacances."} {
		code, view := f.do(t, http.MethodPost, fmt.Sprintf("/writing/tasks/%d/drafts", id), map[string]any{"text": text})
		if code != http.StatusCreated {
			t.Fatalf("draft = %d %v", code, view)
		}
		drafts := view["drafts"].([]any)
		last = drafts[len(drafts)-1].(map[string]any)["created_at"].(string)
		time.Sleep(2 * time.Millisecond)
	}
	v, _ := activity()
	got, err := time.Parse(time.RFC3339Nano, fmt.Sprint(v))
	if err != nil {
		t.Fatalf("last_activity_at = %#v: %v", v, err)
	}
	want, _ := time.Parse(time.RFC3339Nano, last)
	if !got.Equal(want) {
		t.Fatalf("last_activity_at = %v, want the latest version's %v", got, want)
	}
}

func TestSpeakingListGivesTheLatestTakeTime(t *testing.T) {
	f := newSpeakingFixture(t, false, time.Second)
	ex := f.start(t)
	activity := func() (any, bool) {
		t.Helper()
		_, list := doJSON(t, http.MethodGet, f.srv.URL+"/speaking/exercises", "")
		for _, row := range list["exercises"].([]any) {
			m := row.(map[string]any)
			if int64(path(m, "exercise", "id").(float64)) == ex {
				v, ok := m["last_activity_at"]
				return v, ok
			}
		}
		t.Fatalf("exercise %d not listed", ex)
		return nil, false
	}
	if v, ok := activity(); !ok || v != nil {
		t.Fatalf("before a take: last_activity_at = %#v (present %v), want null", v, ok)
	}
	_, view := f.recordTake(t, ex, nil)
	takes := view["takes"].([]any)
	at := takes[len(takes)-1].(map[string]any)["created_at"].(string)
	v, _ := activity()
	got, err := time.Parse(time.RFC3339Nano, fmt.Sprint(v))
	want, _ := time.Parse(time.RFC3339Nano, at)
	if err != nil || !got.Equal(want) {
		t.Fatalf("last_activity_at = %#v (%v), want the take's %q", v, err, at)
	}
}
