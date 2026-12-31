package application

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"french-learning-app/internal/domain"
)

// fakePhraseRepo records what the service hands it.
type fakePhraseRepo struct {
	saved []domain.SavedPhrase
	at    time.Time
}

func (f *fakePhraseRepo) Save(_ context.Context, p domain.SavedPhrase, now time.Time) (domain.SavedPhrase, bool, error) {
	f.saved, f.at = append(f.saved, p), now
	p.ID, p.Saved = 1, true
	return p, true, nil
}
func (f *fakePhraseRepo) Remove(context.Context, int64, time.Time) (domain.SavedPhrase, bool, error) {
	return domain.SavedPhrase{}, false, domain.ErrNotFound
}
func (f *fakePhraseRepo) List(context.Context) ([]domain.SavedPhrase, error) { return nil, nil }

func TestSavedPhraseService_ValidatesBeforeTheRepositorySeesAnything(t *testing.T) {
	repo := &fakePhraseRepo{}
	svc := NewSavedPhraseService(repo)
	for _, bad := range [][4]string{
		{"un deux trois quatre cinq six sept", "un deux trois quatre cinq six sept", "reading", "1"},
		{"hiver", "Il aime l'été.", "reading", "1"},
		{"hiver", "Il aime l'hiver.", "podcast", "1"},
	} {
		if _, _, err := svc.Save(context.Background(), bad[0], bad[1], bad[2], 1, ""); !errors.Is(err, domain.ErrValidation) {
			t.Errorf("%v: want a validation error, got %v", bad, err)
		}
	}
	if len(repo.saved) != 0 {
		t.Fatalf("an invalid selection reached the repository: %+v", repo.saved)
	}
	if _, _, err := svc.Save(context.Background(), "L’hiver", "Il aime l'hiver.", "listening", 9, "4"); err != nil {
		t.Fatal(err)
	}
	got := repo.saved[0]
	if got.Key != "l'hiver" || got.SourceKind != "listening" || got.SourceID != 9 || got.SourcePosition != "4" || repo.at.IsZero() {
		t.Fatalf("stored: %+v at %v", got, repo.at)
	}
	if _, _, err := svc.Remove(context.Background(), 0); !errors.Is(err, domain.ErrValidation) {
		t.Errorf("id 0: %v", err)
	}
}

// Saving makes no outbound request: no provider and no HTTP client is reachable from the
// feature's domain, service or storage code (acceptance: "no new outbound request").
func TestSavedPhrase_CodeHasNoOutboundRequests(t *testing.T) {
	for _, f := range []string{
		"../domain/saved_phrase.go", "saved_phrase_service.go", "../storage/sqlite/saved_phrase_repository.go", "../transport/http/saved_phrases.go",
	} {
		raw, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		src := string(raw)
		for _, banned := range []string{"http.Client", "http.Get(", "http.Post(", "NewRequest", "DefaultClient", "net.Dial", "internal/llm", "internal/analyzer", "internal/extractor"} {
			if strings.Contains(src, banned) {
				t.Errorf("%s mentions %q", f, banned)
			}
		}
	}
}
