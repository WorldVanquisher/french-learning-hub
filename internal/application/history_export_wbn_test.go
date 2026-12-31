package application

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"french-learning-app/internal/domain"
)

// learning_history_export_v1 revision 2 (R6-20261122-w7 WBN-006/007;
// OWNER-DECISIONS-v1.2 W4 option A step 1, 按推荐，待 owner 确认): `entry` and
// `vocabulary_term` records, each section only on request and entry texts a
// further request; old files preview as before; integrity covers the new lines.

// fakeArchive is an entry reader with the two optional listers.
type fakeArchive struct {
	entries []domain.HistoryEntrySource
	terms   []domain.HistoryVocabularyTerm
}

func (f *fakeArchive) GetByID(_ context.Context, id int64) (*domain.Entry, error) {
	for _, e := range f.entries {
		if e.Entry.ID == id {
			x := e.Entry
			return &x, nil
		}
	}
	return nil, domain.ErrNotFound
}
func (f *fakeArchive) ListEntrySources(context.Context) ([]domain.HistoryEntrySource, error) {
	return f.entries, nil
}
func (f *fakeArchive) ListSavedVocabulary(context.Context) ([]domain.HistoryVocabularyTerm, error) {
	return f.terms, nil
}

// plainEntries has GetByID only, like an entry reader of revision 1.
type plainEntries struct{ fakeArchive }

func (p plainEntries) GetByID(ctx context.Context, id int64) (*domain.Entry, error) {
	return p.fakeArchive.GetByID(ctx, id)
}

const (
	wbnQuestion = "Pourquoi dit-on « il faut que je parte » ?"
	wbnContext  = "Un message d'un collègue : il faut que je parte tôt."
	wbnSecond   = "Quelle différence entre amener et apporter ?"
)

var wbnT0 = time.Date(2026, 11, 23, 9, 0, 0, 0, time.UTC)

func newArchive() *fakeArchive {
	return &fakeArchive{
		entries: []domain.HistoryEntrySource{
			{Entry: domain.Entry{ID: 4, OriginalInput: wbnQuestion, OriginalContext: wbnContext, CreatedAt: wbnT0}, CaptureID: "cap-subj-01"},
			{Entry: domain.Entry{ID: 5, OriginalInput: wbnSecond, CreatedAt: wbnT0.Add(time.Minute)}},
			// Same creation time as entry 5, no capture: a tie on the created key.
			{Entry: domain.Entry{ID: 6, OriginalInput: "Et « emmener » ?", CreatedAt: wbnT0.Add(time.Minute)}},
		},
		terms: []domain.HistoryVocabularyTerm{{
			ConceptID: 17, IdentitySchemaVersion: "concept_identity_v1", Target: "apporter", PedagogicalIntent: "vocabulary",
			Signature: `{"schema":"concept_identity_v1","target":"apporter"}`, Lifecycle: domain.ConceptLifecycleState("normal"),
			SavedAt: wbnT0.Add(2 * time.Hour), FirstSavedAt: wbnT0.Add(time.Hour),
			Examples: []domain.HistoryVocabularyExample{{EntryID: 5, ExtractionVersion: 2}, {EntryID: 6, ExtractionVersion: 1}},
		}},
	}
}

func exportWith(t *testing.T, svc *HistoryExportService, opts HistoryExportOptions) *HistoryExport {
	t.Helper()
	x, err := svc.Export(context.Background(), opts)
	if err != nil {
		t.Fatal(err)
	}
	return x
}

func byKind(x *HistoryExport, kind string) []HistoryRecord {
	var out []HistoryRecord
	for _, r := range x.Records {
		if r.str("kind") == kind {
			out = append(out, r)
		}
	}
	return out
}

