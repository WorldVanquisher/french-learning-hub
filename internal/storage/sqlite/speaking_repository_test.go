package sqlite

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"french-learning-app/internal/domain"
)

var speakingT0 = time.Date(2026, 12, 3, 9, 0, 0, 0, time.UTC)

func newTestSpeakingRepo(t *testing.T) *SpeakingRepository {
	t.Helper()
	db, err := Open(filepath.Join(t.TempDir(), "speaking.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	return NewSpeakingRepository(db)
}

func speakingExercise(promptID string) domain.SpeakingExercise {
	return domain.SpeakingExercise{PromptID: promptID, Title: "Se présenter", Situation: "Vous rencontrez un voisin.",
		Requirements: []string{"say your name", "say where you live"}, SecondsMin: 20, SecondsMax: 60}
}

func mustSpeakingExercise(t *testing.T, r *SpeakingRepository, promptID string) domain.SpeakingExercise {
	t.Helper()
	e, replay, err := r.StartExercise(context.Background(), speakingExercise(promptID), speakingT0)
	if err != nil || replay {
		t.Fatalf("StartExercise(%s) = replay %v, %v", promptID, replay, err)
	}
	return e
}

func audioTake(n int) domain.SpeakingTake {
	return domain.SpeakingTake{AudioSource: domain.SpeakingAudioRecording, AudioMIME: "audio/webm", AudioBytes: 1000 + int64(n),
		AudioSHA256: fmt.Sprintf("%064x", n+1), DurationMS: 5000 + n}
}

func typedTake() domain.SpeakingTake {
	return domain.SpeakingTake{AudioSource: domain.SpeakingAudioNone}
}

func mustTake(t *testing.T, r *SpeakingRepository, exercise int64, take domain.SpeakingTake) domain.SpeakingTake {
	t.Helper()
	got, replay, err := r.AddTake(context.Background(), exercise, take, speakingT0)
	if err != nil || replay {
		t.Fatalf("AddTake = replay %v, %v", replay, err)
	}
	return got
}

func mustSpeakingTranscript(t *testing.T, r *SpeakingRepository, take int64, text string, from *int64) domain.SpeakingTranscript {
	t.Helper()
	s, err := r.AddTranscript(context.Background(), take, text, domain.CountWritingWords(text), from, speakingT0)
	if err != nil {
		t.Fatalf("AddTranscript(%q): %v", text, err)
	}
	return s
}

// finishedTranscription records a completed (or failed) machine transcription of a take.
func finishedTranscription(t *testing.T, r *SpeakingRepository, take domain.SpeakingTake, op, text string) domain.SpeakingTranscription {
	t.Helper()
	ctx := context.Background()
	w, _, _, err := r.StartTranscriptionRequest(ctx, domain.NewSpeakingTranscriptionRequest{OperationID: op, TakeID: take.ID,
		AudioMIME: take.AudioMIME, AudioSHA256: take.AudioSHA256, Now: speakingT0, Deadline: speakingT0.Add(time.Minute)})
	if err != nil {
		t.Fatalf("StartTranscriptionRequest: %v", err)
	}
	tr := domain.SpeakingTranscription{TakeID: take.ID, Status: domain.ListeningExerciseCompleted, Transcriber: "fake", Text: text}
	outcome := domain.ListeningOutcomeCompleted
	if text == "" {
		tr = domain.SpeakingTranscription{TakeID: take.ID, Status: domain.ListeningExerciseFailed, FailureCode: "provider_timeout", Transcriber: "fake"}
		outcome = domain.ListeningOutcomeFailed
	}
	_, stored, err := r.FinishTranscriptionRequest(ctx, w.ID, outcome, tr, speakingT0.Add(time.Second))
	if err != nil {
		t.Fatalf("FinishTranscriptionRequest: %v", err)
	}
	return stored
}

func tReq(op string, take domain.SpeakingTake, now time.Time, confirm bool) domain.NewSpeakingTranscriptionRequest {
	return domain.NewSpeakingTranscriptionRequest{OperationID: op, TakeID: take.ID, AudioMIME: take.AudioMIME, AudioSHA256: take.AudioSHA256,
		Now: now, Deadline: now.Add(time.Minute), ConfirmUnknownRetry: confirm}
}

func fReq(op string, transcript int64, now time.Time, confirm bool) domain.NewSpeakingFeedbackRequest {
	return domain.NewSpeakingFeedbackRequest{OperationID: op, TranscriptID: transcript, Now: now, Deadline: now.Add(time.Minute), ConfirmUnknownRetry: confirm}
}

func TestSpeakingExerciseRoundTripAndIdempotentStartPerPrompt(t *testing.T) {
	r := newTestSpeakingRepo(t)
	ctx := context.Background()
	e := mustSpeakingExercise(t, r, "p1")
	if e.ID == 0 || e.PromptID != "p1" || e.Title != "Se présenter" || e.Situation != "Vous rencontrez un voisin." || e.SecondsMin != 20 || e.SecondsMax != 60 ||
		len(e.Requirements) != 2 || e.Requirements[1] != "say where you live" || !e.CreatedAt.Equal(speakingT0) {
		t.Errorf("exercise = %+v", e)
	}
	again, replay, err := r.StartExercise(ctx, speakingExercise("p1"), speakingT0.Add(time.Hour))
	if err != nil || !replay || again.ID != e.ID || !again.CreatedAt.Equal(speakingT0) {
		t.Errorf("restart = %+v replay=%v err=%v", again, replay, err)
	}
	for name, mut := range map[string]func(*domain.SpeakingExercise){
		"title":        func(x *domain.SpeakingExercise) { x.Title = "Autre" },
		"situation":    func(x *domain.SpeakingExercise) { x.Situation = "Autre" },
		"seconds_min":  func(x *domain.SpeakingExercise) { x.SecondsMin = 10 },
		"seconds_max":  func(x *domain.SpeakingExercise) { x.SecondsMax = 90 },
		"requirements": func(x *domain.SpeakingExercise) { x.Requirements = []string{"say your name"} },
		"order":        func(x *domain.SpeakingExercise) { x.Requirements = []string{"say where you live", "say your name"} },
	} {
		x := speakingExercise("p1")
		mut(&x)
		if got, _, err := r.StartExercise(ctx, x, speakingT0); !errors.Is(err, domain.ErrSpeakingPromptConflict) || got.ID != e.ID {
			t.Errorf("changed %s = %+v, %v; want ErrSpeakingPromptConflict with the stored exercise", name, got, err)
		}
	}
	if _, err := r.GetExercise(ctx, e.ID+100); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("missing exercise = %v, want ErrNotFound", err)
	}
}

func TestSpeakingListExercisesNewestFirstAndEmptyIsNotNull(t *testing.T) {
	r := newTestSpeakingRepo(t)
	ctx := context.Background()
	if got, err := r.ListExercises(ctx); err != nil || got == nil || len(got) != 0 {
		t.Fatalf("empty = %#v, %v", got, err)
	}
	a := mustSpeakingExercise(t, r, "a")
	b := mustSpeakingExercise(t, r, "b")
	got, _ := r.ListExercises(ctx)
	if len(got) != 2 || got[0].ID != b.ID || got[1].ID != a.ID {
		t.Errorf("exercises = %+v", got)
	}
}

func TestSpeakingAddTakeNumbersTakesAndKeepsAudioMetadataOnly(t *testing.T) {
	r := newTestSpeakingRepo(t)
	ctx := context.Background()
	e := mustSpeakingExercise(t, r, "p1")
	other := mustSpeakingExercise(t, r, "p2")
	a := mustTake(t, r, e.ID, audioTake(0))
	b := mustTake(t, r, e.ID, audioTake(1))
	c := mustTake(t, r, other.ID, audioTake(2))
	if a.Number != 1 || b.Number != 2 || c.Number != 1 {
		t.Errorf("numbers = %d %d %d, want 1 2 1 (per exercise)", a.Number, b.Number, c.Number)
	}
	if a.ExerciseID != e.ID || a.AudioSource != domain.SpeakingAudioRecording || a.AudioMIME != "audio/webm" || a.AudioBytes != 1000 ||
		a.AudioSHA256 != audioTake(0).AudioSHA256 || a.DurationMS != 5000 || !a.CreatedAt.Equal(speakingT0) {
		t.Errorf("take = %+v", a)
	}
	got, err := r.GetTake(ctx, a.ID)
	if err != nil || got != a {
		t.Errorf("GetTake = %+v, %v", got, err)
	}
	list, err := r.ListTakes(ctx, e.ID)
	if err != nil || len(list) != 2 || list[0].ID != a.ID || list[1].ID != b.ID {
		t.Errorf("takes = %+v, %v", list, err)
	}
	if l, err := r.ListTakes(ctx, 9999); err != nil || l == nil || len(l) != 0 {
		t.Errorf("takes of no exercise = %#v, %v", l, err)
	}
	if _, _, err := r.AddTake(ctx, 9999, audioTake(5), speakingT0); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("take on a missing exercise = %v, want ErrNotFound", err)
	}
	if _, err := r.GetTake(ctx, 9999); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("missing take = %v, want ErrNotFound", err)
	}
	typed := mustTake(t, r, e.ID, typedTake())
	if typed.AudioSource != domain.SpeakingAudioNone || typed.AudioMIME != "" || typed.AudioSHA256 != "" || typed.AudioBytes != 0 || typed.DurationMS != 0 || typed.Number != 3 {
		t.Errorf("typed take = %+v", typed)
	}
}

