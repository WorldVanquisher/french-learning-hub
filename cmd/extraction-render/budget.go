package main

// budget-run (R6-EXT-032): the paid baseline with hard caps and resume.
//
//	extraction-render budget-run -in inputs.jsonl -out results.jsonl \
//	    -max-requests N -max-usd X -price-input P_IN -price-output P_OUT \
//	    [-max-input-tokens 8000] [-max-output-tokens 16000] \
//	    (-confirm-paid-calls | -dry-run) [-resend-unknown]
//
// Prices are USD per 1M tokens, given by the operator (no price is built in).
//
// Caps. Before each request the runner reserves that request's worst case:
// -max-input-tokens × price-input + -max-output-tokens × price-output (the
// Anthropic request's max_tokens is set to -max-output-tokens, so the output
// ceiling holds for it; default 16000, the client default).
// A request is sent only if spent + reservation ≤ -max-usd and fewer than
// -max-requests were sent in total; otherwise the run stops cleanly. Spent adds
// each answered request's real usage cost; when a request reports no usage
// (timeout, lost response) its full reservation is counted, so the cap holds.
//
// Resume. Every request appends a "start" line to OUT.ledger and fsyncs it
// before sending; every result appends a line to OUT (with usage and cost) and
// fsyncs it. A rerun with the same files skips every input already answered and
// continues. An input that was started but has no result (the process died, or
// the response was lost) is "unknown": it may have been billed, so it is not
// resent unless -resend-unknown is given (FLH: no automatic retry). A torn last
// line (interrupted write) is cut off and reported.
//
// One run at a time per -out (budget_lock.go): OUT.lock is created exclusively
// before anything is read or cut, and removed when the run ends, also on an
// error. If it exists the run stops before sending. A killed run leaves it:
// delete it after confirming that no run is still using it.
//
// -dry-run sends nothing, takes no lock and changes no file (it mentions an
// existing lock, and a torn last line it leaves for the next run): it prints the plan (inputs left, unknown, the
// reservation and how many requests fit under -max-usd). Two plan lines go to
// stderr, each labelled (R6-EXT-053): the worst case, which is what the cap
// enforces and so a lower bound on what a run sends; and an estimate from
// measured usage (answered rows already in OUT, plus any -usage-log FILE:
// budget-run results or the server's "provider usage" log lines for a
// knowledge_extraction contract), priced with -price-input/-price-output. The
// estimate is never used as a cap. The summary JSON carries both
// (dry_run_requests_that_fit stays the worst case).

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"time"

	"french-learning-app/internal/config"
	"french-learning-app/internal/domain"
	"french-learning-app/internal/extractor"
	"french-learning-app/internal/llm"
	"french-learning-app/internal/llm/anthropic"
)

// BudgetConfig holds the caps and prices of one budget run.
type BudgetConfig struct {
	MaxRequests     int
	MaxUSD          float64
	PriceInput      float64 // USD per 1M input tokens
	PriceOutput     float64 // USD per 1M output tokens
	MaxInputTokens  int
	MaxOutputTokens int
	DryRun          bool
	ResendUnknown   bool
	UsageLogs       []string  // dry run: extra files with measured usage (R6-EXT-053)
	Notes           io.Writer // dry run: the two labelled plan lines (nil: not printed)
	Now             func() time.Time
}

func (c BudgetConfig) cost(in, out int) float64 {
	return (float64(in)*c.PriceInput + float64(out)*c.PriceOutput) / 1e6
}

// Reservation is the worst case of one request.
func (c BudgetConfig) Reservation() float64 { return c.cost(c.MaxInputTokens, c.MaxOutputTokens) }

func (c BudgetConfig) validate() error {
	switch {
	case c.MaxRequests < 1:
		return errors.New("budget-run needs -max-requests ≥ 1")
	case c.MaxUSD <= 0:
		return errors.New("budget-run needs -max-usd > 0")
	case c.PriceInput <= 0 || c.PriceOutput <= 0:
		return errors.New("budget-run needs -price-input and -price-output (USD per 1M tokens) > 0")
	case c.MaxInputTokens < 1 || c.MaxOutputTokens < 1:
		return errors.New("-max-input-tokens and -max-output-tokens must be ≥ 1")
	}
	return nil
}

