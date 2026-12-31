// Package dictionary is the read-only local word lookup behind "click a word
// to see its meaning" in Reading and Listening.
//
// The data is one file the owner places outside the repository (the setting
// FLH_DICTIONARY_FILE names it). Nothing is read until that setting is set;
// nothing is fetched, nothing is sent to a provider, and a lookup is never
// stored. The format and the lookup rules are in docs/DICTIONARY.md.
package dictionary

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

// Format names the file format this package reads.
const Format = "dictionary_v1"

// Limits. A file over DefaultMaxBytes, a line over MaxLineBytes or a word over
// MaxWordRunes is refused with a message naming the limit.
const (
	DefaultMaxBytes = 128 << 20
	MaxLineBytes    = 64 << 10
	MaxWordRunes    = 100
	MaxMeanings     = 50
	// MaxQueryRunes bounds one lookup (a word, not a sentence).
	MaxQueryRunes = 100
)

// Match says how a lookup found its entries.
type Match string

const (
	MatchNone         Match = ""
	MatchExact        Match = "exact"         // same word after case and apostrophe normalization
	MatchAccentFolded Match = "accent_folded" // found only when accents were ignored
	MatchAfterElision Match = "after_elision" // l'eau looked up as eau
	MatchInflected    Match = "inflected"     // found only through word-form rules (forms.go)
)

// Entry is one line of the file.
type Entry struct {
	Word     string   `json:"word"`
	POS      string   `json:"pos"`
	Meanings []string `json:"meanings"`
}

// Result is the answer to one lookup. Entries is never nil.
type Result struct {
	Query      string  `json:"query"`
	Normalized string  `json:"normalized"`
	Match      Match   `json:"match"`
	Entries    []Entry `json:"entries"`
	// Forms is never nil. With MatchInflected it lists every base word the
	// word-form rules found (Entries is all their entries, in the same order).
	// With another match it lists the irregular-table base words the found word
	// may also be a form of (a: avoir, beside à); their entries stay out of Entries.
	Forms []Form `json:"forms"`
	// NounFirst says the noun readings were put first because the word came
	// right after an article (le, la, les, un, une, des, or l' in the query).
	NounFirst bool `json:"noun_first"`
}

// Inflected reports whether the entries were found through a word-form rule.
func (r Result) Inflected() bool { return r.Match == MatchInflected }

// BaseWords lists the distinct dictionary words shown as the answer, in order.
func (r Result) BaseWords() []string {
	var out []string
	if r.Inflected() {
		for _, f := range r.Forms {
			out = append(out, f.Lemma)
		}
		return out
	}
	seen := map[string]bool{}
	for _, e := range r.Entries {
		if !seen[e.Word] {
			seen[e.Word] = true
			out = append(out, e.Word)
		}
	}
	return out
}

// Dictionary is an immutable in-memory index.
type Dictionary struct {
	count  int
	exact  map[string][]int
	folded map[string][]int
	all    []Entry
}

type fileLine struct {
	Word     *string   `json:"word"`
	POS      string    `json:"pos"`
	Meanings *[]string `json:"meanings"`
}

// Normalize is the key rule shared by the file and the query: NFC, lower case,
// the apostrophe variants U+2019 and U+02BC (and U+2018) read as ', the
// non-breaking hyphen as -, spaces collapsed, and punctuation around the word
// dropped. Accents are kept; Fold removes them.
func Normalize(s string) string {
	s = norm.NFC.String(s)
	s = strings.Map(func(r rune) rune {
		switch r {
		case '\u2019', '\u02BC', '\u2018':
			return '\''
		case '\u2010', '\u2011':
			return '-'
		}
		return r
	}, strings.ToLower(s))
	s = strings.Join(strings.Fields(s), " ")
	return strings.TrimFunc(s, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) })
}

// ligatures are written as two letters by anyone without a French keyboard
// (coeur for cœur), so Fold reads them as the two letters.
var ligatures = strings.NewReplacer("\u0153", "oe", "\u00e6", "ae")

// Fold removes the accents of an already normalized key, and reads the ligatures
// œ and æ as oe and ae (a dictionary's cœur is found by coeur).
func Fold(s string) string {
	var b strings.Builder
	for _, r := range norm.NFD.String(ligatures.Replace(s)) {
		if !unicode.Is(unicode.Mn, r) {
			b.WriteRune(r)
		}
	}
	return norm.NFC.String(b.String())
}

