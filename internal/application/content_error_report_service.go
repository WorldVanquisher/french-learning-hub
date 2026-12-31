package application

import (
	"context"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"french-learning-app/internal/domain"
)

// ContentErrorReportService records the learner's reports that Reading or Listening content looks
// wrong (F22D-002). A report is the learner's words and where they were looking; saving one never
// changes a lesson, an answer, a score, the Mistake Notebook or a Concept, and nothing is sent out.
type ContentErrorReportService struct {
	repo domain.ContentErrorReportRepository
	now  func() time.Time
}

// NewContentErrorReportService builds the service.
func NewContentErrorReportService(repo domain.ContentErrorReportRepository) *ContentErrorReportService {
	return &ContentErrorReportService{repo: repo, now: func() time.Time { return time.Now().UTC() }}
}

// WithClock replaces the clock (tests).
func (s *ContentErrorReportService) WithClock(now func() time.Time) *ContentErrorReportService {
	s.now = now
	return s
}

func cleanLine(s string, max int) string {
	s = strings.Join(strings.Fields(s), " ")
	if utf8.RuneCountInString(s) > max {
		s = string([]rune(s)[:max])
	}
	return s
}

// Validate checks and normalises a report. Long free text is an error for the note (the learner's
// own words are never silently cut) and cut for the excerpt (context only).
func (s *ContentErrorReportService) validate(in domain.ContentErrorReport) (domain.ContentErrorReport, error) {
	in.ReportID = strings.TrimSpace(in.ReportID)
	if n := utf8.RuneCountInString(in.ReportID); n < 8 || n > 80 {
		return in, fmt.Errorf("%w: report_id must be 8 to 80 characters", domain.ErrValidation)
	}
	if in.Kind != domain.ReportKindReading && in.Kind != domain.ReportKindListening {
		return in, fmt.Errorf("%w: kind must be reading or listening", domain.ErrValidation)
	}
	in.ContentID = strings.TrimSpace(in.ContentID)
	if in.ContentID == "" || utf8.RuneCountInString(in.ContentID) > 40 {
		return in, fmt.Errorf("%w: content_id is required (at most 40 characters)", domain.ErrValidation)
	}
	ok := false
	for _, c := range domain.ContentErrorReportCategories {
		ok = ok || c == in.Category
	}
	if !ok {
		return in, fmt.Errorf("%w: unknown category %q", domain.ErrValidation, in.Category)
	}
	in.Note = strings.TrimSpace(in.Note)
	if utf8.RuneCountInString(in.Note) > domain.ReportNoteMax {
		return in, fmt.Errorf("%w: note is longer than %d characters", domain.ErrValidation, domain.ReportNoteMax)
	}
	in.Title = cleanLine(in.Title, domain.ReportTitleMax)
	in.Location = cleanLine(in.Location, domain.ReportLocationMax)
	in.Excerpt = cleanLine(in.Excerpt, domain.ReportExcerptMax)
	return in, nil
}

// Create stores a report; created is false when the same report_id was stored before with the same
// content. A repeated report_id with other content is domain.ErrConflict.
func (s *ContentErrorReportService) Create(ctx context.Context, in domain.ContentErrorReport) (domain.ContentErrorReport, bool, error) {
	in, err := s.validate(in)
	if err != nil {
		return in, false, err
	}
	return s.repo.Create(ctx, in, s.now())
}

// List returns every report, newest first.
func (s *ContentErrorReportService) List(ctx context.Context) ([]domain.ContentErrorReport, error) {
	return s.repo.List(ctx)
}
