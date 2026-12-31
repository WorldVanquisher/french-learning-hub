// Command server runs the French-learning HTTP API.
package main

import (
	"context"
	"errors"
	"flag"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"french-learning-app/internal/analyzer"
	"french-learning-app/internal/application"
	"french-learning-app/internal/config"
	"french-learning-app/internal/dictionary"
	"french-learning-app/internal/embedding"
	"french-learning-app/internal/exam"
	"french-learning-app/internal/extractor"
	"french-learning-app/internal/listening"
	"french-learning-app/internal/reading"
	"french-learning-app/internal/speaking"
	"french-learning-app/internal/starter"
	"french-learning-app/internal/storage/sqlite"
	"french-learning-app/internal/suggester"
	transporthttp "french-learning-app/internal/transport/http"
	"french-learning-app/internal/vectorindex"
	"french-learning-app/internal/writing"
)

func main() {
	if err := run(); err != nil {
		log.Fatalf("server error: %v", err)
	}
}

func run() error {
	// -web-dir enables the production workbench: the server then also serves the
	// built frontend at / and the API under /api, beside the unchanged root API
	// routes. Without it the server is API-only, as before.
	webDir := flag.String("web-dir", "", "directory containing the built workbench (index.html, assets/); empty serves the API only")
	// FLH-073: an explicit, read-only public demo over an integrity-checked
	// artifact. Without the flag nothing below changes.
	demoArtifact := flag.String("public-demo-artifact", "", "run the read-only public demo from this artifact directory (DB_PATH is not opened)")
	demoAllowMechanical := flag.Bool("public-demo-allow-mechanical", false, "allow an artifact whose vectors are mechanical test fixtures (local smoke only)")
	flag.Parse()

	cfg, err := config.Load()
	if err != nil {
		return err
	}
	if *demoArtifact != "" {
		return runPublicDemo(cfg, *demoArtifact, *demoAllowMechanical, *webDir)
	}
	if *demoAllowMechanical {
		return errors.New("-public-demo-allow-mechanical requires -public-demo-artifact")
	}
	// R6-REL-024: FLH_AUTH_MODE (default off) gates the API of a private
	// instance reachable from other machines. Read before the database opens.
	authCfg, err := transporthttp.LoadAuthConfig(os.Getenv)
	if err != nil {
		return err
	}

	// Ensure the database directory exists.
	if dir := filepath.Dir(cfg.DBPath); dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
	}

	db, err := sqlite.Open(cfg.DBPath)
	var refused *sqlite.MigrationRefusedError
	if errors.As(err, &refused) {
		return serveMigrationBlocked(cfg, refused)
	}
	if err != nil {
		return err
	}
	defer db.Close()

	entryRepo := sqlite.NewEntryRepository(db)
	analysisRepo := sqlite.NewAnalysisRepository(db)
	feedbackRepo := sqlite.NewFeedbackRepository(db)
	inventoryRepo := sqlite.NewInventoryRepository(db)
	captureRepo := sqlite.NewCaptureRepository(db)
	knowledgeRepo := sqlite.NewKnowledgeRepository(db)
	admissionRepo := sqlite.NewAdmissionRepository(db)
	conceptRepo := sqlite.NewConceptRepository(db)

	selectedAnalyzer, err := analyzer.New(cfg.AI)
	if err != nil {
		return err
	}

	// The extractor is opt-in and decoupled from the analyzer. A nil extractor
	// (EXTRACTOR_PROVIDER=disabled, the default) is valid: the server runs
	// normally and the extraction endpoints report the feature as unavailable.
	selectedExtractor, err := extractor.New(cfg.Extractor)
	if err != nil {
		return err
	}
	// FLH-097: the suggester is opt-in (SUGGESTION_PROVIDER) and advisory.
	selectedSuggester, err := suggester.New(cfg.Suggestion)
	if err != nil {
		return err
	}
	// Exam Listening Lesson v1 and Daily Listening: the generator, playlist
	// source and notifier are each opt-in. The operator command builds the same.
	listeningLessons, listeningDaily, err := listening.NewServices(cfg, sqlite.NewListeningRepository(db))
	if err != nil {
		return err
	}
	selectedEmbeddingProvider, err := embedding.New(cfg.Embedding)
	if err != nil {
		return err
	}

	entrySvc := application.NewEntryService(entryRepo)
	analysisSvc := application.NewAnalysisService(entryRepo, analysisRepo, selectedAnalyzer)
	feedbackSvc := application.NewFeedbackService(feedbackRepo)
	effectiveSvc := application.NewEffectiveAnalysisService(analysisRepo, feedbackRepo)
	inventorySvc := application.NewInventoryService(inventoryRepo)
	// Mistake Notebook v1: a capture's optional source_ref must name a stored
	// listening/reading item, writing correction or speaking improvement.
	sourceResolver := application.NewMistakeSourceResolver(sqlite.NewListeningRepository(db), sqlite.NewReadingRepository(db),
		sqlite.NewWritingRepository(db), sqlite.NewSpeakingRepository(db))
	captureSvc := application.NewCaptureService(captureRepo, application.WithSourceResolver(sourceResolver))
	knowledgeSvc := application.NewKnowledgeService(entryRepo, analysisRepo, feedbackRepo, knowledgeRepo, admissionRepo, selectedExtractor)
	conceptSvc := application.NewConceptService(knowledgeRepo, conceptRepo, conceptRepo)
	effectiveAnnotationSvc := application.NewEffectiveAnnotationService(conceptRepo, conceptRepo)
	annotationDatasetSvc := application.NewConceptAnnotationDatasetService(effectiveAnnotationSvc, knowledgeRepo, conceptRepo)
	annotationQualitySvc := application.NewConceptAnnotationDatasetQualityService(annotationDatasetSvc)
	additionalRetrievers := []application.ConceptRetriever{
		application.NewWeightedLexicalConceptRetriever(),
		application.NewBM25ConceptRetriever(),
	}
	if selectedEmbeddingProvider != nil {
		additionalRetrievers = append(additionalRetrievers, application.NewEmbeddingConceptRetriever(selectedEmbeddingProvider))
	}
	retrievalEvaluationSvc := application.NewConceptRetrievalEvaluationServiceWithRegistry(
		annotationDatasetSvc,
		annotationQualitySvc,
		conceptSvc,
		application.NewConceptRetrieverRegistry(
			application.NewExactSignatureConceptRetriever(),
			additionalRetrievers...,
		),
	)
	retrievalComparisonSvc := application.NewConceptRetrievalComparisonService(retrievalEvaluationSvc)

	log.Printf("analyzer provider: %s", cfg.AI.Provider)
	log.Printf("extractor provider: %s", cfg.Extractor.Provider)
	log.Printf("suggestion provider: %s", cfg.Suggestion.Provider)
	log.Printf("listening provider: %s", cfg.Listening.Provider)
	log.Printf("reading provider: %s", cfg.Reading.Provider)
	log.Printf("writing provider: %s", cfg.Writing.Provider)
	log.Printf("speaking providers: transcription %s, feedback %s", cfg.Speaking.Transcription, cfg.Speaking.Feedback)
	if cfg.Speaking.Transcription == config.SpeakingLocal {
		// The operator can check this identity against the service's GET /manifest.
		log.Printf("speaking transcription: local deployment %s, timeout %s, request deadline %s",
			cfg.Speaking.TranscriptionModel, cfg.Speaking.TranscriptionTimeout, speakingDeadline(cfg.Speaking))
	}
	log.Printf("daily listening: playlist %s, automatic preparation %s, notify %s (timezone %s)",
		cfg.ListeningDaily.Source, onOff(cfg.ListeningDaily.AutoPrepare), cfg.ListeningDaily.Notify, cfg.ListeningDaily.Location)
	log.Printf("embedding provider: %s", cfg.Embedding.Provider)

	dictionaryService := dictionary.NewService(cfg.Dictionary.File, 0)
	switch st := dictionaryService.Status(); st.State {
	case dictionary.StateReady:
		log.Printf("dictionary: %d entries from the configured file", st.Entries)
	case dictionary.StateError:
		log.Printf("dictionary: not usable: %s", st.Message)
	default:
		log.Printf("dictionary: off (FLH_DICTIONARY_FILE is not set)")
	}

	libraryService := application.NewKnowledgeLibraryService(
		conceptRepo, knowledgeRepo, entryRepo, analysisRepo, feedbackRepo, effectiveAnnotationSvc,
	)
	options := []transporthttp.HandlerOption{
		transporthttp.WithAnnotationDatasetQuality(annotationQualitySvc),
		transporthttp.WithRetrievalEvaluation(retrievalEvaluationSvc),
		transporthttp.WithRetrievalComparison(retrievalComparisonSvc),
		transporthttp.WithKnowledgeLibrary(libraryService),
		// Mistake Notebook v1: read-only views plus explicit retry marks; its
		// Grammar/Vocabulary views reuse the library search and support rules.
		transporthttp.WithMistakeNotebook(application.NewMistakeNotebookService(sqlite.NewNotebookRepository(db), sourceResolver, entryRepo, libraryService)),
		// Local dictionary for click-a-word lookup: read once here, never
		// fetched; a bad file leaves the lookup saying why, not the server down.
		transporthttp.WithDictionary(dictionaryService),
		transporthttp.WithVocabulary(application.NewVocabularyService(sqlite.NewVocabularyRepository(db), libraryService)),
		transporthttp.WithContentErrorReports(application.NewContentErrorReportService(sqlite.NewContentErrorReportRepository(db))),
		transporthttp.WithSavedPhrases(application.NewSavedPhraseService(sqlite.NewSavedPhraseRepository(db))),
		// FLH-158 "have I asked this before?": read-only keyword lookup over the
		// stored questions; no provider is involved.
		transporthttp.WithPriorQuestions(application.NewPriorQuestionService(entryRepo, analysisRepo, feedbackRepo, knowledgeRepo, conceptRepo)),
		// Readiness: the database answers and can start a write (no write is
		// made), so a read-only restored copy reports not_ready, not ready.
		transporthttp.WithReadiness(sqlite.Readiness(db)),
		transporthttp.WithConceptSuggestions(application.NewConceptSuggestionService(
			sqlite.NewConceptSuggestionRepository(db), selectedSuggester)),
	}
	options = append(options, transporthttp.WithListening(listeningLessons), transporthttp.WithListeningDaily(listeningDaily))
	// Mock Exam v1: authored forms over the embedded reading pack, validated
	// here (a bad pair stops startup); no provider is involved.
	examSvc, err := application.NewExamService(sqlite.NewExamRepository(db), exam.Forms(), reading.ExamplePack())
	if err != nil {
		log.Fatalf("mock exam: %v", err)
	}
	options = append(options, transporthttp.WithExam(examSvc))
	// Exam Reading v1: the generator is opt-in (READING_PROVIDER); the authored
	// examples are embedded and validated here, so a bad pack stops startup.
	selectedReading, err := reading.New(cfg.Reading)
	if err != nil {
		return err
	}
	readingSvc, err := application.NewReadingService(sqlite.NewReadingRepository(db), selectedReading, reading.ExamplePack(),
		application.WithReadingDeadline(cfg.Reading.ProviderTimeout()+30*time.Second))
	if err != nil {
		return err
	}
	options = append(options, transporthttp.WithReading(readingSvc))
	// Starter course: machine-written daily practice imported into the reading,
	// listening and writing tables with no provider call. The embedded pack is
	// validated here, so a bad pack stops startup.
	starterSvc, err := application.NewStarterService(sqlite.NewStarterRepository(db), starter.PackJSON())
	if err != nil {
		log.Fatalf("starter course: %v", err)
	}
	options = append(options, transporthttp.WithStarterCourse(starterSvc))
	// Exam Writing v1: feedback is opt-in (WRITING_PROVIDER); drafting and
	// revising never call a provider. The authored prompts are validated here.
	selectedWriting, err := writing.New(cfg.Writing)
	if err != nil {
		return err
	}
	writingSvc, err := application.NewWritingService(sqlite.NewWritingRepository(db), selectedWriting, writing.ExamplePrompts(),
		application.WithWritingDeadline(cfg.Writing.ProviderTimeout()+30*time.Second))
	if err != nil {
		return err
	}
	options = append(options, transporthttp.WithWriting(writingSvc))
	// Speaking v1: transcription (SPEAKING_TRANSCRIPTION_PROVIDER) and feedback
	// (SPEAKING_PROVIDER) are opt-in and independent; recording and playback
	// happen in the browser and never reach a provider. The authored prompts
	// are validated here.
	selectedTranscriber, selectedSpeaking, err := speaking.New(cfg.Speaking)
	if err != nil {
		return err
	}
	speakingSvc, err := application.NewSpeakingService(sqlite.NewSpeakingRepository(db), selectedTranscriber, selectedSpeaking, speaking.ExamplePrompts(),
		application.WithSpeakingDeadline(speakingDeadline(cfg.Speaking)))
	if err != nil {
		return err
	}
	options = append(options, transporthttp.WithSpeaking(speakingSvc))
	// Learning week (learning_week_v1): read-only counts over stored takes,
	// drafts, feedback and notebook records; nothing stored or scheduled.
	options = append(options, transporthttp.WithLearningWeek(application.NewLearningWeekService(
		sqlite.NewSpeakingRepository(db), sqlite.NewWritingRepository(db), sqlite.NewNotebookRepository(db))))
	// Portable learning history: read-only export and import preview (no import).
	options = append(options, transporthttp.WithHistoryExport(application.NewHistoryExportService(
		sqlite.NewSpeakingRepository(db), sqlite.NewWritingRepository(db), sqlite.NewNotebookRepository(db), entryRepo, sqlite.NewListeningRepository(db)).
		// Revision 3 (FLHR37): saved phrases and the starter days done, each on request.
		WithSavedPhrases(sqlite.NewSavedPhraseRepository(db)).WithStarterCourse(starterSvc)))
	// Semantic search is opt-in (SEMANTIC_SEARCH=qdrant). The server only reads
	// the index; building it is an explicit operator command (semantic-index).
	if cfg.Semantic.Mode == config.SemanticQdrant {
		space, err := application.NewSemanticIndexSpace(cfg.Semantic.CollectionPrefix, cfg.Semantic.ModelID, cfg.Semantic.Dimensions)
		if err != nil {
			return err
		}
		semanticSvc := application.NewSemanticSearchService(
			conceptRepo, libraryService, sqlite.NewSemanticIndexRepository(db),
			vectorindex.NewQdrant(cfg.Semantic.QdrantURL, cfg.Semantic.QdrantAPIKey, cfg.Semantic.QdrantTimeout),
			selectedEmbeddingProvider, space,
		)
		options = append(options,
			transporthttp.WithSemanticSearch(semanticSvc),
			// FLH-071: hybrid fuses keyword and this semantic search; it exists only
			// when semantic search does and never runs keyword search alone.
			transporthttp.WithHybridSearch(application.NewHybridSearchService(libraryService, semanticSvc, conceptRepo, libraryService)),
		)
		log.Printf("semantic search: qdrant collection %s (model %s, %d dimensions); hybrid search: %s", space.Collection, space.ModelID, space.Dimensions, application.HybridSearchPolicyVersion)
	} else {
		log.Printf("semantic search: %s", cfg.Semantic.Mode)
	}

	options = append(options, transporthttp.WithAuth(authCfg))
	log.Printf("authentication: %s", authCfg.Mode)

	handler := transporthttp.NewHandler(
		entrySvc, analysisSvc, feedbackSvc, effectiveSvc, inventorySvc, captureSvc,
		knowledgeSvc, conceptSvc, effectiveAnnotationSvc, annotationDatasetSvc,
		options...,
	)

	// Every 5xx response gets one log line (route pattern, status, request ID;
	// never content). Wrapped before the workbench so /api requests keep their
	// route pattern.
	routes := transporthttp.LogFailedRequests(handler.Routes(), log.Printf)
	if *webDir != "" {
		routes, err = transporthttp.NewWorkbenchHandler(routes, *webDir)
		if err != nil {
			return err
		}
		log.Printf("workbench enabled from %s (API also under %s/)", *webDir, transporthttp.WorkbenchAPIPrefix)
	}

	routes, err = transporthttp.NewBrowserBoundary(routes, cfg.HTTPBoundary)
	if err != nil {
		return err
	}
	return serve(cfg, routes, "db="+cfg.DBPath)
}

