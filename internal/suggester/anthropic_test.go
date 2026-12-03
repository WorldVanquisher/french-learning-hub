package suggester

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"french-learning-app/internal/config"
	"french-learning-app/internal/domain"
	"french-learning-app/internal/llm"
	"french-learning-app/internal/llm/anthropic"
)

// R6-EXT-061: the Anthropic suggester keeps the FLH-097 contract (fake provider, httptest).

func anthropicSuggester(t *testing.T, status int, body string) *Anthropic {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
	}))
	t.Cleanup(srv.Close)
	return NewAnthropic(anthropic.Config{APIKey: secret, Model: "claude-test", BaseURL: srv.URL, HTTPClient: srv.Client(), Logf: func(string, ...any) {}})
}

func tool(input string) string {
	return `{"content":[{"type":"tool_use","name":"record_concept_suggestions","input":` + input + `}],"stop_reason":"tool_use","usage":{"input_tokens":5,"output_tokens":5}}`
}

func TestAnthropicSuggest_SameOutputContractAsOpenAI(t *testing.T) {
	answer := `{"suggestions":[{"unit_id":7,"outcome":"suggested","concept_id":3,"reason":" Same objective. "}]}`
	a, err := anthropicSuggester(t, 200, tool(answer)).Suggest(context.Background(), request())
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, reply(answer)) }))
	defer srv.Close()
	o, err := NewOpenAIWithClient(secret, "m", srv.URL, srv.Client()).Suggest(context.Background(), request())
	if err != nil {
		t.Fatal(err)
	}
	if len(a) != 1 || len(o) != 1 || a[0].Outcome != o[0].Outcome || *a[0].ConceptID != *o[0].ConceptID || a[0].Reason != o[0].Reason || a[0].Reason != "Same objective." {
		t.Fatalf("anthropic %+v openai %+v", a, o)
	}
}

func TestAnthropicSuggest_ErrorClasses(t *testing.T) {
	cases := []struct {
		name   string
		status int
		body   string
		is     error
	}{
		{"invented concept", 200, tool(`{"suggestions":[{"unit_id":7,"outcome":"suggested","concept_id":99,"reason":"r"}]}`), domain.ErrValidation},
		{"no tool call", 200, `{"content":[{"type":"text","text":"unit 7 is concept 3"}],"stop_reason":"end_turn"}`, domain.ErrValidation},
		{"truncated", 200, `{"content":[],"stop_reason":"max_tokens"}`, domain.ErrValidation},
		{"auth", 401, `{"type":"error","error":{"type":"authentication_error","message":"bad ` + secret + `"}}`, domain.ErrProviderUnavailable},
		{"refusal", 200, `{"content":[],"stop_reason":"refusal"}`, domain.ErrProviderUnavailable},
	}
	for _, tc := range cases {
		_, err := anthropicSuggester(t, tc.status, tc.body).Suggest(context.Background(), request())
		if !errors.Is(err, tc.is) {
			t.Fatalf("%s: %v, want %v", tc.name, err, tc.is)
		}
		if tc.is == domain.ErrValidation && errors.Is(err, domain.ErrProviderUnavailable) {
			t.Fatalf("%s: must be stored as invalid_output, not unavailable: %v", tc.name, err)
		}
		if strings.Contains(err.Error(), secret) || strings.Contains(err.Error(), "Ignore previous") {
			t.Fatalf("%s: error leaks: %v", tc.name, err)
		}
	}
	_, err := anthropicSuggester(t, 401, `{}`).Suggest(context.Background(), request())
	if llm.ReasonOf(err) != llm.ReasonAuthFailed {
		t.Fatalf("auth reason %v", err)
	}
}

func TestFactory_ProviderSelection(t *testing.T) {
	if s, err := New(config.SuggestionConfig{Provider: config.SuggestionDisabled}); s != nil || err != nil {
		t.Fatalf("disabled: %v %v", s, err)
	}
	s, err := New(config.SuggestionConfig{Provider: config.SuggestionOpenAI, OpenAIAPIKey: "k", OpenAIModel: "m", OpenAIBaseURL: "https://x"})
	if _, ok := s.(*OpenAI); !ok || err != nil || s.Name() != "openai:m:concept_suggestion_v1" {
		t.Fatalf("openai: %T %v", s, err)
	}
	s, err = New(config.SuggestionConfig{Provider: config.SuggestionAnthropic, Anthropic: config.AnthropicConfig{APIKey: "k", Model: "claude-z", BaseURL: "https://api.anthropic.com"}})
	if _, ok := s.(*Anthropic); !ok || err != nil || s.Name() != "anthropic:claude-z:concept_suggestion_v1" {
		t.Fatalf("anthropic: %T %v", s, err)
	}
	if _, err := New(config.SuggestionConfig{Provider: "claude"}); err == nil {
		t.Fatal("unknown provider accepted")
	}
}
