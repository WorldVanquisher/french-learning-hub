package dictionary

import "strings"

// Word-form rules (docs/DICTIONARY.md "Word forms"): when a word is not in the
// file as written, local spelling rules propose the base words it may be a form
// of (a plural, a feminine, a conjugated verb, a form after an elided l' d' qu',
// a verb followed by -vous or -moi), and keep only those the file has. The rules
// know nothing about the sentence, so every base word they find is shown, each
// with the rules that led to it; nothing is chosen silently.

// Rule names, shown by the page in the learner's language.
const (
	RulePlural             = "plural"              // clés -> clé, travaux -> travail
	RuleFeminine           = "feminine"            // bonne -> bon, heureuse -> heureux
	RuleFemininePlural     = "feminine_plural"     // froides -> froid
	RuleVerbER             = "verb_er"             // parlez -> parler, montrera -> montrer
	RuleVerbIR             = "verb_ir"             // remplissez -> remplir
	RuleVerbRE             = "verb_re"             // attend -> attendre
	RuleIrregularVerb      = "irregular_verb"      // sont -> être (the table below)
	RuleIrregularAdjective = "irregular_adjective" // nouvel -> nouveau
	RuleElision            = "elision"             // j'habite read as habite
	RuleHyphen             = "hyphen"              // avez-vous read as avez
)

// MaxForms bounds the base words one lookup shows.
const MaxForms = 6

// Form is one base word a looked-up form may come from.
type Form struct {
	// Lemma is the dictionary's word as written in the file.
	Lemma string `json:"lemma"`
	// Of is the part of the query the rules read (habite for j'habite).
	Of string `json:"of"`
	// Rules lists, in order, every rule that leads from Of to Lemma.
	Rules   []string `json:"rules"`
	Entries []Entry  `json:"entries"`
}

type candidate struct{ lemma, rule string }

// nounAdjectiveEndings maps an ending of a feminine form to the masculine ending.
var feminineEndings = [][2]string{
	{"e", ""}, {"enne", "en"}, {"onne", "on"}, {"elle", "el"}, {"elle", "eau"}, {"ette", "et"},
	{"ète", "et"}, {"ère", "er"}, {"euse", "eux"}, {"euse", "eur"}, {"trice", "teur"}, {"ive", "if"},
	{"che", "c"}, {"que", "c"}, {"ille", "il"}, {"sse", "s"}, {"ouce", "oux"}, {"ieille", "ieux"},
	{"olle", "ou"}, {"aîche", "ais"}, {"ue", ""},
}

var pluralEndings = [][2]string{{"s", ""}, {"x", ""}, {"aux", "al"}, {"aux", "ail"}}

var (
	erEndings = []string{"e", "es", "ent", "ons", "ez", "ais", "ait", "ions", "iez", "aient",
		"é", "ée", "és", "ées", "ant", "a", "as", "ai", "âmes", "âtes", "èrent"}
	irEndings = []string{"is", "it", "issons", "issez", "issent", "issais", "issait", "issions", "issiez",
		"issaient", "isse", "isses", "i", "ie", "ies", "issant", "îmes", "îtes", "irent"}
	reEndings = []string{"", "s", "t", "ons", "ez", "ent", "ais", "ait", "ions", "iez", "aient",
		"e", "es", "u", "ue", "us", "ues", "ant", "is", "it", "irent"}
	futureEndings = []string{"ai", "as", "a", "ons", "ez", "ont", "ais", "ait", "ions", "iez", "aient"}
)

// erStems returns the infinitives an -er stem may come from: parl -> parler,
// mange (mangeons) -> manger, commenç -> commencer, appell -> appeler, pai -> payer.
func erStems(s string) []string {
	if s == "" {
		return nil
	}
	out := []string{s + "er"}
	switch {
	case strings.HasSuffix(s, "ge"):
		out = append(out, s[:len(s)-1]+"er")
	case strings.HasSuffix(s, "ç"):
		out = append(out, strings.TrimSuffix(s, "ç")+"cer")
	case strings.HasSuffix(s, "ll"), strings.HasSuffix(s, "tt"):
		out = append(out, s[:len(s)-1]+"er")
	case len(s) >= 2 && strings.HasSuffix(s, "i") && strings.ContainsRune("aeouy", rune(s[len(s)-2])):
		out = append(out, s[:len(s)-1]+"yer")
	}
	return out
}

