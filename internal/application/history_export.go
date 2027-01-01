package application

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"

	"french-learning-app/internal/domain"
)

// Portable learning history (learning_history_export_v1, private workbench).
//
// An export is NDJSON: a header line, one line per record, and a footer that
// counts the records and carries the SHA-256 of their lines, so a reader can
// tell a complete file from a truncated or edited one. It is built from the
// stored records on request; nothing is stored about it.
//
//   - Audio bytes are never exported (none are stored) and no credential or
//     configuration value is ever read. Neither can be requested.
//   - Transcript texts and notes (Mistake Notebook record text and Writing
//     draft text) are included only when asked; otherwise each record says
//     "omitted", which is different from a record that has none ("absent").
//   - Each record has the server's own `ref` and a portable `key` built from
//     stable identities (prompt IDs, take and draft numbers, capture IDs,
//     pack script IDs), which the import preview matches on.
//
// The import preview reads a file and compares it with the stored records.
// It never writes. There is no import yet.
//
// Revision 2 (R6-20261122-w7, WBN-006; OWNER-DECISIONS-v1.2 W4 option A step
// 1, 按推荐，待 owner 确认) adds two record kinds, each only on request:
// `entry` (every learning entry; its texts are a further request) and
// `vocabulary_term` (every saved term with its Concept's identity). The format
// name is unchanged and the header carries "revision": 2; a header without it
// is revision 1. A reader that has no rules for a kind still checks the file's
// integrity over every line and lists that kind's lines without comparing them.
//
// Revision 3 (FLHR37 F37D-002…004, owner T1) adds two more kinds, each only on
// request: `saved_phrase` (every word or phrase saved straight from a Reading
// passage or Listening transcript and not removed, migration 026; its phrase
// and sentence are a further request) and `starter_day` (every starter course
// day done, by the rule of GET /starter-course: StarterService.Overview).

const (
	HistoryExportFormat        = "learning_history_export_v1"
	historySpeakingOlderFormat = "speaking_attempt_export_v1"
	// HistoryPreviewMaxBytes bounds an import preview's input.
	HistoryPreviewMaxBytes = 8 << 20
)

// HistoryExportRevision is the revision of learning_history_export_v1 this
// server writes, and the highest it has comparison rules for every kind of.
const HistoryExportRevision = 3

// Text states of a record's optional text.
const (
	TextIncluded = "included"
	TextOmitted  = "omitted" // exists, not selected for this export
	TextAbsent   = "absent"  // the record has no such text
)

// HistoryExportOptions selects the optional texts and, since revision 2,
// the optional sections. EntryTexts has an effect only with Entries.
type HistoryExportOptions struct {
	Transcripts bool
	Notes       bool
	Entries     bool // `entry` records (learning entries), texts omitted unless EntryTexts
	EntryTexts  bool // the entries' original input and context
	Vocabulary  bool // `vocabulary_term` records (saved terms)
	// Revision 3. PhraseTexts has an effect only with SavedPhrases.
	SavedPhrases bool // `saved_phrase` records (saved phrases), texts omitted unless PhraseTexts
	PhraseTexts  bool // the saved phrases' phrase and sentence
	StarterDays  bool // `starter_day` records (starter course days done)
}

// HistorySavedPhraseLister lists the phrases saved now (removed ones are not
// listed), as the SQLite saved phrase repository does.
type HistorySavedPhraseLister interface {
	List(ctx context.Context) ([]domain.SavedPhrase, error)
}

// HistoryStarterReader is the starter course overview (StarterService): its
// Done is the one GET /starter-course answers.
type HistoryStarterReader interface {
	Overview(ctx context.Context) (*StarterOverview, error)
}

// historyEntryLister and historyVocabularyLister are the optional parts of
// the entry reader that list every entry and every saved term (the SQLite
// entry repository has them). Without them the section is absent and the
// header's parts say so.
type historyEntryLister interface {
	ListEntrySources(ctx context.Context) ([]domain.HistoryEntrySource, error)
}

type historyVocabularyLister interface {
	ListSavedVocabulary(ctx context.Context) ([]domain.HistoryVocabularyTerm, error)
}

type historyEntryReader interface {
	GetByID(ctx context.Context, id int64) (*domain.Entry, error)
}

// historyTranscriptionLister is the optional part of the Speaking reader
// that names transcribers (the SQLite repository has it).
type historyTranscriptionLister interface {
	ListTranscriptions(ctx context.Context, exerciseID int64) ([]domain.SpeakingTranscription, error)
}

type historyListeningReader interface {
	ListMaterials(ctx context.Context) ([]domain.ListeningMaterial, error)
	LatestTranscript(ctx context.Context, materialID int64) (*domain.ListeningTranscript, error)
}

// HistoryExportService builds exports and import previews. Any reader may be
// nil; that part is then absent and the header says so.
type HistoryExportService struct {
	speaking  weekSpeakingReader
	writing   weekWritingReader
	notebook  weekNotebookReader
	entries   historyEntryReader
	listening historyListeningReader
	phrases   HistorySavedPhraseLister // revision 3; nil: the section is absent
	starter   HistoryStarterReader     // revision 3; nil: the section is absent
	now       func() time.Time
}

// WithSavedPhrases adds the saved phrases section (revision 3).
func (s *HistoryExportService) WithSavedPhrases(l HistorySavedPhraseLister) *HistoryExportService {
	s.phrases = l
	return s
}

// WithStarterCourse adds the starter days section (revision 3).
func (s *HistoryExportService) WithStarterCourse(o HistoryStarterReader) *HistoryExportService {
	s.starter = o
	return s
}

