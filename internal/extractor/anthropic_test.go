package extractor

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

const anthropicTestKey = "sk-ant-extractor-secret"

func anthropicBody(input string) string {
	return `{"type":"message","content":[{"type":"tool_use","id":"toolu_1","name":"record_knowledge_units","input":` + input +
		`}],"stop_reason":"tool_use","usage":{"input_tokens":1100,"output_tokens":260}}`
}

type sink struct {
	mu sync.Mutex
	l  []string
}

func (s *sink) logf(f string, a ...any) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.l = append(s.l, fmt.Sprintf(f, a...))
}

func (s *sink) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return strings.Join(s.l, "\n")
}

func newAnthropicExtractor(t *testing.T, h http.HandlerFunc) (*Anthropic, *sink) {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	s := &sink{}
	return NewAnthropic(anthropic.Config{APIKey: anthropicTestKey, Model: "claude-test", BaseURL: srv.URL, HTTPClient: srv.Client(), Logf: s.logf}), s
}

const twoUnits = `{"units":[
 {"kind":"vocabulary","canonical":"flaque — meaning","statement":"\"flaque\" means a puddle.","statement_zh":"单词 \"flaque \" 的意思是水坑。","example":null,"confidence":0.92},
 {"kind":"grammar","canonical":"depuis + durée","statement":"Use \"depuis\" for an ongoing duration.","statement_zh":"用 \"depuis\" 表示持续到现在的时间。","example":"J'habite ici depuis deux ans.","confidence":0.8}]}`

func TestAnthropicExtractor_ParsesAndNormalizes(t *testing.T) {
	var req map[string]any
	ex, s := newAnthropicExtractor(t, func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(b, &req)
		_, _ = io.WriteString(w, anthropicBody(twoUnits))
	})
	res, err := ex.Extract(context.Background(), testSource())
	if err != nil {
		t.Fatalf("Extract: %v", err)
	}
	if len(res.Units) != 2 {
		t.Fatalf("units = %d", len(res.Units))
	}
	u := res.Units[0]
	if u.Canonical != "flaque" {
		t.Errorf("canonical = %q, want flaque", u.Canonical)
	}
	if got := *u.Statements.ZH; got != `单词 "flaque" 的意思是水坑。` {
		t.Errorf("statement_zh = %q", got)
	}
	if u.Example != nil {
		t.Errorf("null example must stay nil")
	}
	if res.Units[1].Canonical != "depuis + durée" || *res.Units[1].Example != "J'habite ici depuis deux ans." {
		t.Errorf("second unit = %+v", res.Units[1])
	}
	if !strings.HasPrefix(req["system"].(string), developerInstruction) {
		t.Fatal("system prompt must start with the shared instruction")
	}
	schema := req["tools"].([]any)[0].(map[string]any)["input_schema"].(map[string]any)
	unit := schema["properties"].(map[string]any)["units"].(map[string]any)["items"].(map[string]any)
	exSchema := unit["properties"].(map[string]any)["example"].(map[string]any)
	if exSchema["anyOf"] == nil || exSchema["type"] != nil {
		t.Fatalf("nullable example must be anyOf in a strict schema: %v", exSchema)
	}
	if !strings.Contains(s.String(), "contract=knowledge_extraction_v2 input_tokens=1100 output_tokens=260") {
		t.Fatalf("usage: %s", s)
	}
}

func TestAnthropicExtractor_ZeroUnitsIsValid(t *testing.T) {
	ex, _ := newAnthropicExtractor(t, func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, anthropicBody(`{"units":[]}`)) })
	res, err := ex.Extract(context.Background(), testSource())
	if err != nil || len(res.Units) != 0 {
		t.Fatalf("res=%+v err=%v", res, err)
	}
}

// R6-EXT-007.
func TestAnthropicExtractor_ProvenanceName(t *testing.T) {
	ex := NewAnthropic(anthropic.Config{APIKey: "k", Model: "claude-x-1"})
	if got := ex.Name(); got != "anthropic:claude-x-1:knowledge_extraction_v2" {
		t.Fatalf("Name() = %q", got)
	}
}