func TestSpeakingAddTakeReplaysTheSameAudioAndRefusesChangedMetadata(t *testing.T) {
	r := newTestSpeakingRepo(t)
	ctx := context.Background()
	e := mustSpeakingExercise(t, r, "p1")
	other := mustSpeakingExercise(t, r, "p2")
	first := mustTake(t, r, e.ID, audioTake(0))
	got, replay, err := r.AddTake(ctx, e.ID, audioTake(0), speakingT0.Add(time.Hour))
	if err != nil || !replay || got.ID != first.ID {
		t.Fatalf("resend = %+v replay=%v err=%v", got, replay, err)
	}
	changed := audioTake(0)
	changed.DurationMS = 9999
	if got, replay, err := r.AddTake(ctx, e.ID, changed, speakingT0); !errors.Is(err, domain.ErrSpeakingTakeConflict) || replay || got.ID != first.ID {
		t.Errorf("same audio, other duration = %+v replay=%v err=%v; want ErrSpeakingTakeConflict", got, replay, err)
	}
	asFile := audioTake(0)
	asFile.AudioSource = domain.SpeakingAudioFile
	if _, _, err := r.AddTake(ctx, e.ID, asFile, speakingT0); !errors.Is(err, domain.ErrSpeakingTakeConflict) {
		t.Errorf("same audio, other source = %v, want ErrSpeakingTakeConflict", err)
	}
	// The same recording in another exercise is its own take.
	if _, replay, err := r.AddTake(ctx, other.ID, audioTake(0), speakingT0); err != nil || replay {
		t.Errorf("same audio in another exercise = replay %v, %v", replay, err)
	}
	if l, _ := r.ListTakes(ctx, e.ID); len(l) != 1 {
		t.Errorf("%d takes after a replay and conflicts, want 1", len(l))
	}
}

