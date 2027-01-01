package dictionary

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// contextSample is written for these tests (invented lines, not real
// dictionary data). tire and reste list the verb form first, as a converted
// dictionary may; arrivée has only its noun line.
const contextSample = `{"word":"tire","pos":"verbe, forme de « tirer »","meanings":["pulls"]}
{"word":"tire","pos":"nom f.","meanings":["car (informal)"]}
{"word":"reste","pos":"verbe","meanings":["stays"]}
{"word":"reste","pos":"nom m.","meanings":["rest, remainder"]}
{"word":"rester","pos":"verbe","meanings":["to stay"]}
{"word":"tirer","pos":"verbe","meanings":["to pull"]}
{"word":"porte","pos":"verbe","meanings":["carries"]}
{"word":"porte","pos":"noun","meanings":["door"]}
{"word":"arrivée","pos":"nom f.","meanings":["arrival"]}
{"word":"arriver","pos":"verbe","meanings":["to arrive"]}
{"word":"aller","pos":"verbe","meanings":["to go"]}
{"word":"en","pos":"pronom","meanings":["of it"]}
{"word":"souvenir","pos":"verbe","meanings":["to remember"]}
{"word":"clé","pos":"nom","meanings":["key"]}
`

func posList(entries []Entry) string {
	var out []string
	for _, e := range entries {
		out = append(out, e.Word+"/"+e.POS)
	}
	return strings.Join(out, " | ")
}

func TestNounFirstAfterAnArticle(t *testing.T) {
	d := mustParse(t, contextSample)
	for _, before := range []string{"la", "La", "le", "les", "un", "une", "des", "«la"} {
		r := d.LookupAfter("tire", before)
		if !r.NounFirst || len(r.Entries) != 2 || r.Entries[0].POS != "nom f." || r.Entries[1].POS != "verbe, forme de « tirer »" {
			t.Errorf("LookupAfter(tire, %q): noun_first %v, entries %s", before, r.NounFirst, posList(r.Entries))
		}
	}
	r := d.LookupAfter("reste", "le")
	if !r.NounFirst || r.Entries[0].POS != "nom m." {
		t.Errorf("le reste: %s", posList(r.Entries))
	}
	// "noun" written in English counts too
	if r := d.LookupAfter("porte", "une"); r.Entries[0].POS != "noun" {
		t.Errorf("une porte: %s", posList(r.Entries))
	}
}

func TestNounFirstAfterAnElidedArticle(t *testing.T) {
	d := mustParse(t, contextSample)
	for _, q := range []string{"l'tire", "l’tire", "L'tire"} { // both apostrophes
		r := d.Lookup(q)
		if !r.NounFirst || r.Match != MatchAfterElision || r.Entries[0].POS != "nom f." {
			t.Errorf("Lookup(%q): noun_first %v, %s", q, r.NounFirst, posList(r.Entries))
		}
	}
}

func TestOrderUnchangedWithoutAnArticle(t *testing.T) {
	d := mustParse(t, contextSample)
	for _, before := range []string{"", "il", "je", "de", "elle", "lae", "d'"} {
		r := d.LookupAfter("tire", before)
		if r.NounFirst || r.Entries[0].POS != "verbe, forme de « tirer »" {
			t.Errorf("LookupAfter(tire, %q): noun_first %v, %s", before, r.NounFirst, posList(r.Entries))
		}
	}
	// a plain Lookup keeps file order
	if r := d.Lookup("tire"); r.NounFirst || r.Entries[0].POS != "verbe, forme de « tirer »" {
		t.Errorf("Lookup(tire): %s", posList(r.Entries))
	}
	// d' is not an article
	if r := d.Lookup("d'tire"); r.NounFirst || r.Entries[0].POS != "verbe, forme de « tirer »" {
		t.Errorf("Lookup(d'tire): %s", posList(r.Entries))
	}
}

func TestNounFirstOrdersInflectedForms(t *testing.T) {
	// tires is no line of its own: both base readings come through the rules.
	d := mustParse(t, contextSample)
	r := d.LookupAfter("tires", "les")
	if r.Match != MatchInflected || len(r.Forms) == 0 {
		t.Fatalf("les tires: %+v", r)
	}
	if r.Entries[0].POS != "nom f." || r.Forms[0].Entries[0].POS != "nom f." {
		t.Errorf("les tires: forms %v entries %s", lemmas(r), posList(r.Entries))
	}
	n := 0
	for _, f := range r.Forms {
		for _, e := range f.Entries {
			if r.Entries[n].POS != e.POS || r.Entries[n].Word != e.Word {
				t.Errorf("entries %d differ from the forms' order", n)
			}
			n++
		}
	}
}

