package http_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"french-learning-app/internal/application"
	"french-learning-app/internal/storage/sqlite"
)

// learning_history_export_v1 revision 2 end to end (R6-20261122-w7 WBN-007;
// OWNER-DECISIONS-v1.2 W4 option A step 1, 按推荐，待 owner 确认): the query
// options, entries from a real capture, saved vocabulary from a real Concept,
// and the import preview, on disposable SQLite databases. Synthetic French only.

func TestHistoryExportR2_QueryOptionsAndEntriesFromStoredRecords(t *testing.T) {
	srv, _, db := buildReviewTodayServer(t)
	seedHistory(t, srv)
	// An everyday question, not captured: its key is its creation time.
	if status, out := doJSON(t, http.MethodPost, srv.URL+"/entries", `{"original_input":"Pourquoi « en » ici ?","original_context":"J'en ai deux."}`); status != http.StatusCreated {
		t.Fatalf("entry: %d %v", status, out)
	}
	for _, q := range []string{"?entry_texts=true", "?entries=yes", "?vocabulary=1", "?entries=true&audio=true"} {
		if status, _ := rawGet(t, srv.URL+"/learning-history/export"+q); status != http.StatusBadRequest {
			t.Fatalf("%s: %d", q, status)
		}
		if status, _ := doJSON(t, http.MethodGet, srv.URL+"/learning-history/export-preview"+q, ""); status != http.StatusBadRequest {
			t.Fatalf("preview %s: %d", q, status)
		}
	}
	// Default (and the unchanged workbench page): no entry or vocabulary line.
	_, plain := rawGet(t, srv.URL+"/learning-history/export?transcripts=true&notes=true")
	if bytes.Contains(plain, []byte(`"kind":"entry"`)) || bytes.Contains(plain, []byte(`"kind":"vocabulary_term"`)) || !bytes.Contains(plain, []byte(`"revision":3`)) {
		t.Fatalf("default export: %s", plain)
	}
	// Entries without their texts.
	status, prev := doJSON(t, http.MethodGet, srv.URL+"/learning-history/export-preview?entries=true", "")
	if status != http.StatusOK || path(prev, "header", "revision") != 3.0 || path(prev, "header", "included", "entries") != true ||
		path(prev, "header", "included", "entry_texts") != false || path(prev, "header", "counts", "entry") != 2.0 ||
		path(prev, "header", "omitted_texts", "entry_original_input") != 2.0 || path(prev, "header", "parts", "entries") != true {
		t.Fatalf("preview: %d %v", status, prev)
	}
	_, body := rawGet(t, srv.URL+"/learning-history/export?entries=true")
	if bytes.Contains(body, []byte("Pourquoi « en » ici ?")) || bytes.Contains(body, []byte("Je n'ai pas compris")) {
		t.Fatal("entry texts exported without entry_texts")
	}
	keys := map[string]map[string]any{}
	for _, r := range ndjsonLines(body) {
		if r["kind"] == "entry" {
			keys[r["key"].(string)] = r
		}
	}
	var created string
	if err := db.QueryRow(`SELECT created_at FROM learning_entries WHERE original_input = 'Pourquoi « en » ici ?'`).Scan(&created); err != nil {
		t.Fatal(err)
	}
	if r := keys["entry:capture:history-l01"]; r == nil || r["capture_id"] != "history-l01" || r["original_input_state"] != "omitted" {
		t.Fatalf("captured entry: %v", keys)
	}
	if r := keys["entry:created:"+created]; r == nil || r["capture_id"] != nil || r["original_context_state"] != "omitted" {
		t.Fatalf("everyday question (created %s): %v", created, keys)
	}
	// With the texts: exactly the stored words.
	_, full := rawGet(t, srv.URL+"/learning-history/export?entries=true&entry_texts=true")
	if !bytes.Contains(full, []byte(`"original_input":"Pourquoi « en » ici ?"`)) || !bytes.Contains(full, []byte(`"original_context":"J'en ai deux."`)) {
		t.Fatalf("entry texts: %s", full)
	}
	_, txt := rawGet(t, srv.URL+"/learning-history/export?format=text&entries=true&entry_texts=true")
	if !strings.Contains(string(txt), "Question · entry:capture:history-l01") || !strings.Contains(string(txt), "Pourquoi « en » ici ?") {
		t.Fatalf("text copy: %s", txt)
	}
	// Round trip: the current revision, complete, everything already stored, nothing written.
	before := listeningCounts(t, db)
	p := importPreview(t, srv, full)
	if p["integrity"] != "complete" || p["revision"] != 3.0 || p["new"] != 0.0 || p["conflicts"] != 0.0 || path(p, "counts", "entry") != 2.0 ||
		fmt.Sprint(p["uncompared_kinds"]) != "[]" {
		t.Fatalf("round trip: %v", p)
	}
	if after := listeningCounts(t, db); after != before {
		t.Fatalf("the preview wrote: %s → %s", before, after)
	}
	// Another database: the entries are new; the file still checks out.
	fresh, _, _ := buildReviewTodayServer(t)
	if p := importPreview(t, fresh, full); p["integrity"] != "complete" || p["same"] != 0.0 || path(p, "counts", "entry") != 2.0 {
		t.Fatalf("fresh: %v", p)
	}
	// An edited entry line: corrupted, every line untrusted.
	edited := bytes.Replace(full, []byte("J'en ai deux."), []byte("J'en ai trois."), 1)
	if p := importPreview(t, srv, edited); p["integrity"] != "corrupted" || p["untrusted"] != float64(len(p["rows"].([]any))) || p["same"] != 0.0 {
		t.Fatalf("edited entry: %v", p)
	}
	// A revision-1 export (before this step) still previews: revision 1, complete.
	_, older := rawGet(t, srv.URL+"/learning-history/export?transcripts=true&notes=true")
	if !bytes.Contains(older, []byte(`,"revision":3}`)) {
		t.Fatalf("header: %s", older)
	}
	older = bytes.Replace(older, []byte(`,"revision":3}`), []byte(`}`), 1)
	if p := importPreview(t, srv, older); p["integrity"] != "complete" || p["revision"] != 1.0 || p["conflicts"] != 0.0 || p["new"] != 0.0 {
		t.Fatalf("revision 1 file: %v", p)
	}
	// Nothing resembling a credential or configuration value.
	for _, bad := range []string{"OPENAI", "sk-", "api_key", "Bearer", "DB_PATH", "/home/"} {
		if bytes.Contains(full, []byte(bad)) {
			t.Fatalf("export contains %q", bad)
		}
	}
}

