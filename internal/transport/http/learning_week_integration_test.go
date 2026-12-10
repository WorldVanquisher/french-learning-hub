package http_test

// GET /learning-week?weeks_ago=: without the parameter the response is, byte
// for byte, what it was before the parameter existed (cmd/obsidian-export
// reads it); with it the same seven-day summary ends that many weeks earlier.

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
	_ "time/tzdata"

	"french-learning-app/internal/application"
	transporthttp "french-learning-app/internal/transport/http"
)

// fixedWeek serves BuildLearningWeek over fixed events and a fixed clock.
type fixedWeek struct{ now time.Time }

func (f fixedWeek) Week(_ context.Context, loc *time.Location, weeksAgo int) (application.LearningWeek, error) {
	at := func(day, hour int) time.Time { return time.Date(2026, 11, day, hour, 0, 0, 0, time.UTC) }
	return application.BuildLearningWeek([]application.LearningEvent{
		{Kind: application.EventProduction, Key: "writing:draft:3", Exercise: "writing:task:2", At: at(17, 8)},
		{Kind: application.EventOwnCorrection, Key: "writing:draft:4", Exercise: "writing:task:2", At: at(17, 9),
			Correction: &application.LearningCorrection{Skill: "writing", Title: "Lettre à Éloïse", TaskID: 2, Version: 2, PriorVersion: 1}},
		{Kind: application.EventOwnCorrection, Key: "speaking:transcript:5", At: at(18, 9),
			Correction: &application.LearningCorrection{Skill: "speaking", Title: "Invitation <1>", ExerciseID: 1, TakeID: 7, TakeNumber: 1, Version: 2, PriorVersion: 1}},
		{Kind: application.EventReviewed, Key: "notebook:saved:41", At: at(19, 8)},
		{Kind: application.EventReviewed, Key: "notebook:saved:41", At: at(19, 9)},
	}, f.now.AddDate(0, 0, -7*weeksAgo), loc), nil
}
func (f fixedWeek) Sources() map[string]bool {
	return map[string]bool{"speaking": true, "writing": true, "notebook": true}
}
func (f fixedWeek) Now() time.Time { return f.now }

// Captured from the handler before weeks_ago was added.
const goldenWeek = `{"corrections":[{"at":"2026-11-18T09:00:00Z","day":"2026-11-18","exercise_id":1,"prior_version":1,"skill":"speaking","take_id":7,"take_number":1,"title":"Invitation \u003c1\u003e","version":2},{"at":"2026-11-17T09:00:00Z","day":"2026-11-17","prior_version":1,"skill":"writing","task_id":2,"title":"Lettre à Éloïse","version":2}],"days":[{"day":"2026-11-13","own_corrections":0,"production":0,"provider_feedback":0,"reviewed":0},{"day":"2026-11-14","own_corrections":0,"production":0,"provider_feedback":0,"reviewed":0},{"day":"2026-11-15","own_corrections":0,"production":0,"provider_feedback":0,"reviewed":0},{"day":"2026-11-16","own_corrections":0,"production":0,"provider_feedback":0,"reviewed":0},{"day":"2026-11-17","own_corrections":1,"production":1,"provider_feedback":0,"reviewed":0},{"day":"2026-11-18","own_corrections":1,"production":0,"provider_feedback":0,"reviewed":0},{"day":"2026-11-19","own_corrections":0,"production":0,"provider_feedback":0,"reviewed":1}],"from":"2026-11-13","generated_at":"2026-11-19T10:00:00Z","min_for_shares":20,"production_share":null,"schema_version":"learning_week_v1","sources":{"notebook":true,"speaking":true,"writing":true},"sparse":true,"to":"2026-11-19","totals":{"active_days":3,"distinct_exercises":1,"duplicates_ignored":1,"own_corrections":2,"production":1,"provider_feedback":0,"reviewed":1},"zone":"Europe/Paris"}
`

func weekBody(t *testing.T, url string) (int, string) {
	t.Helper()
	res, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	b, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	return res.StatusCode, string(b)
}

func TestLearningWeek_WithoutWeeksAgoTheResponseIsUnchanged(t *testing.T) {
	handler := transporthttp.NewHandler(nil, nil, nil, nil, nil, nil, nil, nil, nil, nil,
		transporthttp.WithLearningWeek(fixedWeek{now: time.Date(2026, 11, 19, 10, 0, 0, 0, time.UTC)}))
	srv := httptest.NewServer(handler.Routes())
	t.Cleanup(srv.Close)
	for _, query := range []string{"?zone=Europe/Paris", "?zone=Europe/Paris&weeks_ago=0"} {
		status, body := weekBody(t, srv.URL+"/learning-week"+query)
		if status != http.StatusOK || body != goldenWeek {
			t.Fatalf("%s: %d\n got: %q\nwant: %q", query, status, body, goldenWeek)
		}
	}
}

func TestLearningWeek_WeeksAgoEndsThatManyWeeksEarlier(t *testing.T) {
	srv, _, _ := buildReviewTodayServer(t)
	zone := "America/Toronto"
	loc, err := time.LoadLocation(zone)
	if err != nil {
		t.Fatal(err)
	}
	day := func(offset int) string {
		y, m, d := time.Now().In(loc).Date()
		return time.Date(y, m, d+offset, 12, 0, 0, 0, loc).Format("2006-01-02")
	}
	// Work done today belongs to this week only.
	status, task := doJSON(t, http.MethodPost, srv.URL+"/writing/tasks", `{"title":"Lettre","prompt":"Écrivez.","requirements":[],"word_min":1,"word_max":80}`)
	if status != http.StatusCreated {
		t.Fatalf("task: %d %v", status, task)
	}
	if status, body := doJSON(t, http.MethodPost, srv.URL+"/writing/tasks/1/drafts", `{"text":"Bonjour."}`); status != http.StatusCreated {
		t.Fatalf("draft: %d %v", status, body)
	}
	for _, n := range []int{0, 1, 52} {
		status, w := doJSON(t, http.MethodGet, srv.URL+"/learning-week?zone="+zone+"&weeks_ago="+itoa(int64(n)), "")
		if status != http.StatusOK || w["schema_version"] != "learning_week_v1" {
			t.Fatalf("weeks_ago=%d: %d %v", n, status, w)
		}
		want := 0.0
		if n == 0 {
			want = 1.0
		}
		if w["from"] != day(-7*n-6) || w["to"] != day(-7*n) || len(w["days"].([]any)) != 7 || path(w, "totals", "production") != want {
			t.Fatalf("weeks_ago=%d: from %v to %v (want %s..%s) totals %v", n, w["from"], w["to"], day(-7*n-6), day(-7*n), w["totals"])
		}
		if _, added := w["weeks_ago"]; added {
			t.Fatal("learning_week_v1 gained a field")
		}
	}
	for _, bad := range []string{"-1", "53", "x7q", "", "1.5", "%2B1", "99999999999999999999"} {
		status, body := weekBody(t, srv.URL+"/learning-week?zone="+zone+"&weeks_ago="+bad)
		if status != http.StatusBadRequest || body != `{"error":"weeks_ago must be a whole number from 0 to 52"}`+"\n" {
			t.Fatalf("weeks_ago=%q: %d %s", bad, status, body)
		}
		if strings.Contains(body, "x7q") {
			t.Fatalf("the error repeats the input: %s", body)
		}
	}
}
