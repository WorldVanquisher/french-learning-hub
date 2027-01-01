package dictionary

import (
	"bufio"
	"io"
	"os"
	"path/filepath"
	"strings"
	"unicode"
)

// Context rules (docs/DICTIONARY.md "Order of the answer"): the only sentence
// context a lookup uses is the word just before it. After an article the
// noun readings come first; nothing is dropped, only reordered.

// articles are the words after which a noun reading is the likely one.
var articles = map[string]bool{"le": true, "la": true, "les": true, "un": true, "une": true, "des": true}

// articleBefore reports whether before (the word in front of the looked-up
// word, as the page sent it) is an article.
func articleBefore(before string) bool { return articles[Normalize(before)] }

// elidedArticle reports whether a normalized key starts with the elided
// article l' (l'arrivée), the only apostrophe in it.
func elidedArticle(key string) bool {
	return strings.HasPrefix(key, "l'") && strings.Count(key, "'") == 1
}

// isNoun reports whether a part of speech names a noun: its first word is nom
// (French) or noun / n (English), in any case: "nom f.", "noun", "n.".
func isNoun(pos string) bool {
	first := strings.FieldsFunc(strings.ToLower(pos), func(r rune) bool { return !unicode.IsLetter(r) })
	if len(first) == 0 {
		return false
	}
	switch first[0] {
	case "nom", "noun", "n", "substantif":
		return true
	}
	return false
}

// nounsFirst returns entries with the noun lines first; the order within
// each group is kept.
func nounsFirst(entries []Entry) []Entry {
	out := make([]Entry, 0, len(entries))
	for _, e := range entries {
		if isNoun(e.POS) {
			out = append(out, e)
		}
	}
	for _, e := range entries {
		if !isNoun(e.POS) {
			out = append(out, e)
		}
	}
	return out
}

// isVerb reports whether a part of speech names a verb: its first word is
// verbe (French) or verb / v (English), in any case: "verbe /a.ʁi.ve/", "v.".
func isVerb(pos string) bool {
	first := strings.FieldsFunc(strings.ToLower(pos), func(r rune) bool { return !unicode.IsLetter(r) })
	return len(first) > 0 && (first[0] == "verbe" || first[0] == "verb" || first[0] == "v")
}

func hasVerb(entries []Entry) bool {
	for _, e := range entries {
		if isVerb(e.POS) {
			return true
		}
	}
	return false
}

func hasNoun(entries []Entry) bool {
	for _, e := range entries {
		if isNoun(e.POS) {
			return true
		}
	}
	return false
}

// putNounsFirst reorders a result in place for a word after an article: the
// entries, and the base words (a base word with a noun line first). With
// MatchInflected the entries are rebuilt in the forms' new order.
func (r *Result) putNounsFirst() {
	r.NounFirst = true
	forms := make([]Form, 0, len(r.Forms))
	for _, f := range r.Forms {
		if hasNoun(f.Entries) {
			f.Entries = nounsFirst(f.Entries)
			forms = append(forms, f)
		}
	}
	for _, f := range r.Forms {
		if !hasNoun(f.Entries) {
			forms = append(forms, f)
		}
	}
	r.Forms = forms
	if r.Inflected() {
		r.Entries = []Entry{}
		for _, f := range r.Forms {
			r.Entries = append(r.Entries, f.Entries...)
		}
		return
	}
	r.Entries = nounsFirst(r.Entries)
}

// LookupAfter is Lookup for a word the page found right after another word
// (before; empty when there is none): after le, la, les, un, une or des the
// noun readings come first. Lookup does the same for l' inside the query.
func (d *Dictionary) LookupAfter(query, before string) Result {
	res := d.Lookup(query)
	if !res.NounFirst && len(res.Entries) > 0 && articleBefore(before) {
		res.putNounsFirst()
	}
	return res
}

// participleEndings are the -er past participle endings: arrivée is also a
// form of arriver.
var participleEndings = []string{"ées", "és", "ée", "é"}

// alsoParticiple proposes the -er verb a found word may be the past
// participle of (arrivée: arriver), when the file has that verb and the
// irregular table does not already know the word. It reads only the
// spelling, never how an entry is written.
func (d *Dictionary) alsoParticiple(a string, shown []Entry, have []Form) []Form {
	if len(irregular[a]) > 0 {
		return nil
	}
	for _, end := range participleEndings {
		if !strings.HasSuffix(a, end) || len(a) == len(end) {
			continue
		}
		for _, lemma := range erStems(strings.TrimSuffix(a, end)) {
			// Exact spelling only (côté is no form of coter), and a verb line
			// (fée is no form of the noun fer).
			idx := d.exact[lemma]
			if len(idx) == 0 || !hasVerb(d.pick(idx)) {
				continue
			}
			word := d.all[idx[0]].Word
			for _, e := range shown {
				if Normalize(e.Word) == Normalize(word) {
					return nil
				}
			}
			for _, f := range have {
				if f.Lemma == word {
					return nil
				}
			}
			return []Form{{Lemma: word, Of: a, Rules: []string{RuleVerbER}, Entries: d.pick(idx)}}
		}
		return nil
	}
	return nil
}

// MaxLicenceBytes bounds the licence file read next to the dictionary.
const MaxLicenceBytes = 64 << 10

// readLicence reads the optional LICENCE.txt (or LICENSE.txt) next to the
// dictionary file: the text after "Source:" up to the first " (" or comma,
// and after "Licence:" (or "License:") up to the first comma, with the first
// https:// address on that line. A missing or unreadable file gives nothing.
func readLicence(dictPath string) (source, licence, url string) {
	for _, name := range []string{"LICENCE.txt", "LICENSE.txt"} {
		f, err := os.Open(filepath.Join(filepath.Dir(dictPath), name))
		if err != nil {
			continue
		}
		sc := bufio.NewScanner(io.LimitReader(f, MaxLicenceBytes))
		for sc.Scan() {
			line := strings.TrimSpace(sc.Text())
			if v, ok := field(line, "Source:"); ok && source == "" {
				source = cut(v, " (", ",")
			}
			for _, key := range []string{"Licence:", "License:"} {
				if v, ok := field(line, key); ok && licence == "" {
					licence = cut(v, ",")
					url = httpsURL(v)
				}
			}
		}
		f.Close()
		return source, licence, url
	}
	return "", "", ""
}

func field(line, key string) (string, bool) {
	if len(line) < len(key) || !strings.EqualFold(line[:len(key)], key) {
		return "", false
	}
	return strings.TrimSpace(line[len(key):]), true
}

// cut returns s up to the first of the separators, trimmed and at most 120 characters.
func cut(s string, seps ...string) string {
	for _, sep := range seps {
		if i := strings.Index(s, sep); i >= 0 {
			s = s[:i]
		}
	}
	s = strings.TrimSpace(s)
	if r := []rune(s); len(r) > 120 {
		s = string(r[:120])
	}
	return s
}

func httpsURL(s string) string {
	i := strings.Index(s, "https://")
	if i < 0 {
		return ""
	}
	u := strings.TrimRight(strings.Fields(s[i:])[0], ").,;")
	if len(u) <= len("https://") || len(u) > 300 {
		return ""
	}
	return u
}
