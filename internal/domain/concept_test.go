package domain

import (
	"errors"
	"fmt"
	"strings"
	"testing"
)

func TestConceptIdentity_SignatureEqualForSameNormalizedIdentity(t *testing.T) {
	// Two different surface wordings that normalize to the same identity must
	// produce the same signature, so they can resolve SAME (required case 1).
	a := ConceptIdentity{
		Target:            "  Vouloir + Infinitif ",
		PedagogicalIntent: "Grammar",
		IdentityFeatures:  map[string]string{"Mood": "Indicatif"},
	}
	b := ConceptIdentity{
		Target:            "vouloir + infinitif",
		PedagogicalIntent: "grammar",
		IdentityFeatures:  map[string]string{"mood": "indicatif"},
	}
	if a.Signature() != b.Signature() {
		t.Fatalf("expected identical signatures, got %q vs %q", a.Signature(), b.Signature())
	}
}

func TestConceptIdentity_SignatureDiffersOnIdentityFeatures(t *testing.T) {
	// Differing identity-bearing features must NOT collide (required case 2 at the
	// signature level).
	a := ConceptIdentity{Target: "parler", PedagogicalIntent: "morphology", IdentityFeatures: map[string]string{"tense": "present"}}
	b := ConceptIdentity{Target: "parler", PedagogicalIntent: "morphology", IdentityFeatures: map[string]string{"tense": "imparfait"}}
	if a.Signature() == b.Signature() {
		t.Fatal("expected differing signatures for differing identity features")
	}

	// Differing scope also separates identity.
	c := ConceptIdentity{Target: "de", PedagogicalIntent: "usage", Scope: "partitive"}
	d := ConceptIdentity{Target: "de", PedagogicalIntent: "usage", Scope: "possession"}
	if c.Signature() == d.Signature() {
		t.Fatal("expected differing signatures for differing scope")
	}
}

func TestConceptIdentity_SignatureFeatureOrderIndependent(t *testing.T) {
	a := ConceptIdentity{Target: "x", PedagogicalIntent: "grammar", IdentityFeatures: map[string]string{"a": "1", "b": "2"}}
	b := ConceptIdentity{Target: "x", PedagogicalIntent: "grammar", IdentityFeatures: map[string]string{"b": "2", "a": "1"}}
	if a.Signature() != b.Signature() {
		t.Fatal("signature must be independent of feature insertion order")
	}
}

func TestConceptIdentity_Validate(t *testing.T) {
	valid := ConceptIdentity{Target: "vouloir", PedagogicalIntent: "grammar"}
	if err := valid.Validate(); err != nil {
		t.Fatalf("expected valid, got %v", err)
	}

	missingTarget := ConceptIdentity{PedagogicalIntent: "grammar"}
	if err := missingTarget.Validate(); !errors.Is(err, ErrValidation) {
		t.Fatalf("expected ErrValidation for missing target, got %v", err)
	}
	missingIntent := ConceptIdentity{Target: "vouloir"}
	if err := missingIntent.Validate(); !errors.Is(err, ErrValidation) {
		t.Fatalf("expected ErrValidation for missing pedagogical_intent, got %v", err)
	}
}

func TestResolveConcept_DeterministicOutcomes(t *testing.T) {
	cand := ConceptIdentity{Target: "vouloir", PedagogicalIntent: "grammar"}

	if got := ResolveConcept(cand, nil); got != ResolutionNoMatch {
		t.Fatalf("no matches => no_match, got %q", got)
	}
	if got := ResolveConcept(cand, []KnowledgeConcept{{ID: 1}}); got != ResolutionMatched {
		t.Fatalf("one match => matched, got %q", got)
	}
	// More than one match must NOT force-merge; it stays reviewable (ambiguous).
	if got := ResolveConcept(cand, []KnowledgeConcept{{ID: 1}, {ID: 2}}); got != ResolutionAmbiguous {
		t.Fatalf("multiple matches => ambiguous, got %q", got)
	}
}

func TestDeriveCandidateIdentity(t *testing.T) {
	u := KnowledgeUnit{Kind: KindGrammar, Canonical: "  Vouloir + Inf "}
	id := DeriveCandidateIdentity(u)
	if id.Target != "vouloir + inf" {
		t.Fatalf("target = %q, want normalized canonical", id.Target)
	}
	if id.PedagogicalIntent != "grammar" {
		t.Fatalf("pedagogical_intent = %q, want kind", id.PedagogicalIntent)
	}
}

