package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"french-learning-app/internal/domain"
)

var dailyT0 = time.Date(2026, 12, 7, 9, 0, 0, 0, time.UTC)

type dailyRig struct {
	db        *sql.DB
	repo      *ListeningRepository
	noticeRun int64
}

func newDailyRig(t *testing.T) *dailyRig {
	t.Helper()
	db, err := Open(filepath.Join(t.TempDir(), "daily.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	return &dailyRig{db: db, repo: NewListeningRepository(db)}
}

func (r *dailyRig) count(t *testing.T, query string, args ...any) int {
	t.Helper()
	var n int
	if err := r.db.QueryRow(query, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func okReport() domain.ListeningPullReport {
	return domain.ListeningPullReport{SourceOutcome: domain.ListeningSourceOK, PrepareOutcome: "disabled", NotifyOutcome: "disabled"}
}

func segs() []domain.TranscriptSegment {
	return []domain.TranscriptSegment{{Index: 1, Text: "Bonjour."}, {Index: 2, Text: "Je m'appelle Léa."}}
}

// material saves a YouTube material with transcript version 1.
func (r *dailyRig) material(t *testing.T, videoID string) (domain.ListeningMaterial, domain.ListeningTranscript) {
	t.Helper()
	m, tr, err := r.repo.CreateMaterial(context.Background(),
		domain.ListeningMaterial{SourceKind: domain.ListeningSourceYouTube, VideoID: videoID, SourceURL: domain.YouTubeWatchURL(videoID), Title: "t " + videoID}, segs(), false)
	if err != nil || tr == nil {
		t.Fatalf("CreateMaterial: %v", err)
	}
	return m, *tr
}

// playlisted records the material's video as a playlist item of a fresh run.
func (r *dailyRig) playlisted(t *testing.T, videoID string) (domain.ListeningMaterial, domain.ListeningTranscript, domain.ListeningPullRun) {
	t.Helper()
	m, tr := r.material(t, videoID)
	run, _, err := r.repo.StartPullRun(context.Background(), "run-"+videoID, "manual", dailyT0, dailyT0.Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := r.repo.RecordPlaylistItem(context.Background(), run.ID, "PL1", domain.PlaylistItem{VideoID: videoID, Title: "t"}, dailyT0); err != nil {
		t.Fatal(err)
	}
	// Finish the run so that the next helper call may start another one.
	if _, err := r.repo.FinishPullRun(context.Background(), run.ID, okReport(), dailyT0); err != nil {
		t.Fatal(err)
	}
	return m, tr, run
}

func (r *dailyRig) pullPrep(op string, m domain.ListeningMaterial, run domain.ListeningPullRun, day string, now time.Time) domain.NewListeningPreparation {
	id := run.ID
	return domain.NewListeningPreparation{OperationID: op, MaterialID: m.ID, Trigger: domain.ListeningTriggerPull, PullRunID: &id, PullDay: day, Now: now, Deadline: now.Add(5 * time.Minute)}
}

func explicitPrep(op string, m domain.ListeningMaterial, now time.Time) domain.NewListeningPreparation {
	return domain.NewListeningPreparation{OperationID: op, MaterialID: m.ID, Trigger: domain.ListeningTriggerExplicit, Now: now, Deadline: now.Add(5 * time.Minute)}
}

func completedExercise(m domain.ListeningMaterial, tr domain.ListeningTranscript) domain.ListeningExercise {
	return domain.ListeningExercise{MaterialID: m.ID, TranscriptID: tr.ID, Status: domain.ListeningExerciseCompleted, Generator: "fake:gen",
		Content: &domain.ListeningExerciseContent{Items: []domain.ListeningItem{}, Annotations: []domain.ListeningAnnotation{}}}
}

// ---- pull runs ----

func TestStartPullRunRecordsARunAndReplaysItsOperationKey(t *testing.T) {
	r := newDailyRig(t)
	ctx := context.Background()
	run, replay, err := r.repo.StartPullRun(ctx, "op-1", "scheduled", dailyT0, dailyT0.Add(time.Hour))
	if err != nil || replay {
		t.Fatalf("start: replay=%v err=%v", replay, err)
	}
	if run.OperationID != "op-1" || run.Trigger != "scheduled" || run.Status != "running" || !run.StartedAt.Equal(dailyT0) ||
		!run.LeaseExpiresAt.Equal(dailyT0.Add(time.Hour)) || run.FinishedAt != nil || run.SourceOutcome != "" {
		t.Errorf("run = %+v", run)
	}
	again, replay, err := r.repo.StartPullRun(ctx, "op-1", "manual", dailyT0.Add(2*time.Hour), dailyT0.Add(3*time.Hour))
	if err != nil || !replay || again.ID != run.ID || again.Trigger != "scheduled" {
		t.Fatalf("replay = %+v replay=%v err=%v", again, replay, err)
	}
	if n := r.count(t, `SELECT COUNT(*) FROM listening_pull_runs`); n != 1 {
		t.Errorf("runs = %d after a replay, want 1", n)
	}
}

func TestStartPullRunRefusesWhileALiveRunHoldsTheLeaseAndInterruptsAnExpiredOne(t *testing.T) {
	r := newDailyRig(t)
	ctx := context.Background()
	first, _, err := r.repo.StartPullRun(ctx, "op-1", "manual", dailyT0, dailyT0.Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	busy, replay, err := r.repo.StartPullRun(ctx, "op-2", "manual", dailyT0.Add(59*time.Minute), dailyT0.Add(2*time.Hour))
	if !errors.Is(err, domain.ErrListeningPullBusy) || replay || busy.ID != first.ID {
		t.Fatalf("live lease: run %+v replay=%v err=%v, want ErrListeningPullBusy naming the running run", busy, replay, err)
	}
	if n := r.count(t, `SELECT COUNT(*) FROM listening_pull_runs`); n != 1 {
		t.Errorf("a refused start wrote a row: %d runs", n)
	}
	// At the lease expiry instant the lease is over (not "Before").
	second, replay, err := r.repo.StartPullRun(ctx, "op-2", "manual", dailyT0.Add(time.Hour), dailyT0.Add(2*time.Hour))
	if err != nil || replay || second.ID == first.ID || second.Status != "running" {
		t.Fatalf("expired lease: %+v replay=%v err=%v", second, replay, err)
	}
	old, err := r.repo.GetPullRunByOperation(ctx, "op-1")
	if err != nil || old.Status != "interrupted" || old.FinishedAt == nil || !old.FinishedAt.Equal(dailyT0.Add(time.Hour)) {
		t.Errorf("old run = %+v err %v, want interrupted and finished at the takeover time", old, err)
	}
}

func TestFinishPullRunStoresTheReportOnceAndAnInterruptedRunCannotFinish(t *testing.T) {
	r := newDailyRig(t)
	ctx := context.Background()
	run, _, _ := r.repo.StartPullRun(ctx, "op-1", "manual", dailyT0, dailyT0.Add(time.Hour))
	rep := domain.ListeningPullReport{SourceOutcome: domain.ListeningSourceOK, ItemsSeen: 5, MaterialsCreated: 2, ItemsKnown: 2, ItemsSkipped: 1, PrepareOutcome: "completed", NotifyOutcome: "sent"}
	done, err := r.repo.FinishPullRun(ctx, run.ID, rep, dailyT0.Add(time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	if done.Status != "finished" || done.FinishedAt == nil || !done.FinishedAt.Equal(dailyT0.Add(time.Minute)) || done.SourceOutcome != "ok" || done.SourceFailure != "" ||
		done.ItemsSeen != 5 || done.MaterialsCreated != 2 || done.ItemsKnown != 2 || done.ItemsSkipped != 1 || done.PrepareOutcome != "completed" || done.NotifyOutcome != "sent" {
		t.Errorf("finished run = %+v", done)
	}
	if _, err := r.repo.FinishPullRun(ctx, run.ID, rep, dailyT0.Add(2*time.Minute)); !errors.Is(err, domain.ErrListeningPullLeaseLost) {
		t.Errorf("second finish = %v, want ErrListeningPullLeaseLost", err)
	}
	// A run another process took over (marked interrupted) must not be finished.
	run2, _, _ := r.repo.StartPullRun(ctx, "op-2", "manual", dailyT0.Add(time.Hour), dailyT0.Add(2*time.Hour))
	if _, _, err := r.repo.StartPullRun(ctx, "op-3", "manual", dailyT0.Add(3*time.Hour), dailyT0.Add(4*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if _, err := r.repo.FinishPullRun(ctx, run2.ID, rep, dailyT0.Add(3*time.Hour)); !errors.Is(err, domain.ErrListeningPullLeaseLost) {
		t.Errorf("finishing an interrupted run = %v, want ErrListeningPullLeaseLost", err)
	}
	failed, _, _ := r.repo.StartPullRun(ctx, "op-4", "manual", dailyT0.Add(5*time.Hour), dailyT0.Add(6*time.Hour))
	got, err := r.repo.FinishPullRun(ctx, failed.ID, domain.ListeningPullReport{SourceOutcome: domain.ListeningSourceFailed, SourceFailure: domain.ListeningSourceTimeout, PrepareOutcome: "disabled", NotifyOutcome: "disabled"}, dailyT0.Add(5*time.Hour))
	if err != nil || got.SourceFailure != domain.ListeningSourceTimeout {
		t.Errorf("failure code = %+v err %v", got, err)
	}
}

func TestLatestPullRunIsNilWhenNoneThenTheNewestWithItsAttempts(t *testing.T) {
	r := newDailyRig(t)
	ctx := context.Background()
	if got, err := r.repo.LatestPullRun(ctx); err != nil || got != nil {
		t.Fatalf("no runs: %+v, %v; want nil, nil", got, err)
	}
	if _, err := r.repo.GetPullRunByOperation(ctx, "nope"); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("unknown operation = %v, want ErrNotFound", err)
	}
	m, tr, run := r.playlisted(t, "aaaaaaaaaaa")
	prep, _, _, err := r.repo.StartPreparation(ctx, r.pullPrep("prep", m, run, "2026-12-07", dailyT0))
	if err != nil {
		t.Fatal(err)
	}
	_, ex, err := r.repo.FinishPreparation(ctx, prep.ID, domain.ListeningOutcomeCompleted, completedExercise(m, tr), dailyT0.Add(time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	runID := run.ID
	if _, _, err := r.repo.StartNotification(ctx, domain.NewListeningNotification{OperationID: "n", ExerciseID: ex.ID, Channel: "telegram", Trigger: domain.ListeningTriggerPull, PullRunID: &runID, Now: dailyT0, Deadline: dailyT0.Add(time.Minute)}); err != nil {
		t.Fatal(err)
	}
	got, err := r.repo.LatestPullRun(ctx)
	if err != nil || got == nil || got.ID != run.ID {
		t.Fatalf("latest = %+v err %v", got, err)
	}
	if got.Preparation == nil || got.Preparation.ID != prep.ID || got.Notification == nil || got.Notification.ExerciseID != ex.ID {
		t.Errorf("attempts not attached: prep %+v notification %+v", got.Preparation, got.Notification)
	}
	// A newer run is the latest, and it has no attempts.
	r.repo.FinishPullRun(ctx, run.ID, okReport(), dailyT0.Add(time.Minute))
	newer, _, _ := r.repo.StartPullRun(ctx, "newer", "manual", dailyT0.Add(time.Hour), dailyT0.Add(2*time.Hour))
	got, _ = r.repo.LatestPullRun(ctx)
	if got.ID != newer.ID || got.Preparation != nil || got.Notification != nil {
		t.Errorf("latest = %+v, want the newer run without attempts", got)
	}
}

// ---- playlist items ----

func TestRecordPlaylistItemRefusesABadVideoIDOrTitleBeforeWriting(t *testing.T) {
	r := newDailyRig(t)
	ctx := context.Background()
	run, _, _ := r.repo.StartPullRun(ctx, "op", "manual", dailyT0, dailyT0.Add(time.Hour))
	for _, it := range []domain.PlaylistItem{{VideoID: "short", Title: "t"}, {VideoID: "aaaaaaaaaaa", Title: "   "}} {
		if _, err := r.repo.RecordPlaylistItem(ctx, run.ID, "PL", it, dailyT0); !errors.Is(err, domain.ErrValidation) {
			t.Errorf("%+v = %v, want ErrValidation", it, err)
		}
	}
	if n := r.count(t, `SELECT COUNT(*) FROM listening_materials`) + r.count(t, `SELECT COUNT(*) FROM listening_playlist_items`); n != 0 {
		t.Errorf("%d rows written for refused items", n)
	}
}

func TestRecordPlaylistItemCreatesAMaterialOnceAndRemembersTheVideo(t *testing.T) {
	r := newDailyRig(t)
	ctx := context.Background()
	run, _, _ := r.repo.StartPullRun(ctx, "op", "manual", dailyT0, dailyT0.Add(time.Hour))
	pub := dailyT0.Add(-48 * time.Hour)
	rec, err := r.repo.RecordPlaylistItem(ctx, run.ID, "PL1", domain.PlaylistItem{VideoID: "aaaaaaaaaaa", Title: "  Un titre  ", PublishedAt: &pub}, dailyT0)
	if err != nil || !rec.Created || rec.MaterialID == 0 {
		t.Fatalf("first record = %+v err %v", rec, err)
	}
	m, err := r.repo.GetMaterial(ctx, rec.MaterialID)
	if err != nil || m.Title != "Un titre" || m.VideoID != "aaaaaaaaaaa" || m.SourceURL != domain.YouTubeWatchURL("aaaaaaaaaaa") || m.SourceKind != domain.ListeningSourceYouTube {
		t.Errorf("material = %+v err %v", m, err)
	}
	var published, playlist string
	var created int
	if err := r.db.QueryRow(`SELECT published_at, playlist_id, material_created FROM listening_playlist_items WHERE video_id = ?`, "aaaaaaaaaaa").Scan(&published, &playlist, &created); err != nil {
		t.Fatal(err)
	}
	if published != fmtTime(pub) || playlist != "PL1" || created != 1 {
		t.Errorf("item row = %q %q %d", published, playlist, created)
	}
	// Seen again, even in another run or playlist: the same material, nothing new.
	run2, _, _ := r.repo.StartPullRun(ctx, "op2", "manual", dailyT0.Add(2*time.Hour), dailyT0.Add(3*time.Hour))
	again, err := r.repo.RecordPlaylistItem(ctx, run2.ID, "PL2", domain.PlaylistItem{VideoID: "aaaaaaaaaaa", Title: "autre"}, dailyT0.Add(2*time.Hour))
	if err != nil || again.Created || again.MaterialID != rec.MaterialID {
		t.Fatalf("repeat = %+v err %v", again, err)
	}
	if n := r.count(t, `SELECT COUNT(*) FROM listening_materials`) + r.count(t, `SELECT COUNT(*) FROM listening_playlist_items`); n != 2 {
		t.Errorf("rows = %d after a repeat, want 1 material + 1 item", n)
	}
}

func TestRecordPlaylistItemMatchesAMaterialTheLearnerSavedByHandInsteadOfDuplicatingIt(t *testing.T) {
	r := newDailyRig(t)
	ctx := context.Background()
	byHand, _ := r.material(t, "bbbbbbbbbbb")
	run, _, _ := r.repo.StartPullRun(ctx, "op", "manual", dailyT0, dailyT0.Add(time.Hour))
	rec, err := r.repo.RecordPlaylistItem(ctx, run.ID, "PL", domain.PlaylistItem{VideoID: "bbbbbbbbbbb", Title: "official"}, dailyT0)
	if err != nil || rec.Created || rec.MaterialID != byHand.ID {
		t.Fatalf("record = %+v err %v, want the hand-saved material, not created", rec, err)
	}
	if n := r.count(t, `SELECT COUNT(*) FROM listening_materials`); n != 1 {
		t.Errorf("materials = %d, want 1", n)
	}
	var created int
	if err := r.db.QueryRow(`SELECT material_created FROM listening_playlist_items WHERE video_id = ?`, "bbbbbbbbbbb").Scan(&created); err != nil || created != 0 {
		t.Errorf("material_created = %d err %v, want 0", created, err)
	}
	var published sql.NullString
	if err := r.db.QueryRow(`SELECT published_at FROM listening_playlist_items WHERE video_id = ?`, "bbbbbbbbbbb").Scan(&published); err != nil || published.Valid {
		t.Errorf("published_at must be NULL when the playlist gave none: %+v %v", published, err)
	}
}

// ---- pull candidate and daily count ----

func TestNextPullCandidateNeedsAPlaylistMaterialWithAnUnpreparedLatestTranscript(t *testing.T) {
	r := newDailyRig(t)
	ctx := context.Background()
	if got, err := r.repo.NextPullCandidate(ctx); err != nil || got != nil {
		t.Fatalf("empty = %v, %v", got, err)
	}
	r.material(t, "ccccccccccc") // saved by hand, not in the playlist
	if got, _ := r.repo.NextPullCandidate(ctx); got != nil {
		t.Fatalf("a material outside the playlist is never a candidate: %d", *got)
	}
	a, trA, runA := r.playlisted(t, "aaaaaaaaaaa")
	b, _, _ := r.playlisted(t, "bbbbbbbbbbb")
	got, err := r.repo.NextPullCandidate(ctx)
	if err != nil || got == nil || *got != a.ID {
		t.Fatalf("candidate = %v err %v, want the lowest id (%d)", got, err, a.ID)
	}
	// An exercise on a's latest transcript removes it; b is next.
	if _, err := r.repo.CreateExercise(ctx, completedExercise(a, trA)); err != nil {
		t.Fatal(err)
	}
	if got, _ = r.repo.NextPullCandidate(ctx); got == nil || *got != b.ID {
		t.Fatalf("after a's exercise: %v, want %d", got, b.ID)
	}
	// An attempt on b's transcript removes it too: nothing is left.
	if _, _, _, err := r.repo.StartPreparation(ctx, r.pullPrep("p", b, runA, "2026-12-07", dailyT0)); err != nil {
		t.Fatal(err)
	}
	if got, _ = r.repo.NextPullCandidate(ctx); got != nil {
		t.Fatalf("after an attempt on b: %d, want none", *got)
	}
}

func TestNextPullCandidateSkipsAMaterialWhoseLatestAttemptIsUnfinishedEvenWithANewTranscript(t *testing.T) {
	r := newDailyRig(t)
	ctx := context.Background()
	m, _, run := r.playlisted(t, "aaaaaaaaaaa")
	if _, _, _, err := r.repo.StartPreparation(ctx, r.pullPrep("p", m, run, "2026-12-07", dailyT0)); err != nil {
		t.Fatal(err)
	}
	if _, err := r.repo.AddTranscript(ctx, m.ID, segs(), false); err != nil { // version 2 has no attempt yet
		t.Fatal(err)
	}
	if got, err := r.repo.NextPullCandidate(ctx); err != nil || got != nil {
		t.Fatalf("candidate = %v err %v; an unfinished latest attempt must block the new version", got, err)
	}
}

func TestNextPullCandidateReturnsAfterAFinishedAttemptWhenANewTranscriptArrives(t *testing.T) {
	r := newDailyRig(t)
	ctx := context.Background()
	m, tr, run := r.playlisted(t, "aaaaaaaaaaa")
	prep, _, _, err := r.repo.StartPreparation(ctx, r.pullPrep("p", m, run, "2026-12-07", dailyT0))
	if err != nil {
		t.Fatal(err)
	}
	failed := domain.ListeningExercise{MaterialID: m.ID, TranscriptID: tr.ID, Status: domain.ListeningExerciseFailed, FailureCode: domain.ListeningFailureInvalidOutput, Generator: "g"}
	if _, _, err := r.repo.FinishPreparation(ctx, prep.ID, domain.ListeningOutcomeFailed, failed, dailyT0.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if got, _ := r.repo.NextPullCandidate(ctx); got != nil {
		t.Fatalf("the same transcript is never attempted twice by a pull: %d", *got)
	}
	if _, err := r.repo.AddTranscript(ctx, m.ID, segs(), false); err != nil {
		t.Fatal(err)
	}
	if got, _ := r.repo.NextPullCandidate(ctx); got == nil || *got != m.ID {
		t.Fatalf("a new transcript version is a new candidate, got %v", got)
	}
}

func TestPullPreparationsOnDayCountsOnlyPullAttemptsOfThatDay(t *testing.T) {
	r := newDailyRig(t)
	ctx := context.Background()
	a, _, runA := r.playlisted(t, "aaaaaaaaaaa")
	b, _ := r.material(t, "bbbbbbbbbbb")
	if n, err := r.repo.PullPreparationsOnDay(ctx, "2026-12-07"); err != nil || n != 0 {
		t.Fatalf("empty = %d, %v", n, err)
	}
	if _, _, _, err := r.repo.StartPreparation(ctx, r.pullPrep("p", a, runA, "2026-12-07", dailyT0)); err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := r.repo.StartPreparation(ctx, explicitPrep("e", b, dailyT0)); err != nil {
		t.Fatal(err)
	}
	for day, want := range map[string]int{"2026-12-07": 1, "2026-12-08": 0} {
		if n, err := r.repo.PullPreparationsOnDay(ctx, day); err != nil || n != want {
			t.Errorf("%s = %d (%v), want %d (explicit attempts do not count)", day, n, err, want)
		}
	}
}

// ---- preparations ----

func TestStartPreparationReplaysItsKeyAndRefusesAKeyUsedForAnotherRequest(t *testing.T) {
	r := newDailyRig(t)
	ctx := context.Background()
	m, tr := r.material(t, "aaaaaaaaaaa")
	other, _ := r.material(t, "bbbbbbbbbbb")
	p, got, replay, err := r.repo.StartPreparation(ctx, explicitPrep("k", m, dailyT0))
	if err != nil || replay || got == nil || got.ID != tr.ID || p.OperationID != "k" || p.TranscriptID != tr.ID || p.Trigger != "explicit" || p.AfterUnknown || p.PullRunID != nil || p.PullDay != "" || p.FinishedAt != nil {
		t.Fatalf("start = %+v transcript %+v replay=%v err=%v", p, got, replay, err)
	}
	p2, tr2, replay, err := r.repo.StartPreparation(ctx, explicitPrep("k", m, dailyT0.Add(time.Hour)))
	if err != nil || !replay || p2.ID != p.ID || tr2 == nil || tr2.ID != tr.ID {
		t.Fatalf("replay = %+v replay=%v err=%v", p2, replay, err)
	}
	if _, _, _, err := r.repo.StartPreparation(ctx, explicitPrep("k", other, dailyT0)); !errors.Is(err, domain.ErrListeningOperationConflict) {
		t.Errorf("another material under the key = %v, want ErrListeningOperationConflict", err)
	}
	pull := explicitPrep("k", m, dailyT0)
	pull.Trigger = domain.ListeningTriggerPull
	if _, _, _, err := r.repo.StartPreparation(ctx, pull); !errors.Is(err, domain.ErrListeningOperationConflict) {
		t.Errorf("another trigger under the key = %v, want ErrListeningOperationConflict", err)
	}
	if n := r.count(t, `SELECT COUNT(*) FROM listening_preparations`); n != 1 {
		t.Errorf("preparations = %d, want 1", n)
	}
}

func TestStartPreparationNeedsAMaterialAndATranscript(t *testing.T) {
	r := newDailyRig(t)
	ctx := context.Background()
	if _, _, _, err := r.repo.StartPreparation(ctx, domain.NewListeningPreparation{OperationID: "k", MaterialID: 99, Trigger: domain.ListeningTriggerExplicit, Now: dailyT0, Deadline: dailyT0.Add(time.Minute)}); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("missing material = %v, want ErrNotFound", err)
	}
	bare, _, err := r.repo.CreateMaterial(ctx, domain.ListeningMaterial{SourceKind: domain.ListeningSourceYouTube, VideoID: "ddddddddddd", SourceURL: domain.YouTubeWatchURL("ddddddddddd"), Title: "t"}, nil, false)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := r.repo.StartPreparation(ctx, explicitPrep("k", bare, dailyT0)); !errors.Is(err, domain.ErrListeningNoTranscript) {
		t.Errorf("no transcript = %v, want ErrListeningNoTranscript", err)
	}
	if n := r.count(t, `SELECT COUNT(*) FROM listening_preparations`); n != 0 {
		t.Errorf("%d preparations written by refused starts", n)
	}
}

func TestStartPreparationLatestAttemptDecidesInProgressUnknownAndRetry(t *testing.T) {
	r := newDailyRig(t)
	ctx := context.Background()
	m, _ := r.material(t, "aaaaaaaaaaa")
	first, _, _, err := r.repo.StartPreparation(ctx, explicitPrep("a", m, dailyT0))
	if err != nil {
		t.Fatal(err)
	}
	// Before its deadline the unfinished attempt blocks everyone and is returned.
	blocker, _, _, err := r.repo.StartPreparation(ctx, explicitPrep("b", m, dailyT0.Add(4*time.Minute)))
	if !errors.Is(err, domain.ErrListeningPreparationInProgress) || blocker.ID != first.ID {
		t.Fatalf("in progress: %+v %v", blocker, err)
	}
	// At the deadline it is "unknown": blocked without the learner's confirmation, or for a pull.
	late := dailyT0.Add(5 * time.Minute)
	if _, _, _, err := r.repo.StartPreparation(ctx, explicitPrep("c", m, late)); !errors.Is(err, domain.ErrListeningOutcomeUnknown) {
		t.Errorf("unknown without confirmation = %v, want ErrListeningOutcomeUnknown", err)
	}
	confirmedPull := explicitPrep("d", m, late)
	confirmedPull.Trigger, confirmedPull.ConfirmUnknownRetry = domain.ListeningTriggerPull, true
	if _, _, _, err := r.repo.StartPreparation(ctx, confirmedPull); !errors.Is(err, domain.ErrListeningOutcomeUnknown) {
		t.Errorf("a pull may never retry an unknown outcome, got %v", err)
	}
	retry := explicitPrep("e", m, late)
	retry.ConfirmUnknownRetry = true
	second, _, replay, err := r.repo.StartPreparation(ctx, retry)
	if err != nil || replay || !second.AfterUnknown || second.ID == first.ID {
		t.Fatalf("confirmed retry = %+v replay=%v err=%v, want a new attempt marked after_unknown", second, replay, err)
	}
	if n := r.count(t, `SELECT COUNT(*) FROM listening_preparations`); n != 2 {
		t.Errorf("preparations = %d, want 2", n)
	}
}

func TestStartPreparationExplicitAfterAFinishedAttemptIsAllowedWithoutConfirmation(t *testing.T) {
	r := newDailyRig(t)
	ctx := context.Background()
	m, tr := r.material(t, "aaaaaaaaaaa")
	p, _, _, _ := r.repo.StartPreparation(ctx, explicitPrep("a", m, dailyT0))
	failed := domain.ListeningExercise{MaterialID: m.ID, TranscriptID: tr.ID, Status: domain.ListeningExerciseFailed, FailureCode: domain.ListeningFailureTimeout, Generator: "g"}
	if _, _, err := r.repo.FinishPreparation(ctx, p.ID, domain.ListeningOutcomeFailed, failed, dailyT0.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	next, _, _, err := r.repo.StartPreparation(ctx, explicitPrep("b", m, dailyT0.Add(time.Hour)))
	if err != nil || next.AfterUnknown {
		t.Fatalf("retry after a failure = %+v err %v", next, err)
	}
}

func TestStartPreparationPullRulesPlaylistOncePerTranscriptAndDailyCap(t *testing.T) {
	r := newDailyRig(t)
	ctx := context.Background()
	a, _, runA := r.playlisted(t, "aaaaaaaaaaa")
	b, _, _ := r.playlisted(t, "bbbbbbbbbbb")
	handSaved, _ := r.material(t, "ccccccccccc")
	day := "2026-12-07"

	if _, _, _, err := r.repo.StartPreparation(ctx, r.pullPrep("x1", handSaved, runA, day, dailyT0)); !errors.Is(err, domain.ErrListeningNotEligible) {
		t.Errorf("material outside the playlist = %v, want ErrListeningNotEligible", err)
	}
	noRun := r.pullPrep("x2", a, runA, day, dailyT0)
	noRun.PullRunID = nil
	noDay := r.pullPrep("x3", a, runA, "", dailyT0)
	for name, in := range map[string]domain.NewListeningPreparation{"no run": noRun, "no day": noDay} {
		if _, _, _, err := r.repo.StartPreparation(ctx, in); !errors.Is(err, domain.ErrListeningNotEligible) {
			t.Errorf("pull with %s = %v, want ErrListeningNotEligible", name, err)
		}
	}
	p, _, _, err := r.repo.StartPreparation(ctx, r.pullPrep("ok", a, runA, day, dailyT0))
	if err != nil || p.PullRunID == nil || *p.PullRunID != runA.ID || p.PullDay != day || p.Trigger != "pull" {
		t.Fatalf("eligible pull = %+v err %v", p, err)
	}
	// The daily cap is 1: another material the same day is refused, the next day it is not.
	if _, _, _, err := r.repo.StartPreparation(ctx, r.pullPrep("y", b, runA, day, dailyT0)); !errors.Is(err, domain.ErrListeningDailyCapReached) {
		t.Errorf("second pull the same day = %v, want ErrListeningDailyCapReached", err)
	}
	if _, _, _, err := r.repo.StartPreparation(ctx, r.pullPrep("z", b, runA, "2026-12-08", dailyT0.Add(24*time.Hour))); err != nil {
		t.Errorf("next day = %v, want allowed", err)
	}
}

// A pull refuses a transcript that already has an exercise, whether a hand-made
// one or the failed exercise a finished attempt stores. The separate check for an
// earlier attempt on the transcript is guarded by the next test.
func TestStartPreparationPullNeverRepeatsATranscriptThatHasAnExercise(t *testing.T) {
	r := newDailyRig(t)
	ctx := context.Background()
	a, trA, runA := r.playlisted(t, "aaaaaaaaaaa")
	b, trB, _ := r.playlisted(t, "bbbbbbbbbbb")
	if _, err := r.repo.CreateExercise(ctx, completedExercise(a, trA)); err != nil { // prepared by hand
		t.Fatal(err)
	}
	if _, _, _, err := r.repo.StartPreparation(ctx, r.pullPrep("a", a, runA, "2026-12-07", dailyT0)); !errors.Is(err, domain.ErrListeningNotEligible) {
		t.Errorf("already prepared = %v, want ErrListeningNotEligible", err)
	}
	p, _, _, err := r.repo.StartPreparation(ctx, explicitPrep("e", b, dailyT0))
	if err != nil {
		t.Fatal(err)
	}
	failed := domain.ListeningExercise{MaterialID: b.ID, TranscriptID: trB.ID, Status: domain.ListeningExerciseFailed, FailureCode: domain.ListeningFailureTimeout, Generator: "g"}
	if _, _, err := r.repo.FinishPreparation(ctx, p.ID, domain.ListeningOutcomeFailed, failed, dailyT0.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := r.repo.StartPreparation(ctx, r.pullPrep("b", b, runA, "2026-12-07", dailyT0.Add(time.Hour))); !errors.Is(err, domain.ErrListeningNotEligible) {
		t.Errorf("failed attempt's exercise = %v, want ErrListeningNotEligible", err)
	}
}

// The service always finishes an attempt with an exercise on the attempt's own
// transcript, so there the exercise check already refuses an attempted
// transcript. FinishPreparation itself stores whichever transcript the exercise
// names; a finished attempt whose exercise names another transcript leaves its
// own transcript attempted but without an exercise, and a pull still refuses it.
func TestStartPreparationPullNeverRepeatsATranscriptThatWasAttempted(t *testing.T) {
	r := newDailyRig(t)
	ctx := context.Background()
	m, v1, run := r.playlisted(t, "aaaaaaaaaaa")
	v2, err := r.repo.AddTranscript(ctx, m.ID, []domain.TranscriptSegment{{Index: 1, Text: "Bonsoir."}}, false)
	if err != nil {
		t.Fatal(err)
	}
	p, tr, _, err := r.repo.StartPreparation(ctx, explicitPrep("e", m, dailyT0))
	if err != nil || tr == nil || p.TranscriptID != v2.ID {
		t.Fatalf("explicit = %+v err %v, want version 2 (id %d)", p, err, v2.ID)
	}
	onV1 := domain.ListeningExercise{MaterialID: m.ID, TranscriptID: v1.ID, Status: domain.ListeningExerciseFailed, FailureCode: domain.ListeningFailureTimeout, Generator: "g"}
	if _, _, err := r.repo.FinishPreparation(ctx, p.ID, domain.ListeningOutcomeFailed, onV1, dailyT0.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if n := r.count(t, `SELECT COUNT(*) FROM listening_exercises WHERE transcript_id = ?`, v2.ID); n != 0 {
		t.Fatalf("%d exercises on version 2; the attempted check would not be tested on its own", n)
	}
	if _, _, _, err := r.repo.StartPreparation(ctx, r.pullPrep("pull", m, run, "2026-12-07", dailyT0.Add(time.Hour))); !errors.Is(err, domain.ErrListeningNotEligible) {
		t.Errorf("pull on an attempted transcript without an exercise = %v, want ErrListeningNotEligible", err)
	}
	if n := r.count(t, `SELECT COUNT(*) FROM listening_preparations WHERE trigger = 'pull'`); n != 0 {
		t.Errorf("%d pull preparations stored", n)
	}
}

func TestStartPreparationUsesTheLatestTranscriptVersion(t *testing.T) {
	r := newDailyRig(t)
	ctx := context.Background()
	m, v1, run := r.playlisted(t, "aaaaaaaaaaa")
	if _, err := r.repo.CreateExercise(ctx, completedExercise(m, v1)); err != nil { // version 1 prepared by hand
		t.Fatal(err)
	}
	newer := []domain.TranscriptSegment{{Index: 1, Text: "Bonsoir."}}
	v2, err := r.repo.AddTranscript(ctx, m.ID, newer, false)
	if err != nil || v2.Version != 2 || v2.ID == v1.ID {
		t.Fatalf("AddTranscript = %+v err %v", v2, err)
	}
	// A pull is eligible again because the latest version has no exercise, and it prepares that version.
	p, tr, _, err := r.repo.StartPreparation(ctx, r.pullPrep("pull", m, run, "2026-12-07", dailyT0))
	if err != nil || tr == nil {
		t.Fatalf("pull on a new version = %+v err %v", p, err)
	}
	if p.TranscriptID != v2.ID || tr.ID != v2.ID || tr.Version != 2 || len(tr.Segments) != 1 || tr.Segments[0].Text != "Bonsoir." {
		t.Errorf("pull prepared transcript %d (returned %+v), want version 2 (id %d)", p.TranscriptID, tr, v2.ID)
	}
	failed := domain.ListeningExercise{MaterialID: m.ID, TranscriptID: v2.ID, Status: domain.ListeningExerciseFailed, FailureCode: domain.ListeningFailureTimeout, Generator: "g"}
	if _, _, err := r.repo.FinishPreparation(ctx, p.ID, domain.ListeningOutcomeFailed, failed, dailyT0.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	// An explicit start also takes the latest version, not the first.
	e, tr, _, err := r.repo.StartPreparation(ctx, explicitPrep("explicit", m, dailyT0.Add(time.Hour)))
	if err != nil || tr == nil {
		t.Fatalf("explicit = %+v err %v", e, err)
	}
	if e.TranscriptID != v2.ID || tr.ID != v2.ID {
		t.Errorf("explicit prepared transcript %d (returned %d), want version 2 (id %d)", e.TranscriptID, tr.ID, v2.ID)
	}
	if n := r.count(t, `SELECT COUNT(*) FROM listening_preparations WHERE transcript_id = ?`, v1.ID); n != 0 {
		t.Errorf("%d preparations on the superseded version 1", n)
	}
}

func TestFinishPreparationStoresTheExerciseAndOutcomeOnceAndRollsBackAStaleFinish(t *testing.T) {
	r := newDailyRig(t)
	ctx := context.Background()
	m, tr := r.material(t, "aaaaaaaaaaa")
	p, _, _, _ := r.repo.StartPreparation(ctx, explicitPrep("a", m, dailyT0))
	done, ex, err := r.repo.FinishPreparation(ctx, p.ID, domain.ListeningOutcomeCompleted, completedExercise(m, tr), dailyT0.Add(time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	if done.Outcome != "completed" || done.FinishedAt == nil || !done.FinishedAt.Equal(dailyT0.Add(time.Minute)) || done.ExerciseID == nil || *done.ExerciseID != ex.ID ||
		ex.Status != domain.ListeningExerciseCompleted || ex.Content == nil || ex.Generator != "fake:gen" || ex.TranscriptID != tr.ID {
		t.Errorf("finished = %+v exercise %+v", done, ex)
	}
	byOp, err := r.repo.GetPreparationByOperation(ctx, "a")
	if err != nil || byOp.ID != p.ID || byOp.Outcome != "completed" {
		t.Errorf("by operation = %+v err %v", byOp, err)
	}
	if got, err := r.repo.GetExercise(ctx, ex.ID); err != nil || got.ID != ex.ID {
		t.Errorf("GetExercise = %+v err %v", got, err)
	}
	if _, err := r.repo.GetPreparationByOperation(ctx, "nope"); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("unknown operation = %v, want ErrNotFound", err)
	}
	if _, err := r.repo.GetExercise(ctx, ex.ID+99); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("unknown exercise = %v, want ErrNotFound", err)
	}
	// A second finish loses: it is refused and its exercise is not kept.
	_, _, err = r.repo.FinishPreparation(ctx, p.ID, domain.ListeningOutcomeCompleted, completedExercise(m, tr), dailyT0.Add(2*time.Minute))
	if err == nil {
		t.Fatal("finishing a finished preparation must fail")
	}
	if n := r.count(t, `SELECT COUNT(*) FROM listening_exercises`); n != 1 {
		t.Errorf("exercises = %d, want 1: a refused finish must not leave its exercise behind", n)
	}
}

// ---- notifications ----

func (r *dailyRig) exercise(t *testing.T, status string) domain.ListeningExercise {
	t.Helper()
	m, tr := r.material(t, "eeeeeeeeeee")
	e := completedExercise(m, tr)
	if status == domain.ListeningExerciseFailed {
		e = domain.ListeningExercise{MaterialID: m.ID, TranscriptID: tr.ID, Status: status, FailureCode: domain.ListeningFailureTimeout, Generator: "g"}
	}
	got, err := r.repo.CreateExercise(context.Background(), e)
	if err != nil {
		t.Fatal(err)
	}
	return got
}

// notice builds a send request; a pull send names a pull run, as the schema requires.
func (r *dailyRig) notice(t *testing.T, op string, ex domain.ListeningExercise, trigger string, now time.Time) domain.NewListeningNotification {
	t.Helper()
	in := domain.NewListeningNotification{OperationID: op, ExerciseID: ex.ID, Channel: "telegram", Trigger: trigger, Now: now, Deadline: now.Add(time.Minute)}
	if trigger == domain.ListeningTriggerPull {
		if r.noticeRun == 0 {
			run, _, err := r.repo.StartPullRun(context.Background(), "notice-run", "manual", dailyT0, dailyT0.Add(time.Minute))
			if err != nil {
				t.Fatal(err)
			}
			if _, err := r.repo.FinishPullRun(context.Background(), run.ID, okReport(), dailyT0); err != nil {
				t.Fatal(err)
			}
			r.noticeRun = run.ID
		}
		id := r.noticeRun
		in.PullRunID = &id
	}
	return in
}

func TestStartNotificationOnlyAnnouncesACompletedExerciseThatExists(t *testing.T) {
	r := newDailyRig(t)
	ctx := context.Background()
	if _, _, err := r.repo.StartNotification(ctx, domain.NewListeningNotification{OperationID: "k", ExerciseID: 99, Trigger: domain.ListeningTriggerPull, Now: dailyT0, Deadline: dailyT0.Add(time.Minute)}); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("missing exercise = %v, want ErrNotFound", err)
	}
	failed := r.exercise(t, domain.ListeningExerciseFailed)
	if _, _, err := r.repo.StartNotification(ctx, r.notice(t, "k", failed, domain.ListeningTriggerPull, dailyT0)); !errors.Is(err, domain.ErrListeningExerciseNotCompleted) {
		t.Errorf("failed exercise = %v, want ErrListeningExerciseNotCompleted", err)
	}
	if n := r.count(t, `SELECT COUNT(*) FROM listening_notifications`); n != 0 {
		t.Errorf("%d notifications written by refused starts", n)
	}
}

func TestStartNotificationFirstSendIsAPullAndAnExplicitSendNeedsAnEarlierAttempt(t *testing.T) {
	r := newDailyRig(t)
	ctx := context.Background()
	ex := r.exercise(t, domain.ListeningExerciseCompleted)
	if _, _, err := r.repo.StartNotification(ctx, r.notice(t, "e", ex, domain.ListeningTriggerExplicit, dailyT0)); !errors.Is(err, domain.ErrListeningNotRetryable) {
		t.Fatalf("explicit first send = %v, want ErrListeningNotRetryable", err)
	}
	runID := int64(0)
	in := r.notice(t, "p", ex, domain.ListeningTriggerPull, dailyT0)
	pullRun, _, _ := r.repo.StartPullRun(ctx, "run", "manual", dailyT0, dailyT0.Add(time.Hour))
	runID = pullRun.ID
	in.PullRunID = &runID
	n, replay, err := r.repo.StartNotification(ctx, in)
	if err != nil || replay || n.PullRunID == nil || *n.PullRunID != runID || n.Channel != "telegram" || n.AfterUnknown || n.FinishedAt != nil {
		t.Fatalf("first pull send = %+v replay=%v err=%v", n, replay, err)
	}
	again, replay, err := r.repo.StartNotification(ctx, r.notice(t, "p", ex, domain.ListeningTriggerPull, dailyT0.Add(time.Hour)))
	if err != nil || !replay || again.ID != n.ID {
		t.Fatalf("replay = %+v replay=%v err=%v", again, replay, err)
	}
	other := r.exercise(t, domain.ListeningExerciseCompleted)
	for _, bad := range []domain.NewListeningNotification{r.notice(t, "p", other, domain.ListeningTriggerPull, dailyT0), r.notice(t, "p", ex, domain.ListeningTriggerExplicit, dailyT0)} {
		if _, _, err := r.repo.StartNotification(ctx, bad); !errors.Is(err, domain.ErrListeningOperationConflict) {
			t.Errorf("key reused for %+v = %v, want ErrListeningOperationConflict", bad, err)
		}
	}
}

func TestStartNotificationRetryRulesFollowTheLatestAttemptsState(t *testing.T) {
	r := newDailyRig(t)
	ctx := context.Background()
	ex := r.exercise(t, domain.ListeningExerciseCompleted)
	first, _, err := r.repo.StartNotification(ctx, r.notice(t, "n1", ex, domain.ListeningTriggerPull, dailyT0))
	if err != nil {
		t.Fatal(err)
	}
	// In progress blocks both triggers and returns the running attempt.
	for _, trig := range []string{domain.ListeningTriggerPull, domain.ListeningTriggerExplicit} {
		blocker, _, err := r.repo.StartNotification(ctx, r.notice(t, "x-"+trig, ex, trig, dailyT0.Add(30*time.Second)))
		if !errors.Is(err, domain.ErrListeningNotificationInProgress) || blocker.ID != first.ID {
			t.Errorf("%s while in progress: %+v %v", trig, blocker, err)
		}
	}
	late := dailyT0.Add(2 * time.Minute) // past the deadline, never finished: unknown
	if _, _, err := r.repo.StartNotification(ctx, r.notice(t, "pull-late", ex, domain.ListeningTriggerPull, late)); !errors.Is(err, domain.ErrListeningNotEligible) {
		t.Errorf("a pull never re-sends: %v, want ErrListeningNotEligible", err)
	}
	if _, _, err := r.repo.StartNotification(ctx, r.notice(t, "unconfirmed", ex, domain.ListeningTriggerExplicit, late)); !errors.Is(err, domain.ErrListeningOutcomeUnknown) {
		t.Errorf("unknown without confirmation = %v, want ErrListeningOutcomeUnknown", err)
	}
	confirmed := r.notice(t, "confirmed", ex, domain.ListeningTriggerExplicit, late)
	confirmed.ConfirmUnknownRetry = true
	second, _, err := r.repo.StartNotification(ctx, confirmed)
	if err != nil || !second.AfterUnknown || second.ID == first.ID {
		t.Fatalf("confirmed retry = %+v err %v", second, err)
	}
	// A failed attempt may be retried without confirmation; a sent one may not.
	if _, err := r.repo.FinishNotification(ctx, second.ID, domain.ListeningOutcomeFailed, domain.NotificationNotSent, late.Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	third, _, err := r.repo.StartNotification(ctx, r.notice(t, "after-failed", ex, domain.ListeningTriggerExplicit, late.Add(time.Minute)))
	if err != nil || third.AfterUnknown {
		t.Fatalf("retry after failure = %+v err %v", third, err)
	}
	if _, err := r.repo.FinishNotification(ctx, third.ID, domain.ListeningOutcomeSent, "", late.Add(time.Minute+time.Second)); err != nil {
		t.Fatal(err)
	}
	if _, _, err := r.repo.StartNotification(ctx, r.notice(t, "after-sent", ex, domain.ListeningTriggerExplicit, late.Add(2*time.Minute))); !errors.Is(err, domain.ErrListeningNotRetryable) {
		t.Errorf("explicit after sent = %v, want ErrListeningNotRetryable", err)
	}
}

func TestFinishNotificationStoresTheOutcomeAndFailureCodeOnce(t *testing.T) {
	r := newDailyRig(t)
	ctx := context.Background()
	ex := r.exercise(t, domain.ListeningExerciseCompleted)
	n, _, _ := r.repo.StartNotification(ctx, r.notice(t, "n", ex, domain.ListeningTriggerPull, dailyT0))
	done, err := r.repo.FinishNotification(ctx, n.ID, domain.ListeningOutcomeSent, "", dailyT0.Add(time.Second))
	if err != nil || done.Outcome != "sent" || done.FailureCode != "" || done.FinishedAt == nil || !done.FinishedAt.Equal(dailyT0.Add(time.Second)) {
		t.Fatalf("finished = %+v err %v", done, err)
	}
	var code sql.NullString
	if err := r.db.QueryRow(`SELECT failure_code FROM listening_notifications WHERE id = ?`, n.ID).Scan(&code); err != nil || code.Valid {
		t.Errorf("an empty code must be stored as NULL: %+v %v", code, err)
	}
	if _, err := r.repo.FinishNotification(ctx, n.ID, domain.ListeningOutcomeFailed, domain.NotificationRefused, dailyT0.Add(time.Minute)); err == nil {
		t.Error("a finished notification cannot be finished again")
	}
	got, _ := r.repo.GetNotificationByOperation(ctx, "n")
	if got.Outcome != "sent" {
		t.Errorf("the first outcome must stay: %+v", got)
	}
	if _, err := r.repo.GetNotificationByOperation(ctx, "nope"); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("unknown operation = %v, want ErrNotFound", err)
	}
}

// ---- material status ----

func TestMaterialStatusDerivesEveryStateAndListsAttemptsNewestFirst(t *testing.T) {
	r := newDailyRig(t)
	ctx := context.Background()
	status := func(m domain.ListeningMaterial, now time.Time) domain.ListeningMaterialStatus {
		t.Helper()
		st, err := r.repo.MaterialStatus(ctx, m.ID, now)
		if err != nil {
			t.Fatal(err)
		}
		return st
	}
	bare, _, _ := r.repo.CreateMaterial(ctx, domain.ListeningMaterial{SourceKind: domain.ListeningSourceYouTube, VideoID: "ddddddddddd", SourceURL: domain.YouTubeWatchURL("ddddddddddd"), Title: "t"}, nil, false)
	st := status(bare, dailyT0)
	if st.State != domain.ListeningMaterialWaiting || st.InPlaylist || st.Preparations == nil || st.Notifications == nil || len(st.Preparations) != 0 || len(st.Notifications) != 0 {
		t.Errorf("waiting = %+v, want waiting_for_transcript with non-nil empty lists", st)
	}

	m, tr, run := r.playlisted(t, "aaaaaaaaaaa")
	if st := status(m, dailyT0); st.State != domain.ListeningMaterialReady || !st.InPlaylist {
		t.Errorf("ready = %+v", st)
	}
	p1, _, _, _ := r.repo.StartPreparation(ctx, r.pullPrep("p1", m, run, "2026-12-07", dailyT0))
	if st := status(m, dailyT0.Add(time.Minute)); st.State != domain.ListeningMaterialInProgress || len(st.Preparations) != 1 {
		t.Errorf("in progress = %+v", st)
	}
	if st := status(m, dailyT0.Add(5*time.Minute)); st.State != domain.ListeningMaterialUnknown {
		t.Errorf("past the deadline = %+v, want outcome_unknown", st)
	}
	failed := domain.ListeningExercise{MaterialID: m.ID, TranscriptID: tr.ID, Status: domain.ListeningExerciseFailed, FailureCode: domain.ListeningFailureTimeout, Generator: "g"}
	if _, _, err := r.repo.FinishPreparation(ctx, p1.ID, domain.ListeningOutcomeFailed, failed, dailyT0.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if st := status(m, dailyT0.Add(time.Hour)); st.State != domain.ListeningMaterialFailed {
		t.Errorf("failed = %+v", st)
	}
	p2, _, _, err := r.repo.StartPreparation(ctx, explicitPrep("p2", m, dailyT0.Add(time.Hour)))
	if err != nil {
		t.Fatal(err)
	}
	_, ex, err := r.repo.FinishPreparation(ctx, p2.ID, domain.ListeningOutcomeCompleted, completedExercise(m, tr), dailyT0.Add(time.Hour+time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	n1, _, _ := r.repo.StartNotification(ctx, r.notice(t, "n1", ex, domain.ListeningTriggerPull, dailyT0.Add(2*time.Hour)))
	r.repo.FinishNotification(ctx, n1.ID, domain.ListeningOutcomeFailed, domain.NotificationNotSent, dailyT0.Add(2*time.Hour))
	n2, _, _ := r.repo.StartNotification(ctx, r.notice(t, "n2", ex, domain.ListeningTriggerExplicit, dailyT0.Add(3*time.Hour)))
	st = status(m, dailyT0.Add(4*time.Hour))
	if st.State != domain.ListeningMaterialPrepared {
		t.Errorf("prepared = %+v", st)
	}
	if len(st.Preparations) != 2 || st.Preparations[0].ID != p2.ID || st.Preparations[1].ID != p1.ID {
		t.Errorf("preparations = %+v, want newest first", st.Preparations)
	}
	if len(st.Notifications) != 2 || st.Notifications[0].ID != n2.ID || st.Notifications[1].ID != n1.ID {
		t.Errorf("notifications = %+v, want newest first", st.Notifications)
	}
	// A newer transcript version starts again: nothing is prepared for it.
	if _, err := r.repo.AddTranscript(ctx, m.ID, segs(), false); err != nil {
		t.Fatal(err)
	}
	if st := status(m, dailyT0.Add(5*time.Hour)); st.State != domain.ListeningMaterialReady {
		t.Errorf("new transcript = %+v, want ready_to_prepare", st)
	}
}
