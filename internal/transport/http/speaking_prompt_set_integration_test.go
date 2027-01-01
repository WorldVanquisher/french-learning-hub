package http_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"

	"french-learning-app/internal/domain"
	"french-learning-app/internal/speaking"
)

// F38C-003: every prompt of the embedded set, the machine-written ones
// included, can be listed, started, given a take and a confirmed transcript,
// and reads back the same after a restart. The list and the exercise view say
// which prompts are machine-written and unreviewed and carry their briefs.
func TestSpeaking_EveryEmbeddedPromptCanBeStartedRecordedAndSaved(t *testing.T) {
	set := speakingPromptSet(t)
	f := newSpeakingFixture(t, false, 0)
	_, list := doJSON(t, http.MethodGet, f.srv.URL+"/speaking/prompts", "")
	rows := list["prompts"].([]any)
	if len(rows) != len(set.Prompts) || len(rows) < 18 {
		t.Fatalf("listed %d of %d prompts", len(rows), len(set.Prompts))
	}
	machineWritten := 0
	exercises := map[string]int64{}
	for i, p := range set.Prompts {
		row := rows[i]
		if path(row, "id") != p.ID || path(row, "style_level") != p.StyleLevel {
			t.Fatalf("row %d = %v, want %s", i, row, p.ID)
		}
		if p.Authorship == domain.SpeakingPromptMachineUnreviewed {
			machineWritten++
			if path(row, "authorship") != "machine_unreviewed" || path(row, "brief_en") != p.BriefEN || path(row, "brief_zh") != p.BriefZH {
				t.Fatalf("%s: machine-written row = %v", p.ID, row)
			}
		} else if path(row, "authorship") != "authored" || path(row, "brief_en") != nil || path(row, "brief_zh") != nil {
			t.Fatalf("%s: authored row = %v", p.ID, row)
		}

		status, view := doJSON(t, http.MethodPost, f.srv.URL+"/speaking/prompts/"+p.ID, "")
		if status != http.StatusCreated || path(view, "exercise", "prompt_id") != p.ID || path(view, "exercise", "pack_status") != "current" ||
			path(view, "exercise", "content_fingerprint") != p.Fingerprint() || path(view, "authorship") != p.AuthorshipLabel() ||
			path(view, "example_transcript") != p.ExampleTranscript {
			t.Fatalf("%s: start = %d %v", p.ID, status, view)
		}
		ex := int64(path(view, "exercise", "id").(float64))
		exercises[p.ID] = ex
		take, _ := f.recordTake(t, ex, synthAudio(p.ID, 4_000))
		raw, _ := json.Marshal(map[string]any{"text": p.ExampleTranscript})
		status, saved := doJSON(t, http.MethodPost, fmt.Sprintf("%s/speaking/takes/%d/transcripts", f.srv.URL, take), string(raw))
		if status != http.StatusCreated || transcriptID(saved, take, 1) == 0 {
			t.Fatalf("%s: save transcript = %d %v", p.ID, status, saved)
		}
	}
	if machineWritten < 12 {
		t.Fatalf("machine-written prompts = %d", machineWritten)
	}

	f.open(t, false, 0) // a restart over the same database
	for _, p := range set.Prompts {
		view := f.view(t, exercises[p.ID])
		scripts := view["transcripts"].([]any)
		if len(view["takes"].([]any)) != 1 || len(scripts) != 1 || path(scripts[0], "text") != p.ExampleTranscript ||
			path(view, "exercise", "title") != p.Title || path(view, "authorship") != p.AuthorshipLabel() {
			t.Fatalf("%s after restart: %v", p.ID, view)
		}
		if p.Authorship == domain.SpeakingPromptMachineUnreviewed && (path(view, "brief_en") != p.BriefEN || path(view, "brief_zh") != p.BriefZH) {
			t.Fatalf("%s: briefs = %v / %v", p.ID, path(view, "brief_en"), path(view, "brief_zh"))
		}
	}
	_, practice := doJSON(t, http.MethodGet, f.srv.URL+"/speaking/practice", "")
	if path(practice, "summary", "started") != float64(len(set.Prompts)) {
		t.Fatalf("practice summary = %v", path(practice, "summary"))
	}
}

// speakingPromptSet is the embedded set, parsed.
func speakingPromptSet(t *testing.T) domain.SpeakingPromptSet {
	t.Helper()
	set, err := domain.ParseSpeakingPrompts(speaking.ExamplePrompts())
	if err != nil {
		t.Fatal(err)
	}
	return set
}

// A brief describes the set's current wording: once the exercise's stored
// wording differs from the set (pack_status changed) the view keeps the
// machine-written label but returns no brief.
func TestSpeaking_ChangedMachineWrittenExerciseKeepsLabelWithoutBrief(t *testing.T) {
	f := newSpeakingFixture(t, false, 0)
	status, view := doJSON(t, http.MethodPost, f.srv.URL+"/speaking/prompts/sp-voisin-colis", "")
	if status != http.StatusCreated || path(view, "brief_en") == nil {
		t.Fatalf("start = %d %v", status, view)
	}
	ex := int64(path(view, "exercise", "id").(float64))
	if _, err := f.db.Exec(`UPDATE speaking_exercises SET requirements = '["Saluez M. Girard."]' WHERE id = ?`, ex); err != nil {
		t.Fatal(err)
	}
	v := f.view(t, ex)
	if path(v, "exercise", "pack_status") != domain.SpeakingPackChanged || path(v, "authorship") != domain.SpeakingPromptMachineUnreviewed ||
		path(v, "brief_en") != nil || path(v, "brief_zh") != nil || path(v, "current_prompt") == nil {
		t.Fatalf("changed view: pack %v authorship %v briefs %v / %v", path(v, "exercise", "pack_status"), path(v, "authorship"), path(v, "brief_en"), path(v, "brief_zh"))
	}
}
