package reading_test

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

	"french-learning-app/internal/config"
	"french-learning-app/internal/domain"
	"french-learning-app/internal/llm"
	"french-learning-app/internal/llm/anthropic"
	"french-learning-app/internal/llm/anthropic/anthropicfake"
	"french-learning-app/internal/reading"
)

// ANT-002/003: the Anthropic reading generator keeps the Exam Reading v1
// contract of the OpenAI one (fake provider: anthropicfake and local httptest
// servers; no real call).

const antKey = "sk-ant-reading-generator-secret"

type logLines struct {
	mu    sync.Mutex
	lines []string
}

func (l *logLines) logf(format string, args ...any) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.lines = append(l.lines, fmt.Sprintf(format, args...))
}

func (l *logLines) all() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return strings.Join(l.lines, "\n")
}

func antGen(url, workspace string, timeout time.Duration, logs *logLines) *reading.Anthropic {
	return reading.NewAnthropic(anthropic.Config{APIKey: antKey, Model: "claude-test", BaseURL: url, WorkspaceID: workspace, Timeout: timeout, Logf: logs.logf})
}

func genReq() domain.ReadingGenerationRequest {
	return domain.ReadingGenerationRequest{Title: "Visite", Segments: segments}
}

func TestAnthropic_SameExerciseAndRequestDisciplineAsOpenAI(t *testing.T) {
	f := anthropicfake.New(t, antKey, "record_reading_exercise", output)
	logs := &logLines{}
	gen := antGen(f.URL(), "", time.Second, logs)
	got, err := gen.Generate(context.Background(), genReq())
	if err != nil {
		t.Fatal(err)
	}
	// The OpenAI generator returns the same content for the same output.
	openaiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		resp, _ := json.Marshal(map[string]any{"status": "completed", "output": []any{map[string]any{"type": "message",
			"content": []any{map[string]any{"type": "output_text", "text": output}}}}})
		_, _ = w.Write(resp)
	}))
	t.Cleanup(openaiSrv.Close)
	want, err := reading.NewOpenAI(key, "m", openaiSrv.URL, time.Second).Generate(context.Background(), genReq())
	if err != nil {
		t.Fatal(err)
	}
	gj, _ := json.Marshal(got)
	wj, _ := json.Marshal(want)
	if string(gj) != string(wj) || len(got.Items) != 3 || got.Items[2].Kind != "inference" || gen.Name() != "anthropic:claude-test:reading_exercise_v1" {
		t.Fatalf("content = %s\nwant %s (name %s)", gj, wj, gen.Name())
	}
	var req struct {
		MaxTokens int    `json:"max_tokens"`
		System    string `json:"system"`
		Tools     []struct {
			Name        string         `json:"name"`
			Strict      bool           `json:"strict"`
			InputSchema map[string]any `json:"input_schema"`
		} `json:"tools"`
		ToolChoice map[string]string `json:"tool_choice"`
		Messages   []struct {
			Role    string `json:"role"`
			Content string `json:"content"`
		} `json:"messages"`
	}
	body := f.Bodies()[0]
	if err := json.Unmarshal([]byte(body), &req); err != nil {
		t.Fatal(err)
	}
	schema, _ := json.Marshal(req.Tools[0].InputSchema)
	wantSchema, _ := json.Marshal(anthropic.StrictSchema(reading.OutputSchema()))
	if f.Calls() != 1 || len(req.Tools) != 1 || req.Tools[0].Name != "record_reading_exercise" || req.Tools[0].Strict || string(schema) != string(wantSchema) ||
		req.ToolChoice["type"] != "auto" || len(req.Messages) != 1 || req.Messages[0].Role != "user" {
		t.Fatalf("request: %s", body)
	}
	// Trusted instruction in system, passage only in the user message as data.
	if !strings.Contains(req.System, "exam") || !strings.Contains(req.System, "record_reading_exercise") || strings.Contains(req.System, "jeudi soir") ||
		!strings.Contains(req.Messages[0].Content, `"id":"p1"`) || !strings.Contains(req.Messages[0].Content, "jeudi soir") ||
		!strings.Contains(req.Messages[0].Content, `"title":"Visite"`) || strings.Contains(body, antKey) {
		t.Fatalf("request content: %s", body)
	}
	// One usage line with numbers only, naming the contract.
	if l := logs.all(); !strings.Contains(l, "provider usage: provider=anthropic") || !strings.Contains(l, "contract=reading_exercise_v1 input_tokens=1500 output_tokens=400") ||
		strings.Contains(l, "jeudi") || strings.Contains(l, antKey) || strings.Contains(l, "failed") {
		t.Fatalf("log: %s", l)
	}
}

