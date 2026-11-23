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
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"french-learning-app/internal/domain"
	"french-learning-app/internal/llm/anthropic"
	"french-learning-app/internal/reading"
)

// ANT-006 with a fake Messages API (fake/mock provider): caps, resume, unknown
// not resent, the judge, and max_tokens sent.

var opus = caps{MaxRequests: 2, MaxUSD: 0.30, PriceInput: 4, PriceOutput: 20, MaxInputTokens: 4000, MaxOutputTokens: 6000}

// packAnswer is the pack's own reviewed questions for the passage named in the
// request, as a model would return them (no ids, no wrong answers); mutate may
// spoil them.
func packAnswer(t *testing.T, user string, mutate func(items []map[string]any)) map[string]any {
	t.Helper()
	pack, err := domain.ParseReadingPack(reading.ExamplePack())
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range pack.Passages {
		if !strings.Contains(user, p.Segments[0].Text) {
			continue
		}
		items := []map[string]any{}
		for _, q := range p.Questions {
			items = append(items, map[string]any{"kind": q.Kind, "question": q.Question, "reference_answer": q.ReferenceAnswer,
				"accepted_alternatives": q.AcceptedAlternatives, "evidence": q.Evidence, "explanation_en": q.ExplanationEN, "explanation_zh": q.ExplanationZH})
		}
		if mutate != nil {
			mutate(items)
		}
		return map[string]any{"items": items}
	}
	t.Fatalf("no pack passage in the request")
	return nil
}

func fakeAPI(t *testing.T, mutate func(items []map[string]any), calls, maxTokens *atomic.Int64) string {
	t.Helper()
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
		var payload struct {
			Paragraphs []domain.ReadingSegment `json:"paragraphs"`
		}
		_ = json.Unmarshal([]byte(req.Messages[0].Content), &payload)
		b, _ := json.Marshal(map[string]any{"content": []any{map[string]any{"type": "tool_use", "name": "record_reading_exercise",
			"input": packAnswer(t, payload.Paragraphs[0].Text, mutate)}}, "stop_reason": "tool_use", "usage": map[string]any{"input_tokens": 1500, "output_tokens": min(2500, req.MaxTokens)}})
		_, _ = w.Write(b)
	}))
	t.Cleanup(srv.Close)
	return srv.URL
}

func genFor(url string) *reading.Anthropic {
	return reading.NewAnthropic(anthropic.Config{APIKey: "sk-ant-fake", Model: "claude-opus-5-5", BaseURL: url, MaxTokens: opus.MaxOutputTokens, Logf: func(string, ...any) {}})
}

func passages(t *testing.T) []passage {
	t.Helper()
	ps, err := loadPassages(defaultPassages)
	if err != nil || len(ps) != 2 {
		t.Fatalf("%v %v", ps, err)
	}
	return ps
}

func TestDryRunPlansBothUnderTheCap(t *testing.T) {
	var out bytes.Buffer
	sum, err := run(nil, "", passages(t), t.TempDir(), opus, true, &out, nil)
	if err != nil || sum.Fits != 2 || sum.Stopped != "dry_run" || sum.Sent != 0 || sum.Reservation != 0.136 {
		t.Fatalf("%+v %v", sum, err)
	}
	if !strings.Contains(out.String(), "2 of 2 remaining passage request(s) fit under $0.30 at $0.1360 reserved each (max_tokens 6000)") ||
		!strings.Contains(out.String(), "would send: rd-email-chaudiere") || !strings.Contains(out.String(), "would send: rd-notice-piscine") {
		t.Fatal(out.String())
	}
	if _, err := loadPassages([]string{"rd-nope"}); err == nil {
		t.Fatal("unknown passage accepted")
	}
}

