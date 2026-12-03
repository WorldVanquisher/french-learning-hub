package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"french-learning-app/internal/config"
	"french-learning-app/internal/extractor"
	"french-learning-app/internal/llm/anthropic"
)

// fakeAPI answers every request with one empty-units tool call and fixed usage
// (1,000 input, 300 output tokens), or with status when status != 200.
type fakeAPI struct {
	calls  atomic.Int64
	status int
}

func (f *fakeAPI) server(t *testing.T) *httptest.Server {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.calls.Add(1)
		_, _ = io.Copy(io.Discard, r.Body)
		if f.status != 0 && f.status != 200 {
			w.WriteHeader(f.status)
			_, _ = io.WriteString(w, `{"type":"error","error":{"type":"authentication_error","message":"x"}}`)
			return
		}
		_, _ = io.WriteString(w, `{"content":[{"type":"tool_use","name":"record_knowledge_units","input":{"units":[]}}],"stop_reason":"tool_use","usage":{"input_tokens":1000,"output_tokens":300}}`)
	}))
	t.Cleanup(srv.Close)
	return srv
}

func newBudgetFixture(t *testing.T, n int, f *fakeAPI) (*extractor.Anthropic, string, string) {
	t.Helper()
	srv := f.server(t)
	ex := extractor.NewAnthropic(anthropic.Config{APIKey: "k", Model: "claude-test", BaseURL: srv.URL, HTTPClient: srv.Client(), Logf: func(string, ...any) {}})
	dir := t.TempDir()
	in, _ := json.Marshal(sample())
	var lines []string
	for i := 1; i <= n; i++ {
		lines = append(lines, fmt.Sprintf(`{"id":"c%d","input":%s}`, i, in))
	}
	inPath := filepath.Join(dir, "inputs.jsonl")
	writeLines(t, inPath, lines...)
	return ex, inPath, filepath.Join(dir, "results.jsonl")
}

// Opus-like prices; reservation = 8,000 × $4/M + 16,000 × $20/M = $0.352;
// each answered request really costs 1,000 × $4/M + 300 × $20/M = $0.01.
func cfgFor(maxRequests int, maxUSD float64) BudgetConfig {
	return BudgetConfig{MaxRequests: maxRequests, MaxUSD: maxUSD, PriceInput: 4, PriceOutput: 20, MaxInputTokens: 8000, MaxOutputTokens: 16000}
}