// answering is a local Messages API that answers every request with status
// and body (and records the workspace header).
func answering(t *testing.T, status int, body string) (*httptest.Server, *[]string) {
	t.Helper()
	var mu sync.Mutex
	workspaces := []string{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.ReadAll(r.Body)
		mu.Lock()
		workspaces = append(workspaces, r.Header.Get("anthropic-workspace-id"))
		mu.Unlock()
		w.Header().Set("content-type", "application/json")
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
	}))
	t.Cleanup(srv.Close)
	return srv, &workspaces
}

func toolAnswer(stop, input string) string {
	raw, _ := json.Marshal(map[string]any{"type": "message", "stop_reason": stop,
		"content": []any{map[string]any{"type": "tool_use", "id": "toolu_1", "name": "record_reading_exercise", "input": json.RawMessage(input)}},
		"usage":   map[string]any{"input_tokens": 1200, "output_tokens": 16000}})
	return string(raw)
}

func apiError(errType, message string) string {
	return fmt.Sprintf(`{"type":"error","error":{"type":%q,"message":%q}}`, errType, message)
}

func TestAnthropic_FailureClassesMatchTheOpenAIGenerator(t *testing.T) {
	onlyMain := `{"items":[{"kind":"main_idea","question":"Pourquoi ?","reference_answer":"Une visite.","accepted_alternatives":[],"evidence":[{"segment":"p1","excerpt":"Le technicien passera"}],"explanation_en":"p1.","explanation_zh":"p1。"}]}`
	cases := []struct {
		name    string
		status  int
		body    string
		want    error
		reason  llm.Reason
		code    string // stored failure_code
		outcome string // attempt outcome
		usage   bool   // an answer arrived: its tokens are logged
	}{
		{"evidence not in the paragraph", 200, toolAnswer("tool_use", strings.Replace(output, `"excerpt":"avant jeudi soir"`, `"excerpt":"avant vendredi"`, 1)),
			domain.ErrValidation, "", "invalid_output", domain.ListeningOutcomeFailed, true},
		{"evidence twice in the paragraph", 200, toolAnswer("tool_use", strings.Replace(output, `"excerpt":"Le technicien passera"`, `"excerpt":"e"`, 1)),
			domain.ErrValidation, "", "invalid_output", domain.ListeningOutcomeFailed, true},
		{"unknown paragraph", 200, toolAnswer("tool_use", strings.Replace(output, `"segment":"p2","excerpt":"avant jeudi soir"`, `"segment":"p5","excerpt":"avant jeudi soir"`, 1)),
			domain.ErrValidation, "", "invalid_output", domain.ListeningOutcomeFailed, true},
		{"too few items", 200, toolAnswer("tool_use", onlyMain), domain.ErrValidation, "", "invalid_output", domain.ListeningOutcomeFailed, true},
		{"extra field", 200, toolAnswer("tool_use", strings.Replace(output, `"kind":"main_idea",`, `"kind":"main_idea","line":3,`, 1)),
			domain.ErrValidation, "", "invalid_output", domain.ListeningOutcomeFailed, true},
		{"wrong JSON shape", 200, toolAnswer("tool_use", `{"items":"pas une liste"}`), domain.ErrValidation, "", "invalid_output", domain.ListeningOutcomeFailed, true},
		{"truncated", 200, toolAnswer("max_tokens", `{"items":[]}`), domain.ErrValidation, llm.ReasonInvalidOutput, "invalid_output", domain.ListeningOutcomeFailed, true},
		{"malformed answer JSON", 200, `{"content":[{"type":"tool_use"`, domain.ErrValidation, llm.ReasonInvalidOutput, "invalid_output", domain.ListeningOutcomeFailed, false},
		{"refusal", 200, `{"content":[],"stop_reason":"refusal","usage":{"input_tokens":5,"output_tokens":1}}`, domain.ErrProviderUnavailable, llm.ReasonRefused, "provider_unavailable", domain.ListeningOutcomeFailed, true},
		{"401", 401, apiError("authentication_error", "invalid x-api-key"), domain.ErrProviderUnavailable, llm.ReasonAuthFailed, "provider_unavailable", domain.ListeningOutcomeFailed, false},
		{"429", 429, apiError("rate_limit_error", "slow down"), domain.ErrProviderUnavailable, llm.ReasonRateLimited, "provider_unavailable", domain.ListeningOutcomeFailed, false},
		{"workspace missing", 400, apiError("invalid_request_error", "This organization API key is not scoped to a workspace; send the anthropic-workspace-id header."),
			domain.ErrProviderUnavailable, llm.ReasonWorkspaceRequired, "provider_unavailable", domain.ListeningOutcomeFailed, false},
		{"529 overloaded", 529, apiError("overloaded_error", "Overloaded"), domain.ErrProviderUnavailable, llm.ReasonUnavailable, "provider_unavailable", domain.ListeningOutcomeFailed, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			srv, _ := answering(t, c.status, c.body)
			logs := &logLines{}
			_, err := antGen(srv.URL, "", time.Second, logs).Generate(context.Background(), genReq())
			if !errors.Is(err, c.want) {
				t.Fatalf("err = %v, want %v", err, c.want)
			}
			if c.reason != "" && llm.ReasonOf(err) != c.reason {
				t.Fatalf("reason = %s, want %s", llm.ReasonOf(err), c.reason)
			}
			if got := domain.ReadingFailureCode(err); got != c.code {
				t.Fatalf("failure code %s, want %s", got, c.code)
			}
			if got := domain.PreparationOutcome(err); got != c.outcome {
				t.Fatalf("outcome %s, want %s", got, c.outcome)
			}
			l := logs.all()
			for _, leak := range []string{antKey, "jeudi", "technicien", "slow down", "not scoped", "invalid x-api-key"} {
				if strings.Contains(err.Error(), leak) || strings.Contains(l, leak) {
					t.Fatalf("leak %q: err %v; log %s", leak, err, l)
				}
			}
			if strings.Contains(l, "provider usage:") != c.usage {
				t.Fatalf("usage line present=%v, want %v: %s", !c.usage, c.usage, l)
			}
			if c.reason != "" && !strings.Contains(l, "contract=reading_exercise_v1") {
				t.Fatalf("no failure line: %s", l)
			}
			if c.reason != "" && !strings.Contains(l, "reason="+string(c.reason)) {
				t.Fatalf("failure line without reason %s: %s", c.reason, l)
			}
		})
	}
}

