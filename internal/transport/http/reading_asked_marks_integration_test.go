package http_test

// F38A-001: GET /reading/lessons/{id}/asked-marks end to end over SQLite with
// fixed records, units and Concepts. The providers are counting stubs: the
// route must call none of them.

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"french-learning-app/internal/application"
	"french-learning-app/internal/domain"
	"french-learning-app/internal/reading"
	"french-learning-app/internal/storage/sqlite"
	transporthttp "french-learning-app/internal/transport/http"
)

// askedExtractor returns, for each record, the units listed for its question.
type askedExtractor struct {
	calls atomic.Int64
	units map[string][]domain.ExtractedUnit
}

func (a *askedExtractor) Name() string { return "stub:asked:knowledge_extraction_v1" }
func (a *askedExtractor) Extract(_ context.Context, src domain.ExtractionSource) (domain.ExtractionResult, error) {
	a.calls.Add(1)
	return domain.ExtractionResult{Units: a.units[src.OriginalInput]}, nil
}

type askedFixture struct {
	url       string
	lesson    int64
	entries   map[string]int64 // question -> entry ID
	concepts  map[string]int64 // target -> Concept ID
	analyzer  *countingAnalyzer
	extractor *askedExtractor
}

const (
	askedQ1 = "Pourquoi « depuis » avec le présent ?"
	askedQ2 = "Que veut dire « en train de » ?"
	askedQ3 = "Chaudière, c'est masculin ?"
	askedQ4 = "« Il y a » ou « il y en a » ?"
)

// The passage: p1 holds "DÉPUIS" (upper case, accent) and "il y a"; p2 starts
// with an emoji (two UTF-16 units), holds "Il y avait" (another form, not
// "il y a"), "en train de" and "chaudière" (whose Concept has no supporting
// unit).
const askedPassage = "J’habite ici DÉPUIS 2019 ; il y a du bruit.\n\n🙂 Il y avait une panne : le technicien est en train de réparer la chaudière."

