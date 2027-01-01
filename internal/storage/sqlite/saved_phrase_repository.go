package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"french-learning-app/internal/domain"
)

// SavedPhraseRepository stores the learner's saved phrases (migration 026):
// append-only phrases and state events. It writes nothing else.
type SavedPhraseRepository struct {
	db *sql.DB
}

var _ domain.SavedPhraseRepository = (*SavedPhraseRepository)(nil)

// NewSavedPhraseRepository builds a repository over an open database.
func NewSavedPhraseRepository(db *sql.DB) *SavedPhraseRepository {
	return &SavedPhraseRepository{db: db}
}

const savedPhraseSelect = `SELECT p.id, p.phrase, p.phrase_key, p.sentence, p.sentence_key, p.source_kind, p.source_id,
	p.source_position, p.created_at, e.saved, e.created_at,
	CASE p.source_kind WHEN 'reading' THEN (SELECT lesson_id FROM reading_passages WHERE id = p.source_id)
		ELSE (SELECT material_id FROM listening_transcripts WHERE id = p.source_id) END,
	CASE p.source_kind WHEN 'reading' THEN (SELECT version FROM reading_passages WHERE id = p.source_id)
		ELSE (SELECT version FROM listening_transcripts WHERE id = p.source_id) END
	FROM saved_phrases p JOIN saved_phrase_events e ON e.id = (SELECT max(id) FROM saved_phrase_events WHERE phrase_id = p.id)`

func scanSavedPhrase(r rowScanner) (domain.SavedPhrase, error) {
	var p domain.SavedPhrase
	var created, changed string
	var saved int
	var lesson, version sql.NullInt64
	if err := r.Scan(&p.ID, &p.Phrase, &p.Key, &p.Sentence, &p.SentenceKey, &p.SourceKind, &p.SourceID, &p.SourcePosition, &created, &saved, &changed, &lesson, &version); err != nil {
		return p, err
	}
	p.SourceLessonID, p.SourceVersion = lesson.Int64, version.Int64
	p.CreatedAt, p.Saved, p.ChangedAt = parseTime(created), saved == 1, parseTime(changed)
	return p, nil
}

func (r *SavedPhraseRepository) begin(ctx context.Context) (*sql.Tx, error) {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("begin tx: %w", err)
	}
	// Take the write lock first, so two saves of one phrase cannot both insert.
	if _, err := tx.ExecContext(ctx, `UPDATE saved_phrase_events SET rowid = rowid WHERE 0`); err != nil {
		_ = tx.Rollback()
		return nil, fmt.Errorf("take write lock: %w", err)
	}
	return tx, nil
}

// Save stores the phrase unless the same phrase key in the same sentence key
// exists, and records a "saved" event unless it is saved now.
func (r *SavedPhraseRepository) Save(ctx context.Context, p domain.SavedPhrase, now time.Time) (domain.SavedPhrase, bool, error) {
	tx, err := r.begin(ctx)
	if err != nil {
		return p, false, err
	}
	defer func() { _ = tx.Rollback() }()
	// The text it was selected in must still exist: a starter course removed while its
	// page stayed open on screen must not leave a phrase pointing at nothing.
	sourceTable := map[string]string{domain.SavedPhraseFromReading: "reading_passages", domain.SavedPhraseFromListening: "listening_transcripts"}[p.SourceKind]
	if sourceTable == "" {
		return p, false, fmt.Errorf("%w: unknown source kind", domain.ErrValidation)
	}
	var exists int
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM `+sourceTable+` WHERE id = ?)`, p.SourceID).Scan(&exists); err != nil {
		return p, false, err
	}
	if exists == 0 {
		return p, false, domain.ErrSavedPhraseSourceGone
	}
	var id int64
	err = tx.QueryRowContext(ctx, `SELECT id FROM saved_phrases WHERE phrase_key = ? AND sentence_key = ?`, p.Key, p.SentenceKey).Scan(&id)
	changed := false
	switch {
	case errors.Is(err, sql.ErrNoRows):
		res, err := tx.ExecContext(ctx, `INSERT INTO saved_phrases (phrase, phrase_key, sentence, sentence_key, source_kind, source_id, source_position, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, p.Phrase, p.Key, p.Sentence, p.SentenceKey, p.SourceKind, p.SourceID, p.SourcePosition, fmtTime(now))
		if err != nil {
			return p, false, fmt.Errorf("insert saved phrase: %w", err)
		}
		if id, err = res.LastInsertId(); err != nil {
			return p, false, err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO saved_phrase_events (phrase_id, saved, created_at) VALUES (?, 1, ?)`, id, fmtTime(now)); err != nil {
			return p, false, fmt.Errorf("insert saved phrase event: %w", err)
		}
		changed = true
	case err != nil:
		return p, false, err
	default:
		var saved int
		if err := tx.QueryRowContext(ctx, `SELECT saved FROM saved_phrase_events WHERE phrase_id = ? ORDER BY id DESC LIMIT 1`, id).Scan(&saved); err != nil {
			return p, false, err
		}
		if saved == 0 {
			if _, err := tx.ExecContext(ctx, `INSERT INTO saved_phrase_events (phrase_id, saved, created_at) VALUES (?, 1, ?)`, id, fmtTime(now)); err != nil {
				return p, false, fmt.Errorf("insert saved phrase event: %w", err)
			}
			changed = true
		}
	}
	out, err := scanSavedPhrase(tx.QueryRowContext(ctx, savedPhraseSelect+` WHERE p.id = ?`, id))
	if err != nil {
		return p, false, err
	}
	return out, changed, tx.Commit()
}

// Remove records a removal when the phrase is saved now.
func (r *SavedPhraseRepository) Remove(ctx context.Context, id int64, now time.Time) (domain.SavedPhrase, bool, error) {
	tx, err := r.begin(ctx)
	if err != nil {
		return domain.SavedPhrase{}, false, err
	}
	defer func() { _ = tx.Rollback() }()
	cur, err := scanSavedPhrase(tx.QueryRowContext(ctx, savedPhraseSelect+` WHERE p.id = ?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return cur, false, domain.ErrNotFound
	}
	if err != nil {
		return cur, false, err
	}
	if !cur.Saved {
		return cur, false, tx.Commit()
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO saved_phrase_events (phrase_id, saved, created_at) VALUES (?, 0, ?)`, id, fmtTime(now)); err != nil {
		return cur, false, fmt.Errorf("insert saved phrase event: %w", err)
	}
	out, err := scanSavedPhrase(tx.QueryRowContext(ctx, savedPhraseSelect+` WHERE p.id = ?`, id))
	if err != nil {
		return cur, false, err
	}
	return out, true, tx.Commit()
}

// List returns every phrase currently saved, newest first.
func (r *SavedPhraseRepository) List(ctx context.Context) ([]domain.SavedPhrase, error) {
	rows, err := r.db.QueryContext(ctx, savedPhraseSelect+` WHERE e.saved = 1 ORDER BY p.id DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.SavedPhrase{}
	for rows.Next() {
		p, err := scanSavedPhrase(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}