func TestHistoryExportR2_SectionsOnlyOnRequest(t *testing.T) {
	svc := NewHistoryExportService(nil, nil, nil, newArchive(), nil)
	x := exportWith(t, svc, HistoryExportOptions{})
	if x.Header["revision"] != HistoryExportRevision || x.Header["format"] != HistoryExportFormat {
		t.Fatalf("header: %v", x.Header)
	}
	inc := x.Header["included"].(map[string]any)
	if inc["entries"] != false || inc["entry_texts"] != false || inc["vocabulary"] != false || inc["audio"] != false || inc["credentials"] != false {
		t.Fatalf("included: %v", inc)
	}
	parts := x.Header["parts"].(map[string]any)
	if parts["entries"] != true || parts["vocabulary"] != true {
		t.Fatalf("parts: %v", parts)
	}
	if len(x.Records) != 0 || bytes.Contains(x.Body, []byte("apporter")) || bytes.Contains(x.Body, []byte("il faut")) {
		t.Fatalf("not asked, yet exported: %s", x.Body)
	}
	// entry_texts alone selects nothing: texts travel only with their entries.
	if x := exportWith(t, svc, HistoryExportOptions{EntryTexts: true}); len(x.Records) != 0 || x.Header["included"].(map[string]any)["entry_texts"] != false {
		t.Fatalf("entry_texts alone: %s", x.Body)
	}
	// A reader without the listers (revision 1 wiring): the parts say so, nothing is added.
	plain := NewHistoryExportService(nil, nil, nil, plainEntries{*newArchive()}, nil)
	px := exportWith(t, plain, HistoryExportOptions{Entries: true, EntryTexts: true, Vocabulary: true})
	if pp := px.Header["parts"].(map[string]any); pp["entries"] != false || pp["vocabulary"] != false || len(px.Records) != 0 {
		t.Fatalf("plain reader: %v %s", pp, px.Body)
	}
}

func TestHistoryExportR2_EntriesTextsOmittedIncludedAbsentAndKeys(t *testing.T) {
	svc := NewHistoryExportService(nil, nil, nil, newArchive(), nil)
	x := exportWith(t, svc, HistoryExportOptions{Entries: true})
	es := byKind(x, "entry")
	if len(es) != 3 {
		t.Fatalf("entries: %v", es)
	}
	keys := map[string]HistoryRecord{}
	for _, r := range es {
		keys[r.str("key")] = r
		if _, ok := r["original_input"]; ok {
			t.Fatalf("text without entry_texts: %v", r)
		}
		if r.str("original_input_state") != TextOmitted {
			t.Fatalf("input state: %v", r)
		}
	}
	created := "entry:created:" + wbnT0.Add(time.Minute).Format(time.RFC3339Nano)
	for _, k := range []string{"entry:capture:cap-subj-01", created, created + "#2"} {
		if _, ok := keys[k]; !ok {
			t.Fatalf("key %s missing: %v", k, keys)
		}
	}
	if keys[created]["ref"] != "entry:5" || keys[created+"#2"]["ref"] != "entry:6" || keys["entry:capture:cap-subj-01"]["capture_id"] != "cap-subj-01" || keys[created]["capture_id"] != nil {
		t.Fatalf("refs/capture: %v", keys)
	}
	// An entry without context: absent, not omitted.
	if keys[created].str("original_context_state") != TextAbsent || keys["entry:capture:cap-subj-01"].str("original_context_state") != TextOmitted {
		t.Fatalf("context states: %v", keys)
	}
	om := x.Header["omitted_texts"].(map[string]int)
	if om["entry_original_input"] != 3 || om["entry_original_context"] != 1 || om["original_input"] != 0 {
		t.Fatalf("omitted counts (entries apart from notes): %v", om)
	}
	if bytes.Contains(x.Body, []byte("il faut")) || bytes.Contains(x.Body, []byte("amener")) {
		t.Fatal("entry text exported without entry_texts")
	}
	if !strings.Contains(HistoryText(x), "[question omitted]") {
		t.Fatalf("text copy:\n%s", HistoryText(x))
	}

	full := exportWith(t, svc, HistoryExportOptions{Entries: true, EntryTexts: true})
	if !bytes.Contains(full.Body, []byte(wbnSecond)) || full.Header["included"].(map[string]any)["entry_texts"] != true {
		t.Fatalf("entry_texts: %s", full.Body)
	}
	for _, r := range byKind(full, "entry") {
		if r.str("key") == "entry:capture:cap-subj-01" && (r["original_input"] != wbnQuestion || r["original_context"] != wbnContext || r.str("original_input_state") != TextIncluded) {
			t.Fatalf("included texts: %v", r)
		}
	}
	if txt := HistoryText(full); !strings.Contains(txt, wbnQuestion) || !strings.Contains(txt, "context: "+wbnContext) {
		t.Fatalf("text copy:\n%s", txt)
	}
}