// Parse reads dictionary_v1: one JSON object per line with "word" (text),
// "pos" (optional text) and "meanings" (a non-empty list of texts). Blank lines
// and a leading byte order mark are ignored, unknown fields are ignored. The
// first bad line stops the read with an error naming it.
func Parse(r io.Reader) (*Dictionary, error) {
	d := &Dictionary{exact: map[string][]int{}, folded: map[string][]int{}}
	br := bufio.NewReaderSize(r, 64<<10)
	for n := 1; ; n++ {
		raw, tooLong, err := readLine(br)
		if err != nil && err != io.EOF {
			return nil, fmt.Errorf("read error at line %d: %w", n, err)
		}
		if tooLong {
			return nil, fmt.Errorf("line %d is longer than %d bytes", n, MaxLineBytes)
		}
		if n == 1 {
			raw = bytes.TrimPrefix(raw, []byte("\xef\xbb\xbf"))
		}
		if line := bytes.TrimSpace(raw); len(line) > 0 {
			if e, lerr := parseLine(line); lerr != nil {
				return nil, fmt.Errorf("line %d: %w", n, lerr)
			} else {
				d.add(e)
			}
		}
		if err == io.EOF {
			break
		}
	}
	if d.count == 0 {
		return nil, errors.New("the file has no entries")
	}
	return d, nil
}

// readLine returns one line without its newline; a line over MaxLineBytes is
// skipped to its end and reported as tooLong.
func readLine(br *bufio.Reader) (line []byte, tooLong bool, err error) {
	for {
		chunk, isPrefix, rerr := br.ReadLine()
		if rerr != nil {
			return line, tooLong, rerr
		}
		if !tooLong {
			if len(line)+len(chunk) > MaxLineBytes {
				tooLong = true
				line = nil
			} else {
				line = append(line, chunk...)
			}
		}
		if !isPrefix {
			return line, tooLong, nil
		}
	}
}

func parseLine(line []byte) (Entry, error) {
	if !utf8.Valid(line) {
		return Entry{}, errors.New("not valid UTF-8")
	}
	var f fileLine
	if err := json.Unmarshal(line, &f); err != nil {
		return Entry{}, fmt.Errorf("not a JSON object with word, pos and meanings (%s)", jsonProblem(err))
	}
	if f.Word == nil || strings.TrimSpace(*f.Word) == "" {
		return Entry{}, errors.New(`"word" is missing or empty`)
	}
	word := strings.TrimSpace(*f.Word)
	if utf8.RuneCountInString(word) > MaxWordRunes {
		return Entry{}, fmt.Errorf(`"word" is longer than %d characters`, MaxWordRunes)
	}
	if Normalize(word) == "" {
		return Entry{}, errors.New(`"word" has no letter or digit`)
	}
	if f.Meanings == nil || len(*f.Meanings) == 0 {
		return Entry{}, errors.New(`"meanings" is missing or empty`)
	}
	if len(*f.Meanings) > MaxMeanings {
		return Entry{}, fmt.Errorf(`"meanings" has more than %d items`, MaxMeanings)
	}
	e := Entry{Word: word, POS: strings.TrimSpace(f.POS), Meanings: make([]string, 0, len(*f.Meanings))}
	for _, m := range *f.Meanings {
		if strings.TrimSpace(m) == "" {
			return Entry{}, errors.New(`"meanings" has an empty item`)
		}
		e.Meanings = append(e.Meanings, strings.TrimSpace(m))
	}
	return e, nil
}

// jsonProblem keeps the decoder's reason without echoing the line's content.
func jsonProblem(err error) string {
	var ute *json.UnmarshalTypeError
	if errors.As(err, &ute) {
		return "field " + ute.Field + " has the wrong type"
	}
	var se *json.SyntaxError
	if errors.As(err, &se) {
		return fmt.Sprintf("invalid JSON near byte %d", se.Offset)
	}
	return "invalid JSON"
}

func (d *Dictionary) add(e Entry) {
	i := len(d.all)
	d.all = append(d.all, e)
	d.count++
	key := Normalize(e.Word)
	d.exact[key] = append(d.exact[key], i)
	fk := Fold(key)
	d.folded[fk] = append(d.folded[fk], i)
}

// Len is the number of entry lines.
func (d *Dictionary) Len() int { return d.count }

func (d *Dictionary) pick(idx []int) []Entry {
	out := make([]Entry, 0, len(idx))
	for _, i := range idx {
		out = append(out, d.all[i])
	}
	return out
}

// Lookup finds a word by the documented rules, in this order: the whole
// query exactly, the whole query without accents, then (only when the query
// has an apostrophe, as in l'eau) the part after the last apostrophe, exactly
// and without accents. Only when all of these find nothing, the word-form
// rules (forms.go) propose base words; every one the file has is returned in
// Forms, none is picked. Entries that share a key come in file order, except
// that after l' the noun lines come first (context.go). An imperative with a
// pronoun joined by a hyphen and an apostrophe (va-t'en) is read as its verb
// before it is read as the part after the apostrophe.
func (d *Dictionary) Lookup(query string) Result {
	res := d.lookup(query)
	if len(res.Entries) > 0 && elidedArticle(res.Normalized) {
		res.putNounsFirst()
	}
	return res
}

