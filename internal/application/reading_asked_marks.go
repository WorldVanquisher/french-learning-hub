package application

import (
	"context"
	"sort"
	"strings"
	"time"
	"unicode"
	"unicode/utf16"

	"golang.org/x/text/unicode/norm"

	"french-learning-app/internal/domain"
)

// "Mark what I asked about" in a Reading passage (F38A): the structures the
// learner asked about are the active Concepts with at least one supporting unit
// (CURRENT extraction, effective admission active, CURRENT SAME; see
// ActiveSupportUnitIDs). Each is matched in the passage by its target and by
// the canonical wording of its supporting units; a mark carries the questions
// (the source records of those units) it came from. Everything is derived on
// each read: nothing is stored, no provider is called, and an exercise is
// never read, so a mark cannot depend on a question or its answer.

const (
	ReadingAskedMarksSchemaVersion = "reading_asked_marks_v1"
	// ReadingAskedMaxTerms bounds the terms matched in one passage (the saved
	// words switch uses the same bound).
	ReadingAskedMaxTerms = 2000
	// ReadingAskedMaxQuestions bounds the questions listed for one Concept.
	ReadingAskedMaxQuestions = 5
)

// AskedQuestion is one source record of a supporting unit.
type AskedQuestion struct {
	EntryID         int64
	UnitID          int64
	UnitCanonical   string
	OriginalInput   string
	OriginalContext string
	CreatedAt       time.Time
}

// AskedStructure is one active Concept with its supporting units' records, one
// per record (the first unit by ID), by entry ID.
type AskedStructure struct {
	Concept   domain.KnowledgeConcept
	Questions []AskedQuestion
}

// AskedStructures lists the active Concepts that have supporting units, by
// Concept ID. A Concept with none is not listed.
func (s *KnowledgeLibraryService) AskedStructures(ctx context.Context) ([]AskedStructure, error) {
	active := domain.ConceptActive
	concepts, err := s.concepts.ListConcepts(ctx, &active)
	if err != nil {
		return nil, err
	}
	sort.Slice(concepts, func(i, j int) bool { return concepts[i].ID < concepts[j].ID })
	cache := newLibraryCache()
	entries := map[int64]*domain.Entry{}
	out := []AskedStructure{}
	for _, c := range concepts {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		ids, err := s.concepts.ActiveSupportUnitIDs(ctx, c.ID)
		if err != nil {
			return nil, err
		}
		if len(ids) == 0 {
			continue
		}
		sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
		st := AskedStructure{Concept: c}
		seen := map[int64]bool{}
		for _, id := range ids {
			u, err := s.libraryUnit(ctx, id, cache)
			if err != nil {
				return nil, err
			}
			if seen[u.EntryID] {
				continue
			}
			seen[u.EntryID] = true
			e, ok := entries[u.EntryID]
			if !ok {
				if e, err = s.entries.GetByID(ctx, u.EntryID); err != nil {
					return nil, err
				}
				entries[u.EntryID] = e
			}
			st.Questions = append(st.Questions, AskedQuestion{
				EntryID: e.ID, UnitID: id, UnitCanonical: u.Unit.Canonical,
				OriginalInput: e.OriginalInput, OriginalContext: e.OriginalContext, CreatedAt: e.CreatedAt,
			})
		}
		sort.Slice(st.Questions, func(i, j int) bool { return st.Questions[i].EntryID < st.Questions[j].EntryID })
		out = append(out, st)
	}
	return out, nil
}

// AskedMark is one marked span of a paragraph. Start and End are UTF-16
// offsets into the paragraph text (what the browser indexes by).
type AskedMark struct {
	Segment    string
	Start, End int
	Text       string
	ConceptIDs []int64 // every Concept with a term equal to exactly this span, ascending
}

// AskedMarksReport is one passage's marks and the Concepts they name.
type AskedMarksReport struct {
	Marks      []AskedMark
	Concepts   []AskedStructure // the marked ones only, by Concept ID; Questions cut to ReadingAskedMaxQuestions
	Questions  map[int64]int    // Concept ID -> questions before the cut
	TermsUsed  int
	TermsTotal int
}

type askedWord struct {
	norm       string
	start, end int // byte offsets
}

// askedWordRune is a letter, digit or combining mark, except U+02BC, which is
// a letter to Unicode but an apostrophe to the learner (vocabMarks.ts).
func askedWordRune(r rune) bool {
	return r != 'ʼ' && (unicode.IsLetter(r) || unicode.IsNumber(r) || unicode.IsMark(r))
}

