package anthropic

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"french-learning-app/internal/domain"
	"french-learning-app/internal/llm"
)

const testKey = "sk-ant-test-secret-value"

// logSink collects log lines safely across the server goroutine.
type logSink struct {
	mu    sync.Mutex
	lines []string
}

func (s *logSink) logf(f string, a ...any) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.lines = append(s.lines, fmt.Sprintf(f, a...))
}

func (s *logSink) all() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return strings.Join(s.lines, "\n")
}

func testTool() Tool {
	return Tool{Name: "record_x", Description: "d", InputSchema: map[string]any{
		"type":                 "object",
		"properties":           map[string]any{"v": map[string]any{"type": "string"}},
		"required":             []string{"v"},
		"additionalProperties": false,
	}}
}

func testRequest() Request {
	return Request{Contract: "test_contract_v1", System: "SYSTEM-TEXT", User: `{"entry":"Je suis fatigué"}`, Tool: testTool()}
}

func newClient(t *testing.T, h http.HandlerFunc, mod func(*Config)) (*Client, *logSink) {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	sink := &logSink{}
	cfg := Config{APIKey: testKey, Model: "claude-test", BaseURL: srv.URL + "/", HTTPClient: srv.Client(), Logf: sink.logf}
	if mod != nil {
		mod(&cfg)
	}
	return New(cfg), sink
}

const okBody = `{"id":"msg_1","type":"message","role":"assistant","model":"claude-test",
 "content":[{"type":"thinking","thinking":"","signature":"sig"},{"type":"text","text":"Recording."},
  {"type":"tool_use","id":"toolu_1","name":"record_x","input":{"v":"ok"}}],
 "stop_reason":"tool_use","usage":{"input_tokens":321,"output_tokens":54,"cache_creation_input_tokens":0,"cache_read_input_tokens":7}}`

func TestCallTool_SuccessWireContract(t *testing.T) {
	var got map[string]any
	var hdr http.Header
	var path, method string
	c, sink := newClient(t, func(w http.ResponseWriter, r *http.Request) {
		path, method, hdr = r.URL.Path, r.Method, r.Header.Clone()
		b, _ := io.ReadAll(r.Body)
		if err := json.Unmarshal(b, &got); err != nil {
			t.Errorf("request body not JSON: %v", err)
		}
		_, _ = io.WriteString(w, okBody)
	}, nil)

	res, err := c.CallTool(context.Background(), testRequest())
	if err != nil {
		t.Fatalf("CallTool: %v", err)
	}
	if string(res.Input) != `{"v":"ok"}` {
		t.Fatalf("input = %s", res.Input)
	}
	if !res.Usage.Present || res.Usage.InputTokens != 321 || res.Usage.OutputTokens != 54 || res.Usage.CacheReadInputTokens != 7 {
		t.Fatalf("usage = %+v", res.Usage)
	}
	if method != http.MethodPost || path != "/v1/messages" {
		t.Fatalf("%s %s", method, path)
	}
	if hdr.Get("x-api-key") != testKey || hdr.Get("anthropic-version") != APIVersion || hdr.Get("content-type") != "application/json" {
		t.Fatalf("headers: key=%v version=%q type=%q", hdr.Get("x-api-key") == testKey, hdr.Get("anthropic-version"), hdr.Get("content-type"))
	}
	if _, ok := hdr["Anthropic-Workspace-Id"]; ok {
		t.Fatal("workspace header sent without a configured workspace")
	}
	if hdr.Get("Authorization") != "" {
		t.Fatal("Authorization header must not be sent")
	}
	if got["model"] != "claude-test" || got["system"] != "SYSTEM-TEXT" || got["max_tokens"] != float64(DefaultMaxTokens) {
		t.Fatalf("body basics: model=%v system=%v max=%v", got["model"], got["system"], got["max_tokens"])
	}
	for _, k := range []string{"temperature", "top_p", "top_k", "thinking", "output_config", "stream"} {
		if _, ok := got[k]; ok {
			t.Errorf("request must not send %q", k)
		}
	}
	msgs := got["messages"].([]any)
	if len(msgs) != 1 || msgs[0].(map[string]any)["role"] != "user" || msgs[0].(map[string]any)["content"] != `{"entry":"Je suis fatigué"}` {
		t.Fatalf("messages = %v", msgs)
	}
	tools := got["tools"].([]any)
	tool := tools[0].(map[string]any)
	if len(tools) != 1 || tool["name"] != "record_x" || tool["strict"] != true || tool["input_schema"] == nil {
		t.Fatalf("tools = %v", tools)
	}
	if tc := got["tool_choice"].(map[string]any); tc["type"] != "auto" {
		t.Fatalf("tool_choice = %v (forced choice is rejected by current models)", tc)
	}
	if !strings.Contains(sink.all(), "provider usage: provider=anthropic model=\"claude-test\" contract=test_contract_v1 input_tokens=321 output_tokens=54") {
		t.Fatalf("usage line missing:\n%s", sink.all())
	}
}