// candidates proposes base words for one form, before checking the dictionary.
func candidates(a string) []candidate {
	var out []candidate
	add := func(lemma, rule string) {
		if lemma != "" && lemma != a {
			out = append(out, candidate{lemma, rule})
		}
	}
	// The table is precise where the spelling rules only guess (peux is never
	// the plural of peu), so a form it knows gets only its base words.
	if known := irregular[a]; len(known) > 0 {
		for _, l := range known {
			add(l.lemma, l.rule)
		}
		// parties, vues, prises: when the form without its s is another form
		// of the same verb (partie, vue, prise), it may also be the plural of
		// a noun spelled that way, so that reading is proposed too.
		if sing := strings.TrimSuffix(a, "s"); sing != a && sameLemma(irregular[sing], known) {
			add(sing, RulePlural)
		}
		return out
	}
	for _, p := range pluralEndings {
		if strings.HasSuffix(a, p[0]) {
			add(strings.TrimSuffix(a, p[0])+p[1], RulePlural)
		}
	}
	feminine := func(f, rule string) {
		for _, e := range feminineEndings {
			if strings.HasSuffix(f, e[0]) && len(f) > len(e[0]) {
				add(strings.TrimSuffix(f, e[0])+e[1], rule)
			}
		}
	}
	feminine(a, RuleFeminine)
	if strings.HasSuffix(a, "s") {
		feminine(strings.TrimSuffix(a, "s"), RuleFemininePlural)
	}
	verb := func(stem, rule string, inf func(string) []string) {
		if stem == "" {
			return
		}
		for _, l := range inf(stem) {
			add(l, rule)
		}
	}
	for _, e := range erEndings {
		if strings.HasSuffix(a, e) {
			verb(strings.TrimSuffix(a, e), RuleVerbER, erStems)
		}
	}
	for _, e := range irEndings {
		if strings.HasSuffix(a, e) {
			verb(strings.TrimSuffix(a, e), RuleVerbIR, func(s string) []string { return []string{s + "ir"} })
		}
	}
	for _, e := range reEndings {
		// il attend, tu vends: without an ending only a d stem (attendre, vendre)
		if strings.HasSuffix(a, e) && (len(e) > 1 || strings.HasSuffix(strings.TrimSuffix(a, e), "d")) {
			verb(strings.TrimSuffix(a, e), RuleVerbRE, func(s string) []string { return []string{s + "re"} })
		}
	}
	// future and conditional: the infinitive (or -re without its e) plus an ending
	for _, e := range futureEndings {
		rem := strings.TrimSuffix(a, e)
		if !strings.HasSuffix(a, e) || len(rem) < 3 {
			continue
		}
		switch {
		case strings.HasSuffix(rem, "er"):
			verb(strings.TrimSuffix(rem, "er"), RuleVerbER, erStems)
		case strings.HasSuffix(rem, "ir"):
			add(rem, RuleVerbIR)
		case strings.HasSuffix(rem, "r"):
			add(rem+"e", RuleVerbRE)
		}
	}
	return out
}

// sameLemma reports whether two table readings share a base word.
func sameLemma(a, b []irregularLemma) bool {
	for _, x := range a {
		for _, y := range b {
			if x.lemma == y.lemma {
				return true
			}
		}
	}
	return false
}

// hyphenWords are the words a hyphen joins after a verb or a demonstrative:
// avez-vous, excusez-moi, va-t-il, ce mois-ci, ceux-là.
var hyphenWords = map[string]bool{"je": true, "tu": true, "il": true, "elle": true, "on": true, "nous": true,
	"vous": true, "ils": true, "elles": true, "moi": true, "toi": true, "lui": true, "leur": true, "la": true,
	"le": true, "les": true, "en": true, "y": true, "ce": true, "ci": true, "là": true}

// elidedPronouns are the pronoun pairs an imperative takes after a hyphen
// with an apostrophe: va-t'en, donne-m'en, mets-t'y.
var elidedPronouns = map[string]bool{"t'en": true, "m'en": true, "t'y": true, "m'y": true, "l'en": true, "l'y": true}

// hyphenHead returns avez for avez-vous, va for va-t-il and va-t'en, allez
// for allez-vous-en, or "" when the last part is not one of hyphenWords or
// elidedPronouns. Joined words are taken off the end one by one.
func hyphenHead(s string) string {
	head := s
	for {
		at := strings.LastIndex(head, "-")
		if at <= 0 || !(hyphenWords[head[at+1:]] || elidedPronouns[head[at+1:]]) {
			break
		}
		head = strings.TrimSuffix(head[:at], "-t")
	}
	if head == s {
		return ""
	}
	return head
}

