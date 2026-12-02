package application

import (
	"context"
	"errors"
	"fmt"
	"math"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"

	"french-learning-app/internal/domain"
)

// Prior questions (FLH-158) answers "have I asked this before?": the earlier
// records whose learner-authored words are close to a new question, each with
// the interpretation now in force and the Concepts it is filed under. It is
// keyword matching over the original input and context only. It stores nothing,
// the query included, and calls no provider: its dependencies are read-only.
// Every call reads all entries; there is no index.

const (
	PriorQuestionsSchemaVersion = "prior_questions_v1"
	PriorQuestionsMaxResults    = 10
	// PriorQuestionsMaxQueryRunes and PriorQuestionsMaxTerms bound one lookup.
	// 500 characters percent-encode to at most about 6 kB, which fits the 8 kB
	// request line a proxy such as nginx accepts by default.
	PriorQuestionsMaxQueryRunes = 500
	PriorQuestionsMaxTerms      = 32
	// priorPrefixMinRunes is the shortest term that also matches the start of a
	// longer word; "ça" must not find "cahier".
	priorPrefixMinRunes = 3
)

// ErrPriorQuestionQuery reports a blank, over-long or non-UTF-8 query.
var ErrPriorQuestionQuery = errors.New("invalid prior question query")

// PriorQuestionEntryReader reads learner-authored entries, newest first.
type PriorQuestionEntryReader interface {
	List(ctx context.Context, limit int) ([]*domain.Entry, error)
}

// PriorQuestionAnalysisReader reads an entry's analyses, oldest version first.
type PriorQuestionAnalysisReader interface {
	ListByEntry(ctx context.Context, entryID int64) ([]*domain.Analysis, error)
}

// PriorQuestionFeedbackReader reads the feedback in force on an analysis.
type PriorQuestionFeedbackReader interface {
	GetLatestByAnalysis(ctx context.Context, analysisID int64) (*domain.Feedback, error)
}

// PriorQuestionExtractionReader reads one extraction with its units.
type PriorQuestionExtractionReader interface {
	GetByID(ctx context.Context, extractionID int64) (*domain.ExtractionView, error)
}

// PriorQuestionConceptReader is the read-only subset of concept storage needed
// to name what an entry is filed under.
type PriorQuestionConceptReader interface {
	GetCurrentExtractionSelection(ctx context.Context, entryID int64) (domain.CurrentExtractionSelection, error)
	GetCurrentMembership(ctx context.Context, unitID int64) (*domain.CurrentConceptMembership, error)
	GetConcept(ctx context.Context, conceptID int64) (*domain.ConceptView, error)
}

// PriorQuestionService composes the readers above.
type PriorQuestionService struct {
	entries     PriorQuestionEntryReader
	analyses    PriorQuestionAnalysisReader
	feedback    PriorQuestionFeedbackReader
	extractions PriorQuestionExtractionReader
	concepts    PriorQuestionConceptReader
}

func NewPriorQuestionService(entries PriorQuestionEntryReader, analyses PriorQuestionAnalysisReader, feedback PriorQuestionFeedbackReader, extractions PriorQuestionExtractionReader, concepts PriorQuestionConceptReader) *PriorQuestionService {
	return &PriorQuestionService{entries: entries, analyses: analyses, feedback: feedback, extractions: extractions, concepts: concepts}
}

// PriorQuestionConcept is a Concept that a unit of the entry's CURRENT
// extraction holds CURRENT SAME membership in. Unit is the first such unit.
type PriorQuestionConcept struct {
	Concept       domain.KnowledgeConcept
	UnitID        int64
	UnitCanonical string
}

// PriorQuestion is one earlier record. Analysis and Effective are nil for an
// unanalyzed entry; Effective.Effective is nil when the analysis was rejected.
type PriorQuestion struct {
	Entry        domain.Entry
	MatchedTerms []string // in query order
	Analysis     *domain.Analysis
	Effective    *domain.EffectiveAnalysis
	Concepts     []PriorQuestionConcept
}

// PriorQuestionReport is one bounded, ordered answer.
type PriorQuestionReport struct {
	Query          string
	Terms          []string
	TermsTruncated bool
	TotalMatches   int
	Truncated      bool
	Results        []PriorQuestion
}