// BudgetResult is one line of OUT: the usual Result plus metering.
type BudgetResult struct {
	Result
	Reason        string     `json:"reason,omitempty"`
	Usage         *usageJSON `json:"usage"`
	CostUSD       float64    `json:"cost_usd"`
	CostEstimated bool       `json:"cost_estimated"`
}

type usageJSON struct {
	InputTokens  int `json:"input_tokens"`
	OutputTokens int `json:"output_tokens"`
}

type ledgerLine struct {
	Event string `json:"event"` // start
	ID    string `json:"id"`
	At    string `json:"at"`
}

// BudgetSummary is printed (and returned) at the end of every budget run.
type BudgetSummary struct {
	Inputs        int       `json:"inputs"`
	AlreadyDone   int       `json:"already_done"`
	Unknown       []string  `json:"unknown"`
	ResentUnknown []string  `json:"resent_unknown"`
	Sent          int       `json:"sent_this_run"`
	SentTotal     int       `json:"sent_total"`
	SpentUSD      float64   `json:"spent_usd"`
	ReservationUS float64   `json:"reservation_usd_per_request"`
	Stopped       string    `json:"stopped"` // done | max_requests | max_usd | dry_run
	Repaired      []string  `json:"repaired"`
	FitsUnderCap  int       `json:"dry_run_requests_that_fit,omitempty"`
	FitBasis      string    `json:"dry_run_fit_basis,omitempty"`
	Estimate      *Estimate `json:"dry_run_estimate,omitempty"`
}

// Estimate is the dry run's second plan line: what the remaining inputs would
// cost at the measured average, and how many the run would then send (the cap
// rule still reserves the worst case before each request). Nil numbers mean
// no measured usage was available.
type Estimate struct {
	Basis           string   `json:"basis"`
	Samples         int      `json:"samples"`
	AvgCostUSD      *float64 `json:"avg_cost_usd"`
	RemainingUSD    *float64 `json:"remaining_inputs_cost_usd"`
	ExpectedToSend  *int     `json:"expected_requests_sent"`
	MeasuredSources []string `json:"sources"`
}

// measuredUsage reads measured (not estimated) token counts from budget-run
// result files and from server log lines "provider usage: ... contract=
// knowledge_extraction_* input_tokens=N output_tokens=M". Other lines are
// ignored. It returns the token pairs found.
func measuredUsage(paths []string) ([][2]int, []string, error) {
	var pairs [][2]int
	var used []string
	for _, p := range paths {
		f, err := os.Open(p)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				continue
			}
			return nil, nil, err
		}
		n := 0
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 1<<20), 1<<24)
		for sc.Scan() {
			b := bytes.TrimSpace(sc.Bytes())
			if len(b) > 0 && b[0] == '{' {
				var r BudgetResult
				if json.Unmarshal(b, &r) == nil && r.Usage != nil && !r.CostEstimated {
					pairs = append(pairs, [2]int{r.Usage.InputTokens, r.Usage.OutputTokens})
					n++
				}
				continue
			}
			if m := usageLogLine.FindSubmatch(b); m != nil {
				var in, out int
				fmt.Sscan(string(m[1]), &in)
				fmt.Sscan(string(m[2]), &out)
				pairs = append(pairs, [2]int{in, out})
				n++
			}
		}
		err = sc.Err()
		f.Close()
		if err != nil {
			return nil, nil, err
		}
		if n > 0 {
			used = append(used, fmt.Sprintf("%s (%d)", p, n))
		}
	}
	return pairs, used, nil
}

var usageLogLine = regexp.MustCompile(`provider usage: .*\bcontract=knowledge_extraction_v\d+ input_tokens=(\d+) output_tokens=(\d+)\b`)

