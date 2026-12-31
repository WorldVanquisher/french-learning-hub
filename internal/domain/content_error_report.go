package domain

import (
	"context"
	"time"
)

// ContentErrorReport is the learner's note that a piece of Reading or Listening content looks wrong
// (migration 025). It is a record of the learner's words and of where they were looking, never an
// edit of the content.
type ContentErrorReport struct {
	ID        int64
	ReportID  string // the client's idempotency key
	Kind      string // reading | listening
	ContentID string // the stored lesson or material id, as text
	Title     string
	Location  string
	Category  string
	Note      string
	Excerpt   string
	CreatedAt time.Time
}

// Report categories and kinds, and the limits of the free-text fields (in characters).
const (
	ReportKindReading   = "reading"
	ReportKindListening = "listening"

	ReportNoteMax     = 1000
	ReportExcerptMax  = 300
	ReportTitleMax    = 300
	ReportLocationMax = 120
)

// ContentErrorReportCategories lists the allowed categories.
var ContentErrorReportCategories = []string{"wrong_answer", "ambiguous", "not_in_text", "typo", "bad_explanation", "other"}

// ContentErrorReportRepository stores reports append-only.
type ContentErrorReportRepository interface {
	// Create stores the report. When report_id already exists it returns the stored report with
	// created=false and ErrConflict if its content differs.
	Create(ctx context.Context, r ContentErrorReport, now time.Time) (stored ContentErrorReport, created bool, err error)
	// List returns every report, newest first.
	List(ctx context.Context) ([]ContentErrorReport, error)
}
