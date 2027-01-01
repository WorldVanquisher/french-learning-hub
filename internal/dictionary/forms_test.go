package dictionary

import (
	"strings"
	"testing"
)

// formsSample is written for these tests (base words only, not real dictionary data).
const formsSample = `{"word":"clé","pos":"nom","meanings":["key"]}
{"word":"journal","pos":"nom","meanings":["newspaper"]}
{"word":"travail","pos":"nom","meanings":["work"]}
{"word":"beau","pos":"adj","meanings":["beautiful"]}
{"word":"bon","pos":"adj","meanings":["good"]}
{"word":"heureux","pos":"adj","meanings":["happy"]}
{"word":"sportif","pos":"adj","meanings":["sporty"]}
{"word":"premier","pos":"adj","meanings":["first"]}
{"word":"froid","pos":"adj","meanings":["cold"]}
{"word":"nouveau","pos":"adj","meanings":["new"]}
{"word":"parler","pos":"verbe","meanings":["to speak"]}
{"word":"manger","pos":"verbe","meanings":["to eat"]}
{"word":"commencer","pos":"verbe","meanings":["to begin"]}
{"word":"appeler","pos":"verbe","meanings":["to call"]}
{"word":"payer","pos":"verbe","meanings":["to pay"]}
{"word":"acheter","pos":"verbe","meanings":["to buy"]}
{"word":"finir","pos":"verbe","meanings":["to finish"]}
{"word":"vendre","pos":"verbe","meanings":["to sell"]}
{"word":"être","pos":"verbe","meanings":["to be"]}
{"word":"suivre","pos":"verbe","meanings":["to follow"]}
{"word":"avoir","pos":"verbe","meanings":["to have"]}
{"word":"comprendre","pos":"verbe","meanings":["to understand"]}
{"word":"vouloir","pos":"verbe","meanings":["to want"]}
{"word":"aller","pos":"verbe","meanings":["to go"]}
{"word":"excuser","pos":"verbe","meanings":["to excuse"]}
{"word":"habiter","pos":"verbe","meanings":["to live"]}
{"word":"à","pos":"prép","meanings":["to"]}
{"word":"mois","pos":"nom","meanings":["month"]}
{"word":"moi","pos":"pron","meanings":["me"]}
{"word":"peu","pos":"adv","meanings":["little"]}
{"word":"pouvoir","pos":"verbe","meanings":["can"]}
{"word":"été","pos":"nom","meanings":["summer"]}
{"word":"pâté","pos":"nom","meanings":["pâté"]}
`

// lemmas returns the base words shown and the rules of each, as "lemma:rule+rule".
func lemmas(r Result) []string {
	var out []string
	for _, f := range r.Forms {
		out = append(out, f.Lemma+":"+strings.Join(f.Rules, "+"))
	}
	return out
}

func wantForms(t *testing.T, d *Dictionary, query string, want ...string) {
	t.Helper()
	r := d.Lookup(query)
	got := lemmas(r)
	if r.Match != MatchInflected || strings.Join(got, " ") != strings.Join(want, " ") {
		t.Errorf("Lookup(%q): match %q forms %v, want inflected %v", query, r.Match, got, want)
		return
	}
	n := 0
	for _, f := range r.Forms {
		n += len(f.Entries)
	}
	if len(r.Entries) != n {
		t.Errorf("Lookup(%q): %d entries, the forms hold %d", query, len(r.Entries), n)
	}
}

func TestFormsPlural(t *testing.T) {
	d := mustParse(t, formsSample)
	wantForms(t, d, "clés", "clé:plural")
	wantForms(t, d, "journaux", "journal:plural")
	wantForms(t, d, "travaux", "travail:plural")
	wantForms(t, d, "beaux", "beau:plural")
}

func TestFormsFeminine(t *testing.T) {
	d := mustParse(t, formsSample)
	wantForms(t, d, "bonne", "bon:feminine")
	wantForms(t, d, "heureuse", "heureux:feminine")
	wantForms(t, d, "sportive", "sportif:feminine")
	wantForms(t, d, "première", "premier:feminine")
	wantForms(t, d, "belle", "beau:feminine")
	wantForms(t, d, "froides", "froid:feminine_plural")
	wantForms(t, d, "nouvel", "nouveau:irregular_adjective")
}

func TestFormsRegularVerbs(t *testing.T) {
	d := mustParse(t, formsSample)
	for _, q := range []string{"parlons", "parlez", "parlaient", "parlé", "parlées", "parlant", "parlerai", "parleraient", "parlèrent"} {
		wantForms(t, d, q, "parler:verb_er")
	}
	wantForms(t, d, "mangeons", "manger:verb_er")
	wantForms(t, d, "commençons", "commencer:verb_er")
	wantForms(t, d, "appelle", "appeler:verb_er")
	wantForms(t, d, "appellerons", "appeler:verb_er")
	wantForms(t, d, "paie", "payer:verb_er")
	wantForms(t, d, "achète", "acheter:verb_er")
	for _, q := range []string{"finis", "finissons", "finissaient", "fini", "finirez"} {
		wantForms(t, d, q, "finir:verb_ir")
	}
	for _, q := range []string{"vend", "vends", "vendons", "vendu", "vendues", "vendrai"} {
		wantForms(t, d, q, "vendre:verb_re")
	}
}

