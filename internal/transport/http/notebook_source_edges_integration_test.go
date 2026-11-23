package http_test

import (
	"fmt"
	"net/http"
	"strings"
	"sync"
	"testing"
)

// R6-WB-018: boundaries of the Mistake Notebook source check (learning_capture_v1
// source_ref) beyond TestNotebook_DuplicatesReplaysInvalidSourcesAndOldRecords.
func TestNotebook_SourceRefBoundaries(t *testing.T) {
	f := newNotebookFixture(t)
	before := countRows(t, f.db, "learning_entries")
	long := strings.Repeat("é", 1001)
	for name, r := range map[string]map[string]any{
		"item zero":                 ref("listening_item", f.ids["listeningExercise"], 0),
		"item negative":             ref("listening_item", f.ids["listeningExercise"], -1),
		"item above the bound (51)": ref("listening_item", f.ids["listeningExercise"], 51),
		"record id zero":            ref("reading_item", 0, 1),
		"record id negative":        ref("reading_item", -4, 1),
		"attempt on speaking":       {"type": "speaking_improvement", "record_id": f.ids["speakingFeedback"], "item": 1, "attempt": "ma réponse"},
		"attempt over 1000 runes":   {"type": "reading_item", "record_id": f.ids["readingExercise"], "item": 1, "attempt": long},
		"attempt with a control":    {"type": "reading_item", "record_id": f.ids["readingExercise"], "item": 1, "attempt": "a\u0007b"},
		"empty type":                ref("", f.ids["readingExercise"], 1),
	} {
		status, out := f.save(t, "edge-"+strings.NewReplacer(" ", "-", "(", "", ")", "").Replace(name), r, "x")
		if status != http.StatusUnprocessableEntity && status != http.StatusBadRequest {
			t.Errorf("%s: %d %v (want 422 or 400)", name, status, out)
		}
	}
	// Item 50 is the bound itself: refused only because that item does not exist (422), not by shape.
	if status, out := f.save(t, "edge-item-50", ref("listening_item", f.ids["listeningExercise"], 50), "x"); status != http.StatusUnprocessableEntity || strings.Contains(fmt.Sprint(out["error"]), "between 1 and") {
		t.Errorf("item 50: %d %v", status, out)
	}
	if got := countRows(t, f.db, "learning_entries"); got != before {
		t.Fatalf("a refused source stored a record: %d → %d", before, got)
	}
	// A blank attempt counts as none: the save succeeds without an attempt.
	blank := ref("reading_item", f.ids["readingExercise"], 1)
	blank["attempt"] = "  \r\n  "
	if status, out := f.save(t, "edge-blank-attempt", blank, "Point manqué"); status != http.StatusCreated {
		t.Fatalf("blank attempt: %d %v", status, out)
	}
}

// Two different captures of the same item at the same moment: exactly one
// record, the other is 409 source_already_saved naming it (the UNIQUE
// (type, record_id, item) holds under concurrency, not only sequentially).
func TestNotebook_ConcurrentSavesOfOneItemKeepOneRecord(t *testing.T) {
	f := newNotebookFixture(t)
	r := ref("listening_item", f.ids["listeningExercise"], 1)
	const n = 6
	var wg sync.WaitGroup
	statuses := make([]int, n)
	bodies := make([]map[string]any, n)
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			statuses[i], bodies[i] = f.save(t, fmt.Sprintf("edge-race-%d", i), r, fmt.Sprintf("texte %d", i))
		}(i)
	}
	wg.Wait()
	created, conflicts := 0, 0
	var entry any
	for i, s := range statuses {
		switch s {
		case http.StatusCreated:
			created++
			entry = bodies[i]["entry_id"]
		case http.StatusConflict:
			conflicts++
			if bodies[i]["code"] != "source_already_saved" {
				t.Errorf("conflict without source_already_saved: %v", bodies[i])
			}
		default:
			t.Errorf("unexpected status %d %v", s, bodies[i])
		}
	}
	if created != 1 || conflicts != n-1 {
		t.Fatalf("created %d, conflicts %d (statuses %v)", created, conflicts, statuses)
	}
	for i, s := range statuses {
		if s == http.StatusConflict && bodies[i]["entry_id"] != entry {
			t.Errorf("conflict names entry %v, want %v", bodies[i]["entry_id"], entry)
		}
	}
	if got := countRows(t, f.db, "learning_capture_sources"); got != 1 {
		t.Fatalf("source rows: %d", got)
	}
}

// The uniqueness is per (type, record, item): the same item number of another
// record, or another item of the same record, is a separate source.
func TestNotebook_SourceUniquenessIsPerTypeRecordAndItem(t *testing.T) {
	f := newNotebookFixture(t)
	for i, r := range []map[string]any{
		ref("writing_correction", f.ids["writingFeedback"], 1),
		ref("writing_correction", f.ids["writingFeedback"], 2),
		ref("speaking_improvement", f.ids["speakingFeedback"], 1),
		ref("speaking_improvement", f.ids["speakingFeedback"], 2),
	} {
		if status, out := f.save(t, fmt.Sprintf("edge-uniq-%d", i), r, fmt.Sprintf("point %d", i)); status != http.StatusCreated {
			t.Fatalf("%v: %d %v", r, status, out)
		}
	}
}
