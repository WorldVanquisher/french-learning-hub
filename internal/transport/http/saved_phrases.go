package http

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"

	"french-learning-app/internal/domain"
)

// Saved phrases (private workbench; never on the public demo allowlist):
//
//	GET    /saved-phrases       the phrases saved now (saved_phrases_v1), newest first
//	POST   /saved-phrases       {"phrase","sentence","source_kind","source_id","position"}: save a selection
//	DELETE /saved-phrases/{id}  remove it from the list (history kept)
//
// A saved phrase is the learner's own selection, never a Concept. Saving the
// same phrase in the same sentence again is 200 with changed false. Errors: 400
// bad input, 404 unknown id on DELETE, 410 on POST when the passage or transcript
// named by source_id no longer exists (a starter course removed while its page
// stayed open), 503 when not wired.

// SavedPhraseService is the transport's view of application.SavedPhraseService.
type SavedPhraseService interface {
	Save(ctx context.Context, phrase, sentence, sourceKind string, sourceID int64, position string) (domain.SavedPhrase, bool, error)
	Remove(ctx context.Context, id int64) (domain.SavedPhrase, bool, error)
	List(ctx context.Context) ([]domain.SavedPhrase, error)
}

// WithSavedPhrases enables the private /saved-phrases routes (503 without it).
func WithSavedPhrases(service SavedPhraseService) HandlerOption {
	return func(handler *Handler) { handler.savedPhrases = service }
}

func (h *Handler) registerSavedPhraseRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /saved-phrases", h.handleListSavedPhrases)
	mux.HandleFunc("POST /saved-phrases", h.handleSaveSavedPhrase)
	mux.HandleFunc("DELETE /saved-phrases/{id}", h.handleRemoveSavedPhrase)
}

type savedPhraseJSON struct {
	ID             int64  `json:"id"`
	Phrase         string `json:"phrase"`
	Sentence       string `json:"sentence"`
	SourceKind     string `json:"source_kind"`
	SourceID       int64  `json:"source_id"`
	SourcePosition string `json:"source_position"`
	SourceLessonID *int64 `json:"source_lesson_id"` // reading lesson / listening material; null when gone
	SourceVersion  *int64 `json:"source_version"`   // passage / transcript version in that lesson; null when gone
	Saved          bool   `json:"saved"`
	SavedAt        string `json:"saved_at"`
	ChangedAt      string `json:"changed_at"`
}

func toSavedPhrase(p domain.SavedPhrase) savedPhraseJSON {
	var lesson, version *int64
	if p.SourceLessonID > 0 {
		lesson = &p.SourceLessonID
	}
	if p.SourceVersion > 0 {
		version = &p.SourceVersion
	}
	return savedPhraseJSON{SourceLessonID: lesson, SourceVersion: version, ID: p.ID, Phrase: p.Phrase, Sentence: p.Sentence, SourceKind: p.SourceKind, SourceID: p.SourceID,
		SourcePosition: p.SourcePosition, Saved: p.Saved, SavedAt: ts(p.CreatedAt), ChangedAt: ts(p.ChangedAt)}
}

func (h *Handler) savedPhrasesUnavailable(w http.ResponseWriter) bool {
	if h.savedPhrases == nil {
		writeError(w, http.StatusServiceUnavailable, "saved phrases are not available on this server")
		return true
	}
	return false
}

func writeSavedPhraseError(w http.ResponseWriter, err error, action string) {
	switch {
	case errors.Is(err, domain.ErrSavedPhraseSourceGone):
		writeError(w, http.StatusGone, "the text this was selected in no longer exists (it may have been removed with the starter course): reload the page to see the current texts")
	case errors.Is(err, domain.ErrNotFound):
		writeError(w, http.StatusNotFound, "not found: no such saved phrase")
	case errors.Is(err, domain.ErrValidation):
		writeError(w, http.StatusBadRequest, err.Error())
	default:
		writeError(w, http.StatusInternalServerError, "could not "+action)
	}
}

func (h *Handler) handleListSavedPhrases(w http.ResponseWriter, r *http.Request) {
	if h.savedPhrasesUnavailable(w) {
		return
	}
	list, err := h.savedPhrases.List(r.Context())
	if err != nil {
		writeSavedPhraseError(w, err, "read the saved phrases")
		return
	}
	items := make([]savedPhraseJSON, 0, len(list))
	for _, p := range list {
		items = append(items, toSavedPhrase(p))
	}
	writeJSON(w, http.StatusOK, map[string]any{"schema_version": domain.SavedPhraseVersion, "rule": domain.SavedPhraseKeyRule,
		"saved": len(items), "items": items})
}

func (h *Handler) handleSaveSavedPhrase(w http.ResponseWriter, r *http.Request) {
	if h.savedPhrasesUnavailable(w) {
		return
	}
	var body struct {
		Phrase     string `json:"phrase"`
		Sentence   string `json:"sentence"`
		SourceKind string `json:"source_kind"`
		SourceID   int64  `json:"source_id"`
		Position   string `json:"position"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, `the body must be {"phrase","sentence","source_kind","source_id","position"}`)
		return
	}
	p, changed, err := h.savedPhrases.Save(r.Context(), body.Phrase, body.Sentence, body.SourceKind, body.SourceID, body.Position)
	if err != nil {
		writeSavedPhraseError(w, err, "save the phrase")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"item": toSavedPhrase(p), "changed": changed})
}

func (h *Handler) handleRemoveSavedPhrase(w http.ResponseWriter, r *http.Request) {
	if h.savedPhrasesUnavailable(w) {
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "invalid saved phrase id")
		return
	}
	p, changed, err := h.savedPhrases.Remove(r.Context(), id)
	if err != nil {
		writeSavedPhraseError(w, err, "remove the phrase")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": id, "saved": p.Saved, "changed": changed})
}
