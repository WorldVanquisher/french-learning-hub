package sqlite

import (
	"context"
	"database/sql"
	"fmt"
	"sort"
	"time"

	"french-learning-app/internal/domain"
)

// StarterRepository imports and removes the starter course
// (flh_starter_course_v1) in the existing reading, listening and writing
// tables. It adds no table and no column: every starter row carries a unique
// key under domain.StarterCourseID (reading_lessons.pack_passage_id,
// listening_materials.pack_script_id, writing_tasks.prompt_id), which makes a
// second import add nothing and lets removal find exactly those rows. Removal
// never deletes a record the learner has worked on: a lesson or task with any
// learner row attached (a draft, a new passage or transcript version, a
// generated exercise or preparation, a saved mistake, a playlist item) is kept.
type StarterRepository struct {
	db *sql.DB
}

// NewStarterRepository builds a repository over an open database.
func NewStarterRepository(db *sql.DB) *StarterRepository { return &StarterRepository{db: db} }

// Stored reads the IDs of every starter row present.
func (r *StarterRepository) Stored(ctx context.Context) (domain.StarterStored, error) {
	return starterStored(ctx, r.db)
}

func starterStored(ctx context.Context, q interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}) (domain.StarterStored, error) {
	out := domain.StarterStored{Reading: map[string]int64{}, Listening: map[string]int64{}, Writing: map[string]int64{}}
	// An exact prefix match (LIKE would treat the key's "_" as a wildcard).
	prefix := domain.StarterCourseID + "/"
	for _, t := range []struct {
		query string
		into  map[string]int64
	}{
		{`SELECT pack_passage_id, id FROM reading_lessons WHERE substr(pack_passage_id, 1, ?) = ?`, out.Reading},
		{`SELECT pack_script_id, id FROM listening_materials WHERE substr(pack_script_id, 1, ?) = ?`, out.Listening},
		{`SELECT prompt_id, id FROM writing_tasks WHERE substr(prompt_id, 1, ?) = ?`, out.Writing},
	} {
		rows, err := q.QueryContext(ctx, t.query, len(prefix), prefix)
		if err != nil {
			return out, fmt.Errorf("read starter rows: %w", err)
		}
		for rows.Next() {
			var key string
			var id int64
			if err := rows.Scan(&key, &id); err != nil {
				_ = rows.Close()
				return out, err
			}
			t.into[key] = id
		}
		if err := rows.Close(); err != nil {
			return out, err
		}
		if err := rows.Err(); err != nil {
			return out, err
		}
	}
	return out, nil
}

// starterActivityQuery lists (starter key, time) for every learner row attached
// to a starter record (see domain.StarterActivity). Each ?1/?2 pair is the key
// prefix length and the prefix. A word event counts only when it saves the word
// (saved = 1): removing a word is not the learner's latest work on the lesson.
// Every phrase's first event is a save, so the set of keys present, and with it
// a day's "done", is the same as counting every event.
const starterActivityQuery = `
SELECT l.pack_passage_id, c.created_at FROM learning_capture_sources c
	JOIN reading_exercises e ON c.source_type = 'reading_item' AND c.record_id = e.id
	JOIN reading_lessons l ON l.id = e.lesson_id
	WHERE substr(l.pack_passage_id, 1, ?1) = ?2
UNION ALL
SELECT l.pack_passage_id, ev.created_at FROM saved_phrase_events ev
	JOIN saved_phrases p ON p.id = ev.phrase_id AND p.source_kind = 'reading' AND ev.saved = 1
	JOIN reading_passages rp ON rp.id = p.source_id
	JOIN reading_lessons l ON l.id = rp.lesson_id
	WHERE substr(l.pack_passage_id, 1, ?1) = ?2
UNION ALL
SELECT m.pack_script_id, c.created_at FROM learning_capture_sources c
	JOIN listening_exercises e ON c.source_type = 'listening_item' AND c.record_id = e.id
	JOIN listening_materials m ON m.id = e.material_id
	WHERE substr(m.pack_script_id, 1, ?1) = ?2
UNION ALL
SELECT m.pack_script_id, ev.created_at FROM saved_phrase_events ev
	JOIN saved_phrases p ON p.id = ev.phrase_id AND p.source_kind = 'listening' AND ev.saved = 1
	JOIN listening_transcripts lt ON lt.id = p.source_id
	JOIN listening_materials m ON m.id = lt.material_id
	WHERE substr(m.pack_script_id, 1, ?1) = ?2
UNION ALL
SELECT w.prompt_id, d.created_at FROM writing_drafts d
	JOIN writing_tasks w ON w.id = d.task_id
	WHERE substr(w.prompt_id, 1, ?1) = ?2`