// priorWeakWords are French and English function and question words, written
// as the tokenizer returns them (no accents). Alone they say nothing about
// what a question is about, so they never list a record unless the query holds
// nothing else. They are not discarded: a question about "ce ou se" is real.
var priorWeakWords = func() map[string]bool {
	out := map[string]bool{}
	for _, w := range strings.Fields(`
		le la les un une des du de au aux ce cet cette ces ca cela se sa son ses
		mon ma mes ton ta tes notre nos votre vos leur leurs
		je tu il elle on nous vous ils elles me te lui moi toi
		et ou mais donc car ni si que qui quoi dont qu
		en dans sur sous par pour avec sans chez vers entre apres avant
		ne pas plus moins tres bien aussi
		est es suis sont etre etait ai as ont avoir avons avez
		fait faire dit dire dis veut veux peut peux doit faut
		comment pourquoi quand quel quelle quels quelles combien lequel laquelle
		phrase mot difference correct correcte juste utiliser emploie
		the an of to in on at is are was be it this that these those
		and or but if for with from about
		how why what when which who where does do did can could should would
		is it my me you your we they
		mean means meaning use used using difference between word sentence correct right`) {
		out[w] = true
	}
	return out
}()

type priorTerm struct {
	text string
	han  bool
	weak bool
}

// priorTokens is the Knowledge Library tokenizer, with Chinese text first split
// from adjacent text: "为什么depuis" holds the French word "depuis".
func priorTokens(value string) []string {
	var b strings.Builder
	previousHan := false
	for _, r := range value {
		// A combining mark belongs to the letter before it.
		if !unicode.IsMark(r) {
			han := unicode.Is(unicode.Han, r)
			if han != previousHan {
				b.WriteByte(' ')
			}
			previousHan = han
		}
		b.WriteRune(r)
	}
	return NormalizeConceptLexicalTokens(b.String())
}

func isHanToken(token string) bool {
	r, _ := utf8.DecodeRuneInString(token)
	return unicode.Is(unicode.Han, r)
}

// priorMatch reports whether a record's tokens hold the term, and whether as a
// whole word. A weak term (unless the query is all weak, where it is passed in
// the same way) matches whole words only.
func priorMatch(term priorTerm, tokens []string) (matched, whole bool) {
	prefix := !term.weak && utf8.RuneCountInString(term.text) >= priorPrefixMinRunes
	for _, t := range tokens {
		switch {
		case t == term.text:
			return true, true
		case term.han:
			matched = matched || strings.Contains(t, term.text)
		case prefix:
			matched = matched || strings.HasPrefix(t, term.text)
		}
	}
	return matched, false
}

type priorCandidate struct {
	entry   *domain.Entry
	matched []int // term indexes, ascending
	strong  int
	inInput int // strong terms found in the question itself
	whole   int // strong terms equal to a word
	rarity  float64
	weak    int
}

