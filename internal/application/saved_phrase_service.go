package application

import (
	"context"
	"time"

	"french-learning-app/internal/domain"
)

// SavedPhraseService is the learner's private list of words and phrases saved
// straight from a text (Reading passage, Listening transcript). It is not the
// Knowledge Concept vocabulary: it creates no Concept and never calls a model.
// Validation lives in domain.NewSavedPhrase; saving the same phrase in the
// same sentence again changes nothing.
type SavedPhraseService struct {
	repo domain.SavedPhraseRepository
	now  func() time.Time
}

// NewSavedPhraseService builds the service.
func NewSavedPhraseService(repo domain.SavedPhraseRepository) *SavedPhraseService {
	return &SavedPhraseService{repo: repo, now: func() time.Time { return time.Now().UTC() }}
}

// Save validates and saves one selection. changed is false for a repeat.
func (s *SavedPhraseService) Save(ctx context.Context, phrase, sentence, sourceKind string, sourceID int64, position string) (domain.SavedPhrase, bool, error) {
	p, err := domain.NewSavedPhrase(phrase, sentence, sourceKind, sourceID, position)
	if err != nil {
		return domain.SavedPhrase{}, false, err
	}
	return s.repo.Save(ctx, p, s.now())
}

// Remove removes a saved phrase from the list (history kept).
func (s *SavedPhraseService) Remove(ctx context.Context, id int64) (domain.SavedPhrase, bool, error) {
	if id < 1 {
		return domain.SavedPhrase{}, false, domain.ErrValidation
	}
	return s.repo.Remove(ctx, id, s.now())
}

// List returns the saved phrases, newest first.
func (s *SavedPhraseService) List(ctx context.Context) ([]domain.SavedPhrase, error) {
	return s.repo.List(ctx)
}