func TestSpeakingTypedTakeIsReusedUntilItsTranscriptIsConfirmed(t *testing.T) {
	r := newTestSpeakingRepo(t)
	ctx := context.Background()
	e := mustSpeakingExercise(t, r, "p1")
	first := mustTake(t, r, e.ID, typedTake())
	again, replay, err := r.AddTake(ctx, e.ID, typedTake(), speakingT0)
	if err != nil || !replay || again.ID != first.ID {
		t.Fatalf("second typed save = %+v replay=%v err=%v; want the empty typed take", again, replay, err)
	}
	mustSpeakingTranscript(t, r, first.ID, "Bonjour", nil)
	next, replay, err := r.AddTake(ctx, e.ID, typedTake(), speakingT0)
	if err != nil || replay || next.ID == first.ID || next.Number != 2 {
		t.Errorf("typed save after a confirmed transcript = %+v replay=%v err=%v; want take 2", next, replay, err)
	}
	// An audio take in between: the empty typed take is no longer the latest.
	e2 := mustSpeakingExercise(t, r, "p2")
	typed := mustTake(t, r, e2.ID, typedTake())
	mustTake(t, r, e2.ID, audioTake(7))
	later, replay, err := r.AddTake(ctx, e2.ID, typedTake(), speakingT0)
	if err != nil || replay || later.ID == typed.ID || later.Number != 3 {
		t.Errorf("typed save after an audio take = %+v replay=%v err=%v; want take 3", later, replay, err)
	}
}

func TestSpeakingAddTakeStopsAtTheMaximumNumberOfTakes(t *testing.T) {
	r := newTestSpeakingRepo(t)
	ctx := context.Background()
	e := mustSpeakingExercise(t, r, "p1")
	for i := 0; i < domain.MaxSpeakingTakes; i++ {
		mustTake(t, r, e.ID, audioTake(i))
	}
	if _, _, err := r.AddTake(ctx, e.ID, audioTake(100), speakingT0); !errors.Is(err, domain.ErrSpeakingTooManyTakes) {
		t.Errorf("take %d = %v, want ErrSpeakingTooManyTakes", domain.MaxSpeakingTakes+1, err)
	}
	// A resend of an existing recording is still a replay, not a refusal.
	if _, replay, err := r.AddTake(ctx, e.ID, audioTake(3), speakingT0); err != nil || !replay {
		t.Errorf("resend at the maximum = replay %v, %v", replay, err)
	}
	if l, _ := r.ListTakes(ctx, e.ID); len(l) != domain.MaxSpeakingTakes {
		t.Errorf("%d takes, want %d", len(l), domain.MaxSpeakingTakes)
	}
}

func TestSpeakingStartTranscriptionRequestChecksTheTakeAndTheAudioSent(t *testing.T) {
	r := newTestSpeakingRepo(t)
	ctx := context.Background()
	e := mustSpeakingExercise(t, r, "p1")
	take := mustTake(t, r, e.ID, audioTake(0))
	typed := mustTake(t, r, e.ID, typedTake())
	if _, _, _, err := r.StartTranscriptionRequest(ctx, tReq("op-1", typed, speakingT0, false)); !errors.Is(err, domain.ErrSpeakingNoAudio) {
		t.Errorf("typed take = %v, want ErrSpeakingNoAudio", err)
	}
	wrongSHA := tReq("op-1", take, speakingT0, false)
	wrongSHA.AudioSHA256 = strings.Repeat("a", 64)
	if _, _, _, err := r.StartTranscriptionRequest(ctx, wrongSHA); !errors.Is(err, domain.ErrValidation) {
		t.Errorf("other audio = %v, want ErrValidation", err)
	}
	wrongMIME := tReq("op-1", take, speakingT0, false)
	wrongMIME.AudioMIME = "audio/wav"
	if _, _, _, err := r.StartTranscriptionRequest(ctx, wrongMIME); !errors.Is(err, domain.ErrValidation) {
		t.Errorf("other audio type = %v, want ErrValidation", err)
	}
	missing := tReq("op-1", take, speakingT0, false)
	missing.TakeID = 9999
	if _, _, _, err := r.StartTranscriptionRequest(ctx, missing); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("missing take = %v, want ErrNotFound", err)
	}
	if l, _ := r.ListTranscriptionRequests(ctx, e.ID); len(l) != 0 {
		t.Errorf("refused starts wrote %d requests", len(l))
	}
	w, got, replay, err := r.StartTranscriptionRequest(ctx, tReq("op-1", take, speakingT0, false))
	if err != nil || replay || got == nil || got.ID != take.ID {
		t.Fatalf("start = %+v take=%+v replay=%v err=%v", w, got, replay, err)
	}
	if w.ExerciseID != e.ID || w.TakeID != take.ID || w.AudioSHA256 != take.AudioSHA256 || w.AfterUnknown || w.FinishedAt != nil || w.Outcome != "" ||
		w.TranscriptionID != nil || !w.DeadlineAt.Equal(speakingT0.Add(time.Minute)) {
		t.Errorf("request = %+v", w)
	}
	byOp, err := r.GetTranscriptionRequestByOperation(ctx, "op-1")
	if err != nil || byOp.ID != w.ID {
		t.Errorf("by operation = %+v, %v", byOp, err)
	}
	if _, err := r.GetTranscriptionRequestByOperation(ctx, "nope"); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("unknown operation = %v, want ErrNotFound", err)
	}
}