func TestAnthropic_LostAnswersAreOutcomeUnknown(t *testing.T) {
	cases := map[string]struct {
		mode string
		want error
		not  error
	}{
		"no tool call": {anthropicfake.ModeText, domain.ErrValidation, domain.ErrOutcomeUnknown},
		"dropped":      {anthropicfake.ModeDrop, domain.ErrOutcomeUnknown, domain.ErrValidation},
		"timeout":      {anthropicfake.ModeHang, domain.ErrProviderTimeout, domain.ErrValidation},
		"server error": {anthropicfake.ModeStatus, domain.ErrProviderUnavailable, domain.ErrOutcomeUnknown},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			f := anthropicfake.New(t, antKey, "record_reading_exercise", output)
			f.Set(c.mode, 500, 2*time.Second)
			logs := &logLines{}
			_, err := antGen(f.URL(), "", 300*time.Millisecond, logs).Generate(context.Background(), genReq())
			if !errors.Is(err, c.want) || errors.Is(err, c.not) || f.Calls() != 1 {
				t.Fatalf("err = %v, want %v and not %v (calls %d)", err, c.want, c.not, f.Calls())
			}
			wantCode := map[string]string{"no tool call": "invalid_output", "dropped": "provider_unavailable", "timeout": "provider_timeout", "server error": "provider_unavailable"}[name]
			if got := domain.ReadingFailureCode(err); got != wantCode {
				t.Fatalf("failure code %s, want %s", got, wantCode)
			}
			wantOutcome := map[bool]string{true: domain.ListeningOutcomeUnknown, false: domain.ListeningOutcomeFailed}[name == "dropped" || name == "timeout"]
			if got := domain.PreparationOutcome(err); got != wantOutcome {
				t.Fatalf("outcome %s, want %s", got, wantOutcome)
			}
			if strings.Contains(err.Error(), antKey) || strings.Contains(err.Error(), "jeudi") || strings.Contains(logs.all(), antKey) {
				t.Fatalf("leak: %v %s", err, logs.all())
			}
		})
	}
	// A wrong key is a 401 from the fake: auth failed, never retried.
	f := anthropicfake.New(t, "another-key", "record_reading_exercise", output)
	_, err := antGen(f.URL(), "", time.Second, &logLines{}).Generate(context.Background(), genReq())
	if llm.ReasonOf(err) != llm.ReasonAuthFailed || f.Calls() != 1 {
		t.Fatalf("401: %v (calls %d)", err, f.Calls())
	}
}

