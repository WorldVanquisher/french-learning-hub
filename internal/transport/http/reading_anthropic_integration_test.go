package http_test

// ANT-003 end to end: the real handler, SQLite repository and the Anthropic
// reading exercise generator against a local fake Messages API
// (anthropicfake). The Exam Reading v1 guarantees hold unchanged: the exercise
// is validated against and tied to the exact passage version, failed and
// unknown attempts are recorded, an unknown outcome blocks a second send until
// acknowledged, the passage is never changed, and the default (disabled)
// makes no request even when ANTHROPIC_* is set for other features.

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"french-learning-app/internal/application"
	"french-learning-app/internal/config"
	"french-learning-app/internal/domain"
	"french-learning-app/internal/llm/anthropic"
	"french-learning-app/internal/llm/anthropic/anthropicfake"
	"french-learning-app/internal/reading"
	"french-learning-app/internal/storage/sqlite"
	transporthttp "french-learning-app/internal/transport/http"
)

const readingAnthropicKey = "sk-ant-reading-integration-secret"

// newAnthropicReadingFixture wires gen (nil: disabled) into the real handler.
func newAnthropicReadingFixture(t *testing.T, gen domain.ReadingExerciseGenerator, timeout time.Duration) *readingFixture {
	t.Helper()
	f := &readingFixture{clock: &fakeClock{t: time.Date(2026, 11, 23, 9, 0, 0, 0, time.UTC)}, dbPath: filepath.Join(t.TempDir(), "reading-anthropic.db")}
	db, err := sqlite.Open(f.dbPath)
	if err != nil {
		t.Fatal(err)
	}
	f.db = db
	svc, err := application.NewReadingService(sqlite.NewReadingRepository(db), gen, reading.ExamplePack(),
		application.WithReadingClock(f.clock.now), application.WithReadingDeadline(timeout+30*time.Second))
	if err != nil {
		t.Fatal(err)
	}
	entryRepo := sqlite.NewEntryRepository(db)
	analysisRepo := sqlite.NewAnalysisRepository(db)
	feedbackRepo := sqlite.NewFeedbackRepository(db)
	knowledgeRepo := sqlite.NewKnowledgeRepository(db)
	conceptRepo := sqlite.NewConceptRepository(db)
	annotation := application.NewEffectiveAnnotationService(conceptRepo, conceptRepo)
	handler := transporthttp.NewHandler(
		application.NewEntryService(entryRepo), application.NewAnalysisService(entryRepo, analysisRepo, nil),
		application.NewFeedbackService(feedbackRepo), application.NewEffectiveAnalysisService(analysisRepo, feedbackRepo),
		application.NewInventoryService(sqlite.NewInventoryRepository(db)), application.NewCaptureService(sqlite.NewCaptureRepository(db)),
		application.NewKnowledgeService(entryRepo, analysisRepo, feedbackRepo, knowledgeRepo, sqlite.NewAdmissionRepository(db), nil),
		application.NewConceptService(knowledgeRepo, conceptRepo, conceptRepo), annotation,
		application.NewConceptAnnotationDatasetService(annotation, knowledgeRepo, conceptRepo),
		transporthttp.WithReading(svc),
	)
	f.routes = handler.Routes()
	f.srv = httptest.NewServer(f.routes)
	t.Cleanup(func() { f.srv.Close(); db.Close() })
	return f
}

func anthropicReading(t *testing.T, timeout time.Duration) (*readingFixture, *anthropicfake.Messages) {
	t.Helper()
	fake := anthropicfake.New(t, readingAnthropicKey, "record_reading_exercise", modelOutput(t, nil))
	gen := reading.NewAnthropic(anthropic.Config{APIKey: readingAnthropicKey, Model: "claude-test", BaseURL: fake.URL(), Timeout: timeout, Logf: func(string, ...any) {}})
	return newAnthropicReadingFixture(t, gen, timeout), fake
}