func TestSpeakingTranscriptionRequestKeyReplaysAndConflictsOnAnotherTakeOrAudio(t *testing.T) {
	r := newTestSpeakingRepo(t)
	ctx := context.Background()
	e := mustSpeakingExercise(t, r, "p1")
	a := mustTake(t, r, e.ID, audioTake(0))
	b := mustTake(t, r, e.ID, audioTake(1))
	first, _, _, err := r.StartTranscriptionRequest(ctx, tReq("op-1", a, speakingT0, false))
	if err != nil {
		t.Fatal(err)
	}
	got, take, replay, err := r.StartTranscriptionRequest(ctx, tReq("op-1", a, speakingT0.Add(5*time.Second), false))
	if err != nil || !replay || got.ID != first.ID || take == nil || take.ID != a.ID {
		t.Fatalf("replay = %+v take=%+v replay=%v err=%v", got, take, replay, err)
	}
	if _, _, _, err := r.StartTranscriptionRequest(ctx, tReq("op-1", b, speakingT0, false)); !errors.Is(err, domain.ErrSpeakingOperationConflict) {
		t.Errorf("key for another take = %v, want ErrSpeakingOperationConflict", err)
	}
	// The same recording saved in another exercise has the same SHA-256 but is another take.
	sameAudioElsewhere := mustTake(t, r, mustSpeakingExercise(t, r, "p2").ID, audioTake(0))
	if _, _, _, err := r.StartTranscriptionRequest(ctx, tReq("op-1", sameAudioElsewhere, speakingT0, false)); !errors.Is(err, domain.ErrSpeakingOperationConflict) {
		t.Errorf("key for the same audio in another exercise's take = %v, want ErrSpeakingOperationConflict", err)
	}
	otherAudio := tReq("op-1", a, speakingT0, false)
	otherAudio.AudioSHA256 = strings.Repeat("b", 64)
	if _, _, _, err := r.StartTranscriptionRequest(ctx, otherAudio); !errors.Is(err, domain.ErrSpeakingOperationConflict) {
		t.Errorf("key for other audio = %v, want ErrSpeakingOperationConflict", err)
	}
	if l, _ := r.ListTranscriptionRequests(ctx, e.ID); len(l) != 1 {
		t.Errorf("%d requests, want 1", len(l))
	}
}