func TestRightExercisesPassAndResumeSendsNothing(t *testing.T) {
	var calls, mt atomic.Int64
	url := fakeAPI(t, nil, &calls, &mt)
	dir := t.TempDir()
	var report bytes.Buffer
	sum, err := run(genFor(url), "claude-opus-5-5", passages(t), dir, opus, false, &report, nil)
	if err != nil || sum.Sent != 2 || sum.Passed != 2 || sum.Judged != 2 || mt.Load() != 6000 {
		t.Fatalf("%+v %v max_tokens=%d\n%s", sum, err, mt.Load(), report.String())
	}
	if d := sum.SpentUSD - 2*0.056; d > 1e-9 || d < -1e-9 { // 2 × (1,500 × $4 + 2,500 × $20) per 1M
		t.Fatalf("spent %v", sum.SpentUSD)
	}
	if !strings.Contains(report.String(), "PASS rd-email-chaudiere kinds=main_idea,detail,inference") || !strings.Contains(report.String(), "PASS rd-notice-piscine kinds=main_idea,detail,detail") {
		t.Fatal(report.String())
	}
	again, err := run(genFor(url), "claude-opus-5-5", passages(t), dir, opus, false, io.Discard, nil)
	if err != nil || again.Sent != 0 || again.AlreadyDone != 2 || calls.Load() != 2 || again.Passed != 2 {
		t.Fatalf("resume %+v %v calls=%d", again, err, calls.Load())
	}
	res, _ := os.ReadFile(filepath.Join(dir, "results.jsonl"))
	if strings.Contains(string(res), "sk-ant-fake") || strings.Count(string(res), `"judged":"PASS"`) != 2 {
		t.Fatalf("results: %s", res)
	}
}

func TestBrokenExercisesFail(t *testing.T) {
	cases := map[string]func(t *testing.T) string{
		"invented excerpt": func(t *testing.T) string {
			var calls, mt atomic.Int64
			return fakeAPI(t, func(items []map[string]any) {
				items[0]["evidence"] = []map[string]string{{"segment": "p1", "excerpt": "une phrase qui n'existe pas"}}
			}, &calls, &mt)
		},
		"two main ideas": func(t *testing.T) string {
			var calls, mt atomic.Int64
			return fakeAPI(t, func(items []map[string]any) { items[1]["kind"] = "main_idea" }, &calls, &mt)
		},
		"one item": fakeAPIOneItem,
	}
	for name, server := range cases {
		t.Run(name, func(t *testing.T) {
			var report bytes.Buffer
			sum, err := run(genFor(server(t)), "claude-opus-5-5", passages(t), t.TempDir(), opus, false, &report, nil)
			if err != nil || sum.Judged != 2 || sum.Passed != 0 || !strings.Contains(report.String(), "FAIL rd-email-chaudiere") ||
				!strings.Contains(report.String(), "reason=invalid_output") {
				t.Fatalf("%+v %v\n%s", sum, err, report.String())
			}
		})
	}
}

// fakeAPIOneItem answers with a single main_idea item.
func fakeAPIOneItem(t *testing.T) string {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.ReadAll(r.Body)
		input := `{"items":[{"kind":"main_idea","question":"Q ?","reference_answer":"R.","accepted_alternatives":[],"evidence":[{"segment":"p1","excerpt":"zzz"}],"explanation_en":"e","explanation_zh":"z"}]}`
		_, _ = io.WriteString(w, `{"content":[{"type":"tool_use","name":"record_reading_exercise","input":`+input+`}],"stop_reason":"tool_use","usage":{"input_tokens":10,"output_tokens":10}}`)
	}))
	t.Cleanup(srv.Close)
	return srv.URL
}

// The judge is independent of the generator's validation: it catches what the
// generator would also have refused, and a wrong provenance.
func TestJudgeIsIndependent(t *testing.T) {
	p := passages(t)[0]
	var content domain.ReadingExerciseContent
	raw, _ := json.Marshal(packAnswer(t, p.Segments[0].Text, nil))
	if err := json.Unmarshal(raw, &content); err != nil {
		t.Fatal(err)
	}
	checks, kinds := judge(p, "anthropic:claude-opus-5-5:reading_exercise_v1", "claude-opus-5-5", content)
	for _, c := range checks {
		if !c.OK {
			t.Fatalf("pack answer judged %+v", checks)
		}
	}
	if strings.Join(kinds, ",") != "main_idea,detail,inference" {
		t.Fatal(kinds)
	}
	content.Items[0].Evidence[0].Excerpt = "e"
	content.Items = append(content.Items, content.Items[2])
	checks, _ = judge(p, "openai:m:reading_exercise_v1", "claude-opus-5-5", content)
	got := map[string]bool{}
	for _, c := range checks {
		got[c.Name] = c.OK
	}
	if got["evidence"] || got["items"] || got["provenance"] || !got["json"] {
		t.Fatalf("checks = %+v", checks)
	}
}

