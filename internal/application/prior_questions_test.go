package application

import (
	"context"
	"errors"
	"reflect"
	"strconv"
	"strings"
	"testing"

	"french-learning-app/internal/domain"
)

// priorFakes serves entries only: no analysis, no extraction. Matching and
// ordering are decided by the entry text alone.
type priorFakes struct{ entries []*domain.Entry }

func (f *priorFakes) List(_ context.Context, limit int) ([]*domain.Entry, error) {
	out := []*domain.Entry{}
	for i := len(f.entries) - 1; i >= 0 && len(out) < limit; i-- {
		out = append(out, f.entries[i])
	}
	return out, nil
}
func (f *priorFakes) ListByEntry(context.Context, int64) ([]*domain.Analysis, error) { return nil, nil }
func (f *priorFakes) GetLatestByAnalysis(context.Context, int64) (*domain.Feedback, error) {
	return nil, errors.New("not reached")
}
func (f *priorFakes) GetByID(context.Context, int64) (*domain.ExtractionView, error) {
	return nil, errors.New("not reached")
}
func (f *priorFakes) GetCurrentExtractionSelection(context.Context, int64) (domain.CurrentExtractionSelection, error) {
	return domain.CurrentExtractionSelection{}, nil
}
func (f *priorFakes) GetCurrentMembership(context.Context, int64) (*domain.CurrentConceptMembership, error) {
	return nil, errors.New("not reached")
}
func (f *priorFakes) GetConcept(context.Context, int64) (*domain.ConceptView, error) {
	return nil, errors.New("not reached")
}

// priorFind runs one lookup over entries given as "input" or "input|context";
// entry IDs are 1, 2, … in the order given.
func priorFind(t *testing.T, query string, texts ...string) *PriorQuestionReport {
	t.Helper()
	f := &priorFakes{}
	for i, text := range texts {
		input, ctx, _ := strings.Cut(text, "|")
		f.entries = append(f.entries, &domain.Entry{ID: int64(i + 1), OriginalInput: input, OriginalContext: ctx})
	}
	report, err := NewPriorQuestionService(f, f, f, f, f).Find(context.Background(), query)
	if err != nil {
		t.Fatalf("Find(%q): %v", query, err)
	}
	return report
}

func priorIDs(r *PriorQuestionReport) []int64 {
	out := []int64{}
	for _, x := range r.Results {
		out = append(out, x.Entry.ID)
	}
	return out
}

func wantPriorIDs(t *testing.T, r *PriorQuestionReport, want ...int64) {
	t.Helper()
	if want == nil {
		want = []int64{}
	}
	if got := priorIDs(r); !reflect.DeepEqual(got, want) {
		t.Fatalf("query %q: records %v, want %v", r.Query, got, want)
	}
}

func TestPriorQuestionsIgnoresCaseAndAccents(t *testing.T) {
	texts := []string{"J'habite ici depuis trois ans.", "Le café est fermé.", "DÉPUIS ?"}
	for _, q := range []string{"depuis", "Dépuis", "DEPUIS", "dépuis"} {
		wantPriorIDs(t, priorFind(t, q, texts...), 3, 1)
	}
}

func TestPriorQuestionsWeakWordsNeverListARecordAlone(t *testing.T) {
	texts := []string{"Pourquoi dit-on cela ?", "Pourquoi depuis ?", "Comment dire « pendant » ?"}
	// "pourquoi" is weak: only the record that shares "depuis" is listed.
	r := priorFind(t, "Pourquoi depuis ?", texts...)
	wantPriorIDs(t, r, 2)
	if got := r.Results[0].MatchedTerms; !reflect.DeepEqual(got, []string{"pourquoi", "depuis"}) {
		t.Fatalf("matched terms %v", got)
	}
}

// A question about function words alone is still a question: with no other term
// they are matched, as whole words.
func TestPriorQuestionsAllWeakQueryMatchesWholeWords(t *testing.T) {
	texts := []string{"ce ou se ?", "cela semble juste", "se lever", "rien"}
	wantPriorIDs(t, priorFind(t, "ce ou se", texts...), 1, 3)
}

func TestPriorQuestionsPrefixNeedsThreeCharacters(t *testing.T) {
	texts := []string{"Ça va ?", "un cahier", "partir demain", "ils partiront"}
	wantPriorIDs(t, priorFind(t, "ça", texts...), 1)
	// Whole word before prefix, then newer.
	wantPriorIDs(t, priorFind(t, "partir", texts...), 3, 4)
}

func TestPriorQuestionsOrder(t *testing.T) {
	// 1: both strong terms. 2: both, but one only in the context. 3: the rarer
	// term. 4, 5: the common term, newer first. 6: the common term in the
	// context only.
	r := priorFind(t, "subjonctif imparfait",
		"subjonctif imparfait",
		"subjonctif|vu avec l'imparfait",
		"imparfait seul",
		"le subjonctif",
		"subjonctif encore",
		"autre|subjonctif",
		"subjonctif toujours",
	)
	wantPriorIDs(t, r, 1, 2, 3, 7, 5, 4, 6)
}

func TestPriorQuestionsRarerTermComesFirst(t *testing.T) {
	r := priorFind(t, "verbe gérondif", "le gérondif", "un verbe", "autre verbe", "encore un verbe")
	wantPriorIDs(t, r, 1, 4, 3, 2)
}