func TestSpeakingTranscriptionRequestRulesInProgressBlocksTheExerciseUnknownBlocksTheTake(t *testing.T) {
	r := newTestSpeakingRepo(t)
	ctx := context.Background()
	e := mustSpeakingExercise(t, r, "p1")
	other := mustSpeakingExercise(t, r, "p2")
	a := mustTake(t, r, e.ID, audioTake(0))
	b := mustTake(t, r, e.ID, audioTake(1))
	c := mustTake(t, r, other.ID, audioTake(2))
	first, _, _, err := r.StartTranscriptionRequest(ctx, tReq("op-1", a, speakingT0, false))
	if err != nil {
		t.Fatal(err)
	}
	during := speakingT0.Add(30 * time.Second)
	// In progress: any take of the same exercise is blocked, even with a confirmation.
	for _, confirm := range []bool{false, true} {
		if latest, _, _, err := r.StartTranscriptionRequest(ctx, tReq("op-2", b, during, confirm)); !errors.Is(err, domain.ErrSpeakingRequestInProgress) || latest.ID != first.ID {
			t.Errorf("take b while a runs (confirm=%v) = %+v, %v; want ErrSpeakingRequestInProgress", confirm, latest, err)
		}
	}
	// Another exercise is independent.
	if _, _, _, err := r.StartTranscriptionRequest(ctx, tReq("op-c", c, during, false)); err != nil {
		t.Errorf("take of another exercise = %v", err)
	}
	// After the deadline the unfinished request is unknown: the same take needs a confirmation, another take does not.
	after := speakingT0.Add(time.Minute)
	if latest, _, _, err := r.StartTranscriptionRequest(ctx, tReq("op-3", a, after, false)); !errors.Is(err, domain.ErrSpeakingOutcomeUnknown) || latest.ID != first.ID {
		t.Errorf("same take after unknown = %+v, %v; want ErrSpeakingOutcomeUnknown", latest, err)
	}
	if _, _, replay, err := r.StartTranscriptionRequest(ctx, tReq("op-4", b, after, false)); err != nil || replay {
		t.Errorf("another take after an unknown request = replay %v, %v; want a new request", replay, err)
	}
	// b's request is now running; finish it, then a can be retried with confirmation.
	bw, _ := r.GetTranscriptionRequestByOperation(ctx, "op-4")
	if _, _, err := r.FinishTranscriptionRequest(ctx, bw.ID, domain.ListeningOutcomeFailed,
		domain.SpeakingTranscription{TakeID: b.ID, Status: domain.ListeningExerciseFailed, FailureCode: "provider_unavailable", Transcriber: "fake"}, after.Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	retry, _, replay, err := r.StartTranscriptionRequest(ctx, tReq("op-5", a, after.Add(2*time.Second), true))
	if err != nil || replay || !retry.AfterUnknown {
		t.Errorf("confirmed retry = %+v replay=%v err=%v; want AfterUnknown", retry, replay, err)
	}
}

func TestSpeakingFinishTranscriptionRequestStoresOnceAndKeepsFailuresWithoutText(t *testing.T) {
	r := newTestSpeakingRepo(t)
	ctx := context.Background()
	e := mustSpeakingExercise(t, r, "p1")
	take := mustTake(t, r, e.ID, audioTake(0))
	ok := finishedTranscription(t, r, take, "op-1", "Bonjour, je suis Léa.")
	if ok.Status != domain.ListeningExerciseCompleted || ok.Text != "Bonjour, je suis Léa." || ok.Transcriber != "fake" || ok.TakeID != take.ID || ok.FailureCode != "" {
		t.Errorf("completed transcription = %+v", ok)
	}
	failed := finishedTranscription(t, r, take, "op-2", "")
	if failed.Status != domain.ListeningExerciseFailed || failed.FailureCode != "provider_timeout" || failed.Text != "" {
		t.Errorf("failed transcription = %+v", failed)
	}
	w, _ := r.GetTranscriptionRequestByOperation(ctx, "op-1")
	if w.Outcome != domain.ListeningOutcomeCompleted || w.FinishedAt == nil || w.TranscriptionID == nil || *w.TranscriptionID != ok.ID ||
		w.State(speakingT0.Add(time.Hour)) != domain.ListeningOutcomeCompleted {
		t.Errorf("finished request = %+v", w)
	}
	before, _ := r.ListTranscriptions(ctx, e.ID)
	if _, _, err := r.FinishTranscriptionRequest(ctx, w.ID, domain.ListeningOutcomeCompleted,
		domain.SpeakingTranscription{TakeID: take.ID, Status: domain.ListeningExerciseCompleted, Transcriber: "fake", Text: "autre"}, speakingT0); err == nil {
		t.Error("a request was finished twice")
	}
	if _, _, err := r.FinishTranscriptionRequest(ctx, 9999, domain.ListeningOutcomeCompleted,
		domain.SpeakingTranscription{TakeID: take.ID, Status: domain.ListeningExerciseCompleted, Transcriber: "fake", Text: "x"}, speakingT0); err == nil {
		t.Error("a request that does not exist was finished")
	}
	after, _ := r.ListTranscriptions(ctx, e.ID)
	if len(after) != len(before) || len(after) != 2 {
		t.Errorf("transcriptions = %d before / %d after refused finishes, want 2 and 2 (the insert must roll back)", len(before), len(after))
	}
	// Newest first, and only this exercise's.
	if after[0].ID != failed.ID || after[1].ID != ok.ID {
		t.Errorf("transcriptions not newest first: %+v", after)
	}
	if got, err := r.GetTranscription(ctx, ok.ID); err != nil || got.Text != ok.Text {
		t.Errorf("GetTranscription = %+v, %v", got, err)
	}
	if _, err := r.GetTranscription(ctx, 9999); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("missing transcription = %v, want ErrNotFound", err)
	}
	if l, err := r.ListTranscriptions(ctx, 9999); err != nil || l == nil || len(l) != 0 {
		t.Errorf("transcriptions of no exercise = %#v, %v", l, err)
	}
}

func TestSpeakingTranscriptOriginsAndVersionsAreAppendOnly(t *testing.T) {
	r := newTestSpeakingRepo(t)
	ctx := context.Background()
	e := mustSpeakingExercise(t, r, "p1")
	take := mustTake(t, r, e.ID, audioTake(0))
	machine := finishedTranscription(t, r, take, "op-1", "Bonjour je suis Léa")

	v1 := mustSpeakingTranscript(t, r, take.ID, "Bonjour je suis Léa", &machine.ID)
	if v1.Version != 1 || v1.Origin != domain.SpeakingTranscriptFromTranscription || v1.TranscriptionID == nil || *v1.TranscriptionID != machine.ID {
		t.Errorf("v1 = %+v, want origin transcription linked to the machine transcript", v1)
	}
	v2 := mustSpeakingTranscript(t, r, take.ID, "Bonjour, je suis Léa.", &machine.ID)
	if v2.Version != 2 || v2.Origin != domain.SpeakingTranscriptCorrected || v2.TranscriptionID == nil {
		t.Errorf("v2 = %+v, want corrected, still linked", v2)
	}
	v3 := mustSpeakingTranscript(t, r, take.ID, "Bonjour, je m'appelle Léa.", nil)
	if v3.Version != 3 || v3.Origin != domain.SpeakingTranscriptCorrected || v3.TranscriptionID != nil || v3.WordCount != 4 {
		t.Errorf("v3 = %+v, want corrected with no link and 4 words", v3)
	}
	// Re-confirming the latest wording saves nothing and names the latest version.
	got, err := r.AddTranscript(ctx, take.ID, "Bonjour, je m'appelle Léa.", 4, nil, speakingT0)
	if !errors.Is(err, domain.ErrSpeakingTranscriptUnchanged) || got.ID != v3.ID {
		t.Errorf("unchanged = %+v, %v; want ErrSpeakingTranscriptUnchanged with v3", got, err)
	}
	// An older wording is not "unchanged": only the latest version is compared.
	v4 := mustSpeakingTranscript(t, r, take.ID, "Bonjour je suis Léa", nil)
	if v4.Version != 4 {
		t.Errorf("returning to an older wording = %+v, want version 4", v4)
	}
	// A typed-only take starts as typed.
	typed := mustTake(t, r, e.ID, typedTake())
	if first := mustSpeakingTranscript(t, r, typed.ID, "Salut", nil); first.Origin != domain.SpeakingTranscriptTyped || first.Version != 1 {
		t.Errorf("typed first = %+v", first)
	}
	if _, err := r.AddTranscript(ctx, 9999, "x", 1, nil, speakingT0); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("transcript of a missing take = %v, want ErrNotFound", err)
	}
	all, err := r.ListTranscripts(ctx, e.ID)
	if err != nil || len(all) != 5 || all[0].Version != 1 || all[3].Version != 4 || all[4].TakeID != typed.ID {
		t.Errorf("transcripts = %+v, %v; want take 1's versions in order, then take 2", all, err)
	}
	if got, err := r.GetTranscript(ctx, v2.ID); err != nil || got.Text != "Bonjour, je suis Léa." {
		t.Errorf("GetTranscript = %+v, %v", got, err)
	}
	if _, err := r.GetTranscript(ctx, 9999); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("missing transcript = %v, want ErrNotFound", err)
	}
	if l, err := r.ListTranscripts(ctx, 9999); err != nil || l == nil || len(l) != 0 {
		t.Errorf("transcripts of no exercise = %#v, %v", l, err)
	}
}