func TestReadingAnthropic_ExerciseIsValidatedAndTiedToItsPassageVersion(t *testing.T) {
	f, fake := anthropicReading(t, 2*time.Second)
	p := packPassage(t, "rd-email-chaudiere")
	id, created := f.create(t, "Mon courriel", passageText(p), "")
	v1 := path(created, "passage", "id")
	status, res := f.prepare(t, id, rkeyA, "")
	if status != http.StatusCreated || path(res, "preparation", "state") != "completed" || path(res, "exercise", "passage_id") != v1 ||
		path(res, "exercise", "generator") != "anthropic:claude-test:reading_exercise_v1" || fake.Calls() != 1 {
		t.Fatalf("prepare: %d %v", status, res)
	}
	_, lesson := doJSON(t, http.MethodGet, fmt.Sprintf("%s/reading/lessons/%d", f.srv.URL, id), "")
	items := path(lesson["exercises"].([]any)[0], "content", "items").([]any)
	if lesson["state"] != "prepared" || len(items) != 3 || items[2].(map[string]any)["kind"] != "inference" || fake.Calls() != 1 {
		t.Fatalf("lesson = %v", lesson)
	}
	// The workbench names the generator in its "Prepare exercise" hint.
	_, list := doJSON(t, http.MethodGet, f.srv.URL+"/reading/lessons", "")
	if path(list, "generation", "enabled") != true || path(list, "generation", "generator") != "anthropic:claude-test:reading_exercise_v1" {
		t.Fatalf("generation = %v", list["generation"])
	}
	// The passage went to the model as data in the user message, never in the system prompt.
	var req struct {
		System   string `json:"system"`
		Messages []struct {
			Content string `json:"content"`
		} `json:"messages"`
	}
	if err := json.Unmarshal([]byte(fake.Bodies()[0]), &req); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(req.System, p.Segments[0].Text) || !strings.Contains(req.Messages[0].Content, `"id":"p1"`) {
		t.Fatalf("request: %s", fake.Bodies()[0])
	}
	// Same key: replay without a second call.
	if status, _, hdr, _ := keyed(t, http.DefaultClient, http.MethodPost, fmt.Sprintf("%s/reading/lessons/%d/exercises", f.srv.URL, id), rkeyA, ""); status != http.StatusOK ||
		hdr.Get("Idempotency-Replayed") != "true" || fake.Calls() != 1 {
		t.Fatalf("replay: %d (calls %d)", status, fake.Calls())
	}
	if strings.Contains(fmt.Sprint(res, lesson), readingAnthropicKey) {
		t.Fatal("key leaked")
	}
}

func TestReadingAnthropic_FailuresAreStoredAndThePassageIsKept(t *testing.T) {
	f, fake := anthropicReading(t, 2*time.Second)
	p := packPassage(t, "rd-email-chaudiere")
	id, created := f.create(t, "Mon courriel", passageText(p), "")
	original, _ := json.Marshal(created["passage"])
	setEvidence := func(item int, seg, excerpt string) func(items []map[string]any) {
		return func(items []map[string]any) {
			items[item]["evidence"] = []map[string]string{{"segment": seg, "excerpt": excerpt}}
		}
	}
	cases := []struct {
		name   string
		output string
		mode   string
		status int
		code   string
	}{
		{"invented excerpt", modelOutput(t, setEvidence(0, "p1", "le technicien viendra lundi")), anthropicfake.ModeOK, 502, "invalid_output"},
		{"ambiguous excerpt", modelOutput(t, setEvidence(0, "p1", "de ")), anthropicfake.ModeOK, 502, "invalid_output"},
		{"no tool call", modelOutput(t, nil), anthropicfake.ModeText, 502, "invalid_output"},
		{"provider failure", modelOutput(t, nil), anthropicfake.ModeStatus, 502, "provider_unavailable"},
	}
	for i, c := range cases {
		fake.SetInput(c.output)
		fake.Set(c.mode, http.StatusInternalServerError, 0)
		status, out := f.prepare(t, id, "", "")
		if status != c.status || path(out, "exercise", "status") != "failed" || path(out, "exercise", "failure_code") != c.code ||
			path(out, "preparation", "state") != "failed" || fake.Calls() != i+1 {
			t.Fatalf("%s: %d %v", c.name, status, out)
		}
		if msg, _ := out["error"].(string); strings.Contains(msg, readingAnthropicKey) || strings.Contains(msg, "chaudière") {
			t.Fatalf("%s: error leaks: %s", c.name, msg)
		}
	}
	_, after := doJSON(t, http.MethodGet, fmt.Sprintf("%s/reading/lessons/%d", f.srv.URL, id), "")
	now, _ := json.Marshal(after["passage"])
	if string(now) != string(original) || after["state"] != "failed" || len(after["exercises"].([]any)) != len(cases) {
		t.Fatalf("source changed or failures lost:\n%s\n%s\n%v", original, now, after["state"])
	}
	fake.SetInput(modelOutput(t, nil))
	fake.Set(anthropicfake.ModeOK, 0, 0)
	if status, _ := f.prepare(t, id, "", ""); status != http.StatusCreated {
		t.Fatalf("next explicit request: %d", status)
	}
}