func TestHistoryExportR2_VocabularyTermPortableKeys(t *testing.T) {
	svc := NewHistoryExportService(nil, nil, nil, newArchive(), nil)
	x := exportWith(t, svc, HistoryExportOptions{Vocabulary: true})
	if len(byKind(x, "entry")) != 0 {
		t.Fatal("vocabulary alone exported entries")
	}
	vs := byKind(x, "vocabulary_term")
	if len(vs) != 1 {
		t.Fatalf("terms: %v", x.Records)
	}
	v := vs[0]
	sum := sha256.Sum256([]byte(`{"schema":"concept_identity_v1","target":"apporter"}`))
	if v.str("key") != "vocabulary:concept:sha256:"+hex.EncodeToString(sum[:]) || v.str("ref") != "vocabulary:concept:17" || v.str("concept_state") != "normal" {
		t.Fatalf("term: %v", v)
	}
	created := "entry:created:" + wbnT0.Add(time.Minute).Format(time.RFC3339Nano)
	got, _ := json.Marshal(v["examples"])
	want := fmt.Sprintf(`[{"entry_key":%q,"extraction_version":2},{"entry_key":%q,"extraction_version":1}]`, created, created+"#2")
	if string(got) != want {
		t.Fatalf("examples %s, want %s", got, want)
	}
	// No row or unit IDs of examples, and no learner text.
	for _, bad := range []string{"unit", "entry_id", wbnSecond} {
		if bytes.Contains(x.Body, []byte(bad)) {
			t.Fatalf("export holds %q: %s", bad, x.Body)
		}
	}
	if !strings.Contains(HistoryText(x), "Vocabulary · apporter (vocabulary)") {
		t.Fatalf("text copy:\n%s", HistoryText(x))
	}
}

func previewOf(t *testing.T, svc *HistoryExportService, body []byte) *HistoryImportPreview {
	t.Helper()
	p, err := svc.PreviewImport(context.Background(), body)
	if err != nil {
		t.Fatal(err)
	}
	if !p.WritesNever {
		t.Fatal("the preview would write")
	}
	return p
}

func TestHistoryExportR2_RoundTripAndConflicts(t *testing.T) {
	a := newArchive()
	svc := NewHistoryExportService(nil, nil, nil, a, nil)
	all := HistoryExportOptions{Entries: true, EntryTexts: true, Vocabulary: true}
	for _, opts := range []HistoryExportOptions{all, {Entries: true, Vocabulary: true}} {
		x := exportWith(t, svc, opts)
		p := previewOf(t, svc, x.Body)
		if p.Integrity != "complete" || p.Revision != HistoryExportRevision || p.Same != 4 || p.New != 0 || p.Conflicts != 0 || len(p.UncomparedKinds) != 0 ||
			p.Counts["entry"] != 3 || p.Counts["vocabulary_term"] != 1 || len(p.Missing) != 0 {
			t.Fatalf("round trip %+v: %+v", opts, p)
		}
	}
	x := exportWith(t, svc, all)
	// The stored record changes after the export (a test-only change: entries are immutable).
	a.entries[0].Entry.OriginalInput = "autre texte"
	a.terms[0].Examples = a.terms[0].Examples[:1]
	p := previewOf(t, svc, x.Body)
	if p.Conflicts != 2 || p.Same != 2 {
		t.Fatalf("conflicts: %+v", p)
	}
	for _, r := range p.Rows {
		if r.Status == PreviewConflict && !(r.Kind == "entry" && fmt.Sprint(r.Fields) == "[original_input]" || r.Kind == "vocabulary_term" && fmt.Sprint(r.Fields) == "[examples]") {
			t.Fatalf("conflict row: %+v", r)
		}
	}
	// A file without the texts does not compare them (omitted is not a difference).
	noTexts := exportWith(t, NewHistoryExportService(nil, nil, nil, newArchive(), nil), HistoryExportOptions{Entries: true})
	if p := previewOf(t, svc, noTexts.Body); p.Conflicts != 0 || p.Same != 3 {
		t.Fatalf("texts omitted: %+v", p)
	}
	// Another database: every line is new.
	empty := NewHistoryExportService(nil, nil, nil, &fakeArchive{}, nil)
	if p := previewOf(t, empty, x.Body); p.New != 4 || p.Same != 0 || p.Integrity != "complete" {
		t.Fatalf("fresh: %+v", p)
	}
}

