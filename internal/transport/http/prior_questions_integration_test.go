package http_test

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"french-learning-app/internal/application"
	"french-learning-app/internal/domain"
	"french-learning-app/internal/storage/sqlite"
	transporthttp "french-learning-app/internal/transport/http"
)

// countingAnalyzer and countingExtractor stand for the providers: every call a
// real one would make is counted.
type countingAnalyzer struct{ calls atomic.Int64 }

func (c *countingAnalyzer) Name() string { return "stub:prior:v1" }
func (c *countingAnalyzer) Analyze(context.Context, *domain.Entry) (domain.AnalysisResult, error) {
	n := c.calls.Add(1)
	return domain.AnalysisResult{Category: "grammar", Explanation: fmt.Sprintf("generated explanation %d", n), Confidence: 0.8}, nil
}

type countingExtractor struct{ calls atomic.Int64 }

func (c *countingExtractor) Name() string { return "stub:prior:knowledge_extraction_v1" }
func (c *countingExtractor) Extract(context.Context, domain.ExtractionSource) (domain.ExtractionResult, error) {
	c.calls.Add(1)
	return domain.ExtractionResult{Units: []domain.ExtractedUnit{
		{Kind: domain.KindGrammar, Canonical: "depuis + présent", Statement: "Une action qui continue.", Confidence: 0.9},
		{Kind: domain.KindVocabulary, Canonical: "habiter", Statement: "Habiter : vivre quelque part.", Confidence: 0.9},
	}}, nil
}

// refusingTransport fails every request made through the default transport.
type refusingTransport struct{ calls atomic.Int64 }

func (r *refusingTransport) RoundTrip(*http.Request) (*http.Response, error) {
	r.calls.Add(1)
	return nil, errors.New("no outbound request is allowed here")
}

type priorFixture struct {
	url       string
	db        *sql.DB
	ids       []int64 // ids[1..10]
	concept   int64
	analyzer  *countingAnalyzer
	extractor *countingExtractor
	concepts  *application.ConceptService
	units     []int64
}

var priorRecords = []struct{ input, context string }{
	{"Pourquoi « depuis » avec le présent ?", ""},
	{"J'habite ici depuis trois ans, c'est juste ?", ""},
	{"Quelle différence entre « pendant » et « pour » ?", ""},
	{"Comment former le passé composé avec être ?", ""},
	{"Cette phrase est correcte ?", "Vu dans un message : je travaille depuis lundi."},
	{"Quand utiliser le subjonctif après « il faut que » ?", ""},
	{"Le mot « été » prend-il toujours des accents ?", ""},
	{"On dit « à Paris » ou « en Paris » ?", ""},
	{"Depuis quand dit-on ça ?", ""},
	{"为什么depuis后面用现在时？", ""},
}