func resultIDs(t *testing.T, path string) []string {
	t.Helper()
	var ids []string
	if err := readJSONLines(path, func(b []byte) error {
		var r BudgetResult
		if err := json.Unmarshal(b, &r); err != nil {
			return err
		}
		ids = append(ids, r.ID)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	return ids
}

func TestBudgetDryRunSendsNothing(t *testing.T) {
	f := &fakeAPI{}
	_, in, out := newBudgetFixture(t, 6, f)
	cfg := cfgFor(10, 1.0)
	cfg.DryRun = true
	var buf bytes.Buffer
	sum, err := budgetRun(nil, in, out, cfg, &buf)
	if err != nil {
		t.Fatal(err)
	}
	if f.calls.Load() != 0 || sum.Stopped != "dry_run" || sum.FitsUnderCap != 2 || sum.Sent != 0 {
		t.Fatalf("dry run: calls=%d summary=%+v", f.calls.Load(), sum)
	}
	if _, err := os.Stat(out); !os.IsNotExist(err) {
		t.Fatal("a dry run must not create the results file")
	}
	if !strings.Contains(buf.String(), `"stopped":"dry_run"`) {
		t.Fatalf("summary not printed: %s", buf.String())
	}
}

func TestBudgetStopsBeforeTheCapAndMetersRealUsage(t *testing.T) {
	f := &fakeAPI{}
	ex, in, out := newBudgetFixture(t, 6, f)
	sum, err := budgetRun(ex, in, out, cfgFor(10, 0.40), nil)
	if err != nil {
		t.Fatal(err)
	}
	// 0.01k + 0.352 ≤ 0.40 for k = 0..4: five requests, the sixth would risk the cap.
	if sum.Stopped != "max_usd" || sum.Sent != 5 || f.calls.Load() != 5 {
		t.Fatalf("summary %+v calls %d", sum, f.calls.Load())
	}
	if sum.SpentUSD > 0.40 || sum.SpentUSD < 0.0499 || sum.SpentUSD > 0.0501 {
		t.Fatalf("spent = %v, want 0.05 metered from usage", sum.SpentUSD)
	}
	var first BudgetResult
	_ = readJSONLines(out, func(b []byte) error {
		if first.ID == "" {
			_ = json.Unmarshal(b, &first)
		}
		return nil
	})
	if first.Usage == nil || first.Usage.InputTokens != 1000 || first.CostEstimated || !first.Valid {
		t.Fatalf("first result = %+v", first)
	}
}

func TestBudgetMaxRequestsThenResumeWithoutRepeats(t *testing.T) {
	f := &fakeAPI{}
	ex, in, out := newBudgetFixture(t, 5, f)
	sum, err := budgetRun(ex, in, out, cfgFor(2, 10), nil)
	if err != nil || sum.Stopped != "max_requests" || sum.Sent != 2 {
		t.Fatalf("first leg: %+v %v", sum, err)
	}
	sum, err = budgetRun(ex, in, out, cfgFor(5, 10), nil)
	if err != nil || sum.Stopped != "done" || sum.AlreadyDone != 2 || sum.Sent != 3 || sum.SentTotal != 5 {
		t.Fatalf("resume: %+v %v", sum, err)
	}
	if f.calls.Load() != 5 {
		t.Fatalf("provider calls = %d, want 5 (nothing resent)", f.calls.Load())
	}
	ids := resultIDs(t, out)
	if strings.Join(ids, ",") != "c1,c2,c3,c4,c5" {
		t.Fatalf("results = %v", ids)
	}
	if sum.SpentUSD < 0.0499 || sum.SpentUSD > 0.0501 {
		t.Fatalf("spent after resume = %v", sum.SpentUSD)
	}
	// A third run finds nothing to do and sends nothing.
	if sum, _ = budgetRun(ex, in, out, cfgFor(5, 10), nil); sum.Sent != 0 || f.calls.Load() != 5 {
		t.Fatalf("idempotent rerun: %+v", sum)
	}
}

func TestBudgetUnknownIsNotResentUnlessAsked(t *testing.T) {
	f := &fakeAPI{}
	ex, in, out := newBudgetFixture(t, 3, f)
	// The process died after sending c2: a ledger start without a result.
	writeLines(t, out+".ledger", `{"event":"start","id":"c2","at":"2026-11-22T00:00:00Z"}`)
	sum, err := budgetRun(ex, in, out, cfgFor(10, 10), nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(sum.Unknown) != 1 || sum.Unknown[0] != "c2" || sum.Sent != 2 || f.calls.Load() != 2 {
		t.Fatalf("summary %+v calls %d", sum, f.calls.Load())
	}
	// Its reservation is counted: it may have been billed.
	if sum.SpentUSD < 0.352+0.02-1e-9 || sum.SentTotal != 3 {
		t.Fatalf("spent %v sentTotal %d", sum.SpentUSD, sum.SentTotal)
	}
	cfg := cfgFor(10, 10)
	cfg.ResendUnknown = true
	sum, err = budgetRun(ex, in, out, cfg, nil)
	if err != nil || len(sum.ResentUnknown) != 1 || sum.Sent != 1 || f.calls.Load() != 3 {
		t.Fatalf("resend: %+v %v", sum, err)
	}
}

func TestBudgetRepairsATornLastLine(t *testing.T) {
	f := &fakeAPI{}
	ex, in, out := newBudgetFixture(t, 2, f)
	if _, err := budgetRun(ex, in, out, cfgFor(1, 10), nil); err != nil {
		t.Fatal(err)
	}
	fh, _ := os.OpenFile(out, os.O_APPEND|os.O_WRONLY, 0o600)
	_, _ = fh.WriteString(`{"id":"c2","valid":tr`)
	fh.Close()
	sum, err := budgetRun(ex, in, out, cfgFor(2, 10), nil)
	if err != nil || len(sum.Repaired) != 1 || sum.Repaired[0] != out {
		t.Fatalf("repair: %+v %v", sum, err)
	}
	if ids := resultIDs(t, out); strings.Join(ids, ",") != "c1,c2" {
		t.Fatalf("results = %v", ids)
	}
}

func TestBudgetProviderFailureIsARecordedResultChargedConservatively(t *testing.T) {
	f := &fakeAPI{status: http.StatusUnauthorized}
	ex, in, out := newBudgetFixture(t, 1, f)
	sum, err := budgetRun(ex, in, out, cfgFor(5, 10), nil)
	if err != nil || sum.Sent != 1 {
		t.Fatalf("%+v %v", sum, err)
	}
	var r BudgetResult
	_ = readJSONLines(out, func(b []byte) error { return json.Unmarshal(b, &r) })
	if r.Valid || r.Reason != "provider_auth_failed" || !r.CostEstimated || r.CostUSD != cfgFor(5, 10).Reservation() || r.Usage != nil {
		t.Fatalf("result = %+v", r)
	}
}

func TestBudgetConfigValidation(t *testing.T) {
	for name, c := range map[string]BudgetConfig{
		"no requests": {MaxUSD: 1, PriceInput: 1, PriceOutput: 1, MaxInputTokens: 1, MaxOutputTokens: 1},
		"no budget":   {MaxRequests: 1, PriceInput: 1, PriceOutput: 1, MaxInputTokens: 1, MaxOutputTokens: 1},
		"no price":    {MaxRequests: 1, MaxUSD: 1, MaxInputTokens: 1, MaxOutputTokens: 1},
	} {
		if c.validate() == nil {
			t.Errorf("%s accepted", name)
		}
	}
}

// R6-EXT-053: the dry run's worst-case line ($1.50 → 4 requests at $0.352
// reserved each) is joined by a labelled estimate from measured usage, which
// for the 2026-11-22 acceptance numbers (~$0.01 per request) says all 20 would
// be sent. Analysis usage, absent usage and estimated costs are ignored.
func TestBudgetDryRunEstimatesFromMeasuredUsage(t *testing.T) {
	f := &fakeAPI{}
	_, in, out := newBudgetFixture(t, 20, f)
	logPath := filepath.Join(t.TempDir(), "server.log")
	writeLines(t, logPath,
		`2026/11/22 23:01:02 provider usage: provider=anthropic model="claude-opus-5-5" contract=knowledge_extraction_v2 input_tokens=1500 output_tokens=200 cache_creation_input_tokens=0 cache_read_input_tokens=0`,
		`2026/11/22 23:01:03 provider usage: provider=anthropic model="claude-opus-5-5" contract=knowledge_extraction_v2 input_tokens=1000 output_tokens=300 cache_creation_input_tokens=0 cache_read_input_tokens=0`,
		`2026/11/22 23:01:04 provider usage: provider=anthropic model="claude-opus-5-5" contract=fr_l2_taxonomy_v1.explanation_en_zh_v1 input_tokens=90000 output_tokens=90000 cache_creation_input_tokens=0 cache_read_input_tokens=0`,
		`2026/11/22 23:01:05 provider usage: provider=anthropic model="claude-opus-5-5" contract=knowledge_extraction_v2 usage=absent`,
		`{"id":"x","valid":false,"units":[],"usage":null,"cost_usd":0.352,"cost_estimated":true}`,
		`{"id":"y","valid":true,"units":[],"usage":{"input_tokens":2000,"output_tokens":100},"cost_usd":0.01,"cost_estimated":false}`,
	)
	cfg := cfgFor(20, 1.5)
	cfg.DryRun, cfg.UsageLogs = true, []string{logPath, filepath.Join(t.TempDir(), "absent.log")}
	var notes, report bytes.Buffer
	cfg.Notes = &notes
	sum, err := budgetRun(nil, in, out, cfg, &report)
	if err != nil {
		t.Fatal(err)
	}
	if f.calls.Load() != 0 || sum.FitsUnderCap != 4 {
		t.Fatalf("worst case: calls=%d fits=%d", f.calls.Load(), sum.FitsUnderCap)
	}
	e := sum.Estimate
	// (1500×4+200×20 = $0.010) (1000×4+300×20 = $0.010) (2000×4+100×20 = $0.010) per 1M → avg $0.01
	if e == nil || e.Samples != 3 || e.AvgCostUSD == nil || fmt.Sprintf("%.4f", *e.AvgCostUSD) != "0.0100" ||
		*e.ExpectedToSend != 20 || fmt.Sprintf("%.2f", *e.RemainingUSD) != "0.20" {
		t.Fatalf("estimate = %+v", e)
	}
	n := notes.String()
	if !strings.Contains(n, "plan, worst case (the cap): 4 of 20 remaining request(s) fit under $1.50 at $0.3520 reserved each") ||
		!strings.Contains(n, "plan, estimate from measured usage (3 answered request(s), average $0.0100 each; not a cap): the 20 remaining cost about $0.2000; a run would send about 20") {
		t.Fatalf("plan lines:\n%s", n)
	}
	var js map[string]any
	if err := json.Unmarshal(report.Bytes(), &js); err != nil {
		t.Fatalf("summary is not one JSON object: %v %s", err, report.String())
	}
	if js["dry_run_requests_that_fit"] != float64(4) || js["dry_run_fit_basis"] == nil || js["dry_run_estimate"] == nil {
		t.Fatalf("summary JSON: %s", report.String())
	}
	// The real run is still capped by the worst case before each request: with
	// cheap answers it sends all 20, as the estimate said, never more than the cap.
	ex, _, _ := newBudgetFixture(t, 0, f)
	cfg.DryRun, cfg.Notes = false, nil
	run, err := budgetRun(ex, in, out, cfg, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if run.Sent != 20 || run.SpentUSD > 1.5 {
		t.Fatalf("run: %+v", run)
	}
}

// Without any measured usage the estimate says so and has no numbers; once
// answered rows are in -out they are used.
func TestBudgetDryRunEstimateNeedsMeasuredUsage(t *testing.T) {
	f := &fakeAPI{}
	ex, in, out := newBudgetFixture(t, 6, f)
	cfg := cfgFor(10, 1.0)
	cfg.DryRun = true
	var notes bytes.Buffer
	cfg.Notes = &notes
	sum, err := budgetRun(nil, in, out, cfg, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if sum.Estimate == nil || sum.Estimate.AvgCostUSD != nil || sum.Estimate.ExpectedToSend != nil ||
		!strings.Contains(notes.String(), "plan, estimate from measured usage: not available") {
		t.Fatalf("estimate = %+v notes=%s", sum.Estimate, notes.String())
	}
	run := cfgFor(2, 1.0)
	if _, err := budgetRun(ex, in, out, run, io.Discard); err != nil {
		t.Fatal(err)
	}
	notes.Reset()
	sum, err = budgetRun(nil, in, out, cfg, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	// 2 answered at $0.01; spent $0.02; 4 left, 8 more requests allowed: all 4.
	if sum.Estimate.Samples != 2 || *sum.Estimate.ExpectedToSend != 4 || sum.FitsUnderCap != 2 {
		t.Fatalf("after 2 answered: %+v fits=%d", sum.Estimate, sum.FitsUnderCap)
	}
}

// R6-EXT-059: budget-run's Anthropic extractor sends max_tokens =
// -max-output-tokens (so the reserved output ceiling is enforced by the API)
// and honours EXTRACTOR_CONTRACT.
func TestBudgetExtractorBindsMaxTokensAndContract(t *testing.T) {
	var got struct {
		MaxTokens int    `json:"max_tokens"`
		System    string `json:"system"`
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&got)
		_, _ = io.WriteString(w, `{"content":[{"type":"tool_use","name":"record_knowledge_units","input":{"units":[]}}],"stop_reason":"tool_use","usage":{"input_tokens":10,"output_tokens":5}}`)
	}))
	t.Cleanup(srv.Close)
	cfg := config.ExtractorConfig{Provider: config.ExtractorAnthropic, Contract: config.ExtractorContractV3,
		Anthropic: config.AnthropicConfig{APIKey: "k", Model: "claude-test", BaseURL: srv.URL, Timeout: 5 * time.Second}}
	ex, err := budgetExtractor(cfg, 2000)
	if err != nil {
		t.Fatal(err)
	}
	if ex.Name() != "anthropic:claude-test:knowledge_extraction_v3" {
		t.Fatalf("name %q", ex.Name())
	}
	if _, err := ex.Extract(context.Background(), sample().source()); err != nil {
		t.Fatal(err)
	}
	if got.MaxTokens != 2000 || !strings.Contains(got.System, "Classification rules (knowledge_extraction_v3)") {
		t.Fatalf("max_tokens=%d v3=%t", got.MaxTokens, strings.Contains(got.System, "knowledge_extraction_v3"))
	}
	bad := cfg
	bad.Contract = "knowledge_extraction_v9"
	if _, err := budgetExtractor(bad, 2000); err == nil {
		t.Fatal("unknown contract accepted")
	}
	off := config.ExtractorConfig{Provider: config.ExtractorDisabled}
	if ex, err := budgetExtractor(off, 2000); err != nil || ex != nil {
		t.Fatalf("disabled: %v %v", ex, err)
	}
}