// NewHistoryExportService builds the service.
func NewHistoryExportService(s weekSpeakingReader, w weekWritingReader, n weekNotebookReader, e historyEntryReader, l historyListeningReader) *HistoryExportService {
	return &HistoryExportService{speaking: s, writing: w, notebook: n, entries: e, listening: l, now: func() time.Time { return time.Now().UTC() }}
}

// HistoryRecord is one exported record (one NDJSON line).
type HistoryRecord map[string]any

func (r HistoryRecord) str(k string) string { s, _ := r[k].(string); return s }

// HistoryExport is a built export.
type HistoryExport struct {
	Header  map[string]any
	Records []HistoryRecord
	Footer  map[string]any
	Body    []byte // the NDJSON file
}

// exportedAtLayout is RFC 3339 with a fixed nine-digit fraction (R6-WB-045):
// RFC3339Nano drops trailing zeros, so two exports a moment apart differed in
// length and the export preview's byte count could be off by one or more.
const exportedAtLayout = "2006-01-02T15:04:05.000000000Z07:00"

func exportedAt(t time.Time) string { return t.UTC().Format(exportedAtLayout) }

func rfc(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	return t.UTC().Format(time.RFC3339Nano)
}

func textField(rec HistoryRecord, field, text string, include bool) {
	switch {
	case text == "":
		rec[field+"_state"] = TextAbsent
	case include:
		rec[field], rec[field+"_state"] = text, TextIncluded
	default:
		rec[field+"_state"] = TextOmitted
	}
}

// records reads every record from the stored rows, in a stable order.
func (s *HistoryExportService) records(ctx context.Context, opts HistoryExportOptions) ([]HistoryRecord, map[string]any, error) {
	var out []HistoryRecord
	entryLister, _ := s.entries.(historyEntryLister)
	vocabularyLister, _ := s.entries.(historyVocabularyLister)
	parts := map[string]any{"speaking": s.speaking != nil, "writing": s.writing != nil, "notebook": s.notebook != nil && s.entries != nil, "listening": s.listening != nil,
		"entries": entryLister != nil, "vocabulary": entryLister != nil && vocabularyLister != nil,
		"saved_phrases": s.phrases != nil, "starter_days": s.starter != nil}
	more, err := s.entryAndVocabularyRecords(ctx, opts, entryLister, vocabularyLister)
	if err != nil {
		return nil, nil, err
	}
	out = append(out, more...)
	more, err = s.phraseAndStarterRecords(ctx, opts)
	if err != nil {
		return nil, nil, err
	}
	out = append(out, more...)
	if s.listening != nil {
		ms, err := s.listening.ListMaterials(ctx)
		if err != nil {
			return nil, nil, err
		}
		for _, m := range ms {
			rec := HistoryRecord{"kind": "listening_material", "ref": fmt.Sprintf("listening:material:%d", m.ID), "source_kind": m.SourceKind, "title": m.Title, "created_at": rfc(m.CreatedAt)}
			switch {
			case m.PackScriptID != "":
				rec["key"], rec["pack_script_id"] = "listening:script:"+m.PackScriptID, m.PackScriptID
			case m.VideoID != "":
				rec["key"], rec["video_id"] = "listening:video:"+m.VideoID, m.VideoID
			default:
				rec["key"] = "listening:material-created:" + rfc(m.CreatedAt)
			}
			tr, err := s.listening.LatestTranscript(ctx, m.ID)
			if err != nil {
				return nil, nil, err
			}
			rec["transcript_versions"] = 0
			if tr != nil {
				rec["transcript_versions"] = tr.Version
			}
			out = append(out, rec)
		}
	}
	if s.speaking != nil {
		exs, err := s.speaking.ListExercises(ctx)
		if err != nil {
			return nil, nil, err
		}
		for _, ex := range exs {
			takes, err := s.speaking.ListTakes(ctx, ex.ID)
			if err != nil {
				return nil, nil, err
			}
			transcripts, err := s.speaking.ListTranscripts(ctx, ex.ID)
			if err != nil {
				return nil, nil, err
			}
			// R6-WB-055 (additive, learning_history_export_v1): each version names
			// the transcriber of the machine transcription it was confirmed from
			// (provenance, e.g. "openai:…" or "local:<deployment_id>:…"), null for
			// a typed version. Readers without transcriptions omit the field.
			var transcriberOf map[int64]string
			if tl, ok := s.speaking.(historyTranscriptionLister); ok {
				xs, err := tl.ListTranscriptions(ctx, ex.ID)
				if err != nil {
					return nil, nil, err
				}
				transcriberOf = make(map[int64]string, len(xs))
				for _, x := range xs {
					transcriberOf[x.ID] = x.Transcriber
				}
			}
			for _, k := range takes {
				rec := HistoryRecord{"kind": "speaking_take", "ref": fmt.Sprintf("speaking:take:%d", k.ID),
					"key":      fmt.Sprintf("speaking:prompt:%s:take:%d", ex.PromptID, k.Number),
					"exercise": map[string]any{"ref": fmt.Sprintf("speaking:exercise:%d", ex.ID), "prompt_id": ex.PromptID, "title": ex.Title},
					"number":   k.Number, "audio_source": k.AudioSource, "audio_bytes_exported": false, "created_at": rfc(k.CreatedAt)}
				if k.AudioSource != domain.SpeakingAudioNone {
					rec["audio_mime"], rec["audio_size"], rec["audio_sha256"], rec["duration_ms"] = k.AudioMIME, k.AudioBytes, k.AudioSHA256, k.DurationMS
				}
				versions := []map[string]any{}
				for _, tr := range transcripts {
					if tr.TakeID != k.ID {
						continue
					}
					v := map[string]any{"version": tr.Version, "origin": tr.Origin, "word_count": tr.WordCount, "created_at": rfc(tr.CreatedAt)}
					if transcriberOf != nil {
						v["transcriber"] = nil
						if tr.TranscriptionID != nil {
							if name, ok := transcriberOf[*tr.TranscriptionID]; ok && name != "" {
								v["transcriber"] = name
							}
						}
					}
					if opts.Transcripts {
						v["text"] = tr.Text
					}
					versions = append(versions, v)
				}
				rec["transcripts"] = versions
				switch {
				case len(versions) == 0:
					rec["transcripts_state"] = TextAbsent
				case opts.Transcripts:
					rec["transcripts_state"] = TextIncluded
				default:
					rec["transcripts_state"] = TextOmitted
				}
				out = append(out, rec)
			}
		}
	}
	if s.writing != nil {
		tasks, err := s.writing.ListTasks(ctx)
		if err != nil {
			return nil, nil, err
		}
		for _, task := range tasks {
			drafts, err := s.writing.ListDrafts(ctx, task.ID)
			if err != nil {
				return nil, nil, err
			}
			taskKey := "writing:prompt:" + task.PromptID
			if task.PromptID == "" {
				taskKey = "writing:learner-task:" + rfc(task.CreatedAt)
			}
			for _, d := range drafts {
				rec := HistoryRecord{"kind": "writing_draft", "ref": fmt.Sprintf("writing:draft:%d", d.ID), "key": fmt.Sprintf("%s:draft:%d", taskKey, d.Version),
					"task":    map[string]any{"ref": fmt.Sprintf("writing:task:%d", task.ID), "title": task.Title, "origin": task.Origin, "prompt_id": task.PromptID},
					"version": d.Version, "word_count": d.WordCount, "created_at": rfc(d.CreatedAt)}
				textField(rec, "text", d.Text, opts.Notes)
				out = append(out, rec)
			}
		}
	}
	if s.notebook != nil && s.entries != nil {
		srcs, err := s.notebook.ListSources(ctx)
		if err != nil {
			return nil, nil, err
		}
		marks, err := s.notebook.CurrentMarks(ctx)
		if err != nil {
			return nil, nil, err
		}
		for _, src := range srcs {
			rec := HistoryRecord{"kind": "notebook_record", "ref": fmt.Sprintf("notebook:entry:%d", src.EntryID), "key": "notebook:capture:" + src.CaptureID,
				"capture_id": src.CaptureID, "saved_at": rfc(src.CreatedAt),
				"source_ref": map[string]any{"type": src.Ref.Type, "record_id": src.Ref.RecordID, "item": src.Ref.Item}}
			retry := map[string]any{"marked": false, "since": nil}
			if m, ok := marks[src.EntryID]; ok {
				retry["marked"], retry["since"] = m.Marked, rfc(m.At)
			}
			rec["retry"] = retry
			e, err := s.entries.GetByID(ctx, src.EntryID)
			if err != nil {
				return nil, nil, err
			}
			textField(rec, "original_input", e.OriginalInput, opts.Notes)
			textField(rec, "original_context", e.OriginalContext, opts.Notes)
			textField(rec, "attempt", src.Ref.Attempt, opts.Notes)
			out = append(out, rec)
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].str("kind") != out[j].str("kind") {
			return out[i].str("kind") < out[j].str("kind")
		}
		return out[i].str("key") < out[j].str("key")
	})
	return out, parts, nil
}