func TestEffectiveConceptStateRetiredWinsElseSupportDecides(t *testing.T) {
	for _, tc := range []struct {
		lifecycle ConceptLifecycleState
		support   ConceptSupportState
		want      ConceptState
	}{
		{LifecycleNormal, SupportSupported, ConceptActive},
		{LifecycleNormal, SupportOrphaned, ConceptOrphaned},
		{LifecycleRetired, SupportSupported, ConceptRetired},
		{LifecycleRetired, SupportOrphaned, ConceptRetired},
		// An unknown support value is not support: the concept reads orphaned.
		{LifecycleNormal, "", ConceptOrphaned},
	} {
		if got := EffectiveConceptState(tc.lifecycle, tc.support); got != tc.want {
			t.Errorf("EffectiveConceptState(%q, %q) = %q, want %q", tc.lifecycle, tc.support, got, tc.want)
		}
		if !ValidConceptState(EffectiveConceptState(tc.lifecycle, tc.support)) {
			t.Errorf("EffectiveConceptState(%q, %q) is not a valid ConceptState", tc.lifecycle, tc.support)
		}
	}
}

func TestConceptEnumValidatorsAcceptOnlyKnownValues(t *testing.T) {
	for _, tc := range []struct {
		name string
		ok   func(string) bool
		good []string
		bad  []string
	}{
		{"lifecycle", func(s string) bool { return ValidConceptLifecycleState(ConceptLifecycleState(s)) },
			[]string{"normal", "retired"}, []string{"", "Normal", "orphaned", "active"}},
		{"state", func(s string) bool { return ValidConceptState(ConceptState(s)) },
			[]string{"active", "orphaned", "retired"}, []string{"", "Active", "normal", "supported"}},
		{"relation", func(s string) bool { return ValidConceptRelation(ConceptRelation(s)) },
			[]string{"same", "broader", "narrower", "related"}, []string{"", "SAME", "invalid", "distinct"}},
	} {
		for _, v := range tc.good {
			if !tc.ok(v) {
				t.Errorf("%s: %q rejected", tc.name, v)
			}
		}
		for _, v := range tc.bad {
			if tc.ok(v) {
				t.Errorf("%s: %q accepted", tc.name, v)
			}
		}
	}
}

func TestNormalizeAnnotationOperationIDAcceptsOnlyHyphenatedUUIDs(t *testing.T) {
	for _, tc := range []struct {
		in, want string
		ok       bool
	}{
		{"0f8fad5b-d9cb-469f-a165-70867728950e", "0f8fad5b-d9cb-469f-a165-70867728950e", true},
		{"0F8FAD5B-D9CB-469F-A165-70867728950E", "0f8fad5b-d9cb-469f-a165-70867728950e", true},
		{"0f8fad5bd9cb469fa16570867728950e", "", false},
		{"{0f8fad5b-d9cb-469f-a165-70867728950e}", "", false},
		{" 0f8fad5b-d9cb-469f-a165-70867728950e", "", false},
		{"0f8fad5b-d9cb-469f-a165-70867728950e\n", "", false},
		{"0f8fad5b-d9cb-469f-a165-70867728950", "", false},
		{"0g8fad5b-d9cb-469f-a165-70867728950e", "", false},
		{"", "", false},
	} {
		got, err := NormalizeAnnotationOperationID(tc.in)
		if tc.ok {
			if err != nil || got != tc.want {
				t.Errorf("NormalizeAnnotationOperationID(%q) = %q, %v; want %q", tc.in, got, err, tc.want)
			}
			continue
		}
		if !errors.Is(err, ErrValidation) || got != "" {
			t.Errorf("NormalizeAnnotationOperationID(%q) = %q, %v; want ErrValidation", tc.in, got, err)
		}
	}
}

