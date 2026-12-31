package domain

import (
	"errors"
	"strings"
	"testing"
)

func TestPhraseKey(t *testing.T) {
	for _, c := range []struct{ a, b string }{
		{"L’hiver", "l'hiver"},            // curly apostrophe
		{"lʼhiver", "L'HIVER"},            // modifier letter apostrophe
		{"rendez-vous", "Rendez-Vous"},    // case
		{"  un   peu\n de ", "un peu de"}, // whitespace
		{"café", "café"},                 // NFD vs NFC
	} {
		if PhraseKey(c.a) != PhraseKey(c.b) {
			t.Errorf("%q and %q must share a key: %q vs %q", c.a, c.b, PhraseKey(c.a), PhraseKey(c.b))
		}
	}
	// accents are kept: they are different words
	if PhraseKey("café") == PhraseKey("cafe") {
		t.Error("café and cafe must differ")
	}
	if PhraseKey("a b") == PhraseKey("ab") {
		t.Error("a space is not nothing")
	}
}

func TestNewSavedPhrase(t *testing.T) {
	ok, err := NewSavedPhrase("rendez-vous", "On a pris un Rendez-Vous pour jeudi.", "reading", 3, "p2")
	if err != nil || ok.Key != "rendez-vous" || ok.Phrase != "rendez-vous" {
		t.Fatalf("got %+v %v", ok, err)
	}
	// curly apostrophe in the selection, straight in the sentence
	if _, err := NewSavedPhrase("l’hiver", "Il aime l'hiver.", "listening", 1, "4"); err != nil {
		t.Fatalf("apostrophe forms: %v", err)
	}
	bad := map[string][]any{
		"empty":         {"  ", "Il aime l'hiver.", "reading", int64(1), ""},
		"punctuation":   {"...", "Il aime ... l'hiver.", "reading", int64(1), ""},
		"seven words":   {"un deux trois quatre cinq six sept", "un deux trois quatre cinq six sept", "reading", int64(1), ""},
		"too long":      {strings.Repeat("a", 121), strings.Repeat("a", 121), "reading", int64(1), ""},
		"not in":        {"hiver", "Il aime l'été.", "reading", int64(1), ""},
		"bad kind":      {"hiver", "Il aime l'hiver.", "capture", int64(1), ""},
		"bad id":        {"hiver", "Il aime l'hiver.", "reading", int64(0), ""},
		"no sentence":   {"hiver", " ", "reading", int64(1), ""},
		"long sentence": {"hiver", "hiver " + strings.Repeat("x", 600), "reading", int64(1), ""},
	}
	for name, a := range bad {
		_, err := NewSavedPhrase(a[0].(string), a[1].(string), a[2].(string), a[3].(int64), a[4].(string))
		if !errors.Is(err, ErrValidation) {
			t.Errorf("%s: want validation error, got %v", name, err)
		}
	}
	// exactly six words and exactly 120 characters pass
	if _, err := NewSavedPhrase("un deux trois quatre cinq six", "un deux trois quatre cinq six", "reading", 1, ""); err != nil {
		t.Errorf("six words: %v", err)
	}
	p120 := strings.Repeat("a", 120)
	if _, err := NewSavedPhrase(p120, p120, "reading", 1, ""); err != nil {
		t.Errorf("120 chars: %v", err)
	}
}
