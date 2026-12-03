package extractor

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"

	"french-learning-app/internal/config"
	"french-learning-app/internal/domain"
	"french-learning-app/internal/llm/anthropic"
)

// R6-EXT-056/058: knowledge_extraction_v3 (depuis/pendant classification
// rules), checked against the Anthropic and OpenAI wire formats with a fake
// provider (httptest). Real model behaviour is R6-EXT-059's acceptance run;
// these tests prove the contract plumbing, the provenance, that v2 is
// untouched, and that the fixture judge tells a right answer from a wrong one.

type dpExpect struct {
	DepuisPendantUnits string   `json:"depuis_pendant_units"` // exactly_one_grammar | none
	Mentions           []string `json:"mentions"`
}

type dpCase struct {
	ID                   string   `json:"id"`
	Kind                 string   `json:"kind"`
	OriginalInput        string   `json:"original_input"`
	OriginalContext      string   `json:"original_context"`
	EffectiveCategory    string   `json:"effective_category"`
	EffectiveExplanation string   `json:"effective_explanation"`
	Expect               dpExpect `json:"expect"`
}

func loadDPCases(t *testing.T) []dpCase {
	t.Helper()
	raw, err := os.ReadFile("testdata/depuis_pendant_v3.json")
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Schema string   `json:"schema"`
		Cases  []dpCase `json:"cases"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil || doc.Schema != "flh_depuis_pendant_fixtures_v1" || len(doc.Cases) != 6 {
		t.Fatalf("fixtures: %v schema=%q n=%d", err, doc.Schema, len(doc.Cases))
	}
	pos, neg := 0, 0
	for _, c := range doc.Cases {
		switch {
		case c.Kind == "positive" && c.Expect.DepuisPendantUnits == "exactly_one_grammar" && len(c.Expect.Mentions) > 0:
			pos++
		case c.Kind == "negative" && c.Expect.DepuisPendantUnits == "none":
			neg++
		default:
			t.Fatalf("fixture %s is inconsistent", c.ID)
		}
	}
	if pos != 4 || neg != 2 {
		t.Fatalf("want 4 positive and 2 negative cases, got %d/%d", pos, neg)
	}
	return doc.Cases
}

func (c dpCase) source() domain.ExtractionSource {
	return domain.ExtractionSource{EntryID: 1, OriginalInput: c.OriginalInput, OriginalContext: c.OriginalContext,
		EffectiveCategory: c.EffectiveCategory, EffectiveExplanation: c.EffectiveExplanation,
		Resolution: domain.ResolutionUnreviewed}
}

// judgeDP is the fixture rule (same as tools/extraction/scripts/depuis_pendant_check.py).
func judgeDP(e dpExpect, units []domain.ExtractedUnit) []string {
	var about []domain.ExtractedUnit
	for _, u := range units {
		c := strings.ToLower(u.Canonical)
		if strings.Contains(c, "depuis") || strings.Contains(c, "pendant") {
			about = append(about, u)
		}
	}
	var problems []string
	switch e.DepuisPendantUnits {
	case "none":
		for _, u := range about {
			problems = append(problems, "unexpected depuis/pendant unit "+u.Canonical)
		}
	case "exactly_one_grammar":
		if len(about) != 1 {
			problems = append(problems, "want exactly one depuis/pendant unit")
			break
		}
		if about[0].Kind != domain.KindGrammar {
			problems = append(problems, "kind "+string(about[0].Kind)+", want grammar")
		}
		for _, m := range e.Mentions {
			if !strings.Contains(strings.ToLower(about[0].Canonical), m) {
				problems = append(problems, "canonical does not name "+m)
			}
		}
	}
	return problems
}

func unitJSON(kind, canonical string) string {
	b, _ := json.Marshal(map[string]any{"kind": kind, "canonical": canonical, "statement": "A statement.", "statement_zh": "一句说明。", "example": nil, "confidence": 0.8})
	return string(b)
}

// Answers a v3-following model would give, and v2-style answers the rules exist to avoid.
var (
	dpGood = map[string][]string{
		"dp-1-contrast-present":       {unitJSON("grammar", "depuis vs pendant")},
		"dp-2-contrast-finished":      {unitJSON("grammar", "depuis vs pendant")},
		"dp-3-depuis-tense":           {unitJSON("grammar", "depuis + présent (durée en cours)")},
		"dp-4-pendant-future":         {unitJSON("grammar", "pendant + futur")},
		"dp-5-incidental-vocabulary":  {unitJSON("vocabulary", "flaque")},
		"dp-6-incidental-conjugation": {unitJSON("morphology", "s'asseoir — passé composé")},
	}
	dpBad = map[string][]string{
		"dp-1-contrast-present":       {unitJSON("usage", "depuis vs pendant")},                                        // usage, not grammar
		"dp-2-contrast-finished":      {unitJSON("grammar", "depuis + durée"), unitJSON("grammar", "pendant + durée")}, // two units
		"dp-3-depuis-tense":           {unitJSON("vocabulary", "depuis — meaning")},                                    // vocabulary (and stripped to "depuis")
		"dp-4-pendant-future":         {unitJSON("expression", "pendant")},
		"dp-5-incidental-vocabulary":  {unitJSON("vocabulary", "flaque"), unitJSON("grammar", "depuis + durée")},
		"dp-6-incidental-conjugation": {unitJSON("morphology", "s'asseoir — passé composé"), unitJSON("usage", "depuis")},
	}
)

// fakeDP answers each request with the units scripted for the case whose
// learner input is in the request, and records the system/developer text.
type fakeDP struct {
	mu      sync.Mutex
	answers map[string][]string
	cases   []dpCase
	systems []string
}

func (f *fakeDP) caseFor(body string) []string {
	for _, c := range f.cases {
		in, _ := json.Marshal(c.OriginalInput)
		if strings.Contains(body, strings.Trim(string(in), `"`)) {
			return f.answers[c.ID]
		}
	}
	return nil
}

