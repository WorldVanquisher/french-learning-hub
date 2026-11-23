// Command acceptreading is the real acceptance run for the Anthropic reading
// exercise generator (ANT-006), for the owner or mastermind. It asks the
// production generator (READING_PROVIDER=anthropic, ANTHROPIC_*) for one
// exercise for each of two passages of the embedded reading pack
// (internal/reading/pack, authored practice text, no learner data), under hard
// caps, and judges every exercise against the Exam Reading v1 contract
// independently of the generator's own validation.
//
//	go run ./tools/extraction/acceptreading -out WORK -dry-run
//	READING_PROVIDER=anthropic ANTHROPIC_API_KEY=… ANTHROPIC_MODEL=claude-opus-5-5 \
//	  go run ./tools/extraction/acceptreading -out WORK -confirm-paid-calls
//
// Judgement per passage (all must hold for PASS):
//   - json: the model called the output tool once with a JSON object that
//     decodes strictly into the reading_exercise schema (no unknown fields);
//   - evidence: every evidence item names a paragraph of the passage and its
//     excerpt occurs exactly once in that paragraph (byte-for-byte);
//   - items: 2 to 5 items; exactly one main_idea, at least one detail, at most
//     one inference; 1 to 3 evidence items and 0 to 3 accepted alternatives
//     per item; question, reference answer and both explanations non-empty;
//   - provenance: the generator names itself anthropic:<model>:reading_exercise_v1.
//
// Caps: at most -max-requests (2) and -max-usd (0.30). Before each request the
// worst case is reserved: -max-input-tokens × price-input + -max-output-tokens
// × price-output; max_tokens = -max-output-tokens is sent, so the output part
// is enforced by the API (thinking counts as output). Prices are USD per 1M
// tokens (defaults 4 / 20 = claude-opus-5-5; another model needs both
// -price-input and -price-output). Every request is recorded in
// WORK/ledger.jsonl (fsync) before it is sent and every answer in
// WORK/results.jsonl (fsync); a rerun skips answered passages and never resends
// one that was sent without a recorded answer ("unknown"). The key is read
// from the environment only and never printed or written.
// Each result also keeps the model's raw answer (ANT-012) in "raw": the HTTP
// status, stop_reason and content blocks (tool input as sent, text, the type of
// any other block) of a 200 answer, or the status and error type otherwise;
// the API key is scrubbed and the record is capped at 256 KiB. It holds
// authored pack text only (no learner data).
// Exit: 0 every passage PASS (or dry run); 1 some passage failed or had no
// answer; 2 usage or setup error.
package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"french-learning-app/internal/config"
	"french-learning-app/internal/domain"
	"french-learning-app/internal/llm"
	"french-learning-app/internal/llm/anthropic"
	"french-learning-app/internal/reading"
)

// defaultPassages are two pack passages of different formats; one invites an
// inference item and one does not.
var defaultPassages = []string{"rd-email-chaudiere", "rd-notice-piscine"}

type passage struct {
	ID       string
	Title    string
	Segments []domain.ReadingSegment
	// Variant names a diagnostic request change (ANT-016); "" is the
	// production request.
	Variant string
	// Rep numbers a repeated request of a confirmation run (ANT-020); 0 for
	// a single run.
	Rep int
}

// key identifies one request in the ledger and the results.
func (p passage) key() string {
	k := p.ID
	if p.Variant != "" {
		k += "@" + p.Variant
	}
	if p.Rep > 0 {
		k += fmt.Sprintf("#%d", p.Rep)
	}
	return k
}

// withRepeats expands passages into n production requests each (ANT-020);
// a confirmation run never exceeds 4 requests.
func withRepeats(passages []passage, n int) ([]passage, error) {
	var out []passage
	for _, p := range passages {
		for i := 1; i <= n; i++ {
			q := p
			q.Rep = i
			out = append(out, q)
		}
	}
	if n < 1 || len(out) > 4 {
		return nil, fmt.Errorf("%d confirmation requests; 1 to 4 allowed", len(out))
	}
	return out, nil
}