func TestCallTool_WorkspaceAndEffortSentOnlyWhenConfigured(t *testing.T) {
	var hdr http.Header
	var got map[string]any
	c, _ := newClient(t, func(w http.ResponseWriter, r *http.Request) {
		hdr = r.Header.Clone()
		b, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(b, &got)
		_, _ = io.WriteString(w, okBody)
	}, func(cfg *Config) { cfg.WorkspaceID = "wrkspc_123"; cfg.Effort = "low" })
	if _, err := c.CallTool(context.Background(), testRequest()); err != nil {
		t.Fatal(err)
	}
	if hdr.Get("anthropic-workspace-id") != "wrkspc_123" {
		t.Fatalf("workspace header = %q", hdr.Get("anthropic-workspace-id"))
	}
	if oc, _ := got["output_config"].(map[string]any); oc["effort"] != "low" {
		t.Fatalf("output_config = %v", got["output_config"])
	}
}

// TestCallTool_HTTPStatuses is the status part of the R6-EXT-008 matrix. Each
// error body carries text that must never reach the error or the log.
func TestCallTool_HTTPStatuses(t *testing.T) {
	cases := []struct {
		status  int
		errType string
		want    llm.Reason
	}{
		{401, "authentication_error", llm.ReasonAuthFailed},
		{403, "permission_error", llm.ReasonAuthFailed},
		{402, "billing_error", llm.ReasonBilling},
		{404, "not_found_error", llm.ReasonModelUnavailable},
		{400, "invalid_request_error", llm.ReasonRequestRejected}, // workspace refusals: TestCallTool_WorkspaceRequired
		{413, "request_too_large", llm.ReasonRequestRejected},
		{429, "rate_limit_error", llm.ReasonRateLimited},
		{500, "api_error", llm.ReasonUnavailable},
		{529, "overloaded_error", llm.ReasonUnavailable},
		{503, "", llm.ReasonUnavailable}, // no JSON error body at all
	}
	for _, tc := range cases {
		t.Run(fmt.Sprint(tc.status), func(t *testing.T) {
			c, sink := newClient(t, func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tc.status)
				if tc.errType == "" {
					_, _ = io.WriteString(w, "<html>gateway "+testKey+"</html>")
					return
				}
				fmt.Fprintf(w, `{"type":"error","error":{"type":%q,"message":"echo %s Je suis fatigué"},"request_id":"req_1"}`, tc.errType, testKey)
			}, nil)
			_, err := c.CallTool(context.Background(), testRequest())
			var pe *llm.ProviderError
			if !errors.As(err, &pe) || pe.Reason != tc.want || pe.Status != tc.status {
				t.Fatalf("err = %v, want reason %s status %d", err, tc.want, tc.status)
			}
			if !errors.Is(err, domain.ErrProviderUnavailable) {
				t.Fatalf("must keep wrapping ErrProviderUnavailable: %v", err)
			}
			for _, leak := range []string{testKey, "echo", "fatigué", "gateway"} {
				if strings.Contains(err.Error(), leak) || strings.Contains(sink.all(), leak) {
					t.Fatalf("leaked %q: err=%v log=%s", leak, err, sink.all())
				}
			}
			if !strings.Contains(sink.all(), fmt.Sprintf("status=%d reason=%s", tc.status, tc.want)) {
				t.Fatalf("failure not logged with status: %s", sink.all())
			}
		})
	}
}

