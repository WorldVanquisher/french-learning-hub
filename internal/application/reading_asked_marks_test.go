package application

import (
	"fmt"
	"reflect"
	"testing"

	"french-learning-app/internal/domain"
)

func askedFixture(targets map[int64]string, canonicals map[int64][]string) []AskedStructure {
	var out []AskedStructure
	for id := int64(1); id <= int64(len(targets)); id++ {
		st := AskedStructure{Concept: domain.KnowledgeConcept{ID: id, Target: targets[id]}}
		for i, c := range canonicals[id] {
			st.Questions = append(st.Questions, AskedQuestion{EntryID: id*100 + int64(i), UnitCanonical: c})
		}
		out = append(out, st)
	}
	return out
}

type askedSpan struct {
	seg, text string
	ids       []int64
}

func askedSpans(r AskedMarksReport) []askedSpan {
	out := []askedSpan{}
	for _, m := range r.Marks {
		out = append(out, askedSpan{m.Segment, m.Text, m.ConceptIDs})
	}
	return out
}

func TestMarkAskedStructuresWholeWordsAccentsAndCase(t *testing.T) {
	st := askedFixture(map[int64]string{1: "ans", 2: "a", 3: "coeur", 4: "aujourd'hui", 5: "rendez-vous"}, nil)
	segs := []domain.ReadingSegment{{ID: "p1", Text: "Ansible a trois ANS. Le Cœur ! Aujourd’hui, rendez vous."}}
	got := askedSpans(MarkAskedStructures(segs, st))
	want := []askedSpan{
		{"p1", "ANS", []int64{1}},
		{"p1", "Cœur", []int64{3}},
		{"p1", "Aujourd’hui", []int64{4}},
		{"p1", "rendez vous", []int64{5}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v\nwant %+v", got, want)
	}
}

func TestMarkAskedStructuresLongestWinsAndSharedSpans(t *testing.T) {
	// Concept 1 "il y a", Concept 2 "il y a longtemps", Concept 3 with the unit
	// wording "il y a" too: the longest wins, a shared span names both.
	st := askedFixture(map[int64]string{1: "il y a", 2: "il y a longtemps", 3: "y avoir"}, map[int64][]string{3: {"il y a"}})
	segs := []domain.ReadingSegment{
		{ID: "p1", Text: "Il y a longtemps."},
		{ID: "p2", Text: "Il y a du monde."},
		{ID: "p3", Text: "Il y\na des gens."}, // a line break ends a phrase
	}
	got := askedSpans(MarkAskedStructures(segs, st))
	want := []askedSpan{
		{"p1", "Il y a longtemps", []int64{2}},
		{"p2", "Il y a", []int64{1, 3}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v\nwant %+v", got, want)
	}
}

func TestMarkAskedStructuresListsMarkedConceptsOnly(t *testing.T) {
	var canon []string
	for i := 0; i < ReadingAskedMaxQuestions+2; i++ {
		canon = append(canon, "depuis")
	}
	st := askedFixture(map[int64]string{1: "depuis", 2: "pendant"}, map[int64][]string{1: canon})
	r := MarkAskedStructures([]domain.ReadingSegment{{ID: "p1", Text: "Depuis lundi."}}, st)
	if len(r.Concepts) != 1 || r.Concepts[0].Concept.ID != 1 {
		t.Fatalf("concepts: %+v", r.Concepts)
	}
	if len(r.Concepts[0].Questions) != ReadingAskedMaxQuestions || r.Questions[1] != ReadingAskedMaxQuestions+2 {
		t.Fatalf("questions cut: %d of %d", len(r.Concepts[0].Questions), r.Questions[1])
	}
	// "depuis" is one term of Concept 1 however often its units say it.
	if r.TermsTotal != 2 || r.TermsUsed != 2 {
		t.Fatalf("terms %d/%d", r.TermsUsed, r.TermsTotal)
	}
}

func TestMarkAskedStructuresBoundsTerms(t *testing.T) {
	targets := map[int64]string{}
	for id := int64(1); id <= ReadingAskedMaxTerms+1; id++ {
		targets[id] = fmt.Sprintf("mot%d", id)
	}
	r := MarkAskedStructures([]domain.ReadingSegment{{ID: "p1", Text: fmt.Sprintf("mot1 mot%d", ReadingAskedMaxTerms+1)}}, askedFixture(targets, nil))
	if r.TermsUsed != ReadingAskedMaxTerms || r.TermsTotal != ReadingAskedMaxTerms+1 {
		t.Fatalf("terms %d/%d", r.TermsUsed, r.TermsTotal)
	}
	if got := askedSpans(r); !reflect.DeepEqual(got, []askedSpan{{"p1", "mot1", []int64{1}}}) {
		t.Fatalf("marks %+v", got)
	}
}
