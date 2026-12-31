package application

import (
	"bytes"
	"context"
	"strings"
	"testing"
	"time"

	"french-learning-app/internal/domain"
)

// learning_history_export_v1 revision 3 (FLHR37 F37D-002…004): `saved_phrase`
// records (the words saved straight from a text, migration 026; removed ones
// are not listed) and `starter_day` records (the starter course days done, by
// the rule of GET /starter-course). Each section only on request, the phrase
// and its sentence a further request, like the entries and their texts.

const (
	f37Phrase   = "rendez-vous"
	f37Sentence = "SENTINEL-SENTENCE On a pris un rendez-vous pour jeudi."
)

var f37T0 = time.Date(2026, 12, 20, 8, 30, 0, 0, time.UTC)

type fakePhrases struct{ items []domain.SavedPhrase }

func (f fakePhrases) List(context.Context) ([]domain.SavedPhrase, error) { return f.items, nil }

type fakeStarter struct{ ov *StarterOverview }

func (f fakeStarter) Overview(context.Context) (*StarterOverview, error) { return f.ov, nil }

func f37Phrases() fakePhrases {
	return fakePhrases{items: []domain.SavedPhrase{
		// newest first, as the repository lists them
		{ID: 9, Phrase: "écouter", Sentence: "Il faut écouter la radio.", SourceKind: domain.SavedPhraseFromListening, SourceID: 40, SourcePosition: "3",
			SourceLessonID: 12, SourceVersion: 1, CreatedAt: f37T0.Add(time.Hour), Saved: true, ChangedAt: f37T0.Add(time.Hour)},
		// Removed: a lister that returned it anyway must not get it exported.
		{ID: 6, Phrase: "SENTINEL-REMOVED", Sentence: "SENTINEL-REMOVED x.", SourceKind: domain.SavedPhraseFromReading, SourceID: 3, SourcePosition: "p3",
			SourceLessonID: 7, SourceVersion: 2, CreatedAt: f37T0.Add(30 * time.Minute), Saved: false, ChangedAt: f37T0.Add(40 * time.Minute)},
		{ID: 4, Phrase: f37Phrase, Sentence: f37Sentence, SourceKind: domain.SavedPhraseFromReading, SourceID: 3, SourcePosition: "p2",
			SourceLessonID: 7, SourceVersion: 2, CreatedAt: f37T0, Saved: true, ChangedAt: f37T0.Add(2 * time.Hour)},
	}}
}

func f37Starter() fakeStarter {
	at := f37T0.Add(30 * time.Minute)
	seven, twelve := int64(7), int64(12)
	return fakeStarter{ov: &StarterOverview{Pack: domain.StarterCourseID, Days: []StarterDay{
		{Day: 1, Level: "A1", ReadingLessonID: &seven, ReadingActivity: &at, Done: true},
		{Day: 2, Level: "A1", ListeningMaterialID: &twelve},
		{Day: 3, Level: "A2", WritingActivity: &at, Done: true},
	}}}
}

func f37Service() *HistoryExportService {
	return NewHistoryExportService(nil, nil, nil, newArchive(), nil).WithSavedPhrases(f37Phrases()).WithStarterCourse(f37Starter())
}

func TestHistoryExportR3_SectionsOnlyOnRequest(t *testing.T) {
	svc := f37Service()
	x := exportWith(t, svc, HistoryExportOptions{})
	if x.Header["revision"] != 3 || HistoryExportRevision != 3 {
		t.Fatalf("revision: %v", x.Header["revision"])
	}
	inc := x.Header["included"].(map[string]any)
	if inc["saved_phrases"] != false || inc["phrase_texts"] != false || inc["starter_days"] != false {
		t.Fatalf("included: %v", inc)
	}
	if parts := x.Header["parts"].(map[string]any); parts["saved_phrases"] != true || parts["starter_days"] != true {
		t.Fatalf("parts: %v", parts)
	}
	if len(x.Records) != 0 || bytes.Contains(x.Body, []byte("rendez-vous")) || bytes.Contains(x.Body, []byte(`"kind":"starter_day"`)) {
		t.Fatalf("not asked, yet exported: %s", x.Body)
	}
	// phrase_texts alone selects nothing: texts travel only with their phrases.
	if x := exportWith(t, svc, HistoryExportOptions{PhraseTexts: true}); len(x.Records) != 0 || x.Header["included"].(map[string]any)["phrase_texts"] != false {
		t.Fatalf("phrase_texts alone: %s", x.Body)
	}
	// Without the readers the parts say so and nothing is added.
	plain := NewHistoryExportService(nil, nil, nil, newArchive(), nil)
	px := exportWith(t, plain, HistoryExportOptions{SavedPhrases: true, PhraseTexts: true, StarterDays: true})
	if pp := px.Header["parts"].(map[string]any); pp["saved_phrases"] != false || pp["starter_days"] != false || len(px.Records) != 0 {
		t.Fatalf("no readers: %v %s", pp, px.Body)
	}
}

