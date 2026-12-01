package application

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"french-learning-app/internal/domain"
)

// FLHA-20261125 lane history (FLHX-HIST-001…004). Synthetic data only.

type flhxNotebook struct {
	sources []domain.LearningCaptureSource
}

func (f *flhxNotebook) ListSources(context.Context) ([]domain.LearningCaptureSource, error) {
	return f.sources, nil
}
func (f *flhxNotebook) CurrentMarks(context.Context) (map[int64]domain.RetryMark, error) {
	return nil, nil
}

var flhxT0 = time.Date(2026, 11, 25, 9, 0, 0, 0, time.UTC)

// flhxNotebookService stores one notebook record with the given words.
func flhxNotebookService(input, surrounding, attempt string) *HistoryExportService {
	archive := &fakeArchive{entries: []domain.HistoryEntrySource{
		{Entry: domain.Entry{ID: 4, OriginalInput: input, OriginalContext: surrounding, CreatedAt: flhxT0}, CaptureID: "cap-flhx-01"},
	}}
	notebook := &flhxNotebook{sources: []domain.LearningCaptureSource{
		{EntryID: 4, CaptureID: "cap-flhx-01", Ref: domain.CaptureSourceRef{Type: "listening", RecordID: 1, Item: 1, Attempt: attempt}, CreatedAt: flhxT0},
	}}
	return NewHistoryExportService(nil, nil, notebook, archive, nil)
}

func TestFLHXHist001_NotebookTextCopyCarriesContextAndAttempt(t *testing.T) {
	const head = "Mistake Notebook · cap-flhx-01 · saved 2026-11-25T09:00:00Z\n"
	cases := []struct {
		name                    string
		input, context, attempt string
		notes                   bool
		want                    string // the record's whole block
	}{
		{"included", "Le lundi.", "Dictée, question 1.", "Le lundit.", true,
			head + "  Le lundi.\n  context: Dictée, question 1.\n  attempt: Le lundit.\n"},
		{"omitted", "Le lundi.", "Dictée, question 1.", "Le lundit.", false,
			head + "  [note omitted]\n  [context omitted]\n  [attempt omitted]\n"},
		{"absent", "Le lundi.", "", "", true, head + "  Le lundi.\n"},
		{"absent and not selected", "Le lundi.", "", "", false, head + "  [note omitted]\n"},
		{"only the attempt", "Le lundi.", "", "Le lundit.", true, head + "  Le lundi.\n  attempt: Le lundit.\n"},
		{"no input", "", "Dictée.", "", true, head + "  [note absent]\n  context: Dictée.\n"},
	}
	for _, c := range cases {
		x := exportWith(t, flhxNotebookService(c.input, c.context, c.attempt), HistoryExportOptions{Notes: c.notes})
		txt := HistoryText(x)
		// The record block ends at the blank line before the totals.
		if !strings.Contains(txt, "\n\n"+c.want+"\n1 records;") {
			t.Errorf("%s: want block %q in:\n%s", c.name, c.want, txt)
		}
	}
}

// flhxHeader returns the file with its header line edited; the record lines and
// the footer (and so the checksum) are untouched.
func flhxHeader(t *testing.T, body []byte, edit func(map[string]any)) []byte {
	t.Helper()
	first, rest, ok := bytes.Cut(body, []byte("\n"))
	if !ok {
		t.Fatalf("fixture: one line only: %s", body)
	}
	var h map[string]any
	if err := json.Unmarshal(first, &h); err != nil {
		t.Fatal(err)
	}
	edit(h)
	b, err := json.Marshal(h)
	if err != nil {
		t.Fatal(err)
	}
	return append(append(b, '\n'), rest...)
}

// flhxFullService holds every record family with every text.
func flhxFullService() *HistoryExportService {
	archive := newArchive()
	notebook := &flhxNotebook{sources: []domain.LearningCaptureSource{
		{EntryID: 4, CaptureID: "cap-subj-01", Ref: domain.CaptureSourceRef{Type: "listening", RecordID: 1, Item: 1, Attempt: "Je pars."}, CreatedAt: flhxT0},
	}}
	return NewHistoryExportService(&fakeSpeakingHistory{versions: threeVersions}, nil, notebook, archive, nil)
}