func TestAnthropic_WorkspaceHeaderWhenConfigured(t *testing.T) {
	srv, seen := answering(t, 200, toolAnswer("tool_use", output))
	if _, err := antGen(srv.URL, "wrkspc_reading", time.Second, &logLines{}).Generate(context.Background(), genReq()); err != nil {
		t.Fatal(err)
	}
	if _, err := antGen(srv.URL, "", time.Second, &logLines{}).Generate(context.Background(), genReq()); err != nil {
		t.Fatal(err)
	}
	if len(*seen) != 2 || (*seen)[0] != "wrkspc_reading" || (*seen)[1] != "" {
		t.Fatalf("workspace headers: %q", *seen)
	}
}

func TestFactory_ReadingProviders(t *testing.T) {
	if g, err := reading.New(config.ReadingConfig{Provider: config.ReadingDisabled}); g != nil || err != nil {
		t.Fatalf("disabled: %v %v", g, err)
	}
	g, err := reading.New(config.ReadingConfig{Provider: config.ReadingOpenAI, OpenAIAPIKey: "k", OpenAIModel: "m", OpenAIBaseURL: "https://x"})
	if _, ok := g.(*reading.OpenAI); !ok || err != nil || g.Name() != "openai:m:reading_exercise_v1" {
		t.Fatalf("openai: %T %v", g, err)
	}
	g, err = reading.New(config.ReadingConfig{Provider: config.ReadingAnthropic, Anthropic: config.AnthropicConfig{APIKey: "k", Model: "claude-z", BaseURL: "https://api.anthropic.com"}})
	if _, ok := g.(*reading.Anthropic); !ok || err != nil || g.Name() != "anthropic:claude-z:reading_exercise_v1" {
		t.Fatalf("anthropic: %T %v", g, err)
	}
	if _, err := reading.New(config.ReadingConfig{Provider: "claude"}); err == nil {
		t.Fatal("unknown provider accepted")
	}
	c := config.ReadingConfig{Provider: config.ReadingAnthropic, OpenAITimeout: 8 * time.Second, Anthropic: config.AnthropicConfig{Timeout: 45 * time.Second}}
	if c.ProviderTimeout() != 45*time.Second {
		t.Fatal("the preparation deadline must follow ANTHROPIC_TIMEOUT for anthropic")
	}
	c.Provider = config.ReadingOpenAI
	if c.ProviderTimeout() != 8*time.Second {
		t.Fatal("openai keeps OPENAI_TIMEOUT")
	}
}

