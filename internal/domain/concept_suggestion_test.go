package domain

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func suggestionRequest() SuggestionRequest {
	return SuggestionRequest{Units: []SuggestionUnitInput{
		{UnitID: 1, Candidates: []SuggestionConceptInput{{ConceptID: 10}, {ConceptID: 11}}},
		{UnitID: 2, Candidates: []SuggestionConceptInput{{ConceptID: 12}}},
	}}
}

func id(n int64) *int64 { return &n }

func TestValidateSuggestionProposals(t *testing.T) {
	ok := []SuggestionProposal{
		{UnitID: 2, Outcome: SuggestionUncertain, Reason: "Not enough evidence."},
		{UnitID: 1, Outcome: SuggestionSuggested, ConceptID: id(11), Reason: " same "},
	}
	got, err := ValidateSuggestionProposals(suggestionRequest(), ok)
	if err != nil || got[0].UnitID != 1 || got[0].Reason != "same" || got[1].UnitID != 2 {
		t.Fatalf("got %+v, %v (want request order, trimmed reasons)", got, err)
	}
	bad := map[string][]SuggestionProposal{
		"missing":         {ok[1]},
		"foreign unit":    append(append([]SuggestionProposal{}, ok...), SuggestionProposal{UnitID: 3, Outcome: SuggestionUncertain, Reason: "x"}),
		"duplicate":       {ok[0], ok[0], ok[1]},
		"foreign concept": {ok[0], {UnitID: 1, Outcome: SuggestionSuggested, ConceptID: id(12), Reason: "x"}},
		"no concept":      {ok[0], {UnitID: 1, Outcome: SuggestionSuggested, Reason: "x"}},
		"concept on none": {ok[0], {UnitID: 1, Outcome: SuggestionNoSuitableCandidate, ConceptID: id(10), Reason: "x"}},
		"local outcome":   {ok[0], {UnitID: 1, Outcome: SuggestionNoCandidates, Reason: "x"}},
		"empty reason":    {ok[0], {UnitID: 1, Outcome: SuggestionUncertain, Reason: "   "}},
		"long reason":     {ok[0], {UnitID: 1, Outcome: SuggestionUncertain, Reason: strings.Repeat("é", MaxSuggestionReasonChars+1)}},
	}
	for name, proposals := range bad {
		if _, err := ValidateSuggestionProposals(suggestionRequest(), proposals); !errors.Is(err, ErrValidation) {
			t.Errorf("%s: err = %v", name, err)
		}
	}
}

func TestValidateSuggestionUnitIDs(t *testing.T) {
	if err := ValidateSuggestionUnitIDs([]int64{3, 1, 2}); err != nil {
		t.Fatal(err)
	}
	tooMany := make([]int64, MaxSuggestionUnits+1)
	for i := range tooMany {
		tooMany[i] = int64(i + 1)
	}
	for name, ids := range map[string][]int64{"empty": nil, "too many": tooMany, "dup": {1, 1}, "zero": {0}} {
		if err := ValidateSuggestionUnitIDs(ids); !errors.Is(err, ErrValidation) {
			t.Errorf("%s: err = %v", name, err)
		}
	}
}

func TestSuggestionStaleErrorIsConflict(t *testing.T) {
	err := error(&SuggestionStaleError{Reasons: []SuggestionStaleReason{StaleUnitHasCurrentSame}})
	if !errors.Is(err, ErrConceptConflict) || !strings.Contains(err.Error(), "unit_has_current_same") {
		t.Fatal(err)
	}
}

func TestSuggestionTextChars(t *testing.T) {
	ex := "é"
	u := SuggestionUnitInput{Canonical: "ab", Statement: "çé", Example: &ex}
	c := SuggestionConceptInput{Target: "a", IdentityFeatures: map[string]string{"k": "vv"}, MemberExamples: []SuggestionMemberExample{{Canonical: "x", Statement: "yz"}}}
	if u.TextChars() != 5 || c.TextChars() != 7 {
		t.Fatalf("chars %d %d", u.TextChars(), c.TextChars())
	}
}

func TestSameUnitIDsRequiresSameOrderAndLength(t *testing.T) {
	cases := []struct {
		name string
		a, b []int64
		want bool
	}{
		{"both nil", nil, nil, true},
		{"nil equals empty", nil, []int64{}, true},
		{"identical", []int64{3, 1, 2}, []int64{3, 1, 2}, true},
		{"same members in another order", []int64{1, 2, 3}, []int64{3, 2, 1}, false},
		{"one id differs", []int64{1, 2, 3}, []int64{1, 2, 4}, false},
		{"prefix is shorter", []int64{1, 2}, []int64{1, 2, 3}, false},
		{"longer than the other", []int64{1, 2, 3}, []int64{1, 2}, false},
		{"empty versus one", []int64{}, []int64{1}, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := SameUnitIDs(tc.a, tc.b); got != tc.want {
				t.Fatalf("SameUnitIDs(%v, %v) = %v, want %v", tc.a, tc.b, got, tc.want)
			}
			if got := SameUnitIDs(tc.b, tc.a); got != tc.want {
				t.Fatalf("SameUnitIDs(%v, %v) = %v, want %v (not symmetric)", tc.b, tc.a, got, tc.want)
			}
		})
	}
}

func TestSuggestionConfirmationEvidenceRecordsProvenanceOnly(t *testing.T) {
	item := ConceptSuggestionItem{ID: 41, RunID: 7, UnitID: 99, EntryID: 12}
	raw := SuggestionConfirmationEvidence(item, "openai:concept_suggester_v1")
	var got map[string]any
	if err := json.Unmarshal([]byte(raw), &got); err != nil {
		t.Fatalf("evidence is not a JSON object: %v (%s)", err, raw)
	}
	want := map[string]any{
		"reason":             "human_same_ai_suggestion",
		"resolver":           ConceptResolverVersion,
		"suggestion_item_id": float64(41),
		"suggestion_run_id":  float64(7),
		"generator":          "openai:concept_suggester_v1",
	}
	if len(got) != len(want) {
		t.Fatalf("evidence keys = %v, want exactly %v", got, want)
	}
	for k, v := range want {
		if got[k] != v {
			t.Fatalf("evidence[%q] = %#v, want %#v (whole: %s)", k, got[k], v, raw)
		}
	}
	// The same confirmation always yields the same bytes, so a replay can be
	// compared with the stored evidence.
	if again := SuggestionConfirmationEvidence(item, "openai:concept_suggester_v1"); again != raw {
		t.Fatalf("evidence is not deterministic: %s vs %s", raw, again)
	}
}