// Diagnostic variants (ANT-016, DIAG.md §4). Each changes exactly one thing in
// the request the production generator builds; decoding, validation and the
// judgement stay the production ones.
var variantRewrites = map[string]func(body map[string]any) error{
	// H1: no grammar-constrained decoding. Since D11 the production reading
	// request is already not strict, so this variant changes nothing there.
	"strict_off": func(b map[string]any) error {
		tools, ok := b["tools"].([]any)
		if !ok || len(tools) != 1 {
			return errors.New("strict_off: no tool")
		}
		tools[0].(map[string]any)["strict"] = false
		return nil
	},
	// H2: say that empty values are invalid.
	"nonempty_rule": func(b map[string]any) error {
		sys, ok := b["system"].(string)
		if !ok {
			return errors.New("nonempty_rule: no system text")
		}
		b["system"] = sys + nonemptyRule
		return nil
	},
	// H3: the same data as plain text instead of a JSON object.
	"plain_passage": func(b map[string]any) error {
		msgs, ok := b["messages"].([]any)
		if !ok || len(msgs) != 1 {
			return errors.New("plain_passage: no user message")
		}
		m := msgs[0].(map[string]any)
		var u struct {
			Task       string                  `json:"task"`
			Title      string                  `json:"title"`
			Paragraphs []domain.ReadingSegment `json:"paragraphs"`
		}
		if err := json.Unmarshal([]byte(m["content"].(string)), &u); err != nil {
			return fmt.Errorf("plain_passage: %w", err)
		}
		var sb strings.Builder
		fmt.Fprintf(&sb, "%s\n\nTitle: %s\n", u.Task, u.Title)
		for _, p := range u.Paragraphs {
			fmt.Fprintf(&sb, "\n[%s] %s\n", p.ID, p.Text)
		}
		m["content"] = sb.String()
		return nil
	},
	// H4: more thinking.
	"effort_high": func(b map[string]any) error {
		b["output_config"] = map[string]any{"effort": "high"}
		return nil
	},
}

const nonemptyRule = `

Completeness:
- Decide all the items before you call the tool.
- In every item, question, reference_answer, explanation_en and explanation_zh are non-empty, and evidence has 1 to 3 entries.
- Never call the tool with empty strings, empty lists or placeholder values: such a call is rejected.`

// variantOrder is the order of a diagnostic run.
var variantOrder = []string{"strict_off", "nonempty_rule", "plain_passage", "effort_high"}

func loadPassages(ids []string) ([]passage, error) {
	pack, err := domain.ParseReadingPack(reading.ExamplePack())
	if err != nil {
		return nil, fmt.Errorf("embedded reading pack: %w", err)
	}
	byID := map[string]domain.ReadingPackPassage{}
	for _, p := range pack.Passages {
		byID[p.ID] = p
	}
	out := []passage{}
	seen := map[string]bool{}
	for _, id := range ids {
		p, ok := byID[id]
		if !ok || seen[id] {
			return nil, fmt.Errorf("passage %q is not in the pack (or listed twice)", id)
		}
		seen[id] = true
		out = append(out, passage{ID: p.ID, Title: p.Title, Segments: p.Segments})
	}
	return out, nil
}

type caps struct {
	MaxRequests                     int
	MaxUSD, PriceInput, PriceOutput float64
	MaxInputTokens, MaxOutputTokens int
}

func (c caps) reservation() float64 {
	return (float64(c.MaxInputTokens)*c.PriceInput + float64(c.MaxOutputTokens)*c.PriceOutput) / 1e6
}

type check struct {
	Name    string `json:"name"`
	OK      bool   `json:"ok"`
	Problem string `json:"problem,omitempty"`
}

type result struct {
	Passage       string                         `json:"passage"`
	Generator     string                         `json:"generator"`
	Judged        string                         `json:"judged"` // PASS | FAIL
	Reason        string                         `json:"reason,omitempty"`
	Checks        []check                        `json:"checks"`
	Kinds         []string                       `json:"kinds"`
	Content       *domain.ReadingExerciseContent `json:"content,omitempty"`
	InputTokens   int                            `json:"input_tokens"`
	OutputTokens  int                            `json:"output_tokens"`
	CostUSD       float64                        `json:"cost_usd"`
	CostEstimated bool                           `json:"cost_estimated"`
	Variant       string                         `json:"variant,omitempty"`
	Raw           json.RawMessage                `json:"raw,omitempty"`
}