func TestSpeakingTranscriptLinksOnlyToACompletedTranscriptionOfTheSameTake(t *testing.T) {
	r := newTestSpeakingRepo(t)
	ctx := context.Background()
	e := mustSpeakingExercise(t, r, "p1")
	a := mustTake(t, r, e.ID, audioTake(0))
	b := mustTake(t, r, e.ID, audioTake(1))
	failed := finishedTranscription(t, r, a, "op-1", "")
	ofB := finishedTranscription(t, r, b, "op-2", "autre prise")
	for name, id := range map[string]int64{"failed transcription": failed.ID, "transcription of another take": ofB.ID} {
		if _, err := r.AddTranscript(ctx, a.ID, "texte", 1, &id, speakingT0); !errors.Is(err, domain.ErrValidation) {
			t.Errorf("%s = %v, want ErrValidation", name, err)
		}
	}
	missing := int64(9999)
	if _, err := r.AddTranscript(ctx, a.ID, "texte", 1, &missing, speakingT0); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("missing transcription = %v, want ErrNotFound", err)
	}
	if l, _ := r.ListTranscripts(ctx, e.ID); len(l) != 0 {
		t.Errorf("refused confirmations stored %d transcripts", len(l))
	}
}

func TestSpeakingTranscriptVersionsStopAtTheMaximum(t *testing.T) {
	r := newTestSpeakingRepo(t)
	ctx := context.Background()
	e := mustSpeakingExercise(t, r, "p1")
	take := mustTake(t, r, e.ID, typedTake())
	for i := 1; i <= domain.MaxSpeakingTranscriptVersions; i++ {
		mustSpeakingTranscript(t, r, take.ID, fmt.Sprintf("version %d", i), nil)
	}
	if _, err := r.AddTranscript(ctx, take.ID, "one more", 2, nil, speakingT0); !errors.Is(err, domain.ErrSpeakingTooManyVersions) {
		t.Errorf("version %d = %v, want ErrSpeakingTooManyVersions", domain.MaxSpeakingTranscriptVersions+1, err)
	}
	if l, _ := r.ListTranscripts(ctx, e.ID); len(l) != domain.MaxSpeakingTranscriptVersions {
		t.Errorf("%d versions stored", len(l))
	}
}

func TestSpeakingFeedbackRequestReplaysAndConflictsOnAnotherTranscript(t *testing.T) {
	r := newTestSpeakingRepo(t)
	ctx := context.Background()
	e := mustSpeakingExercise(t, r, "p1")
	take := mustTake(t, r, e.ID, typedTake())
	v1 := mustSpeakingTranscript(t, r, take.ID, "un", nil)
	v2 := mustSpeakingTranscript(t, r, take.ID, "deux", nil)
	first, s, replay, err := r.StartFeedbackRequest(ctx, fReq("op-1", v1.ID, speakingT0, false))
	if err != nil || replay || s == nil || s.ID != v1.ID {
		t.Fatalf("start = %+v transcript=%+v replay=%v err=%v", first, s, replay, err)
	}
	if first.ExerciseID != e.ID || first.TranscriptID != v1.ID || first.AfterUnknown || first.FinishedAt != nil || first.FeedbackID != nil {
		t.Errorf("request = %+v", first)
	}
	got, _, replay, err := r.StartFeedbackRequest(ctx, fReq("op-1", v1.ID, speakingT0.Add(5*time.Second), false))
	if err != nil || !replay || got.ID != first.ID {
		t.Errorf("replay = %+v replay=%v err=%v", got, replay, err)
	}
	if _, _, _, err := r.StartFeedbackRequest(ctx, fReq("op-1", v2.ID, speakingT0, false)); !errors.Is(err, domain.ErrSpeakingOperationConflict) {
		t.Errorf("key for another transcript = %v, want ErrSpeakingOperationConflict", err)
	}
	if _, _, _, err := r.StartFeedbackRequest(ctx, fReq("op-9", 9999, speakingT0, false)); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("missing transcript = %v, want ErrNotFound", err)
	}
	if byOp, err := r.GetFeedbackRequestByOperation(ctx, "op-1"); err != nil || byOp.ID != first.ID {
		t.Errorf("by operation = %+v, %v", byOp, err)
	}
	if _, err := r.GetFeedbackRequestByOperation(ctx, "nope"); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("unknown operation = %v, want ErrNotFound", err)
	}
	if l, _ := r.ListFeedbackRequests(ctx, e.ID); len(l) != 1 {
		t.Errorf("%d requests, want 1", len(l))
	}
}