// askedNormalize writes a word as vocabMarks.ts normalizeWord does: lower case,
// accents removed, œ and æ as two letters.
func askedNormalize(word string) string {
	var b strings.Builder
	for _, r := range norm.NFD.String(strings.ToLower(word)) {
		switch {
		case unicode.IsMark(r):
		case r == 'œ':
			b.WriteString("oe")
		case r == 'æ':
			b.WriteString("ae")
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

func askedWords(text string) []askedWord {
	var out []askedWord
	start := -1
	for i, r := range text {
		if askedWordRune(r) {
			if start < 0 {
				start = i
			}
			continue
		}
		if start >= 0 {
			out = append(out, askedWord{norm: askedNormalize(text[start:i]), start: start, end: i})
			start = -1
		}
	}
	if start >= 0 {
		out = append(out, askedWord{norm: askedNormalize(text[start:]), start: start, end: len(text)})
	}
	return out
}

// askedSameLineGap reports whether the text between two words of one phrase is
// only spaces, tabs, apostrophes or hyphens (a line break or other punctuation
// ends a phrase).
func askedSameLineGap(gap string) bool {
	if gap == "" {
		return false
	}
	for _, r := range gap {
		if !strings.ContainsRune(" \t'’ʼ-‐‑– ", r) {
			return false
		}
	}
	return true
}

func utf16Len(s string) int { return len(utf16.Encode([]rune(s))) }

type askedTerm struct {
	seq     []string
	concept int64
}

// askedTerms lists each Concept's terms (its target, then its questions' unit
// wording), one per normalised phrase, skipping a phrase of fewer than two
// letters. At most ReadingAskedMaxTerms are used, the first ones.
func askedTerms(structures []AskedStructure) (used []askedTerm, total int) {
	for _, st := range structures {
		seen := map[string]bool{}
		candidates := []string{st.Concept.Target}
		for _, q := range st.Questions {
			candidates = append(candidates, q.UnitCanonical)
		}
		for _, c := range candidates {
			var seq []string
			for _, w := range askedWords(c) {
				seq = append(seq, w.norm)
			}
			key := strings.Join(seq, " ")
			if len(seq) == 0 || len(strings.Join(seq, "")) < 2 || seen[key] {
				continue
			}
			seen[key] = true
			total++
			if len(used) < ReadingAskedMaxTerms {
				used = append(used, askedTerm{seq: seq, concept: st.Concept.ID})
			}
		}
	}
	return used, total
}

// MarkAskedStructures matches the structures in the paragraphs: whole words
// and phrases only, case and accents ignored, no lemmatisation (another form of
// a word is not found). Overlapping matches: the longest wins, then the
// earliest. The rules are those of the saved-word marks (vocabMarks.ts).
func MarkAskedStructures(segments []domain.ReadingSegment, structures []AskedStructure) AskedMarksReport {
	terms, total := askedTerms(structures)
	report := AskedMarksReport{Marks: []AskedMark{}, Concepts: []AskedStructure{}, Questions: map[int64]int{}, TermsUsed: len(terms), TermsTotal: total}
	byFirst := map[string][]askedTerm{}
	for _, t := range terms {
		byFirst[t.seq[0]] = append(byFirst[t.seq[0]], t)
	}
	marked := map[int64]bool{}
	for _, seg := range segments {
		ws := askedWords(seg.Text)
		type cand struct {
			start, end int // byte offsets
			ids        []int64
		}
		cands := map[[2]int]*cand{}
		var order []*cand
		for i := range ws {
			for _, t := range byFirst[ws[i].norm] {
				j, ok := i, true
				for k := 1; k < len(t.seq) && ok; k++ {
					ok = j+1 < len(ws) && ws[j+1].norm == t.seq[k] && askedSameLineGap(seg.Text[ws[j].end:ws[j+1].start])
					if ok {
						j++
					}
				}
				if !ok {
					continue
				}
				key := [2]int{ws[i].start, ws[j].end}
				c := cands[key]
				if c == nil {
					c = &cand{start: ws[i].start, end: ws[j].end}
					cands[key] = c
					order = append(order, c)
				}
				if len(c.ids) == 0 || c.ids[len(c.ids)-1] != t.concept {
					c.ids = append(c.ids, t.concept)
				}
			}
		}
		sort.SliceStable(order, func(a, b int) bool {
			la, lb := utf16Len(seg.Text[order[a].start:order[a].end]), utf16Len(seg.Text[order[b].start:order[b].end])
			if la != lb {
				return la > lb
			}
			return order[a].start < order[b].start
		})
		var taken []*cand
		for _, c := range order {
			overlaps := false
			for _, m := range taken {
				if c.start < m.end && m.start < c.end {
					overlaps = true
					break
				}
			}
			if !overlaps {
				taken = append(taken, c)
			}
		}
		sort.Slice(taken, func(a, b int) bool { return taken[a].start < taken[b].start })
		for _, c := range taken {
			sort.Slice(c.ids, func(a, b int) bool { return c.ids[a] < c.ids[b] })
			ids := c.ids[:0:0]
			for _, id := range c.ids {
				if len(ids) == 0 || ids[len(ids)-1] != id {
					ids = append(ids, id)
				}
				marked[id] = true
			}
			start := utf16Len(seg.Text[:c.start])
			report.Marks = append(report.Marks, AskedMark{
				Segment: seg.ID, Start: start, End: start + utf16Len(seg.Text[c.start:c.end]),
				Text: seg.Text[c.start:c.end], ConceptIDs: ids,
			})
		}
	}
	for _, st := range structures {
		if !marked[st.Concept.ID] {
			continue
		}
		report.Questions[st.Concept.ID] = len(st.Questions)
		if len(st.Questions) > ReadingAskedMaxQuestions {
			st.Questions = st.Questions[:ReadingAskedMaxQuestions]
		}
		report.Concepts = append(report.Concepts, st)
	}
	return report
}