func newHTTPTest(t *testing.T, h http.HandlerFunc) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	return srv
}

func (f *fakeDP) anthropicServer(t *testing.T) *anthropic.Config {
	t.Helper()
	srv := newHTTPTest(t, func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		var req struct {
			System string `json:"system"`
		}
		_ = json.Unmarshal(b, &req)
		f.mu.Lock()
		f.systems = append(f.systems, req.System)
		f.mu.Unlock()
		units := f.caseFor(string(b))
		if units == nil {
			http.Error(w, "unknown case", http.StatusTeapot)
			return
		}
		_, _ = io.WriteString(w, anthropicBody(`{"units":[`+strings.Join(units, ",")+`]}`))
	})
	return &anthropic.Config{APIKey: anthropicTestKey, Model: "claude-test", BaseURL: srv.URL, HTTPClient: srv.Client(), Logf: func(string, ...any) {}}
}

func TestV2InstructionIsUnchanged(t *testing.T) {
	sum := sha256.Sum256([]byte(contractV2.instruction))
	// The base (9f09c6fc) knowledge_extraction_v2 developer instruction.
	if got := hex.EncodeToString(sum[:]); got != "988f46551b39e2f9476135d4ed07f3f047488416ff6073c3c9fabc5a3f5b18fc" {
		t.Fatalf("knowledge_extraction_v2 instruction changed (sha256 %s); a changed instruction needs a new contract", got)
	}
	if contractV2.name != "knowledge_extraction_v2" || contractV3.name != "knowledge_extraction_v3" {
		t.Fatal("contract names")
	}
	if contractV3.instruction != contractV2.instruction+v3ClassificationRules {
		t.Fatal("v3 must be exactly v2 plus the classification rules")
	}
	for _, must := range []string{"depuis", "pendant", "kind grammar", "ONE grammar unit", "merely appears"} {
		if !strings.Contains(v3ClassificationRules, must) {
			t.Fatalf("v3 rules lack %q", must)
		}
	}
}

func TestV3_GoodAnswersPassTheFixtureJudge(t *testing.T) {
	cases := loadDPCases(t)
	f := &fakeDP{answers: dpGood, cases: cases}
	ex, err := NewAnthropic(*f.anthropicServer(t)).WithContract(config.ExtractorContractV3)
	if err != nil {
		t.Fatal(err)
	}
	if ex.Name() != "anthropic:claude-test:knowledge_extraction_v3" {
		t.Fatalf("provenance %q", ex.Name())
	}
	for _, c := range cases {
		res, err := ex.Extract(context.Background(), c.source())
		if err != nil {
			t.Fatalf("%s: %v", c.ID, err)
		}
		if p := judgeDP(c.Expect, res.Units); len(p) != 0 {
			t.Errorf("%s: good answer judged wrong: %v", c.ID, p)
		}
	}
	for _, s := range f.systems {
		if !strings.Contains(s, "Classification rules (knowledge_extraction_v3)") || !strings.HasSuffix(s, anthropicToolInstruction) {
			t.Fatal("v3 request lacks the rules or the tool instruction")
		}
	}
}

