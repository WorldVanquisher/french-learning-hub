package http_test

import (
	"bytes"
	"fmt"
	"net/http"
	"testing"

	"french-learning-app/internal/application"
)

// FLHA-20261125 lane history, end to end on disposable SQLite databases.
// Synthetic data only.

// FLHX-HIST-004, reported to the owner: a real export can hold one key twice.
// Saving the same video link twice makes two materials, and both are keyed
// "listening:video:<id>". The key format is not changed here; this test records
// what such an export looks like and that the check now says so.
func TestFLHXHist004_SameVideoSavedTwiceRepeatsAKeyInARealExport(t *testing.T) {
	srv, _, db := buildReviewTodayServer(t)
	for _, title := range []string{"La minute du quartier", "La minute du quartier (encore)"} {
		status, out := doJSON(t, http.MethodPost, srv.URL+"/listening/materials", fmt.Sprintf(`{"source_url":"https://youtu.be/FLHlisten01","title":%q}`, title))
		if status != http.StatusCreated {
			t.Fatalf("material: %d %v", status, out)
		}
	}
	_, body := rawGet(t, srv.URL+"/learning-history/export")
	if n := bytes.Count(body, []byte(`"key":"listening:video:FLHlisten01"`)); n != 2 {
		t.Fatalf("the key appears %d times:\n%s", n, body)
	}
	before := listeningCounts(t, db)
	p := importPreview(t, srv, body)
	if p["integrity"] != "complete" || fmt.Sprint(p["problems"]) != "[line 3 repeats the key of line 2]" {
		t.Fatalf("preview: %v %v", p["integrity"], p["problems"])
	}
	// Unchanged behaviour, also reported: both lines are matched against one
	// stored record, so the other one shows as a conflict on its own server.
	if p["same"] != 1.0 || p["conflicts"] != 1.0 {
		t.Fatalf("rows: %v", p)
	}
	if after := listeningCounts(t, db); after != before {
		t.Fatalf("the preview wrote: %s → %s", before, after)
	}
}

// FLHX-HIST-008: the export preview says how large a file the check reads, and
// that number is the one the check enforces. No export is refused.
func TestFLHXHist008_ExportPreviewSaysTheCheckLimit(t *testing.T) {
	srv, _, _ := buildReviewTodayServer(t)
	seedHistory(t, srv)
	for _, q := range []string{"", "?transcripts=true&notes=true&entries=true&entry_texts=true&vocabulary=true"} {
		status, prev := doJSON(t, http.MethodGet, srv.URL+"/learning-history/export-preview"+q, "")
		if status != http.StatusOK || application.HistoryPreviewMaxBytes != 8<<20 || prev["check_max_bytes"] != float64(8<<20) {
			t.Fatalf("preview %q: %d check_max_bytes %v", q, status, prev["check_max_bytes"])
		}
	}
	for size, want := range map[int]int{8 << 20: http.StatusOK, 8<<20 + 1: http.StatusRequestEntityTooLarge} {
		resp, err := http.Post(srv.URL+"/learning-history/import-preview", "application/x-ndjson", bytes.NewReader(bytes.Repeat([]byte("\n"), size)))
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != want {
			t.Fatalf("a file of %d bytes: %d, want %d", size, resp.StatusCode, want)
		}
	}
}