func TestImperativeWithPronounGivesTheVerbFirst(t *testing.T) {
	d := mustParse(t, contextSample)
	for _, q := range []string{"va-t'en", "va-t’en", "Va-t'en", "va-t-en", "allez-vous-en"} {
		r := d.Lookup(q)
		if r.Match != MatchInflected || len(r.Forms) == 0 || r.Forms[0].Lemma != "aller" {
			t.Errorf("Lookup(%q): match %q forms %v", q, r.Match, lemmas(r))
		}
	}
	// souviens-t'en: a regular verb is not in the irregular table; the head
	// is still read as the verb part
	if r := d.Lookup("souviens-t'en"); r.Match == MatchAfterElision {
		t.Errorf("souviens-t'en read as en: %+v", r)
	}
	// l'en stays an elision (no hyphen before the apostrophe)
	if r := d.Lookup("l'en"); r.Match != MatchAfterElision {
		t.Errorf("l'en: %+v", r)
	}
	// an unknown head falls back to the part after the apostrophe
	if r := d.Lookup("xyzzy-t'en"); r.Match != MatchAfterElision || r.Entries[0].Word != "en" {
		t.Errorf("xyzzy-t'en: %+v", r)
	}
}

func TestPastParticipleListedBesideTheNoun(t *testing.T) {
	d := mustParse(t, contextSample)
	for _, q := range []string{"arrivée", "arrivées", "l'arrivée"} {
		r := d.Lookup(q)
		if q == "arrivées" {
			// not a line of its own: the rules give the noun plural and the verb
			if r.Match != MatchInflected || strings.Join(lemmas(r), " ") != "arrivée:plural arriver:verb_er" {
				t.Errorf("arrivées: %v", lemmas(r))
			}
			continue
		}
		if len(r.Entries) != 1 || r.Entries[0].Word != "arrivée" {
			t.Errorf("Lookup(%q) entries %s", q, posList(r.Entries))
		}
		if got := strings.Join(lemmas(r), " "); got != "arriver:verb_er" {
			t.Errorf("Lookup(%q) also = %q, want arriver:verb_er", q, got)
		}
	}
	// a word without a past-participle ending gets no verb proposed
	if r := d.Lookup("clé"); len(r.Forms) != 0 {
		t.Errorf("clé: %v", lemmas(r))
	}
}

func TestLicenceNextToTheFile(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "fr.jsonl")
	if err := os.WriteFile(p, []byte(contextSample), 0o600); err != nil {
		t.Fatal(err)
	}
	if s := NewService(p, 0).Status(); s.Source != "" || s.Licence != "" || s.LicenceURL != "" {
		t.Fatalf("no licence file: %+v", s)
	}
	licence := "fr.jsonl: invented words.\n\nSource: Some Wiki (https://wiki.example), written by its contributors, as\nextracted by a tool.\nLicence: Creative Commons Attribution-ShareAlike 4.0, https://creativecommons.org/licenses/by-sa/4.0/\n(also other terms).\n"
	if err := os.WriteFile(filepath.Join(dir, "LICENCE.txt"), []byte(licence), 0o600); err != nil {
		t.Fatal(err)
	}
	s := NewService(p, 0).Status()
	if s.State != StateReady || s.Source != "Some Wiki" || s.Licence != "Creative Commons Attribution-ShareAlike 4.0" ||
		s.LicenceURL != "https://creativecommons.org/licenses/by-sa/4.0/" {
		t.Fatalf("licence: %+v", s)
	}
	// a URL that is not https is not offered as a link
	bad := "Source: X\nLicence: Y, javascript:alert(1)\n"
	if err := os.WriteFile(filepath.Join(dir, "LICENCE.txt"), []byte(bad), 0o600); err != nil {
		t.Fatal(err)
	}
	if s := NewService(p, 0).Status(); s.Source != "X" || s.Licence != "Y" || s.LicenceURL != "" {
		t.Fatalf("bad url: %+v", s)
	}
}

func TestPastParticipleOnlyForAVerbSpelledExactly(t *testing.T) {
	// fée is no form of the noun fer, and côté none of coter: the verb a
	// participle points to must be a verb line spelled with the same accents.
	d := mustParse(t, contextSample+`{"word":"fée","pos":"nom f.","meanings":["fairy"]}
{"word":"fer","pos":"nom m.","meanings":["iron"]}
{"word":"côté","pos":"nom m.","meanings":["side"]}
{"word":"coter","pos":"verbe","meanings":["to rate"]}
{"word":"entrée","pos":"nom f.","meanings":["entrance"]}
{"word":"entrer","pos":"verb","meanings":["to enter"]}
`)
	// (fées, not a line of its own, goes through the word-form rules as before; not this rule.)
	for _, q := range []string{"fée", "côté"} {
		if r := d.Lookup(q); len(r.Forms) != 0 {
			t.Errorf("Lookup(%q) also = %v, want none", q, lemmas(r))
		}
	}
	if got := strings.Join(lemmas(d.Lookup("entrée")), " "); got != "entrer:verb_er" {
		t.Errorf("entrée also = %q, want entrer:verb_er", got)
	}
}
