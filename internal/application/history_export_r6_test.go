package application

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"french-learning-app/internal/domain"
)

// R6 workbooks history export tests (R6-WB-023, R6-WB-045, R6-WB-055).
//
// R6-WB-055: learning_history_export_v1 names the transcriber per transcript
// version (additive). Typed versions carry null; a reader without
// transcriptions omits the field; import preview compares it only when both
// sides carry it.

type fakeSpeakingHistory struct {
	transcriptions bool
	versions       []domain.SpeakingTranscript
}

func (f *fakeSpeakingHistory) ListExercises(context.Context) ([]domain.SpeakingExercise, error) {
	return []domain.SpeakingExercise{{ID: 1, PromptID: "sp-x", Title: "X"}}, nil
}
func (f *fakeSpeakingHistory) ListTakes(context.Context, int64) ([]domain.SpeakingTake, error) {
	return []domain.SpeakingTake{{ID: 7, ExerciseID: 1, Number: 1, AudioSource: domain.SpeakingAudioNone, CreatedAt: time.Date(2026, 11, 22, 0, 0, 0, 0, time.UTC)}}, nil
}
func (f *fakeSpeakingHistory) ListTranscripts(context.Context, int64) ([]domain.SpeakingTranscript, error) {
	return f.versions, nil
}
func (f *fakeSpeakingHistory) ListFeedback(context.Context, int64) ([]domain.SpeakingFeedback, error) {
	return nil, nil
}

type fakeSpeakingWithTranscriptions struct{ fakeSpeakingHistory }

func (f *fakeSpeakingWithTranscriptions) ListTranscriptions(context.Context, int64) ([]domain.SpeakingTranscription, error) {
	return []domain.SpeakingTranscription{
		{ID: 31, TakeID: 7, Status: "completed", Transcriber: "local:whisper-small@d20b5c67adbf:speaking_transcription_v1"},
		{ID: 32, TakeID: 7, Status: "completed", Transcriber: "openai:gpt-4o-mini-transcribe:speaking_transcription_v1"},
	}, nil
}

func ptr(v int64) *int64 { return &v }

var threeVersions = []domain.SpeakingTranscript{
	{ID: 1, TakeID: 7, Version: 1, Text: "a", WordCount: 1, Origin: "transcription", TranscriptionID: ptr(31)},
	{ID: 2, TakeID: 7, Version: 2, Text: "a b", WordCount: 2, Origin: "corrected", TranscriptionID: ptr(32)},
	{ID: 3, TakeID: 7, Version: 3, Text: "a b c", WordCount: 3, Origin: "typed"},
}

func takeVersions(t *testing.T, x *HistoryExport) []map[string]any {
	t.Helper()
	for _, r := range x.Records {
		if r["kind"] == "speaking_take" {
			return r["transcripts"].([]map[string]any)
		}
	}
	t.Fatal("no speaking_take")
	return nil
}

func TestHistoryExport_TranscriberPerVersion(t *testing.T) {
	svc := NewHistoryExportService(&fakeSpeakingWithTranscriptions{fakeSpeakingHistory{versions: threeVersions}}, nil, nil, nil, nil)
	x, err := svc.Export(context.Background(), HistoryExportOptions{})
	if err != nil {
		t.Fatal(err)
	}
	vs := takeVersions(t, x)
	want := []any{"local:whisper-small@d20b5c67adbf:speaking_transcription_v1", "openai:gpt-4o-mini-transcribe:speaking_transcription_v1", nil}
	for i, v := range vs {
		got, ok := v["transcriber"]
		if !ok || got != want[i] {
			t.Errorf("v%d transcriber = %v (present %v), want %v", i+1, got, ok, want[i])
		}
	}
	// In the NDJSON the typed version is an explicit null, not a missing key.
	if !bytes.Contains(x.Body, []byte(`"transcriber":null`)) {
		t.Fatalf("typed version has no explicit null: %s", x.Body)
	}
	if !strings.Contains(HistoryText(x), "v1 (transcription, local:whisper-small@d20b5c67adbf:speaking_transcription_v1): [text omitted]") ||
		!strings.Contains(HistoryText(x), "v3 (typed): [text omitted]") {
		t.Fatalf("text copy:\n%s", HistoryText(x))
	}
}

