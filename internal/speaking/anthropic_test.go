package speaking_test

// SPEAKING_PROVIDER=anthropic: the Anthropic feedback generator keeps the
// Speaking v1 contract of the OpenAI one (fake providers only: anthropicfake
// and httptest on loopback).

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"french-learning-app/internal/application"
	"french-learning-app/internal/config"
	"french-learning-app/internal/domain"
	"french-learning-app/internal/llm"
	"french-learning-app/internal/llm/anthropic"
	"french-learning-app/internal/llm/anthropic/anthropicfake"
	"french-learning-app/internal/speaking"
	"french-learning-app/internal/storage/sqlite"
)

const (
	antKey  = "sk-ant-speaking-adapter-secret"
	antTool = "record_speaking_feedback"
)

func anthropicGen(url string, timeout time.Duration) *speaking.Anthropic {
	return speaking.NewAnthropic(anthropic.Config{APIKey: antKey, Model: "claude-test", BaseURL: url, Timeout: timeout, Logf: func(string, ...any) {}})
}

func feedbackInput(t *testing.T) domain.SpeakingFeedbackInput {
	return domain.SpeakingFeedbackInput{Title: "Répondre", Situation: "Léa vous invite.", Requirements: []string{"Remerciez-la."},
		SecondsMin: 30, SecondsMax: 90, DurationMS: 41_400, Transcript: example(t), WordCount: 70}
}

// edited returns the fixture with one replacement, failing when it did not apply.
func edited(t *testing.T, old, replacement string) string {
	t.Helper()
	out := strings.Replace(fixture(t), old, replacement, 1)
	if out == fixture(t) {
		t.Fatalf("edit %q did not apply", old)
	}
	return out
}

// openAIExchange runs the OpenAI generator once against a stand-in and returns
// the trusted instruction, the user payload it sent and the feedback it decoded.
func openAIExchange(t *testing.T, in domain.SpeakingFeedbackInput) (string, string, domain.SpeakingFeedbackContent) {
	t.Helper()
	var req struct {
		Input []struct {
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
		} `json:"input"`
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &req)
		body, _ := json.Marshal(map[string]any{"status": "completed", "output": []any{map[string]any{"type": "message",
			"content": []any{map[string]any{"type": "output_text", "text": fixture(t)}}}}})
		_, _ = w.Write(body)
	}))
	t.Cleanup(srv.Close)
	c, err := speaking.NewOpenAI(key, "gpt-test", srv.URL, time.Second).Generate(context.Background(), in)
	if err != nil {
		t.Fatal(err)
	}
	return req.Input[0].Content[0].Text, req.Input[1].Content[0].Text, c
}

