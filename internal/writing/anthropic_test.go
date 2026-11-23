package writing_test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"french-learning-app/internal/config"
	"french-learning-app/internal/domain"
	"french-learning-app/internal/llm"
	"french-learning-app/internal/llm/anthropic"
	"french-learning-app/internal/llm/anthropic/anthropicfake"
	"french-learning-app/internal/writing"
)

// R6-EXT-063: the Anthropic writing generator keeps the Exam Writing v1
// contract (fake provider: anthropicfake).

func anthropicGen(f *anthropicfake.Messages, timeout time.Duration) *writing.Anthropic {
	return writing.NewAnthropic(anthropic.Config{APIKey: key, Model: "claude-test", BaseURL: f.URL(), Timeout: timeout, Logf: func(string, ...any) {}})
}

func TestAnthropic_SameFeedbackAndGroundingAsOpenAI(t *testing.T) {
	draft, output := fixture(t)
	f := anthropicfake.New(t, key, "record_writing_feedback", output)
	gen := anthropicGen(f, time.Second)
	got, err := gen.Generate(context.Background(), input(draft))
	if err != nil {
		t.Fatal(err)
	}
	if gen.Name() != "anthropic:claude-test:writing_feedback_v1" || len(got.Corrections) < 4 || got.Corrections[0].Grounding != domain.WritingLocated ||
		got.Corrections[2].Grounding != domain.WritingAmbiguous || got.Corrections[3].Grounding != domain.WritingNotFound {
		t.Fatalf("feedback = %+v", got.Corrections)
	}
	var req struct {
		System string `json:"system"`
		Tools  []struct {
			Name   string `json:"name"`
			Strict bool   `json:"strict"`
		} `json:"tools"`
		Messages []struct {
			Content string `json:"content"`
		} `json:"messages"`
	}
	if err := json.Unmarshal([]byte(f.Bodies()[0]), &req); err != nil {
		t.Fatal(err)
	}
	if len(req.Tools) != 1 || req.Tools[0].Name != "record_writing_feedback" || !req.Tools[0].Strict ||
		strings.Contains(req.System, "Je suis arrivé") || !strings.Contains(req.Messages[0].Content, "Je suis arrivé vers 20 heures") ||
		!strings.Contains(req.Messages[0].Content, `"word_count"`) || strings.Contains(f.Bodies()[0], key) {
		t.Fatalf("request: %s", f.Bodies()[0])
	}
}

func TestAnthropic_RefusesClaimedLocationsScoresAndLostAnswers(t *testing.T) {
	draft, output := fixture(t)
	cases := map[string]struct {
		input string
		mode  string
		want  error
		not   error
	}{
		"claimed grounding": {strings.Replace(output, `"category": "grammar",`, `"category": "grammar", "grounding": "located", "start": 3,`, 1), anthropicfake.ModeOK, domain.ErrValidation, domain.ErrOutcomeUnknown},
		"a score":           {strings.Replace(output, `"rating": "partly_met",`, `"rating": "partly_met", "score": 14,`, 1), anthropicfake.ModeOK, domain.ErrValidation, domain.ErrOutcomeUnknown},
		"no tool call":      {output, anthropicfake.ModeText, domain.ErrValidation, domain.ErrProviderUnavailable},
		"server error":      {output, anthropicfake.ModeStatus, domain.ErrProviderUnavailable, domain.ErrOutcomeUnknown},
		"dropped":           {output, anthropicfake.ModeDrop, domain.ErrOutcomeUnknown, domain.ErrValidation},
		"timeout":           {output, anthropicfake.ModeHang, domain.ErrProviderTimeout, domain.ErrValidation},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			f := anthropicfake.New(t, key, "record_writing_feedback", c.input)
			f.Set(c.mode, 500, 2*time.Second)
			_, err := anthropicGen(f, 300*time.Millisecond).Generate(context.Background(), input(draft))
			if !errors.Is(err, c.want) || errors.Is(err, c.not) {
				t.Fatalf("err = %v, want %v and not %v", err, c.want, c.not)
			}
			if strings.Contains(err.Error(), key) || strings.Contains(err.Error(), "Sophie") || strings.Contains(err.Error(), "fake failure") {
				t.Fatalf("error leaks: %v", err)
			}
			// The stored failure code and attempt outcome match the OpenAI generator's.
			wantCode := map[string]string{"claimed grounding": "invalid_output", "a score": "invalid_output", "no tool call": "invalid_output",
				"server error": "provider_unavailable", "dropped": "provider_unavailable", "timeout": "provider_timeout"}[name]
			if got := domain.WritingFailureCode(err); got != wantCode {
				t.Fatalf("failure code %s, want %s", got, wantCode)
			}
			wantOutcome := map[bool]string{true: domain.ListeningOutcomeUnknown, false: domain.ListeningOutcomeFailed}[name == "dropped" || name == "timeout"]
			if got := domain.PreparationOutcome(err); got != wantOutcome {
				t.Fatalf("outcome %s, want %s", got, wantOutcome)
			}
		})
	}
	f := anthropicfake.New(t, "another-key", "record_writing_feedback", output)
	_, err := anthropicGen(f, time.Second).Generate(context.Background(), input(draft))
	if llm.ReasonOf(err) != llm.ReasonAuthFailed {
		t.Fatalf("401: %v", err)
	}
}

func TestFactory_WritingProviders(t *testing.T) {
	if g, err := writing.New(config.WritingConfig{Provider: config.WritingDisabled}); g != nil || err != nil {
		t.Fatalf("disabled: %v %v", g, err)
	}
	g, err := writing.New(config.WritingConfig{Provider: config.WritingOpenAI, OpenAIAPIKey: "k", OpenAIModel: "m", OpenAIBaseURL: "https://x"})
	if _, ok := g.(*writing.OpenAI); !ok || err != nil {
		t.Fatalf("openai: %T %v", g, err)
	}
	g, err = writing.New(config.WritingConfig{Provider: config.WritingAnthropic, Anthropic: config.AnthropicConfig{APIKey: "k", Model: "claude-z", BaseURL: "https://api.anthropic.com"}})
	if _, ok := g.(*writing.Anthropic); !ok || err != nil || g.Name() != "anthropic:claude-z:writing_feedback_v1" {
		t.Fatalf("anthropic: %T %v", g, err)
	}
	c := config.WritingConfig{Provider: config.WritingAnthropic, OpenAITimeout: 8 * time.Second, Anthropic: config.AnthropicConfig{Timeout: 45 * time.Second}}
	if c.ProviderTimeout() != 45*time.Second {
		t.Fatal("the feedback deadline must follow ANTHROPIC_TIMEOUT for anthropic")
	}
	c.Provider = config.WritingOpenAI
	if c.ProviderTimeout() != 8*time.Second {
		t.Fatal("openai keeps OPENAI_TIMEOUT")
	}
}