// ANT-011: the count and kind rules of the contract reach the model in the
// schema (as descriptions, the only form both strict modes accept for them)
// and in the instruction; the schema stays identical for both providers and
// carries no array keyword Anthropic rejects (minItems above 1, maxItems).
func TestAnthropic_ContractCountsAreSentInSchemaAndInstruction(t *testing.T) {
	f := anthropicfake.New(t, antKey, "record_reading_exercise", output)
	if _, err := antGen(f.URL(), "", time.Second, &logLines{}).Generate(context.Background(), genReq()); err != nil {
		t.Fatal(err)
	}
	var req struct {
		System string `json:"system"`
		Tools  []struct {
			Description string         `json:"description"`
			InputSchema map[string]any `json:"input_schema"`
		} `json:"tools"`
	}
	if err := json.Unmarshal([]byte(f.Bodies()[0]), &req); err != nil {
		t.Fatal(err)
	}
	schema := req.Tools[0].InputSchema
	items := schema["properties"].(map[string]any)["items"].(map[string]any)
	item := items["items"].(map[string]any)["properties"].(map[string]any)
	for where, want := range map[string]string{
		"items":                 "2 to 5 items in this one array, with exactly one main_idea item, at least one detail item and at most one inference item",
		"kind":                  "main_idea (exactly one per exercise), detail (at least one) or inference (at most one",
		"evidence":              "1 to 3 citations",
		"accepted_alternatives": "0 to 3 other short French answers",
	} {
		node := items
		if where != "items" {
			node = item[where].(map[string]any)
		}
		if d, _ := node["description"].(string); !strings.Contains(d, want) {
			t.Fatalf("%s description = %q", where, d)
		}
	}
	var walk func(v any)
	walk = func(v any) {
		switch n := v.(type) {
		case map[string]any:
			if _, ok := n["maxItems"]; ok {
				t.Fatalf("maxItems would be refused by Anthropic strict tools: %v", n)
			}
			if m, ok := n["minItems"].(float64); ok && m > 1 {
				t.Fatalf("minItems %v would be refused by Anthropic strict tools", m)
			}
			for _, c := range n {
				walk(c)
			}
		case []any:
			for _, c := range n {
				walk(c)
			}
		}
	}
	walk(schema)
	if !strings.Contains(req.System, "Produce items: 2 to 5 questions. Exactly one \"main_idea\" item") ||
		!strings.Contains(req.System, "That one call holds the whole exercise: 2 to 5 items, with exactly one main_idea item, at least one detail item and at most one inference item.") ||
		!strings.Contains(req.Tools[0].Description, "in one call: 2 to 5 items (exactly one main_idea, at least one detail, at most one inference)") {
		t.Fatalf("instruction or tool description lacks the counts:\n%s\n%s", req.System, req.Tools[0].Description)
	}
	// The OpenAI generator sends the same schema in its strict json_schema format.
	var openaiBody map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &openaiBody)
		w.WriteHeader(http.StatusInternalServerError)
	}))
	t.Cleanup(srv.Close)
	_, _ = reading.NewOpenAI(key, "m", srv.URL, time.Second).Generate(context.Background(), genReq())
	oj, _ := json.Marshal(openaiBody["text"].(map[string]any)["format"].(map[string]any)["schema"])
	aj, _ := json.Marshal(schema)
	if string(oj) != string(aj) {
		t.Fatalf("schemas differ:\nopenai    %s\nanthropic %s", oj, aj)
	}
}

// The real acceptance run (mastermind, 2026-11-23) got one item for
// rd-email-chaudiere: that answer is invalid_output, a failed (not unknown)
// attempt, and the message names the count, never the passage.
func TestAnthropic_OneItemIsInvalidOutput(t *testing.T) {
	one := `{"items":[{"kind":"main_idea","question":"Pourquoi ?","reference_answer":"Une visite.","accepted_alternatives":[],"evidence":[{"segment":"p1","excerpt":"Le technicien passera"}],"explanation_en":"p1.","explanation_zh":"p1。"}]}`
	f := anthropicfake.New(t, antKey, "record_reading_exercise", one)
	logs := &logLines{}
	_, err := antGen(f.URL(), "", time.Second, logs).Generate(context.Background(), genReq())
	if !errors.Is(err, domain.ErrValidation) || domain.ReadingFailureCode(err) != "invalid_output" || domain.PreparationOutcome(err) != domain.ListeningOutcomeFailed ||
		!strings.Contains(err.Error(), "expected 2 to 5 items, got 1") || strings.Contains(err.Error(), "technicien") || f.Calls() != 1 {
		t.Fatalf("err = %v (calls %d)", err, f.Calls())
	}
	// The billed tokens are logged. A rejection by the domain rules after a
	// usable call logs no "provider call failed" line (the shared client logs
	// only its own failures; the same holds for writing and suggestions).
	if l := logs.all(); !strings.Contains(l, "provider usage:") || strings.Contains(l, "provider call failed") {
		t.Fatalf("log: %s", l)
	}
}