// entryKeys gives every entry its portable key: the capture it came from, or
// its creation time (with "#2", "#3" … on a tie, in ID order). Row IDs are
// never part of a key.
func entryKeys(srcs []domain.HistoryEntrySource) map[int64]string {
	keys := make(map[int64]string, len(srcs))
	seen := map[string]int{}
	ordered := append([]domain.HistoryEntrySource(nil), srcs...)
	sort.SliceStable(ordered, func(i, j int) bool { return ordered[i].Entry.ID < ordered[j].Entry.ID })
	for _, src := range ordered {
		key := "entry:created:" + rfc(src.Entry.CreatedAt)
		if src.CaptureID != "" {
			key = "entry:capture:" + src.CaptureID
		}
		seen[key]++
		if n := seen[key]; n > 1 {
			key = fmt.Sprintf("%s#%d", key, n)
		}
		keys[src.Entry.ID] = key
	}
	return keys
}

// vocabularyKey is a saved term's portable key: the SHA-256 of its Concept's
// identity signature (signatures are the same in every database; IDs are not).
func vocabularyKey(signature string) string {
	sum := sha256.Sum256([]byte(signature))
	return "vocabulary:concept:sha256:" + hex.EncodeToString(sum[:])
}

// entryAndVocabularyRecords reads the revision-2 sections that were asked for.
func (s *HistoryExportService) entryAndVocabularyRecords(ctx context.Context, opts HistoryExportOptions, el historyEntryLister, vl historyVocabularyLister) ([]HistoryRecord, error) {
	if el == nil || (!opts.Entries && !opts.Vocabulary) {
		return nil, nil
	}
	srcs, err := el.ListEntrySources(ctx)
	if err != nil {
		return nil, err
	}
	keys := entryKeys(srcs)
	var out []HistoryRecord
	if opts.Entries {
		for _, src := range srcs {
			e := src.Entry
			rec := HistoryRecord{"kind": "entry", "ref": fmt.Sprintf("entry:%d", e.ID), "key": keys[e.ID], "capture_id": nil, "created_at": rfc(e.CreatedAt)}
			if src.CaptureID != "" {
				rec["capture_id"] = src.CaptureID
			}
			textField(rec, "original_input", e.OriginalInput, opts.EntryTexts)
			textField(rec, "original_context", e.OriginalContext, opts.EntryTexts)
			out = append(out, rec)
		}
	}
	if opts.Vocabulary && vl != nil {
		terms, err := vl.ListSavedVocabulary(ctx)
		if err != nil {
			return nil, err
		}
		for _, t := range terms {
			examples := make([]map[string]any, 0, len(t.Examples))
			for _, ex := range t.Examples {
				key, ok := keys[ex.EntryID]
				if !ok {
					key = "entry:unreadable"
				}
				examples = append(examples, map[string]any{"entry_key": key, "extraction_version": ex.ExtractionVersion})
			}
			out = append(out, HistoryRecord{"kind": "vocabulary_term", "ref": fmt.Sprintf("vocabulary:concept:%d", t.ConceptID), "key": vocabularyKey(t.Signature),
				"concept":        map[string]any{"target": t.Target, "pedagogical_intent": t.PedagogicalIntent, "scope": t.Scope, "identity_schema_version": t.IdentitySchemaVersion},
				"concept_state":  string(t.Lifecycle),
				"first_saved_at": rfc(t.FirstSavedAt), "saved_at": rfc(t.SavedAt), "examples": examples})
		}
	}
	return out, nil
}