var flhxAll = HistoryExportOptions{Transcripts: true, Notes: true, Entries: true, EntryTexts: true, Vocabulary: true}

// flhxUntrusted checks that a file is corrupted and that no line is compared.
func flhxUntrusted(t *testing.T, name string, p *HistoryImportPreview) {
	t.Helper()
	if p.Integrity != "corrupted" || p.Same+p.New+p.Conflicts != 0 || p.Untrusted != len(p.Rows) || len(p.Rows) == 0 {
		t.Errorf("%s: integrity %s same %d new %d conflicts %d untrusted %d rows %d problems %q", name, p.Integrity, p.Same, p.New, p.Conflicts, p.Untrusted, len(p.Rows), p.Problems)
	}
	for _, r := range p.Rows {
		if r.Status != PreviewUntrusted {
			t.Errorf("%s: row %+v", name, r)
			return
		}
	}
}

func TestFLHXHist002_HeaderCountsMustMatchTheRecords(t *testing.T) {
	svc := flhxFullService()
	x := exportWith(t, svc, flhxAll)
	// Stored: 3 entries, 1 notebook record, 1 take, 1 saved term.
	counts := func(edit func(map[string]any)) []byte {
		return flhxHeader(t, x.Body, func(h map[string]any) { edit(h["counts"].(map[string]any)) })
	}
	bad := []struct {
		name     string
		data     []byte
		problems []string
	}{
		{"one count raised", counts(func(c map[string]any) { c["entry"] = 4 }),
			[]string{"the header counts 4 entry record(s); the file holds 3"}},
		{"a count removed", counts(func(c map[string]any) { delete(c, "speaking_take") }),
			[]string{"the header counts 0 speaking_take record(s); the file holds 1"}},
		{"a kind with no line", counts(func(c map[string]any) { c["writing_draft"] = 2 }),
			[]string{"the header counts 2 writing_draft record(s); the file holds 0"}},
		{"not a number", counts(func(c map[string]any) { c["vocabulary_term"] = "1" }),
			[]string{`the header counts "1" vocabulary_term record(s); the file holds 1`}},
		{"two kinds, one problem each", counts(func(c map[string]any) { c["entry"], c["notebook_record"] = 2, 0 }),
			[]string{"the header counts 2 entry record(s); the file holds 3", "the header counts 0 notebook_record record(s); the file holds 1"}},
	}
	for _, c := range bad {
		p := previewOf(t, svc, c.data)
		flhxUntrusted(t, c.name, p)
		if fmt.Sprintf("%q", p.Problems) != fmt.Sprintf("%q", c.problems) {
			t.Errorf("%s: problems %q, want %q", c.name, p.Problems, c.problems)
		}
	}
	good := []struct {
		name string
		data []byte
	}{
		{"untouched", x.Body},
		{"a kind this reader does not know", counts(func(c map[string]any) { c["concept"] = 9 })},
		{"an explicit zero", counts(func(c map[string]any) { c["writing_draft"] = 0 })},
		{"no counts", flhxHeader(t, x.Body, func(h map[string]any) { delete(h, "counts") })},
		{"counts is not an object", flhxHeader(t, x.Body, func(h map[string]any) { h["counts"] = 7 })},
	}
	for _, c := range good {
		if p := previewOf(t, svc, c.data); p.Integrity != "complete" || p.Untrusted != 0 || len(p.Problems) != 0 {
			t.Errorf("%s: %s %q", c.name, p.Integrity, p.Problems)
		}
	}
	// A file that already fails the footer check keeps that verdict and adds no count problem.
	cut := x.Body[:bytes.LastIndex(bytes.TrimRight(x.Body, "\n"), []byte("\n"))+1]
	if p := previewOf(t, svc, cut); p.Integrity != "truncated" || len(p.Problems) != 1 {
		t.Errorf("footer removed: %s %q", p.Integrity, p.Problems)
	}
}

