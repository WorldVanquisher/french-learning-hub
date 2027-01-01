package dictionary

import (
	"os"
	"testing"
)

// TestRealDictionaryOrder runs only when FLH_REAL_DICTIONARY names a local
// dictionary_v1 file (the owner's, outside the repository; nothing of it is
// copied here). It checks the lookup order rules on real lines without
// depending on how any line is written:
//
//	FLH_REAL_DICTIONARY=/path/to/fr-en.jsonl go test ./internal/dictionary -run RealDictionary -v
func TestRealDictionaryOrder(t *testing.T) {
	path := os.Getenv("FLH_REAL_DICTIONARY")
	if path == "" {
		t.Skip("FLH_REAL_DICTIONARY is not set")
	}
	s := NewService(path, 0)
	st := s.Status()
	if st.State != StateReady {
		t.Fatalf("status %+v", st)
	}
	t.Logf("entries %d, source %q, licence %q, licence_url %q", st.Entries, st.Source, st.Licence, st.LicenceURL)
	for _, c := range [][2]string{{"tire", "la"}, {"reste", "le"}, {"porte", "une"}, {"livre", "un"}, {"arrivée", "l'"}} {
		q, before := c[0], c[1]
		var r Result
		if before == "l'" {
			r, _ = s.Lookup("l’" + q)
		} else {
			r, _ = s.LookupAfter(q, before)
		}
		if len(r.Entries) == 0 || !r.NounFirst || !isNoun(r.Entries[0].POS) {
			t.Errorf("%s %s: noun_first %v, first pos %q", before, q, r.NounFirst, first(r).POS)
		}
		plain, _ := s.Lookup(q)
		t.Logf("%s %s: first %q (alone: first %q)", before, q, first(r).POS, first(plain).POS)
	}
	for _, q := range []string{"va-t'en", "va-t’en"} {
		r, _ := s.Lookup(q)
		if r.Match != MatchInflected || len(r.Forms) == 0 {
			t.Errorf("%s: match %q", q, r.Match)
			continue
		}
		var lem []string
		for _, f := range r.Forms {
			lem = append(lem, f.Lemma)
		}
		t.Logf("%s: forms %v", q, lem)
		if !contains(lem, "aller") {
			t.Errorf("%s: no aller in %v", q, lem)
		}
	}
	r, _ := s.Lookup("arrivée")
	verb := false
	for _, f := range r.Forms {
		verb = verb || f.Lemma == "arriver"
	}
	t.Logf("arrivée: %d entries, also %d base words, arriver among them: %v", len(r.Entries), len(r.Forms), verb)
	if !verb {
		t.Errorf("arrivée: arriver not listed")
	}
}

func first(r Result) Entry {
	if len(r.Entries) == 0 {
		return Entry{}
	}
	return r.Entries[0]
}