// maxRawBytes caps the raw answer kept per result.
const maxRawBytes = 256 << 10

// capture is an http.RoundTripper that keeps the last answer's body (ANT-012)
// so a failed judgement can be diagnosed. It never keeps request data.
type capture struct {
	next    http.RoundTripper
	secret  string
	mu      sync.Mutex
	variant string // ANT-016: the rewrite applied to the next requests
	status  int
	body    []byte
	seen    bool
}

func (c *capture) setVariant(v string) {
	if c == nil {
		return
	}
	c.mu.Lock()
	c.variant = v
	c.mu.Unlock()
}

func (c *capture) RoundTrip(r *http.Request) (*http.Response, error) {
	c.mu.Lock()
	variant := c.variant
	c.mu.Unlock()
	if variant != "" {
		raw, err := io.ReadAll(r.Body)
		r.Body.Close()
		if err != nil {
			return nil, err
		}
		var body map[string]any
		if err := json.Unmarshal(raw, &body); err != nil {
			return nil, fmt.Errorf("variant %s: %w", variant, err)
		}
		if err := variantRewrites[variant](body); err != nil {
			return nil, err
		}
		changed, _ := json.Marshal(body)
		r = r.Clone(r.Context())
		r.Body = io.NopCloser(bytes.NewReader(changed))
		r.ContentLength = int64(len(changed))
		r.GetBody = func() (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(changed)), nil }
	}
	resp, err := c.next.RoundTrip(r)
	if err != nil {
		return resp, err
	}
	body, rerr := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	resp.Body.Close()
	c.mu.Lock()
	c.status, c.body, c.seen = resp.StatusCode, body, true
	c.mu.Unlock()
	if rerr != nil {
		// Hand the client the same read failure it would have seen.
		resp.Body = io.NopCloser(io.MultiReader(bytes.NewReader(body), errReader{rerr}))
	} else {
		resp.Body = io.NopCloser(bytes.NewReader(body))
	}
	return resp, nil
}

type errReader struct{ err error }

func (e errReader) Read([]byte) (int, error) { return 0, e.err }

// take returns the last answer as a raw record (nil when none arrived) and
// forgets it.
func (c *capture) take() json.RawMessage {
	if c == nil {
		return nil
	}
	c.mu.Lock()
	status, body, seen := c.status, c.body, c.seen
	c.status, c.body, c.seen = 0, nil, false
	c.mu.Unlock()
	if !seen {
		return nil
	}
	rec := map[string]any{"status": status}
	var msg struct {
		StopReason string `json:"stop_reason"`
		Content    []struct {
			Type  string          `json:"type"`
			Name  string          `json:"name"`
			Input json.RawMessage `json:"input"`
			Text  string          `json:"text"`
		} `json:"content"`
		Error *struct {
			Type string `json:"type"`
		} `json:"error"`
	}
	switch {
	case json.Unmarshal(body, &msg) != nil:
		rec["unparsed_bytes"] = len(body)
	case status != http.StatusOK:
		if msg.Error != nil {
			rec["error_type"] = msg.Error.Type
		}
	default:
		rec["stop_reason"] = msg.StopReason
		blocks := []map[string]any{}
		for _, b := range msg.Content {
			blk := map[string]any{"type": b.Type}
			switch b.Type {
			case "tool_use":
				blk["name"], blk["input"] = b.Name, b.Input
			case "text":
				blk["text"] = b.Text
			}
			blocks = append(blocks, blk)
		}
		rec["content"] = blocks
	}
	raw, _ := json.Marshal(rec)
	if c.secret != "" {
		raw = bytes.ReplaceAll(raw, []byte(c.secret), []byte("[redacted]"))
	}
	if len(raw) > maxRawBytes {
		raw, _ = json.Marshal(map[string]any{"status": status, "truncated_bytes": len(raw)})
	}
	return raw
}

// capturingClient is the HTTP client the generator uses in a paid run.
func capturingClient(timeout time.Duration, secret string) (*http.Client, *capture) {
	c := &capture{next: http.DefaultTransport, secret: secret}
	return &http.Client{Timeout: timeout, Transport: c}, c
}