func (d *Dictionary) lookup(query string) Result {
	res := d.lookupPlain(query)
	if res.Normalized == "" {
		return res
	}
	if res.Match == MatchAfterElision && hyphenPronounBeforeApostrophe(res.Normalized) {
		if forms := d.inflected(res.Normalized); len(forms) > 0 {
			return d.inflectedResult(res, forms)
		}
	}
	if len(res.Entries) > 0 {
		of := res.Normalized
		if res.Match == MatchAfterElision {
			of = strings.TrimLeft(of[strings.LastIndex(of, "'")+1:], "'")
		}
		also := d.alsoIrregular(of, res.Entries)
		also = append(also, d.alsoParticiple(of, res.Entries, also)...)
		if len(also) > 0 {
			res.Forms = also
		}
		return res
	}
	if forms := d.inflected(res.Normalized); len(forms) > 0 {
		return d.inflectedResult(res, forms)
	}
	return res
}

func (d *Dictionary) inflectedResult(res Result, forms []Form) Result {
	res.Match, res.Forms, res.Entries = MatchInflected, forms, []Entry{}
	for _, f := range forms {
		res.Entries = append(res.Entries, f.Entries...)
	}
	return res
}

// lookupPlain is the lookup without word-form rules.
func (d *Dictionary) lookupPlain(query string) Result {
	key := Normalize(query)
	res := Result{Query: query, Normalized: key, Entries: []Entry{}, Forms: []Form{}}
	if key == "" {
		return res
	}
	try := func(k string, exact, folded Match) bool {
		if idx := d.exact[k]; len(idx) > 0 {
			res.Match, res.Entries = exact, d.pick(idx)
			return true
		}
		if idx := d.folded[Fold(k)]; len(idx) > 0 {
			res.Match, res.Entries = folded, d.pick(idx)
			return true
		}
		return false
	}
	if try(key, MatchExact, MatchAccentFolded) {
		return res
	}
	if at := strings.LastIndex(key, "'"); at >= 0 {
		if tail := strings.TrimLeft(key[at+1:], "'"); tail != "" {
			try(tail, MatchAfterElision, MatchAfterElision)
		}
	}
	return res
}

// Service state values.
const (
	StateDisabled = "disabled" // no file configured: the default
	StateReady    = "ready"
	StateError    = "error" // configured but unusable; Message says why
)

// Status is what the workbench shows about the dictionary.
type Status struct {
	State   string `json:"state"`
	Entries int    `json:"entries"`
	// Message is a reason fit for the learner; it never names the file's path.
	Message string `json:"message"`
	// Source, Licence and LicenceURL come from the LICENCE.txt next to the
	// file (context.go readLicence); empty when there is none.
	Source     string `json:"source"`
	Licence    string `json:"licence"`
	LicenceURL string `json:"licence_url"`
}

// Service holds the dictionary loaded at start. A file that cannot be used
// leaves the service in the error state; the server still starts.
type Service struct {
	dict   *Dictionary
	status Status
}

// NewService loads path (empty: disabled). maxBytes <= 0 means DefaultMaxBytes.
func NewService(path string, maxBytes int64) *Service {
	if strings.TrimSpace(path) == "" {
		return &Service{status: Status{State: StateDisabled}}
	}
	if maxBytes <= 0 {
		maxBytes = DefaultMaxBytes
	}
	d, err := load(path, maxBytes)
	if err != nil {
		return &Service{status: Status{State: StateError, Message: err.Error()}}
	}
	st := Status{State: StateReady, Entries: d.Len()}
	st.Source, st.Licence, st.LicenceURL = readLicence(path)
	return &Service{dict: d, status: st}
}

func load(path string, maxBytes int64) (*Dictionary, error) {
	f, err := os.Open(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, errors.New("the dictionary file does not exist")
		}
		if errors.Is(err, os.ErrPermission) {
			return nil, errors.New("the dictionary file cannot be read (permission denied)")
		}
		return nil, errors.New("the dictionary file cannot be opened")
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, errors.New("the dictionary file cannot be inspected")
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("the dictionary path is not a regular file")
	}
	if info.Size() > maxBytes {
		return nil, fmt.Errorf("the dictionary file is too large (%d bytes; the limit is %d)", info.Size(), maxBytes)
	}
	d, err := Parse(io.LimitReader(f, maxBytes+1))
	if err != nil {
		return nil, fmt.Errorf("the dictionary file is not valid %s: %w", Format, err)
	}
	return d, nil
}

// Status reports the state.
func (s *Service) Status() Status { return s.status }

// Lookup answers a query; ok is false unless the dictionary is ready.
func (s *Service) Lookup(query string) (Result, bool) {
	if s == nil || s.dict == nil {
		return Result{}, false
	}
	return s.dict.Lookup(query), true
}

// LookupAfter answers a query found right after the word before (context.go).
func (s *Service) LookupAfter(query, before string) (Result, bool) {
	if s == nil || s.dict == nil {
		return Result{}, false
	}
	return s.dict.LookupAfter(query, before), true
}