func TestCapsAndUnknownAreNeverResent(t *testing.T) {
	var calls, mt atomic.Int64
	url := fakeAPI(t, nil, &calls, &mt)
	dir := t.TempDir()
	// A passage sent earlier without a recorded answer.
	if err := os.WriteFile(filepath.Join(dir, "ledger.jsonl"), []byte(`{"passage":"rd-email-chaudiere"}`+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	tight := opus
	tight.MaxUSD = 0.20 // unknown counts 0.136; one more 0.136 would exceed 0.20
	sum, err := run(genFor(url), "claude-opus-5-5", passages(t), dir, tight, false, io.Discard, nil)
	if err != nil || sum.Sent != 0 || sum.Stopped != "max_usd" || len(sum.Unknown) != 1 || calls.Load() != 0 {
		t.Fatalf("%+v %v calls=%d", sum, err, calls.Load())
	}
	sum, err = run(genFor(url), "claude-opus-5-5", passages(t), dir, opus, false, io.Discard, nil)
	if err != nil || sum.Sent != 1 || len(sum.Unknown) != 1 || calls.Load() != 1 {
		t.Fatalf("%+v %v calls=%d", sum, err, calls.Load())
	}
	led, _ := os.ReadFile(filepath.Join(dir, "ledger.jsonl"))
	if strings.Count(string(led), "rd-email-chaudiere") != 1 {
		t.Fatalf("unknown passage resent: %s", led)
	}
	one := opus
	one.MaxRequests = 1
	sum, _ = run(genFor(url), "claude-opus-5-5", passages(t), t.TempDir(), one, false, io.Discard, nil)
	if sum.Sent != 1 || sum.Stopped != "max_requests" || calls.Load() != 2 {
		t.Fatalf("max requests: %+v calls=%d", sum, calls.Load())
	}
}

// ANT-012: the model's raw answer is kept in results.jsonl, on FAIL as on PASS.

const capKey = "sk-ant-fake-capture-key"

func genCaptured(url string, timeout time.Duration) (*reading.Anthropic, *capture) {
	hc, c := capturingClient(timeout, capKey)
	return reading.NewAnthropic(anthropic.Config{APIKey: capKey, Model: "claude-opus-5-5", BaseURL: url, MaxTokens: 6000, Timeout: timeout,
		HTTPClient: hc, Logf: func(string, ...any) {}}), c
}

func answering(t *testing.T, status int, body string, hang time.Duration) string {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.ReadAll(r.Body)
		if hang > 0 {
			select {
			case <-time.After(hang):
			case <-r.Context().Done():
				return
			}
		}
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
	}))
	t.Cleanup(srv.Close)
	return srv.URL
}

type rawRecord struct {
	Status     int    `json:"status"`
	StopReason string `json:"stop_reason"`
	ErrorType  string `json:"error_type"`
	Content    []struct {
		Type  string `json:"type"`
		Name  string `json:"name"`
		Text  string `json:"text"`
		Input struct {
			Items []map[string]any `json:"items"`
		} `json:"input"`
	} `json:"content"`
}