func TestAnthropic_SameInstructionPayloadAndFeedbackAsOpenAI(t *testing.T) {
	withoutDuration := feedbackInput(t)
	withoutDuration.DurationMS = 0 // a typed take
	for name, in := range map[string]domain.SpeakingFeedbackInput{"recorded": feedbackInput(t), "typed": withoutDuration} {
		t.Run(name, func(t *testing.T) {
			system, user, want := openAIExchange(t, in)
			f := anthropicfake.New(t, antKey, antTool, fixture(t))
			gen := anthropicGen(f.URL(), time.Second)
			got, err := gen.Generate(context.Background(), in)
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("feedback differs from the OpenAI generator's:\n%+v\n%+v", got, want)
			}
			if got.Improvements[0].Grounding != domain.WritingLocated || got.Improvements[2].Grounding != domain.WritingAmbiguous || got.Improvements[3].Grounding != domain.WritingNotFound {
				t.Fatalf("server grounding = %+v", got.Improvements)
			}
			if gen.Name() != "anthropic:claude-test:speaking_feedback_v1" {
				t.Fatalf("name = %s", gen.Name())
			}
			if f.Calls() != 1 {
				t.Fatalf("calls = %d", f.Calls())
			}
			var req struct {
				Model  string `json:"model"`
				System string `json:"system"`
				Tools  []struct {
					Name        string         `json:"name"`
					Strict      bool           `json:"strict"`
					InputSchema map[string]any `json:"input_schema"`
				} `json:"tools"`
				Messages []struct {
					Role    string `json:"role"`
					Content string `json:"content"`
				} `json:"messages"`
			}
			if err := json.Unmarshal([]byte(f.Bodies()[0]), &req); err != nil {
				t.Fatal(err)
			}
			if !strings.HasPrefix(req.System, system) || !strings.Contains(strings.TrimPrefix(req.System, system), "calling the "+antTool+" tool exactly once") {
				t.Fatalf("system = %q", req.System)
			}
			if len(req.Messages) != 1 || req.Messages[0].Role != "user" || req.Messages[0].Content != user {
				t.Fatalf("user payload differs:\n%+v\n%s", req.Messages, user)
			}
			if strings.Contains(req.System, "Léa") || strings.Contains(req.System, in.Transcript) {
				t.Fatal("learner or task text reached the trusted instruction")
			}
			wantSchema, _ := json.Marshal(anthropic.StrictSchema(speaking.OutputSchema()))
			gotSchema, _ := json.Marshal(req.Tools[0].InputSchema)
			if req.Model != "claude-test" || len(req.Tools) != 1 || req.Tools[0].Name != antTool || !req.Tools[0].Strict || string(gotSchema) != string(wantSchema) {
				t.Fatalf("tools = %s", f.Bodies()[0])
			}
			for _, forbidden := range []string{"grounding", "start", "score", "pronunciation", "spelling"} {
				if strings.Contains(string(gotSchema), `"`+forbidden+`"`) {
					t.Errorf("schema offers %q", forbidden)
				}
			}
			if strings.Contains(f.Bodies()[0], antKey) {
				t.Fatal("the key is in the request body")
			}
		})
	}
}

// The factory passes every ANTHROPIC_* setting on, the workspace header included.
func TestFactory_SpeakingFeedbackProviders(t *testing.T) {
	var mu sync.Mutex
	var header http.Header
	var path string
	var body []byte
	f := anthropicfake.New(t, antKey, antTool, fixture(t))
	front := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		mu.Lock()
		header, path, body = r.Header.Clone(), r.URL.Path, raw
		mu.Unlock()
		r.Body = io.NopCloser(strings.NewReader(string(raw)))
		f.Server.Config.Handler.ServeHTTP(w, r)
	}))
	t.Cleanup(front.Close)
	tr, gen, err := speaking.New(config.SpeakingConfig{Feedback: config.SpeakingAnthropic, Transcription: config.SpeakingDisabled,
		Anthropic: config.AnthropicConfig{APIKey: antKey, Model: "claude-z", BaseURL: front.URL, WorkspaceID: "wrkspc_test", Effort: "low", Timeout: 2 * time.Second}})
	if err != nil || tr != nil {
		t.Fatalf("new: %v %v", tr, err)
	}
	if _, ok := gen.(*speaking.Anthropic); !ok || gen.Name() != "anthropic:claude-z:speaking_feedback_v1" {
		t.Fatalf("generator %T", gen)
	}
	if _, err := gen.Generate(context.Background(), feedbackInput(t)); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	if path != "/v1/messages" || header.Get("x-api-key") != antKey || header.Get("anthropic-workspace-id") != "wrkspc_test" ||
		header.Get("anthropic-version") != anthropic.APIVersion || header.Get("Authorization") != "" || !strings.Contains(string(body), `"effort":"low"`) {
		t.Fatalf("path %q header %v body %s", path, header, body)
	}
	// Transcription has no Anthropic provider, even when feedback uses it.
	_, _, err = speaking.New(config.SpeakingConfig{Feedback: config.SpeakingDisabled, Transcription: config.SpeakingAnthropic,
		Anthropic: config.AnthropicConfig{APIKey: antKey, Model: "claude-z", BaseURL: front.URL}})
	if err == nil || !strings.Contains(err.Error(), "unsupported speaking transcription provider") || strings.Contains(err.Error(), antKey) {
		t.Fatalf("anthropic transcription: %v", err)
	}
}

