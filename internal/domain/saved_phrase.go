package domain

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

// Saved phrases (migration 026): words and phrases the learner saves straight
// from a Reading passage or a Listening transcript. A saved phrase is NOT a
// Knowledge Concept: it never takes part in concept identity, support or
// resolution. It is the learner's own selection, the sentence it stood in and
// the place it came from. History is append-only: removing records a decision
// and keeps the phrase, its sentence and its source.

// SavedPhraseVersion names the read contract of GET /saved-phrases.
const SavedPhraseVersion = "saved_phrases_v1"

// SavedPhraseKeyRule names the comparison rule of PhraseKey.
const SavedPhraseKeyRule = "phrase_key_v1: NFC, lower case, ’ ‘ ʼ ′ read as ', whitespace collapsed; accents kept"

// Limits (bytes of UTF-8 are not used: the database counts characters).
const (
	SavedPhraseMaxWords      = 6
	SavedPhraseMaxChars      = 120
	SavedPhraseMaxSentence   = 600
	savedPhraseMaxPositionCh = 60
)

// ErrSavedPhraseSourceGone: the Reading passage or Listening transcript a phrase
// was selected in no longer exists (a starter course removed while its page stayed
// open). The save is refused; nothing is written.
var ErrSavedPhraseSourceGone = errors.New("the text this phrase was selected in no longer exists")

// Where a saved phrase came from.
const (
	SavedPhraseFromReading   = "reading"
	SavedPhraseFromListening = "listening"
)

// apostropheReplacer reads the curly marks and the modifier letter as the
// straight apostrophe, so l’hiver, lʼhiver and l'hiver are one phrase.
var apostropheReplacer = strings.NewReplacer("’", "'", "‘", "'", "ʼ", "'", "′", "'")

// PhraseKey is the comparison key of a phrase or sentence (phrase_key_v1):
// NFC, lower case, the apostrophe marks as ', runs of whitespace as one space.
// Accents are kept: café and cafe are different words.
func PhraseKey(s string) string {
	s = norm.NFC.String(s)
	s = strings.ToLower(s)
	s = apostropheReplacer.Replace(s)
	return strings.Join(strings.Fields(s), " ")
}

// SavedPhrase is one saved phrase with its current state.
type SavedPhrase struct {
	ID             int64
	Phrase         string
	Key            string
	Sentence       string
	SentenceKey    string
	SourceKind     string
	SourceID       int64
	SourcePosition string
	// SourceLessonID is read, never stored: the Reading lesson or Listening material the
	// passage or transcript belongs to (0 when it no longer exists). It is the number
	// My reports shows for the same lesson.
	SourceLessonID int64
	// SourceVersion is read, never stored: the version number of that passage or
	// transcript within its lesson (0 when it no longer exists).
	SourceVersion int64
	CreatedAt     time.Time // first save
	Saved         bool      // current state
	ChangedAt     time.Time // when the current state was recorded
}

// ErrSavedPhraseInvalid is a phrase that cannot be saved (400).
var ErrSavedPhraseInvalid = fmt.Errorf("%w: invalid saved phrase", ErrValidation)

// NewSavedPhrase validates the selection and builds the record to store.
// The phrase must be at most SavedPhraseMaxWords words, contain a letter or
// digit, and stand inside the sentence.
func NewSavedPhrase(phrase, sentence, sourceKind string, sourceID int64, position string) (SavedPhrase, error) {
	bad := func(why string) (SavedPhrase, error) {
		return SavedPhrase{}, fmt.Errorf("%w: %s", ErrSavedPhraseInvalid, why)
	}
	phrase = strings.Join(strings.Fields(norm.NFC.String(phrase)), " ")
	sentence = strings.Join(strings.Fields(norm.NFC.String(sentence)), " ")
	position = strings.TrimSpace(position)
	if !utf8.ValidString(phrase) || !utf8.ValidString(sentence) || !utf8.ValidString(position) {
		return bad("text is not valid UTF-8")
	}
	if phrase == "" {
		return bad("the phrase is empty")
	}
	hasWord := false
	for _, r := range phrase {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			hasWord = true
			break
		}
	}
	if !hasWord {
		return bad("the phrase has no letter or digit")
	}
	if n := utf8.RuneCountInString(phrase); n > SavedPhraseMaxChars {
		return bad(fmt.Sprintf("the phrase is %d characters; at most %d", n, SavedPhraseMaxChars))
	}
	if n := len(strings.Fields(phrase)); n > SavedPhraseMaxWords {
		return bad(fmt.Sprintf("the phrase is %d words; at most %d", n, SavedPhraseMaxWords))
	}
	if sentence == "" {
		return bad("the sentence is empty")
	}
	if n := utf8.RuneCountInString(sentence); n > SavedPhraseMaxSentence {
		return bad(fmt.Sprintf("the sentence is %d characters; at most %d", n, SavedPhraseMaxSentence))
	}
	key, skey := PhraseKey(phrase), PhraseKey(sentence)
	if !strings.Contains(skey, key) {
		return bad("the phrase is not in the sentence")
	}
	if sourceKind != SavedPhraseFromReading && sourceKind != SavedPhraseFromListening {
		return bad("source kind must be reading or listening")
	}
	if sourceID < 1 {
		return bad("source id must be positive")
	}
	if utf8.RuneCountInString(position) > savedPhraseMaxPositionCh {
		return bad("position is too long")
	}
	return SavedPhrase{Phrase: phrase, Key: key, Sentence: sentence, SentenceKey: skey, SourceKind: sourceKind, SourceID: sourceID, SourcePosition: position}, nil
}

// SavedPhraseRepository stores saved phrases (append-only).
type SavedPhraseRepository interface {
	// Save stores the phrase unless the same phrase in the same sentence exists
	// (by key), and makes it saved. changed is false when it was already saved.
	Save(ctx context.Context, p SavedPhrase, now time.Time) (saved SavedPhrase, changed bool, err error)
	// Remove records a removal when the phrase is saved now. ErrNotFound when
	// the id is unknown; a second removal changes nothing.
	Remove(ctx context.Context, id int64, now time.Time) (p SavedPhrase, changed bool, err error)
	// List returns every phrase currently saved, newest first.
	List(ctx context.Context) ([]SavedPhrase, error)
}
