package dictionary

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"sort"
	"strings"
	"testing"
	"unicode"

	"french-learning-app/internal/starter"
)

// The starter-course coverage measurement (F38B-001, F38B-004;
// docs/validation/F38B-wordforms-coverage.md). Every distinct clickable word form of
// the starter course (Reading paragraphs and Listening lines, split as the page's
// wordAt splits them) is looked up in testdata/starter_lemmas.jsonl, a dictionary
// written by hand for this test (base words only, no real dictionary data).
// testdata/starter_forms_gold.tsv names, for every form the plain lookup does not
// find, its category and the base word(s) a learner should be shown.
//
//	go test ./internal/dictionary -run TestStarterCourseCoverage -v

// starterForms returns the distinct normalized clickable forms that contain a letter.
func starterForms(t *testing.T) []string {
	t.Helper()
	var pack struct {
		Days []struct {
			Reading struct {
				Paragraphs []string `json:"paragraphs"`
			} `json:"reading"`
			Listening struct {
				Lines []struct {
					Text string `json:"text"`
				} `json:"lines"`
			} `json:"listening"`
		} `json:"days"`
	}
	if err := json.Unmarshal(starter.PackJSON(), &pack); err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	add := func(text string) {
		for _, w := range clickableWords(text) {
			k := Normalize(w)
			if strings.IndexFunc(k, unicode.IsLetter) >= 0 {
				seen[k] = true
			}
		}
	}
	for _, d := range pack.Days {
		for _, p := range d.Reading.Paragraphs {
			add(p)
		}
		for _, l := range d.Listening.Lines {
			add(l.Text)
		}
	}
	out := make([]string, 0, len(seen))
	for k := range seen {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// clickableWords splits text the way web/src/components/wordAt.ts reads a click: letters,
// marks and digits, joined by an apostrophe or hyphen that has a word character on both sides.
func clickableWords(text string) []string {
	rs := []rune(text)
	isWord := func(i int) bool {
		return i >= 0 && i < len(rs) && (unicode.IsLetter(rs[i]) || unicode.Is(unicode.M, rs[i]) || unicode.IsDigit(rs[i]))
	}
	joins := func(i int) bool {
		return i > 0 && i < len(rs)-1 && strings.ContainsRune("'’ʼ-‑", rs[i]) && isWord(i-1) && isWord(i+1)
	}
	var out []string
	for i := 0; i < len(rs); {
		if !isWord(i) {
			i++
			continue
		}
		j := i
		for j < len(rs) && (isWord(j) || joins(j)) {
			j++
		}
		out = append(out, string(rs[i:j]))
		i = j
	}
	return out
}

func loadStarterLemmas(t *testing.T) *Dictionary {
	t.Helper()
	f, err := os.Open("testdata/starter_lemmas.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	d, err := Parse(f)
	if err != nil {
		t.Fatal(err)
	}
	return d
}

type goldRow struct {
	form, category string
	lemmas         []string
}

func loadGold(t *testing.T) map[string]goldRow {
	t.Helper()
	f, err := os.Open("testdata/starter_forms_gold.tsv")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	gold := map[string]goldRow{}
	sc := bufio.NewScanner(f)
	for n := 1; sc.Scan(); n++ {
		line := sc.Text()
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		cols := strings.Split(line, "\t")
		if len(cols) != 3 {
			t.Fatalf("gold line %d: want 3 tab-separated columns, got %q", n, line)
		}
		r := goldRow{form: cols[0], category: cols[1]}
		if cols[2] != "-" {
			r.lemmas = strings.Split(cols[2], ",")
		}
		if _, dup := gold[r.form]; dup {
			t.Fatalf("gold line %d: %q twice", n, r.form)
		}
		gold[r.form] = r
	}
	return gold
}

// coverageCategories is the order of the report's rows.
var coverageCategories = []string{"plural", "feminine", "feminine_plural", "verb_er", "verb_ir", "verb_re",
	"verb_irregular", "elision", "hyphen", "proper_name", "other"}

type coverageRow struct{ total, found, right, several, wrong int }

// starterCoverage looks every form up; lookup is the plain lookup or the one with
// word-form rules. right: an expected base word is among those shown; several: more
// than one base word is shown; wrong: something is shown and no expected base word.
func starterCoverage(t *testing.T, lookup func(string) Result) (forms int, plain int, rows map[string]*coverageRow) {
	t.Helper()
	d := loadStarterLemmas(t)
	gold := loadGold(t)
	rows = map[string]*coverageRow{}
	for _, c := range coverageCategories {
		rows[c] = &coverageRow{}
	}
	all := starterForms(t)
	seen := map[string]bool{}
	for _, f := range all {
		if len(d.lookupPlain(f).Entries) > 0 {
			plain++
			if _, ok := gold[f]; ok {
				t.Errorf("gold row %q: the plain lookup finds it, remove the row", f)
			}
			continue
		}
		g, ok := gold[f]
		if !ok {
			t.Errorf("starter form %q is not found by the plain lookup and has no gold row", f)
			continue
		}
		seen[f] = true
		row := rows[g.category]
		if row == nil {
			t.Fatalf("gold row %q: unknown category %q", f, g.category)
		}
		row.total++
		r := lookup(f)
		if len(r.Entries) == 0 {
			continue
		}
		row.found++
		shown := r.BaseWords()
		if len(shown) > 1 {
			row.several++
		}
		hit := false
		for _, want := range g.lemmas {
			for _, s := range shown {
				if Normalize(s) == want {
					hit = true
				}
			}
		}
		if hit {
			row.right++
		} else {
			row.wrong++
		}
	}
	for f := range gold {
		if !seen[f] {
			t.Errorf("gold row %q is not a starter form", f)
		}
	}
	return len(all), plain, rows
}

func coverageTable(forms, plain int, rows map[string]*coverageRow) string {
	var b strings.Builder
	fmt.Fprintf(&b, "forms %d, found by the plain lookup %d, not found by it %d\n", forms, plain, forms-plain)
	b.WriteString("| category | forms | something shown | expected base word shown | several base words | only other words |\n| --- | --- | --- | --- | --- | --- |\n")
	var tot coverageRow
	for _, c := range coverageCategories {
		r := rows[c]
		fmt.Fprintf(&b, "| %s | %d | %d | %d | %d | %d |\n", c, r.total, r.found, r.right, r.several, r.wrong)
		tot.total += r.total
		tot.found += r.found
		tot.right += r.right
		tot.several += r.several
		tot.wrong += r.wrong
	}
	fmt.Fprintf(&b, "| all | %d | %d | %d | %d | %d |\n", tot.total, tot.found, tot.right, tot.several, tot.wrong)
	return b.String()
}

func TestStarterCourseCoverage(t *testing.T) {
	d := loadStarterLemmas(t)
	forms, plain, before := starterCoverage(t, d.lookupPlain)
	_, _, after := starterCoverage(t, d.Lookup)
	byMatch := map[Match]int{}
	var also []string
	for _, f := range starterForms(t) {
		if r := d.lookupPlain(f); len(r.Entries) > 0 {
			byMatch[r.Match]++
			if full := d.Lookup(f); len(full.Forms) > 0 {
				also = append(also, f+" ("+strings.Join(full.BaseWords(), ",")+" / also "+full.Forms[0].Lemma+")")
			}
		}
	}
	t.Logf("dictionary entries %d\nplain lookup: exact %d, accent_folded %d, after_elision %d\nBEFORE (plain lookup):\n%s\nAFTER (with word-form rules):\n%s\nfound by the plain lookup and also shown as an irregular form: %d: %s",
		d.Len(), byMatch[MatchExact], byMatch[MatchAccentFolded], byMatch[MatchAfterElision],
		coverageTable(forms, plain, before), coverageTable(forms, plain, after), len(also), strings.Join(also, "; "))
	for _, c := range coverageCategories {
		if r := after[c]; r.wrong > 0 {
			t.Errorf("%s: %d forms show only base words the gold file does not expect", c, r.wrong)
		}
	}
	for _, c := range []string{"plural", "feminine", "feminine_plural", "verb_er", "verb_ir", "verb_re", "verb_irregular", "elision", "hyphen"} {
		if r := after[c]; r.right != r.total {
			t.Errorf("%s: the rules show the expected base word for %d of %d forms", c, r.right, r.total)
		}
	}
	if os.Getenv("FLH_WORDFORMS_LIST") != "" {
		gold := loadGold(t)
		for _, f := range starterForms(t) {
			if g, ok := gold[f]; ok {
				r := d.Lookup(f)
				var rs []string
				for _, x := range r.Forms {
					rs = append(rs, x.Lemma+"("+strings.Join(x.Rules, "+")+")")
				}
				fmt.Printf("%s\t%s\t%s\t%s\n", f, g.category, strings.Join(g.lemmas, ","), strings.Join(rs, " "))
			}
		}
	}
}