// Find returns the earlier records closest to text.
//
// A record is listed when it holds at least one strong term (any term when the
// query has only weak ones). Order, each key breaking ties of the one before:
// more strong terms; more of them in the original input; more of them as whole
// words; rarer terms (sum of 1 / records holding the term); more weak terms;
// higher entry ID (newer).
func (s *PriorQuestionService) Find(ctx context.Context, text string) (*PriorQuestionReport, error) {
	text = strings.TrimSpace(text)
	if !utf8.ValidString(text) || text == "" || utf8.RuneCountInString(text) > PriorQuestionsMaxQueryRunes {
		return nil, fmt.Errorf("%w: q must be non-blank UTF-8 text of at most %d characters", ErrPriorQuestionQuery, PriorQuestionsMaxQueryRunes)
	}
	report := &PriorQuestionReport{Query: text, Terms: []string{}, Results: []PriorQuestion{}}
	seen := map[string]bool{}
	var terms []priorTerm
	allWeak := true
	for _, token := range priorTokens(text) {
		if seen[token] {
			continue
		}
		seen[token] = true
		if len(terms) == PriorQuestionsMaxTerms {
			report.TermsTruncated = true
			break
		}
		term := priorTerm{text: token, han: isHanToken(token), weak: priorWeakWords[token]}
		allWeak = allWeak && term.weak
		terms = append(terms, term)
		report.Terms = append(report.Terms, token)
	}
	if len(terms) == 0 {
		return report, nil
	}

	entries, err := s.entries.List(ctx, math.MaxInt32)
	if err != nil {
		return nil, err
	}
	holders := make([]int, len(terms)) // records holding each term
	var candidates []*priorCandidate
	for _, e := range entries {
		// A caller that gave up must not keep the scan running.
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		input, surrounding := priorTokens(e.OriginalInput), priorTokens(e.OriginalContext)
		c := &priorCandidate{entry: e}
		for i, term := range terms {
			inInput, wholeInput := priorMatch(term, input)
			inContext, wholeContext := priorMatch(term, surrounding)
			if !inInput && !inContext {
				continue
			}
			holders[i]++
			c.matched = append(c.matched, i)
			if term.weak && !allWeak {
				c.weak++
				continue
			}
			c.strong++
			if inInput {
				c.inInput++
			}
			if wholeInput || wholeContext {
				c.whole++
			}
		}
		if c.strong > 0 {
			candidates = append(candidates, c)
		}
	}
	for _, c := range candidates {
		for _, i := range c.matched {
			if !terms[i].weak || allWeak {
				c.rarity += 1 / float64(holders[i])
			}
		}
	}
	sort.Slice(candidates, func(i, j int) bool {
		a, b := candidates[i], candidates[j]
		switch {
		case a.strong != b.strong:
			return a.strong > b.strong
		case a.inInput != b.inInput:
			return a.inInput > b.inInput
		case a.whole != b.whole:
			return a.whole > b.whole
		case a.rarity != b.rarity:
			return a.rarity > b.rarity
		case a.weak != b.weak:
			return a.weak > b.weak
		default:
			return a.entry.ID > b.entry.ID
		}
	})
	report.TotalMatches = len(candidates)
	if len(candidates) > PriorQuestionsMaxResults {
		candidates = candidates[:PriorQuestionsMaxResults]
		report.Truncated = true
	}
	for _, c := range candidates {
		result := PriorQuestion{Entry: *c.entry}
		for _, i := range c.matched {
			result.MatchedTerms = append(result.MatchedTerms, terms[i].text)
		}
		if result.Analysis, result.Effective, err = s.interpretation(ctx, c.entry.ID); err != nil {
			return nil, err
		}
		if result.Concepts, err = s.filedUnder(ctx, c.entry.ID); err != nil {
			return nil, err
		}
		report.Results = append(report.Results, result)
	}
	return report, nil
}

// interpretation is the entry's latest analysis with its latest feedback, as in
// the learning inventory.
func (s *PriorQuestionService) interpretation(ctx context.Context, entryID int64) (*domain.Analysis, *domain.EffectiveAnalysis, error) {
	analyses, err := s.analyses.ListByEntry(ctx, entryID)
	if err != nil || len(analyses) == 0 {
		return nil, nil, err
	}
	latest := analyses[len(analyses)-1]
	feedback, err := s.feedback.GetLatestByAnalysis(ctx, latest.ID)
	if err != nil {
		return nil, nil, err
	}
	effective := domain.ResolveEffective(latest, feedback)
	return latest, &effective, nil
}

// filedUnder lists, by Concept ID, the Concepts that units of the entry's
// CURRENT extraction currently hold SAME membership in (the projection, never
// the event log; an INVALID judgment clears it).
func (s *PriorQuestionService) filedUnder(ctx context.Context, entryID int64) ([]PriorQuestionConcept, error) {
	out := []PriorQuestionConcept{}
	selection, err := s.concepts.GetCurrentExtractionSelection(ctx, entryID)
	if err != nil || selection.ExtractionID == nil {
		return out, err
	}
	view, err := s.extractions.GetByID(ctx, *selection.ExtractionID)
	if err != nil {
		return nil, err
	}
	seen := map[int64]bool{}
	for _, u := range view.Units {
		membership, err := s.concepts.GetCurrentMembership(ctx, u.Unit.ID)
		if err != nil {
			return nil, err
		}
		if membership == nil || seen[membership.ConceptID] {
			continue
		}
		seen[membership.ConceptID] = true
		concept, err := s.concepts.GetConcept(ctx, membership.ConceptID)
		if err != nil {
			return nil, err
		}
		out = append(out, PriorQuestionConcept{Concept: concept.Concept, UnitID: u.Unit.ID, UnitCanonical: u.Unit.Canonical})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Concept.ID < out[j].Concept.ID })
	return out, nil
}
