// Command acceptsuggest is the real acceptance run for the Anthropic Concept
// suggester (R6-EXT-062), for the owner or mastermind. It sends the synthetic
// batches in batches.json (3 batches, 4 units) through the production
// suggester (SUGGESTION_PROVIDER=anthropic, ANTHROPIC_*), under hard caps, and
// judges each unit against its expected outcome.
//
//	go run ./tools/extraction/acceptsuggest -out WORK -dry-run
//	SUGGESTION_PROVIDER=anthropic ANTHROPIC_API_KEY=… ANTHROPIC_MODEL=claude-opus-5-5 \
//	  go run ./tools/extraction/acceptsuggest -out WORK -confirm-paid-calls
//
// Caps: at most -max-requests (3) and -max-usd (0.30). Before each request the
// worst case is reserved: -max-input-tokens × price-input + -max-output-tokens
// × price-output; max_tokens = -max-output-tokens is sent, so the output part
// is enforced by the API. Prices are USD per 1M tokens (defaults 4 / 20 =
// claude-opus-5-5; another model needs both -price-input and -price-output).
// Every request is recorded in WORK/ledger.jsonl (fsync) before it is sent and
// every answer in WORK/results.jsonl (fsync); a rerun skips answered batches
// and never resends one that was sent without a recorded answer ("unknown").
// The key is read from the environment only and never printed or written.
// Exit: 0 every unit judged as expected (or dry run); 1 some unit failed or a
// batch had no answer; 2 usage or setup error.
package main

import (
	"bufio"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"french-learning-app/internal/config"
	"french-learning-app/internal/domain"
	"french-learning-app/internal/llm"
	"french-learning-app/internal/llm/anthropic"
	"french-learning-app/internal/suggester"
)

//go:embed batches.json
var batchesJSON []byte

type batch struct {
	ID     string                       `json:"id"`
	Units  []domain.SuggestionUnitInput `json:"units"`
	Expect map[string]string            `json:"expect"`
}

func loadBatches() ([]batch, error) {
	var doc struct {
		Schema  string  `json:"schema"`
		Batches []batch `json:"batches"`
	}
	if err := json.Unmarshal(batchesJSON, &doc); err != nil || doc.Schema != "flh_suggester_acceptance_v1" {
		return nil, fmt.Errorf("batches.json: %v (schema %q)", err, doc.Schema)
	}
	return doc.Batches, nil
}

type caps struct {
	MaxRequests                     int
	MaxUSD, PriceInput, PriceOutput float64
	MaxInputTokens, MaxOutputTokens int
}

func (c caps) reservation() float64 {
	return (float64(c.MaxInputTokens)*c.PriceInput + float64(c.MaxOutputTokens)*c.PriceOutput) / 1e6
}

type proposal struct {
	UnitID    int64  `json:"unit_id"`
	Outcome   string `json:"outcome"`
	ConceptID *int64 `json:"concept_id"`
	Reason    string `json:"reason"`
	Judged    string `json:"judged"` // PASS | FAIL
	Expected  string `json:"expected"`
	Problem   string `json:"problem,omitempty"`
}

type result struct {
	Batch         string     `json:"batch"`
	Generator     string     `json:"generator"`
	OK            bool       `json:"ok"`
	Reason        string     `json:"reason,omitempty"`
	Proposals     []proposal `json:"proposals"`
	InputTokens   int        `json:"input_tokens"`
	OutputTokens  int        `json:"output_tokens"`
	CostUSD       float64    `json:"cost_usd"`
	CostEstimated bool       `json:"cost_estimated"`
}

type summary struct {
	Batches     int      `json:"batches"`
	AlreadyDone int      `json:"already_done"`
	Unknown     []string `json:"unknown"`
	Sent        int      `json:"sent_this_run"`
	SentTotal   int      `json:"sent_total"`
	SpentUSD    float64  `json:"spent_usd"`
	Reservation float64  `json:"reservation_usd_per_request"`
	Fits        int      `json:"requests_that_fit_worst_case"`
	Stopped     string   `json:"stopped"` // dry_run | done | max_requests | max_usd
	UnitsPassed int      `json:"units_passed"`
	UnitsTotal  int      `json:"units_total"`
}

