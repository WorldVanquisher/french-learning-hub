package dictionary

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A tiny dictionary written for these tests (not taken from any real
// dictionary). Format: dictionary_v1, one JSON object per line.
const sample = `{"word":"rendre","pos":"verbe","meanings":["to give back","to make (+ adjective)"]}
{"word":"se rendre","pos":"verbe","meanings":["to go (to a place)"]}
{"word":"rendu","pos":"nom","meanings":["rendering"]}
{"word":"Où","pos":"adverbe","meanings":["where"]}
{"word":"ou","pos":"conjonction","meanings":["or"]}
{"word":"eau","pos":"nom","meanings":["water"]}
{"word":"aujourd'hui","pos":"adverbe","meanings":["today"]}
{"word":"é","meanings":["e acute"]}
{"word":"Pâques","pos":"nom","meanings":["Easter"]}
{"word":"rendre","pos":"nom","meanings":["a second line for the same word"]}
`

func mustParse(t *testing.T, text string) *Dictionary {
	t.Helper()
	d, err := Parse(strings.NewReader(text))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	return d
}

func TestNormalizeRules(t *testing.T) {
	cases := map[string]string{
		"Rendus":      "rendus",
		"  RENDUS \n": "rendus",
		"aujourd’hui": "aujourd'hui", // U+2019
		"aujourdʼhui": "aujourd'hui", // U+02BC
		"aujourd'hui": "aujourd'hui",
		"«rendus»":    "rendus",
		"…rendus,":    "rendus",
		"(l'eau)":     "l'eau",
		"Pâques":      "pâques", // accents are kept by Normalize
		"été":       "été",    // decomposed input is composed
		"peut-être":   "peut-être",
		"peut‑être":   "peut-être", // non-breaking hyphen
		"'":           "",
		"":            "",
	}
	for in, want := range cases {
		if got := Normalize(in); got != want {
			t.Errorf("Normalize(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestLookupExactCaseAndApostrophes(t *testing.T) {
	d := mustParse(t, sample)
	for _, q := range []string{"rendre", "RENDRE", "Rendre", " rendre,"} {
		r := d.Lookup(q)
		if r.Match != MatchExact || len(r.Entries) != 2 {
			t.Fatalf("Lookup(%q) = %+v", q, r)
		}
	}
	for _, q := range []string{"aujourd'hui", "aujourd’hui", "aujourdʼhui", "Aujourd’hui"} {
		if r := d.Lookup(q); r.Match != MatchExact || len(r.Entries) != 1 || r.Entries[0].Meanings[0] != "today" {
			t.Fatalf("Lookup(%q) = %+v", q, r)
		}
	}
}

func TestLookupSameWordLinesMergeInFileOrder(t *testing.T) {
	r := mustParse(t, sample).Lookup("rendre")
	if len(r.Entries) != 2 || r.Entries[0].POS != "verbe" || r.Entries[1].POS != "nom" {
		t.Fatalf("entries = %+v", r.Entries)
	}
}

func TestLookupAccentsExactBeforeFolded(t *testing.T) {
	d := mustParse(t, sample)
	// "où" exists with its accent: the accent-insensitive "ou" must not win.
	if r := d.Lookup("où"); r.Match != MatchExact || r.Entries[0].Meanings[0] != "where" {
		t.Fatalf("où = %+v", r)
	}
	if r := d.Lookup("ou"); r.Match != MatchExact || r.Entries[0].Meanings[0] != "or" {
		t.Fatalf("ou = %+v", r)
	}
	// "Paques" (no accent) is found only by folding, and says so.
	r := d.Lookup("Paques")
	if r.Match != MatchAccentFolded || len(r.Entries) != 1 || r.Entries[0].Word != "Pâques" {
		t.Fatalf("Paques = %+v", r)
	}
	// The other direction: query has an accent the entry lacks.
	if r := d.Lookup("éau"); r.Match != MatchAccentFolded || r.Entries[0].Word != "eau" {
		t.Fatalf("éau = %+v", r)
	}
}

func TestLookupElisionFallbackOnly(t *testing.T) {
	d := mustParse(t, sample)
	r := d.Lookup("l’eau")
	if r.Match != MatchAfterElision || len(r.Entries) != 1 || r.Entries[0].Word != "eau" {
		t.Fatalf("l'eau = %+v", r)
	}
	// A whole-word entry wins over the elision split.
	if r := d.Lookup("aujourd'hui"); r.Match != MatchExact {
		t.Fatalf("aujourd'hui = %+v", r)
	}
	// No second fallback: nothing after the apostrophe, or still not found.
	if r := d.Lookup("l'"); r.Match != MatchNone {
		t.Fatalf("l' = %+v", r)
	}
	if r := d.Lookup("l'inconnu"); r.Match != MatchNone || len(r.Entries) != 0 {
		t.Fatalf("l'inconnu = %+v", r)
	}
}

func TestLookupFormsListEveryBaseWord(t *testing.T) {
	d := mustParse(t, sample)
	// "rendus" may be the plural of rendu or a participle of rendre: both are
	// shown, each with its rule, and neither is picked.
	r := d.Lookup("rendus")
	if r.Match != MatchInflected || len(r.Forms) != 2 || r.Forms[0].Lemma != "rendu" || r.Forms[1].Lemma != "rendre" ||
		r.Forms[0].Rules[0] != RulePlural || r.Forms[1].Rules[0] != RuleVerbRE || len(r.Entries) != 3 {
		t.Fatalf("rendus = %+v", r)
	}
	if r := d.Lookup("inconnus"); r.Match != MatchNone || len(r.Entries) != 0 || r.Forms == nil {
		t.Fatalf("inconnus = %+v", r)
	}
	if r := d.Lookup(""); r.Match != MatchNone {
		t.Fatalf("empty = %+v", r)
	}
}

func TestParseRejectsBadFilesWithLineNumbers(t *testing.T) {
	cases := map[string]string{
		"not json":        "{\"word\":\"a\",\"meanings\":[\"x\"]}\nthis is not json\n",
		"missing word":    `{"meanings":["x"]}`,
		"empty word":      `{"word":"  ","meanings":["x"]}`,
		"no meanings":     `{"word":"a"}`,
		"empty meanings":  `{"word":"a","meanings":[]}`,
		"blank meaning":   `{"word":"a","meanings":[" "]}`,
		"meanings string": `{"word":"a","meanings":"x"}`,
		"word too long":   `{"word":"` + strings.Repeat("a", MaxWordRunes+1) + `","meanings":["x"]}`,
		"long line":       `{"word":"a","meanings":["` + strings.Repeat("x", MaxLineBytes) + `"]}`,
		"invalid utf8":    "{\"word\":\"a\xff\",\"meanings\":[\"x\"]}",
	}
	for name, text := range cases {
		_, err := Parse(strings.NewReader(text))
		if err == nil {
			t.Errorf("%s: no error", name)
			continue
		}
		if !strings.Contains(err.Error(), "line ") {
			t.Errorf("%s: error %q names no line", name, err)
		}
	}
	if _, err := Parse(strings.NewReader("{\"word\":\"a\",\"meanings\":[\"x\"]}\nbad\n")); err == nil || !strings.Contains(err.Error(), "line 2") {
		t.Fatalf("want line 2, got %v", err)
	}
}

func TestParseToleratesBlankLinesBOMCRLFAndExtraFields(t *testing.T) {
	text := "\xef\xbb\xbf{\"word\":\"a\",\"meanings\":[\"x\"],\"source\":\"conv\"}\r\n\r\n   \r\n{\"word\":\"b\",\"meanings\":[\"y\"]}\r\n"
	d := mustParse(t, text)
	if d.Len() != 2 {
		t.Fatalf("Len = %d", d.Len())
	}
	if r := d.Lookup("a"); r.Match != MatchExact {
		t.Fatalf("a = %+v", r)
	}
}

func TestParseEmptyFileIsAnError(t *testing.T) {
	if _, err := Parse(strings.NewReader("\n\n")); err == nil {
		t.Fatal("an empty dictionary should be refused")
	}
}

func TestServiceStates(t *testing.T) {
	dir := t.TempDir()
	good := filepath.Join(dir, "d.jsonl")
	if err := os.WriteFile(good, []byte(sample), 0o600); err != nil {
		t.Fatal(err)
	}
	bad := filepath.Join(dir, "bad.jsonl")
	_ = os.WriteFile(bad, []byte("nope\n"), 0o600)
	big := filepath.Join(dir, "big.jsonl")
	_ = os.WriteFile(big, []byte(sample), 0o600)

	if s := NewService("", 0).Status(); s.State != StateDisabled {
		t.Fatalf("empty path: %+v", s)
	}
	s := NewService(good, 0)
	if st := s.Status(); st.State != StateReady || st.Entries != 10 {
		t.Fatalf("good: %+v", st)
	}
	if _, ok := s.Lookup("eau"); !ok {
		t.Fatal("ready service must look up")
	}
	for name, svc := range map[string]*Service{
		"missing":   NewService(filepath.Join(dir, "none.jsonl"), 0),
		"bad":       NewService(bad, 0),
		"directory": NewService(dir, 0),
		"too large": NewService(big, 10),
	} {
		st := svc.Status()
		if st.State != StateError || st.Message == "" {
			t.Errorf("%s: %+v", name, st)
		}
		if strings.Contains(st.Message, dir) {
			t.Errorf("%s: message leaks the path: %q", name, st.Message)
		}
		if _, ok := svc.Lookup("eau"); ok {
			t.Errorf("%s: a failed service must not look up", name)
		}
	}
	if st := NewService(big, 10).Status(); !strings.Contains(st.Message, "too large") {
		t.Errorf("size message: %q", st.Message)
	}
}

// The lookup is local: the package must not be able to reach the network or
// start a program. A static check of its non-test imports.
func TestPackageHasNoNetworkOrProcessImports(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		src, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for _, banned := range []string{`"net"`, `"net/http"`, `"os/exec"`, `"net/url"`, `"database/sql"`} {
			if strings.Contains(string(src), banned) {
				t.Errorf("%s imports %s", f, banned)
			}
		}
	}
}

// Review fixes (flh-dictrev): ligatures, last apostrophe, space runs, meaning count.
func TestLookupLigaturesFoldBothWays(t *testing.T) {
	d := mustParse(t, `{"word":"cœur","meanings":["heart"]}
{"word":"soeur","meanings":["sister"]}
{"word":"ex æquo","meanings":["tied"]}
`)
	for q, want := range map[string]string{"coeur": "cœur", "CŒUR": "cœur", "cœur": "cœur", "sœur": "soeur", "soeur": "soeur", "ex aequo": "ex æquo"} {
		r := d.Lookup(q)
		if len(r.Entries) != 1 || r.Entries[0].Word != want {
			t.Fatalf("%q = %+v, want %q", q, r, want)
		}
	}
	if r := d.Lookup("coeur"); r.Match != MatchAccentFolded {
		t.Fatalf("coeur should be reported as found by folding: %+v", r)
	}
	if r := d.Lookup("cœur"); r.Match != MatchExact {
		t.Fatalf("cœur is exact: %+v", r)
	}
}

func TestLookupElisionUsesTheLastApostrophe(t *testing.T) {
	d := mustParse(t, `{"word":"il","meanings":["he"]}
{"word":"qu'il","meanings":["that he"]}
`)
	// A chain of apostrophes splits at the LAST one.
	if r := d.Lookup("x'y'il"); r.Match != MatchAfterElision || r.Entries[0].Word != "il" {
		t.Fatalf("x'y'il must fall back to the part after the last apostrophe: %+v", r)
	}
}

func TestNormalizeCollapsesSpaceRunsAndNoBreakSpace(t *testing.T) {
	if got := Normalize("  se \t rendre\u00a0 "); got != "se rendre" {
		t.Fatalf("got %q", got)
	}
}

func TestParseMeaningCountLimit(t *testing.T) {
	many := strings.Repeat(`"m",`, MaxMeanings) + `"m"`
	if _, err := Parse(strings.NewReader(`{"word":"a","meanings":[` + many + `]}`)); err == nil || !strings.Contains(err.Error(), "line 1") {
		t.Fatalf("51 meanings must be refused with the line number, got %v", err)
	}
	ok := strings.Repeat(`"m",`, MaxMeanings-1) + `"m"`
	if _, err := Parse(strings.NewReader(`{"word":"a","meanings":[` + ok + `]}`)); err != nil {
		t.Fatalf("50 meanings are allowed: %v", err)
	}
}