// repairTail cuts an interrupted (newline-less) last line off path.
func repairTail(path string) (bool, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) || len(data) == 0 {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if data[len(data)-1] == '\n' {
		return false, nil
	}
	cut := bytes.LastIndexByte(data, '\n') + 1
	return true, os.Truncate(path, int64(cut))
}

// hasTornTail reports whether path ends in a line without a newline.
func hasTornTail(path string) bool {
	data, err := os.ReadFile(path)
	return err == nil && len(data) > 0 && data[len(data)-1] != '\n'
}

// noteLockAndTails tells a dry run's reader what it did not touch.
func noteLockAndTails(w io.Writer, outPath, ledgerPath string) {
	if w == nil {
		return
	}
	if _, err := os.Lstat(lockPath(outPath)); err == nil {
		fmt.Fprintf(w, "note: lock file %s exists (%s): a run may be using these files, so this plan may be out of date, and a real run will refuse until the lock is gone\n",
			lockPath(outPath), lockHolder(lockPath(outPath)))
	}
	for _, p := range []string{outPath, ledgerPath} {
		if hasTornTail(p) {
			fmt.Fprintf(w, "note: %s has an incomplete last line; this plan ignores it, and the next real run cuts it off\n", p)
		}
	}
}

func readJSONLines(path string, each func([]byte) error) error {
	f, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer f.Close()
	return scanLines(f, each)
}

// readCompleteLines is readJSONLines for OUT and OUT.ledger: a last line without
// a newline is skipped. A real run has cut it off already (repairTail); a dry
// run leaves it in place.
func readCompleteLines(path string, each func([]byte) error) error {
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	return scanLines(bytes.NewReader(data[:bytes.LastIndexByte(data, '\n')+1]), each)
}

func scanLines(r io.Reader, each func([]byte) error) error {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 1<<20), 8<<20)
	for sc.Scan() {
		if len(bytes.TrimSpace(sc.Bytes())) == 0 {
			continue
		}
		if err := each(sc.Bytes()); err != nil {
			return err
		}
	}
	return sc.Err()
}

func appendSync(f *os.File, v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	if _, err := f.Write(append(raw, '\n')); err != nil {
		return err
	}
	return f.Sync()
}

