package http_test

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
	_ "time/tzdata"

	"french-learning-app/internal/application"
	transporthttp "french-learning-app/internal/transport/http"
)

type fixedMistakes struct{ fixedWeek }

func (f fixedMistakes) RepeatedMistakes(_ context.Context, loc *time.Location, weeksAgo int) (application.RepeatedMistakes, error) {
	at := func(d int) time.Time { return time.Date(2026, 11, d, 8, 0, 0, 0, time.UTC) }
	it := func(id int64, d int, q string, c bool) application.MistakeItem {
		return application.MistakeItem{Skill: "writing", Category: "grammar", Quote: q, FeedbackID: id, Item: 1, TaskID: 2, DraftID: 4, Version: 2, Title: "Lettre <1>", At: at(d), Confirmed: c}
	}
	return application.BuildRepeatedMistakes([]application.MistakeItem{it(1, 15, "je suis allé", true), it(2, 17, "il a mangé", false)}, f.now.AddDate(0, 0, -7*weeksAgo), loc), nil
}

func TestRepeatedMistakes_Route(t *testing.T) {
	now := time.Date(2026, 11, 19, 10, 0, 0, 0, time.UTC)
	for name, svc := range map[string]transporthttp.LearningWeekService{"wired": fixedMistakes{fixedWeek{now: now}}, "plain": fixedWeek{now: now}} {
		handler := transporthttp.NewHandler(nil, nil, nil, nil, nil, nil, nil, nil, nil, nil, transporthttp.WithLearningWeek(svc))
		srv := httptest.NewServer(handler.Routes())
		code, body := weekBody(t, srv.URL+"/learning-week/repeated-mistakes?zone=Europe/Paris")
		if name == "plain" {
			if code != 503 {
				t.Fatalf("plain: %d", code)
			}
			srv.Close()
			continue
		}
		if code != 200 {
			t.Fatalf("%d %s", code, body)
		}
		var got struct {
			Schema string `json:"schema_version"`
			Rows   []struct {
				Category string `json:"category"`
				Total    int    `json:"total"`
				Items    []struct {
					FeedbackID int64  `json:"feedback_id"`
					DraftID    int64  `json:"draft_id"`
					Confirmed  bool   `json:"confirmed"`
					Title      string `json:"title"`
				} `json:"items"`
			} `json:"rows"`
			TooFew bool `json:"too_few"`
		}
		if err := json.Unmarshal([]byte(body), &got); err != nil {
			t.Fatal(err)
		}
		if got.Schema != "repeated_mistakes_v1" || len(got.Rows) != 1 || got.Rows[0].Total != 2 || got.Rows[0].Items[0].FeedbackID != 2 || got.Rows[0].Items[1].Confirmed != true || got.Rows[0].Items[0].DraftID != 4 || !got.TooFew {
			t.Fatalf("%s", body)
		}
		for _, bad := range []string{"?zone=Nowhere/Land", "?weeks_ago=53", "?weeks_ago=x", "?zone=%zz"} {
			if code, body := weekBody(t, srv.URL+"/learning-week/repeated-mistakes"+bad); code != 400 || strings.Contains(body, "Nowhere") {
				t.Fatalf("%s: %d %s", bad, code, body)
			}
		}
		srv.Close()
	}
}
