package tenancy_test

// The application wiring of cmd/server over one account's database, with every
// paid provider off: the rule-based analyzer, a local fake extractor, and no
// generator, transcriber, suggester or embedding provider.

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"french-learning-app/internal/analyzer"
	"french-learning-app/internal/application"
	"french-learning-app/internal/config"
	"french-learning-app/internal/domain"
	"french-learning-app/internal/exam"
	"french-learning-app/internal/listening"
	"french-learning-app/internal/reading"
	"french-learning-app/internal/speaking"
	"french-learning-app/internal/storage/sqlite"
	"french-learning-app/internal/tenancy"
	transporthttp "french-learning-app/internal/transport/http"
	"french-learning-app/internal/writing"
)

// echoExtractor turns the learner's text into one unit, so that Concept and
// Knowledge Library rows carry that text too. It calls nothing.
type echoExtractor struct{}

func (echoExtractor) Name() string { return "test:echo" }

func (echoExtractor) Extract(_ context.Context, s domain.ExtractionSource) (domain.ExtractionResult, error) {
	return domain.ExtractionResult{Units: []domain.ExtractedUnit{{
		Kind: domain.KindVocabulary, Canonical: s.OriginalInput, Statement: s.OriginalInput, Confidence: 0.9,
	}}}, nil
}

func buildApp(_ string, db *sql.DB) (http.Handler, error) {
	entries := sqlite.NewEntryRepository(db)
	analyses := sqlite.NewAnalysisRepository(db)
	feedback := sqlite.NewFeedbackRepository(db)
	knowledge := sqlite.NewKnowledgeRepository(db)
	concepts := sqlite.NewConceptRepository(db)
	listen := sqlite.NewListeningRepository(db)
	readings := sqlite.NewReadingRepository(db)
	writings := sqlite.NewWritingRepository(db)
	speakings := sqlite.NewSpeakingRepository(db)
	notebook := sqlite.NewNotebookRepository(db)

	// The zero configuration plus explicit "disabled" values, never the
	// process environment: no key can reach a provider from here.
	var cfg config.Config
	cfg.Listening.Provider = config.ListeningDisabled
	cfg.ListeningDaily.Source = config.ListeningSourceDisabled
	cfg.ListeningDaily.Notify = config.ListeningNotifyDisabled
	cfg.ListeningDaily.Location = time.UTC
	cfg.Reading.Provider = config.ReadingDisabled
	cfg.Writing.Provider = config.WritingDisabled
	cfg.Speaking.Feedback = config.SpeakingDisabled
	cfg.Speaking.Transcription = config.SpeakingDisabled

	lessons, daily, err := listening.NewServices(cfg, listen)
	if err != nil {
		return nil, err
	}
	readingGen, err := reading.New(cfg.Reading)
	if err != nil {
		return nil, err
	}
	writingGen, err := writing.New(cfg.Writing)
	if err != nil {
		return nil, err
	}
	transcriber, speakingGen, err := speaking.New(cfg.Speaking)
	if err != nil {
		return nil, err
	}

	resolver := application.NewMistakeSourceResolver(listen, readings, writings, speakings)
	effectiveAnnotation := application.NewEffectiveAnnotationService(concepts, concepts)
	dataset := application.NewConceptAnnotationDatasetService(effectiveAnnotation, knowledge, concepts)
	quality := application.NewConceptAnnotationDatasetQualityService(dataset)
	conceptSvc := application.NewConceptService(knowledge, concepts, concepts)
	evaluation := application.NewConceptRetrievalEvaluationServiceWithRegistry(dataset, quality, conceptSvc,
		application.NewConceptRetrieverRegistry(application.NewExactSignatureConceptRetriever(),
			application.NewWeightedLexicalConceptRetriever(), application.NewBM25ConceptRetriever()))
	library := application.NewKnowledgeLibraryService(concepts, knowledge, entries, analyses, feedback, effectiveAnnotation)

	examSvc, err := application.NewExamService(sqlite.NewExamRepository(db), exam.Forms(), reading.ExamplePack())
	if err != nil {
		return nil, err
	}
	readingSvc, err := application.NewReadingService(readings, readingGen, reading.ExamplePack())
	if err != nil {
		return nil, err
	}
	writingSvc, err := application.NewWritingService(writings, writingGen, writing.ExamplePrompts())
	if err != nil {
		return nil, err
	}
	speakingSvc, err := application.NewSpeakingService(speakings, transcriber, speakingGen, speaking.ExamplePrompts())
	if err != nil {
		return nil, err
	}

	h := transporthttp.NewHandler(
		application.NewEntryService(entries),
		application.NewAnalysisService(entries, analyses, analyzer.NewRuleBased()),
		application.NewFeedbackService(feedback),
		application.NewEffectiveAnalysisService(analyses, feedback),
		application.NewInventoryService(sqlite.NewInventoryRepository(db)),
		application.NewCaptureService(sqlite.NewCaptureRepository(db), application.WithSourceResolver(resolver)),
		application.NewKnowledgeService(entries, analyses, feedback, knowledge, sqlite.NewAdmissionRepository(db), echoExtractor{}),
		conceptSvc, effectiveAnnotation, dataset,
		transporthttp.WithAnnotationDatasetQuality(quality),
		transporthttp.WithRetrievalEvaluation(evaluation),
		transporthttp.WithRetrievalComparison(application.NewConceptRetrievalComparisonService(evaluation)),
		transporthttp.WithKnowledgeLibrary(library),
		transporthttp.WithMistakeNotebook(application.NewMistakeNotebookService(notebook, resolver, entries, library)),
		transporthttp.WithVocabulary(application.NewVocabularyService(sqlite.NewVocabularyRepository(db), library)),
		transporthttp.WithReadiness(sqlite.Readiness(db)),
		transporthttp.WithConceptSuggestions(application.NewConceptSuggestionService(sqlite.NewConceptSuggestionRepository(db), nil)),
		transporthttp.WithListening(lessons), transporthttp.WithListeningDaily(daily),
		transporthttp.WithExam(examSvc), transporthttp.WithReading(readingSvc),
		transporthttp.WithWriting(writingSvc), transporthttp.WithSpeaking(speakingSvc),
		transporthttp.WithLearningWeek(application.NewLearningWeekService(speakings, writings, notebook)),
		transporthttp.WithHistoryExport(application.NewHistoryExportService(speakings, writings, notebook, entries, listen)),
	)
	return h.Routes(), nil
}

