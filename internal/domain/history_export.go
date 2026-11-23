package domain

import "time"

// Read shapes for the portable learning history export
// (learning_history_export_v1 revision 2, R6-20261122-w7 WBN-006). They are
// current state, read on request; nothing is stored about an export.

// HistoryEntrySource is one learning entry and the capture it came from.
type HistoryEntrySource struct {
	Entry     Entry
	CaptureID string // "" when the entry was not imported from a capture
}

// HistoryVocabularyTerm is one currently saved vocabulary term (migration
// 022) with its Concept's identity. Mark history is not part of it.
type HistoryVocabularyTerm struct {
	ConceptID             int64
	IdentitySchemaVersion string
	Target                string
	PedagogicalIntent     string
	Scope                 string
	Signature             string
	Lifecycle             ConceptLifecycleState
	SavedAt               time.Time // the current save decision
	FirstSavedAt          time.Time // the first save of this Concept
	Examples              []HistoryVocabularyExample
}

// HistoryVocabularyExample is one source example of a saved term: the
// learner record it came from and the extraction version at the time of
// saving. Unit and row IDs are not portable and are not part of it.
type HistoryVocabularyExample struct {
	EntryID           int64
	ExtractionVersion int64
}