// answer serves one fixed 200 Messages API body.
func answer(t *testing.T, stopReason string, content ...any) string {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		body, _ := json.Marshal(map[string]any{"type": "message", "stop_reason": stopReason, "content": content})
		_, _ = w.Write(body)
	}))
	t.Cleanup(srv.Close)
	return srv.URL
}

func toolUse(name, input string) map[string]any {
	return map[string]any{"type": "tool_use", "id": "toolu_1", "name": name, "input": json.RawMessage(input)}
}

type failure struct {
	code    string // the stored failure code
	outcome string // the stored request outcome
	reason  llm.Reason
}

func checkFailure(t *testing.T, err error, want failure) {
	t.Helper()
	if err == nil {
		t.Fatal("the answer was accepted")
	}
	wantValidation := want.code == "invalid_output"
	wantTimeout := want.code == "provider_timeout"
	if errors.Is(err, domain.ErrValidation) != wantValidation || errors.Is(err, domain.ErrProviderTimeout) != wantTimeout ||
		errors.Is(err, domain.ErrProviderUnavailable) != (want.code == "provider_unavailable") {
		t.Fatalf("err = %v, want code %s", err, want.code)
	}
	if got := domain.SpeakingFailureCode(err); got != want.code {
		t.Fatalf("failure code %s, want %s (%v)", got, want.code, err)
	}
	if got := domain.PreparationOutcome(err); got != want.outcome {
		t.Fatalf("outcome %s, want %s (%v)", got, want.outcome, err)
	}
	if want.reason != "" && llm.ReasonOf(err) != want.reason {
		t.Fatalf("reason %s, want %s (%v)", llm.ReasonOf(err), want.reason, err)
	}
	for _, secret := range []string{antKey, "pique-nique", "midi et demi", "fake failure", "Léa", "http://"} {
		if strings.Contains(err.Error(), secret) {
			t.Fatalf("error leaks %q: %v", secret, err)
		}
	}
}

func TestAnthropic_RefusesWhatTheTranscriptCannotSupport(t *testing.T) {
	refused := failure{code: "invalid_output", outcome: domain.ListeningOutcomeFailed}
	for name, edit := range map[string][2]string{
		"pronunciation (en)":     {`"comment_en": "The message is short`, `"comment_en": "Your pronunciation is clear and the message is short`},
		"pronunciation (zh)":     {`"comment_zh": "留言简短`, `"comment_zh": "你的发音很清楚，留言简短`},
		"pronunciation category": {`"category": "grammar",`, `"category": "pronunciation",`},
		"a score in a comment":   {`"comment_en": "The message is short`, `"comment_en": "I would score this 14. The message is short`},
		"a score field":          {`"rating": "partly_met",`, `"rating": "partly_met", "score": 14,`},
		"claimed grounding":      {`"category": "grammar",`, `"category": "grammar", "grounding": "located", "start": 3,`},
		"extra top-level field":  {`"improvements": [`, `"level": "B2", "improvements": [`},
		"missing clarity":        {`"clarity": {`, `"task_fulfilment_again": {`},
		"unknown rating":         {`"rating": "partly_met",`, `"rating": "mostly",`},
	} {
		t.Run(name, func(t *testing.T) {
			f := anthropicfake.New(t, antKey, antTool, edited(t, edit[0], edit[1]))
			_, err := anthropicGen(f.URL(), time.Second).Generate(context.Background(), feedbackInput(t))
			checkFailure(t, err, refused)
		})
	}
}