// R6-EXT-006/008: the strict contract, applied to both providers.
var contractViolations = map[string]string{
	"extra top-level key": `{"units":[],"notes":"x"}`,
	"missing units":       `{}`,
	"extra unit key":      `{"units":[{"kind":"grammar","canonical":"c","statement":"s","statement_zh":"中","example":null,"confidence":0.5,"source":"x"}]}`,
	"missing confidence":  `{"units":[{"kind":"grammar","canonical":"c","statement":"s","statement_zh":"中","example":null}]}`,
	"missing example":     `{"units":[{"kind":"grammar","canonical":"c","statement":"s","statement_zh":"中","confidence":0.5}]}`,
	"null kind":           `{"units":[{"kind":null,"canonical":"c","statement":"s","statement_zh":"中","example":null,"confidence":0.5}]}`,
	"blank zh":            `{"units":[{"kind":"grammar","canonical":"c","statement":"s","statement_zh":" ","example":null,"confidence":0.5}]}`,
	"bad kind":            `{"units":[{"kind":"poetry","canonical":"c","statement":"s","statement_zh":"中","example":null,"confidence":0.5}]}`,
	"unit not an object":  `{"units":["grammar"]}`,
}

func TestAnthropicExtractor_RejectsContractViolations(t *testing.T) {
	for name, input := range contractViolations {
		t.Run(name, func(t *testing.T) {
			ex, _ := newAnthropicExtractor(t, func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, anthropicBody(input)) })
			_, err := ex.Extract(context.Background(), testSource())
			if !errors.Is(err, domain.ErrValidation) || llm.ReasonOf(err) != llm.ReasonInvalidOutput {
				t.Fatalf("err = %v", err)
			}
		})
	}
}

func TestOpenAIExtractor_StrictStructuredOutput(t *testing.T) {
	for name, inner := range contractViolations {
		t.Run(name, func(t *testing.T) {
			_, ex := newTestServer(t, func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, rawResponseBody(t, inner)) })
			_, err := ex.Extract(context.Background(), testSource())
			if !errors.Is(err, domain.ErrValidation) || llm.ReasonOf(err) != llm.ReasonInvalidOutput {
				t.Fatalf("err = %v", err)
			}
		})
	}
}

func TestAnthropicExtractor_StatusesClassified(t *testing.T) {
	for status, want := range map[int]llm.Reason{401: llm.ReasonAuthFailed, 429: llm.ReasonRateLimited, 404: llm.ReasonModelUnavailable, 500: llm.ReasonUnavailable} {
		ex, s := newAnthropicExtractor(t, func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(status)
			_, _ = io.WriteString(w, `{"error":{"type":"x","message":"`+anthropicTestKey+`"}}`)
		})
		_, err := ex.Extract(context.Background(), testSource())
		if llm.ReasonOf(err) != want || strings.Contains(err.Error(), anthropicTestKey) || strings.Contains(s.String(), anthropicTestKey) {
			t.Fatalf("%d: err=%v log=%s", status, err, s)
		}
	}
}

func TestOpenAIExtractor_StatusReasonAndUsage(t *testing.T) {
	s := &sink{}
	_, ex := newTestServer(t, func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusTooManyRequests) })
	ex.WithLogger(s.logf)
	_, err := ex.Extract(context.Background(), testSource())
	if llm.ReasonOf(err) != llm.ReasonRateLimited || !strings.Contains(s.String(), "status=429 reason=provider_rate_limited") {
		t.Fatalf("err=%v log=%s", err, s)
	}

	s2 := &sink{}
	_, ex2 := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.Unmarshal([]byte(rawResponseBody(t, `{"units":[]}`)), &body)
		body["usage"] = map[string]any{"input_tokens": 1500, "output_tokens": 30}
		_ = json.NewEncoder(w).Encode(body)
	})
	ex2.WithLogger(s2.logf)
	if _, err := ex2.Extract(context.Background(), testSource()); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(s2.String(), "contract=knowledge_extraction_v2 input_tokens=1500 output_tokens=30") {
		t.Fatalf("usage: %s", s2)
	}
}

func TestFactory_SelectsAnthropicExtractor(t *testing.T) {
	ex, err := New(config.ExtractorConfig{Provider: config.ExtractorAnthropic, Anthropic: config.AnthropicConfig{APIKey: "k", Model: "claude-z", BaseURL: "https://api.anthropic.com"}})
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := ex.(*Anthropic); !ok || ex.Name() != "anthropic:claude-z:knowledge_extraction_v2" {
		t.Fatalf("got %T", ex)
	}
}