func results(t *testing.T, dir string) (map[string]result, string) {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(dir, "results.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]result{}
	for _, line := range strings.Split(strings.TrimSpace(string(raw)), "\n") {
		var r result
		if err := json.Unmarshal([]byte(line), &r); err != nil {
			t.Fatal(err)
		}
		out[r.Passage] = r
	}
	return out, string(raw)
}

func TestRawAnswerIsKeptOnFailAndPass(t *testing.T) {
	one := `{"items":[{"kind":"main_idea","question":"De quoi parle le courriel ?","reference_answer":"D'une visite.","accepted_alternatives":[],"evidence":[{"segment":"p1","excerpt":"zzz"}],"explanation_en":"e","explanation_zh":"z"}]}`
	url := answering(t, 200, `{"type":"message","stop_reason":"tool_use","content":[{"type":"thinking","thinking":""},{"type":"tool_use","id":"toolu_1","name":"record_reading_exercise","input":`+one+`}],"usage":{"input_tokens":1691,"output_tokens":114}}`, 0)
	gen, c := genCaptured(url, time.Second)
	dir := t.TempDir()
	ps := passages(t)[:1]
	sum, err := run(gen, "claude-opus-5-5", ps, dir, opus, false, io.Discard, c)
	if err != nil || sum.Judged != 1 || sum.Passed != 0 {
		t.Fatalf("%+v %v", sum, err)
	}
	got, _ := results(t, dir)
	r := got["rd-email-chaudiere"]
	var rec rawRecord
	if err := json.Unmarshal(r.Raw, &rec); err != nil {
		t.Fatalf("raw %s: %v", r.Raw, err)
	}
	if r.Judged != "FAIL" || r.Reason != "invalid_output" || rec.Status != 200 || rec.StopReason != "tool_use" || len(rec.Content) != 2 ||
		rec.Content[0].Type != "thinking" || rec.Content[1].Name != "record_reading_exercise" || len(rec.Content[1].Input.Items) != 1 ||
		rec.Content[1].Input.Items[0]["question"] != "De quoi parle le courriel ?" || r.InputTokens != 1691 || r.OutputTokens != 114 {
		t.Fatalf("result %+v raw %s", r, r.Raw)
	}
	// A PASS keeps its raw answer too.
	var calls, mt atomic.Int64
	gen, c = genCaptured(fakeAPI(t, nil, &calls, &mt), time.Second)
	dir = t.TempDir()
	if sum, err := run(gen, "claude-opus-5-5", passages(t), dir, opus, false, io.Discard, c); err != nil || sum.Passed != 2 {
		t.Fatalf("%+v %v", sum, err)
	}
	got, _ = results(t, dir)
	for id, r := range got {
		var rec rawRecord
		if err := json.Unmarshal(r.Raw, &rec); err != nil || r.Judged != "PASS" || len(rec.Content) != 1 || len(rec.Content[0].Input.Items) != 3 {
			t.Fatalf("%s: %+v %s %v", id, r, r.Raw, err)
		}
	}
}

func TestRawAnswerScrubsTheKeyAndRecordsErrorsAndSilence(t *testing.T) {
	// A server that echoes the key back (it never should) has it scrubbed.
	url := answering(t, 200, `{"stop_reason":"end_turn","content":[{"type":"text","text":"key=`+capKey+`"}],"usage":{"input_tokens":5,"output_tokens":5}}`, 0)
	gen, c := genCaptured(url, time.Second)
	dir := t.TempDir()
	if _, err := run(gen, "claude-opus-5-5", passages(t)[:1], dir, opus, false, io.Discard, c); err != nil {
		t.Fatal(err)
	}
	got, file := results(t, dir)
	if strings.Contains(file, capKey) || !strings.Contains(string(got["rd-email-chaudiere"].Raw), `"text":"key=[redacted]"`) {
		t.Fatalf("results: %s", file)
	}
	// A 429 keeps the status and error type only.
	url = answering(t, 429, `{"type":"error","error":{"type":"rate_limit_error","message":"slow down"}}`, 0)
	gen, c = genCaptured(url, time.Second)
	dir = t.TempDir()
	if _, err := run(gen, "claude-opus-5-5", passages(t)[:1], dir, opus, false, io.Discard, c); err != nil {
		t.Fatal(err)
	}
	got, file = results(t, dir)
	if r := got["rd-email-chaudiere"]; string(r.Raw) != `{"error_type":"rate_limit_error","status":429}` || r.Reason != "provider_rate_limited" || strings.Contains(file, "slow down") {
		t.Fatalf("429: %+v %s", r, r.Raw)
	}
	// No answer (timeout): no raw record, and the outcome is unknown.
	url = answering(t, 200, `{}`, 2*time.Second)
	gen, c = genCaptured(url, 200*time.Millisecond)
	dir = t.TempDir()
	if _, err := run(gen, "claude-opus-5-5", passages(t)[:1], dir, opus, false, io.Discard, c); err != nil {
		t.Fatal(err)
	}
	got, _ = results(t, dir)
	if r := got["rd-email-chaudiere"]; r.Raw != nil || !strings.Contains(r.Reason, "outcome unknown") {
		t.Fatalf("timeout: %+v %s", r, r.Raw)
	}
}

// ANT-016: each diagnostic variant changes exactly its one thing on the wire;
// the run is keyed per (passage, variant), judged as usual and keeps raw.
func TestVariantsChangeOneThingEachAndAreJudged(t *testing.T) {
	var mu sync.Mutex
	bodies := []map[string]any{}
	pack, err := domain.ParseReadingPack(reading.ExamplePack())
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var b map[string]any
		_ = json.NewDecoder(r.Body).Decode(&b)
		mu.Lock()
		bodies = append(bodies, b)
		mu.Unlock()
		user := b["messages"].([]any)[0].(map[string]any)["content"].(string)
		var input map[string]any
		for _, p := range pack.Passages {
			if strings.Contains(user, p.Segments[0].Text) {
				input = packAnswer(t, p.Segments[0].Text, nil)
			}
		}
		out, _ := json.Marshal(map[string]any{"content": []any{map[string]any{"type": "tool_use", "name": "record_reading_exercise", "input": input}},
			"stop_reason": "tool_use", "usage": map[string]any{"input_tokens": 2000, "output_tokens": 1500}})
		_, _ = w.Write(out)
	}))
	t.Cleanup(srv.Close)
	email, err := loadPassages([]string{"rd-email-chaudiere"})
	if err != nil {
		t.Fatal(err)
	}
	jobs, err := withVariants(email, "all")
	if err != nil || len(jobs) != 4 {
		t.Fatalf("%v %v", jobs, err)
	}
	diag := caps{MaxRequests: 4, MaxUSD: 0.20, PriceInput: 4, PriceOutput: 20, MaxInputTokens: 2500, MaxOutputTokens: 2000}
	var plan bytes.Buffer
	if sum, err := run(nil, "", jobs, t.TempDir(), diag, true, &plan, nil); err != nil || sum.Fits != 4 || sum.Reservation != 0.05 ||
		!strings.Contains(plan.String(), "would send: rd-email-chaudiere@strict_off") || !strings.Contains(plan.String(), "would send: rd-email-chaudiere@effort_high") {
		t.Fatalf("dry run %+v %v\n%s", sum, err, plan.String())
	}
	gen, c := genCaptured(srv.URL, time.Second)
	dir := t.TempDir()
	sum, err := run(gen, "claude-opus-5-5", jobs, dir, diag, false, io.Discard, c)
	if err != nil || sum.Sent != 4 || sum.Passed != 4 || len(bodies) != 4 {
		t.Fatalf("%+v %v (%d bodies)", sum, err, len(bodies))
	}
	baseSystem := ""
	{ // the production request, for comparison
		gen0, c0 := genCaptured(srv.URL, time.Second)
		if _, err := run(gen0, "claude-opus-5-5", email, t.TempDir(), diag, false, io.Discard, c0); err != nil {
			t.Fatal(err)
		}
		baseSystem = bodies[4]["system"].(string)
	}
	base := bodies[4]
	tool := func(b map[string]any) map[string]any { return b["tools"].([]any)[0].(map[string]any) }
	user := func(b map[string]any) string { return b["messages"].([]any)[0].(map[string]any)["content"].(string) }
	// Since D11 the production reading tool is not strict, so strict_off now
	// matches the production request on that point.
	if tool(base)["strict"] != false || base["output_config"] != nil || !strings.HasPrefix(user(base), "{") {
		t.Fatalf("baseline: %v", base)
	}
	// strict_off
	if tool(bodies[0])["strict"] != false || bodies[0]["system"] != baseSystem || user(bodies[0]) != user(base) || bodies[0]["output_config"] != nil {
		t.Fatalf("strict_off: %v", bodies[0])
	}
	// nonempty_rule
	if bodies[1]["system"] != baseSystem+nonemptyRule || tool(bodies[1])["strict"] != false || user(bodies[1]) != user(base) {
		t.Fatalf("nonempty_rule: %v", bodies[1]["system"])
	}
	// plain_passage
	if u := user(bodies[2]); !strings.HasPrefix(u, "Prepare the reading exercise for this passage.\n\nTitle: Objet : visite d'entretien de la chaudière\n\n[p1] Bonjour Madame Lefèvre") ||
		!strings.Contains(u, "\n[p4] Vous pouvez aussi laisser une clé") || bodies[2]["system"] != baseSystem || tool(bodies[2])["strict"] != false {
		t.Fatalf("plain_passage: %q", u)
	}
	// effort_high
	if oc, _ := bodies[3]["output_config"].(map[string]any); oc["effort"] != "high" || bodies[3]["system"] != baseSystem || user(bodies[3]) != user(base) {
		t.Fatalf("effort_high: %v", bodies[3]["output_config"])
	}
	got, file := results(t, dir)
	for _, v := range variantOrder {
		r := got["rd-email-chaudiere@"+v]
		if r.Variant != v || r.Judged != "PASS" || r.Raw == nil {
			t.Fatalf("%s: %+v", v, r)
		}
	}
	if strings.Contains(file, capKey) {
		t.Fatal("key in results")
	}
	led, _ := os.ReadFile(filepath.Join(dir, "ledger.jsonl"))
	if strings.Count(string(led), "@") != 4 {
		t.Fatalf("ledger: %s", led)
	}
	// A rerun sends nothing; more than 4 or unknown variants are refused.
	if again, _ := run(gen, "claude-opus-5-5", jobs, dir, diag, false, io.Discard, c); again.Sent != 0 || again.AlreadyDone != 4 {
		t.Fatalf("rerun %+v", again)
	}
	two, _ := loadPassages(defaultPassages)
	if _, err := withVariants(two, "all"); err == nil {
		t.Fatal("8 diagnostic requests accepted")
	}
	if _, err := withVariants(email, "tool_choice_any"); err == nil {
		t.Fatal("unknown variant accepted")
	}
}

