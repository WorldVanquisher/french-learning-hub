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

	"golang.org/x/text/unicode/norm"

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
		mean means meaning use used using difference between word sentence correct right
		expliquer explique expliques expliquez explain explains`) {
		out[w] = true
	}
	return out
}()

// priorWeakChinese are Chinese question and function phrases and particles.
// Chinese is compared by pairs of adjacent characters, and a pair that shares a
// character with one of these, where it stands in the question, is weak: in
// "为什么用现在时" the pairs 为什, 什么 and 么用 say how it is asked, 用现, 现在
// and 在时 what about. docs/ARCHITECTURE.md §3.10 holds the same list.
var priorWeakChinese = strings.Fields(`
	为什么 为啥 为何 什么 什么是 是什么 怎么 怎样 如何 是否 是不是 有没有 能不能 不能 不用
	可不可以 可以 应该 需要 要用 区别 不同 意思 用法 时候 后面 前面 还是 或者
	这里 这个 这句 这样 那里 那个 那样 哪里 哪个 哪些 一个 一下 句子 句话 单词
	法语 中文 请问 问一下 解释 说明 表示 正确 对不对 帮我 我想 想问 不懂
	的 吗 呢 啊 吧 呀`)

// priorWeakPairs marks, for each pair of adjacent characters of a run, whether
// it shares a character with an occurrence of a listed phrase.
func priorWeakPairs(run []rune) []bool {
	covered := make([]bool, len(run))
	for _, phrase := range priorWeakChinese {
		p := []rune(phrase)
		for i := 0; i+len(p) <= len(run); i++ {
			if string(run[i:i+len(p)]) == phrase {
				for k := i; k < i+len(p); k++ {
					covered[k] = true
				}
			}
		}
	}
	weak := make([]bool, len(run)-1)
	for i := range weak {
		weak[i] = covered[i] || covered[i+1]
	}
	return weak
}

// priorTerm is a French or English word, or a pair of Chinese characters.
type priorTerm struct {
	text string
	han  bool
	weak bool
	// group is the word or the unbroken Chinese run the term was taken from.
	group int
}

// priorQuery is what one lookup searches for.
type priorQuery struct {
	terms     []priorTerm // distinct, in the order of the question
	truncated bool
	runs      []string // distinct Chinese runs longer than one pair
	plain     string   // the whole question, as priorPlain writes it
}

func parsePriorQuery(text string) priorQuery {
	q := priorQuery{plain: priorPlain(text)}
	var all []priorTerm
	at := map[string]int{}
	add := func(t priorTerm) {
		i, ok := at[t.text]
		switch {
		case !ok:
			at[t.text] = len(all)
			all = append(all, t)
		case all[i].weak && !t.weak:
			all[i] = t
		}
	}
	seenRun := map[string]bool{}
	for group, token := range priorTokens(text) {
		if !isHanToken(token) {
			add(priorTerm{text: token, weak: priorWeakWords[token], group: group})
			continue
		}
		run := []rune(token)
		for i, weak := range priorWeakPairs(run) {
			add(priorTerm{text: string(run[i : i+2]), han: true, weak: weak, group: group})
		}
		if len(run) > 2 && !seenRun[token] {
			seenRun[token] = true
			q.runs = append(q.runs, token)
		}
	}
	if len(all) <= PriorQuestionsMaxTerms {
		q.terms = all
		return q
	}
	// A Chinese sentence makes many pairs: they must not crowd out the French
	// words. Words are taken first, then other pairs, then weak pairs.
	q.truncated = true
	keep := make([]bool, len(all))
	room := PriorQuestionsMaxTerms
	for _, wanted := range []func(priorTerm) bool{
		func(t priorTerm) bool { return !t.han },
		func(t priorTerm) bool { return !t.weak },
		func(priorTerm) bool { return true },
	} {
		for i, t := range all {
			if room > 0 && !keep[i] && wanted(t) {
				keep[i] = true
				room--
			}
		}
	}
	for i, t := range all {
		if keep[i] {
			q.terms = append(q.terms, t)
		}
	}
	return q
}

// priorSplit separates Chinese text from adjacent text, "为什么depuis" holds the
// French word "depuis", and writes the ligatures as their two letters, which is
// what most keyboards type. The Knowledge Library tokenizer does neither.
func priorSplit(value string) string {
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
		switch r {
		case 'œ', 'Œ':
			b.WriteString("oe")
		case 'æ', 'Æ':
			b.WriteString("ae")
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

// priorTokens is the Knowledge Library tokenizer over priorSplit's text.
func priorTokens(value string) []string {
	return NormalizeConceptLexicalTokens(priorSplit(value))
}

// priorPlain writes a text so that two askings of the same question are equal:
// letters and digits only, one-character words kept, case, accents, ligatures,
// punctuation and spacing ignored. Chinese is written without spaces, so next to
// a Chinese character a separator counts for nothing.
func priorPlain(value string) string {
	var b strings.Builder
	space, previousHan := false, false
	for _, r := range norm.NFD.String(strings.ToLower(priorSplit(value))) {
		switch {
		case unicode.IsMark(r):
		case unicode.IsLetter(r) || unicode.IsDigit(r):
			han := unicode.Is(unicode.Han, r)
			if space && b.Len() > 0 && !han && !previousHan {
				b.WriteByte(' ')
			}
			space, previousHan = false, han
			b.WriteRune(r)
		default:
			space = true
		}
	}
	return b.String()
}

// priorAllWithin is a cheap test that must pass before two questions can be
// equal: the question asked holds every token of the record's.
func priorAllWithin(tokens []string, plain string) bool {
	for _, t := range tokens {
		if !strings.Contains(plain, t) {
			return false
		}
	}
	return true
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
	same    bool  // the question of the record is the question asked
	strong  []int // strong term indexes found
	inInput []int // those found in the question itself
	score   int
	inScore int
	runs    int // Chinese runs found unbroken
	whole   int // strong terms equal to a word
	rarity  float64
	weak    int
}

// priorScore counts what the found terms cover: a word counts as one, and so
// does an unbroken Chinese run with all of its pairs, however long, so that a
// Chinese sentence does not outvote the French word it asks about. In
// millionths, to keep the order exact.
func priorScore(found []int, terms []priorTerm, groupSize map[int]int) int {
	count := map[int]int{}
	for _, i := range found {
		count[terms[i].group]++
	}
	score := 0
	for group, n := range count {
		score += n * 1_000_000 / groupSize[group]
	}
	return score
}

func priorHolds(tokens []string, run string) bool {
	for _, t := range tokens {
		if strings.Contains(t, run) {
			return true
		}
	}
	return false
}

// Find returns the earlier records closest to text.
//
// A record is listed when it holds at least one strong term (any term when the
// query has only weak ones). Order, each key breaking ties of the one before:
// the same question; a higher score (priorScore) over the strong terms; a
// higher score in the original input; more Chinese runs found unbroken; more
// strong terms as whole words; rarer terms (sum of 1 / records holding the
// term); more weak terms; higher entry ID (newer).
func (s *PriorQuestionService) Find(ctx context.Context, text string) (*PriorQuestionReport, error) {
	text = strings.TrimSpace(text)
	if !utf8.ValidString(text) || text == "" || utf8.RuneCountInString(text) > PriorQuestionsMaxQueryRunes {
		return nil, fmt.Errorf("%w: q must be non-blank UTF-8 text of at most %d characters", ErrPriorQuestionQuery, PriorQuestionsMaxQueryRunes)
	}
	query := parsePriorQuery(text)
	terms := query.terms
	report := &PriorQuestionReport{Query: text, Terms: []string{}, TermsTruncated: query.truncated, Results: []PriorQuestion{}}
	allWeak := true
	for _, term := range terms {
		allWeak = allWeak && term.weak
		report.Terms = append(report.Terms, term.text)
	}
	if len(terms) == 0 {
		return report, nil
	}
	counts := func(i int) bool { return !terms[i].weak || allWeak }
	groupSize := map[int]int{}
	for i := range terms {
		if counts(i) {
			groupSize[terms[i].group]++
		}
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
			if !counts(i) {
				c.weak++
				continue
			}
			c.strong = append(c.strong, i)
			if inInput {
				c.inInput = append(c.inInput, i)
			}
			if wholeInput || wholeContext {
				c.whole++
			}
		}
		if len(c.strong) == 0 {
			continue
		}
		c.score = priorScore(c.strong, terms, groupSize)
		c.inScore = priorScore(c.inInput, terms, groupSize)
		for _, run := range query.runs {
			if priorHolds(input, run) || priorHolds(surrounding, run) {
				c.runs++
			}
		}
		// Not by tokens: they drop one-character words, and Chinese punctuation
		// changes where they are cut.
		c.same = priorAllWithin(input, query.plain) && priorPlain(e.OriginalInput) == query.plain
		candidates = append(candidates, c)
	}
	for _, c := range candidates {
		for _, i := range c.matched {
			if counts(i) {
				c.rarity += 1 / float64(holders[i])
			}
		}
	}
	sort.Slice(candidates, func(i, j int) bool {
		a, b := candidates[i], candidates[j]
		switch {
		case a.same != b.same:
			return a.same
		case a.score != b.score:
			return a.score > b.score
		case a.inScore != b.inScore:
			return a.inScore > b.inScore
		case a.runs != b.runs:
			return a.runs > b.runs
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