type summary struct {
	Passages    int      `json:"passages"`
	AlreadyDone int      `json:"already_done"`
	Unknown     []string `json:"unknown"`
	Sent        int      `json:"sent_this_run"`
	SentTotal   int      `json:"sent_total"`
	SpentUSD    float64  `json:"spent_usd"`
	Reservation float64  `json:"reservation_usd_per_request"`
	Fits        int      `json:"requests_that_fit_worst_case"`
	Stopped     string   `json:"stopped"` // dry_run | done | max_requests | max_usd
	Passed      int      `json:"passed"`
	Judged      int      `json:"judged"`
}

// judge checks one exercise against the contract, independently of
// domain.ValidateReadingExercise (which the generator has already applied).
func judge(p passage, generator, model string, c domain.ReadingExerciseContent) ([]check, []string) {
	checks := []check{{Name: "json", OK: true}}
	kinds := []string{}
	byID := map[string]string{}
	for _, s := range p.Segments {
		byID[s.ID] = s.Text
	}
	evidence := check{Name: "evidence", OK: true}
	items := check{Name: "items", OK: true}
	fail := func(ch *check, format string, a ...any) {
		if ch.OK {
			ch.OK, ch.Problem = false, fmt.Sprintf(format, a...)
		}
	}
	count := map[string]int{}
	if n := len(c.Items); n < 2 || n > 5 {
		fail(&items, "%d items, want 2 to 5", n)
	}
	for i, it := range c.Items {
		kinds = append(kinds, it.Kind)
		count[it.Kind]++
		if len(it.Evidence) < 1 || len(it.Evidence) > 3 {
			fail(&items, "item %d cites %d excerpts, want 1 to 3", i+1, len(it.Evidence))
		}
		if len(it.AcceptedAlternatives) > 3 {
			fail(&items, "item %d has %d accepted alternatives, want at most 3", i+1, len(it.AcceptedAlternatives))
		}
		for name, s := range map[string]string{"question": it.Question, "reference_answer": it.ReferenceAnswer, "explanation_en": it.ExplanationEN, "explanation_zh": it.ExplanationZH} {
			if strings.TrimSpace(s) == "" {
				fail(&items, "item %d has an empty %s", i+1, name)
			}
		}
		for k, e := range it.Evidence {
			seg, ok := byID[e.Segment]
			switch n := strings.Count(seg, e.Excerpt); {
			case !ok:
				fail(&evidence, "item %d excerpt %d cites unknown paragraph %q", i+1, k+1, e.Segment)
			case e.Excerpt == "":
				fail(&evidence, "item %d excerpt %d is empty", i+1, k+1)
			case n != 1:
				fail(&evidence, "item %d excerpt %d occurs %d times in %s, want exactly once", i+1, k+1, n, e.Segment)
			}
		}
	}
	if count[domain.ListeningMainIdea] != 1 {
		fail(&items, "%d main_idea items, want exactly 1", count[domain.ListeningMainIdea])
	}
	if count[domain.ListeningDetail] < 1 {
		fail(&items, "no detail item")
	}
	if count[domain.ListeningInference] > 1 {
		fail(&items, "%d inference items, want at most 1", count[domain.ListeningInference])
	}
	for k := range count {
		if k != domain.ListeningMainIdea && k != domain.ListeningDetail && k != domain.ListeningInference {
			fail(&items, "unknown kind %q", k)
		}
	}
	prov := check{Name: "provenance", OK: generator == "anthropic:"+model+":"+domain.ReadingExercisePromptVersion}
	if !prov.OK {
		prov.Problem = "generator " + generator
	}
	return append(checks, evidence, items, prov), kinds
}

func readLines(path string, each func([]byte) error) error {
	f, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 1<<20), 1<<24)
	for sc.Scan() {
		if len(strings.TrimSpace(sc.Text())) == 0 {
			continue
		}
		if err := each(sc.Bytes()); err != nil {
			return err
		}
	}
	return sc.Err()
}

func appendSync(path string, v any) error {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	if _, err := f.Write(append(b, '\n')); err != nil {
		return err
	}
	return f.Sync()
}