// hyphenPronounBeforeApostrophe reports whether the last apostrophe of a key
// belongs to a pronoun joined by a hyphen (va-t'en), not to an elided word at
// its start (l'eau).
func hyphenPronounBeforeApostrophe(key string) bool {
	at := strings.LastIndex(key, "-")
	return at > 0 && elidedPronouns[key[at+1:]]
}

// find returns the entry indexes for a word as the plain lookup reads it: as
// written, then without accents.
func (d *Dictionary) find(lemma string) []int {
	if idx := d.exact[lemma]; len(idx) > 0 {
		return idx
	}
	return d.folded[Fold(lemma)]
}

// findProposed returns the entry indexes for a base word a rule proposed: as
// written; an -er verb also without accents, for the stem's accent change
// (achète -> achèter -> acheter, préfère -> préférer). Other rules never
// fold, so êtes is not read as a plural of été.
func (d *Dictionary) findProposed(c candidate) []int {
	if idx := d.exact[c.lemma]; len(idx) > 0 || c.rule != RuleVerbER {
		return idx
	}
	return d.folded[Fold(c.lemma)]
}

// forms reads one analysed string a with the rules; lead are the rules that
// produced a from the query (elision, hyphen).
func (d *Dictionary) forms(a string, lead []string, plainToo bool) []Form {
	var out []Form
	at := map[int]int{} // first entry index -> position in out
	push := func(idx []int, rules []string) {
		if pos, ok := at[idx[0]]; ok {
			for _, r := range rules {
				if !contains(out[pos].Rules, r) {
					out[pos].Rules = append(out[pos].Rules, r)
				}
			}
			return
		}
		if len(out) >= MaxForms {
			return
		}
		at[idx[0]] = len(out)
		out = append(out, Form{Lemma: d.all[idx[0]].Word, Of: a, Rules: rules, Entries: d.pick(idx)})
	}
	if plainToo {
		// mois-ci: the head itself is a word, so (as in the plain lookup) no
		// rule is tried on it
		if idx := d.find(a); len(idx) > 0 {
			push(idx, append([]string{}, lead...))
			for _, l := range irregular[a] {
				if idx := d.exact[l.lemma]; len(idx) > 0 {
					push(idx, append(append([]string{}, lead...), l.rule))
				}
			}
			return out
		}
	}
	for _, c := range candidates(a) {
		if idx := d.findProposed(c); len(idx) > 0 {
			push(idx, append(append([]string{}, lead...), c.rule))
		}
	}
	return out
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// inflected tries, in order, the whole key, the key without a trailing -vous
// (and the like), the part after the last apostrophe, and that part without a
// trailing -vous; the first that yields a base word wins.
func (d *Dictionary) inflected(key string) []Form {
	type step struct {
		a        string
		lead     []string
		plainToo bool
	}
	steps := []step{{key, nil, false}}
	if h := hyphenHead(key); h != "" {
		steps = append(steps, step{h, []string{RuleHyphen}, true})
	}
	if at := strings.LastIndex(key, "'"); at >= 0 {
		if tail := strings.TrimLeft(key[at+1:], "'"); tail != "" {
			steps = append(steps, step{tail, []string{RuleElision}, false})
			if h := hyphenHead(tail); h != "" {
				steps = append(steps, step{h, []string{RuleElision, RuleHyphen}, true})
			}
		}
	}
	for _, s := range steps {
		if f := d.forms(s.a, s.lead, s.plainToo); len(f) > 0 {
			return f
		}
	}
	return nil
}

// alsoIrregular lists the irregular-table base words of a found word that are
// not among the entries shown (a: avoir, beside the à found without accents).
func (d *Dictionary) alsoIrregular(a string, shown []Entry) []Form {
	var out []Form
	for _, l := range irregular[a] {
		idx := d.exact[l.lemma]
		if len(idx) == 0 {
			continue
		}
		dup := false
		for _, e := range shown {
			if Normalize(e.Word) == Normalize(d.all[idx[0]].Word) {
				dup = true
			}
		}
		for _, f := range out {
			if f.Lemma == d.all[idx[0]].Word {
				dup = true
			}
		}
		if !dup && len(out) < MaxForms {
			out = append(out, Form{Lemma: d.all[idx[0]].Word, Of: a, Rules: []string{l.rule}, Entries: d.pick(idx)})
		}
	}
	return out
}
