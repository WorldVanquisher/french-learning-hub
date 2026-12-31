package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"french-learning-app/internal/domain"
)

// ContentErrorReportRepository stores the learner's content error reports (migration 025),
// append-only. It writes nothing else.
type ContentErrorReportRepository struct {
	db *sql.DB
}

var _ domain.ContentErrorReportRepository = (*ContentErrorReportRepository)(nil)

// NewContentErrorReportRepository builds a repository over an open database.
func NewContentErrorReportRepository(db *sql.DB) *ContentErrorReportRepository {
	return &ContentErrorReportRepository{db: db}
}

const contentErrorReportColumns = `id, report_id, kind, content_id, title, location, category, note, excerpt, created_at`

func scanContentErrorReport(s rowScanner) (domain.ContentErrorReport, error) {
	var r domain.ContentErrorReport
	var at string
	if err := s.Scan(&r.ID, &r.ReportID, &r.Kind, &r.ContentID, &r.Title, &r.Location, &r.Category, &r.Note, &r.Excerpt, &at); err != nil {
		return r, err
	}
	r.CreatedAt = parseTime(at)
	return r, nil
}

// Create inserts the report, or returns the stored one for a repeated report_id.
func (r *ContentErrorReportRepository) Create(ctx context.Context, in domain.ContentErrorReport, now time.Time) (domain.ContentErrorReport, bool, error) {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.ContentErrorReport{}, false, fmt.Errorf("begin tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `UPDATE content_error_reports SET rowid = rowid WHERE 0`); err != nil {
		return domain.ContentErrorReport{}, false, fmt.Errorf("take write lock: %w", err)
	}
	existing, err := scanContentErrorReport(tx.QueryRowContext(ctx, `SELECT `+contentErrorReportColumns+` FROM content_error_reports WHERE report_id = ?`, in.ReportID))
	switch {
	case err == nil:
		same := existing.Kind == in.Kind && existing.ContentID == in.ContentID && existing.Title == in.Title && existing.Location == in.Location &&
			existing.Category == in.Category && existing.Note == in.Note && existing.Excerpt == in.Excerpt
		if !same {
			return existing, false, domain.ErrConflict
		}
		return existing, false, tx.Commit()
	case !errors.Is(err, sql.ErrNoRows):
		return domain.ContentErrorReport{}, false, err
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO content_error_reports (report_id, kind, content_id, title, location, category, note, excerpt, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, in.ReportID, in.Kind, in.ContentID, in.Title, in.Location, in.Category, in.Note, in.Excerpt, fmtTime(now))
	if err != nil {
		return domain.ContentErrorReport{}, false, fmt.Errorf("insert content error report: %w", err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		return domain.ContentErrorReport{}, false, err
	}
	in.ID, in.CreatedAt = id, parseTime(fmtTime(now))
	return in, true, tx.Commit()
}

// List returns every report, newest first.
func (r *ContentErrorReportRepository) List(ctx context.Context) ([]domain.ContentErrorReport, error) {
	rows, err := r.db.QueryContext(ctx, `SELECT `+contentErrorReportColumns+` FROM content_error_reports ORDER BY id DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.ContentErrorReport{}
	for rows.Next() {
		rep, err := scanContentErrorReport(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rep)
	}
	return out, rows.Err()
}