// run drives gen over the passages. gen may be nil only for a dry run.
// rawc, when set, is the transport the generator's client uses; its last answer
// is kept in each result's "raw" field.
func run(gen domain.ReadingExerciseGenerator, model string, passages []passage, dir string, c caps, dryRun bool, report io.Writer, rawc *capture) (summary, error) {
	sum := summary{Passages: len(passages), Unknown: []string{}, Reservation: c.reservation(), Stopped: "done"}
	resPath, ledPath := filepath.Join(dir, "results.jsonl"), filepath.Join(dir, "ledger.jsonl")
	done := map[string]bool{}
	if err := readLines(resPath, func(b []byte) error {
		var r result
		if err := json.Unmarshal(b, &r); err != nil || r.Passage == "" {
			return fmt.Errorf("%s: unreadable line", resPath)
		}
		done[r.Passage] = true
		sum.SpentUSD += r.CostUSD
		sum.Judged++
		if r.Judged == "PASS" {
			sum.Passed++
		}
		return nil
	}); err != nil {
		return sum, err
	}
	started := map[string]bool{}
	if err := readLines(ledPath, func(b []byte) error {
		var l struct{ Passage string }
		if err := json.Unmarshal(b, &l); err != nil || l.Passage == "" {
			return fmt.Errorf("%s: unreadable line", ledPath)
		}
		started[l.Passage] = true
		sum.SentTotal++
		return nil
	}); err != nil {
		return sum, err
	}
	var todo []passage
	for _, p := range passages {
		switch {
		case done[p.key()]:
			sum.AlreadyDone++
		case started[p.key()]:
			sum.Unknown = append(sum.Unknown, p.key()) // may have been billed: never resent
			sum.SpentUSD += c.reservation()
		default:
			todo = append(todo, p)
		}
	}
	for i := 0; i < len(todo) && sum.SentTotal+i < c.MaxRequests && sum.SpentUSD+float64(i+1)*c.reservation() <= c.MaxUSD+1e-12; i++ {
		sum.Fits++
	}
	if dryRun {
		sum.Stopped = "dry_run"
		fmt.Fprintf(report, "plan, worst case (the cap): %d of %d remaining passage request(s) fit under $%.2f at $%.4f reserved each (max_tokens %d)\n",
			sum.Fits, len(todo), c.MaxUSD, c.reservation(), c.MaxOutputTokens)
		for _, p := range todo {
			fmt.Fprintf(report, "  would send: %s (%d paragraphs)\n", p.key(), len(p.Segments))
		}
		return sum, nil
	}
	if gen == nil {
		return sum, errors.New("no generator configured")
	}
	for _, p := range todo {
		if sum.SentTotal >= c.MaxRequests {
			sum.Stopped = "max_requests"
			break
		}
		if sum.SpentUSD+c.reservation() > c.MaxUSD+1e-12 {
			sum.Stopped = "max_usd"
			break
		}
		if err := appendSync(ledPath, map[string]string{"passage": p.key()}); err != nil {
			return sum, err
		}
		sum.Sent++
		sum.SentTotal++
		var usage *llm.Usage
		ctx := llm.WithUsageSink(context.Background(), func(_, _ string, u llm.Usage) { u2 := u; usage = &u2 })
		rawc.take() // nothing from an earlier passage
		rawc.setVariant(p.Variant)
		content, gerr := gen.Generate(ctx, domain.ReadingGenerationRequest{Title: p.Title, Segments: p.Segments})
		r := result{Passage: p.key(), Variant: p.Variant, Generator: gen.Name(), Judged: "FAIL", Checks: []check{}, Kinds: []string{}, Raw: rawc.take()}
		if gerr != nil {
			r.Reason = string(llm.ReasonOf(gerr))
			if r.Reason == "" && errors.Is(gerr, domain.ErrValidation) {
				r.Reason = "invalid_output"
			}
			if errors.Is(gerr, domain.ErrOutcomeUnknown) || errors.Is(gerr, domain.ErrProviderTimeout) {
				r.Reason += " (outcome unknown)"
			}
			// The generator's own message is fixed text (no key, no passage).
			r.Checks = append(r.Checks, check{Name: "json", OK: false, Problem: gerr.Error()})
		} else {
			cc := content
			r.Content = &cc
			r.Checks, r.Kinds = judge(p, gen.Name(), model, content)
			r.Judged = "PASS"
			for _, ch := range r.Checks {
				if !ch.OK {
					r.Judged = "FAIL"
				}
			}
		}
		if usage != nil && usage.Present {
			r.InputTokens, r.OutputTokens = usage.InputTokens, usage.OutputTokens
			r.CostUSD = (float64(usage.InputTokens)*c.PriceInput + float64(usage.OutputTokens)*c.PriceOutput) / 1e6
		} else {
			r.CostUSD, r.CostEstimated = c.reservation(), true
		}
		sum.SpentUSD += r.CostUSD
		sum.Judged++
		if r.Judged == "PASS" {
			sum.Passed++
		}
		if err := appendSync(resPath, r); err != nil {
			return sum, err
		}
		fmt.Fprintf(report, "%s %s kinds=%s tokens=%d/%d cost=$%.4f%s\n", r.Judged, p.key(), strings.Join(r.Kinds, ","), r.InputTokens, r.OutputTokens, r.CostUSD, problems(r))
	}
	return sum, nil
}