// Activity reads the time of the learner's latest action on each starter
// record. Read only. The latest is chosen on parsed times, since stored RFC 3339
// strings with trimmed fractions do not sort as text.
func (r *StarterRepository) Activity(ctx context.Context) (domain.StarterActivity, error) {
	prefix := domain.StarterCourseID + "/"
	rows, err := r.db.QueryContext(ctx, starterActivityQuery, len(prefix), prefix)
	if err != nil {
		return nil, fmt.Errorf("read starter activity: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := domain.StarterActivity{}
	for rows.Next() {
		var key, at string
		if err := rows.Scan(&key, &at); err != nil {
			return nil, err
		}
		t, err := time.Parse(time.RFC3339Nano, at)
		if err != nil {
			return nil, fmt.Errorf("starter activity %s: bad time %q", key, at)
		}
		if prev, ok := out[key]; !ok || t.After(prev) {
			out[key] = t
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// Import stores every missing record of the given days in one transaction and
// leaves present ones unchanged. Days are inserted last day first, so day 1
// gets the highest IDs and lists that show newest first start with day 1.
func (r *StarterRepository) Import(ctx context.Context, days []domain.StarterDayRecords, now time.Time) (domain.StarterImportCounts, error) {
	var counts domain.StarterImportCounts
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return counts, fmt.Errorf("begin tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	// Take the write lock first, so two imports cannot both see a key missing.
	if _, err := tx.ExecContext(ctx, `UPDATE reading_lessons SET rowid = rowid WHERE 0`); err != nil {
		return counts, fmt.Errorf("take write lock: %w", err)
	}
	stored, err := starterStored(ctx, tx)
	if err != nil {
		return counts, err
	}
	ts := fmtTime(now)
	for i := len(days) - 1; i >= 0; i-- {
		d := days[i]
		if _, ok := stored.Reading[d.ReadingKey]; ok {
			counts.Present++
		} else {
			id, err := insertReadingLesson(ctx, tx, domain.ReadingLesson{Title: d.ReadingTitle, Origin: domain.ReadingOriginAuthored, PackPassageID: d.ReadingKey}, ts)
			if err != nil {
				return counts, err
			}
			p, err := insertReadingPassage(ctx, tx, id, 1, d.ReadingSegments, ts)
			if err != nil {
				return counts, err
			}
			content := d.ReadingContent
			if _, err := insertReadingExercise(ctx, tx, domain.ReadingExercise{LessonID: id, PassageID: p.ID, Status: domain.ListeningExerciseCompleted,
				Generator: domain.StarterAuthoredGenerator, Content: &content}, ts); err != nil {
				return counts, err
			}
			counts.Added++
		}
		if _, ok := stored.Listening[d.ListeningKey]; ok {
			counts.Present++
		} else {
			id, err := insertMaterial(ctx, tx, domain.ListeningMaterial{SourceKind: domain.ListeningSourceAuthoredScript, PackScriptID: d.ListeningKey, Title: d.ListeningTitle}, ts)
			if err != nil {
				return counts, err
			}
			tr, err := insertTranscript(ctx, tx, id, 1, d.ListeningSegments, false, ts)
			if err != nil {
				return counts, err
			}
			content := d.ListeningContent
			if _, err := insertExercise(ctx, tx, domain.ListeningExercise{MaterialID: id, TranscriptID: tr.ID, Status: domain.ListeningExerciseCompleted,
				Generator: domain.StarterAuthoredGenerator, Content: &content}, ts); err != nil {
				return counts, err
			}
			counts.Added++
		}
		if _, ok := stored.Writing[d.Writing.PromptID]; ok {
			counts.Present++
		} else {
			if _, err := insertWritingTask(ctx, tx, d.Writing, now); err != nil {
				return counts, err
			}
			counts.Added++
		}
	}
	if err := tx.Commit(); err != nil {
		return domain.StarterImportCounts{}, fmt.Errorf("commit tx: %w", err)
	}
	return counts, nil
}

// Remove deletes every starter row the learner has not worked on, with its
// starter passage, transcript and exercise, in one transaction. Rows with
// learner work attached are kept and listed.
func (r *StarterRepository) Remove(ctx context.Context) (domain.StarterRemoval, error) {
	out := domain.StarterRemoval{Removed: []string{}, Kept: []string{}}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return out, fmt.Errorf("begin tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `UPDATE reading_lessons SET rowid = rowid WHERE 0`); err != nil {
		return out, fmt.Errorf("take write lock: %w", err)
	}
	stored, err := starterStored(ctx, tx)
	if err != nil {
		return out, err
	}
	for _, part := range []struct {
		rows    map[string]int64
		touched string // counts learner rows attached to id (?), id repeated as needed
		args    int
		deletes []string
	}{
		{stored.Reading, `SELECT
			(SELECT COUNT(*) FROM reading_passages WHERE lesson_id = ?1 AND version <> 1) +
			(SELECT COUNT(*) FROM reading_exercises WHERE lesson_id = ?1 AND generator <> ?2) +
			(SELECT COUNT(*) FROM reading_preparations WHERE lesson_id = ?1) +
			(SELECT COUNT(*) FROM learning_capture_sources WHERE source_type = 'reading_item'
				AND record_id IN (SELECT id FROM reading_exercises WHERE lesson_id = ?1)) +
			(SELECT COUNT(*) FROM saved_phrases WHERE source_kind = 'reading'
				AND source_id IN (SELECT id FROM reading_passages WHERE lesson_id = ?1)) +
			(SELECT COUNT(*) FROM content_error_reports WHERE kind = 'reading' AND content_id = CAST(?1 AS TEXT))`, 2,
			[]string{`DELETE FROM reading_exercises WHERE lesson_id = ?`, `DELETE FROM reading_passages WHERE lesson_id = ?`, `DELETE FROM reading_lessons WHERE id = ?`}},
		{stored.Listening, `SELECT
			(SELECT COUNT(*) FROM listening_transcripts WHERE material_id = ?1 AND version <> 1) +
			(SELECT COUNT(*) FROM listening_exercises WHERE material_id = ?1 AND generator <> ?2) +
			(SELECT COUNT(*) FROM listening_preparations WHERE material_id = ?1) +
			(SELECT COUNT(*) FROM listening_playlist_items WHERE material_id = ?1) +
			(SELECT COUNT(*) FROM listening_notifications WHERE exercise_id IN (SELECT id FROM listening_exercises WHERE material_id = ?1)) +
			(SELECT COUNT(*) FROM learning_capture_sources WHERE source_type = 'listening_item'
				AND record_id IN (SELECT id FROM listening_exercises WHERE material_id = ?1)) +
			(SELECT COUNT(*) FROM saved_phrases WHERE source_kind = 'listening'
				AND source_id IN (SELECT id FROM listening_transcripts WHERE material_id = ?1)) +
			(SELECT COUNT(*) FROM content_error_reports WHERE kind = 'listening' AND content_id = CAST(?1 AS TEXT))`, 2,
			[]string{`DELETE FROM listening_exercises WHERE material_id = ?`, `DELETE FROM listening_transcripts WHERE material_id = ?`, `DELETE FROM listening_materials WHERE id = ?`}},
		{stored.Writing, `SELECT (SELECT COUNT(*) FROM writing_drafts WHERE task_id = ?1)`, 1,
			[]string{`DELETE FROM writing_tasks WHERE id = ?`}},
	} {
		for key, id := range part.rows {
			args := []any{id, domain.StarterAuthoredGenerator}[:part.args]
			var n int
			if err := tx.QueryRowContext(ctx, part.touched, args...).Scan(&n); err != nil {
				return out, fmt.Errorf("check starter row %s: %w", key, err)
			}
			if n > 0 {
				out.Kept = append(out.Kept, key)
				continue
			}
			for _, del := range part.deletes {
				if _, err := tx.ExecContext(ctx, del, id); err != nil {
					return out, fmt.Errorf("remove starter row %s: %w", key, err)
				}
			}
			out.Removed = append(out.Removed, key)
		}
	}
	if err := tx.Commit(); err != nil {
		return domain.StarterRemoval{}, fmt.Errorf("commit tx: %w", err)
	}
	sort.Strings(out.Removed)
	sort.Strings(out.Kept)
	return out, nil
}
