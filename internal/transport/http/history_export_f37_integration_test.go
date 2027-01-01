package http_test

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"french-learning-app/internal/application"
	"french-learning-app/internal/starter"
	"french-learning-app/internal/storage/sqlite"
	transporthttp "french-learning-app/internal/transport/http"
)

// learning_history_export_v1 revision 3 end to end (FLHR37 F37D-002…004): the
// saved phrases and the starter days done, from a real starter import and real
// saves on a disposable SQLite database. Synthetic French only.

func newF37HistoryServer(t *testing.T) (*httptest.Server, *sql.DB) {
	t.Helper()
	db, err := sqlite.Open(filepath.Join(t.TempDir(), "f37.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	starterSvc, err := application.NewStarterService(sqlite.NewStarterRepository(db), starter.PackJSON())
	if err != nil {
		t.Fatal(err)
	}
	phrases := sqlite.NewSavedPhraseRepository(db)
	history := application.NewHistoryExportService(nil, nil, nil, sqlite.NewEntryRepository(db), nil).WithSavedPhrases(phrases).WithStarterCourse(starterSvc)
	handler := transporthttp.NewHandler(nil, nil, nil, nil, nil, nil, nil, nil, nil, nil,
		transporthttp.WithStarterCourse(starterSvc),
		transporthttp.WithSavedPhrases(application.NewSavedPhraseService(phrases)),
		transporthttp.WithHistoryExport(history))
	srv := httptest.NewServer(handler.Routes())
	t.Cleanup(srv.Close)
	return srv, db
}

// f37SaveFromListening saves the first word of the first line of a starter
// day's listening transcript and returns the phrase id and the sentence.
func f37SaveFromListening(t *testing.T, srv *httptest.Server, db *sql.DB, days []map[string]any, day int, word int) (int64, string) {
	t.Helper()
	material, _ := partID(t, days[day-1], "listening", "material_id")
	var transcriptID int64
	var segments string
	if err := db.QueryRow(`SELECT id, segments FROM listening_transcripts WHERE material_id = ?`, material).Scan(&transcriptID, &segments); err != nil {
		t.Fatal(err)
	}
	var segs []struct {
		Text string `json:"text"`
	}
	if err := json.Unmarshal([]byte(segments), &segs); err != nil || len(segs) == 0 {
		t.Fatalf("segments %s: %v", segments, err)
	}
	body, _ := json.Marshal(map[string]any{"phrase": strings.Fields(segs[0].Text)[word], "sentence": segs[0].Text,
		"source_kind": "listening", "source_id": transcriptID, "position": "1"})
	code, out := doJSON(t, http.MethodPost, srv.URL+"/saved-phrases", string(body))
	if code != http.StatusOK {
		t.Fatalf("save on day %d: %d %v", day, code, out)
	}
	return int64(path(out, "item", "id").(float64)), segs[0].Text
}

func TestHistoryExportR3_SavedPhrasesAndStarterDaysFromStoredRecords(t *testing.T) {
	srv, db := newF37HistoryServer(t)
	code, imp := doJSON(t, http.MethodPost, srv.URL+"/starter-course/import", "")
	if code != http.StatusCreated {
		t.Fatalf("import: %d %v", code, imp)
	}
	days := starterDays(t, imp)
	kept, sentence := f37SaveFromListening(t, srv, db, days, 2, 0)
	removed, _ := f37SaveFromListening(t, srv, db, days, 5, 0)
	if code, out := doJSON(t, http.MethodDelete, fmt.Sprintf("%s/saved-phrases/%d", srv.URL, removed), ""); code != http.StatusOK || out["saved"] != false {
		t.Fatalf("remove: %d %v", code, out)
	}
	// The rule of GET /starter-course: days 2 and 5 are done (a word was saved on
	// each; removing one does not undo the day), every other day is not.
	_, ov := doJSON(t, http.MethodGet, srv.URL+"/starter-course", "")
	var done []float64
	for _, d := range starterDays(t, ov) {
		if d["done"] == true {
			done = append(done, d["day"].(float64))
		}
	}
	if fmt.Sprint(done) != "[2 5]" {
		t.Fatalf("starter course done days: %v", done)
	}

	for _, q := range []string{"?phrase_texts=true", "?saved_phrases=yes", "?starter_days=1"} {
		if status, _ := rawGet(t, srv.URL+"/learning-history/export"+q); status != http.StatusBadRequest {
			t.Fatalf("%s: %d", q, status)
		}
		if status, _ := doJSON(t, http.MethodGet, srv.URL+"/learning-history/export-preview"+q, ""); status != http.StatusBadRequest {
			t.Fatalf("preview %s: %d", q, status)
		}
	}
	// Default: neither section.
	_, plain := rawGet(t, srv.URL+"/learning-history/export")
	if bytes.Contains(plain, []byte(`"kind":"saved_phrase"`)) || bytes.Contains(plain, []byte(`"kind":"starter_day"`)) || !bytes.Contains(plain, []byte(`"revision":3`)) {
		t.Fatalf("default export: %s", plain)
	}
	// Both sections, texts omitted.
	_, body := rawGet(t, srv.URL+"/learning-history/export?saved_phrases=true&starter_days=true")
	if bytes.Contains(body, []byte(sentence)) {
		t.Fatal("the sentence was exported without phrase_texts")
	}
	var phrases, doneDays []map[string]any
	for _, r := range ndjsonLines(body) {
		switch r["kind"] {
		case "saved_phrase":
			phrases = append(phrases, r)
		case "starter_day":
			doneDays = append(doneDays, r)
		}
	}
	if len(phrases) != 1 || phrases[0]["ref"] != fmt.Sprintf("saved_phrase:%d", kept) || phrases[0]["phrase_state"] != "omitted" {
		t.Fatalf("saved phrases (the removed one is not exported): %v", phrases)
	}
	src := phrases[0]["source"].(map[string]any)
	if src["kind"] != "listening" || src["version"] != 1.0 || src["starter_key"] != "flh_starter_course_v1/d02-listening" || phrases[0]["saved_at"] == "" {
		t.Fatalf("phrase source: %v", phrases[0])
	}
	if len(doneDays) != 2 || doneDays[0]["day"] != 2.0 || doneDays[1]["day"] != 5.0 || doneDays[0]["done"] != true {
		t.Fatalf("starter days: %v", doneDays)
	}
	if path(doneDays[0], "parts", "listening", "last_activity_at") == nil || path(doneDays[0], "parts", "reading", "last_activity_at") != nil {
		t.Fatalf("day 2 parts: %v", doneDays[0])
	}
	// With the texts, and the round trip through the import preview.
	_, full := rawGet(t, srv.URL+"/learning-history/export?saved_phrases=true&phrase_texts=true&starter_days=true")
	if !bytes.Contains(full, []byte(`"sentence":`+mustJSON(t, sentence))) {
		t.Fatalf("texts asked: %s", full)
	}
	p := importPreview(t, srv, full)
	if p["integrity"] != "complete" || p["revision"] != 3.0 || p["same"] != 3.0 || p["new"] != 0.0 || p["conflicts"] != 0.0 || fmt.Sprint(p["uncompared_kinds"]) != "[]" {
		t.Fatalf("round trip: %v", p)
	}
	_, txt := rawGet(t, srv.URL+"/learning-history/export?format=text&saved_phrases=true&starter_days=true")
	if !strings.Contains(string(txt), "Saved phrase · listening:material:") || !strings.Contains(string(txt), "Starter course · day 5") || strings.Contains(string(txt), sentence) {
		t.Fatalf("text copy: %s", txt)
	}
}

func mustJSON(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}
