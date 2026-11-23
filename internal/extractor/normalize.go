package extractor

import (
	"regexp"
	"strings"
	"unicode"

	"french-learning-app/internal/domain"
)

// Normalization of provider output (R6-EXT-048). It is deterministic and does
// not depend on the model: real runs showed one model writing the vocabulary
// headword "flaque — meaning" and a Chinese gloss with a space inside the
// quotation marks ("flaque "), while other models wrote them cleanly. Only
// layout is changed; no word, category or claim is altered, and the learner's
// original input is never touched (it is not part of the output).

// glossSuffix matches a trailing gloss label after a dash on a vocabulary
// headword: "flaque — meaning", "flaque - sens", "flaque – définition".
var glossSuffix = regexp.MustCompile(`(?i)^(.*?\S)\s*[—–-]\s*(meaning|meanings|sense|definition|translation|sens|signification|définition|traduction|意思|含义|释义)\s*$`)

var spaceRun = regexp.MustCompile(`\s+`)

// straightQuoted matches one straight-quoted span; the spaces just inside the
// quotes are dropped. Spans are paired left to right; an unpaired quote stays.
var straightQuoted = regexp.MustCompile(`"([^"\n]*)"`)

// Paired marks drop the whitespace just after an opening mark or just before a
// closing mark: “ ”, 「 」, 『 』, 《 》. Guillemets « » are left alone (French
// typography puts a space inside them) and so are ‘ ’ (’ is also the French
// apostrophe).
var (
	afterOpening  = regexp.MustCompile(`([“「『《])\s+`)
	beforeClosing = regexp.MustCompile(`\s+([”」』》])`)
)

// normalizeUnit trims layout noise from one unit and sets both statements.
// Outer trimming and every content rule stay in domain validation.
func normalizeUnit(u domain.ExtractedUnit, statementZH string) domain.ExtractedUnit {
	u.Canonical = spaceRun.ReplaceAllString(strings.TrimSpace(u.Canonical), " ")
	if u.Kind == domain.KindVocabulary {
		if m := glossSuffix.FindStringSubmatch(u.Canonical); m != nil {
			u.Canonical = m[1]
		}
	}
	en := tidyQuotes(strings.TrimSpace(u.Statement))
	zh := tidyQuotes(strings.TrimSpace(statementZH))
	u.Statement = en
	u.Statements = domain.ExplanationVariants{EN: &en, ZH: &zh}
	if u.Example != nil {
		ex := strings.TrimSpace(*u.Example)
		u.Example = &ex
	}
	return u
}

// tidyQuotes removes whitespace just inside quotation marks:
// `单词 "flaque " 的意思` becomes `单词 "flaque" 的意思`.
func tidyQuotes(s string) string {
	s = straightQuoted.ReplaceAllStringFunc(s, func(q string) string {
		return `"` + strings.TrimSpace(q[1:len(q)-1]) + `"`
	})
	s = afterOpening.ReplaceAllString(s, "$1")
	return beforeClosing.ReplaceAllString(s, "$1")
}

func isBlank(s string) bool {
	return strings.IndexFunc(s, func(r rune) bool { return !unicode.IsSpace(r) }) < 0
}