// reframe rebuilds a file around edited record lines with a valid footer, as
// an exporter of another revision would write it.
func reframe(header map[string]any, records [][]byte) []byte {
	var body bytes.Buffer
	hb, _ := json.Marshal(header)
	body.Write(hb)
	body.WriteByte('\n')
	h := sha256.New()
	for i, r := range records {
		if i > 0 {
			h.Write([]byte("\n"))
		}
		h.Write(r)
		body.Write(r)
		body.WriteByte('\n')
	}
	fb, _ := json.Marshal(map[string]any{"kind": "footer", "format": HistoryExportFormat, "records": len(records), "sha256": hex.EncodeToString(h.Sum(nil))})
	body.Write(fb)
	body.WriteByte('\n')
	return body.Bytes()
}

func splitLines(b []byte) [][]byte { return bytes.Split(bytes.TrimSpace(b), []byte("\n")) }

func TestHistoryExportR2_OlderRevisionAndUnknownKinds(t *testing.T) {
	svc := NewHistoryExportService(&fakeSpeakingHistory{versions: threeVersions}, nil, nil, newArchive(), nil)
	// A revision-1 file: the header has no revision and no new kinds or options.
	x := exportWith(t, svc, HistoryExportOptions{Transcripts: true})
	header := map[string]any{}
	for k, v := range x.Header {
		header[k] = v
	}
	delete(header, "revision")
	header["included"] = map[string]any{"transcripts": true, "notes": false, "audio": false, "credentials": false}
	lines := splitLines(x.Body)
	old := reframe(header, lines[1:len(lines)-1])
	p := previewOf(t, svc, old)
	// Missing fields are those of the record itself (a take without audio), the same as for the revision-2 file.
	if p.Integrity != "complete" || p.Revision != 1 || p.Same != 1 || p.New != 0 || p.Conflicts != 0 || len(p.UncomparedKinds) != 0 ||
		fmt.Sprint(p.Missing) != fmt.Sprint(previewOf(t, svc, x.Body).Missing) {
		t.Fatalf("revision 1 file: %+v", p)
	}
	// A later revision's kind: integrity holds, the line is listed as new, not compared.
	header["revision"] = 3
	future := reframe(header, append(lines[1:len(lines)-1:len(lines)-1], []byte(`{"kind":"concept","key":"concept:sha256:00","ref":"concept:1"}`)))
	p = previewOf(t, svc, future)
	if p.Integrity != "complete" || p.Revision != 3 || p.New != 1 || p.Same != 1 || fmt.Sprint(p.UncomparedKinds) != "[concept]" || len(p.Problems) != 0 {
		t.Fatalf("unknown kind: %+v", p)
	}
}

func TestHistoryExportR2_TamperedNewSectionsAreUntrusted(t *testing.T) {
	svc := NewHistoryExportService(nil, nil, nil, newArchive(), nil)
	x := exportWith(t, svc, HistoryExportOptions{Entries: true, EntryTexts: true, Vocabulary: true})
	untrusted := func(name string, body []byte, integrity string) {
		t.Helper()
		p := previewOf(t, svc, body)
		if p.Integrity != integrity || p.Untrusted != len(p.Rows) || p.Same != 0 || p.New != 0 || p.Conflicts != 0 {
			t.Fatalf("%s: %+v", name, p)
		}
		for _, r := range p.Rows {
			if r.Status != PreviewUntrusted {
				t.Fatalf("%s row: %+v", name, r)
			}
		}
	}
	// An entry's text edited after export (still valid JSON).
	untrusted("edited entry", bytes.Replace(x.Body, []byte("emmener"), []byte("amener"), 1), "corrupted")
	// A vocabulary example's version edited.
	untrusted("edited term", bytes.Replace(x.Body, []byte(`"extraction_version":2`), []byte(`"extraction_version":3`), 1), "corrupted")
	// A vocabulary line removed: the footer counts one more record.
	var kept [][]byte
	for _, l := range splitLines(x.Body) {
		if !bytes.Contains(l, []byte(`"kind":"vocabulary_term"`)) {
			kept = append(kept, l)
		}
	}
	untrusted("removed term", bytes.Join(kept, []byte("\n")), "truncated")
	// An entry line added (valid JSON, footer unchanged).
	lines := splitLines(x.Body)
	added := append(append([][]byte{}, lines[:2]...), append([][]byte{[]byte(`{"kind":"entry","key":"entry:capture:planted","ref":"entry:99","capture_id":"planted"}`)}, lines[2:]...)...)
	untrusted("added entry", bytes.Join(added, []byte("\n")), "truncated")
}
