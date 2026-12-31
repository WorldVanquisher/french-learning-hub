package http

import (
	"context"
	"net/http"
	"time"

	"french-learning-app/internal/application"
)

// GET /reading/lessons/{id}/asked-marks (F38A, private workbench; never on the
// public demo allowlist): the structures the learner asked about, marked in the
// lesson's latest passage (reading_asked_marks_v1). Read-only and derived on
// each read: nothing is stored, no provider is called and no exercise is read.
// The answer holds the learner's own questions: Cache-Control no-store.
// Errors: 400 bad id, 404 no lesson, 500, 503 when Reading or the Knowledge
// Library is not wired.

// askedStructureLister is the part of application.KnowledgeLibraryService the
// route needs. It is asked of the wired library, so a library without it (a
// test fake) leaves the route answering 503.
type askedStructureLister interface {
	AskedStructures(ctx context.Context) ([]application.AskedStructure, error)
}

type askedQuestionJSON struct {
	EntryID         int64  `json:"entry_id"`
	UnitID          int64  `json:"unit_id"`
	UnitCanonical   string `json:"unit_canonical"`
	OriginalInput   string `json:"original_input"`
	OriginalContext string `json:"original_context"`
	CreatedAt       string `json:"created_at"`
}

type askedConceptJSON struct {
	ConceptID         int64               `json:"concept_id"`
	Target            string              `json:"target"`
	PedagogicalIntent string              `json:"pedagogical_intent"`
	Scope             string              `json:"scope"`
	QuestionCount     int                 `json:"question_count"`
	Questions         []askedQuestionJSON `json:"questions"`
}

type askedMarkJSON struct {
	Segment    string  `json:"segment"`
	Start      int     `json:"start"`
	End        int     `json:"end"`
	Text       string  `json:"text"`
	ConceptIDs []int64 `json:"concept_ids"`
}

type readingAskedMarksJSON struct {
	SchemaVersion  string             `json:"schema_version"`
	LessonID       int64              `json:"lesson_id"`
	PassageID      int64              `json:"passage_id"`
	PassageVersion int                `json:"passage_version"`
	TermsUsed      int                `json:"terms_used"`
	TermsTotal     int                `json:"terms_total"`
	Marks          []askedMarkJSON    `json:"marks"`
	Concepts       []askedConceptJSON `json:"concepts"`
}

func (h *Handler) handleReadingAskedMarks(w http.ResponseWriter, r *http.Request) {
	if h.readingUnavailable(w) {
		return
	}
	lister, ok := h.library.(askedStructureLister)
	if !ok || h.library == nil {
		writeError(w, http.StatusServiceUnavailable, "asked-structure marks are not available on this server")
		return
	}
	id, ok := parseID(w, r)
	if !ok {
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	v, err := h.reading.GetLesson(r.Context(), id)
	if err != nil {
		writeReadingError(w, err, "read the reading lesson")
		return
	}
	structures, err := lister.AskedStructures(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not read the structures asked about")
		return
	}
	report := application.MarkAskedStructures(v.Passage.Segments, structures)
	out := readingAskedMarksJSON{
		SchemaVersion: application.ReadingAskedMarksSchemaVersion, LessonID: v.Lesson.ID,
		PassageID: v.Passage.ID, PassageVersion: v.Passage.Version,
		TermsUsed: report.TermsUsed, TermsTotal: report.TermsTotal,
		Marks: make([]askedMarkJSON, 0, len(report.Marks)), Concepts: make([]askedConceptJSON, 0, len(report.Concepts)),
	}
	for _, m := range report.Marks {
		out.Marks = append(out.Marks, askedMarkJSON{Segment: m.Segment, Start: m.Start, End: m.End, Text: m.Text, ConceptIDs: m.ConceptIDs})
	}
	for _, c := range report.Concepts {
		cj := askedConceptJSON{
			ConceptID: c.Concept.ID, Target: c.Concept.Target, PedagogicalIntent: c.Concept.PedagogicalIntent, Scope: c.Concept.Scope,
			QuestionCount: report.Questions[c.Concept.ID], Questions: make([]askedQuestionJSON, 0, len(c.Questions)),
		}
		for _, q := range c.Questions {
			cj.Questions = append(cj.Questions, askedQuestionJSON{
				EntryID: q.EntryID, UnitID: q.UnitID, UnitCanonical: q.UnitCanonical,
				OriginalInput: q.OriginalInput, OriginalContext: q.OriginalContext, CreatedAt: q.CreatedAt.Format(time.RFC3339Nano),
			})
		}
		out.Concepts = append(out.Concepts, cj)
	}
	writeJSON(w, http.StatusOK, out)
}