// setupPriorQuestions stores ten records. Record 1: analyzed, not reviewed,
// extracted, one unit filed under the Concept. Record 2: analyzed and corrected
// by a person. Record 5: analyzed and rejected. The others are unanalyzed.
func setupPriorQuestions(t *testing.T) *priorFixture {
	t.Helper()
	ctx := context.Background()
	db, err := sqlite.Open(filepath.Join(t.TempDir(), "prior.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	entryRepo := sqlite.NewEntryRepository(db)
	analysisRepo := sqlite.NewAnalysisRepository(db)
	feedbackRepo := sqlite.NewFeedbackRepository(db)
	knowledgeRepo := sqlite.NewKnowledgeRepository(db)
	conceptRepo := sqlite.NewConceptRepository(db)
	f := &priorFixture{db: db, ids: make([]int64, 1), analyzer: &countingAnalyzer{}, extractor: &countingExtractor{}}
	analysisSvc := application.NewAnalysisService(entryRepo, analysisRepo, f.analyzer)
	knowledgeSvc := application.NewKnowledgeService(entryRepo, analysisRepo, feedbackRepo, knowledgeRepo, sqlite.NewAdmissionRepository(db), f.extractor)
	f.concepts = application.NewConceptService(knowledgeRepo, conceptRepo, conceptRepo)
	for _, r := range priorRecords {
		e, err := entryRepo.Create(ctx, domain.NewEntryInput{OriginalInput: r.input, OriginalContext: r.context})
		if err != nil {
			t.Fatal(err)
		}
		f.ids = append(f.ids, e.ID)
	}
	analyze := func(entry int64) *domain.Analysis {
		a, err := analysisSvc.AnalyzeEntry(ctx, entry)
		if err != nil {
			t.Fatal(err)
		}
		return a
	}
	analyze(f.ids[1])
	corrected := analyze(f.ids[2])
	text := "explication corrigée par une personne"
	if _, err := feedbackRepo.Create(ctx, corrected.ID, domain.NewFeedbackInput{Status: domain.FeedbackCorrected, CorrectedExplanation: &text}); err != nil {
		t.Fatal(err)
	}
	rejected := analyze(f.ids[5])
	if _, err := feedbackRepo.Create(ctx, rejected.ID, domain.NewFeedbackInput{Status: domain.FeedbackRejected}); err != nil {
		t.Fatal(err)
	}
	view, err := knowledgeSvc.Extract(ctx, f.ids[1])
	if err != nil {
		t.Fatal(err)
	}
	for _, u := range view.Units {
		f.units = append(f.units, u.Unit.ID)
	}
	c, _, err := f.concepts.CreateConcept(ctx, domain.ConceptIdentity{Target: "depuis + présent", PedagogicalIntent: "grammar"}, &f.units[0], true)
	if err != nil {
		t.Fatal(err)
	}
	f.concept = c.ID

	service := application.NewPriorQuestionService(entryRepo, analysisRepo, feedbackRepo, knowledgeRepo, conceptRepo)
	handler := transporthttp.NewHandler(nil, analysisSvc, nil, nil, nil, nil, knowledgeSvc, f.concepts, nil, nil,
		transporthttp.WithPriorQuestions(service))
	webDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(webDir, "index.html"), []byte("<!doctype html>"), 0o600); err != nil {
		t.Fatal(err)
	}
	wb, err := transporthttp.NewWorkbenchHandler(handler.Routes(), webDir)
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(wb)
	t.Cleanup(srv.Close)
	f.url = srv.URL
	return f
}

type priorJSON struct {
	SchemaVersion  string   `json:"schema_version"`
	Query          string   `json:"query"`
	Terms          []string `json:"terms"`
	TermsTruncated bool     `json:"terms_truncated"`
	Limit          int      `json:"limit"`
	TotalMatches   int      `json:"total_matches"`
	Truncated      bool     `json:"truncated"`
	Results        []struct {
		EntryID         int64    `json:"entry_id"`
		CreatedAt       string   `json:"created_at"`
		OriginalInput   string   `json:"original_input"`
		OriginalContext string   `json:"original_context"`
		MatchedTerms    []string `json:"matched_terms"`
		Interpretation  *struct {
			Analysis struct {
				ID       int64  `json:"id"`
				Analyzer string `json:"analyzer"`
			} `json:"analysis"`
			Effective struct {
				Resolution string `json:"resolution"`
				FeedbackID *int64 `json:"feedback_id"`
				Original   struct {
					Explanation string `json:"explanation"`
				} `json:"original"`
				Effective *struct {
					Explanation string `json:"explanation"`
				} `json:"effective"`
			} `json:"effective"`
		} `json:"interpretation"`
		Concepts []struct {
			ConceptID     int64  `json:"concept_id"`
			Target        string `json:"target"`
			State         string `json:"state"`
			UnitID        int64  `json:"unit_id"`
			UnitCanonical string `json:"unit_canonical"`
		} `json:"concepts"`
	} `json:"results"`
}

func (f *priorFixture) find(t *testing.T, q string) priorJSON {
	t.Helper()
	var out priorJSON
	libraryGet(t, f.url+"/api/prior-questions?q="+url.QueryEscape(q), http.StatusOK, &out)
	return out
}

func (p priorJSON) ids() []int64 {
	out := []int64{}
	for _, r := range p.Results {
		out = append(out, r.EntryID)
	}
	return out
}

func TestPriorQuestionsFindsRecordsWithTheirConcept(t *testing.T) {
	f := setupPriorQuestions(t)
	got := f.find(t, "depuis")
	// Records 10, 9, 2, 1 hold it in the question (newer first); 5 only in the context.
	want := []int64{f.ids[10], f.ids[9], f.ids[2], f.ids[1], f.ids[5]}
	if !reflect.DeepEqual(got.ids(), want) {
		t.Fatalf("records %v, want %v", got.ids(), want)
	}
	if got.SchemaVersion != "prior_questions_v1" || got.Limit != 10 || got.TotalMatches != 5 || got.Truncated || got.TermsTruncated {
		t.Fatalf("envelope %+v", got)
	}
	for _, q := range []string{"Dépuis", "DEPUIS", "  depuis  "} {
		again := f.find(t, q)
		if !reflect.DeepEqual(again.ids(), want) || !reflect.DeepEqual(again.Terms, []string{"depuis"}) {
			t.Fatalf("%q: records %v terms %v", q, again.ids(), again.Terms)
		}
	}
	for _, r := range got.Results {
		if r.EntryID != f.ids[1] {
			if len(r.Concepts) != 0 || r.Concepts == nil {
				t.Fatalf("record %d concepts %+v", r.EntryID, r.Concepts)
			}
			continue
		}
		if r.OriginalInput != priorRecords[0].input {
			t.Fatalf("original %q", r.OriginalInput)
		}
		if _, err := time.Parse(time.RFC3339Nano, r.CreatedAt); err != nil {
			t.Fatalf("created_at %q: %v", r.CreatedAt, err)
		}
		if len(r.Concepts) != 1 || r.Concepts[0].ConceptID != f.concept || r.Concepts[0].Target != "depuis + présent" ||
			r.Concepts[0].UnitID != f.units[0] || r.Concepts[0].UnitCanonical != "depuis + présent" || r.Concepts[0].State != "active" {
			t.Fatalf("concepts %+v", r.Concepts)
		}
	}
	if ctx := got.Results[4].OriginalContext; ctx != priorRecords[4].context {
		t.Fatalf("context %q", ctx)
	}
}

func TestPriorQuestionsShowsTheInterpretationInForce(t *testing.T) {
	f := setupPriorQuestions(t)
	got := f.find(t, "depuis")
	byID := map[int64]int{}
	for i, r := range got.Results {
		byID[r.EntryID] = i
	}
	unreviewed := got.Results[byID[f.ids[1]]].Interpretation
	if unreviewed == nil || unreviewed.Effective.Resolution != "unreviewed" || unreviewed.Effective.FeedbackID != nil || unreviewed.Analysis.Analyzer != "stub:prior:v1" {
		t.Fatalf("unreviewed %+v", unreviewed)
	}
	corrected := got.Results[byID[f.ids[2]]].Interpretation
	if corrected == nil || corrected.Effective.Resolution != "corrected" || corrected.Effective.FeedbackID == nil ||
		corrected.Effective.Effective == nil || corrected.Effective.Effective.Explanation != "explication corrigée par une personne" ||
		corrected.Effective.Original.Explanation == corrected.Effective.Effective.Explanation {
		t.Fatalf("corrected %+v", corrected)
	}
	rejected := got.Results[byID[f.ids[5]]].Interpretation
	if rejected == nil || rejected.Effective.Resolution != "rejected" || rejected.Effective.Effective != nil {
		t.Fatalf("rejected %+v", rejected)
	}
	if got.Results[byID[f.ids[9]]].Interpretation != nil {
		t.Fatal("an unanalyzed record has no interpretation")
	}
}

// A unit judged INVALID, and a unit of an extraction that is no longer current,
// file the record under nothing.
func TestPriorQuestionsListsOnlyCurrentFiling(t *testing.T) {
	f := setupPriorQuestions(t)
	ctx := context.Background()
	concepts := func() int {
		got := f.find(t, "présent")
		if len(got.Results) == 0 || got.Results[len(got.Results)-1].EntryID != f.ids[1] {
			t.Fatalf("records %v", got.ids())
		}
		return len(got.Results[len(got.Results)-1].Concepts)
	}
	// Two units of one record filed under the same Concept name it once.
	if _, err := f.concepts.ResolveSame(ctx, f.units[1], f.concept); err != nil {
		t.Fatal(err)
	}
	if n := concepts(); n != 1 {
		t.Fatalf("two units, one Concept: listed %d", n)
	}
	for _, u := range f.units {
		if _, err := f.concepts.MarkUnitInvalid(ctx, u); err != nil {
			t.Fatal(err)
		}
	}
	if n := concepts(); n != 0 {
		t.Fatalf("after INVALID: listed %d", n)
	}
}

func TestPriorQuestionsEmptyAndRefusals(t *testing.T) {
	f := setupPriorQuestions(t)
	for _, q := range []string{"néologisme", "?!"} {
		got := f.find(t, q)
		if got.Results == nil || len(got.Results) != 0 || got.Terms == nil || got.TotalMatches != 0 {
			t.Fatalf("%q: %+v", q, got)
		}
	}
	for _, q := range []string{"", "?q=", "?q=%20%20", "?q=%ff", "?q=" + strings.Repeat("a", 501)} {
		libraryGet(t, f.url+"/api/prior-questions"+q, http.StatusBadRequest, nil)
	}
	resp, err := http.Post(f.url+"/api/prior-questions", "application/json", strings.NewReader("{}"))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusMethodNotAllowed {
		t.Fatalf("POST %d", resp.StatusCode)
	}
	unwired := httptest.NewServer(transporthttp.NewHandler(nil, nil, nil, nil, nil, nil, nil, nil, nil, nil).Routes())
	t.Cleanup(unwired.Close)
	libraryGet(t, unwired.URL+"/prior-questions?q=depuis", http.StatusServiceUnavailable, nil)
}

func priorTableCounts(t *testing.T, db *sql.DB) map[string]int {
	t.Helper()
	rows, err := db.Query(`SELECT name FROM sqlite_master WHERE type = 'table'`)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for rows.Next() {
		var n string
		if err := rows.Scan(&n); err != nil {
			t.Fatal(err)
		}
		names = append(names, n)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	rows.Close()
	out := map[string]int{}
	for _, n := range names {
		var c int
		if err := db.QueryRow(`SELECT COUNT(*) FROM "` + n + `"`).Scan(&c); err != nil {
			t.Fatal(err)
		}
		out[n] = c
	}
	return out
}

func TestPriorQuestionsWritesNothingAndCallsNoProvider(t *testing.T) {
	f := setupPriorQuestions(t)
	if f.analyzer.calls.Load() != 3 || f.extractor.calls.Load() != 1 {
		t.Fatalf("the fakes are not wired: analyzer %d extractor %d", f.analyzer.calls.Load(), f.extractor.calls.Load())
	}
	before := priorTableCounts(t, f.db)
	var changesBefore, changesAfter int
	f.db.SetMaxOpenConns(1)
	if err := f.db.QueryRow(`SELECT total_changes()`).Scan(&changesBefore); err != nil {
		t.Fatal(err)
	}
	refuse := &refusingTransport{}
	client := &http.Client{Transport: &http.Transport{}}
	previous := http.DefaultTransport
	http.DefaultTransport = refuse
	defer func() { http.DefaultTransport = previous }()
	for _, q := range []string{"depuis", "Pourquoi « depuis » avec le présent ?", "néologisme"} {
		resp, err := client.Get(f.url + "/api/prior-questions?q=" + url.QueryEscape(q))
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("%q: %d", q, resp.StatusCode)
		}
	}
	if f.analyzer.calls.Load() != 3 || f.extractor.calls.Load() != 1 || refuse.calls.Load() != 0 {
		t.Fatalf("calls during lookups: analyzer %d extractor %d outbound %d", f.analyzer.calls.Load()-3, f.extractor.calls.Load()-1, refuse.calls.Load())
	}
	if err := f.db.QueryRow(`SELECT total_changes()`).Scan(&changesAfter); err != nil {
		t.Fatal(err)
	}
	if after := priorTableCounts(t, f.db); !reflect.DeepEqual(after, before) || changesAfter != changesBefore {
		t.Fatalf("rows before %v after %v; changes %d then %d", before, after, changesBefore, changesAfter)
	}
}

// The longest accepted query, in characters that encode longest, stays inside
// the 8 kB request line a proxy accepts by default.
func TestPriorQuestionsLongestQueryFitsAProxyRequestLine(t *testing.T) {
	q := strings.Repeat("😀", application.PriorQuestionsMaxQueryRunes)
	line := "GET /api/prior-questions?" + url.Values{"q": {q}}.Encode() + " HTTP/1.1\r\n"
	if len(line) > 8192 {
		t.Fatalf("request line of %d bytes", len(line))
	}
	f := setupPriorQuestions(t)
	if got := f.find(t, q); len(got.Results) != 0 {
		t.Fatalf("records %v", got.ids())
	}
}

func TestPriorQuestionsIsNotCachedAndTheQueryIsNotLogged(t *testing.T) {
	f := setupPriorQuestions(t)
	var logged bytes.Buffer
	previous := log.Writer()
	log.SetOutput(&logged)
	defer log.SetOutput(previous)
	resp, err := http.Get(f.url + "/api/prior-questions?q=motsecret")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if got := resp.Header.Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control %q", got)
	}
	if strings.Contains(logged.String(), "motsecret") {
		t.Fatalf("the query was logged: %s", logged.String())
	}
}

