package obsidianexport_test

// FLH-159: the command reads the shapes the real handler writes. A real
// handler over a temporary SQLite database, seeded with synthetic French; the
// extractor is a stand-in and no provider is called.

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"french-learning-app/internal/analyzer"
	"french-learning-app/internal/application"
	"french-learning-app/internal/domain"
	"french-learning-app/internal/obsidianexport"
	"french-learning-app/internal/reading"
	"french-learning-app/internal/starter"
	"french-learning-app/internal/storage/sqlite"
	transporthttp "french-learning-app/internal/transport/http"
)

type extractor struct{}

func (extractor) Name() string { return "stub:obsidian:knowledge_extraction_v1" }
func (extractor) Extract(context.Context, domain.ExtractionSource) (domain.ExtractionResult, error) {
	en, zh := "to stroll", "闲逛"
	example := "Nous flânons sur les quais."
	return domain.ExtractionResult{Units: []domain.ExtractedUnit{{Kind: domain.KindVocabulary, Canonical: "flâner",
		Statement: en, Statements: domain.ExplanationVariants{EN: &en, ZH: &zh}, Example: &example, Confidence: 0.9}}}, nil
}

func send(t *testing.T, method, url, body string) map[string]any {
	t.Helper()
	req, err := http.NewRequest(method, url, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	if resp.StatusCode >= 300 {
		t.Fatalf("%s %s: %d %s", method, url, resp.StatusCode, raw)
	}
	out := map[string]any{}
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestExport_AgainstTheRealHandler(t *testing.T) {
	ctx := context.Background()
	db, err := sqlite.Open(filepath.Join(t.TempDir(), "obsidian.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	entries, analyses, feedback := sqlite.NewEntryRepository(db), sqlite.NewAnalysisRepository(db), sqlite.NewFeedbackRepository(db)
	knowledge, concepts := sqlite.NewKnowledgeRepository(db), sqlite.NewConceptRepository(db)
	knowledgeSvc := application.NewKnowledgeService(entries, analyses, feedback, knowledge, sqlite.NewAdmissionRepository(db), extractor{})
	conceptSvc := application.NewConceptService(knowledge, concepts, concepts)
	annotation := application.NewEffectiveAnnotationService(concepts, concepts)
	library := application.NewKnowledgeLibraryService(concepts, knowledge, entries, analyses, feedback, annotation)
	readingRepo := sqlite.NewReadingRepository(db)
	readingSvc, err := application.NewReadingService(readingRepo, nil, reading.ExamplePack())
	must(err)
	lesson, _, err := readingSvc.ImportExample(ctx, "rd-notice-piscine")
	must(err)
	resolver := application.NewMistakeSourceResolver(sqlite.NewListeningRepository(db), readingRepo, sqlite.NewWritingRepository(db), sqlite.NewSpeakingRepository(db))
	notebookRepo := sqlite.NewNotebookRepository(db)
	starterSvc, err := application.NewStarterService(sqlite.NewStarterRepository(db), starter.PackJSON())
	must(err)
	handler := transporthttp.NewHandler(
		application.NewEntryService(entries), application.NewAnalysisService(entries, analyses, analyzer.NewRuleBased()),
		application.NewFeedbackService(feedback), application.NewEffectiveAnalysisService(analyses, feedback),
		application.NewInventoryService(sqlite.NewInventoryRepository(db)),
		application.NewCaptureService(sqlite.NewCaptureRepository(db), application.WithSourceResolver(resolver)),
		knowledgeSvc, conceptSvc, annotation, application.NewConceptAnnotationDatasetService(annotation, knowledge, concepts),
		transporthttp.WithKnowledgeLibrary(library),
		transporthttp.WithMistakeNotebook(application.NewMistakeNotebookService(notebookRepo, resolver, entries, library)),
		transporthttp.WithVocabulary(application.NewVocabularyService(sqlite.NewVocabularyRepository(db), library)),
		transporthttp.WithLearningWeek(application.NewLearningWeekService(nil, nil, notebookRepo)),
		transporthttp.WithStarterCourse(starterSvc),
		transporthttp.WithSavedPhrases(application.NewSavedPhraseService(sqlite.NewSavedPhraseRepository(db))),
	)
	srv := httptest.NewServer(handler.Routes())
	defer srv.Close()

	const question = "Que veut dire flâner dans cette phrase ?"
	entry := send(t, http.MethodPost, srv.URL+"/entries", `{"original_input":"`+question+`","original_context":"contexte synthétique"}`)
	entryID := int64(entry["id"].(float64))
	analysis := send(t, http.MethodPost, srv.URL+"/entries/"+strconv.FormatInt(entryID, 10)+"/analysis", "")
	analysisID := strconv.FormatInt(int64(analysis["id"].(float64)), 10)
	send(t, http.MethodPost, srv.URL+"/analyses/"+analysisID+"/feedback", `{"status":"corrected","corrected_explanation_zh":"人工改过：flâner 是闲逛。"}`)
	view, err := knowledgeSvc.Extract(ctx, entryID)
	must(err)
	unitID := view.Units[0].Unit.ID
	concept, _, err := conceptSvc.CreateConcept(ctx, domain.ConceptIdentity{Target: "flâner", PedagogicalIntent: "vocabulary"}, &unitID, true)
	must(err)
	conceptID := strconv.FormatInt(concept.ID, 10)
	send(t, http.MethodPut, srv.URL+"/vocabulary/"+conceptID, `{"unit_id":`+strconv.FormatInt(unitID, 10)+`}`)
	saved := send(t, http.MethodPost, srv.URL+"/captures", `{"schema_version":"learning_capture_v1","capture_id":"obsidian-1","source":"manual","original_input":"SENTINEL-NOTEBOOK-INPUT ma réponse","original_context":"contexte","source_ref":{"type":"reading_item","record_id":`+strconv.FormatInt(lesson.Exercises[0].ID, 10)+`,"item":1}}`)
	mistakeID := strconv.FormatInt(int64(saved["entry_id"].(float64)), 10)

	// FLHR37: a word saved from the starter course's day 3 listening transcript.
	send(t, http.MethodPost, srv.URL+"/starter-course/import", "")
	var materialID, transcriptID int64
	var segments string
	must(db.QueryRow(`SELECT m.id, t.id, t.segments FROM listening_materials m JOIN listening_transcripts t ON t.material_id = m.id
		WHERE m.pack_script_id = 'flh_starter_course_v1/d03-listening'`).Scan(&materialID, &transcriptID, &segments))
	var segs []struct {
		Text string `json:"text"`
	}
	must(json.Unmarshal([]byte(segments), &segs))
	sentence := segs[0].Text
	phrase, _ := json.Marshal(map[string]any{"phrase": strings.Fields(sentence)[0], "sentence": sentence, "source_kind": "listening", "source_id": transcriptID, "position": "1"})
	phraseID := strconv.FormatInt(int64(send(t, http.MethodPost, srv.URL+"/saved-phrases", string(phrase))["item"].(map[string]any)["id"].(float64)), 10)

	vault := t.TempDir()
	if _, err := obsidianexport.Run(srv.URL, "", obsidianexport.Options{Vault: vault, Zone: "Europe/Paris"}); err != nil {
		t.Fatal(err)
	}
	read := func(rel string) string {
		t.Helper()
		b, err := os.ReadFile(filepath.Join(vault, "FLH", filepath.FromSlash(rel)))
		must(err)
		return string(b)
	}
	id := strconv.FormatInt(entryID, 10)
	for rel, wants := range map[string][]string{
		"questions/flh-question-" + id + ".md":      {"人工纠正", "人工改过：flâner 是闲逛。", "[[FLH/concepts/flh-concept-" + conceptID + "|"},
		"concepts/flh-concept-" + conceptID + ".md": {"flâner", "[[FLH/questions/flh-question-" + id + "|"},
		"flh-vocabulary.md":                         {"flâner", "闲逛", "Nous flânons sur les quais."},
		"flh-mistakes.md":                           {"记录 " + mistakeID, "reading_item", "obsidian-1"},
		"flh-week.md":                               {"Europe/Paris"},
		"flh-saved-phrases.md": {"## 收藏 " + phraseID, "听力材料 " + strconv.FormatInt(materialID, 10) + "，第 1 版（文本 " + strconv.FormatInt(transcriptID, 10) + "），第 1 行",
			"[[FLH/flh-starter|入门课第 3 天听力]]"},
		"flh-starter.md": {"flh_ids: [3]", "做过 1 天", "| 3 | "},
	} {
		body := read(rel)
		for _, w := range wants {
			if !strings.Contains(body, w) {
				t.Errorf("%s does not contain %q:\n%s", rel, w, body)
			}
		}
		for _, s := range []string{question, "SENTINEL-NOTEBOOK-INPUT", "contexte synthétique", sentence} {
			if strings.Contains(body, s) {
				t.Errorf("%s contains learner text %q", rel, s)
			}
		}
	}
}