func TestHistoryExport_TranscriberAbsentWithoutTranscriptionReader(t *testing.T) {
	svc := NewHistoryExportService(&fakeSpeakingHistory{versions: threeVersions}, nil, nil, nil, nil)
	x, err := svc.Export(context.Background(), HistoryExportOptions{})
	if err != nil {
		t.Fatal(err)
	}
	for _, v := range takeVersions(t, x) {
		if _, ok := v["transcriber"]; ok {
			t.Fatalf("transcriber present without a transcription reader: %v", v)
		}
	}
}

func TestHistoryImportPreview_TranscriberComparedOnlyWhenBothSidesHaveIt(t *testing.T) {
	ctx := context.Background()
	stored := NewHistoryExportService(&fakeSpeakingWithTranscriptions{fakeSpeakingHistory{versions: threeVersions}}, nil, nil, nil, nil)
	// An export made before the field existed: same records, no transcriber.
	older, err := NewHistoryExportService(&fakeSpeakingHistory{versions: threeVersions}, nil, nil, nil, nil).Export(ctx, HistoryExportOptions{})
	if err != nil {
		t.Fatal(err)
	}
	p, err := stored.PreviewImport(ctx, older.Body)
	if err != nil {
		t.Fatal(err)
	}
	if p.Integrity != "complete" || p.Conflicts != 0 || p.Same != 1 {
		t.Fatalf("older export vs stored with transcribers: integrity %s same %d conflicts %d", p.Integrity, p.Same, p.Conflicts)
	}
	// Both carry it and it differs: a conflict on transcripts.
	other := &fakeSpeakingWithTranscriptions{fakeSpeakingHistory{versions: []domain.SpeakingTranscript{
		threeVersions[0], threeVersions[1], {ID: 3, TakeID: 7, Version: 3, Text: "a b c", WordCount: 3, Origin: "typed", TranscriptionID: ptr(31)},
	}}}
	changed, err := NewHistoryExportService(other, nil, nil, nil, nil).Export(ctx, HistoryExportOptions{})
	if err != nil {
		t.Fatal(err)
	}
	p, err = stored.PreviewImport(ctx, changed.Body)
	if err != nil {
		t.Fatal(err)
	}
	if p.Conflicts != 1 {
		raw, _ := json.Marshal(p)
		t.Fatalf("differing transcriber not a conflict: %s", raw)
	}
}

// R6-WB-045: exported_at has a fixed width, so the preview's byte count equals
// the download's when nothing else changed.
func TestHistoryExport_ExportedAtFixedWidth(t *testing.T) {
	svc := NewHistoryExportService(&fakeSpeakingHistory{versions: threeVersions}, nil, nil, nil, nil)
	sizes := map[int]bool{}
	for _, ns := range []int{0, 100_000_000, 120_000_000, 123_456_789, 999_999_999} {
		at := time.Date(2026, 11, 22, 10, 0, 0, ns, time.UTC)
		svc.now = func() time.Time { return at }
		x, err := svc.Export(context.Background(), HistoryExportOptions{})
		if err != nil {
			t.Fatal(err)
		}
		sizes[len(x.Body)] = true
		got := x.Header["exported_at"].(string)
		if parsed, err := time.Parse(time.RFC3339Nano, got); err != nil || !parsed.Equal(at) {
			t.Fatalf("exported_at %q does not parse back to %v: %v", got, at, err)
		}
	}
	if len(sizes) != 1 {
		t.Fatalf("export sizes differ with the clock alone: %v", sizes)
	}
}

