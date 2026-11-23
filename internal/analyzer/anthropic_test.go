package analyzer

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

	"french-learning-app/internal/config"
	"french-learning-app/internal/domain"
	"french-learning-app/internal/llm"
	"french-learning-app/internal/llm/anthropic"
)

const anthropicTestKey = "sk-ant-analyzer-secret"

// anthropicBody wraps one tool input in a Messages API response.
func anthropicBody(input string) string {
	return `{"type":"message","content":[{"type":"tool_use","id":"toolu_1","name":"record_analysis","input":` + input +
		`}],"stop_reason":"tool_use","usage":{"input_tokens":900,"output_tokens":120}}`
}

type lines struct {
	mu sync.Mutex
	l  []string
}

func (s *lines) logf(f string, a ...any) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.l = append(s.l, fmt.Sprintf(f, a...))
}

func (s *lines) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return strings.Join(s.l, "\n")
}

func newAnthropicAnalyzer(t *testing.T, h http.HandlerFunc) (*Anthropic, *lines) {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	sink := &lines{}
	return NewAnthropic(anthropic.Config{APIKey: anthropicTestKey, Model: "claude-test", BaseURL: srv.URL, HTTPClient: srv.Client(), Logf: sink.logf}), sink
}

const validAnalysisInput = `{"category":"grammar","explanation":"Uses \"depuis\" with a duration.","explanation_zh":"使用 \"depuis\" 表示持续时间。","confidence":0.9,"uncertainty":""}`

func TestAnthropic_ParsesToolInputAndSendsContract(t *testing.T) {
	var req map[string]any
	an, sink := newAnthropicAnalyzer(t, func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(b, &req)
		_, _ = io.WriteString(w, anthropicBody(validAnalysisInput))
	})
	res, err := an.Analyze(context.Background(), testEntry())
	if err != nil {
		t.Fatalf("Analyze: %v", err)
	}
	if res.Category != "grammar" || res.Confidence != 0.9 || res.Explanations.ZH == nil || *res.Explanations.EN != res.Explanation {
		t.Fatalf("result = %+v", res)
	}
	// Same trusted instruction as OpenAI, untrusted payload only in the user turn.
	sys, _ := req["system"].(string)
	if !strings.HasPrefix(sys, developerInstruction) || !strings.Contains(sys, "record_analysis") {
		t.Fatal("system prompt must be the shared instruction plus the tool instruction")
	}
	if strings.Contains(sys, testEntry().OriginalInput) {
		t.Fatal("learner text leaked into the system prompt")
	}
	user := req["messages"].([]any)[0].(map[string]any)["content"].(string)
	if !strings.Contains(user, testEntry().OriginalInput) {
		t.Fatal("entry missing from user payload")
	}
	tool := req["tools"].([]any)[0].(map[string]any)
	schema := tool["input_schema"].(map[string]any)
	conf := schema["properties"].(map[string]any)["confidence"].(map[string]any)
	if conf["minimum"] != nil || conf["maximum"] != nil {
		t.Fatal("strict tool schema must not carry numeric bounds")
	}
	if schema["additionalProperties"] != false || len(schema["required"].([]any)) != 5 {
		t.Fatalf("schema = %v", schema)
	}
	if !strings.Contains(sink.String(), "contract=fr_l2_taxonomy_v1.explanation_en_zh_v1 input_tokens=900 output_tokens=120") {
		t.Fatalf("usage not logged: %s", sink)
	}
}

// R6-EXT-007: provenance has the same shape as OpenAI's.
func TestAnthropic_ProvenanceName(t *testing.T) {
	an := NewAnthropic(anthropic.Config{APIKey: "k", Model: "claude-x-1"})
	if got, want := an.Name(), "anthropic:claude-x-1:fr_l2_taxonomy_v1.explanation_en_zh_v1"; got != want {
		t.Fatalf("Name() = %q, want %q", got, want)
	}
	oa := NewOpenAI("k", "gpt-x", "http://x", 0)
	if strings.TrimPrefix(an.Name(), "anthropic:claude-x-1:") != strings.TrimPrefix(oa.Name(), "openai:gpt-x:") {
		t.Fatal("both providers must name the same contract")
	}
}

