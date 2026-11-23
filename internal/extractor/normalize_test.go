package extractor

import (
	"testing"

	"french-learning-app/internal/domain"
)

// R6-EXT-048: layout normalization that does not depend on the model.
func TestNormalizeUnit_Canonical(t *testing.T) {
	cases := []struct {
		kind domain.KnowledgeKind
		in   string
		want string
	}{
		{domain.KindVocabulary, "flaque — meaning", "flaque"}, // owner run 2026-11-22, gpt-4o-mini
		{domain.KindVocabulary, "flaque - Meaning", "flaque"},
		{domain.KindVocabulary, "flaque – définition", "flaque"},
		{domain.KindVocabulary, "  flaque   d'eau  —  sens ", "flaque d'eau"},
		{domain.KindVocabulary, "flaque", "flaque"},
		{domain.KindVocabulary, "aujourd'hui", "aujourd'hui"},
		{domain.KindVocabulary, "peut-être", "peut-être"},              // a hyphenated word is not a gloss label
		{domain.KindVocabulary, "— meaning", "— meaning"},              // nothing left: kept
		{domain.KindGrammar, "vouloir — présent", "vouloir — présent"}, // the documented label style
		{domain.KindGrammar, "depuis — meaning", "depuis — meaning"},   // only vocabulary headwords are stripped
		{domain.KindGrammar, "si  +\timparfait", "si + imparfait"},
		// R6-EXT-057 (decision: keep, recommended, pending the owner's
		// confirmation): a grammar label's dash part names the objective and
		// feeds the Concept identity target, so it is never stripped.
		{domain.KindGrammar, "depuis vs pendant — durée", "depuis vs pendant — durée"}, // acceptance run 2026-11-22, opus-5-5
		{domain.KindGrammar, "vouloir — subjonctif", "vouloir — subjonctif"},
		{domain.KindMorphology, "aller — futur", "aller — futur"},
		{domain.KindUsage, "tu / vous — registre", "tu / vous — registre"},
	}
	for _, tc := range cases {
		zh := "中文"
		got := normalizeUnit(domain.ExtractedUnit{Kind: tc.kind, Canonical: tc.in, Statement: "s"}, zh)
		if got.Canonical != tc.want {
			t.Errorf("%s %q -> %q, want %q", tc.kind, tc.in, got.Canonical, tc.want)
		}
	}
}

func TestTidyQuotes(t *testing.T) {
	cases := map[string]string{
		`单词 "flaque " 的意思`:     `单词 "flaque" 的意思`, // owner run 2026-11-22
		`单词 " flaque" 的意思`:     `单词 "flaque" 的意思`,
		`"a " and " b"`:        `"a" and "b"`,
		`单词 “ flaque ” 的意思`:    `单词 “flaque” 的意思`,
		`「 水坑 」`:               `「水坑」`,
		`les « mots » restent`: `les « mots » restent`, // French guillemets keep their spaces
		`l’eau et l’ ami`:      `l’eau et l’ ami`,      // apostrophes untouched
		`one " unpaired`:       `one " unpaired`,
		`no quotes at all`:     `no quotes at all`,
		"\"x\ny\"":             "\"x\ny\"", // never pairs across lines
	}
	for in, want := range cases {
		if got := tidyQuotes(in); got != want {
			t.Errorf("tidyQuotes(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestNormalizeUnit_StatementsAndExample(t *testing.T) {
	ex := "  J'ai marché dans une flaque.  "
	got := normalizeUnit(domain.ExtractedUnit{Kind: domain.KindVocabulary, Canonical: "flaque", Statement: ` "flaque " means a puddle. `, Example: &ex}, ` 单词 "flaque " 的意思是水坑。`)
	if got.Statement != `"flaque" means a puddle.` || *got.Statements.EN != got.Statement {
		t.Fatalf("statement = %q", got.Statement)
	}
	if *got.Statements.ZH != `单词 "flaque" 的意思是水坑。` {
		t.Fatalf("zh = %q", *got.Statements.ZH)
	}
	if *got.Example != "J'ai marché dans une flaque." {
		t.Fatalf("example = %q", *got.Example)
	}
}

// R6-EXT-057: why grammar labels keep their dash part. Stripping it would give
// "vouloir — présent" and "vouloir — subjonctif" the same Concept identity
// target (and the same exact-duplicate key in admission), merging two
// objectives; vocabulary headwords have no such part, only gloss labels.
func TestNormalizeUnit_GrammarLabelsStayDistinctIdentities(t *testing.T) {
	a := normalizeUnit(domain.ExtractedUnit{Kind: domain.KindGrammar, Canonical: "vouloir — présent", Statement: "s"}, "z")
	b := normalizeUnit(domain.ExtractedUnit{Kind: domain.KindGrammar, Canonical: "vouloir — subjonctif", Statement: "s"}, "z")
	ia := domain.DeriveCandidateIdentity(domain.KnowledgeUnit{Kind: a.Kind, Canonical: a.Canonical})
	ib := domain.DeriveCandidateIdentity(domain.KnowledgeUnit{Kind: b.Kind, Canonical: b.Canonical})
	if ia.Signature() == ib.Signature() {
		t.Fatalf("two grammar objectives collapsed into one identity: %q", ia.Target)
	}
	v := normalizeUnit(domain.ExtractedUnit{Kind: domain.KindVocabulary, Canonical: "flaque — meaning", Statement: "s"}, "z")
	w := normalizeUnit(domain.ExtractedUnit{Kind: domain.KindVocabulary, Canonical: "flaque", Statement: "s"}, "z")
	iv := domain.DeriveCandidateIdentity(domain.KnowledgeUnit{Kind: v.Kind, Canonical: v.Canonical})
	iw := domain.DeriveCandidateIdentity(domain.KnowledgeUnit{Kind: w.Kind, Canonical: w.Canonical})
	if iv.Signature() != iw.Signature() {
		t.Fatalf("a vocabulary gloss label must not create a second identity: %q vs %q", iv.Target, iw.Target)
	}
}