func onOff(b bool) string {
	if b {
		return "daily (at most 1 lesson per day)"
	}
	return "disabled"
}

// serveMigrationBlocked keeps the server up after the migration gate refused
// the database (R6-WB-003/004): nothing was migrated, /healthz answers 200 and
// /readyz and every other route 503 migration_backup_required. The refusal,
// with the commands to run, is logged once.
func serveMigrationBlocked(cfg config.Config, refused *sqlite.MigrationRefusedError) error {
	log.Printf("migrations: REFUSED, not ready: %v", refused)
	routes := transporthttp.LogFailedRequests(transporthttp.NewMigrationBlockedHandler(refused.ReadinessReason()), log.Printf)
	routes, err := transporthttp.NewBrowserBoundary(routes, cfg.HTTPBoundary)
	if err != nil {
		return err
	}
	return serve(cfg, routes, "migration gate: not ready, db="+cfg.DBPath)
}

// newHTTPServer is the one place the listener's limits are set.
func newHTTPServer(cfg config.Config, routes http.Handler) *http.Server {
	return &http.Server{
		Addr:         cfg.Addr,
		Handler:      routes,
		ReadTimeout:  cfg.ReadTimeout,
		WriteTimeout: cfg.WriteTimeout,
		// Set apart from ReadTimeout, which both would otherwise follow when
		// it is raised for a slow upload.
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
}

// serve runs the HTTP server until SIGINT/SIGTERM, then shuts down gracefully.
func serve(cfg config.Config, routes http.Handler, label string) error {
	srv := newHTTPServer(cfg, routes)

	// Graceful shutdown on SIGINT/SIGTERM.
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	errCh := make(chan error, 1)
	go func() {
		log.Printf("listening on %s (%s)", cfg.Addr, label)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
	}()

	select {
	case err := <-errCh:
		return err
	case <-ctx.Done():
		log.Println("shutting down")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return srv.Shutdown(shutdownCtx)
	}
}

// speakingDeadline bounds a Speaking request row: the slowest configured
// provider call plus 30 s. Anthropic feedback and a local transcription
// service have their own timeouts.
func speakingDeadline(c config.SpeakingConfig) time.Duration {
	return c.SlowestProviderTimeout() + 30*time.Second
}
