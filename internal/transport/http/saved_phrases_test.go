package http_test

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"french-learning-app/internal/application"
	"french-learning-app/internal/storage/sqlite"
	transporthttp "french-learning-app/internal/transport/http"
)

func newPhraseServer(t *testing.T, wired bool) *httptest.Server {
	t.Helper()
	db, err := sqlite.Open(filepath.Join(t.TempDir(), "p.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	// A phrase can be saved only from a text that exists: reading passage 3.
	for _, q := range []string{
		`INSERT INTO reading_lessons (title, origin, created_at) VALUES ('t', 'learner', '2026-12-30T00:00:00Z')`,
		`INSERT INTO reading_passages (lesson_id, version, segments, created_at) VALUES (1, 1, '[]', '2026-12-30T00:00:00Z'), (1, 2, '[]', '2026-12-30T00:00:00Z'), (1, 3, '[]', '2026-12-30T00:00:00Z')`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	var opts []transporthttp.HandlerOption
	if wired {
		opts = append(opts, transporthttp.WithSavedPhrases(application.NewSavedPhraseService(sqlite.NewSavedPhraseRepository(db))))
	}
	srv := httptest.NewServer(transporthttp.NewHandler(nil, nil, nil, nil, nil, nil, nil, nil, nil, nil, opts...).Routes())
	t.Cleanup(srv.Close)
	return srv
}

const phraseBody = `{"phrase":"rendez-vous","sentence":"On a pris un rendez-vous pour jeudi.","source_kind":"reading","source_id":3,"position":"p2"}`

func TestSavedPhrasesRoutes(t *testing.T) {
	srv := newPhraseServer(t, true)
	u := srv.URL + "/saved-phrases"

	code, out := doJSON(t, http.MethodGet, u, "")
	if code != 200 || out["schema_version"] != "saved_phrases_v1" || out["saved"] != float64(0) {
		t.Fatalf("empty list: %d %v", code, out)
	}
	code, out = doJSON(t, http.MethodPost, u, phraseBody)
	if code != 200 || out["changed"] != true || path(out, "item", "saved") != true || path(out, "item", "source_position") != "p2" {
		t.Fatalf("save: %d %v", code, out)
	}
	id := int64(path(out, "item", "id").(float64))
	// the lesson the passage belongs to: the number My reports shows for the same lesson
	if path(out, "item", "source_lesson_id") != float64(1) {
		t.Fatalf("source_lesson_id = %v, want 1 (passage 3 is in lesson 1)", path(out, "item", "source_lesson_id"))
	}
	// F37D-002: the version of the text it was selected in (passage 3 is version 3)
	if path(out, "item", "source_version") != float64(3) {
		t.Fatalf("source_version = %v, want 3", path(out, "item", "source_version"))
	}
	// repeat, spelled with another case: same item, no change
	code, out = doJSON(t, http.MethodPost, u, strings.Replace(phraseBody, `"rendez-vous"`, `"Rendez-Vous"`, 1))
	if code != 200 || out["changed"] != false || int64(path(out, "item", "id").(float64)) != id {
		t.Fatalf("repeat: %d %v", code, out)
	}
	code, out = doJSON(t, http.MethodGet, u, "")
	if code != 200 || out["saved"] != float64(1) {
		t.Fatalf("list: %d %v", code, out)
	}
	code, out = doJSON(t, http.MethodDelete, fmt.Sprintf("%s/%d", u, id), "")
	if code != 200 || out["saved"] != false || out["changed"] != true {
		t.Fatalf("delete: %d %v", code, out)
	}
	code, out = doJSON(t, http.MethodDelete, fmt.Sprintf("%s/%d", u, id), "")
	if code != 200 || out["changed"] != false {
		t.Fatalf("second delete: %d %v", code, out)
	}
	if code, _ = doJSON(t, http.MethodGet, u, ""); code != 200 {
		t.Fatal(code)
	}
	if code, _ = doJSON(t, http.MethodDelete, u+"/999", ""); code != 404 {
		t.Fatalf("unknown id: %d", code)
	}
	if code, _ = doJSON(t, http.MethodDelete, u+"/abc", ""); code != 400 {
		t.Fatalf("bad id: %d", code)
	}
}

func TestSavedPhrasesRejectsBadInput(t *testing.T) {
	srv := newPhraseServer(t, true)
	u := srv.URL + "/saved-phrases"
	for name, body := range map[string]string{
		"not json":      `nope`,
		"unknown field": `{"phrase":"a","sentence":"a","source_kind":"reading","source_id":1,"extra":1}`,
		"not in text":   `{"phrase":"hiver","sentence":"Il aime l'été.","source_kind":"reading","source_id":1}`,
		"seven words":   `{"phrase":"un deux trois quatre cinq six sept","sentence":"un deux trois quatre cinq six sept","source_kind":"reading","source_id":1}`,
		"bad kind":      `{"phrase":"hiver","sentence":"Il aime l'hiver.","source_kind":"entry","source_id":1}`,
		"no source id":  `{"phrase":"hiver","sentence":"Il aime l'hiver.","source_kind":"reading"}`,
	} {
		if code, _ := doJSON(t, http.MethodPost, u, body); code != 400 {
			t.Errorf("%s: status %d, want 400", name, code)
		}
	}
	code, out := doJSON(t, http.MethodGet, u, "")
	if code != 200 || out["saved"] != float64(0) {
		t.Fatalf("a rejected save must store nothing: %d %v", code, out)
	}
}

func TestSavedPhrasesNotWired(t *testing.T) {
	srv := newPhraseServer(t, false)
	if code, _ := doJSON(t, http.MethodGet, srv.URL+"/saved-phrases", ""); code != 503 {
		t.Fatalf("status %d, want 503", code)
	}
}