func TestReadingAnthropic_UnknownOutcomesNeverCallTwiceSilently(t *testing.T) {
	f, fake := anthropicReading(t, 300*time.Millisecond)
	id, _ := f.create(t, "Mon courriel", passageText(packPassage(t, "rd-email-chaudiere")), "")
	fake.Set(anthropicfake.ModeDrop, 0, 0)
	status, out := f.prepare(t, id, rkeyA, "")
	if status != http.StatusBadGateway || path(out, "preparation", "state") != "unknown" || !strings.Contains(out["error"].(string), "outcome is unknown") {
		t.Fatalf("dropped: %d %v", status, out)
	}
	fake.Set(anthropicfake.ModeOK, 0, 0)
	if status, out = f.prepare(t, id, rkeyB, ""); status != http.StatusConflict || out["code"] != "outcome_unknown" || fake.Calls() != 1 {
		t.Fatalf("unacknowledged: %d %v", status, out)
	}
	if status, out = f.prepare(t, id, rkeyB, `{"confirm_unknown_retry":true}`); status != http.StatusCreated || path(out, "preparation", "after_unknown") != true || fake.Calls() != 2 {
		t.Fatalf("acknowledged: %d %v", status, out)
	}
	// A provider timeout is an unknown outcome too (504).
	id2, _ := f.create(t, "Autre", passageText(packPassage(t, "rd-email-chaudiere")), "")
	fake.Set(anthropicfake.ModeHang, 0, 2*time.Second)
	if status, out = f.prepare(t, id2, rkeyC, ""); status != http.StatusGatewayTimeout || path(out, "preparation", "state") != "unknown" || fake.Calls() != 3 {
		t.Fatalf("timeout: %d %v", status, out)
	}
}

func TestReadingAnthropic_DefaultDisabledMakesNoRequest(t *testing.T) {
	fake := anthropicfake.New(t, readingAnthropicKey, "record_reading_exercise", modelOutput(t, nil))
	// ANTHROPIC_* is set (as for writing or extraction) but READING_PROVIDER is not.
	for _, k := range []string{"AI_PROVIDER", "EXTRACTOR_PROVIDER", "SUGGESTION_PROVIDER", "LISTENING_PROVIDER", "READING_PROVIDER", "WRITING_PROVIDER",
		"SPEAKING_PROVIDER", "SPEAKING_TRANSCRIPTION_PROVIDER", "OPENAI_API_KEY", "OPENAI_MODEL", "EMBEDDING_PROVIDER", "SEMANTIC_SEARCH",
		"LISTENING_PLAYLIST_SOURCE", "LISTENING_AUTO_PREPARE", "LISTENING_NOTIFY", "ANTHROPIC_WORKSPACE_ID", "ANTHROPIC_EFFORT", "ANTHROPIC_TIMEOUT"} {
		t.Setenv(k, "")
	}
	t.Setenv("ANTHROPIC_API_KEY", readingAnthropicKey)
	t.Setenv("ANTHROPIC_MODEL", "claude-test")
	t.Setenv("ANTHROPIC_BASE_URL", fake.URL())
	t.Setenv("WRITING_PROVIDER", "anthropic")
	cfg, err := config.Load()
	if err != nil {
		t.Fatal(err)
	}
	gen, err := reading.New(cfg.Reading)
	if err != nil || gen != nil || cfg.Reading.Provider != config.ReadingDisabled {
		t.Fatalf("default reading generator: %v %v %s", gen, err, cfg.Reading.Provider)
	}
	f := newAnthropicReadingFixture(t, gen, cfg.Reading.ProviderTimeout())
	id, _ := f.create(t, "Texte", passageText(packPassage(t, "rd-email-chaudiere")), "")
	if status, _ := f.prepare(t, id, "", ""); status != http.StatusServiceUnavailable || countRows(t, f.db, "reading_preparations") != 0 || fake.Calls() != 0 {
		t.Fatalf("disabled: %d, %d calls", status, fake.Calls())
	}
	if status, _ := doJSON(t, http.MethodPost, f.srv.URL+"/reading/examples/rd-notice-piscine", ""); status != http.StatusCreated || fake.Calls() != 0 {
		t.Fatalf("examples: %d, %d calls", status, fake.Calls())
	}
}