func TestFLHXHist003_TextsContradictingIncludedFlagsAreCorrupted(t *testing.T) {
	svc := flhxFullService()
	writing := NewHistoryExportService(nil, &flhxWriting{}, nil, nil, nil)
	// flag sets one header flag; the records (and so the checksum) are untouched.
	flag := func(body []byte, name string, value any) []byte {
		return flhxHeader(t, body, func(h map[string]any) { h["included"].(map[string]any)[name] = value })
	}
	full := exportWith(t, svc, flhxAll)
	drafts := exportWith(t, writing, HistoryExportOptions{Notes: true})
	// Each of the notebook record's three texts on its own is covered by "notes".
	one := func(input, surrounding, attempt string) (*HistoryExportService, []byte) {
		s := flhxNotebookService(input, surrounding, attempt)
		return s, exportWith(t, s, HistoryExportOptions{Notes: true}).Body
	}
	inputSvc, inputOnly := one("Le lundi.", "", "")
	contextSvc, contextOnly := one("", "Dictée.", "")
	attemptSvc, attemptOnly := one("", "", "Le lundit.")
	// An entry's context alone is covered by "entry_texts".
	entrySvc := NewHistoryExportService(nil, nil, nil, &fakeArchive{entries: []domain.HistoryEntrySource{
		{Entry: domain.Entry{ID: 1, OriginalContext: "Dictée.", CreatedAt: flhxT0}}}}, nil)
	entryContext := exportWith(t, entrySvc, HistoryExportOptions{Entries: true, EntryTexts: true}).Body
	bad := []struct {
		name, flag string
		svc        *HistoryExportService
		body       []byte
	}{
		{"a transcript text", "transcripts", svc, full.Body},
		{"every notes text", "notes", svc, full.Body},
		{"a writing draft's text", "notes", writing, drafts.Body},
		{"a notebook input", "notes", inputSvc, inputOnly},
		{"a notebook context", "notes", contextSvc, contextOnly},
		{"a notebook attempt", "notes", attemptSvc, attemptOnly},
		{"an entry's texts", "entry_texts", svc, full.Body},
		{"an entry's context", "entry_texts", entrySvc, entryContext},
		{"an entry line", "entries", svc, full.Body},
		{"a vocabulary line", "vocabulary", svc, full.Body},
	}
	for _, c := range bad {
		p := previewOf(t, c.svc, flag(c.body, c.flag, false))
		flhxUntrusted(t, c.name, p)
		if len(p.Problems) != 1 || !strings.Contains(p.Problems[0], "included."+c.flag+" ") {
			t.Errorf("%s: problems %q", c.name, p.Problems)
		}
		for _, text := range []string{"Le lundi", "Le lundit", "Dictée", "Je pars", wbnQuestion, wbnSecond, "a b c", "apporter", "Bonjour"} {
			if strings.Contains(strings.Join(p.Problems, "\n"), text) {
				t.Errorf("%s: a problem quotes %q: %q", c.name, text, p.Problems)
			}
		}
		// An absent flag is not checked.
		absent := flhxHeader(t, c.body, func(h map[string]any) { delete(h["included"].(map[string]any), c.flag) })
		if p := previewOf(t, c.svc, absent); p.Integrity != "complete" || len(p.Problems) != 0 {
			t.Errorf("%s, flag absent: %s %q", c.name, p.Integrity, p.Problems)
		}
		if p := previewOf(t, c.svc, c.body); p.Integrity != "complete" || len(p.Problems) != 0 {
			t.Errorf("%s, untouched: %s %q", c.name, p.Integrity, p.Problems)
		}
	}
	// Untouched exports with every option off and each alone contradict nothing.
	for _, opts := range []HistoryExportOptions{{}, {Transcripts: true}, {Notes: true}, {Entries: true}, {Entries: true, EntryTexts: true}, {Vocabulary: true}, flhxAll} {
		if p := previewOf(t, svc, exportWith(t, svc, opts).Body); p.Integrity != "complete" || len(p.Problems) != 0 {
			t.Errorf("%+v: %s %q", opts, p.Integrity, p.Problems)
		}
	}
	// A file that already fails the footer check and contradicts a flag is corrupted, with both problems.
	edited := bytes.Replace(flag(full.Body, "transcripts", false), []byte(`"word_count":2`), []byte(`"word_count":7`), 1)
	if p := previewOf(t, svc, edited); p.Integrity != "corrupted" || len(p.Problems) != 2 {
		t.Errorf("edited and contradicting: %s %q", p.Integrity, p.Problems)
	}
	cut := flag(full.Body, "entries", false)
	cut = cut[:bytes.LastIndex(bytes.TrimRight(cut, "\n"), []byte("\n"))+1]
	if p := previewOf(t, svc, cut); p.Integrity != "corrupted" || len(p.Problems) != 2 {
		t.Errorf("truncated and contradicting: %s %q", p.Integrity, p.Problems)
	}
}