func TestAnnotationOperationInputValidate(t *testing.T) {
	for _, tc := range []struct {
		name string
		in   AnnotationOperationInput
		ok   bool
	}{
		{"distinct", AnnotationOperationInput{Action: "distinct", UnitID: 1, ConceptID: 2}, true},
		{"broader", AnnotationOperationInput{Action: "relation", UnitID: 1, ConceptID: 2, Relation: RelationBroader}, true},
		{"narrower", AnnotationOperationInput{Action: "relation", UnitID: 1, ConceptID: 2, Relation: RelationNarrower}, true},
		{"related", AnnotationOperationInput{Action: "relation", UnitID: 1, ConceptID: 2, Relation: RelationRelated}, true},
		// SAME is membership, never an idempotent relation operation.
		{"same relation", AnnotationOperationInput{Action: "relation", UnitID: 1, ConceptID: 2, Relation: RelationSame}, false},
		{"relation without relation", AnnotationOperationInput{Action: "relation", UnitID: 1, ConceptID: 2}, false},
		{"unknown relation", AnnotationOperationInput{Action: "relation", UnitID: 1, ConceptID: 2, Relation: "parent"}, false},
		{"distinct carrying relation", AnnotationOperationInput{Action: "distinct", UnitID: 1, ConceptID: 2, Relation: RelationRelated}, false},
		{"unknown action", AnnotationOperationInput{Action: "invalid", UnitID: 1, ConceptID: 2}, false},
		{"empty action", AnnotationOperationInput{UnitID: 1, ConceptID: 2}, false},
		{"zero unit", AnnotationOperationInput{Action: "distinct", ConceptID: 2}, false},
		{"negative unit", AnnotationOperationInput{Action: "distinct", UnitID: -1, ConceptID: 2}, false},
		{"zero concept", AnnotationOperationInput{Action: "distinct", UnitID: 1}, false},
		{"negative concept", AnnotationOperationInput{Action: "distinct", UnitID: 1, ConceptID: -2}, false},
	} {
		err := tc.in.Validate()
		if tc.ok && err != nil {
			t.Errorf("%s: unexpected error %v", tc.name, err)
		}
		if !tc.ok && !errors.Is(err, ErrValidation) {
			t.Errorf("%s: err = %v, want ErrValidation", tc.name, err)
		}
	}
}

func TestConceptIdentityValidateBounds(t *testing.T) {
	long := func(n int) string { return strings.Repeat("a", n) }
	features := func(n int) map[string]string {
		m := make(map[string]string, n)
		for i := 0; i < n; i++ {
			m[fmt.Sprintf("k%d", i)] = "v"
		}
		return m
	}
	for _, tc := range []struct {
		name string
		in   ConceptIdentity
		ok   bool
	}{
		{"minimal", ConceptIdentity{Target: "t", PedagogicalIntent: "p"}, true},
		{"fields at limit", ConceptIdentity{Target: long(200), PedagogicalIntent: long(200), Scope: long(200)}, true},
		{"blank target", ConceptIdentity{Target: " \t ", PedagogicalIntent: "p"}, false},
		{"long target", ConceptIdentity{Target: long(201), PedagogicalIntent: "p"}, false},
		{"blank intent", ConceptIdentity{Target: "t", PedagogicalIntent: "  "}, false},
		{"long intent", ConceptIdentity{Target: "t", PedagogicalIntent: long(201)}, false},
		{"long scope", ConceptIdentity{Target: "t", PedagogicalIntent: "p", Scope: long(201)}, false},
		{"32 features", ConceptIdentity{Target: "t", PedagogicalIntent: "p", IdentityFeatures: features(32)}, true},
		{"33 features", ConceptIdentity{Target: "t", PedagogicalIntent: "p", IdentityFeatures: features(33)}, false},
		{"blank feature key", ConceptIdentity{Target: "t", PedagogicalIntent: "p", IdentityFeatures: map[string]string{" ": "v"}}, false},
		{"key at limit", ConceptIdentity{Target: "t", PedagogicalIntent: "p", IdentityFeatures: map[string]string{long(80): "v"}}, true},
		{"long feature key", ConceptIdentity{Target: "t", PedagogicalIntent: "p", IdentityFeatures: map[string]string{long(81): "v"}}, false},
		{"value at limit", ConceptIdentity{Target: "t", PedagogicalIntent: "p", IdentityFeatures: map[string]string{"k": long(200)}}, true},
		{"long feature value", ConceptIdentity{Target: "t", PedagogicalIntent: "p", IdentityFeatures: map[string]string{"k": long(201)}}, false},
		{"keys collide after normalization", ConceptIdentity{Target: "t", PedagogicalIntent: "p", IdentityFeatures: map[string]string{"Mood": "a", " mood ": "b"}}, false},
	} {
		in := tc.in
		err := in.Validate()
		if tc.ok && err != nil {
			t.Errorf("%s: unexpected error %v", tc.name, err)
		}
		if !tc.ok && !errors.Is(err, ErrValidation) {
			t.Errorf("%s: err = %v, want ErrValidation", tc.name, err)
		}
	}

	// Validate normalizes in place: case and whitespace runs fold.
	ci := ConceptIdentity{Target: "  Vouloir   +  Infinitif ", PedagogicalIntent: "Grammar", Scope: " A2 ",
		IdentityFeatures: map[string]string{" Mood ": " Indicatif  Présent "}}
	if err := ci.Validate(); err != nil {
		t.Fatal(err)
	}
	if ci.Target != "vouloir + infinitif" || ci.PedagogicalIntent != "grammar" || ci.Scope != "a2" ||
		len(ci.IdentityFeatures) != 1 || ci.IdentityFeatures["mood"] != "indicatif présent" {
		t.Fatalf("Validate did not normalize in place: %+v", ci)
	}
}