// ANT-020: a confirmation run repeats the production request (no variant),
// keyed per repetition, capped at 4 requests.
func TestRepeatRunsTheProductionRequestTwicePerPassage(t *testing.T) {
	var calls, mt atomic.Int64
	url := fakeAPI(t, nil, &calls, &mt)
	jobs, err := withRepeats(passages(t), 2)
	if err != nil || len(jobs) != 4 {
		t.Fatalf("%v %v", jobs, err)
	}
	confirm := caps{MaxRequests: 4, MaxUSD: 0.20, PriceInput: 4, PriceOutput: 20, MaxInputTokens: 2500, MaxOutputTokens: 2000}
	var plan bytes.Buffer
	if sum, err := run(nil, "", jobs, t.TempDir(), confirm, true, &plan, nil); err != nil || sum.Fits != 4 ||
		!strings.Contains(plan.String(), "would send: rd-email-chaudiere#2") || !strings.Contains(plan.String(), "would send: rd-notice-piscine#1") {
		t.Fatalf("%+v %v\n%s", sum, err, plan.String())
	}
	hc, c := capturingClient(time.Second, capKey)
	gen := reading.NewAnthropic(anthropic.Config{APIKey: capKey, Model: "claude-opus-5-5", BaseURL: url, MaxTokens: 2000, Timeout: time.Second, HTTPClient: hc, Logf: func(string, ...any) {}})
	dir := t.TempDir()
	sum, err := run(gen, "claude-opus-5-5", jobs, dir, confirm, false, io.Discard, c)
	if err != nil || sum.Sent != 4 || sum.Passed != 4 || calls.Load() != 4 || mt.Load() != 2000 {
		t.Fatalf("%+v %v calls=%d", sum, err, calls.Load())
	}
	got, _ := results(t, dir)
	for _, k := range []string{"rd-email-chaudiere#1", "rd-email-chaudiere#2", "rd-notice-piscine#1", "rd-notice-piscine#2"} {
		if r := got[k]; r.Judged != "PASS" || r.Variant != "" || r.Raw == nil {
			t.Fatalf("%s: %+v", k, r)
		}
	}
	if _, err := withRepeats(passages(t), 3); err == nil {
		t.Fatal("6 requests accepted")
	}
}
