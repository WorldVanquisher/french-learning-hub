package tenancy_test

import (
	"encoding/json"
	"net/http"
	"os"
	"regexp"
	"strings"
	"testing"

	"french-learning-app/internal/storage/sqlite"
)

// seed writes the canary into most features of one account, through the API.
func seed(u user, canary string) {
	u.h.t.Helper()
	entry := u.must("POST", "/entries", map[string]any{"original_input": canary + " vouloir", "original_context": canary})
	if entry["id"] != float64(1) {
		u.h.t.Fatalf("first entry id = %v, want 1 in every account", entry["id"])
	}
	u.must("POST", "/entries/1/analysis", nil)
	u.must("POST", "/captures", map[string]any{
		"schema_version": "learning_capture_v1", "capture_id": "shared-capture-id", "source": "manual",
		"original_input": canary + " pouvoir", "original_context": canary,
	})
	u.must("POST", "/entries/1/extractions", nil)
	u.must("POST", "/concepts", map[string]any{
		"identity":     map[string]any{"target": canary, "pedagogical_intent": "meaning", "scope": "word", "identity_features": map[string]string{}},
		"seed_unit_id": 1, "link_seed_as_same": true,
	})
	u.must("POST", "/writing/tasks", map[string]any{"title": canary, "prompt": canary, "requirements": []string{canary}, "word_min": 1, "word_max": 50})
	u.must("POST", "/writing/tasks/1/drafts", map[string]any{"text": canary + " bonjour"})
	u.must("POST", "/reading/lessons", map[string]any{"title": canary, "text": canary + " est parti à Lyon.", "source_url": ""})
	u.must("POST", "/listening/materials", map[string]any{
		"source_url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "title": canary, "transcript": canary + " bonjour à tous.",
	})
}

type route struct {
	Method string `json:"method"`
	Path   string `json:"path"`
	When   string `json:"registered_when"`
}

// getPaths expands every private GET route of the generated route inventory.
func getPaths(t *testing.T) []string {
	t.Helper()
	raw, err := os.ReadFile("../../docs/validation/R6-ROUTES.json")
	if err != nil {
		t.Fatal(err)
	}
	var inventory struct {
		Routes []route `json:"routes"`
	}
	if err := json.Unmarshal(raw, &inventory); err != nil {
		t.Fatal(err)
	}
	param := regexp.MustCompile(`\{[a-z_]+\}`)
	var out []string
	for _, r := range inventory.Routes {
		if r.Method != "GET" || r.When != "always" || r.Path == "/healthz" || r.Path == "/readyz" {
			continue
		}
		path := r.Path
		path = strings.ReplaceAll(path, "{capture_id}", "shared-capture-id")
		path = strings.ReplaceAll(path, "{revision}", "1")
		out = append(out, param.ReplaceAllString(path, "1"))
	}
	if len(out) < 70 {
		t.Fatalf("only %d GET routes read from the inventory", len(out))
	}
	// Searches that match everything the seeds wrote.
	out = append(out, "/knowledge-library/concepts?q=CANARY", "/entries?limit=100", "/learning-records?q=CANARY",
		"/learning-history/export?scope=all", "/annotation-operations/shared-capture-id")
	return out
}

func TestAccountsCannotReadEachOther(t *testing.T) {
	h := newHarness(t, t.TempDir(), 8, sqlite.MigrateGate, nil)
	alice, bob := h.newUser(), h.newUser()
	const canaryA, canaryB = "CANARYALICE", "CANARYBOB"
	seed(alice, canaryA)

	// Before Bob writes anything, ids and capture ids Alice owns do not exist.
	for _, path := range []string{"/entries/1", "/concepts/1", "/captures/shared-capture-id", "/writing/tasks/1", "/reading/lessons/1", "/listening/materials/1"} {
		if status, body := bob.do("GET", path, ""); status != http.StatusNotFound {
			t.Errorf("empty account: GET %s = %d %s, want 404", path, status, body)
		}
	}
	// Nor can Bob write onto them.
	if status, _ := bob.do("POST", "/writing/tasks/1/drafts", `{"text":"intrusion"}`); status != http.StatusNotFound {
		t.Errorf("write to another account's task id = %d, want 404", status)
	}
	seed(bob, canaryB) // the same ids and the same capture id, with no conflict

	paths := getPaths(t)
	sweep := func(u user, own, other string) {
		sawOwn := 0
		for _, path := range paths {
			status, body := u.do("GET", path, "")
			if status == http.StatusUnauthorized {
				t.Errorf("GET %s = 401 for a signed-in account", path)
			}
			if strings.Contains(strings.ToUpper(body), other) {
				t.Errorf("LEAK: %s sees %s in GET %s", own, other, path)
			}
			if strings.Contains(strings.ToUpper(body), own) {
				sawOwn++
			}
		}
		// Positive control: the sweep reaches real data, so an empty result
		// above means isolation and not a sweep that looks at nothing.
		t.Logf("%s: %d GET paths swept, own canary seen in %d", own, len(paths), sawOwn)
		if sawOwn < 20 {
			t.Errorf("%s: own canary seen in only %d responses", own, sawOwn)
		}
	}
	sweep(alice, canaryA, canaryB)
	sweep(bob, canaryB, canaryA)
}