func setupAskedMarks(t *testing.T) *askedFixture {
	t.Helper()
	ctx := context.Background()
	db, err := sqlite.Open(filepath.Join(t.TempDir(), "asked.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	entryRepo := sqlite.NewEntryRepository(db)
	analysisRepo := sqlite.NewAnalysisRepository(db)
	feedbackRepo := sqlite.NewFeedbackRepository(db)
	knowledgeRepo := sqlite.NewKnowledgeRepository(db)
	conceptRepo := sqlite.NewConceptRepository(db)
	f := &askedFixture{entries: map[string]int64{}, concepts: map[string]int64{}, analyzer: &countingAnalyzer{}, extractor: &askedExtractor{units: map[string][]domain.ExtractedUnit{
		askedQ1: {{Kind: domain.KindGrammar, Canonical: "depuis + présent", Statement: "Une action qui continue.", Confidence: 0.9}},
		askedQ2: {{Kind: domain.KindGrammar, Canonical: "être en train de", Statement: "Une action en cours.", Confidence: 0.9}},
		askedQ3: {{Kind: domain.KindVocabulary, Canonical: "chaudière", Statement: "Un appareil de chauffage.", Confidence: 0.9}},
		askedQ4: {{Kind: domain.KindVocabulary, Canonical: "il y a", Statement: "Il existe.", Confidence: 0.9}},
	}}}
	analysisSvc := application.NewAnalysisService(entryRepo, analysisRepo, f.analyzer)
	knowledgeSvc := application.NewKnowledgeService(entryRepo, analysisRepo, feedbackRepo, knowledgeRepo, sqlite.NewAdmissionRepository(db), f.extractor)
	concepts := application.NewConceptService(knowledgeRepo, conceptRepo, conceptRepo)
	unitOf := map[string]int64{}
	for _, q := range []string{askedQ1, askedQ2, askedQ3, askedQ4} {
		e, err := entryRepo.Create(ctx, domain.NewEntryInput{OriginalInput: q, OriginalContext: "contexte de " + q})
		if err != nil {
			t.Fatal(err)
		}
		f.entries[q] = e.ID
		if _, err := analysisSvc.AnalyzeEntry(ctx, e.ID); err != nil {
			t.Fatal(err)
		}
		view, err := knowledgeSvc.Extract(ctx, e.ID)
		if err != nil {
			t.Fatal(err)
		}
		unitOf[q] = view.Units[0].Unit.ID
	}
	// A slice, not a map: the Concept IDs (and so the order of "concepts") must not
	// depend on map iteration order.
	for _, tq := range [][2]string{{"depuis", askedQ1}, {"en train de", askedQ2}, {"chaudière", askedQ3}, {"il y a", askedQ4}} {
		target, q := tq[0], tq[1]
		unit := unitOf[q]
		c, _, err := concepts.CreateConcept(ctx, domain.ConceptIdentity{Target: target, PedagogicalIntent: "intent " + target}, &unit, true)
		if err != nil {
			t.Fatal(err)
		}
		f.concepts[target] = c.ID
	}
	// The chaudière unit is suppressed: its Concept keeps the member but has no
	// supporting unit, so it must not be marked.
	if _, err := knowledgeSvc.AddOverride(ctx, unitOf[askedQ3], domain.NewAdmissionOverrideInput{Decision: domain.HumanAdmitSuppressed, Reason: "ignored"}); err != nil {
		t.Fatal(err)
	}

	readingSvc, err := application.NewReadingService(sqlite.NewReadingRepository(db), nil, reading.ExamplePack())
	if err != nil {
		t.Fatal(err)
	}
	lesson, err := readingSvc.CreateLesson(ctx, "La panne", askedPassage, "")
	if err != nil {
		t.Fatal(err)
	}
	f.lesson = lesson.Lesson.ID
	annotation := application.NewEffectiveAnnotationService(conceptRepo, conceptRepo)
	library := application.NewKnowledgeLibraryService(conceptRepo, knowledgeRepo, entryRepo, analysisRepo, feedbackRepo, annotation)
	handler := transporthttp.NewHandler(nil, analysisSvc, nil, nil, nil, nil, knowledgeSvc, concepts, nil, nil,
		transporthttp.WithReading(readingSvc), transporthttp.WithKnowledgeLibrary(library))
	srv := httptest.NewServer(handler.Routes())
	t.Cleanup(srv.Close)
	f.url = srv.URL
	return f
}

type askedMarksJSON struct {
	SchemaVersion  string `json:"schema_version"`
	LessonID       int64  `json:"lesson_id"`
	PassageID      int64  `json:"passage_id"`
	PassageVersion int    `json:"passage_version"`
	TermsUsed      int    `json:"terms_used"`
	TermsTotal     int    `json:"terms_total"`
	Marks          []struct {
		Segment    string  `json:"segment"`
		Start      int     `json:"start"`
		End        int     `json:"end"`
		Text       string  `json:"text"`
		ConceptIDs []int64 `json:"concept_ids"`
	} `json:"marks"`
	Concepts []struct {
		ConceptID     int64  `json:"concept_id"`
		Target        string `json:"target"`
		QuestionCount int    `json:"question_count"`
		Questions     []struct {
			EntryID         int64  `json:"entry_id"`
			UnitCanonical   string `json:"unit_canonical"`
			OriginalInput   string `json:"original_input"`
			OriginalContext string `json:"original_context"`
			CreatedAt       string `json:"created_at"`
		} `json:"questions"`
	} `json:"concepts"`
}

func getAskedMarks(t *testing.T, url string) (int, http.Header, askedMarksJSON, string) {
	t.Helper()
	res, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	var out askedMarksJSON
	if res.StatusCode == http.StatusOK {
		if err := json.Unmarshal(raw, &out); err != nil {
			t.Fatalf("decode: %v: %s", err, raw)
		}
	}
	return res.StatusCode, res.Header, out, string(raw)
}

func TestReadingAskedMarksMarksAskedStructuresOnly(t *testing.T) {
	f := setupAskedMarks(t)
	analyzed, extracted := f.analyzer.calls.Load(), f.extractor.calls.Load()
	status, header, out, raw := getAskedMarks(t, fmt.Sprintf("%s/reading/lessons/%d/asked-marks", f.url, f.lesson))
	if status != http.StatusOK {
		t.Fatalf("status %d: %s", status, raw)
	}
	if got := header.Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q", got)
	}
	if out.SchemaVersion != "reading_asked_marks_v1" || out.LessonID != f.lesson || out.PassageVersion != 1 {
		t.Fatalf("envelope: %+v", out)
	}
	type mark struct {
		Segment    string
		Start, End int
		Text       string
		IDs        []int64
	}
	var got []mark
	for _, m := range out.Marks {
		got = append(got, mark{m.Segment, m.Start, m.End, m.Text, m.ConceptIDs})
	}
	// Offsets are UTF-16: "J’habite ici " is 13 units, "🙂 " is 3.
	p2 := "🙂 Il y avait une panne : le technicien est "
	want := []mark{
		{"p1", 13, 19, "DÉPUIS", []int64{f.concepts["depuis"]}},
		{"p1", 27, 33, "il y a", []int64{f.concepts["il y a"]}},
		{"p2", len([]rune(p2)) + 1, len([]rune(p2)) + 1 + len("en train de"), "en train de", []int64{f.concepts["en train de"]}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("marks:\n got %+v\nwant %+v", got, want)
	}
	if strings.Contains(raw, "chaudière") || strings.Contains(raw, askedQ3) {
		t.Fatalf("a Concept without a supporting unit was marked or listed: %s", raw)
	}
	var targets []string
	for _, c := range out.Concepts {
		targets = append(targets, c.Target)
		if c.QuestionCount != 1 || len(c.Questions) != 1 {
			t.Fatalf("questions of %s: %+v", c.Target, c)
		}
	}
	if !reflect.DeepEqual(targets, []string{"depuis", "en train de", "il y a"}) {
		t.Fatalf("concepts: %v", targets)
	}
	q := out.Concepts[0].Questions[0]
	if q.EntryID != f.entries[askedQ1] || q.OriginalInput != askedQ1 || q.OriginalContext != "contexte de "+askedQ1 || q.UnitCanonical != "depuis + présent" || q.CreatedAt == "" {
		t.Fatalf("question: %+v", q)
	}
	if f.analyzer.calls.Load() != analyzed || f.extractor.calls.Load() != extracted {
		t.Fatal("the route called a provider")
	}
}

func TestReadingAskedMarksErrors(t *testing.T) {
	f := setupAskedMarks(t)
	for path, want := range map[string]int{
		"/reading/lessons/0/asked-marks":   http.StatusBadRequest,
		"/reading/lessons/abc/asked-marks": http.StatusBadRequest,
		"/reading/lessons/999/asked-marks": http.StatusNotFound,
	} {
		if status, _, _, raw := getAskedMarks(t, f.url+path); status != want {
			t.Errorf("%s: %d, want %d: %s", path, status, want, raw)
		}
	}
	// Without the Knowledge Library the route says so instead of marking nothing.
	readingSvc, err := application.NewReadingService(nil, nil, reading.ExamplePack())
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(transporthttp.NewHandler(nil, nil, nil, nil, nil, nil, nil, nil, nil, nil, transporthttp.WithReading(readingSvc)).Routes())
	defer srv.Close()
	if status, _, _, raw := getAskedMarks(t, srv.URL+"/reading/lessons/1/asked-marks"); status != http.StatusServiceUnavailable {
		t.Fatalf("no library: %d %s", status, raw)
	}
}
