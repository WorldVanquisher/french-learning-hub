package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"

	"french-learning-app/internal/domain"
)

// ListLessonOverviews reads what GET /reading/lessons shows for every lesson in
// four queries, whatever the number of lessons (F37E-005: with one query per
// lesson, passage, exercise and attempt, 4,000 lessons took seconds). Exercise
// content is not read: the list needs only each exercise's passage and status.
func (r *ReadingRepository) ListLessonOverviews(ctx context.Context) ([]domain.ReadingLessonOverview, error) {
	var out []domain.ReadingLessonOverview
	index := map[int64]int{}
	rows, err := r.db.QueryContext(ctx, `SELECT `+readingLessonColumns+` FROM reading_lessons ORDER BY id DESC`)
	if err != nil {
		return nil, err
	}
	err = eachRow(rows, func() error {
		var l domain.ReadingLesson
		var src, pack sql.NullString
		var created string
		if err := rows.Scan(&l.ID, &l.Title, &src, &l.Origin, &pack, &created); err != nil {
			return err
		}
		l.SourceURL, l.PackPassageID, l.CreatedAt = src.String, pack.String, parseTime(created)
		index[l.ID] = len(out)
		out = append(out, domain.ReadingLessonOverview{Lesson: l})
		return nil
	})
	if err != nil {
		return nil, err
	}

	// The latest passage version of each lesson (UNIQUE (lesson_id, version)).
	rows, err = r.db.QueryContext(ctx, `SELECT p.id, p.lesson_id, p.version, p.segments, p.created_at FROM reading_passages p
		WHERE p.version = (SELECT MAX(q.version) FROM reading_passages q WHERE q.lesson_id = p.lesson_id)`)
	if err != nil {
		return nil, err
	}
	latest := map[int64]bool{}
	err = eachRow(rows, func() error {
		var p domain.ReadingPassage
		var raw, created string
		if err := rows.Scan(&p.ID, &p.LessonID, &p.Version, &raw, &created); err != nil {
			return err
		}
		if err := json.Unmarshal([]byte(raw), &p.Segments); err != nil {
			return fmt.Errorf("decode passage %d: %w", p.ID, err)
		}
		p.CreatedAt = parseTime(created)
		if i, ok := index[p.LessonID]; ok {
			out[i].Passage, latest[p.ID] = p, true
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	for _, o := range out {
		if !latest[o.Passage.ID] {
			return nil, fmt.Errorf("%w: reading passage of lesson %d", domain.ErrNotFound, o.Lesson.ID)
		}
	}

	// The exercises on those passages, newest first, without their content.
	rows, err = r.db.QueryContext(ctx, `SELECT id, lesson_id, passage_id, status, failure_code, generator, created_at FROM reading_exercises ORDER BY id DESC`)
	if err != nil {
		return nil, err
	}
	err = eachRow(rows, func() error {
		var e domain.ReadingExercise
		var failure sql.NullString
		var created string
		if err := rows.Scan(&e.ID, &e.LessonID, &e.PassageID, &e.Status, &failure, &e.Generator, &created); err != nil {
			return err
		}
		e.FailureCode, e.CreatedAt = failure.String, parseTime(created)
		if i, ok := index[e.LessonID]; ok && latest[e.PassageID] { // readingState filters by passage too
			out[i].Exercises = append(out[i].Exercises, e)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}

	// The latest attempt of each lesson.
	rows, err = r.db.QueryContext(ctx, `SELECT `+readingPreparationColumns+` FROM reading_preparations
		WHERE id IN (SELECT MAX(id) FROM reading_preparations GROUP BY lesson_id)`)
	if err != nil {
		return nil, err
	}
	err = eachRow(rows, func() error {
		var p domain.ReadingPreparation
		var after int
		var started, deadline string
		var finished, outcome sql.NullString
		var exercise sql.NullInt64
		if err := rows.Scan(&p.ID, &p.OperationID, &p.LessonID, &p.PassageID, &after, &started, &deadline, &finished, &outcome, &exercise); err != nil {
			return err
		}
		p.AfterUnknown, p.StartedAt, p.DeadlineAt, p.FinishedAt = after == 1, parseTime(started), parseTime(deadline), parseNullTime(finished)
		p.Outcome, p.ExerciseID = outcome.String, nullInt(exercise)
		if i, ok := index[p.LessonID]; ok {
			out[i].Preparation = &p
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// eachRow calls scan for every row and closes the rows.
func eachRow(rows *sql.Rows, scan func() error) error {
	defer rows.Close()
	for rows.Next() {
		if err := scan(); err != nil {
			return err
		}
	}
	return rows.Err()
}
