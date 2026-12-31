package http

import (
	"context"
	"net/http"
	"time"

	"french-learning-app/internal/application"
	"french-learning-app/internal/domain"
)

// StarterCourseService is the starter course capability (flh_starter_course_v1).
type StarterCourseService interface {
	Overview(ctx context.Context) (*application.StarterOverview, error)
	Import(ctx context.Context) (domain.StarterImportCounts, *application.StarterOverview, error)
	Remove(ctx context.Context) (domain.StarterRemoval, *application.StarterOverview, error)
}

// WithStarterCourse enables the private /starter-course routes. Without it
// they answer 503. The public demo never reaches them: its boundary is an
// allowlist.
func WithStarterCourse(service StarterCourseService) HandlerOption {
	return func(handler *Handler) { handler.starter = service }
}

func (h *Handler) registerStarterCourseRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /starter-course", h.handleGetStarterCourse)
	mux.HandleFunc("POST /starter-course/import", h.handleImportStarterCourse)
	mux.HandleFunc("POST /starter-course/remove", h.handleRemoveStarterCourse)
}

func (h *Handler) starterUnavailable(w http.ResponseWriter) bool {
	if h.starter == nil {
		writeError(w, http.StatusServiceUnavailable, "the starter course is not available on this server")
		return true
	}
	return false
}

func starterOverviewJSON(ov *application.StarterOverview) map[string]any {
	days := make([]map[string]any, 0, len(ov.Days))
	for _, d := range ov.Days {
		days = append(days, map[string]any{"day": d.Day, "level": d.Level, "theme_en": d.ThemeEN, "theme_zh": d.ThemeZH, "done": d.Done,
			"reading":   map[string]any{"title": d.ReadingTitle, "lesson_id": d.ReadingLessonID, "last_activity_at": activityJSON(d.ReadingActivity)},
			"listening": map[string]any{"title": d.ListeningTitle, "material_id": d.ListeningMaterialID, "last_activity_at": activityJSON(d.ListeningActivity)},
			"writing":   map[string]any{"title": d.WritingTitle, "task_id": d.WritingTaskID, "last_activity_at": activityJSON(d.WritingActivity)}})
	}
	return map[string]any{"pack": ov.Pack,
		"source":   map[string]any{"kind": ov.Source.Kind, "notice_en": ov.Source.NoticeEN, "notice_zh": ov.Source.NoticeZH},
		"imported": ov.Imported, "total": ov.Total, "days": days}
}

// activityJSON is a learner action time in RFC 3339 (UTC), or null for none.
func activityJSON(t *time.Time) any {
	if t == nil {
		return nil
	}
	return t.UTC().Format(time.RFC3339Nano)
}

// handleGetStarterCourse lists the days and what is imported. Read only.
func (h *Handler) handleGetStarterCourse(w http.ResponseWriter, r *http.Request) {
	if h.starterUnavailable(w) {
		return
	}
	ov, err := h.starter.Overview(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not read the starter course")
		return
	}
	writeJSON(w, http.StatusOK, starterOverviewJSON(ov))
}

// handleImportStarterCourse imports every missing starter record in one
// transaction, with no provider call. 201 when something was added; 200 when
// everything was already there (a replay adds nothing).
func (h *Handler) handleImportStarterCourse(w http.ResponseWriter, r *http.Request) {
	if h.starterUnavailable(w) {
		return
	}
	counts, ov, err := h.starter.Import(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not import the starter course")
		return
	}
	status := http.StatusOK
	if counts.Added > 0 {
		status = http.StatusCreated
	}
	body := starterOverviewJSON(ov)
	body["added"], body["already_present"] = counts.Added, counts.Present
	writeJSON(w, status, body)
}

// handleRemoveStarterCourse removes the starter records the learner has not
// worked on and lists those it kept. The learner's own records are never
// touched.
func (h *Handler) handleRemoveStarterCourse(w http.ResponseWriter, r *http.Request) {
	if h.starterUnavailable(w) {
		return
	}
	res, ov, err := h.starter.Remove(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not remove the starter course")
		return
	}
	body := starterOverviewJSON(ov)
	body["removed"], body["kept"] = res.Removed, res.Kept
	writeJSON(w, http.StatusOK, body)
}