func TestPriorQuestionsIsNotOnThePublicDemo(t *testing.T) {
	inner := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(299) })
	for _, workbench := range []bool{false, true} {
		h := transporthttp.NewPublicDemoBoundary(inner, workbench)
		for _, p := range []string{"/prior-questions?q=depuis", "/api/prior-questions?q=depuis"} {
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, p, nil))
			if rec.Code != http.StatusNotFound {
				t.Fatalf("workbench %v GET %s: %d", workbench, p, rec.Code)
			}
		}
	}
}

// BenchmarkPriorQuestions measures one lookup over 2000 records (FLH-158 A8).
func BenchmarkPriorQuestions(b *testing.B) {
	ctx := context.Background()
	db, err := sqlite.Open(filepath.Join(b.TempDir(), "bench.db"))
	if err != nil {
		b.Fatal(err)
	}
	defer db.Close()
	entryRepo := sqlite.NewEntryRepository(db)
	analysisRepo := sqlite.NewAnalysisRepository(db)
	analyzer := &countingAnalyzer{}
	analysisSvc := application.NewAnalysisService(entryRepo, analysisRepo, analyzer)
	filler := strings.Repeat("On m'a corrigé cette phrase hier soir et je ne comprends pas la règle. ", 4)
	for i := 0; i < 2000; i++ {
		e, err := entryRepo.Create(ctx, domain.NewEntryInput{OriginalInput: fmt.Sprintf("Pourquoi « depuis » ici, exemple %d ?", i), OriginalContext: filler})
		if err != nil {
			b.Fatal(err)
		}
		if _, err := analysisSvc.AnalyzeEntry(ctx, e.ID); err != nil {
			b.Fatal(err)
		}
	}
	conceptRepo := sqlite.NewConceptRepository(db)
	service := application.NewPriorQuestionService(entryRepo, analysisRepo, sqlite.NewFeedbackRepository(db), sqlite.NewKnowledgeRepository(db), conceptRepo)
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		report, err := service.Find(ctx, "Pourquoi depuis avec le présent dans cette phrase ?")
		if err != nil {
			b.Fatal(err)
		}
		if report.TotalMatches != 2000 || len(report.Results) != 10 {
			b.Fatalf("total %d results %d", report.TotalMatches, len(report.Results))
		}
	}
}

