package http_test

// A query string that cannot be parsed is refused. url.Values drops the pair it
// cannot read, so weeks_ago=%zz used to answer 200 with the current week.

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	transporthttp "french-learning-app/internal/transport/http"
)

func TestLearningWeek_UnreadableQueryIsRefused(t *testing.T) {
	handler := transporthttp.NewHandler(nil, nil, nil, nil, nil, nil, nil, nil, nil, nil,
		transporthttp.WithLearningWeek(fixedWeek{now: time.Date(2026, 11, 19, 10, 0, 0, 0, time.UTC)}))
	week := httptest.NewServer(handler.Routes())
	t.Cleanup(week.Close)
	today, _, _ := buildReviewTodayServer(t)
	const refusal = `{"error":"the query string cannot be read; check its percent escapes and separators"}` + "\n"
	for _, query := range []string{
		"weeks_ago=%zz",
		"weeks_ago=1;2",
		"weeks_ago=x7q%",
		"zone=%zz",
		"zone=Europe/Paris;x7q",
		"zone=Europe/Paris&weeks_ago=%zz",
		"zone=Europe/Paris&x7q=%zz",
	} {
		for _, url := range []string{week.URL + "/learning-week?" + query, today.URL + "/review-today?" + query} {
			status, body := weekBody(t, url)
			if status != http.StatusBadRequest || body != refusal {
				t.Errorf("%s: %d %.120s", strings.TrimPrefix(strings.TrimPrefix(url, week.URL), today.URL), status, body)
			}
		}
	}
	// Escapes that can be read still work.
	if status, body := weekBody(t, week.URL+"/learning-week?zone=Europe%2FParis&weeks_ago=%30"); status != http.StatusOK || body != goldenWeek {
		t.Fatalf("escaped query: %d %s", status, body)
	}
}
