package http_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"french-learning-app/internal/application"
	"french-learning-app/internal/storage/sqlite"
	transporthttp "french-learning-app/internal/transport/http"
)

// Content error reports (F22D-002): store, replay, conflict, list and export through the real
// handler over a fresh database (migrations 001-025).

func reportServer(t *testing.T) http.Handler {
	t.Helper()
	db, err := sqlite.Open(filepath.Join(t.TempDir(), "reports.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	svc := application.NewContentErrorReportService(sqlite.NewContentErrorReportRepository(db))
	return transporthttp.NewHandler(nil, nil, nil, nil, nil, nil, nil, nil, nil, nil, transporthttp.WithContentErrorReports(svc)).Routes()
}

func do(h http.Handler, method, path, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

const reportBody = `{"report_id":"rep-0001-abcd","kind":"listening","content_id":"12","title":"U05 Au café","location":"exercise 3 question 4","category":"wrong_answer","note":"La réponse devrait être B.","excerpt":"Où est Paul ?"}`

func TestContentErrorReportsStoreReplayConflict(t *testing.T) {
	h := reportServer(t)
	rec := do(h, "POST", "/content-error-reports", reportBody)
	if rec.Code != 201 {
		t.Fatalf("first POST = %d %s", rec.Code, rec.Body)
	}
	rec = do(h, "POST", "/content-error-reports", reportBody)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"created":false`) {
		t.Fatalf("replay = %d %s, want 200 created=false", rec.Code, rec.Body)
	}
	other := strings.Replace(reportBody, "devrait être B", "devrait être C", 1)
	if rec = do(h, "POST", "/content-error-reports", other); rec.Code != 409 {
		t.Fatalf("same report_id, other content = %d, want 409", rec.Code)
	}
	rec = do(h, "GET", "/content-error-reports", "")
	var list struct {
		Count   int `json:"count"`
		Reports []struct {
			Note     string `json:"note"`
			Location string `json:"location"`
		} `json:"reports"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil || list.Count != 1 || list.Reports[0].Note != "La réponse devrait être B." {
		t.Fatalf("list = %s (%v), want the one original report", rec.Body, err)
	}
}

func TestContentErrorReportsRejectBadInput(t *testing.T) {
	h := reportServer(t)
	for name, body := range map[string]string{
		"unknown category": strings.Replace(reportBody, "wrong_answer", "nope", 1),
		"unknown kind":     strings.Replace(reportBody, `"listening"`, `"exam"`, 1),
		"short report id":  strings.Replace(reportBody, "rep-0001-abcd", "x", 1),
		"no content id":    strings.Replace(reportBody, `"content_id":"12"`, `"content_id":""`, 1),
		"long note":        strings.Replace(reportBody, "La réponse devrait être B.", strings.Repeat("é", 1001), 1),
		"unknown field":    strings.Replace(reportBody, `"kind"`, `"extra":1,"kind"`, 1),
		"not json":         "nope",
	} {
		if rec := do(h, "POST", "/content-error-reports", body); rec.Code != 400 {
			t.Errorf("%s: POST = %d %s, want 400", name, rec.Code, rec.Body)
		}
	}
	if rec := do(h, "GET", "/content-error-reports", ""); !strings.Contains(rec.Body.String(), `"count":0`) {
		t.Errorf("nothing may be stored after rejected input: %s", rec.Body)
	}
}

func TestContentErrorReportsExportAndUnavailable(t *testing.T) {
	h := reportServer(t)
	do(h, "POST", "/content-error-reports", reportBody)
	rec := do(h, "GET", "/content-error-reports/export", "")
	if rec.Code != 200 || !strings.Contains(rec.Header().Get("Content-Disposition"), "content-error-reports.json") ||
		!strings.Contains(rec.Body.String(), `"schema_version":"content_error_reports_v1"`) || !strings.Contains(rec.Body.String(), "rep-0001-abcd") {
		t.Fatalf("export = %d %v %s", rec.Code, rec.Header(), rec.Body)
	}
	bare := transporthttp.NewHandler(nil, nil, nil, nil, nil, nil, nil, nil, nil, nil).Routes()
	for _, p := range []string{"/content-error-reports", "/content-error-reports/export"} {
		if rec := do(bare, "GET", p, ""); rec.Code != 503 {
			t.Errorf("GET %s without the service = %d, want 503", p, rec.Code)
		}
	}
}

// report_id length counts characters, as the table's CHECK does: a short id in a multibyte script is
// a 400, never a 500, and eight accented letters are a valid id.
func TestContentErrorReportIDLengthCountsCharacters(t *testing.T) {
	h := reportServer(t)
	for _, id := range []string{"报告报告", "ééééééé"} {
		if rec := do(h, "POST", "/content-error-reports", strings.Replace(reportBody, "rep-0001-abcd", id, 1)); rec.Code != 400 {
			t.Errorf("report_id %q: POST = %d %s, want 400", id, rec.Code, rec.Body)
		}
	}
	if rec := do(h, "POST", "/content-error-reports", strings.Replace(reportBody, "rep-0001-abcd", "éééééééé", 1)); rec.Code != 201 {
		t.Errorf("8-character accented report_id: POST = %d %s, want 201", rec.Code, rec.Body)
	}
}