// BenchmarkPriorQuestionsChinese is the same size of store with Chinese records
// and a Chinese question, which is looked up as pairs of characters.
func BenchmarkPriorQuestionsChinese(b *testing.B) {
	ctx := context.Background()
	db, err := sqlite.Open(filepath.Join(b.TempDir(), "bench-zh.db"))
	if err != nil {
		b.Fatal(err)
	}
	defer db.Close()
	entryRepo := sqlite.NewEntryRepository(db)
	filler := strings.Repeat("昨天晚上有人帮我改了这个句子，我不明白其中的规则。", 4)
	const question = "为什么depuis后面要用现在时而不是过去时？"
	for i := 0; i < 2000; i++ {
		if _, err := entryRepo.Create(ctx, domain.NewEntryInput{OriginalInput: fmt.Sprintf("%s 例子 %d", question, i), OriginalContext: filler}); err != nil {
			b.Fatal(err)
		}
	}
	service := application.NewPriorQuestionService(entryRepo, sqlite.NewAnalysisRepository(db), sqlite.NewFeedbackRepository(db), sqlite.NewKnowledgeRepository(db), sqlite.NewConceptRepository(db))
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		report, err := service.Find(ctx, question)
		if err != nil {
			b.Fatal(err)
		}
		if report.TotalMatches != 2000 || len(report.Results) != 10 {
			b.Fatalf("total %d results %d", report.TotalMatches, len(report.Results))
		}
	}
}