func TestSpeakingFeedbackRequestRulesInProgressBlocksTheExerciseUnknownBlocksOnlyThatVersion(t *testing.T) {
	r := newTestSpeakingRepo(t)
	ctx := context.Background()
	e := mustSpeakingExercise(t, r, "p1")
	other := mustSpeakingExercise(t, r, "p2")
	take := mustTake(t, r, e.ID, typedTake())
	v1 := mustSpeakingTranscript(t, r, take.ID, "un", nil)
	v2 := mustSpeakingTranscript(t, r, take.ID, "deux", nil)
	otherTake := mustTake(t, r, other.ID, typedTake())
	o1 := mustSpeakingTranscript(t, r, otherTake.ID, "autre", nil)

	first, _, _, err := r.StartFeedbackRequest(ctx, fReq("op-1", v1.ID, speakingT0, false))
	if err != nil {
		t.Fatal(err)
	}
	during := speakingT0.Add(30 * time.Second)
	for _, confirm := range []bool{false, true} {
		if latest, _, _, err := r.StartFeedbackRequest(ctx, fReq("op-2", v2.ID, during, confirm)); !errors.Is(err, domain.ErrSpeakingRequestInProgress) || latest.ID != first.ID {
			t.Errorf("v2 while v1 runs (confirm=%v) = %+v, %v; want ErrSpeakingRequestInProgress", confirm, latest, err)
		}
	}
	if _, _, _, err := r.StartFeedbackRequest(ctx, fReq("op-o", o1.ID, during, false)); err != nil {
		t.Errorf("another exercise = %v", err)
	}
	after := speakingT0.Add(time.Minute)
	if latest, _, _, err := r.StartFeedbackRequest(ctx, fReq("op-3", v1.ID, after, false)); !errors.Is(err, domain.ErrSpeakingOutcomeUnknown) || latest.ID != first.ID {
		t.Errorf("v1 after an unknown outcome = %+v, %v; want ErrSpeakingOutcomeUnknown", latest, err)
	}
	// A new version is a new input: it needs no confirmation.
	second, _, replay, err := r.StartFeedbackRequest(ctx, fReq("op-4", v2.ID, after, false))
	if err != nil || replay || second.AfterUnknown {
		t.Fatalf("v2 after v1 went unknown = %+v replay=%v err=%v", second, replay, err)
	}
	if _, _, err := r.FinishFeedbackRequest(ctx, second.ID, domain.ListeningOutcomeFailed,
		domain.SpeakingFeedback{ExerciseID: e.ID, TranscriptID: v2.ID, Status: domain.ListeningExerciseFailed, FailureCode: "invalid_output", Generator: "fake"}, after.Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	retry, _, replay, err := r.StartFeedbackRequest(ctx, fReq("op-5", v1.ID, after.Add(2*time.Second), true))
	if err != nil || replay || !retry.AfterUnknown {
		t.Errorf("confirmed retry of v1 = %+v replay=%v err=%v; want AfterUnknown", retry, replay, err)
	}
}

func TestSpeakingFinishFeedbackRequestStoresGroundedContentOnceAndRollsBackARefusal(t *testing.T) {
	r := newTestSpeakingRepo(t)
	ctx := context.Background()
	e := mustSpeakingExercise(t, r, "p1")
	take := mustTake(t, r, e.ID, typedTake())
	v1 := mustSpeakingTranscript(t, r, take.ID, "Je vais à la école", nil)
	w, _, _, err := r.StartFeedbackRequest(ctx, fReq("op-1", v1.ID, speakingT0, false))
	if err != nil {
		t.Fatal(err)
	}
	start := 8
	content := &domain.SpeakingFeedbackContent{
		TaskFulfilment: domain.WritingTaskFulfilment{Rating: "partly_met", CommentEN: "ok", CommentZH: "好"},
		Clarity:        domain.WritingComment{CommentEN: "clear", CommentZH: "清楚"},
		Improvements: []domain.SpeakingImprovement{{Quote: "la école", Category: "grammar", HintEN: "h", HintZH: "提", Suggestion: "l'école",
			ReasonEN: "elision", ReasonZH: "省音", Grounding: "located", Start: &start}},
	}
	at := speakingT0.Add(10 * time.Second)
	done, fb, err := r.FinishFeedbackRequest(ctx, w.ID, domain.ListeningOutcomeCompleted,
		domain.SpeakingFeedback{ExerciseID: e.ID, TranscriptID: v1.ID, Status: domain.ListeningExerciseCompleted, Generator: "fake", Content: content}, at)
	if err != nil {
		t.Fatal(err)
	}
	if done.Outcome != domain.ListeningOutcomeCompleted || done.FeedbackID == nil || *done.FeedbackID != fb.ID || done.FinishedAt == nil || !done.FinishedAt.Equal(at) {
		t.Errorf("finished request = %+v", done)
	}
	if fb.Content == nil || fb.Content.TaskFulfilment.Rating != "partly_met" || fb.Content.Clarity.CommentZH != "清楚" || len(fb.Content.Improvements) != 1 ||
		fb.Content.Improvements[0].Start == nil || *fb.Content.Improvements[0].Start != 8 || fb.Content.Improvements[0].Suggestion != "l'école" || fb.TranscriptID != v1.ID || fb.ExerciseID != e.ID {
		t.Errorf("feedback = %+v", fb)
	}
	if _, _, err := r.FinishFeedbackRequest(ctx, w.ID, domain.ListeningOutcomeCompleted,
		domain.SpeakingFeedback{ExerciseID: e.ID, TranscriptID: v1.ID, Status: domain.ListeningExerciseCompleted, Generator: "fake", Content: content}, at); err == nil {
		t.Error("a feedback request was finished twice")
	}
	if _, _, err := r.FinishFeedbackRequest(ctx, 9999, domain.ListeningOutcomeCompleted,
		domain.SpeakingFeedback{ExerciseID: e.ID, TranscriptID: v1.ID, Status: domain.ListeningExerciseCompleted, Generator: "fake", Content: content}, at); err == nil {
		t.Error("a feedback request that does not exist was finished")
	}
	if l, _ := r.ListFeedback(ctx, e.ID); len(l) != 1 {
		t.Errorf("%d feedback rows after refused finishes, want 1 (the insert must roll back)", len(l))
	}
}

func TestSpeakingFeedbackFailureKeepsCodeAndNoContentAndListsNewestFirst(t *testing.T) {
	r := newTestSpeakingRepo(t)
	ctx := context.Background()
	e := mustSpeakingExercise(t, r, "p1")
	other := mustSpeakingExercise(t, r, "p2")
	take := mustTake(t, r, e.ID, typedTake())
	v1 := mustSpeakingTranscript(t, r, take.ID, "un", nil)
	if l, err := r.ListFeedback(ctx, e.ID); err != nil || l == nil || len(l) != 0 {
		t.Errorf("no feedback = %#v, %v", l, err)
	}
	if l, err := r.ListFeedbackRequests(ctx, e.ID); err != nil || l == nil || len(l) != 0 {
		t.Errorf("no requests = %#v, %v", l, err)
	}
	var ids []int64
	for i, op := range []string{"op-1", "op-2"} {
		now := speakingT0.Add(time.Duration(i) * time.Hour)
		w, _, _, err := r.StartFeedbackRequest(ctx, fReq(op, v1.ID, now, false))
		if err != nil {
			t.Fatal(err)
		}
		_, fb, err := r.FinishFeedbackRequest(ctx, w.ID, domain.ListeningOutcomeFailed,
			domain.SpeakingFeedback{ExerciseID: e.ID, TranscriptID: v1.ID, Status: domain.ListeningExerciseFailed, FailureCode: "provider_timeout", Generator: "fake"}, now.Add(time.Second))
		if err != nil {
			t.Fatal(err)
		}
		if fb.Content != nil || fb.FailureCode != "provider_timeout" || fb.Status != domain.ListeningExerciseFailed {
			t.Errorf("failed feedback = %+v", fb)
		}
		ids = append(ids, fb.ID)
	}
	l, _ := r.ListFeedback(ctx, e.ID)
	if len(l) != 2 || l[0].ID != ids[1] || l[1].ID != ids[0] {
		t.Errorf("feedback = %+v, want newest first", l)
	}
	reqs, _ := r.ListFeedbackRequests(ctx, e.ID)
	if len(reqs) != 2 || reqs[0].ID < reqs[1].ID {
		t.Errorf("requests = %+v, want newest first", reqs)
	}
	if l, _ := r.ListFeedback(ctx, other.ID); len(l) != 0 {
		t.Error("another exercise lists this feedback")
	}
	if got, err := r.GetFeedback(ctx, ids[0]); err != nil || got.FailureCode != "provider_timeout" {
		t.Errorf("GetFeedback = %+v, %v", got, err)
	}
	if _, err := r.GetFeedback(ctx, 9999); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("missing feedback = %v, want ErrNotFound", err)
	}
}

