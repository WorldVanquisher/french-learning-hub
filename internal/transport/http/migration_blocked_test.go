package http

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestMigrationBlockedHandler(t *testing.T) {
	h := NewMigrationBlockedHandler("migration_backup_required")
	cases := []struct {
		method, path string
		status       int
		reason       string
	}{
		{"GET", "/healthz", 200, ""},
		{"GET", "/api/healthz", 200, ""},
		{"GET", "/readyz", 503, "migration_backup_required"},
		{"GET", "/api/readyz", 503, "migration_backup_required"},
		{"GET", "/entries", 503, "migration_backup_required"},
		{"POST", "/captures", 503, "migration_backup_required"},
		{"GET", "/api/vocabulary", 503, "migration_backup_required"},
		{"GET", "/", 503, "migration_backup_required"},
	}
	for _, c := range cases {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(c.method, c.path, strings.NewReader("{}")))
		if rec.Code != c.status {
			t.Errorf("%s %s: %d, want %d", c.method, c.path, rec.Code, c.status)
			continue
		}
		var body map[string]string
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Errorf("%s %s: body %q", c.method, c.path, rec.Body.String())
			continue
		}
		if body["reason"] != c.reason {
			t.Errorf("%s %s: reason %q, want %q", c.method, c.path, body["reason"], c.reason)
		}
		if c.path == "/readyz" && body["status"] != "not_ready" {
			t.Errorf("readyz status %q", body["status"])
		}
		if strings.Contains(rec.Body.String(), ".db") || strings.Contains(rec.Body.String(), ".sql") {
			t.Errorf("%s %s leaks a path or migration name: %s", c.method, c.path, rec.Body.String())
		}
	}
}

func TestMigrationBlockedHandler_FailedRequestsAreLogged(t *testing.T) {
	var lines []string
	h := LogFailedRequests(NewMigrationBlockedHandler("migration_backup_required"), func(f string, a ...any) { lines = append(lines, f) })
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/readyz", nil))
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/healthz", nil))
	if len(lines) != 1 {
		t.Fatalf("want one request-failed line for the 503, got %d", len(lines))
	}
}