// R6-EXT-051: an organization key used without ANTHROPIC_WORKSPACE_ID gets a
// 400 naming the anthropic-workspace-id header. It is classified as
// provider_workspace_required; the error and the log name the setting but
// never the key, the workspace value or the provider's own text.
func TestCallTool_WorkspaceRequired(t *testing.T) {
	const workspaceValue = "wrkspc_01SecretWorkspaceValue"
	messages := []string{
		"This API key is not scoped to a workspace. Requests must include the anthropic-workspace-id header.",
		"anthropic-workspace-id header is required for organization API keys",
		"API key not scoped to a workspace",
	}
	for i, msg := range messages {
		for _, ws := range []string{"", workspaceValue} {
			t.Run(fmt.Sprintf("%d/ws=%t", i, ws != ""), func(t *testing.T) {
				c, sink := newClient(t, func(w http.ResponseWriter, r *http.Request) {
					w.WriteHeader(http.StatusBadRequest)
					fmt.Fprintf(w, `{"type":"error","error":{"type":"invalid_request_error","message":%q},"request_id":"req_ws %s %s"}`, msg+" "+testKey, testKey, r.Header.Get("anthropic-workspace-id"))
				}, func(cfg *Config) { cfg.WorkspaceID = ws })
				_, err := c.CallTool(context.Background(), testRequest())
				var pe *llm.ProviderError
				if !errors.As(err, &pe) || pe.Reason != llm.ReasonWorkspaceRequired || pe.Status != 400 {
					t.Fatalf("err = %v, want provider_workspace_required (400)", err)
				}
				if !errors.Is(err, domain.ErrProviderUnavailable) {
					t.Fatalf("must keep wrapping ErrProviderUnavailable: %v", err)
				}
				if !strings.Contains(err.Error(), "ANTHROPIC_WORKSPACE_ID") {
					t.Fatalf("error should name the setting: %v", err)
				}
				for _, leak := range []string{testKey, workspaceValue, "wrkspc_", "scoped", "header is required", "req_ws"} {
					if strings.Contains(err.Error(), leak) || strings.Contains(sink.all(), leak) {
						t.Fatalf("leaked %q: err=%v log=%s", leak, err, sink.all())
					}
				}
				if !strings.Contains(sink.all(), "status=400 reason=provider_workspace_required") {
					t.Fatalf("failure not logged: %s", sink.all())
				}
			})
		}
	}
	// Other 400s and non-4xx statuses keep their classification.
	for _, tc := range []struct {
		status int
		typ    string
		msg    string
		want   llm.Reason
	}{
		{400, "invalid_request_error", "max_tokens: 99999999 > 64000", llm.ReasonRequestRejected},
		{500, "api_error", "workspace anthropic-workspace-id", llm.ReasonUnavailable},
	} {
		c, _ := newClient(t, func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(tc.status)
			fmt.Fprintf(w, `{"type":"error","error":{"type":%q,"message":%q}}`, tc.typ, tc.msg)
		}, nil)
		_, err := c.CallTool(context.Background(), testRequest())
		if r := llm.ReasonOf(err); r != tc.want {
			t.Fatalf("%d %q: reason %s, want %s", tc.status, tc.msg, r, tc.want)
		}
	}
}