// ANT-017: the skeleton mastermind's second real run captured (one main_idea
// item, every string empty, empty lists) is invalid_output with a reason that
// says "empty", from either provider; no retry.
func TestEmptySkeletonIsInvalidOutputSaidToBeEmpty(t *testing.T) {
	skeleton := `{"items":[{"kind":"main_idea","question":"","reference_answer":"","accepted_alternatives":[],"evidence":[],"explanation_en":"","explanation_zh":""}]}`
	f := anthropicfake.New(t, antKey, "record_reading_exercise", skeleton)
	_, err := antGen(f.URL(), "", time.Second, &logLines{}).Generate(context.Background(), genReq())
	if !errors.Is(err, domain.ErrValidation) || domain.ReadingFailureCode(err) != "invalid_output" || domain.PreparationOutcome(err) != domain.ListeningOutcomeFailed ||
		!strings.Contains(err.Error(), "the model returned an empty exercise (1 item(s)") || f.Calls() != 1 {
		t.Fatalf("anthropic: %v (calls %d)", err, f.Calls())
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		resp, _ := json.Marshal(map[string]any{"status": "completed", "output": []any{map[string]any{"type": "message",
			"content": []any{map[string]any{"type": "output_text", "text": skeleton}}}}})
		_, _ = w.Write(resp)
	}))
	t.Cleanup(srv.Close)
	_, err = reading.NewOpenAI(key, "m", srv.URL, time.Second).Generate(context.Background(), genReq())
	if !errors.Is(err, domain.ErrValidation) || !strings.Contains(err.Error(), "empty exercise") {
		t.Fatalf("openai: %v", err)
	}
	// A real but partly empty item keeps the validator's precise message.
	partial := strings.Replace(output, `"question":"Avant quand prévenir ?"`, `"question":""`, 1)
	f2 := anthropicfake.New(t, antKey, "record_reading_exercise", partial)
	if _, err := antGen(f2.URL(), "", time.Second, &logLines{}).Generate(context.Background(), genReq()); !errors.Is(err, domain.ErrValidation) ||
		strings.Contains(err.Error(), "empty exercise") || !strings.Contains(err.Error(), "item 2 question is empty") {
		t.Fatalf("partial: %v", err)
	}
}

// ANT-018/019 (D11): the reading tool goes without strict; the payload stays
// the JSON data object; every other Anthropic caller keeps strict (the shared
// client's zero value); without the grammar, decoding and validation still
// refuse the empty skeleton and wrongly typed or shaped answers.
func TestAnthropic_ReadingToolIsNotStrictAndStillValidated(t *testing.T) {
	f := anthropicfake.New(t, antKey, "record_reading_exercise", output)
	if _, err := antGen(f.URL(), "", time.Second, &logLines{}).Generate(context.Background(), genReq()); err != nil {
		t.Fatal(err)
	}
	var req struct {
		Tools    []map[string]any `json:"tools"`
		Messages []struct {
			Content string `json:"content"`
		} `json:"messages"`
	}
	if err := json.Unmarshal([]byte(f.Bodies()[0]), &req); err != nil {
		t.Fatal(err)
	}
	if strict, present := req.Tools[0]["strict"]; !present || strict != false {
		t.Fatalf("strict = %v (present %v)", strict, present)
	}
	var payload map[string]any
	if err := json.Unmarshal([]byte(req.Messages[0].Content), &payload); err != nil || payload["paragraphs"] == nil || payload["title"] != "Visite" {
		t.Fatalf("payload is no longer the JSON data object: %q", req.Messages[0].Content)
	}
	// Another caller of the shared client is still strict by default.
	g := anthropicfake.New(t, antKey, "other_tool", `{"a":"b"}`)
	if _, err := anthropic.New(anthropic.Config{APIKey: antKey, Model: "m", BaseURL: g.URL(), Logf: func(string, ...any) {}}).CallTool(context.Background(),
		anthropic.Request{Contract: "c", System: "s", User: "u", Tool: anthropic.Tool{Name: "other_tool", InputSchema: map[string]any{"type": "object"}}}); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(g.Bodies()[0], `"strict":true`) {
		t.Fatalf("default not strict: %s", g.Bodies()[0])
	}
	for name, input := range map[string]string{
		"empty skeleton":   `{"items":[{"kind":"main_idea","question":"","reference_answer":"","accepted_alternatives":[],"evidence":[],"explanation_en":"","explanation_zh":""}]}`,
		"number for text":  strings.Replace(output, `"question":"Pourquoi écrit-on ?"`, `"question":3`, 1),
		"unknown kind":     strings.Replace(output, `"kind":"main_idea"`, `"kind":"summary"`, 1),
		"missing field":    strings.Replace(output, `"explanation_zh":"p1。"`, `"note":"x"`, 1),
		"items not a list": `{"items":{"kind":"main_idea"}}`,
		"evidence as text": strings.Replace(output, `"evidence":[{"segment":"p1","excerpt":"Le technicien passera"}]`, `"evidence":"p1"`, 1),
	} {
		t.Run(name, func(t *testing.T) {
			f := anthropicfake.New(t, antKey, "record_reading_exercise", input)
			_, err := antGen(f.URL(), "", time.Second, &logLines{}).Generate(context.Background(), genReq())
			if !errors.Is(err, domain.ErrValidation) || domain.ReadingFailureCode(err) != "invalid_output" || domain.PreparationOutcome(err) != domain.ListeningOutcomeFailed {
				t.Fatalf("err = %v", err)
			}
		})
	}
}