// phraseAndStarterRecords reads the revision-3 sections that were asked for.
func (s *HistoryExportService) phraseAndStarterRecords(ctx context.Context, opts HistoryExportOptions) ([]HistoryRecord, error) {
	wantPhrases, wantDays := opts.SavedPhrases && s.phrases != nil, opts.StarterDays && s.starter != nil
	if !wantPhrases && !wantDays {
		return nil, nil
	}
	// The starter course names the lessons it imported, so a phrase saved in
	// one of them carries that lesson's portable starter key.
	var days []StarterDay
	if s.starter != nil {
		ov, err := s.starter.Overview(ctx)
		if err != nil {
			return nil, err
		}
		days = ov.Days
	}
	var out []HistoryRecord
	if wantPhrases {
		starterKey := map[string]string{}
		for _, d := range days {
			if d.ReadingLessonID != nil {
				starterKey[fmt.Sprintf("reading:%d", *d.ReadingLessonID)] = domain.StarterKey(d.Day, "reading")
			}
			if d.ListeningMaterialID != nil {
				starterKey[fmt.Sprintf("listening:%d", *d.ListeningMaterialID)] = domain.StarterKey(d.Day, "listening")
			}
		}
		ps, err := s.phrases.List(ctx)
		if err != nil {
			return nil, err
		}
		ordered := append([]domain.SavedPhrase(nil), ps...)
		sort.SliceStable(ordered, func(i, j int) bool { return ordered[i].ID < ordered[j].ID })
		seen := map[string]int{}
		for _, p := range ordered {
			if !p.Saved { // a removed phrase is not exported
				continue
			}
			// The key is the first save, with "#2", "#3" … on a tie (in ID order):
			// row IDs are not portable, and a hash of the text would give it away.
			key := "saved_phrase:created:" + rfc(p.CreatedAt)
			seen[key]++
			if n := seen[key]; n > 1 {
				key = fmt.Sprintf("%s#%d", key, n)
			}
			textKind, lessonKind := "passage", "lesson"
			if p.SourceKind == domain.SavedPhraseFromListening {
				textKind, lessonKind = "transcript", "material"
			}
			src := map[string]any{"kind": p.SourceKind, "version": nil, "position": p.SourcePosition, "starter_key": nil}
			rec := HistoryRecord{"kind": "saved_phrase", "ref": fmt.Sprintf("saved_phrase:%d", p.ID), "key": key,
				"saved_at": rfc(p.CreatedAt), "state_since": rfc(p.ChangedAt), "source": src,
				"text_ref": fmt.Sprintf("%s:%s:%d", p.SourceKind, textKind, p.SourceID), "lesson_ref": nil}
			if p.SourceVersion > 0 {
				src["version"] = p.SourceVersion
			}
			if p.SourceLessonID > 0 {
				rec["lesson_ref"] = fmt.Sprintf("%s:%s:%d", p.SourceKind, lessonKind, p.SourceLessonID)
				if k, ok := starterKey[fmt.Sprintf("%s:%d", p.SourceKind, p.SourceLessonID)]; ok {
					src["starter_key"] = k
				}
			}
			textField(rec, "phrase", p.Phrase, opts.PhraseTexts)
			textField(rec, "sentence", p.Sentence, opts.PhraseTexts)
			out = append(out, rec)
		}
	}
	if wantDays {
		for _, d := range days {
			if !d.Done { // only the days done
				continue
			}
			part := func(name string, at *time.Time) map[string]any {
				m := map[string]any{"key": domain.StarterKey(d.Day, name), "last_activity_at": nil}
				if at != nil {
					m["last_activity_at"] = rfc(*at)
				}
				return m
			}
			out = append(out, HistoryRecord{"kind": "starter_day", "ref": fmt.Sprintf("starter:day:%d", d.Day),
				"key": fmt.Sprintf("starter:%s:day:%02d", domain.StarterCourseID, d.Day), "day": d.Day, "level": d.Level, "done": true,
				"parts": map[string]any{"reading": part("reading", d.ReadingActivity), "listening": part("listening", d.ListeningActivity), "writing": part("writing", d.WritingActivity)}})
		}
	}
	return out, nil
}

