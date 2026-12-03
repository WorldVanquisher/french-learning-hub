package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"french-learning-app/internal/llm/anthropic"
	"french-learning-app/internal/suggester"
)

// R6-EXT-062 with a fake Messages API (fake/mock provider): caps, resume,
// unknown not resent, and the judge.

var opus = caps{MaxRequests: 3, MaxUSD: 0.30, PriceInput: 4, PriceOutput: 20, MaxInputTokens: 3000, MaxOutputTokens: 2000}

// answers: the expected outcome per unit when right, else the first candidate for every unit.
func fakeAPI(t *testing.T, right bool, calls *atomic.Int64, maxTokens *atomic.Int64) string {
	t.Helper()
	batches, err := loadBatches()
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var req struct {
			MaxTokens int `json:"max_tokens"`
			Messages  []struct {
				Content string `json:"content"`
			} `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		maxTokens.Store(int64(req.MaxTokens))
		var items []map[string]any
		for _, b := range batches {
			for _, u := range b.Units {
				if !strings.Contains(req.Messages[0].Content, `"unit_id":`+itoa(u.UnitID)+`,`) {
					continue
				}
				exp := b.Expect[itoa(u.UnitID)]
				item := map[string]any{"unit_id": u.UnitID, "outcome": "no_suitable_candidate", "concept_id": nil, "reason": "Only related."}
				if !right || strings.HasPrefix(exp, "suggested:") {
					cid := u.Candidates[0].ConceptID
					if right {
						cid = atoi(strings.TrimPrefix(exp, "suggested:"))
					}
					item = map[string]any{"unit_id": u.UnitID, "outcome": "suggested", "concept_id": cid, "reason": "Same objective."}
				}
				items = append(items, item)
			}
		}
		b, _ := json.Marshal(map[string]any{"content": []any{map[string]any{"type": "tool_use", "name": "record_concept_suggestions",
			"input": map[string]any{"suggestions": items}}}, "stop_reason": "tool_use", "usage": map[string]any{"input_tokens": 1200, "output_tokens": 150}})
		_, _ = w.Write(b)
	}))
	t.Cleanup(srv.Close)
	return srv.URL
}

func itoa(n int64) string { b, _ := json.Marshal(n); return string(b) }
func atoi(s string) int64 {
	var n int64
	_ = json.Unmarshal([]byte(s), &n)
	return n
}

func sugFor(url string, maxOut int) *suggester.Anthropic {
	return suggester.NewAnthropic(anthropic.Config{APIKey: "sk-ant-fake", Model: "claude-opus-5-5", BaseURL: url, MaxTokens: maxOut, Logf: func(string, ...any) {}})
}

func TestDryRunPlansAllThreeUnderTheCap(t *testing.T) {
	var out bytes.Buffer
	sum, err := run(nil, t.TempDir(), opus, true, &out)
	if err != nil || sum.Fits != 3 || sum.Stopped != "dry_run" || sum.Sent != 0 || sum.Reservation != 0.052 {
		t.Fatalf("%+v %v", sum, err)
	}
	if !strings.Contains(out.String(), "3 of 3 remaining batch request(s) fit under $0.30 at $0.0520") {
		t.Fatal(out.String())
	}
}

func TestRightAnswersPassAndResumeSendsNothing(t *testing.T) {
	var calls, mt atomic.Int64
	url := fakeAPI(t, true, &calls, &mt)
	dir := t.TempDir()
	sum, err := run(sugFor(url, opus.MaxOutputTokens), dir, opus, false, io.Discard)
	if err != nil || sum.Sent != 3 || sum.UnitsPassed != 4 || sum.UnitsTotal != 4 || mt.Load() != 2000 {
		t.Fatalf("%+v %v max_tokens=%d", sum, err, mt.Load())
	}
	if d := sum.SpentUSD - 3*0.0078; d > 1e-9 || d < -1e-9 { // 3 × (1,200 × $4 + 150 × $20) per 1M
		t.Fatalf("spent %v", sum.SpentUSD)
	}
	again, err := run(sugFor(url, 2000), dir, opus, false, io.Discard)
	if err != nil || again.Sent != 0 || again.AlreadyDone != 3 || calls.Load() != 3 || again.UnitsPassed != 4 {
		t.Fatalf("resume %+v %v calls=%d", again, err, calls.Load())
	}
}

func TestWrongAnswersFailTheRelatedOnlyBatch(t *testing.T) {
	var calls, mt atomic.Int64
	sum, err := run(sugFor(fakeAPI(t, false, &calls, &mt), 2000), t.TempDir(), opus, false, io.Discard)
	if err != nil || sum.UnitsTotal != 4 || sum.UnitsPassed >= 4 {
		t.Fatalf("%+v %v", sum, err)
	}
}

func TestCapsAndUnknownAreNeverResent(t *testing.T) {
	var calls, mt atomic.Int64
	url := fakeAPI(t, true, &calls, &mt)
	dir := t.TempDir()
	// A batch sent earlier without a recorded answer.
	if err := os.WriteFile(filepath.Join(dir, "ledger.jsonl"), []byte(`{"batch":"b1-same-objective"}`+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	tight := opus
	tight.MaxUSD = 0.11 // unknown counts 0.052; one more 0.052 fits, a second would not
	sum, err := run(sugFor(url, 2000), dir, tight, false, io.Discard)
	if err != nil || sum.Sent != 1 || sum.Stopped != "max_usd" || len(sum.Unknown) != 1 || calls.Load() != 1 {
		t.Fatalf("%+v %v calls=%d", sum, err, calls.Load())
	}
	led, _ := os.ReadFile(filepath.Join(dir, "ledger.jsonl"))
	if strings.Count(string(led), "b1-same-objective") != 1 {
		t.Fatalf("unknown batch resent: %s", led)
	}
	few := opus
	few.MaxRequests = 2
	sum, _ = run(sugFor(url, 2000), dir, few, false, io.Discard)
	if sum.Sent != 0 || sum.Stopped != "max_requests" {
		t.Fatalf("max requests: %+v", sum)
	}
}