func TestHistoryExportR3_SavedPhrasesSourceDateAndTexts(t *testing.T) {
	svc := f37Service()
	x := exportWith(t, svc, HistoryExportOptions{SavedPhrases: true})
	ps := byKind(x, "saved_phrase")
	if len(ps) != 2 || bytes.Contains(x.Body, []byte("saved_phrase:6")) {
		t.Fatalf("saved phrases: %v", ps)
	}
	// Ordered by key (the first save), so the older reading phrase comes first.
	p := ps[0]
	if p.str("key") != "saved_phrase:created:"+rfc(f37T0) || p.str("ref") != "saved_phrase:4" || p.str("saved_at") != rfc(f37T0) || p.str("state_since") != rfc(f37T0.Add(2*time.Hour)) {
		t.Fatalf("phrase record: %v", p)
	}
	src := p["source"].(map[string]any)
	if src["kind"] != "reading" || src["version"] != int64(2) || src["position"] != "p2" || src["starter_key"] != "flh_starter_course_v1/d01-reading" {
		t.Fatalf("source: %v", src)
	}
	if p.str("lesson_ref") != "reading:lesson:7" || p.str("text_ref") != "reading:passage:3" {
		t.Fatalf("refs: %v", p)
	}
	if ls := ps[1]["source"].(map[string]any); ls["kind"] != "listening" || ls["starter_key"] != "flh_starter_course_v1/d02-listening" || ps[1].str("lesson_ref") != "listening:material:12" || ps[1].str("text_ref") != "listening:transcript:40" {
		t.Fatalf("listening source: %v", ps[1])
	}
	// Texts omitted by default, counted as omitted.
	if _, ok := p["phrase"]; ok || p.str("phrase_state") != TextOmitted || p.str("sentence_state") != TextOmitted || bytes.Contains(x.Body, []byte("SENTINEL-SENTENCE")) {
		t.Fatalf("texts not asked: %v", p)
	}
	if om := x.Header["omitted_texts"].(map[string]int); om["phrase"] != 2 || om["sentence"] != 2 {
		t.Fatalf("omitted: %v", om)
	}
	if !strings.Contains(HistoryText(x), "[phrase omitted]") || strings.Contains(HistoryText(x), f37Sentence) {
		t.Fatalf("text copy:\n%s", HistoryText(x))
	}
	// With phrase_texts both texts are included, in the NDJSON and the text copy.
	xt := exportWith(t, svc, HistoryExportOptions{SavedPhrases: true, PhraseTexts: true})
	pt := byKind(xt, "saved_phrase")[0]
	if pt.str("phrase") != f37Phrase || pt.str("sentence") != f37Sentence || pt.str("phrase_state") != TextIncluded {
		t.Fatalf("texts asked: %v", pt)
	}
	if !strings.Contains(HistoryText(xt), f37Sentence) || xt.Header["included"].(map[string]any)["phrase_texts"] != true {
		t.Fatalf("text copy with texts:\n%s", HistoryText(xt))
	}
}

func TestHistoryExportR3_StarterDaysDoneOnly(t *testing.T) {
	x := exportWith(t, f37Service(), HistoryExportOptions{StarterDays: true})
	ds := byKind(x, "starter_day")
	if len(ds) != 2 {
		t.Fatalf("starter days (only days 1 and 3 are done): %v", ds)
	}
	d := ds[0]
	if d.str("key") != "starter:flh_starter_course_v1:day:01" || d["day"] != 1 || d["done"] != true || d.str("level") != "A1" {
		t.Fatalf("day 1: %v", d)
	}
	parts := d["parts"].(map[string]any)
	r := parts["reading"].(map[string]any)
	if r["key"] != "flh_starter_course_v1/d01-reading" || r["last_activity_at"] != rfc(f37T0.Add(30*time.Minute)) || parts["writing"].(map[string]any)["last_activity_at"] != nil {
		t.Fatalf("day 1 parts: %v", parts)
	}
	if ds[1]["day"] != 3 || x.Header["counts"].(map[string]int)["starter_day"] != 2 {
		t.Fatalf("day 3 / counts: %v %v", ds[1], x.Header["counts"])
	}
	if !strings.Contains(HistoryText(x), "Starter course · day 3 (A2) · done") {
		t.Fatalf("text copy:\n%s", HistoryText(x))
	}
}

func TestHistoryExportR3_PreviewRoundTripAndHeaderChecks(t *testing.T) {
	svc := f37Service()
	all := HistoryExportOptions{SavedPhrases: true, PhraseTexts: true, StarterDays: true}
	x := exportWith(t, svc, all)
	p, err := svc.PreviewImport(context.Background(), x.Body)
	if err != nil {
		t.Fatal(err)
	}
	if p.Integrity != "complete" || p.Revision != 3 || p.Same != 4 || p.New != 0 || p.Conflicts != 0 || len(p.UncomparedKinds) != 0 || len(p.Missing) != 0 {
		t.Fatalf("round trip: %+v", p)
	}
	// Without texts the phrases still compare as the same.
	xo := exportWith(t, svc, HistoryExportOptions{SavedPhrases: true, StarterDays: true})
	if p, _ := svc.PreviewImport(context.Background(), xo.Body); p.Same != 4 || len(p.Missing) != 0 {
		t.Fatalf("round trip without texts: %+v", p)
	}
	// A later day done on the server: the file's day differs (keep stored).
	newer := f37Service()
	later := f37T0.Add(5 * time.Hour)
	newer.starter.(fakeStarter).ov.Days[0].ListeningActivity = &later
	if p, _ := newer.PreviewImport(context.Background(), x.Body); p.Conflicts != 1 {
		t.Fatalf("changed day: %+v", p)
	}
	// The header is checked against the records for the new sections too.
	for _, flag := range []string{`"phrase_texts":true`, `"saved_phrases":true`, `"starter_days":true`} {
		edited := bytes.Replace(x.Body, []byte(flag), []byte(strings.Replace(flag, "true", "false", 1)), 1)
		if p, _ := svc.PreviewImport(context.Background(), edited); p.Integrity != "corrupted" {
			t.Fatalf("%s set false: %s %v", flag, p.Integrity, p.Problems)
		}
	}
	counted := bytes.Replace(x.Body, []byte(`"starter_day":2`), []byte(`"starter_day":3`), 1)
	if p, _ := svc.PreviewImport(context.Background(), counted); p.Integrity != "corrupted" {
		t.Fatalf("starter_day count edited: %s", p.Integrity)
	}
}