func problems(r result) string {
	var out []string
	if r.Reason != "" {
		out = append(out, "reason="+r.Reason)
	}
	for _, ch := range r.Checks {
		if !ch.OK {
			out = append(out, ch.Name+": "+ch.Problem)
		}
	}
	if len(out) == 0 {
		return ""
	}
	return " — " + strings.Join(out, "; ")
}

func main() {
	out := flag.String("out", "", "work directory (results.jsonl, ledger.jsonl)")
	ids := flag.String("passages", strings.Join(defaultPassages, ","), "comma-separated pack passage ids")
	maxRequests := flag.Int("max-requests", 2, "hard cap on requests")
	maxUSD := flag.Float64("max-usd", 0.30, "hard spend cap in USD")
	priceIn := flag.Float64("price-input", 0, "USD per 1M input tokens (default 4 for claude-opus-5-5)")
	priceOut := flag.Float64("price-output", 0, "USD per 1M output tokens (default 20 for claude-opus-5-5)")
	maxIn := flag.Int("max-input-tokens", 4000, "input tokens reserved per request")
	maxOut := flag.Int("max-output-tokens", 6000, "output tokens reserved per request (sent as max_tokens; thinking counts)")
	dryRun := flag.Bool("dry-run", false, "plan only, send nothing")
	confirm := flag.Bool("confirm-paid-calls", false, "acknowledge that each passage is one billed provider request")
	repeat := flag.Int("repeat", 0, "confirmation run (ANT-020): send the production request N times per passage (default passages: both); "+
		"defaults then: -max-requests 4, -max-usd 0.20, -max-input-tokens 2500, -max-output-tokens 2000")
	variants := flag.String("variants", "", "diagnostic run (ANT-016): comma-separated variants, or \"all\" for "+strings.Join(variantOrder, ",")+
		"; defaults then: -passages rd-email-chaudiere, -max-requests 4, -max-usd 0.20, -max-input-tokens 2500, -max-output-tokens 2000")
	flag.Parse()
	set := map[string]bool{}
	flag.Visit(func(f *flag.Flag) { set[f.Name] = true })
	if *variants != "" && *repeat != 0 {
		fmt.Fprintln(os.Stderr, "acceptreading: -variants and -repeat do not combine")
		os.Exit(2)
	}
	if *variants != "" || *repeat != 0 {
		for name, v := range map[string]any{"passages": ids, "max-requests": maxRequests, "max-usd": maxUSD, "max-input-tokens": maxIn, "max-output-tokens": maxOut} {
			if set[name] {
				continue
			}
			switch p := v.(type) {
			case *string:
				if *variants != "" {
					*p = "rd-email-chaudiere"
				}
			case *int:
				*p = map[string]int{"max-requests": 4, "max-input-tokens": 2500, "max-output-tokens": 2000}[name]
			case *float64:
				*p = 0.20
			}
		}
		if *maxRequests > 4 || *maxUSD > 0.20 {
			fmt.Fprintln(os.Stderr, "acceptreading: a diagnostic or confirmation run is capped at 4 requests and $0.20")
			os.Exit(2)
		}
	}
	if *out == "" || *dryRun == *confirm || *maxRequests < 1 || *maxUSD <= 0 || *maxIn < 1 || *maxOut < 1 {
		fmt.Fprintln(os.Stderr, "usage: acceptreading -out WORK (-dry-run | -confirm-paid-calls) [-passages a,b] [caps]")
		os.Exit(2)
	}
	passages, err := loadPassages(strings.Split(*ids, ","))
	if err == nil && *variants != "" {
		passages, err = withVariants(passages, *variants)
	}
	if err == nil && *repeat != 0 {
		passages, err = withRepeats(passages, *repeat)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "acceptreading:", err)
		os.Exit(2)
	}
	c := caps{MaxRequests: *maxRequests, MaxUSD: *maxUSD, PriceInput: *priceIn, PriceOutput: *priceOut, MaxInputTokens: *maxIn, MaxOutputTokens: *maxOut}
	var gen domain.ReadingExerciseGenerator
	var rawc *capture
	model := ""
	if *confirm {
		cfg, err := config.Load()
		if err != nil {
			fmt.Fprintln(os.Stderr, "acceptreading:", err)
			os.Exit(2)
		}
		if cfg.Reading.Provider != config.ReadingAnthropic {
			fmt.Fprintln(os.Stderr, "acceptreading: set READING_PROVIDER=anthropic (with ANTHROPIC_API_KEY and ANTHROPIC_MODEL)")
			os.Exit(2)
		}
		if c.PriceInput == 0 && c.PriceOutput == 0 && cfg.Reading.Anthropic.Model != "claude-opus-5-5" {
			fmt.Fprintln(os.Stderr, "acceptreading: ANTHROPIC_MODEL is not claude-opus-5-5: pass -price-input and -price-output for it")
			os.Exit(2)
		}
		ac := anthropic.FromConfig(cfg.Reading.Anthropic)
		ac.MaxTokens = c.MaxOutputTokens
		ac.HTTPClient, rawc = capturingClient(ac.Timeout, ac.APIKey)
		gen, model = reading.NewAnthropic(ac), cfg.Reading.Anthropic.Model
	}
	if c.PriceInput == 0 && c.PriceOutput == 0 {
		c.PriceInput, c.PriceOutput = 4, 20
	}
	if c.PriceInput <= 0 || c.PriceOutput <= 0 {
		fmt.Fprintln(os.Stderr, "acceptreading: both prices must be > 0")
		os.Exit(2)
	}
	if err := os.MkdirAll(*out, 0o700); err != nil {
		fmt.Fprintln(os.Stderr, "acceptreading:", err)
		os.Exit(2)
	}
	sum, err := run(gen, model, passages, *out, c, *dryRun, os.Stdout, rawc)
	raw, _ := json.Marshal(sum)
	fmt.Println(string(raw))
	if err != nil {
		fmt.Fprintln(os.Stderr, "acceptreading:", err)
		os.Exit(2)
	}
	if !*dryRun && (sum.Passed != sum.Judged || len(sum.Unknown) > 0 || sum.AlreadyDone+sum.Sent < sum.Passages) {
		os.Exit(1)
	}
}

// withVariants expands passages into one request per (passage, variant); a
// diagnostic run never exceeds 4 requests.
func withVariants(passages []passage, list string) ([]passage, error) {
	names := strings.Split(list, ",")
	if list == "all" {
		names = variantOrder
	}
	var out []passage
	seen := map[string]bool{}
	for _, p := range passages {
		for _, v := range names {
			if _, ok := variantRewrites[v]; !ok || seen[p.ID+v] {
				return nil, fmt.Errorf("unknown or repeated variant %q (known: %s)", v, strings.Join(variantOrder, ", "))
			}
			seen[p.ID+v] = true
			q := p
			q.Variant = v
			out = append(out, q)
		}
	}
	if len(out) > 4 {
		return nil, fmt.Errorf("%d diagnostic requests; at most 4", len(out))
	}
	return out, nil
}
