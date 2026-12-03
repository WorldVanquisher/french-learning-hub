package sqlite

import (
	"context"
	"fmt"

	"french-learning-app/internal/domain"
)

// Read-only queries for the portable learning history export
// (learning_history_export_v1 revision 2, R6-20261122-w7 WBN-006). They are
// methods of the entry repository, which the export service already receives,
// and the service finds them through an optional interface; nothing is written.

// ListEntrySources returns every learning entry, oldest first, with the
// capture it was imported from ("" when none).
func (r *EntryRepository) ListEntrySources(ctx context.Context) ([]domain.HistoryEntrySource, error) {
	rows, err := r.db.QueryContext(ctx,
		`SELECT e.id, e.original_input, e.original_context, e.created_at, e.updated_at, COALESCE(c.capture_id, '')
		 FROM learning_entries e LEFT JOIN learning_captures c ON c.entry_id = e.id
		 ORDER BY e.id`)
	if err != nil {
		return nil, fmt.Errorf("list entries for export: %w", err)
	}
	defer rows.Close()
	out := []domain.HistoryEntrySource{}
	for rows.Next() {
		var captureID string
		e, err := scanEntry(rowWithTail{rows, &captureID})
		if err != nil {
			return nil, fmt.Errorf("scan entry for export: %w", err)
		}
		out = append(out, domain.HistoryEntrySource{Entry: *e, CaptureID: captureID})
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate entries for export: %w", err)
	}
	return out, nil
}

// rowWithTail lets scanEntry read the entry columns and appends the extra
// trailing columns of a wider SELECT.
type rowWithTail struct {
	s    scanner
	tail *string
}

func (r rowWithTail) Scan(dest ...any) error { return r.s.Scan(append(dest, r.tail)...) }

// ListSavedVocabulary returns the vocabulary terms saved now (the latest mark
// of the Concept is a save), by Concept ID, each with its Concept's identity
// and its examples in the order they were attached.
func (r *EntryRepository) ListSavedVocabulary(ctx context.Context) ([]domain.HistoryVocabularyTerm, error) {
	rows, err := r.db.QueryContext(ctx,
		`SELECT c.id, c.identity_schema_version, c.target, c.pedagogical_intent, c.scope, c.signature, c.lifecycle_state,
		        m.created_at,
		        (SELECT min(f.created_at) FROM vocabulary_marks f WHERE f.concept_id = m.concept_id AND f.saved = 1)
		 FROM vocabulary_marks m JOIN knowledge_concepts c ON c.id = m.concept_id
		 WHERE m.id = (SELECT max(id) FROM vocabulary_marks WHERE concept_id = m.concept_id) AND m.saved = 1
		 ORDER BY c.id`)
	if err != nil {
		return nil, fmt.Errorf("list saved vocabulary for export: %w", err)
	}
	out := []domain.HistoryVocabularyTerm{}
	index := map[int64]int{}
	for rows.Next() {
		var t domain.HistoryVocabularyTerm
		var lifecycle, at, first string
		if err := rows.Scan(&t.ConceptID, &t.IdentitySchemaVersion, &t.Target, &t.PedagogicalIntent, &t.Scope, &t.Signature, &lifecycle, &at, &first); err != nil {
			rows.Close()
			return nil, fmt.Errorf("scan saved vocabulary for export: %w", err)
		}
		t.Lifecycle, t.SavedAt, t.FirstSavedAt = domain.ConceptLifecycleState(lifecycle), parseTime(at), parseTime(first)
		t.Examples = []domain.HistoryVocabularyExample{}
		index[t.ConceptID] = len(out)
		out = append(out, t)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, fmt.Errorf("iterate saved vocabulary for export: %w", err)
	}
	rows.Close()
	if len(out) == 0 {
		return out, nil
	}
	ex, err := r.db.QueryContext(ctx, `SELECT concept_id, entry_id, extraction_version FROM vocabulary_examples ORDER BY id`)
	if err != nil {
		return nil, fmt.Errorf("list vocabulary examples for export: %w", err)
	}
	defer ex.Close()
	for ex.Next() {
		var conceptID int64
		var e domain.HistoryVocabularyExample
		if err := ex.Scan(&conceptID, &e.EntryID, &e.ExtractionVersion); err != nil {
			return nil, fmt.Errorf("scan vocabulary example for export: %w", err)
		}
		if i, ok := index[conceptID]; ok {
			out[i].Examples = append(out[i].Examples, e)
		}
	}
	if err := ex.Err(); err != nil {
		return nil, fmt.Errorf("iterate vocabulary examples for export: %w", err)
	}
	return out, nil
}