// Export builds the NDJSON export.
func (s *HistoryExportService) Export(ctx context.Context, opts HistoryExportOptions) (*HistoryExport, error) {
	recs, parts, err := s.records(ctx, opts)
	if err != nil {
		return nil, err
	}
	counts := map[string]int{}
	omitted := map[string]int{}
	for _, r := range recs {
		counts[r.str("kind")]++
		// Entry texts are counted apart ("entry_…"), so the notes total the
		// workbench shows stays the notes' own (revision 1 meaning).
		prefix := ""
		if r.str("kind") == "entry" {
			prefix = "entry_"
		}
		for _, f := range []string{"transcripts_state", "text_state", "original_input_state", "original_context_state", "attempt_state", "phrase_state", "sentence_state"} {
			if r.str(f) == TextOmitted {
				omitted[prefix+strings.TrimSuffix(f, "_state")]++
			}
		}
	}
	header := map[string]any{"kind": "header", "format": HistoryExportFormat, "revision": HistoryExportRevision, "exported_at": exportedAt(s.now()),
		"included": map[string]any{"transcripts": opts.Transcripts, "notes": opts.Notes, "audio": false, "credentials": false,
			"entries": opts.Entries, "entry_texts": opts.Entries && opts.EntryTexts, "vocabulary": opts.Vocabulary,
			"saved_phrases": opts.SavedPhrases, "phrase_texts": opts.SavedPhrases && opts.PhraseTexts, "starter_days": opts.StarterDays},
		"never_exported": []string{"audio bytes (never stored)", "credentials and configuration (never read)"},
		"parts":          parts, "counts": counts, "omitted_texts": omitted}
	var body bytes.Buffer
	line := func(v any) []byte {
		b, _ := json.Marshal(v)
		return b
	}
	body.Write(line(header))
	body.WriteByte('\n')
	h := sha256.New()
	for i, r := range recs {
		b := line(r)
		if i > 0 {
			h.Write([]byte("\n"))
		}
		h.Write(b)
		body.Write(b)
		body.WriteByte('\n')
	}
	footer := map[string]any{"kind": "footer", "format": HistoryExportFormat, "records": len(recs), "sha256": hex.EncodeToString(h.Sum(nil))}
	body.Write(line(footer))
	body.WriteByte('\n')
	return &HistoryExport{Header: header, Records: recs, Footer: footer, Body: body.Bytes()}, nil
}

// HistoryText renders an export as plain text a person can read in any
// editor. It is not importable.
func HistoryText(x *HistoryExport) string {
	var b strings.Builder
	fmt.Fprintf(&b, "Learning history (%s), exported %v\n", HistoryExportFormat, x.Header["exported_at"])
	fmt.Fprintf(&b, "This text copy is for reading. The .ndjson file is the one the app's import preview reads.\n")
	fmt.Fprintf(&b, "Never exported: audio bytes (never stored), credentials and configuration.\n\n")
	for _, r := range x.Records {
		switch r.str("kind") {
		case "speaking_take":
			ex, _ := r["exercise"].(map[string]any)
			fmt.Fprintf(&b, "Speaking · %v · take %v (%v) · %v\n", ex["title"], r["number"], r["audio_source"], r["created_at"])
			for _, v := range r["transcripts"].([]map[string]any) {
				how := fmt.Sprint(v["origin"])
				if name, ok := v["transcriber"].(string); ok {
					how += ", " + name
				}
				if t, ok := v["text"].(string); ok {
					fmt.Fprintf(&b, "  v%v (%s): %s\n", v["version"], how, t)
				} else {
					fmt.Fprintf(&b, "  v%v (%s): [text omitted]\n", v["version"], how)
				}
			}
		case "writing_draft":
			task, _ := r["task"].(map[string]any)
			fmt.Fprintf(&b, "Writing · %v · draft %v · %v\n", task["title"], r["version"], r["created_at"])
			if t, ok := r["text"].(string); ok {
				fmt.Fprintf(&b, "  %s\n", t)
			} else {
				fmt.Fprintf(&b, "  [text %s]\n", r.str("text_state"))
			}
		case "notebook_record":
			fmt.Fprintf(&b, "Mistake Notebook · %s · saved %v\n", r.str("capture_id"), r["saved_at"])
			if t, ok := r["original_input"].(string); ok {
				fmt.Fprintf(&b, "  %s\n", t)
			} else {
				fmt.Fprintf(&b, "  [note %s]\n", r.str("original_input_state"))
			}
			for _, f := range []struct{ field, label string }{{"original_context", "context"}, {"attempt", "attempt"}} {
				if t, ok := r[f.field].(string); ok {
					fmt.Fprintf(&b, "  %s: %s\n", f.label, t)
				} else if r.str(f.field+"_state") == TextOmitted {
					fmt.Fprintf(&b, "  [%s omitted]\n", f.label)
				}
			}
		case "listening_material":
			fmt.Fprintf(&b, "Listening · %v · %v transcript version(s)\n", r["title"], r["transcript_versions"])
		case "entry":
			fmt.Fprintf(&b, "Question · %s · %v\n", r.str("key"), r["created_at"])
			if t, ok := r["original_input"].(string); ok {
				fmt.Fprintf(&b, "  %s\n", t)
				if c, ok := r["original_context"].(string); ok {
					fmt.Fprintf(&b, "  context: %s\n", c)
				}
			} else {
				fmt.Fprintf(&b, "  [question %s]\n", r.str("original_input_state"))
			}
		case "vocabulary_term":
			c, _ := r["concept"].(map[string]any)
			examples, _ := r["examples"].([]map[string]any)
			fmt.Fprintf(&b, "Vocabulary · %v (%v) · saved %v · %d example(s)\n", c["target"], c["pedagogical_intent"], r["saved_at"], len(examples))
		case "saved_phrase":
			src, _ := r["source"].(map[string]any)
			where := fmt.Sprint(src["kind"])
			if l, ok := r["lesson_ref"].(string); ok {
				where = l
			}
			if v, ok := src["version"].(int64); ok {
				where += fmt.Sprintf(" version %d", v)
			}
			if k, ok := src["starter_key"].(string); ok {
				where += " (" + k + ")"
			}
			fmt.Fprintf(&b, "Saved phrase · %s, at %v · saved %v\n", where, src["position"], r["saved_at"])
			if t, ok := r["phrase"].(string); ok {
				fmt.Fprintf(&b, "  %s\n", t)
				if s, ok := r["sentence"].(string); ok {
					fmt.Fprintf(&b, "  sentence: %s\n", s)
				}
			} else {
				fmt.Fprintf(&b, "  [phrase %s]\n", r.str("phrase_state"))
			}
		case "starter_day":
			parts, _ := r["parts"].(map[string]any)
			var acts []string
			for _, name := range []string{"reading", "listening", "writing"} {
				at := "—"
				if p, ok := parts[name].(map[string]any); ok && p["last_activity_at"] != nil {
					at = fmt.Sprint(p["last_activity_at"])
				}
				acts = append(acts, name+" "+at)
			}
			fmt.Fprintf(&b, "Starter course · day %v (%v) · done · %s\n", r["day"], r["level"], strings.Join(acts, ", "))
		}
	}
	fmt.Fprintf(&b, "\n%v records; SHA-256 of the record lines %v\n", x.Footer["records"], x.Footer["sha256"])
	return b.String()
}