func TestPriorQuestionsMoreWeakTermsBreakATie(t *testing.T) {
	r := priorFind(t, "pourquoi dit-on depuis", "pourquoi dit-on depuis", "depuis")
	wantPriorIDs(t, r, 1, 2)
}

func TestPriorQuestionsIsBoundedAndStable(t *testing.T) {
	texts := []string{}
	for i := 0; i < 25; i++ {
		texts = append(texts, "depuis "+strconv.Itoa(100+i))
	}
	first := priorFind(t, "depuis", texts...)
	wantPriorIDs(t, first, 25, 24, 23, 22, 21, 20, 19, 18, 17, 16)
	if first.TotalMatches != 25 || !first.Truncated {
		t.Fatalf("total %d truncated %v", first.TotalMatches, first.Truncated)
	}
	for i := 0; i < 20; i++ {
		if again := priorFind(t, "depuis", texts...); !reflect.DeepEqual(priorIDs(again), priorIDs(first)) {
			t.Fatalf("order changed: %v then %v", priorIDs(first), priorIDs(again))
		}
	}
}

func TestPriorQuestionsSeparatesChineseFromFrench(t *testing.T) {
	texts := []string{"为什么depuis后面用现在时？", "虚拟式什么时候用", "无关"}
	wantPriorIDs(t, priorFind(t, "depuis 怎么用", texts...), 1)
	// A Chinese term matches inside a run of Chinese text.
	wantPriorIDs(t, priorFind(t, "虚拟式", texts...), 2)
	wantPriorIDs(t, priorFind(t, "现在时", texts...), 1)
}

func TestPriorQuestionsNothingSearchableOrNoMatch(t *testing.T) {
	for _, q := range []string{"?!", "à", "néologisme"} {
		r := priorFind(t, q, "depuis")
		wantPriorIDs(t, r)
		if r.Results == nil || r.Terms == nil || r.TotalMatches != 0 || r.Truncated {
			t.Fatalf("query %q: %+v", q, r)
		}
	}
}

func TestPriorQuestionsBoundsTheQuery(t *testing.T) {
	f := &priorFakes{}
	svc := NewPriorQuestionService(f, f, f, f, f)
	for name, q := range map[string]string{
		"blank":     "  \n\t",
		"too long":  strings.Repeat("é", PriorQuestionsMaxQueryRunes+1),
		"not utf-8": "depuis\xff",
	} {
		if _, err := svc.Find(context.Background(), q); !errors.Is(err, ErrPriorQuestionQuery) {
			t.Fatalf("%s: %v", name, err)
		}
	}
	if _, err := svc.Find(context.Background(), strings.Repeat("é", PriorQuestionsMaxQueryRunes)); err != nil {
		t.Fatalf("at the limit: %v", err)
	}
	many := []string{}
	for i := 0; i < PriorQuestionsMaxTerms+5; i++ {
		many = append(many, "mot"+strconv.Itoa(100+i)+"x")
	}
	r := priorFind(t, strings.Join(many, " "), "mot"+strconv.Itoa(100+PriorQuestionsMaxTerms+4)+"x")
	if len(r.Terms) != PriorQuestionsMaxTerms || !r.TermsTruncated {
		t.Fatalf("terms %d truncated %v", len(r.Terms), r.TermsTruncated)
	}
	wantPriorIDs(t, r)
}

func TestPriorQuestionsStopsWhenTheCallerGivesUp(t *testing.T) {
	f := &priorFakes{entries: []*domain.Entry{{ID: 1, OriginalInput: "depuis"}}}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := NewPriorQuestionService(f, f, f, f, f).Find(ctx, "depuis"); !errors.Is(err, context.Canceled) {
		t.Fatalf("err %v", err)
	}
}

// cancelAfterChecks reports no error for its first n Err calls and
// context.Canceled from then on: a caller giving up part-way through a scan,
// without timers.
type cancelAfterChecks struct {
	context.Context
	n, calls int
}

func (c *cancelAfterChecks) Err() error {
	c.calls++
	if c.calls > c.n {
		return context.Canceled
	}
	return nil
}

// A caller giving up during the scan (not only before it) ends the lookup at
// the next record: no further record is examined and no partial report is
// returned.
func TestPriorQuestionsStopsWhenTheCallerGivesUpDuringTheScan(t *testing.T) {
	f := &priorFakes{}
	for i := 1; i <= 50; i++ {
		f.entries = append(f.entries, &domain.Entry{ID: int64(i), OriginalInput: "depuis"})
	}
	ctx := &cancelAfterChecks{Context: context.Background(), n: 10}
	report, err := NewPriorQuestionService(f, f, f, f, f).Find(ctx, "depuis")
	if report != nil {
		t.Fatalf("Find cancelled mid-scan returned a report of %d matches (err %v); want none and context.Canceled", report.TotalMatches, err)
	}
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("Find cancelled mid-scan = %v, want context.Canceled", err)
	}
	if ctx.calls != ctx.n+1 {
		t.Errorf("the scan checked the context %d times, want %d: it must stop at the first check after the cancellation", ctx.calls, ctx.n+1)
	}
}
