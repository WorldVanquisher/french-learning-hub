package application

import (
	"context"
	"testing"

	"french-learning-app/internal/domain"
)

// F37E-004: a notebook item says when its lesson belongs to the starter course
// (by the lesson's stored pack key), whoever wrote the exercise: the learner's
// own generated exercise on a starter lesson is named by its day like the
// starter course's own exercise, not as "Reading lesson #ID".

type starterReadingFake struct{ packKey string }

func (f starterReadingFake) GetExercise(_ context.Context, id int64) (domain.ReadingExercise, error) {
	return domain.ReadingExercise{ID: id, LessonID: 5, PassageID: 50, Status: domain.ListeningExerciseCompleted, Generator: "openai:test-model",
		Content: &domain.ReadingExerciseContent{Items: []domain.ReadingItem{{Kind: "detail", Question: "Q?", ReferenceAnswer: "A"}}}}, nil
}

func (f starterReadingFake) GetLesson(_ context.Context, id int64) (domain.ReadingLesson, error) {
	origin := "learner"
	if f.packKey != "" {
		origin = "authored"
	}
	return domain.ReadingLesson{ID: id, Title: "Jour 3 · Au marché", Origin: origin, PackPassageID: f.packKey}, nil
}

func (f starterReadingFake) ListPassages(_ context.Context, lessonID int64) ([]domain.ReadingPassage, error) {
	return []domain.ReadingPassage{{ID: 50, LessonID: lessonID, Version: 1}}, nil
}

type starterListeningFake struct{ packKey string }

func (f starterListeningFake) GetExercise(_ context.Context, id int64) (domain.ListeningExercise, error) {
	return domain.ListeningExercise{ID: id, MaterialID: 9, TranscriptID: 90, Status: domain.ListeningExerciseCompleted, Generator: "openai:test-model",
		Content: &domain.ListeningExerciseContent{Items: []domain.ListeningItem{{Kind: "detail", Question: "Q?", ExpectedAnswer: "A"}}}}, nil
}

func (f starterListeningFake) GetMaterial(_ context.Context, id int64) (domain.ListeningMaterial, error) {
	kind := domain.ListeningSourceYouTube
	if f.packKey != "" {
		kind = domain.ListeningSourceAuthoredScript
	}
	return domain.ListeningMaterial{ID: id, SourceKind: kind, PackScriptID: f.packKey, Title: "Jour 3 · Écoute"}, nil
}

func (f starterListeningFake) GetTranscript(_ context.Context, id int64) (domain.ListeningTranscript, error) {
	return domain.ListeningTranscript{ID: id, MaterialID: 9, Version: 1}, nil
}

func (f starterListeningFake) LatestTranscript(_ context.Context, _ int64) (*domain.ListeningTranscript, error) {
	return nil, nil
}

func TestResolvedSourceSaysWhenTheLessonIsAStarterDay(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct {
		name, readingKey, listeningKey string
		want                           bool
	}{
		{"starter lessons", domain.StarterKey(3, "reading"), domain.StarterKey(3, "listening"), true},
		{"the learner's own lessons", "", "", false},
		{"another authored pack", "flh_reading_examples_v1/p01", "flh_listening_script_pack_v1/s01", false},
	} {
		r := NewMistakeSourceResolver(starterListeningFake{tc.listeningKey}, starterReadingFake{tc.readingKey}, nil, nil)
		got, err := r.ResolveSource(ctx, domain.CaptureSourceRef{Type: domain.SourceReadingItem, RecordID: 1, Item: 1})
		if err != nil {
			t.Fatal(err)
		}
		if got.StarterCourse != tc.want || got.Generator != "openai:test-model" {
			t.Errorf("%s: reading StarterCourse = %v (generator %q), want %v", tc.name, got.StarterCourse, got.Generator, tc.want)
		}
		got, err = r.ResolveSource(ctx, domain.CaptureSourceRef{Type: domain.SourceListeningItem, RecordID: 1, Item: 1})
		if err != nil {
			t.Fatal(err)
		}
		if got.StarterCourse != tc.want {
			t.Errorf("%s: listening StarterCourse = %v, want %v", tc.name, got.StarterCourse, tc.want)
		}
	}
}