// R6-EXT-006/008: the same strict contract for both providers.
func TestAnthropic_RejectsContractViolations(t *testing.T) {
	cases := map[string]string{
		"extra key":          `{"category":"grammar","explanation":"e","explanation_zh":"中","confidence":0.9,"uncertainty":"","note":"x"}`,
		"missing confidence": `{"category":"grammar","explanation":"e","explanation_zh":"中","uncertainty":""}`,
		"missing zh":         `{"category":"grammar","explanation":"e","confidence":0.9,"uncertainty":""}`,
		"null zh":            `{"category":"grammar","explanation":"e","explanation_zh":null,"confidence":0.9,"uncertainty":""}`,
		"blank zh":           `{"category":"grammar","explanation":"e","explanation_zh":"  ","confidence":0.9,"uncertainty":""}`,
		"category outside":   `{"category":"poetry","explanation":"e","explanation_zh":"中","confidence":0.9,"uncertainty":""}`,
		"confidence > 1":     `{"category":"grammar","explanation":"e","explanation_zh":"中","confidence":1.5,"uncertainty":""}`,
		"string confidence":  `{"category":"grammar","explanation":"e","explanation_zh":"中","confidence":"0.9","uncertainty":""}`,
	}
	for name, input := range cases {
		t.Run(name, func(t *testing.T) {
			an, _ := newAnthropicAnalyzer(t, func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, anthropicBody(input)) })
			_, err := an.Analyze(context.Background(), testEntry())
			if !errors.Is(err, domain.ErrValidation) || llm.ReasonOf(err) != llm.ReasonInvalidOutput {
				t.Fatalf("err = %v, want invalid_output validation error", err)
			}
		})
	}
}

func TestAnthropic_ProviderFailuresAreClassifiedAndSecretFree(t *testing.T) {
	an, sink := newAnthropicAnalyzer(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = io.WriteString(w, `{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key `+anthropicTestKey+`"}}`)
	})
	_, err := an.Analyze(context.Background(), testEntry())
	if llm.ReasonOf(err) != llm.ReasonAuthFailed || !errors.Is(err, domain.ErrProviderUnavailable) {
		t.Fatalf("err = %v", err)
	}
	if strings.Contains(err.Error(), anthropicTestKey) || strings.Contains(sink.String(), anthropicTestKey) {
		t.Fatal("key leaked")
	}
}

func TestFactory_SelectsAnthropic(t *testing.T) {
	a, err := New(config.AIConfig{Provider: config.ProviderAnthropic, Anthropic: config.AnthropicConfig{APIKey: "k", Model: "claude-y", BaseURL: "https://api.anthropic.com"}})
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := a.(*Anthropic); !ok || a.Name() != "anthropic:claude-y:"+promptVersion {
		t.Fatalf("got %T %s", a, a.Name())
	}
}

// R6-EXT-006 on the OpenAI path: extra and missing keys are no longer dropped
// or zero-filled.
func TestOpenAI_StrictStructuredOutput(t *testing.T) {
	cases := map[string]string{
		"extra key":          `{"category":"grammar","explanation":"e","explanation_zh":"中","confidence":0.9,"uncertainty":"","debug":"x"}`,
		"missing confidence": `{"category":"grammar","explanation":"e","explanation_zh":"中","uncertainty":""}`,
		"missing category":   `{"explanation":"e","explanation_zh":"中","confidence":0.9,"uncertainty":""}`,
	}
	for name, inner := range cases {
		t.Run(name, func(t *testing.T) {
			_, an := newTestServer(t, func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, rawResponseBody(t, inner)) })
			_, err := an.Analyze(context.Background(), testEntry())
			if !errors.Is(err, domain.ErrValidation) || llm.ReasonOf(err) != llm.ReasonInvalidOutput {
				t.Fatalf("err = %v", err)
			}
		})
	}
}

// R6-EXT-046/047 on the OpenAI path: status classified, usage logged.
func TestOpenAI_StatusReasonAndUsage(t *testing.T) {
	sink := &lines{}
	_, an := newTestServer(t, func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNotFound) })
	an.WithLogger(sink.logf)
	_, err := an.Analyze(context.Background(), testEntry())
	if llm.ReasonOf(err) != llm.ReasonModelUnavailable || !errors.Is(err, domain.ErrProviderUnavailable) {
		t.Fatalf("err = %v", err)
	}
	if !strings.Contains(sink.String(), "status=404 reason=provider_model_unavailable") {
		t.Fatalf("log: %s", sink)
	}

	sink2 := &lines{}
	_, an2 := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.Unmarshal([]byte(okResponseBody(t, analysisPayload{Category: "grammar", Explanation: "e", Confidence: 0.5})), &body)
		body["usage"] = map[string]any{"input_tokens": 410, "output_tokens": 77, "total_tokens": 487}
		_ = json.NewEncoder(w).Encode(body)
	})
	an2.WithLogger(sink2.logf)
	if _, err := an2.Analyze(context.Background(), testEntry()); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(sink2.String(), `provider=openai model="gpt-test" contract=fr_l2_taxonomy_v1.explanation_en_zh_v1 input_tokens=410 output_tokens=77`) {
		t.Fatalf("usage: %s", sink2)
	}
}
