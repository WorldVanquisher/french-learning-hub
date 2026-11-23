package http_test

import (
	"net/http"
	"path/filepath"
	"strings"
	"testing"
)

// R6-WB-037: edges of the explicit script update beyond
// TestListeningScriptRevisions_StalePreviewIsRefusedWithAFreshOne: a made-up
// fingerprint, a revision the lesson never had, and malformed revisions are
// all refused without writing, and only the exact fresh preview is applied.
func TestListeningScriptRevisions_ConfirmationEdges(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "rev.db")
	earlier, _ := earlierU05(t)
	first, db := buildRevisionServer(t, dbPath, earlier)
	_, lesson, _ := postScript(t, first, "ls-wb1-u05")
	id := materialOf(t, lesson)
	first.Close()

	srv, _ := buildRevisionServer(t, dbPath, embeddedScripts(t))
	_, preview := doJSON(t, http.MethodGet, srv.URL+"/listening/materials/"+id+"/script-update", "")
	fp, _ := preview["pack_fingerprint"].(string)
	if fp == "" {
		t.Fatalf("preview: %v", preview)
	}
	before := listeningCounts(t, db)
	for name, c := range map[string]struct {
		body  string
		codes []int
		code  string
	}{
		"made-up fingerprint":           {confirmBody(1, "sha256:"+strings.Repeat("0", 64)), []int{http.StatusConflict}, "stale_preview"},
		"malformed fingerprint":         {confirmBody(1, strings.Repeat("0", 64)), []int{http.StatusUnprocessableEntity}, ""},
		"fingerprint of another case":   {confirmBody(1, strings.ToUpper(fp)), []int{http.StatusConflict, http.StatusBadRequest, http.StatusUnprocessableEntity}, ""},
		"revision the lesson never had": {confirmBody(7, fp), []int{http.StatusConflict}, "stale_preview"},
		"revision zero":                 {confirmBody(0, fp), []int{http.StatusBadRequest, http.StatusUnprocessableEntity, http.StatusConflict}, ""},
		"negative revision":             {confirmBody(-1, fp), []int{http.StatusBadRequest, http.StatusUnprocessableEntity, http.StatusConflict}, ""},
		"no fingerprint":                {`{"from_revision":1}`, []int{http.StatusBadRequest, http.StatusUnprocessableEntity, http.StatusConflict}, ""},
		"revision as text":              {`{"from_revision":"1","pack_fingerprint":"` + fp + `"}`, []int{http.StatusBadRequest, http.StatusUnprocessableEntity}, ""},
	} {
		status, body, _ := postUpdate(t, srv, id, c.body)
		ok := false
		for _, s := range c.codes {
			ok = ok || status == s
		}
		if !ok || (c.code != "" && body["code"] != c.code) {
			t.Errorf("%s: %d %v", name, status, body)
		}
		if status == http.StatusConflict && body["code"] == "stale_preview" {
			if fresh, _ := body["preview"].(map[string]any); fresh == nil || fresh["pack_fingerprint"] != fp || fresh["current_revision"] != 1.0 {
				t.Errorf("%s: the fresh preview is not the current one: %v", name, body["preview"])
			}
		}
		if after := listeningCounts(t, db); after != before {
			t.Fatalf("%s wrote rows: %s -> %s", name, before, after)
		}
	}
	// The exact preview still applies, once.
	if status, body, _ := postUpdate(t, srv, id, confirmBody(1, fp)); status != http.StatusCreated || body["revision"] != 2.0 {
		t.Fatalf("exact confirmation: %d %v", status, body)
	}
	// Importing the script again after the update replays the lesson (200), never a conflict.
	if status, _, _ := postScript(t, srv, "ls-wb1-u05"); status != http.StatusOK {
		t.Fatalf("re-import after the update: %d", status)
	}
}