func TestAnthropic_UnusableAnswersAndLostRequestsAreClassified(t *testing.T) {
	invalid := failure{code: "invalid_output", outcome: domain.ListeningOutcomeFailed, reason: llm.ReasonInvalidOutput}
	generate := func(t *testing.T, url string) error {
		t.Helper()
		_, err := anthropicGen(url, 300*time.Millisecond).Generate(context.Background(), feedbackInput(t))
		return err
	}
	for name, c := range map[string]struct {
		stop    string
		content []any
		want    failure
	}{
		"truncated":       {"max_tokens", []any{toolUse(antTool, fixture(t))}, invalid},
		"context window":  {"model_context_window_exceeded", []any{}, invalid},
		"two tool calls":  {"tool_use", []any{toolUse(antTool, fixture(t)), toolUse(antTool, fixture(t))}, invalid},
		"another tool":    {"tool_use", []any{toolUse("record_writing_feedback", fixture(t))}, invalid},
		"input not shape": {"tool_use", []any{toolUse(antTool, `["no"]`)}, failure{code: "invalid_output", outcome: domain.ListeningOutcomeFailed}},
		"model refusal":   {"refusal", []any{}, failure{code: "provider_unavailable", outcome: domain.ListeningOutcomeFailed, reason: llm.ReasonRefused}},
	} {
		t.Run(name, func(t *testing.T) {
			checkFailure(t, generate(t, answer(t, c.stop, c.content...)), c.want)
		})
	}
	for name, c := range map[string]struct {
		mode   string
		status int
		want   failure
	}{
		"no tool call": {anthropicfake.ModeText, 0, invalid},
		"server error": {anthropicfake.ModeStatus, 500, failure{code: "provider_unavailable", outcome: domain.ListeningOutcomeFailed, reason: llm.ReasonUnavailable}},
		"dropped":      {anthropicfake.ModeDrop, 0, failure{code: "provider_unavailable", outcome: domain.ListeningOutcomeUnknown, reason: llm.ReasonUnavailable}},
		"timeout":      {anthropicfake.ModeHang, 0, failure{code: "provider_timeout", outcome: domain.ListeningOutcomeUnknown, reason: llm.ReasonTimeout}},
	} {
		t.Run(name, func(t *testing.T) {
			f := anthropicfake.New(t, antKey, antTool, fixture(t))
			f.Set(c.mode, c.status, 2*time.Second)
			err := generate(t, f.URL())
			checkFailure(t, err, c.want)
			if errors.Is(err, domain.ErrOutcomeUnknown) != (name == "dropped") {
				t.Fatalf("outcome-unknown mark: %v", err)
			}
			if f.Calls() != 1 {
				t.Fatalf("calls = %d, want exactly one (no retry)", f.Calls())
			}
		})
	}
	t.Run("wrong key", func(t *testing.T) {
		f := anthropicfake.New(t, "another-key", antTool, fixture(t))
		checkFailure(t, generate(t, f.URL()), failure{code: "provider_unavailable", outcome: domain.ListeningOutcomeFailed, reason: llm.ReasonAuthFailed})
	})
	t.Run("never sent", func(t *testing.T) {
		dead := httptest.NewServer(http.NotFoundHandler())
		url := dead.URL
		dead.Close()
		err := generate(t, url)
		checkFailure(t, err, failure{code: "provider_unavailable", outcome: domain.ListeningOutcomeFailed, reason: llm.ReasonUnavailable})
	})
}

