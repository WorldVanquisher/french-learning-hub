package http_test

// R6-EXT-063 end to end: the real handler, SQLite repository and the Anthropic
// writing feedback generator against a local fake Messages API
// (anthropicfake). The Exam Writing v1 guarantees hold unchanged: server-side
// grounding on the exact version, failed and unknown requests recorded, an
// unknown outcome blocks a second send until acknowledged.

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"french-learning-app/internal/application"
	"french-learning-app/internal/llm/anthropic"
	"french-learning-app/internal/llm/anthropic/anthropicfake"
	"french-learning-app/internal/storage/sqlite"
	transporthttp "french-learning-app/internal/transport/http"
	"french-learning-app/internal/writing"
)

const writingAnthropicKey = "sk-ant-writing-integration-secret"

func newAnthropicWritingFixture(t *testing.T, timeout time.Duration) (*writingFixture, *anthropicfake.Messages) {
	t.Helper()
	fake := anthropicfake.New(t, writingAnthropicKey, "record_writing_feedback", feedbackFixture(t))
	f := &writingFixture{}
	db, err := sqlite.Open(filepath.Join(t.TempDir(), "writing-anthropic.db"))
	if err != nil {
		t.Fatal(err)
	}
	f.db = db
	gen := writing.NewAnthropic(anthropic.Config{APIKey: writingAnthropicKey, Model: "claude-test", BaseURL: fake.URL(), Timeout: timeout, Logf: func(string, ...any) {}})
	svc, err := application.NewWritingService(sqlite.NewWritingRepository(db), gen, writing.ExamplePrompts(), application.WithWritingDeadline(timeout+30*time.Second))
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
		transporthttp.WithWriting(svc),
	)
	f.routes = handler.Routes()
	f.srv = httptest.NewServer(f.routes)
	t.Cleanup(func() { f.srv.Close(); db.Close() })
	return f, fake
}

func TestWritingAnthropic_FeedbackIsGroundedOnTheExactVersion(t *testing.T) {
	f, fake := newAnthropicWritingFixture(t, 2*time.Second)
	task := f.startInvitation(t)
	v1 := draftID(f.save(t, task, exampleDraft(t)), 1)
	status, res := f.request(t, v1, wkeyA, "")
	fb := res["feedback"]
	if status != http.StatusCreated || path(fb, "generator") != "anthropic:claude-test:writing_feedback_v1" || path(res, "request", "state") != "completed" ||
		fake.Calls() != 1 || strings.Join(groundings(fb), ",") != "located,located,ambiguous,not_found" {
		t.Fatalf("feedback on v1: %d %v", status, res)
	}
	corr := path(fb, "content", "corrections").([]any)
	if path(corr[0], "start") != float64(210) || path(corr[1], "start") != float64(314) {
		t.Fatalf("locations: %v", corr)
	}
	// The same feedback on v2 is grounded against v2: v1's quotes are not there.
	v2 := draftID(f.save(t, task, revised(t)), 2)
	status, res = f.request(t, v2, wkeyB, "")
	if status != http.StatusCreated || path(res, "feedback", "draft_id") != float64(v2) || groundings(res["feedback"])[0] != "not_found" {
		t.Fatalf("feedback on v2: %d %v", status, res)
	}
	if strings.Contains(fmt.Sprint(res), writingAnthropicKey) {
		t.Fatal("key leaked")
	}
}

func TestWritingAnthropic_FailedAndUnknownRequests(t *testing.T) {
	f, fake := newAnthropicWritingFixture(t, 300*time.Millisecond)
	task := f.startInvitation(t)
	v1 := draftID(f.save(t, task, exampleDraft(t)), 1)
	fake.Set(anthropicfake.ModeStatus, http.StatusInternalServerError, 0)
	status, res := f.request(t, v1, "", "")
	if status != http.StatusBadGateway || path(res, "feedback", "status") != "failed" || path(res, "request", "state") != "failed" ||
		path(res, "feedback", "failure_code") != "provider_unavailable" {
		t.Fatalf("500: %d %v", status, res)
	}
	fake.Set(anthropicfake.ModeText, 0, 0)
	status, res = f.request(t, v1, "", "")
	if status != http.StatusBadGateway || path(res, "feedback", "failure_code") != "invalid_output" || path(res, "request", "state") != "failed" {
		t.Fatalf("no tool call: %d %v", status, res)
	}
	fake.Set(anthropicfake.ModeDrop, 0, 0)
	status, res = f.request(t, v1, wkeyA, "")
	if status != http.StatusBadGateway || path(res, "request", "state") != "unknown" || !strings.Contains(res["error"].(string), "outcome is unknown") {
		t.Fatalf("dropped: %d %v", status, res)
	}
	fake.Set(anthropicfake.ModeOK, 0, 0)
	calls := fake.Calls()
	if status, res = f.request(t, v1, wkeyB, ""); status != http.StatusConflict || res["code"] != "outcome_unknown" || fake.Calls() != calls {
		t.Fatalf("unacknowledged: %d %v", status, res)
	}
	if status, res = f.request(t, v1, wkeyB, `{"confirm_unknown_retry":true}`); status != http.StatusCreated || path(res, "request", "after_unknown") != true ||
		fake.Calls() != calls+1 || path(res, "feedback", "generator") != "anthropic:claude-test:writing_feedback_v1" {
		t.Fatalf("acknowledged: %d %v", status, res)
	}
}
