package http_test

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"french-learning-app/internal/extractor"
	"french-learning-app/internal/llm/anthropic"
)

const anthropicIntegrationKey = "sk-ant-integration-secret"

// fakeMessages is a stand-in for the Anthropic Messages API: it answers with
// the given status and body and records nothing else.
func fakeMessages(t *testing.T, status int, body string) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/messages" || r.Header.Get("x-api-key") != anthropicIntegrationKey {
			http.Error(w, "unexpected request", http.StatusTeapot)
			return
		}
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
	}))
	t.Cleanup(srv.Close)
	return srv
}

func anthropicExtractor(base string) *extractor.Anthropic {
	return extractor.NewAnthropic(anthropic.Config{APIKey: anthropicIntegrationKey, Model: "claude-test", BaseURL: base, Logf: func(string, ...any) {}})
}

// R6-EXT-005/007 full stack: HTTP -> service -> Anthropic extractor (fake API)
// -> normalization -> admission -> SQLite, provenance anthropic:<model>:<contract>.
func TestIntegration_AnthropicExtractionStoresProvenance(t *testing.T) {
	api := fakeMessages(t, 200, `{"content":[{"type":"tool_use","name":"record_knowledge_units","input":{"units":[
	 {"kind":"vocabulary","canonical":"flaque — meaning","statement":"\"flaque\" means a puddle.","statement_zh":"单词 \"flaque \" 的意思是水坑。","example":null,"confidence":0.9}]}}],
	 "stop_reason":"tool_use","usage":{"input_tokens":10,"output_tokens":5}}`)
	srv, entries, analyses, _ := setupKnowledgeServer(t, anthropicExtractor(api.URL))
	id := seedAnalyzedEntry(t, entries, analyses)

	resp, err := http.Post(srv.URL+"/entries/"+itoa(id)+"/extractions", "application/json", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("status = %d body=%s", resp.StatusCode, raw)
	}
	var out struct {
		Extractor string `json:"extractor"`
		Units     []struct {
			Canonical  string            `json:"canonical"`
			Statements map[string]string `json:"statements"`
		} `json:"units"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	if out.Extractor != "anthropic:claude-test:knowledge_extraction_v2" {
		t.Fatalf("extractor provenance = %q (body %s)", out.Extractor, raw)
	}
	if len(out.Units) != 1 || out.Units[0].Canonical != "flaque" {
		t.Fatalf("units = %+v", out.Units)
	}
	if out.Units[0].Statements["zh"] != `单词 "flaque" 的意思是水坑。` {
		t.Fatalf("normalized Chinese statement not stored: %s", raw)
	}
}

// R6-EXT-046 full stack: an invalid key is distinguishable from an outage,
// nothing is stored, and neither the key nor the provider text is returned.
func TestIntegration_AnthropicFailuresCarryReasonCodes(t *testing.T) {
	cases := []struct {
		status int
		body   string
		http   int
		code   string
	}{
		{401, `{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}`, 502, "provider_auth_failed"},
		// R6-EXT-051: an organization key without ANTHROPIC_WORKSPACE_ID (the
		// wording seen in the 2026-11-22 acceptance run).
		{400, `{"type":"error","error":{"type":"invalid_request_error","message":"This API key is not scoped to a workspace. Requests must include the anthropic-workspace-id header."}}`, 502, "provider_workspace_required"},
		{400, `{"type":"error","error":{"type":"invalid_request_error","message":"max_tokens: too large"}}`, 502, "provider_request_rejected"},
		{404, `{"type":"error","error":{"type":"not_found_error","message":"model: claude-test"}}`, 502, "provider_model_unavailable"},
		{429, `{"type":"error","error":{"type":"rate_limit_error","message":"slow down"}}`, 502, "provider_rate_limited"},
		{529, `{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}`, 502, "provider_unavailable"},
		{200, `{"content":[{"type":"tool_use","name":"record_knowledge_units","input":{"units":[],"extra":1}}],"stop_reason":"tool_use"}`, 422, "invalid_output"},
	}
	for _, tc := range cases {
		api := fakeMessages(t, tc.status, tc.body)
		srv, entries, analyses, _ := setupKnowledgeServer(t, anthropicExtractor(api.URL))
		id := seedAnalyzedEntry(t, entries, analyses)
		resp, err := http.Post(srv.URL+"/entries/"+itoa(id)+"/extractions", "application/json", nil)
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		var body map[string]string
		_ = json.Unmarshal(raw, &body)
		if resp.StatusCode != tc.http || body["code"] != tc.code {
			t.Fatalf("upstream %d: got %d %s, want %d %s", tc.status, resp.StatusCode, raw, tc.http, tc.code)
		}
		for _, leak := range []string{anthropicIntegrationKey, "x-api-key", "workspace-id header", "not scoped", "max_tokens", "slow down", "Overloaded", "claude-test"} {
			if strings.Contains(string(raw), leak) {
				t.Fatalf("upstream %d: response leaks %q: %s", tc.status, leak, raw)
			}
		}
		list, err := http.Get(srv.URL + "/entries/" + itoa(id) + "/extractions")
		if err != nil {
			t.Fatal(err)
		}
		lraw, _ := io.ReadAll(list.Body)
		list.Body.Close()
		if strings.Contains(string(lraw), `"id"`) {
			t.Fatalf("upstream %d: a failed run stored an extraction: %s", tc.status, lraw)
		}
	}
}