func TestV3_BadAnswersAreCaughtByTheFixtureJudge(t *testing.T) {
	cases := loadDPCases(t)
	f := &fakeDP{answers: dpBad, cases: cases}
	ex, _ := NewAnthropic(*f.anthropicServer(t)).WithContract(config.ExtractorContractV3)
	for _, c := range cases {
		res, err := ex.Extract(context.Background(), c.source())
		if err != nil {
			t.Fatalf("%s: %v", c.ID, err)
		}
		if p := judgeDP(c.Expect, res.Units); len(p) == 0 {
			t.Errorf("%s: a wrong answer passed the judge: %+v", c.ID, res.Units)
		}
	}
}

// v2 and v3 side by side on the same fake answers: the decoded units are the
// same (same schema and normalization); only the instruction and the
// provenance differ, and v2's request is byte-for-byte the v2 instruction.
func TestV2VersusV3_SameSchemaDifferentInstructionAndProvenance(t *testing.T) {
	cases := loadDPCases(t)
	f2 := &fakeDP{answers: dpGood, cases: cases}
	f3 := &fakeDP{answers: dpGood, cases: cases}
	v2 := NewAnthropic(*f2.anthropicServer(t)) // default contract
	v3, _ := NewAnthropic(*f3.anthropicServer(t)).WithContract(config.ExtractorContractV3)
	if v2.Name() != "anthropic:claude-test:knowledge_extraction_v2" || v3.Name() != "anthropic:claude-test:knowledge_extraction_v3" {
		t.Fatalf("names %q %q", v2.Name(), v3.Name())
	}
	for _, c := range cases {
		r2, err2 := v2.Extract(context.Background(), c.source())
		r3, err3 := v3.Extract(context.Background(), c.source())
		if err2 != nil || err3 != nil {
			t.Fatalf("%s: %v %v", c.ID, err2, err3)
		}
		j2, _ := json.Marshal(r2.Units)
		j3, _ := json.Marshal(r3.Units)
		if string(j2) != string(j3) {
			t.Fatalf("%s: decoding differs between contracts:\n%s\n%s", c.ID, j2, j3)
		}
	}
	for i := range f2.systems {
		if f2.systems[i] != developerInstruction+anthropicToolInstruction {
			t.Fatal("the v2 request is not the unchanged v2 instruction")
		}
		if f3.systems[i] != developerInstruction+v3ClassificationRules+anthropicToolInstruction {
			t.Fatal("the v3 request is not v2 + rules")
		}
	}
}

func TestOpenAIExtractor_V3InstructionAndProvenance(t *testing.T) {
	var dev string
	_, ex := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		var req responsesRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		dev = req.Input[0].Content[0].Text
		_, _ = io.WriteString(w, okResponseBody(t, unitsPayload{Units: []unitPayload{}}))
	})
	if _, err := ex.WithContract(config.ExtractorContractV3); err != nil {
		t.Fatal(err)
	}
	if ex.Name() != "openai:gpt-test:knowledge_extraction_v3" {
		t.Fatalf("name %q", ex.Name())
	}
	if _, err := ex.Extract(context.Background(), testSource()); err != nil {
		t.Fatal(err)
	}
	if dev != developerInstruction+v3ClassificationRules {
		t.Fatal("OpenAI v3 developer text must be v2 + rules")
	}
	if _, err := ex.WithContract("knowledge_extraction_v9"); err == nil {
		t.Fatal("unknown contract accepted")
	}
}

func TestFactory_ContractSelection(t *testing.T) {
	base := config.ExtractorConfig{Provider: config.ExtractorAnthropic, Anthropic: config.AnthropicConfig{APIKey: "k", Model: "claude-z", BaseURL: "https://api.anthropic.com"}}
	for contract, want := range map[string]string{
		"":                         "anthropic:claude-z:knowledge_extraction_v2",
		config.ExtractorContractV2: "anthropic:claude-z:knowledge_extraction_v2",
		config.ExtractorContractV3: "anthropic:claude-z:knowledge_extraction_v3",
	} {
		c := base
		c.Contract = contract
		ex, err := New(c)
		if err != nil || ex.Name() != want {
			t.Fatalf("contract %q: %v %v", contract, ex, err)
		}
	}
	o := config.ExtractorConfig{Provider: config.ExtractorOpenAI, OpenAIAPIKey: "k", OpenAIModel: "m", OpenAIBaseURL: "https://x", Contract: config.ExtractorContractV3}
	if ex, err := New(o); err != nil || ex.Name() != "openai:m:knowledge_extraction_v3" {
		t.Fatalf("openai v3: %v %v", ex, err)
	}
	bad := base
	bad.Contract = "knowledge_extraction_v1"
	if ex, err := New(bad); err == nil || ex != nil {
		t.Fatalf("unknown contract: %v %v", ex, err)
	}
}