// R6-WB-045 / R6-WB-023: a file that fails its integrity check gets no
// per-line comparison; every line is "untrusted" and nothing is "same".
func TestHistoryImportPreview_FailedIntegrityIsUntrusted(t *testing.T) {
	ctx := context.Background()
	svc := NewHistoryExportService(&fakeSpeakingWithTranscriptions{fakeSpeakingHistory{versions: threeVersions}}, nil, nil, nil, nil)
	x, err := svc.Export(ctx, HistoryExportOptions{Transcripts: true})
	if err != nil {
		t.Fatal(err)
	}
	// One byte of a field the comparison ignores (created_at): the old
	// behaviour reported this line as "same".
	tampered := bytes.Replace(x.Body, []byte(`"created_at":"2026-11-22T00:00:00Z"`), []byte(`"created_at":"2026-11-22T00:00:01Z"`), 1)
	if bytes.Equal(tampered, x.Body) {
		t.Fatal("fixture: nothing replaced")
	}
	p, err := svc.PreviewImport(ctx, tampered)
	if err != nil {
		t.Fatal(err)
	}
	if p.Integrity != "corrupted" || p.Same != 0 || p.New != 0 || p.Conflicts != 0 || p.Untrusted != 1 {
		t.Fatalf("corrupted file: integrity %s same %d new %d conflicts %d untrusted %d", p.Integrity, p.Same, p.New, p.Conflicts, p.Untrusted)
	}
	for _, r := range p.Rows {
		if r.Status != PreviewUntrusted || !strings.Contains(r.Resolution, "integrity") {
			t.Fatalf("row %+v", r)
		}
	}
	// The intact file still compares.
	if p, _ := svc.PreviewImport(ctx, x.Body); p.Integrity != "complete" || p.Same != 1 || p.Untrusted != 0 {
		t.Fatalf("intact: %+v", p)
	}
}

// R6-WB-023: import preview refuses four kinds of tampering, each on its own:
// one byte changed, a truncated file, two records swapped, the footer removed.
// None of them is reported as "complete" and none gets a per-line comparison.
func TestHistoryImportPreview_FourTamperings(t *testing.T) {
	ctx := context.Background()
	two := &fakeSpeakingWithTranscriptions{fakeSpeakingHistory{versions: threeVersions}}
	svc := NewHistoryExportService(&twoTakes{two}, nil, nil, nil, nil)
	x, err := svc.Export(ctx, HistoryExportOptions{Transcripts: true})
	if err != nil {
		t.Fatal(err)
	}
	lines := bytes.Split(bytes.TrimRight(x.Body, "\n"), []byte("\n"))
	if len(lines) < 4 {
		t.Fatalf("fixture needs two records, got %d lines", len(lines))
	}
	join := func(ls [][]byte) []byte { return append(bytes.Join(ls, []byte("\n")), '\n') }
	swapped := append([][]byte{}, lines...)
	swapped[1], swapped[2] = swapped[2], swapped[1]
	oneByte := append([]byte{}, x.Body...)
	i := bytes.Index(oneByte, []byte(`"word_count":2`))
	oneByte[i+len(`"word_count":`)] = '7'
	cases := []struct {
		name, integrity string
		data            []byte
	}{
		{"one byte changed", "corrupted", oneByte},
		{"truncated mid-record", "truncated", x.Body[:len(x.Body)-len(lines[len(lines)-1])-20]},
		{"two records swapped", "corrupted", join(swapped)},
		{"footer missing", "truncated", join(lines[:len(lines)-1])},
	}
	for _, c := range cases {
		p, err := svc.PreviewImport(ctx, c.data)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		if p.Integrity != c.integrity {
			t.Errorf("%s: integrity %s, want %s (problems %v)", c.name, p.Integrity, c.integrity, p.Problems)
		}
		if p.Same+p.New+p.Conflicts != 0 || p.Untrusted == 0 || len(p.Problems) == 0 {
			t.Errorf("%s: same %d new %d conflicts %d untrusted %d problems %v", c.name, p.Same, p.New, p.Conflicts, p.Untrusted, p.Problems)
		}
	}
	// The untouched file is complete and compares.
	if p, _ := svc.PreviewImport(ctx, x.Body); p.Integrity != "complete" || p.Same != 2 {
		t.Fatalf("intact: %s same %d", p.Integrity, p.Same)
	}
}

// twoTakes is the Speaking fake with a second take, so an export has two records to swap.
type twoTakes struct {
	*fakeSpeakingWithTranscriptions
}

func (f *twoTakes) ListTakes(ctx context.Context, id int64) ([]domain.SpeakingTake, error) {
	ts, _ := f.fakeSpeakingWithTranscriptions.ListTakes(ctx, id)
	return append(ts, domain.SpeakingTake{ID: 8, ExerciseID: 1, Number: 2, AudioSource: domain.SpeakingAudioNone, CreatedAt: time.Date(2026, 11, 22, 1, 0, 0, 0, time.UTC)}), nil
}
