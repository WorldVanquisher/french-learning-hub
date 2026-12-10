package http

import (
	"context"
	"errors"
	"net/http"
	"time"

	"french-learning-app/internal/application"
)

// Prior questions (FLH-158, private workbench; never on the public demo
// allowlist):
//
//	GET /prior-questions?q=   the earlier records closest to q (prior_questions_v1)
//
// Read-only: nothing is recorded, the query included, and no provider is
// called. The query is learner text, so it is never logged (LogFailedRequests
// writes the route pattern only). Errors: 400 bad q, 500, 503 when not wired.

// PriorQuestionService is the transport's view of
// application.PriorQuestionService.
type PriorQuestionService interface {
	Find(ctx context.Context, text string) (*application.PriorQuestionReport, error)
}

// WithPriorQuestions enables the private GET /prior-questions route. Without it
// the route answers 503.
func WithPriorQuestions(service PriorQuestionService) HandlerOption {
	return func(handler *Handler) { handler.priorQuestions = service }
}

func (h *Handler) registerPriorQuestionRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /prior-questions", h.handlePriorQuestions)
}

type priorConceptResponse struct {
	ConceptID         int64  `json:"concept_id"`
	Target            string `json:"target"`
	PedagogicalIntent string `json:"pedagogical_intent"`
	Scope             string `json:"scope"`
	State             string `json:"state"`
	UnitID            int64  `json:"unit_id"`
	UnitCanonical     string `json:"unit_canonical"`
}

type priorInterpretationResponse struct {
	Analysis  analysisResponse          `json:"analysis"`
	Effective effectiveAnalysisResponse `json:"effective"`
}

type priorQuestionResponse struct {
	EntryID         int64    `json:"entry_id"`
	CreatedAt       string   `json:"created_at"`
	OriginalInput   string   `json:"original_input"`
	OriginalContext string   `json:"original_context"`
	MatchedTerms    []string `json:"matched_terms"`
	// Interpretation is null for an unanalyzed record.
	Interpretation *priorInterpretationResponse `json:"interpretation"`
	Concepts       []priorConceptResponse       `json:"concepts"`
}

type priorQuestionsResponse struct {
	SchemaVersion  string                  `json:"schema_version"`
	Query          string                  `json:"query"`
	Terms          []string                `json:"terms"`
	TermsTruncated bool                    `json:"terms_truncated"`
	Limit          int                     `json:"limit"`
	TotalMatches   int                     `json:"total_matches"`
	Truncated      bool                    `json:"truncated"`
	Results        []priorQuestionResponse `json:"results"`
}

func (h *Handler) handlePriorQuestions(w http.ResponseWriter, r *http.Request) {
	if h.priorQuestions == nil {
		writeError(w, http.StatusServiceUnavailable, "earlier-question lookup is not configured")
		return
	}
	// Learner text: keep the answer out of shared and disk caches.
	w.Header().Set("Cache-Control", "no-store")
	report, err := h.priorQuestions.Find(r.Context(), r.URL.Query().Get("q"))
	if errors.Is(err, application.ErrPriorQuestionQuery) {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not look for earlier questions")
		return
	}
	resp := priorQuestionsResponse{
		SchemaVersion: application.PriorQuestionsSchemaVersion, Query: report.Query, Terms: report.Terms,
		TermsTruncated: report.TermsTruncated, Limit: application.PriorQuestionsMaxResults,
		TotalMatches: report.TotalMatches, Truncated: report.Truncated,
		Results: make([]priorQuestionResponse, 0, len(report.Results)),
	}
	for _, q := range report.Results {
		out := priorQuestionResponse{
			EntryID: q.Entry.ID, CreatedAt: q.Entry.CreatedAt.Format(time.RFC3339Nano),
			OriginalInput: q.Entry.OriginalInput, OriginalContext: q.Entry.OriginalContext,
			MatchedTerms: q.MatchedTerms, Concepts: make([]priorConceptResponse, 0, len(q.Concepts)),
		}
		if q.Analysis != nil && q.Effective != nil {
			out.Interpretation = &priorInterpretationResponse{Analysis: toAnalysisResponse(q.Analysis), Effective: toEffectiveResponse(*q.Effective)}
		}
		for _, c := range q.Concepts {
			out.Concepts = append(out.Concepts, priorConceptResponse{
				ConceptID: c.Concept.ID, Target: c.Concept.Target, PedagogicalIntent: c.Concept.PedagogicalIntent,
				Scope: c.Concept.Scope, State: string(c.Concept.State), UnitID: c.UnitID, UnitCanonical: c.UnitCanonical,
			})
		}
		resp.Results = append(resp.Results, out)
	}
	writeJSON(w, http.StatusOK, resp)
}
