package http

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"french-learning-app/internal/domain"
)

// Content error reports (private workbench; never on the public demo allowlist):
//
//	POST /content-error-reports         store a report; 201 new, 200 the same report_id again
//	GET  /content-error-reports         the learner's reports, newest first
//	GET  /content-error-reports/export  the same list as a JSON download (content_error_reports_v1)
//
// Errors: 400 invalid input, 409 report_id reused with other content, 503 when not wired. A report
// only records what the learner wrote; it changes no lesson, answer, score, notebook or Concept.

// ContentErrorReportService is the transport's view of application.ContentErrorReportService.
type ContentErrorReportService interface {
	Create(ctx context.Context, in domain.ContentErrorReport) (domain.ContentErrorReport, bool, error)
	List(ctx context.Context) ([]domain.ContentErrorReport, error)
}

// WithContentErrorReports enables the /content-error-reports routes. Without it they answer 503.
func WithContentErrorReports(service ContentErrorReportService) HandlerOption {
	return func(handler *Handler) { handler.contentErrorReports = service }
}

const contentErrorReportsVersion = "content_error_reports_v1"

func (h *Handler) registerContentErrorReportRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /content-error-reports", h.handleCreateContentErrorReport)
	mux.HandleFunc("GET /content-error-reports", h.handleListContentErrorReports)
	mux.HandleFunc("GET /content-error-reports/export", h.handleExportContentErrorReports)
}

type contentErrorReportJSON struct {
	ID        int64  `json:"id"`
	ReportID  string `json:"report_id"`
	Kind      string `json:"kind"`
	ContentID string `json:"content_id"`
	Title     string `json:"title"`
	Location  string `json:"location"`
	Category  string `json:"category"`
	Note      string `json:"note"`
	Excerpt   string `json:"excerpt"`
	CreatedAt string `json:"created_at"`
}

func toContentErrorReport(r domain.ContentErrorReport) contentErrorReportJSON {
	return contentErrorReportJSON{ID: r.ID, ReportID: r.ReportID, Kind: r.Kind, ContentID: r.ContentID, Title: r.Title,
		Location: r.Location, Category: r.Category, Note: r.Note, Excerpt: r.Excerpt, CreatedAt: ts(r.CreatedAt)}
}

func (h *Handler) contentErrorReportsUnavailable(w http.ResponseWriter) bool {
	if h.contentErrorReports == nil {
		writeError(w, http.StatusServiceUnavailable, "content error reports are not available on this server")
		return true
	}
	return false
}

func (h *Handler) handleCreateContentErrorReport(w http.ResponseWriter, r *http.Request) {
	if h.contentErrorReportsUnavailable(w) {
		return
	}
	var body struct {
		ReportID  string `json:"report_id"`
		Kind      string `json:"kind"`
		ContentID string `json:"content_id"`
		Title     string `json:"title"`
		Location  string `json:"location"`
		Category  string `json:"category"`
		Note      string `json:"note"`
		Excerpt   string `json:"excerpt"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16384))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "the body must be a JSON content error report")
		return
	}
	rep, created, err := h.contentErrorReports.Create(r.Context(), domain.ContentErrorReport{ReportID: body.ReportID, Kind: body.Kind,
		ContentID: body.ContentID, Title: body.Title, Location: body.Location, Category: body.Category, Note: body.Note, Excerpt: body.Excerpt})
	switch {
	case errors.Is(err, domain.ErrValidation):
		writeError(w, http.StatusBadRequest, err.Error())
		return
	case errors.Is(err, domain.ErrConflict):
		writeError(w, http.StatusConflict, "this report_id was already used for a different report")
		return
	case err != nil:
		writeError(w, http.StatusInternalServerError, "could not save the report")
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	writeJSON(w, status, map[string]any{"report": toContentErrorReport(rep), "created": created})
}

func (h *Handler) listContentErrorReports(w http.ResponseWriter, r *http.Request) ([]contentErrorReportJSON, bool) {
	if h.contentErrorReportsUnavailable(w) {
		return nil, false
	}
	reports, err := h.contentErrorReports.List(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not read the reports")
		return nil, false
	}
	out := make([]contentErrorReportJSON, 0, len(reports))
	for _, rep := range reports {
		out = append(out, toContentErrorReport(rep))
	}
	return out, true
}

func (h *Handler) handleListContentErrorReports(w http.ResponseWriter, r *http.Request) {
	if out, ok := h.listContentErrorReports(w, r); ok {
		writeJSON(w, http.StatusOK, map[string]any{"schema_version": contentErrorReportsVersion, "count": len(out), "reports": out})
	}
}

func (h *Handler) handleExportContentErrorReports(w http.ResponseWriter, r *http.Request) {
	out, ok := h.listContentErrorReports(w, r)
	if !ok {
		return
	}
	w.Header().Set("Content-Disposition", `attachment; filename="content-error-reports.json"`)
	writeJSON(w, http.StatusOK, map[string]any{"schema_version": contentErrorReportsVersion, "count": len(out), "reports": out})
}