func TestSpeakingReadsRefuseCorruptStoredJSON(t *testing.T) {
	r := newTestSpeakingRepo(t)
	ctx := context.Background()
	e := mustSpeakingExercise(t, r, "p1")
	take := mustTake(t, r, e.ID, typedTake())
	v1 := mustSpeakingTranscript(t, r, take.ID, "un", nil)
	w, _, _, _ := r.StartFeedbackRequest(ctx, fReq("op-1", v1.ID, speakingT0, false))
	content := &domain.SpeakingFeedbackContent{}
	_, fb, err := r.FinishFeedbackRequest(ctx, w.ID, domain.ListeningOutcomeCompleted,
		domain.SpeakingFeedback{ExerciseID: e.ID, TranscriptID: v1.ID, Status: domain.ListeningExerciseCompleted, Generator: "fake", Content: content}, speakingT0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := r.db.Exec(`UPDATE speaking_feedback SET content = 'nope'`); err != nil {
		t.Fatal(err)
	}
	if _, err := r.GetFeedback(ctx, fb.ID); err == nil {
		t.Error("corrupt feedback was read")
	}
	if _, err := r.db.Exec(`UPDATE speaking_exercises SET requirements = 'nope'`); err != nil {
		t.Fatal(err)
	}
	if _, err := r.GetExercise(ctx, e.ID); err == nil {
		t.Error("corrupt exercise requirements were read")
	}
}