func TestCallTool_Timeout(t *testing.T) {
	release := make(chan struct{})
	c, sink := newClient(t, func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}, func(cfg *Config) { cfg.HTTPClient = &http.Client{Timeout: 50 * time.Millisecond} })
	// Registered after the server, so it runs before srv.Close (cleanups are
	// LIFO) and the blocked handler can return.
	t.Cleanup(func() { close(release) })
	start := time.Now()
	_, err := c.CallTool(context.Background(), testRequest())
	if !errors.Is(err, domain.ErrProviderTimeout) || llm.ReasonOf(err) != llm.ReasonTimeout {
		t.Fatalf("err = %v", err)
	}
	if time.Since(start) > 5*time.Second {
		t.Fatal("timeout not enforced")
	}
	if !strings.Contains(sink.all(), "reason=provider_timeout") {
		t.Fatalf("log: %s", sink.all())
	}
}

func TestCallTool_ContextCanceled(t *testing.T) {
	c, _ := newClient(t, func(w http.ResponseWriter, r *http.Request) { <-r.Context().Done() }, nil)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := c.CallTool(ctx, testRequest())
	if !errors.Is(err, domain.ErrProviderUnavailable) {
		t.Fatalf("err = %v", err)
	}
}

func TestCallTool_UnusableAnswers(t *testing.T) {
	cases := map[string]struct {
		body string
		want llm.Reason
	}{
		"not JSON":          {`<html>oops</html>`, llm.ReasonInvalidOutput},
		"no tool call":      {`{"content":[{"type":"text","text":"Here is JSON: {}"}],"stop_reason":"end_turn","usage":{"input_tokens":1,"output_tokens":1}}`, llm.ReasonInvalidOutput},
		"two tool calls":    {`{"content":[{"type":"tool_use","name":"record_x","input":{"v":"a"}},{"type":"tool_use","name":"record_x","input":{"v":"b"}}],"stop_reason":"tool_use"}`, llm.ReasonInvalidOutput},
		"unknown tool":      {`{"content":[{"type":"tool_use","name":"other","input":{}}],"stop_reason":"tool_use"}`, llm.ReasonInvalidOutput},
		"truncated":         {`{"content":[{"type":"tool_use","name":"record_x","input":{"v":"a"}}],"stop_reason":"max_tokens"}`, llm.ReasonInvalidOutput},
		"refusal":           {`{"content":[],"stop_reason":"refusal","stop_details":{"type":"refusal","category":null}}`, llm.ReasonRefused},
		"context exhausted": {`{"content":[],"stop_reason":"model_context_window_exceeded"}`, llm.ReasonInvalidOutput},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			c, _ := newClient(t, func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, tc.body) }, nil)
			_, err := c.CallTool(context.Background(), testRequest())
			if llm.ReasonOf(err) != tc.want || !errors.Is(err, domain.ErrProviderUnavailable) {
				t.Fatalf("err = %v, want %s", err, tc.want)
			}
		})
	}
}

func TestCallTool_OversizedResponseIsInvalidOutput(t *testing.T) {
	big := `{"content":[{"type":"text","text":"` + strings.Repeat("a", maxResponseBytes) + `"}]}`
	c, _ := newClient(t, func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, big) }, nil)
	_, err := c.CallTool(context.Background(), testRequest())
	var pe *llm.ProviderError
	if !errors.As(err, &pe) || pe.Reason != llm.ReasonInvalidOutput || !strings.Contains(pe.Detail, "too large") {
		t.Fatalf("err = %v", err)
	}
}

func TestCallTool_TransportErrorDoesNotLeakURLOrKey(t *testing.T) {
	sink := &logSink{}
	c := New(Config{APIKey: testKey, Model: "m", BaseURL: "http://127.0.0.1:1", Timeout: time.Second, Logf: sink.logf})
	_, err := c.CallTool(context.Background(), testRequest())
	if llm.ReasonOf(err) != llm.ReasonUnavailable {
		t.Fatalf("err = %v", err)
	}
	if strings.Contains(err.Error(), "127.0.0.1") || strings.Contains(err.Error(), testKey) || strings.Contains(sink.all(), testKey) {
		t.Fatalf("leak: %v / %s", err, sink.all())
	}
}