// harness is one process serving many accounts over a real HTTP listener.
type harness struct {
	t        *testing.T
	root     string
	registry *tenancy.Registry
	sessions *tenancy.Sessions
	server   *httptest.Server
}

func newHarness(t *testing.T, root string, maxOpen int, policy sqlite.MigratePolicy, build tenancy.Builder) *harness {
	t.Helper()
	if build == nil {
		build = buildApp
	}
	reg, err := tenancy.NewRegistry(tenancy.Options{Root: root, MaxOpen: maxOpen, Migrate: policy, Build: build})
	if err != nil {
		t.Fatal(err)
	}
	sessions := tenancy.NewSessions(time.Hour, time.Now)
	server := httptest.NewServer(tenancy.NewRouter(reg, sessions, t.Logf))
	t.Cleanup(func() {
		server.Close()
		if err := reg.Close(); err != nil {
			t.Error(err)
		}
	})
	return &harness{t: t, root: root, registry: reg, sessions: sessions, server: server}
}

type user struct {
	h             *harness
	id, sessionID string
}

func (h *harness) newUser() user {
	h.t.Helper()
	id, err := tenancy.NewAccountID()
	if err != nil {
		h.t.Fatal(err)
	}
	if err := h.registry.Create(context.Background(), id); err != nil {
		h.t.Fatal(err)
	}
	return h.signIn(id)
}

func (h *harness) signIn(id string) user {
	h.t.Helper()
	s, err := h.sessions.Issue(id)
	if err != nil {
		h.t.Fatal(err)
	}
	return user{h: h, id: id, sessionID: s}
}

// do returns the status and the whole response body. It is safe to call from
// any goroutine.
func (u user) do(method, path, body string) (int, string) {
	return u.send(method, path, body, "")
}

func (u user) doWithKey(path, body, key string) (int, string) {
	return u.send("POST", path, body, key)
}

func (u user) send(method, path, body, idempotencyKey string) (int, string) {
	req, err := http.NewRequest(method, u.h.server.URL+path, strings.NewReader(body))
	if err != nil {
		u.h.t.Error(err)
		return 0, ""
	}
	if u.sessionID != "" {
		req.AddCookie(&http.Cookie{Name: tenancy.SessionCookieName, Value: u.sessionID})
	}
	req.Header.Set("Content-Type", "application/json")
	if idempotencyKey != "" {
		req.Header.Set("Idempotency-Key", idempotencyKey)
	}
	res, err := u.h.server.Client().Do(req)
	if err != nil {
		u.h.t.Error(err)
		return 0, ""
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(res.Body)
	if err != nil {
		u.h.t.Error(err)
	}
	return res.StatusCode, string(raw)
}

// must posts JSON and returns the decoded object, failing on a non-2xx status.
func (u user) must(method, path string, body any) map[string]any {
	u.h.t.Helper()
	var raw bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&raw).Encode(body); err != nil {
			u.h.t.Fatal(err)
		}
	}
	status, text := u.do(method, path, raw.String())
	if status < 200 || status > 299 {
		u.h.t.Fatalf("%s %s: status %d: %s", method, path, status, text)
	}
	out := map[string]any{}
	if err := json.Unmarshal([]byte(text), &out); err != nil {
		u.h.t.Fatalf("%s %s: %v: %s", method, path, err, text)
	}
	return out
}
