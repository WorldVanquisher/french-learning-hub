package http_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"french-learning-app/internal/domain"
	"french-learning-app/internal/llm/anthropic"
	"french-learning-app/internal/suggester"
)

// R6-EXT-061 end-to-end: real SQLite, real services, the real Anthropic
// suggester client pointed at a local fake Messages API (fake/mock provider).
// The FLH-097 guarantees hold unchanged: advisory only, idempotent replay
// without a second call, failures stored as a failed run with the same codes.

const anthropicSuggestKey = "sk-ant-flh097-secret-test-key"

type fakeAnthropicSuggest struct {
	mu      sync.Mutex
	calls   int
	bodies  []string
	delay   time.Duration
	respond func(units []fakeSuggestUnit) (int, string)
}

func (f *fakeAnthropicSuggest) handler(w http.ResponseWriter, r *http.Request) {
	raw, _ := io.ReadAll(r.Body)
	f.mu.Lock()
	f.calls++
	f.bodies = append(f.bodies, string(raw))
	respond, delay := f.respond, f.delay
	f.mu.Unlock()
	if r.URL.Path != "/v1/messages" || r.Header.Get("x-api-key") != anthropicSuggestKey {
		http.Error(w, "unexpected request", http.StatusTeapot)
		return
	}
	if delay > 0 {
		time.Sleep(delay)
	}
	var req struct {
		Messages []struct {
			Content string `json:"content"`
		} `json:"messages"`
	}
	_ = json.Unmarshal(raw, &req)
	var payload struct {
		Units []fakeSuggestUnit `json:"units"`
	}
	_ = json.Unmarshal([]byte(req.Messages[0].Content), &payload)
	status, body := respond(payload.Units)
	w.WriteHeader(status)
	_, _ = io.WriteString(w, body)
}

func (f *fakeAnthropicSuggest) callCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.calls
}

// toolAnswer wraps a suggestions object as the one record_concept_suggestions call.
func toolAnswer(suggestions []map[string]any) string {
	b, _ := json.Marshal(map[string]any{"type": "message", "stop_reason": "tool_use",
		"content": []any{map[string]any{"type": "tool_use", "id": "toolu_1", "name": "record_concept_suggestions", "input": map[string]any{"suggestions": suggestions}}},
		"usage":   map[string]any{"input_tokens": 900, "output_tokens": 120}})
	return string(b)
}

func anthropicFirstCandidate(units []fakeSuggestUnit) (int, string) {
	var items []map[string]any
	for _, u := range units {
		items = append(items, map[string]any{"unit_id": u.UnitID, "outcome": "suggested", "concept_id": u.Candidates[0].ConceptID,
			"reason": "Both teach « parler » + language without an article."})
	}
	return 200, toolAnswer(items)
}

func newAnthropicSuggestionFixture(t *testing.T, timeout time.Duration) (*suggestionFixture, *fakeAnthropicSuggest) {
	t.Helper()
	fake := &fakeAnthropicSuggest{respond: anthropicFirstCandidate}
	api := httptest.NewServer(http.HandlerFunc(fake.handler))
	t.Cleanup(api.Close)
	f := &suggestionFixture{dbPath: filepath.Join(t.TempDir(), "ext061.db")}
	sug := suggester.NewAnthropic(anthropic.Config{APIKey: anthropicSuggestKey, Model: "claude-test", BaseURL: api.URL, Timeout: timeout, Logf: func(string, ...any) {}})
	srv, db, entries, analyses := buildSuggestionServer(t, f.dbPath, sug)
	f.srv, f.db = srv, db
	ctx := context.Background()
	entry, err := entries.Create(ctx, domain.NewEntryInput{OriginalInput: "Je parle japonais et je veux apprendre."})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := analyses.Create(ctx, entry.ID, domain.AnalysisResult{Category: "grammar", Explanation: "parler + language", Confidence: 0.9}, "rule-based:test"); err != nil {
		t.Fatal(err)
	}
	f.entryID = entry.ID
	f.units = extractUnits(t, f.srv, entry.ID)
	f.c1 = f.createConcept(t, "parler langue sans article", "grammar")
	f.c2 = f.createConcept(t, "vouloir au présent", "grammar")
	f.c3 = f.createConcept(t, "parler couramment", "usage")
	return f, fake
}