// Import preview statuses.
const (
	PreviewNew      = "new"      // no stored record has this key
	PreviewSame     = "same"     // a stored record with this key matches
	PreviewConflict = "conflict" // a stored record with this key differs
	// PreviewUntrusted (R6-WB-045): the file failed its integrity check
	// (truncated or corrupted), so no line is compared; a changed byte could
	// otherwise be reported as "same" because some fields are not compared.
	PreviewUntrusted = "untrusted"
)

// HistoryPreviewRow is one record of the file, compared with the store.
type HistoryPreviewRow struct {
	Line       int
	Kind       string
	Key        string
	Status     string
	Fields     []string // differing fields (conflict)
	Resolution string
}

// HistoryImportPreview is what the file holds and how it compares. It is a
// report only: nothing is written.
type HistoryImportPreview struct {
	Format      string // learning_history_export_v1, speaking_attempt_export_v1 (older), or ""
	Integrity   string // complete, truncated, corrupted, unchecked (older format), unreadable
	Problems    []string
	Counts      map[string]int
	Missing     []string // optional fields the file does not have (an older export)
	Rows        []HistoryPreviewRow
	New, Same   int
	Conflicts   int
	Untrusted   int // lines not compared because the integrity check failed
	Included    map[string]any
	WritesNever bool
	// Revision of a learning_history_export_v1 file (1 when its header has
	// none); 0 for any other format.
	Revision int
	// UncomparedKinds are kinds in the file this reader has no comparison
	// rules for (a later revision's): their lines are listed, never compared.
	UncomparedKinds []string
}

var comparedFields = map[string][]string{
	"listening_material": {"source_kind", "title", "pack_script_id", "video_id"},
	"speaking_take":      {"number", "audio_source", "audio_sha256", "audio_size", "duration_ms", "transcripts"},
	"writing_draft":      {"version", "word_count", "text"},
	"notebook_record":    {"capture_id", "source_ref", "original_input", "original_context", "attempt", "retry"},
	// Revision 2. An entry's created_at is not compared: a captured entry is
	// created when it is imported, so two databases differ there by design.
	"entry":           {"capture_id", "original_input", "original_context"},
	"vocabulary_term": {"concept", "examples"},
	// Revision 3. A phrase's save times are not compared (a re-save moves
	// state_since); its source is portable (no row IDs).
	"saved_phrase": {"source", "phrase", "sentence"},
	"starter_day":  {"day", "level", "parts"},
}

// optionalTexts are compared fields that an export leaves out unless asked, so
// a file without them is not missing anything.
var optionalTexts = map[string]bool{"original_input": true, "original_context": true, "attempt": true, "phrase": true, "sentence": true}

func canon(v any) string {
	b, _ := json.Marshal(v)
	var x any
	_ = json.Unmarshal(b, &x)
	b, _ = json.Marshal(x)
	return string(b)
}

// diff compares the fields both sides carry. A text omitted on either side
// is not compared (it is reported as omitted, not as a difference).
func diff(kind string, in, stored HistoryRecord) []string {
	var out []string
	for _, f := range comparedFields[kind] {
		a, okA := in[f]
		b, okB := stored[f]
		if !okA || !okB {
			continue
		}
		if f == "transcripts" {
			a, b = stripTexts(a, b)
		}
		if canon(a) != canon(b) {
			out = append(out, f)
		}
	}
	return out
}

// stripTexts drops transcript texts, and transcriber names, unless both sides have them.
func stripTexts(a, b any) (any, any) {
	list := func(v any) []map[string]any {
		out := []map[string]any{} // null and [] are both "no version"
		raw, _ := json.Marshal(v)
		_ = json.Unmarshal(raw, &out)
		if out == nil {
			out = []map[string]any{}
		}
		return out
	}
	x, y := list(a), list(b)
	has := func(l []map[string]any) bool {
		for _, v := range l {
			if _, ok := v["text"]; ok {
				return true
			}
		}
		return false
	}
	both := has(x) && has(y)
	// The transcriber (R6-WB-055) is compared only when both sides carry it:
	// exports made before it was added, and older Speaking exports, lack it.
	hasTranscriber := func(l []map[string]any) bool {
		for _, v := range l {
			if _, ok := v["transcriber"]; ok {
				return true
			}
		}
		return false
	}
	bothTranscriber := hasTranscriber(x) && hasTranscriber(y)
	for _, l := range [][]map[string]any{x, y} {
		for _, v := range l {
			delete(v, "created_at") // formats differ between export versions; version numbers identify
			if !both {
				delete(v, "text")
			}
			if !bothTranscriber {
				delete(v, "transcriber")
			}
		}
	}
	return x, y
}