func TestNewDefaults(t *testing.T) {
	c := New(Config{APIKey: "k", Model: "m"})
	if c.cfg.BaseURL != DefaultBaseURL || c.cfg.MaxTokens != DefaultMaxTokens || c.logf == nil {
		t.Fatalf("defaults: %+v", c.cfg)
	}
}

func TestStrictSchema(t *testing.T) {
	in := map[string]any{
		"type": "object",
		"properties": map[string]any{
			"confidence": map[string]any{"type": "number", "minimum": 0, "maximum": 1},
			"example":    map[string]any{"type": []string{"string", "null"}},
			"kind":       map[string]any{"type": "string", "enum": []string{"a", "b"}, "maxLength": 9},
			"items":      map[string]any{"type": "array", "items": map[string]any{"type": "integer", "minimum": 1}},
		},
		"required":             []string{"confidence", "example", "kind", "items"},
		"additionalProperties": false,
	}
	out := StrictSchema(in)
	props := out["properties"].(map[string]any)
	if c := props["confidence"].(map[string]any); c["minimum"] != nil || c["maximum"] != nil || c["type"] != "number" {
		t.Fatalf("confidence = %v", c)
	}
	ex := props["example"].(map[string]any)
	if _, ok := ex["type"]; ok {
		t.Fatalf("type list must become anyOf: %v", ex)
	}
	if alts := ex["anyOf"].([]any); len(alts) != 2 || alts[1].(map[string]any)["type"] != "null" {
		t.Fatalf("anyOf = %v", ex["anyOf"])
	}
	if k := props["kind"].(map[string]any); k["maxLength"] != nil || len(k["enum"].([]string)) != 2 {
		t.Fatalf("kind = %v", k)
	}
	if it := props["items"].(map[string]any)["items"].(map[string]any); it["minimum"] != nil {
		t.Fatalf("nested constraint kept: %v", it)
	}
	if out["additionalProperties"] != false || len(out["required"].([]string)) != 4 {
		t.Fatalf("top-level keys changed: %v", out)
	}
	// The input is not modified.
	if in["properties"].(map[string]any)["confidence"].(map[string]any)["minimum"] == nil {
		t.Fatal("StrictSchema mutated its input")
	}
}

// R6-EXT-063: a request that was sent but got no answer (the connection drops)
// is "outcome unknown" (it may have been billed); a request that never left
// (connection refused) is a plain failure. Both stay provider_unavailable.
func TestCallTool_SentWithoutAnswerIsOutcomeUnknown(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		conn, _, err := w.(http.Hijacker).Hijack()
		if err == nil {
			conn.Close()
		}
	}))
	t.Cleanup(srv.Close)
	c := New(Config{APIKey: testKey, Model: "claude-test", BaseURL: srv.URL, HTTPClient: srv.Client(), Logf: func(string, ...any) {}})
	_, err := c.CallTool(context.Background(), testRequest())
	if !errors.Is(err, domain.ErrOutcomeUnknown) || !errors.Is(err, domain.ErrProviderUnavailable) || llm.ReasonOf(err) != llm.ReasonUnavailable {
		t.Fatalf("dropped connection: %v", err)
	}
	if strings.Contains(err.Error(), testKey) || strings.Contains(err.Error(), srv.URL) {
		t.Fatalf("leak: %v", err)
	}

	closed := httptest.NewServer(http.NotFoundHandler())
	base := closed.URL
	closed.Close()
	c = New(Config{APIKey: testKey, Model: "claude-test", BaseURL: base, Logf: func(string, ...any) {}})
	_, err = c.CallTool(context.Background(), testRequest())
	if errors.Is(err, domain.ErrOutcomeUnknown) || !errors.Is(err, domain.ErrProviderUnavailable) {
		t.Fatalf("never sent: %v", err)
	}
}