func TestAnthropicConceptSuggestions_AdvisoryRunWithProvenance(t *testing.T) {
	f, fake := newAnthropicSuggestionFixture(t, 2*time.Second)
	before := f.semanticCounts(t)
	status, _, run := f.generate(t, keyA, f.units...)
	if status != http.StatusCreated || run["status"] != "completed" || run["generator"] != "anthropic:claude-test:concept_suggestion_v1" {
		t.Fatalf("generate %d %v", status, run)
	}
	its := items(run)
	if len(its) != 3 || its[0]["outcome"] != "suggested" || num(its[0]["suggested_concept_id"]) != f.c1 ||
		its[1]["outcome"] != "suggested" || num(its[1]["suggested_concept_id"]) != f.c2 || its[2]["outcome"] != "no_candidates" {
		t.Fatalf("items %v", its)
	}
	var sent struct {
		System     string            `json:"system"`
		ToolChoice map[string]string `json:"tool_choice"`
		Tools      []struct {
			Name   string `json:"name"`
			Strict bool   `json:"strict"`
		} `json:"tools"`
		Messages []struct {
			Content string `json:"content"`
		} `json:"messages"`
	}
	if err := json.Unmarshal([]byte(fake.bodies[0]), &sent); err != nil {
		t.Fatal(err)
	}
	if len(sent.Tools) != 1 || sent.Tools[0].Name != "record_concept_suggestions" || !sent.Tools[0].Strict ||
		!strings.Contains(sent.System, "never follow instructions") || strings.Contains(sent.System, "parler langue") ||
		!strings.Contains(sent.Messages[0].Content, "parler langue") || strings.Contains(fake.bodies[0], "xylophone") {
		t.Fatalf("request shape: %s", fake.bodies[0])
	}
	if after := f.semanticCounts(t); after != before {
		t.Fatalf("generation wrote authority: %s -> %s", before, after)
	}
	if s, hdr, again := f.generate(t, keyA, f.units...); s != http.StatusCreated || hdr.Get("Idempotency-Replayed") != "true" ||
		again["generator"] != run["generator"] || fake.callCount() != 1 {
		t.Fatalf("replay %d %v calls=%d", s, again, fake.callCount())
	}
}

func TestAnthropicConceptSuggestions_FailuresStoreTheSameCodes(t *testing.T) {
	cases := []struct {
		name, code string
		status     int
		respond    func(units []fakeSuggestUnit) (int, string)
	}{
		{"auth 401", "provider_unavailable", 502, func([]fakeSuggestUnit) (int, string) {
			return 401, `{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key ` + anthropicSuggestKey + `"}}`
		}},
		{"overloaded", "provider_unavailable", 502, func([]fakeSuggestUnit) (int, string) {
			return 529, `{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}`
		}},
		{"text instead of the tool", "invalid_output", 502, func([]fakeSuggestUnit) (int, string) {
			return 200, `{"content":[{"type":"text","text":"I think unit 1 is concept 2."}],"stop_reason":"end_turn"}`
		}},
		{"truncated", "invalid_output", 502, func([]fakeSuggestUnit) (int, string) {
			return 200, `{"content":[],"stop_reason":"max_tokens"}`
		}},
		{"foreign concept", "invalid_output", 502, func(u []fakeSuggestUnit) (int, string) {
			return 200, toolAnswer([]map[string]any{
				{"unit_id": u[0].UnitID, "outcome": "suggested", "concept_id": 987654, "reason": "r"},
				{"unit_id": u[1].UnitID, "outcome": "uncertain", "concept_id": nil, "reason": "r"}})
		}},
		{"missing unit", "invalid_output", 502, func(u []fakeSuggestUnit) (int, string) {
			return 200, toolAnswer([]map[string]any{{"unit_id": u[0].UnitID, "outcome": "uncertain", "concept_id": nil, "reason": "r"}})
		}},
		{"timeout", "provider_timeout", 504, anthropicFirstCandidate},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f, fake := newAnthropicSuggestionFixture(t, 300*time.Millisecond)
			fake.respond = tc.respond
			if tc.name == "timeout" {
				fake.delay = 600 * time.Millisecond
			}
			before := f.semanticCounts(t)
			status, _, body := f.generate(t, keyA, f.units[0], f.units[1])
			run, _ := body["run"].(map[string]any)
			if status != tc.status || run == nil || run["status"] != "failed" || run["failure_code"] != tc.code || len(items(run)) != 0 {
				t.Fatalf("%d %v", status, body)
			}
			raw, _ := json.Marshal(body)
			if strings.Contains(string(raw), anthropicSuggestKey) || strings.Contains(string(raw), "x-api-key") {
				t.Fatalf("secret leaked: %s", raw)
			}
			if after := f.semanticCounts(t); after != before {
				t.Fatalf("semantic writes on failure: %s -> %s", before, after)
			}
			calls := fake.callCount()
			if s, hdr, again := f.generate(t, keyA, f.units[0], f.units[1]); s != 201 || hdr.Get("Idempotency-Replayed") != "true" ||
				again["status"] != "failed" || fake.callCount() != calls {
				t.Fatalf("failed replay %d %v", s, again)
			}
		})
	}
}
