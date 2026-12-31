package main

// FLHR37 F37D-002…004: the revision-3 sections from the command line.
// -saved-phrases, -phrase-texts (implies -saved-phrases) and -starter-days
// become query options, each off by default. The server here is the real
// HistoryExportService over in-memory readers.

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"french-learning-app/internal/application"
	"french-learning-app/internal/domain"
)

const phraseSentence = "SENTINEL-PHRASE-SENTENCE Je prends le train de huit heures."

type phraseReader struct{}

func (phraseReader) List(context.Context) ([]domain.SavedPhrase, error) {
	at := time.Date(2026, 12, 21, 7, 0, 0, 0, time.UTC)
	return []domain.SavedPhrase{{ID: 3, Phrase: "le train", Sentence: phraseSentence, SourceKind: domain.SavedPhraseFromReading, SourceID: 8,
		SourcePosition: "p1", SourceLessonID: 2, SourceVersion: 1, CreatedAt: at, Saved: true, ChangedAt: at}}, nil
}

type starterReader struct{}

func (starterReader) Overview(context.Context) (*application.StarterOverview, error) {
	at := time.Date(2026, 12, 22, 7, 0, 0, 0, time.UTC)
	return &application.StarterOverview{Days: []application.StarterDay{{Day: 1, Level: "A1", WritingActivity: &at, Done: true}, {Day: 2, Level: "A1"}}}, nil
}

func phraseServer(t *testing.T) (*httptest.Server, *[]string) {
	t.Helper()
	svc := application.NewHistoryExportService(nil, nil, nil, archiveReader{}, nil).WithSavedPhrases(phraseReader{}).WithStarterCourse(starterReader{})
	var mu sync.Mutex
	queries := []string{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		queries = append(queries, r.URL.RawQuery)
		mu.Unlock()
		q := r.URL.Query()
		x, err := svc.Export(r.Context(), application.HistoryExportOptions{SavedPhrases: q.Get("saved_phrases") == "true",
			PhraseTexts: q.Get("phrase_texts") == "true", StarterDays: q.Get("starter_days") == "true"})
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		if q.Get("format") == "text" {
			w.Write([]byte(application.HistoryText(x)))
			return
		}
		w.Write(x.Body)
	}))
	t.Cleanup(srv.Close)
	return srv, &queries
}

func TestHistoryExportR3_SectionFlags(t *testing.T) {
	clean(t)
	cases := []struct {
		args               []string
		query              string
		phrase, day, texts bool
	}{
		{nil, "", false, false, false},
		{[]string{"-saved-phrases"}, "saved_phrases=true", true, false, false},
		{[]string{"-phrase-texts"}, "phrase_texts=true&saved_phrases=true", true, false, true},
		{[]string{"-starter-days"}, "starter_days=true", false, true, false},
		{[]string{"-saved-phrases", "-phrase-texts", "-starter-days"}, "phrase_texts=true&saved_phrases=true&starter_days=true", true, true, true},
	}
	for i, c := range cases {
		srv, queries := phraseServer(t)
		dir := t.TempDir()
		if code := run(append([]string{"-dir", dir, "-name", "h", "-url", srv.URL}, c.args...)); code != 0 {
			t.Fatalf("case %d: exit %d", i, code)
		}
		if (*queries)[0] != c.query {
			t.Fatalf("case %d: query %q, want %q", i, (*queries)[0], c.query)
		}
		nd, _ := os.ReadFile(filepath.Join(dir, "h.ndjson"))
		txt, _ := os.ReadFile(filepath.Join(dir, "h.txt"))
		if got := bytes.Contains(nd, []byte(`"kind":"saved_phrase"`)); got != c.phrase {
			t.Fatalf("case %d: saved phrase line %v:\n%s", i, got, nd)
		}
		if got := bytes.Contains(nd, []byte(`"kind":"starter_day"`)); got != c.day {
			t.Fatalf("case %d: starter day line %v:\n%s", i, got, nd)
		}
		if got := bytes.Contains(nd, []byte(phraseSentence)) || strings.Contains(string(txt), phraseSentence); got != c.texts {
			t.Fatalf("case %d: phrase text present %v", i, got)
		}
	}
}