// PreviewImport reads an export file and compares it with the stored records.
func (s *HistoryExportService) PreviewImport(ctx context.Context, data []byte) (*HistoryImportPreview, error) {
	p := &HistoryImportPreview{Counts: map[string]int{}, Rows: []HistoryPreviewRow{}, Problems: []string{}, Missing: []string{}, UncomparedKinds: []string{}, WritesNever: true}
	if len(data) > HistoryPreviewMaxBytes {
		return nil, fmt.Errorf("%w: the file is larger than %d bytes", domain.ErrValidation, HistoryPreviewMaxBytes)
	}
	type line struct {
		n   int
		raw []byte
		rec HistoryRecord
	}
	var lines []line
	sc := bufio.NewScanner(bytes.NewReader(data))
	sc.Buffer(make([]byte, 0, 1<<20), HistoryPreviewMaxBytes)
	n := 0
	for sc.Scan() {
		n++
		raw := bytes.TrimSpace(sc.Bytes())
		if len(raw) == 0 {
			continue
		}
		var rec HistoryRecord
		if err := json.Unmarshal(raw, &rec); err != nil {
			p.Problems = append(p.Problems, fmt.Sprintf("line %d is not complete JSON", n))
			continue
		}
		lines = append(lines, line{n, append([]byte(nil), raw...), rec})
	}
	if err := sc.Err(); err != nil {
		p.Problems = append(p.Problems, "the file could not be read to the end: "+err.Error())
	}
	if len(lines) == 0 {
		p.Integrity = "unreadable"
		p.Problems = append(p.Problems, "no JSON line found")
		return p, nil
	}
	var records []line
	switch {
	case lines[0].rec.str("kind") == "header" && lines[0].rec.str("format") == HistoryExportFormat:
		p.Format, p.Revision = HistoryExportFormat, 1
		if r, ok := lines[0].rec["revision"].(float64); ok && r >= 1 && r == float64(int(r)) {
			p.Revision = int(r)
		}
		p.Included, _ = lines[0].rec["included"].(map[string]any)
		last := lines[len(lines)-1]
		body := lines[1:]
		if last.rec.str("kind") == "footer" {
			body = lines[1 : len(lines)-1]
		}
		records = body
		h := sha256.New()
		for i, l := range body {
			if i > 0 {
				h.Write([]byte("\n"))
			}
			h.Write(l.raw)
		}
		switch {
		case last.rec.str("kind") != "footer":
			p.Integrity = "truncated"
			p.Problems = append(p.Problems, "the footer is missing: the file ends early")
		case int(toFloat(last.rec["records"])) != len(body) || len(p.Problems) > 0:
			p.Integrity = "truncated"
			p.Problems = append(p.Problems, fmt.Sprintf("the footer counts %v records; %d were read", last.rec["records"], len(body)))
		case last.rec.str("sha256") != hex.EncodeToString(h.Sum(nil)):
			p.Integrity = "corrupted"
			p.Problems = append(p.Problems, "the records do not match the footer's SHA-256: the file was changed after export")
		default:
			p.Integrity = "complete"
		}
		// The header is outside the footer's checksum, so what it says about the
		// records is checked against the records themselves.
		recs := make([]HistoryRecord, len(body))
		for i, l := range body {
			recs[i] = l.rec
		}
		if p.Integrity == "complete" {
			if problems := headerCountProblems(lines[0].rec, recs); len(problems) > 0 {
				p.Integrity = "corrupted"
				p.Problems = append(p.Problems, problems...)
			}
		}
		if problems := includedContradictions(p.Included, recs); len(problems) > 0 {
			p.Integrity = "corrupted"
			p.Problems = append(p.Problems, problems...)
		}
	case lines[0].rec.str("schema_version") == historySpeakingOlderFormat:
		// An older Speaking export (GET /speaking/export): no header, footer
		// or checksum, and no notebook, writing or listening records.
		p.Format, p.Integrity = historySpeakingOlderFormat, "unchecked"
		if len(p.Problems) > 0 {
			p.Integrity = "truncated"
		}
		p.Missing = append(p.Missing, "header and checksum", "notebook records", "writing drafts", "listening material")
		for _, l := range lines {
			records = append(records, line{l.n, l.raw, olderSpeakingRecord(l.rec)})
		}
	default:
		p.Integrity = "unreadable"
		p.Problems = append(p.Problems, "the first line is not a learning_history_export_v1 header or a speaking_attempt_export_v1 line")
		return p, nil
	}
	current, _, err := s.records(ctx, HistoryExportOptions{Transcripts: true, Notes: true, Entries: true, EntryTexts: true, Vocabulary: true,
		SavedPhrases: true, PhraseTexts: true, StarterDays: true})
	if err != nil {
		return nil, err
	}
	byKey := map[string]HistoryRecord{}
	for _, r := range current {
		byKey[r.str("key")] = r
	}
	missing := map[string]bool{}
	uncompared := map[string]bool{}
	firstLine := map[string]int{} // the line on which each key first appears
	for _, l := range records {
		kind, key := l.rec.str("kind"), l.rec.str("key")
		if kind == "" || key == "" {
			p.Problems = append(p.Problems, fmt.Sprintf("line %d has no kind or key", l.n))
			continue
		}
		p.Counts[kind]++
		// A repeat is reported only: the integrity verdict is already decided and
		// the line is compared like any other.
		if m, seen := firstLine[key]; seen {
			p.Problems = append(p.Problems, fmt.Sprintf("line %d repeats the key of line %d", l.n, m))
		} else {
			firstLine[key] = l.n
		}
		if _, known := comparedFields[kind]; !known {
			uncompared[kind] = true
		}
		for _, f := range comparedFields[kind] {
			if _, ok := l.rec[f]; !ok && !strings.HasSuffix(f, "text") && !optionalTexts[f] {
				missing[kind+"."+f] = true
			}
		}
		row := HistoryPreviewRow{Line: l.n, Kind: kind, Key: key}
		stored, ok := byKey[key]
		switch {
		case p.Integrity == "truncated" || p.Integrity == "corrupted":
			row.Status, p.Untrusted = PreviewUntrusted, p.Untrusted+1
			row.Resolution = "not compared: the file failed its integrity check, so its lines cannot be trusted; export again from the source"
		case !ok:
			row.Status, row.Resolution, p.New = PreviewNew, "not on this server; an import would add it (there is no import yet: nothing is written)", p.New+1
		default:
			if fields := diff(kind, l.rec, stored); len(fields) > 0 {
				row.Status, row.Fields, p.Conflicts = PreviewConflict, fields, p.Conflicts+1
				row.Resolution = "keep the stored record: stored records are append-only and are never overwritten; the file's version would be skipped"
			} else {
				row.Status, row.Resolution, p.Same = PreviewSame, "already stored; nothing to do", p.Same+1
			}
		}
		p.Rows = append(p.Rows, row)
	}
	fields := make([]string, 0, len(missing))
	for k := range missing {
		fields = append(fields, k)
	}
	sort.Strings(fields)
	p.Missing = append(p.Missing, fields...)
	for k := range uncompared {
		p.UncomparedKinds = append(p.UncomparedKinds, k)
	}
	sort.Strings(p.UncomparedKinds)
	return p, nil
}

