package main

// R6-20261122-w7 WBN-007: the revision-2 sections from the command line.
// -entries, -entry-texts (implies -entries) and -vocabulary become query
// options; the server here is the real HistoryExportService over an in-memory
// entry reader, so the files carry the server's own records and footer.

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"french-learning-app/internal/application"
	"french-learning-app/internal/domain"
)

const entryText = "Pourquoi « y » dans « j'y vais » ?"

type archiveReader struct{}

func (archiveReader) GetByID(context.Context, int64) (*domain.Entry, error) {
	return nil, domain.ErrNotFound
}
func (archiveReader) ListEntrySources(context.Context) ([]domain.HistoryEntrySource, error) {
	return []domain.HistoryEntrySource{{Entry: domain.Entry{ID: 1, OriginalInput: entryText, CreatedAt: time.Date(2026, 11, 23, 7, 0, 0, 0, time.UTC)}, CaptureID: "cap-y-01"}}, nil
}
func (archiveReader) ListSavedVocabulary(context.Context) ([]domain.HistoryVocabularyTerm, error) {
	return []domain.HistoryVocabularyTerm{{ConceptID: 2, Target: "y", PedagogicalIntent: "grammar", Signature: "sig-y", Lifecycle: "normal",
		Examples: []domain.HistoryVocabularyExample{{EntryID: 1, ExtractionVersion: 1}}}}, nil
}

func archiveServer(t *testing.T) (*httptest.Server, *[]string) {
	t.Helper()
	svc := application.NewHistoryExportService(nil, nil, nil, archiveReader{}, nil)
	var mu sync.Mutex
	queries := []string{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		queries = append(queries, r.URL.RawQuery)
		mu.Unlock()
		q := r.URL.Query()
		if q.Get("entry_texts") == "true" && q.Get("entries") != "true" {
			http.Error(w, "entry_texts needs entries=true", http.StatusBadRequest)
			return
		}
		x, err := svc.Export(r.Context(), application.HistoryExportOptions{Entries: q.Get("entries") == "true", EntryTexts: q.Get("entry_texts") == "true", Vocabulary: q.Get("vocabulary") == "true"})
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

func TestHistoryExportR2_SectionFlags(t *testing.T) {
	clean(t)
	cases := []struct {
		args          []string
		query         string
		entry, vocab  bool
		wantEntryText bool
	}{
		{nil, "", false, false, false},
		{[]string{"-entries"}, "entries=true", true, false, false},
		{[]string{"-entry-texts"}, "entries=true&entry_texts=true", true, false, true},
		{[]string{"-entries", "-entry-texts", "-vocabulary"}, "entries=true&entry_texts=true&vocabulary=true", true, true, true},
		{[]string{"-vocabulary"}, "vocabulary=true", false, true, false},
	}
	for i, c := range cases {
		srv, queries := archiveServer(t)
		dir := t.TempDir()
		args := append([]string{"-dir", dir, "-name", "h", "-url", srv.URL}, c.args...)
		if code := run(args); code != 0 {
			t.Fatalf("case %d: exit %d", i, code)
		}
		// The text copy asks for the same options plus format=text.
		second, _ := url.ParseQuery((*queries)[1])
		if second.Get("format") != "text" {
			t.Fatalf("case %d: text query %q", i, (*queries)[1])
		}
		second.Del("format")
		if (*queries)[0] != c.query || second.Encode() != c.query {
			t.Fatalf("case %d: queries %q, want %q", i, *queries, c.query)
		}
		nd, _ := os.ReadFile(filepath.Join(dir, "h.ndjson"))
		txt, _ := os.ReadFile(filepath.Join(dir, "h.txt"))
		if got := bytes.Contains(nd, []byte(`"kind":"entry"`)); got != c.entry {
			t.Fatalf("case %d: entry line %v:\n%s", i, got, nd)
		}
		if got := bytes.Contains(nd, []byte(`"kind":"vocabulary_term"`)); got != c.vocab {
			t.Fatalf("case %d: vocabulary line %v:\n%s", i, got, nd)
		}
		if got := bytes.Contains(nd, []byte(entryText)) || strings.Contains(string(txt), entryText); got != c.wantEntryText {
			t.Fatalf("case %d: entry text present %v", i, got)
		}
		if !bytes.Contains(nd, []byte(`"revision":2`)) {
			t.Fatalf("case %d: no revision in header:\n%s", i, nd)
		}
	}
}
