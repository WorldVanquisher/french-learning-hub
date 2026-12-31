package http_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	transporthttp "french-learning-app/internal/transport/http"
)

// Every route of the committed route inventory that is not marked
// public_demo_allowed must be refused by the public demo boundary before any
// handler runs (GET: 404, writes: 405), at the root and under /api. A new
// private route (saved phrases, content error reports, dictionary, starter
// course) is covered the moment it is in the inventory.
func TestPublicDemoBoundary_RefusesEveryPrivateInventoryRoute(t *testing.T) {
	raw, err := os.ReadFile("../../../docs/validation/R6-ROUTES.json")
	if err != nil {
		t.Fatal(err)
	}
	var inv struct {
		Routes []struct {
			Method            string `json:"method"`
			Path              string `json:"path"`
			PublicDemoAllowed bool   `json:"public_demo_allowed"`
		} `json:"routes"`
	}
	if err := json.Unmarshal(raw, &inv); err != nil {
		t.Fatal(err)
	}
	reached := 0
	h := transporthttp.NewPublicDemoBoundary(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reached++
		w.WriteHeader(299)
	}), true)
	checked := 0
	for _, rt := range inv.Routes {
		if rt.PublicDemoAllowed {
			continue
		}
		p := rt.Path
		for _, seg := range []string{"{id}", "{concept_id}", "{position}", "{passage_id}", "{prompt_id}", "{script_id}"} {
			p = strings.ReplaceAll(p, seg, "1")
		}
		want := http.StatusNotFound
		if rt.Method != http.MethodGet {
			want = http.StatusMethodNotAllowed
		}
		for _, prefix := range []string{"", "/api"} {
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, httptest.NewRequest(rt.Method, prefix+p, strings.NewReader("{}")))
			if rec.Code != want {
				t.Errorf("%s %s%s through the demo: %d, want %d", rt.Method, prefix, p, rec.Code, want)
			}
			checked++
		}
	}
	if reached != 0 {
		t.Fatalf("%d private requests reached a handler", reached)
	}
	if checked < 200 {
		t.Fatalf("only %d requests checked: is the inventory read?", checked)
	}
	for _, need := range []string{"/saved-phrases", "/content-error-reports", "/dictionary/lookup", "/starter-course/import"} {
		if !strings.Contains(string(raw), `"`+need+`"`) {
			t.Errorf("%s is not in the route inventory", need)
		}
	}
}