func judge(b batch, props []domain.SuggestionProposal) ([]proposal, int) {
	out, passed := []proposal{}, 0
	for _, p := range props {
		exp := b.Expect[fmt.Sprint(p.UnitID)]
		pr := proposal{UnitID: p.UnitID, Outcome: string(p.Outcome), ConceptID: p.ConceptID, Reason: p.Reason, Expected: exp, Judged: "FAIL"}
		switch {
		case strings.HasPrefix(exp, "suggested:"):
			if p.Outcome == domain.SuggestionSuggested && p.ConceptID != nil && fmt.Sprintf("suggested:%d", *p.ConceptID) == exp {
				pr.Judged = "PASS"
			} else {
				pr.Problem = "want " + exp
			}
		case exp == "not_suggested":
			if p.Outcome != domain.SuggestionSuggested {
				pr.Judged = "PASS"
			} else {
				pr.Problem = "suggested a candidate that is only related"
			}
		default:
			pr.Problem = "no expectation for this unit"
		}
		if pr.Judged == "PASS" {
			passed++
		}
		out = append(out, pr)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].UnitID < out[j].UnitID })
	return out, passed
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

// run drives sug over the batches. sug may be nil only for a dry run.
func run(sug domain.ConceptSuggester, dir string, c caps, dryRun bool, report io.Writer) (summary, error) {
	batches, err := loadBatches()
	if err != nil {
		return summary{}, err
	}
	sum := summary{Batches: len(batches), Unknown: []string{}, Reservation: c.reservation(), Stopped: "done"}
	resPath, ledPath := filepath.Join(dir, "results.jsonl"), filepath.Join(dir, "ledger.jsonl")
	done := map[string]bool{}
	if err := readLines(resPath, func(b []byte) error {
		var r result
		if err := json.Unmarshal(b, &r); err != nil {
			return fmt.Errorf("%s: unreadable line", resPath)
		}
		done[r.Batch] = true
		sum.SpentUSD += r.CostUSD
		for _, p := range r.Proposals {
			sum.UnitsTotal++
			if p.Judged == "PASS" {
				sum.UnitsPassed++
			}
		}
		return nil
	}); err != nil {
		return sum, err
	}
	started := map[string]bool{}
	if err := readLines(ledPath, func(b []byte) error {
		var l struct{ Batch string }
		if err := json.Unmarshal(b, &l); err != nil || l.Batch == "" {
			return fmt.Errorf("%s: unreadable line", ledPath)
		}
		started[l.Batch] = true
		sum.SentTotal++
		return nil
	}); err != nil {
		return sum, err
	}
	var todo []batch
	for _, b := range batches {
		switch {
		case done[b.ID]:
			sum.AlreadyDone++
		case started[b.ID]:
			sum.Unknown = append(sum.Unknown, b.ID) // may have been billed: never resent
			sum.SpentUSD += c.reservation()
		default:
			todo = append(todo, b)
		}
	}
	for i := 0; i < len(todo) && sum.SentTotal+i < c.MaxRequests && sum.SpentUSD+float64(i+1)*c.reservation() <= c.MaxUSD+1e-12; i++ {
		sum.Fits++
	}
	if dryRun {
		sum.Stopped = "dry_run"
		fmt.Fprintf(report, "plan, worst case (the cap): %d of %d remaining batch request(s) fit under $%.2f at $%.4f reserved each\n", sum.Fits, len(todo), c.MaxUSD, c.reservation())
		return sum, nil
	}
	if sug == nil {
		return sum, errors.New("no suggester configured")
	}
	for _, b := range todo {
		if sum.SentTotal >= c.MaxRequests {
			sum.Stopped = "max_requests"
			break
		}
		if sum.SpentUSD+c.reservation() > c.MaxUSD+1e-12 {
			sum.Stopped = "max_usd"
			break
		}
		if err := appendSync(ledPath, map[string]string{"batch": b.ID}); err != nil {
			return sum, err
		}
		sum.Sent++
		sum.SentTotal++
		var usage *llm.Usage
		ctx := llm.WithUsageSink(context.Background(), func(_, _ string, u llm.Usage) { u2 := u; usage = &u2 })
		props, serr := sug.Suggest(ctx, domain.SuggestionRequest{Units: b.Units})
		r := result{Batch: b.ID, Generator: sug.Name(), OK: serr == nil, Proposals: []proposal{}}
		if serr != nil {
			r.Reason = string(llm.ReasonOf(serr))
			if r.Reason == "" && errors.Is(serr, domain.ErrValidation) {
				r.Reason = "invalid_output"
			}
			for _, u := range b.Units {
				r.Proposals = append(r.Proposals, proposal{UnitID: u.UnitID, Expected: b.Expect[fmt.Sprint(u.UnitID)], Judged: "FAIL", Problem: "no valid answer"})
			}
		} else {
			var passed int
			r.Proposals, passed = judge(b, props)
			sum.UnitsPassed += passed
		}
		sum.UnitsTotal += len(r.Proposals)
		if usage != nil && usage.Present {
			r.InputTokens, r.OutputTokens = usage.InputTokens, usage.OutputTokens
			r.CostUSD = (float64(usage.InputTokens)*c.PriceInput + float64(usage.OutputTokens)*c.PriceOutput) / 1e6
		} else {
			r.CostUSD, r.CostEstimated = c.reservation(), true
		}
		sum.SpentUSD += r.CostUSD
		if err := appendSync(resPath, r); err != nil {
			return sum, err
		}
		for _, p := range r.Proposals {
			fmt.Fprintf(report, "%s %s unit %d: %s (expected %s) %s\n", p.Judged, b.ID, p.UnitID, outcomeText(p), p.Expected, p.Problem)
		}
	}
	return sum, nil
}