type flhxWriting struct{}

func (flhxWriting) ListTasks(context.Context) ([]domain.WritingTask, error) {
	return []domain.WritingTask{{ID: 1, Title: "Invitation", PromptID: "wr-x", Origin: "authored", CreatedAt: flhxT0}}, nil
}
func (flhxWriting) ListDrafts(context.Context, int64) ([]domain.WritingDraft, error) {
	return []domain.WritingDraft{{ID: 2, TaskID: 1, Version: 1, Text: "Bonjour Léa.", WordCount: 2, CreatedAt: flhxT0}}, nil
}
func (flhxWriting) ListFeedback(context.Context, int64) ([]domain.WritingFeedback, error) {
	return nil, nil
}

func TestFLHXHist004_RepeatedKeyIsReported(t *testing.T) {
	svc := flhxFullService()
	x := exportWith(t, svc, flhxAll)
	// An untouched round trip of an export lists no problem.
	clean := previewOf(t, svc, x.Body)
	if clean.Integrity != "complete" || len(clean.Problems) != 0 {
		t.Fatalf("untouched: %s %q", clean.Integrity, clean.Problems)
	}
	lines := splitLines(x.Body)
	records := lines[1 : len(lines)-1]
	// Line 2 appears three times (lines 2, 3 and 4), line 3's record twice
	// (lines 5 and the last), with a valid footer and matching header counts.
	repeated := append([][]byte{records[0], records[0], records[0]}, records[1:]...)
	repeated = append(repeated, records[1])
	header := map[string]any{}
	for k, v := range x.Header {
		header[k] = v
	}
	counts := map[string]int{}
	for _, r := range repeated {
		var rec HistoryRecord
		if err := json.Unmarshal(r, &rec); err != nil {
			t.Fatal(err)
		}
		counts[rec.str("kind")]++
	}
	header["counts"] = counts
	p := previewOf(t, svc, reframe(header, repeated))
	last := len(repeated) + 1
	want := []string{"line 3 repeats the key of line 2", "line 4 repeats the key of line 2", fmt.Sprintf("line %d repeats the key of line 5", last)}
	if fmt.Sprintf("%q", p.Problems) != fmt.Sprintf("%q", want) {
		t.Errorf("problems %q, want %q", p.Problems, want)
	}
	// Integrity and rows are otherwise unchanged: every line is still compared.
	if p.Integrity != "complete" || len(p.Rows) != len(repeated) || p.Same != len(repeated) || p.New != 0 || p.Conflicts != 0 || p.Untrusted != 0 {
		t.Errorf("repeated: %+v", p)
	}
	// A blank line does not shift the numbers away from the file's own lines.
	spaced := bytes.Replace(reframe(header, repeated), []byte("\n"), []byte("\n\n"), 1)
	if p := previewOf(t, svc, spaced); len(p.Problems) != 3 || p.Problems[0] != "line 4 repeats the key of line 3" {
		t.Errorf("blank line: %q", p.Problems)
	}
	// A file that fails its integrity check lists the repeats too and stays untrusted.
	broken := bytes.Replace(reframe(header, repeated), []byte(`"word_count":2`), []byte(`"word_count":7`), 1)
	if p := previewOf(t, svc, broken); p.Integrity != "corrupted" || len(p.Problems) != 4 || p.Untrusted != len(repeated) {
		t.Errorf("broken: %s %q", p.Integrity, p.Problems)
	}
}