func TestFormsIrregularVerbs(t *testing.T) {
	d := mustParse(t, formsSample)
	wantForms(t, d, "sont", "être:irregular_verb")
	wantForms(t, d, "serons", "être:irregular_verb")
	wantForms(t, d, "veulent", "vouloir:irregular_verb")
	wantForms(t, d, "irons", "aller:irregular_verb")
	wantForms(t, d, "comprenons", "comprendre:irregular_verb") // derived from prendre
	// the table wins over the spelling rules: peux is not a plural of peu
	wantForms(t, d, "peux", "pouvoir:irregular_verb")
	// short forms: never folded to à or é
	wantForms(t, d, "as", "avoir:irregular_verb")
	wantForms(t, d, "es", "être:irregular_verb")
	// both readings are shown, in table order, never one picked
	wantForms(t, d, "suis", "être:irregular_verb", "suivre:irregular_verb")
}

func TestFormsElisionAndHyphen(t *testing.T) {
	d := mustParse(t, formsSample)
	wantForms(t, d, "j'habite", "habiter:elision+verb_er")
	wantForms(t, d, "j’ai", "avoir:elision+irregular_verb")
	wantForms(t, d, "qu'est-ce", "être:elision+hyphen+irregular_verb")
	wantForms(t, d, "excusez-moi", "excuser:hyphen+verb_er")
	wantForms(t, d, "va-t-il", "aller:hyphen+irregular_verb")
	// the head is a word itself: no rule is tried on it (mois is not moi + s)
	wantForms(t, d, "mois-ci", "mois:hyphen")
	// a hyphen before another word is not split
	if r := d.Lookup("parlez-cela"); r.Match != MatchNone {
		t.Errorf("parlez-cela = %+v", r)
	}
}

func TestFormsNeverReplaceAPlainMatch(t *testing.T) {
	d := mustParse(t, formsSample)
	for q, m := range map[string]Match{"clé": MatchExact, "cle": MatchAccentFolded, "l'été": MatchAfterElision} {
		if r := d.Lookup(q); r.Match != m || r.Inflected() {
			t.Errorf("Lookup(%q) = %+v, want %s", q, r, m)
		}
	}
	// accents are folded only for an -er stem: êtes is être, never a plural of été
	wantForms(t, d, "êtes", "être:irregular_verb")
	// pâtes is not a plural of pâté: the plural rule never ignores accents
	if r := d.Lookup("pâtes"); r.Match != MatchNone || len(r.Forms) != 0 {
		t.Errorf("pâtes = %+v", r)
	}
}

func TestFormsAlsoIrregularBesideAPlainMatch(t *testing.T) {
	d := mustParse(t, formsSample)
	r := d.Lookup("a") // found as à without accents; it is also avoir
	if r.Match != MatchAccentFolded || len(r.Entries) != 1 || r.Entries[0].Word != "à" {
		t.Fatalf("a = %+v", r)
	}
	if got := lemmas(r); strings.Join(got, " ") != "avoir:irregular_verb" {
		t.Fatalf("a also = %v", got)
	}
	if r := d.Lookup("clé"); len(r.Forms) != 0 || r.Forms == nil {
		t.Fatalf("clé forms = %#v, want an empty list", r.Forms)
	}
}

func TestFormsNothingFoundIsNotGuessed(t *testing.T) {
	d := mustParse(t, formsSample)
	for _, q := range []string{"montréal", "xyzzy", "xyzzy-vous", "l'xyzzy"} {
		if r := d.Lookup(q); r.Match != MatchNone || len(r.Entries) != 0 || len(r.Forms) != 0 {
			t.Errorf("Lookup(%q) = %+v", q, r)
		}
	}
}

func TestFormsAreBounded(t *testing.T) {
	var b strings.Builder
	b.WriteString(formsSample)
	// every one of these is a base word the rules propose for "parles"
	for _, w := range []string{"parle", "parl", "parlir", "parlre", "parlesre"} {
		b.WriteString(`{"word":"` + w + `","meanings":["x"]}` + "\n")
	}
	r := mustParse(t, b.String()).Lookup("parles")
	if len(r.Forms) == 0 || len(r.Forms) > MaxForms {
		t.Fatalf("parles forms = %v", lemmas(r))
	}
}

// A plural whose singular is another form of the same table verb (parties:
// partie, a participle of partir) may also be the plural of a noun the file
// has (la partie). The table must not hide that noun: both are shown.
func TestFormsTableDoesNotHideANounPlural(t *testing.T) {
	d := mustParse(t, `{"word":"partie","pos":"nom","meanings":["part"]}
{"word":"partir","pos":"verbe","meanings":["to leave"]}
{"word":"vue","pos":"nom","meanings":["view"]}
{"word":"voir","pos":"verbe","meanings":["to see"]}
{"word":"prise","pos":"nom","meanings":["plug"]}
{"word":"prendre","pos":"verbe","meanings":["to take"]}
{"word":"peu","pos":"adv","meanings":["little"]}
{"word":"pouvoir","pos":"verbe","meanings":["can"]}
{"word":"sac","pos":"nom","meanings":["bag"]}
{"word":"savoir","pos":"verbe","meanings":["to know"]}
{"word":"du","pos":"art","meanings":["some"]}
{"word":"devoir","pos":"verbe","meanings":["must"]}
`)
	wantForms(t, d, "parties", "partir:irregular_verb", "partie:plural")
	wantForms(t, d, "vues", "voir:irregular_verb", "vue:plural")
	wantForms(t, d, "prises", "prendre:irregular_verb", "prise:plural")
	// still precise: peu, sac and du are not other forms of the verb
	wantForms(t, d, "peux", "pouvoir:irregular_verb")
	wantForms(t, d, "sache", "savoir:irregular_verb")
	wantForms(t, d, "dus", "devoir:irregular_verb")
}