// From the environment to the stored report: config.Load, speaking.New, the
// service and SQLite. A report is stored with its provenance; refused and lost
// answers are stored as what they were.
func TestAnthropic_FromTheEnvironmentToTheStoredReport(t *testing.T) {
	for name, c := range map[string]struct {
		edit    [2]string
		mode    string
		failure string
		outcome string
	}{
		"stored":        {mode: anthropicfake.ModeOK, outcome: domain.ListeningOutcomeCompleted},
		"pronunciation": {edit: [2]string{`"comment_en": "The message is short`, `"comment_en": "Your intonation is good. The message is short`}, mode: anthropicfake.ModeOK, failure: "invalid_output", outcome: domain.ListeningOutcomeFailed},
		"dropped":       {mode: anthropicfake.ModeDrop, failure: "provider_unavailable", outcome: domain.ListeningOutcomeUnknown},
		"timeout":       {mode: anthropicfake.ModeHang, failure: "provider_timeout", outcome: domain.ListeningOutcomeUnknown},
	} {
		t.Run(name, func(t *testing.T) {
			output := fixture(t)
			if c.edit[0] != "" {
				output = edited(t, c.edit[0], c.edit[1])
			}
			f := anthropicfake.New(t, antKey, antTool, output)
			f.Set(c.mode, 0, 5*time.Second)
			for _, k := range []string{
				"AI_PROVIDER", "EXTRACTOR_PROVIDER", "SUGGESTION_PROVIDER", "LISTENING_PROVIDER", "READING_PROVIDER",
				"WRITING_PROVIDER", "SPEAKING_TRANSCRIPTION_PROVIDER", "EMBEDDING_PROVIDER", "SEMANTIC_SEARCH",
				"LISTENING_PLAYLIST_SOURCE", "LISTENING_AUTO_PREPARE", "LISTENING_NOTIFY", "OPENAI_API_KEY", "OPENAI_MODEL",
				"OPENAI_BASE_URL", "OPENAI_TIMEOUT", "ANTHROPIC_WORKSPACE_ID", "ANTHROPIC_EFFORT",
			} {
				t.Setenv(k, "")
			}
			t.Setenv("SPEAKING_PROVIDER", "anthropic")
			t.Setenv("ANTHROPIC_API_KEY", antKey)
			t.Setenv("ANTHROPIC_MODEL", "claude-test")
			t.Setenv("ANTHROPIC_BASE_URL", f.URL())
			t.Setenv("ANTHROPIC_TIMEOUT", "1")
			cfg, err := config.Load()
			if err != nil {
				t.Fatalf("config.Load: %v", err)
			}
			_, gen, err := speaking.New(cfg.Speaking)
			if err != nil || gen == nil {
				t.Fatalf("new: %v %v", gen, err)
			}
			db, err := sqlite.Open(filepath.Join(t.TempDir(), "speaking.db"))
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = db.Close() })
			svc, err := application.NewSpeakingService(sqlite.NewSpeakingRepository(db), nil, gen, speaking.ExamplePrompts())
			if err != nil {
				t.Fatal(err)
			}
			ctx := context.Background()
			set, err := domain.ParseSpeakingPrompts(speaking.ExamplePrompts())
			if err != nil {
				t.Fatal(err)
			}
			view, _, err := svc.StartPrompt(ctx, set.Prompts[0].ID)
			if err != nil {
				t.Fatal(err)
			}
			_, take, _, err := svc.SaveTake(ctx, view.Exercise.ID, domain.SpeakingTake{AudioSource: domain.SpeakingAudioNone})
			if err != nil {
				t.Fatal(err)
			}
			view, err = svc.AddTranscript(ctx, take.ID, set.Prompts[0].ExampleTranscript, nil)
			if err != nil {
				t.Fatal(err)
			}
			res, _, err := svc.RequestFeedback(ctx, application.SpeakingFeedbackRequestInput{TranscriptID: view.Transcripts[0].ID})
			if (err == nil) != (c.failure == "") {
				t.Fatalf("request: %v", err)
			}
			if res == nil || res.Request.Outcome != c.outcome {
				t.Fatalf("result = %+v", res)
			}
			stored, err := svc.GetExercise(ctx, view.Exercise.ID)
			if err != nil || len(stored.Feedback) != 1 || len(stored.FeedbackRequests) != 1 {
				t.Fatalf("stored: %v %+v", err, stored)
			}
			got := stored.Feedback[0]
			if got.Generator != "anthropic:claude-test:speaking_feedback_v1" || got.FailureCode != c.failure || (got.Content != nil) != (c.failure == "") {
				t.Fatalf("feedback = %+v", got)
			}
			if c.failure == "" && got.Content.Improvements[0].Grounding != domain.WritingLocated {
				t.Fatalf("grounding = %+v", got.Content.Improvements)
			}
			if f.Calls() != 1 {
				t.Fatalf("calls = %d", f.Calls())
			}
		})
	}
}