// budgetRun drives ex over inPath under cfg. ex may be nil only for a dry run.
func budgetRun(ex domain.Extractor, inPath, outPath string, cfg BudgetConfig, report io.Writer) (BudgetSummary, error) {
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	sum := BudgetSummary{Unknown: []string{}, ResentUnknown: []string{}, Repaired: []string{}, ReservationUS: cfg.Reservation()}
	if err := cfg.validate(); err != nil {
		return sum, err
	}
	ledgerPath := outPath + ".ledger"
	if cfg.DryRun {
		noteLockAndTails(cfg.Notes, outPath, ledgerPath)
	} else {
		// Before repairTail: a "torn" line may be another run's write in progress.
		release, err := acquireLock(outPath, cfg.Now())
		if err != nil {
			return sum, err
		}
		defer release()
		for _, p := range []string{outPath, ledgerPath} {
			cut, err := repairTail(p)
			if err != nil {
				return sum, err
			}
			if cut {
				sum.Repaired = append(sum.Repaired, p)
			}
		}
	}
	done := map[string]bool{}
	if err := readCompleteLines(outPath, func(b []byte) error {
		var r BudgetResult
		if err := json.Unmarshal(b, &r); err != nil || r.ID == "" {
			return fmt.Errorf("%s: a line is not a budget-run result", outPath)
		}
		done[r.ID] = true
		sum.SpentUSD += r.CostUSD
		return nil
	}); err != nil {
		return sum, err
	}
	// Every ledger start is one request that was sent (and possibly billed).
	started := map[string]bool{}
	if err := readCompleteLines(ledgerPath, func(b []byte) error {
		var l ledgerLine
		if err := json.Unmarshal(b, &l); err != nil || l.Event != "start" || l.ID == "" {
			return fmt.Errorf("%s: a line is not a ledger start", ledgerPath)
		}
		started[l.ID] = true
		sum.SentTotal++
		return nil
	}); err != nil {
		return sum, err
	}

	var inputs []line
	if err := readJSONLines(inPath, func(b []byte) error {
		var l line
		if err := json.Unmarshal(b, &l); err != nil || l.ID == "" || l.Input == nil {
			return fmt.Errorf("%s: need a JSON object with id and input on every line", inPath)
		}
		inputs = append(inputs, l)
		return nil
	}); err != nil {
		return sum, err
	}
	sum.Inputs = len(inputs)
	var todo []line
	for _, l := range inputs {
		switch {
		case done[l.ID]:
			sum.AlreadyDone++
		case started[l.ID]:
			// Sent before, no result recorded: it may have been billed, so its
			// reservation is counted once whether or not it is resent.
			sum.SpentUSD += cfg.Reservation()
			if cfg.ResendUnknown {
				sum.ResentUnknown = append(sum.ResentUnknown, l.ID)
				todo = append(todo, l)
			} else {
				sum.Unknown = append(sum.Unknown, l.ID)
			}
		default:
			todo = append(todo, l)
		}
	}

	if cfg.DryRun {
		sum.Stopped = "dry_run"
		left := cfg.MaxUSD - sum.SpentUSD
		fit := 0
		for i := 0; i < len(todo) && sum.SentTotal+i < cfg.MaxRequests && float64(i+1)*cfg.Reservation() <= left+1e-12; i++ {
			fit++
		}
		sum.FitsUnderCap = fit
		sum.FitBasis = "worst-case reservation per request (what the cap enforces)"
		est, err := estimate(cfg, outPath, len(todo), sum)
		if err != nil {
			return sum, err
		}
		sum.Estimate = est
		writePlan(cfg.Notes, cfg, len(todo), sum)
		return sum, writeSummary(report, sum)
	}
	if ex == nil {
		return sum, errors.New("no extractor configured")
	}
	out, err := os.OpenFile(outPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return sum, err
	}
	defer out.Close()
	led, err := os.OpenFile(ledgerPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return sum, err
	}
	defer led.Close()

	sum.Stopped = "done"
	for _, l := range todo {
		if sum.SentTotal >= cfg.MaxRequests {
			sum.Stopped = "max_requests"
			break
		}
		if sum.SpentUSD+cfg.Reservation() > cfg.MaxUSD+1e-12 {
			sum.Stopped = "max_usd"
			break
		}
		if err := appendSync(led, ledgerLine{Event: "start", ID: l.ID, At: cfg.Now().UTC().Format(time.RFC3339Nano)}); err != nil {
			return sum, err
		}
		sum.SentTotal++
		sum.Sent++
		var got *llm.Usage
		ctx := llm.WithUsageSink(context.Background(), func(_, _ string, u llm.Usage) { u2 := u; got = &u2 })
		res, xerr := ex.Extract(ctx, l.Input.source())
		br := BudgetResult{Result: toResult(l.ID, res, xerr), Reason: string(llm.ReasonOf(xerr))}
		if got != nil && got.Present {
			br.Usage = &usageJSON{InputTokens: got.InputTokens, OutputTokens: got.OutputTokens}
			br.CostUSD = cfg.cost(got.InputTokens, got.OutputTokens)
		} else {
			br.CostUSD, br.CostEstimated = cfg.Reservation(), true
		}
		sum.SpentUSD += br.CostUSD
		if err := appendSync(out, br); err != nil {
			return sum, err
		}
	}
	return sum, writeSummary(report, sum)
}