// headerCountProblems compares the header's `counts` object, when it has one,
// with the record lines: one problem for each kind this reader compares whose
// count (0 when missing) is not the number of its lines. Other kinds are
// ignored.
func headerCountProblems(header HistoryRecord, records []HistoryRecord) []string {
	counts, ok := header["counts"].(map[string]any)
	if !ok {
		return nil
	}
	held := map[string]int{}
	for _, r := range records {
		held[r.str("kind")]++
	}
	kinds := make([]string, 0, len(comparedFields))
	for k := range comparedFields {
		kinds = append(kinds, k)
	}
	sort.Strings(kinds)
	var out []string
	for _, k := range kinds {
		said, present := counts[k]
		if !present {
			said = float64(0)
		}
		if n, ok := said.(float64); ok && n == float64(held[k]) {
			continue
		}
		b, _ := json.Marshal(said)
		out = append(out, fmt.Sprintf("the header counts %s %s record(s); the file holds %d", b, k, held[k]))
	}
	return out
}

// includedCovers says, for each of the header's `included` flags, whether a
// record line holds something that flag covers.
var includedCovers = []struct {
	flag  string
	holds func(HistoryRecord) bool
}{
	{"transcripts", func(r HistoryRecord) bool {
		versions, _ := r["transcripts"].([]any)
		for _, v := range versions {
			if m, ok := v.(map[string]any); ok && hasAny(m, "text") {
				return true
			}
		}
		return false
	}},
	{"notes", func(r HistoryRecord) bool {
		switch r.str("kind") {
		case "writing_draft":
			return hasAny(r, "text")
		case "notebook_record":
			return hasAny(r, "original_input", "original_context", "attempt")
		}
		return false
	}},
	{"entry_texts", func(r HistoryRecord) bool {
		return r.str("kind") == "entry" && hasAny(r, "original_input", "original_context")
	}},
	{"entries", func(r HistoryRecord) bool { return r.str("kind") == "entry" }},
	{"vocabulary", func(r HistoryRecord) bool { return r.str("kind") == "vocabulary_term" }},
	{"phrase_texts", func(r HistoryRecord) bool {
		return r.str("kind") == "saved_phrase" && hasAny(r, "phrase", "sentence")
	}},
	{"saved_phrases", func(r HistoryRecord) bool { return r.str("kind") == "saved_phrase" }},
	{"starter_days", func(r HistoryRecord) bool { return r.str("kind") == "starter_day" }},
}

func hasAny(m map[string]any, fields ...string) bool {
	for _, f := range fields {
		if _, ok := m[f]; ok {
			return true
		}
	}
	return false
}

// includedContradictions names each flag the header says is false although the
// file holds what it covers. A flag that is absent is not checked. A problem
// names the flag only, never a text.
func includedContradictions(included map[string]any, records []HistoryRecord) []string {
	var out []string
	for _, c := range includedCovers {
		if included[c.flag] != false {
			continue
		}
		for _, r := range records {
			if c.holds(r) {
				out = append(out, fmt.Sprintf("the header says included.%s is false, but the file holds what it covers: the file was changed after export", c.flag))
				break
			}
		}
	}
	return out
}

func toFloat(v any) float64 { f, _ := v.(float64); return f }

// olderSpeakingRecord maps one speaking_attempt_export_v1 line onto a
// speaking_take record. Fields the older format lacks stay absent.
func olderSpeakingRecord(in HistoryRecord) HistoryRecord {
	ex, _ := in["exercise"].(map[string]any)
	take, _ := in["take"].(map[string]any)
	out := HistoryRecord{"kind": "speaking_take"}
	if ex == nil || take == nil {
		return out
	}
	out["key"] = fmt.Sprintf("speaking:prompt:%v:take:%v", ex["prompt_id"], take["number"])
	out["number"], out["audio_source"] = take["number"], take["audio_source"]
	if v, ok := take["audio_sha256"]; ok && v != nil {
		out["audio_sha256"] = v
	}
	if trs, ok := in["transcripts"].([]any); ok {
		versions := []map[string]any{}
		for _, t := range trs {
			m, _ := t.(map[string]any)
			v := map[string]any{"version": m["version"], "origin": m["origin"], "word_count": m["word_count"], "created_at": m["created_at"]}
			if txt, ok := m["text"]; ok {
				v["text"] = txt
			}
			versions = append(versions, v)
		}
		out["transcripts"] = versions
	}
	return out
}