func TestWithoutASessionNothingIsOpened(t *testing.T) {
	h := newHarness(t, t.TempDir(), 8, sqlite.MigrateGate, nil)
	alice := h.newUser()
	seed(alice, "CANARYALICE")
	if err := h.registry.Close(); err != nil {
		t.Fatal(err)
	}
	h = newHarness(t, h.root, 8, sqlite.MigrateGate, nil)

	for name, u := range map[string]user{
		"no cookie":      {h: h},
		"forged cookie":  {h: h, sessionID: "forged"},
		"id as a cookie": {h: h, sessionID: alice.id},
		"old process":    {h: h, sessionID: alice.sessionID},
	} {
		for _, path := range append(getPaths(t), "/readyz", "/api/entries") {
			status, body := u.do("GET", path, "")
			if status != http.StatusUnauthorized || strings.Contains(body, "CANARY") {
				t.Fatalf("%s: GET %s = %d %s", name, path, status, body)
			}
		}
		if status, _ := u.do("POST", "/entries", `{"original_input":"x"}`); status != http.StatusUnauthorized {
			t.Fatalf("%s: POST /entries = %d", name, status)
		}
	}
	if n := h.registry.OpenCount(); n != 0 {
		t.Fatalf("anonymous requests opened %d databases", n)
	}
	// The account named by the client changes nothing: only the session counts.
	bob := h.newUser()
	req, _ := http.NewRequest("GET", h.server.URL+"/entries?account="+alice.id, nil)
	req.Header.Set("X-Account-ID", alice.id)
	req.AddCookie(&http.Cookie{Name: "flh_account_session", Value: bob.sessionID})
	res, err := h.server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var got struct {
		Entries []any `json:"entries"`
	}
	if err := json.NewDecoder(res.Body).Decode(&got); err != nil || res.StatusCode != 200 || len(got.Entries) != 0 {
		t.Fatalf("client-chosen account: status %d, %d entries, %v", res.StatusCode, len(got.Entries), err)
	}
}

// Paid features are off for an account unless something wires a provider in.
func TestPaidFeaturesAreOffByDefault(t *testing.T) {
	h := newHarness(t, t.TempDir(), 2, sqlite.MigrateGate, nil)
	u := h.newUser()
	seed(u, "CANARYALICE")
	u.must("POST", "/speaking/prompts/"+firstSpeakingPrompt(u), nil)
	for _, c := range []struct{ path, body string }{
		{"/reading/lessons/1/exercises", ""},
		{"/listening/materials/1/exercises", ""},
		{"/writing/drafts/1/feedback", ""},
		{"/concept-suggestion-runs", `{"unit_ids":[1]}`},
	} {
		status, body := u.doWithKey(c.path, c.body, "123e4567-e89b-42d3-a456-426614174000")
		if status != http.StatusServiceUnavailable {
			t.Errorf("POST %s = %d %s, want a refusal", c.path, status, body)
		}
		t.Logf("POST %s = %d %s", c.path, status, strings.TrimSpace(body))
	}
}

func firstSpeakingPrompt(u user) string {
	u.h.t.Helper()
	got := u.must("GET", "/speaking/prompts", nil)
	prompts, ok := got["prompts"].([]any)
	if !ok || len(prompts) == 0 {
		u.h.t.Fatalf("speaking prompts: %v", got)
	}
	first := prompts[0].(map[string]any)
	if id, ok := first["id"].(string); ok {
		return id
	}
	return first["prompt_id"].(string)
}
