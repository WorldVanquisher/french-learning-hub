package http_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
)

// A limit above the maximum is clamped to the maximum, not reset to the
// default: asking for more entries must never return fewer.
func TestListEntries_LimitAboveMaximumIsClamped(t *testing.T) {
	srv := setupServer(t)
	for i := 0; i < 60; i++ {
		body := fmt.Sprintf(`{"original_input":"phrase %d","original_context":""}`, i)
		res, err := http.Post(srv.URL+"/entries", "application/json", strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		io.Copy(io.Discard, res.Body)
		res.Body.Close()
		if res.StatusCode != http.StatusCreated {
			t.Fatalf("create %d: status %d", i, res.StatusCode)
		}
	}
	count := func(limit string) int {
		res, err := http.Get(srv.URL + "/entries?limit=" + limit)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var out struct {
			Entries []json.RawMessage `json:"entries"`
		}
		if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
			t.Fatal(err)
		}
		return len(out.Entries)
	}
	if got := count("60"); got != 60 {
		t.Fatalf("limit=60 returned %d entries, want 60", got)
	}
	// An integer too large for int is still "more than the maximum".
	if got := count("99999999999999999999"); got != 60 {
		t.Errorf("limit=99999999999999999999 returned %d entries, want all 60", got)
	}
	if got := count("1000"); got != 60 {
		t.Errorf("limit=1000 returned %d entries, want all 60 (limit=60 returns 60)", got)
	}
}