func outcomeText(p proposal) string {
	if p.ConceptID != nil {
		return fmt.Sprintf("%s:%d", p.Outcome, *p.ConceptID)
	}
	if p.Outcome == "" {
		return "-"
	}
	return p.Outcome
}

func main() {
	out := flag.String("out", "", "work directory (results.jsonl, ledger.jsonl)")
	maxRequests := flag.Int("max-requests", 3, "hard cap on requests")
	maxUSD := flag.Float64("max-usd", 0.30, "hard spend cap in USD")
	priceIn := flag.Float64("price-input", 0, "USD per 1M input tokens (default 4 for claude-opus-5-5)")
	priceOut := flag.Float64("price-output", 0, "USD per 1M output tokens (default 20 for claude-opus-5-5)")
	maxIn := flag.Int("max-input-tokens", 3000, "input tokens reserved per request")
	maxOut := flag.Int("max-output-tokens", 2000, "output tokens reserved per request (sent as max_tokens)")
	dryRun := flag.Bool("dry-run", false, "plan only, send nothing")
	confirm := flag.Bool("confirm-paid-calls", false, "acknowledge that each batch is one billed provider request")
	flag.Parse()
	if *out == "" || *dryRun == *confirm || *maxRequests < 1 || *maxUSD <= 0 || *maxIn < 1 || *maxOut < 1 {
		fmt.Fprintln(os.Stderr, "usage: acceptsuggest -out WORK (-dry-run | -confirm-paid-calls) [caps]")
		os.Exit(2)
	}
	c := caps{MaxRequests: *maxRequests, MaxUSD: *maxUSD, PriceInput: *priceIn, PriceOutput: *priceOut, MaxInputTokens: *maxIn, MaxOutputTokens: *maxOut}
	var sug domain.ConceptSuggester
	if *confirm {
		cfg, err := config.Load()
		if err != nil {
			fmt.Fprintln(os.Stderr, "acceptsuggest:", err)
			os.Exit(2)
		}
		if cfg.Suggestion.Provider != config.SuggestionAnthropic {
			fmt.Fprintln(os.Stderr, "acceptsuggest: set SUGGESTION_PROVIDER=anthropic (with ANTHROPIC_API_KEY and ANTHROPIC_MODEL)")
			os.Exit(2)
		}
		if c.PriceInput == 0 && c.PriceOutput == 0 && cfg.Suggestion.Anthropic.Model != "claude-opus-5-5" {
			fmt.Fprintln(os.Stderr, "acceptsuggest: ANTHROPIC_MODEL is not claude-opus-5-5: pass -price-input and -price-output for it")
			os.Exit(2)
		}
		ac := anthropic.FromConfig(cfg.Suggestion.Anthropic)
		ac.MaxTokens = c.MaxOutputTokens
		sug = suggester.NewAnthropic(ac)
	}
	if c.PriceInput == 0 && c.PriceOutput == 0 {
		c.PriceInput, c.PriceOutput = 4, 20
	}
	if c.PriceInput <= 0 || c.PriceOutput <= 0 {
		fmt.Fprintln(os.Stderr, "acceptsuggest: both prices must be > 0")
		os.Exit(2)
	}
	if err := os.MkdirAll(*out, 0o700); err != nil {
		fmt.Fprintln(os.Stderr, "acceptsuggest:", err)
		os.Exit(2)
	}
	sum, err := run(sug, *out, c, *dryRun, os.Stdout)
	raw, _ := json.Marshal(sum)
	fmt.Println(string(raw))
	if err != nil {
		fmt.Fprintln(os.Stderr, "acceptsuggest:", err)
		os.Exit(2)
	}
	if !*dryRun && (sum.UnitsPassed != sum.UnitsTotal || len(sum.Unknown) > 0 || sum.AlreadyDone+sum.Sent < sum.Batches) {
		os.Exit(1)
	}
}