// estimate prices the measured average and simulates the run's own rule:
// before each request spent + reservation must stay ≤ -max-usd, then spent
// grows by the average (not the reservation).
func estimate(cfg BudgetConfig, outPath string, remaining int, sum BudgetSummary) (*Estimate, error) {
	pairs, used, err := measuredUsage(append([]string{outPath}, cfg.UsageLogs...))
	if err != nil {
		return nil, err
	}
	e := &Estimate{Basis: "none: no measured usage yet (answered rows in -out, or -usage-log FILE)", MeasuredSources: used}
	if e.MeasuredSources == nil {
		e.MeasuredSources = []string{}
	}
	if len(pairs) == 0 {
		return e, nil
	}
	total := 0.0
	for _, p := range pairs {
		total += cfg.cost(p[0], p[1])
	}
	avg := total / float64(len(pairs))
	rem := avg * float64(remaining)
	spent, n := sum.SpentUSD, 0
	for n < remaining && sum.SentTotal+n < cfg.MaxRequests && spent+cfg.Reservation() <= cfg.MaxUSD+1e-12 {
		spent += avg
		n++
	}
	e.Basis = "measured average cost per answered request (an estimate, not a cap)"
	e.Samples, e.AvgCostUSD, e.RemainingUSD, e.ExpectedToSend = len(pairs), &avg, &rem, &n
	return e, nil
}

func writePlan(w io.Writer, cfg BudgetConfig, remaining int, sum BudgetSummary) {
	if w == nil {
		return
	}
	fmt.Fprintf(w, "plan, worst case (the cap): %d of %d remaining request(s) fit under $%.2f at $%.4f reserved each (spent so far $%.4f)\n",
		sum.FitsUnderCap, remaining, cfg.MaxUSD, cfg.Reservation(), sum.SpentUSD)
	e := sum.Estimate
	if e == nil || e.AvgCostUSD == nil {
		fmt.Fprintln(w, "plan, estimate from measured usage: not available; no answered rows in -out and no -usage-log FILE")
		return
	}
	fmt.Fprintf(w, "plan, estimate from measured usage (%d answered request(s), average $%.4f each; not a cap): the %d remaining cost about $%.4f; a run would send about %d\n",
		e.Samples, *e.AvgCostUSD, remaining, *e.RemainingUSD, *e.ExpectedToSend)
}

// budgetExtractor builds the configured extractor for budget-run. For
// Anthropic the request's max_tokens is set to -max-output-tokens, so the
// output part of the per-request reservation is a limit the API enforces, not
// an assumption (R6-EXT-059: a small cap such as $0.50 for 6 requests needs a
// reservation below the 16,000-token default). OpenAI requests carry no output
// limit, so for OpenAI -max-output-tokens stays the operator's assumption.
func budgetExtractor(cfg config.ExtractorConfig, maxOutputTokens int) (domain.Extractor, error) {
	if cfg.Provider != config.ExtractorAnthropic {
		return extractor.New(cfg)
	}
	ac := anthropic.FromConfig(cfg.Anthropic)
	ac.MaxTokens = maxOutputTokens
	a, err := extractor.NewAnthropic(ac).WithContract(cfg.Contract)
	if err != nil {
		return nil, err
	}
	return a, nil
}

// toResult maps an extraction outcome like runConfigured does.
func toResult(id string, res domain.ExtractionResult, err error) Result {
	out := Result{ID: id, Units: []Unit{}}
	switch {
	case err == nil:
		out.Valid = true
		for _, u := range res.Units {
			zh := ""
			if u.Statements.ZH != nil {
				zh = *u.Statements.ZH
			}
			out.Units = append(out.Units, Unit{Kind: string(u.Kind), Canonical: u.Canonical, Statement: u.Statement,
				StatementZH: zh, Example: u.Example, Confidence: u.Confidence})
		}
	case errors.Is(err, domain.ErrValidation):
		out.ErrorClass, out.Error = "invalid_output", "the provider output failed production validation"
	case errors.Is(err, domain.ErrProviderTimeout):
		out.ErrorClass, out.Error = "provider_timeout", "provider timeout"
	default:
		out.ErrorClass, out.Error = "provider_unavailable", "provider unavailable or unparseable output"
	}
	return out
}

func writeSummary(w io.Writer, s BudgetSummary) error {
	if w == nil {
		return nil
	}
	raw, err := json.Marshal(s)
	if err != nil {
		return err
	}
	_, err = fmt.Fprintf(w, "%s\n", raw)
	return err
}