func TestHistoryExportR2_SavedVocabularyFromTheDatabase(t *testing.T) {
	f := newVocabFixture(t)
	f.save(t, f.ids["Capporter"], f.ids["unitA"])
	f.save(t, f.ids["Capporter"], f.ids["unitB"])
	f.save(t, f.ids["Cphrase"], f.ids["unitC"])
	// Removed again: not a saved term now, so not exported (current state only).
	f.save(t, f.ids["CapporterFig"], f.ids["unitD"])
	if status, _ := doJSON(t, http.MethodDelete, fmt.Sprintf("%s/vocabulary/%d", f.srv.URL, f.ids["CapporterFig"]), ""); status != http.StatusOK {
		t.Fatalf("remove: %d", status)
	}
	svc := application.NewHistoryExportService(nil, nil, nil, sqlite.NewEntryRepository(f.db), nil)
	x, err := svc.Export(context.Background(), application.HistoryExportOptions{Vocabulary: true})
	if err != nil {
		t.Fatal(err)
	}
	if x.Header["counts"].(map[string]int)["vocabulary_term"] != 2 || len(x.Records) != 2 {
		t.Fatalf("terms: %s", x.Body)
	}
	var sig, created string
	if err := f.db.QueryRow(`SELECT signature FROM knowledge_concepts WHERE id = ?`, f.ids["Capporter"]).Scan(&sig); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256([]byte(sig))
	for _, r := range x.Records {
		if r["key"] != "vocabulary:concept:sha256:"+hex.EncodeToString(sum[:]) {
			continue
		}
		ex := r["examples"].([]map[string]any)
		if len(ex) != 2 || r["concept"].(map[string]any)["target"] != "apporter" || r["concept_state"] != "normal" {
			t.Fatalf("apporter: %v", r)
		}
		if err := f.db.QueryRow(`SELECT created_at FROM learning_entries WHERE id = ?`, f.ids["entryA"]).Scan(&created); err != nil {
			t.Fatal(err)
		}
		if ex[0]["entry_key"] != "entry:created:"+created || ex[0]["extraction_version"] != int64(1) {
			t.Fatalf("example: %v", ex[0])
		}
		created = "found"
	}
	if created != "found" {
		t.Fatalf("no apporter term: %s", x.Body)
	}
	// The learner's own words are not part of a term; no unit or row IDs of examples.
	for _, bad := range []string{"dîner chez des amis", "Pouvez-vous apporter", "unit_id", "entry_id"} {
		if bytes.Contains(x.Body, []byte(bad)) {
			t.Fatalf("export holds %q", bad)
		}
	}
	// Round trip on the same database, then a term removed after the export.
	p, err := svc.PreviewImport(context.Background(), x.Body)
	if err != nil || p.Integrity != "complete" || p.Same != 2 || p.Revision != application.HistoryExportRevision {
		t.Fatalf("round trip: %v %+v", err, p)
	}
	if status, _ := doJSON(t, http.MethodDelete, fmt.Sprintf("%s/vocabulary/%d", f.srv.URL, f.ids["Cphrase"]), ""); status != http.StatusOK {
		t.Fatal("remove")
	}
	if p, _ := svc.PreviewImport(context.Background(), x.Body); p.Same != 1 || p.New != 1 {
		t.Fatalf("after removal: %+v", p)
	}
	// Entries and vocabulary together: example keys are the entry records' keys.
	all, err := svc.Export(context.Background(), application.HistoryExportOptions{Entries: true, Vocabulary: true})
	if err != nil {
		t.Fatal(err)
	}
	entryKeys := map[string]bool{}
	for _, r := range all.Records {
		if r["kind"] == "entry" {
			entryKeys[r["key"].(string)] = true
		}
	}
	for _, r := range all.Records {
		if r["kind"] == "vocabulary_term" {
			for _, ex := range r["examples"].([]map[string]any) {
				if !entryKeys[ex["entry_key"].(string)] {
					t.Fatalf("example key %v not an entry key %v", ex, entryKeys)
				}
			}
		}
	}
}
