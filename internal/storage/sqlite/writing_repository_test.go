package sqlite

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"french-learning-app/internal/domain"
)

var writingT0 = time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)

func newTestWritingRepo(t *testing.T) *WritingRepository {
	t.Helper()
	db, err := Open(filepath.Join(t.TempDir(), "writing.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	return NewWritingRepository(db)
}

func learnerTask() domain.WritingTask {
	return domain.WritingTask{Title: "Mon week-end", Prompt: "Écrivez à un ami.", Requirements: []string{"say where", "say when"},
		WordMin: 40, WordMax: 80, Origin: domain.ReadingOriginLearner}
}

func authoredTask(promptID string) domain.WritingTask {
	t := learnerTask()
	t.Origin, t.PromptID = domain.ReadingOriginAuthored, promptID
	return t
}

func mustTask(t *testing.T, r *WritingRepository, task domain.WritingTask) domain.WritingTask {
	t.Helper()
	saved, err := r.CreateTask(context.Background(), task, writingT0)
	if err != nil {
		t.Fatalf("CreateTask: %v", err)
	}
	return saved
}

func mustDraft(t *testing.T, r *WritingRepository, taskID int64, text string) domain.WritingDraft {
	t.Helper()
	d, err := r.AddDraft(context.Background(), taskID, text, domain.CountWritingWords(text), writingT0)
	if err != nil {
		t.Fatalf("AddDraft(%q): %v", text, err)
	}
	return d
}

func TestWritingTaskRoundTripKeepsEveryField(t *testing.T) {
	r := newTestWritingRepo(t)
	saved := mustTask(t, r, learnerTask())
	got, err := r.GetTask(context.Background(), saved.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Title != "Mon week-end" || got.Prompt != "Écrivez à un ami." || got.WordMin != 40 || got.WordMax != 80 ||
		got.Origin != domain.ReadingOriginLearner || got.PromptID != "" || !got.CreatedAt.Equal(writingT0) ||
		len(got.Requirements) != 2 || got.Requirements[0] != "say where" || got.Requirements[1] != "say when" {
		t.Errorf("task did not round-trip: %+v", got)
	}
	if _, err := r.GetTask(context.Background(), saved.ID+100); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("missing task = %v, want ErrNotFound", err)
	}
}

func TestWritingTaskWithNoRequirementsListsAsEmptyNotNull(t *testing.T) {
	r := newTestWritingRepo(t)
	task := learnerTask()
	task.Requirements = []string{}
	saved := mustTask(t, r, task)
	if saved.Requirements == nil || len(saved.Requirements) != 0 {
		t.Errorf("requirements = %#v, want an empty list", saved.Requirements)
	}
}

func TestWritingListTasksNewestFirst(t *testing.T) {
	r := newTestWritingRepo(t)
	if got, err := r.ListTasks(context.Background()); err != nil || got == nil || len(got) != 0 {
		t.Fatalf("empty list = %#v, %v; want a non-nil empty slice", got, err)
	}
	a := mustTask(t, r, learnerTask())
	b := mustTask(t, r, learnerTask())
	got, err := r.ListTasks(context.Background())
	if err != nil || len(got) != 2 || got[0].ID != b.ID || got[1].ID != a.ID {
		t.Errorf("ListTasks = %+v, %v; want newest first", got, err)
	}
}

func TestWritingStartAuthoredTaskIsIdempotentAndRefusesChangedContent(t *testing.T) {
	r := newTestWritingRepo(t)
	ctx := context.Background()
	first, existed, err := r.StartAuthoredTask(ctx, authoredTask("wr-invitation"), writingT0)
	if err != nil || existed {
		t.Fatalf("first start = %v existed=%v", err, existed)
	}
	again, existed, err := r.StartAuthoredTask(ctx, authoredTask("wr-invitation"), writingT0.Add(time.Hour))
	if err != nil || !existed || again.ID != first.ID {
		t.Fatalf("second start = %+v existed=%v err=%v; want the same task", again, existed, err)
	}
	if !again.CreatedAt.Equal(writingT0) {
		t.Errorf("a repeat start rewrote created_at: %v", again.CreatedAt)
	}
	changes := map[string]func(*domain.WritingTask){
		"title":        func(x *domain.WritingTask) { x.Title = "Autre" },
		"prompt":       func(x *domain.WritingTask) { x.Prompt = "Autre consigne" },
		"word_min":     func(x *domain.WritingTask) { x.WordMin = 41 },
		"word_max":     func(x *domain.WritingTask) { x.WordMax = 81 },
		"requirements": func(x *domain.WritingTask) { x.Requirements = []string{"say where"} },
	}
	for name, change := range changes {
		task := authoredTask("wr-invitation")
		change(&task)
		got, existed, err := r.StartAuthoredTask(ctx, task, writingT0)
		if !errors.Is(err, domain.ErrWritingPromptConflict) || existed {
			t.Errorf("%s changed: err=%v existed=%v, want ErrWritingPromptConflict", name, err, existed)
		}
		if got.ID != first.ID || got.Title != "Mon week-end" {
			t.Errorf("%s changed: the stored task was not returned unchanged: %+v", name, got)
		}
	}
	if all, _ := r.ListTasks(ctx); len(all) != 1 {
		t.Errorf("%d tasks stored, want 1", len(all))
	}
}

func TestWritingDraftsAreImmutableVersions(t *testing.T) {
	r := newTestWritingRepo(t)
	ctx := context.Background()
	task := mustTask(t, r, learnerTask())
	d1 := mustDraft(t, r, task.ID, "Bonjour, je suis allé au parc.")
	if d1.Version != 1 || d1.TaskID != task.ID || d1.WordCount != 6 {
		t.Errorf("first draft = %+v", d1)
	}
	// Saving the same text again saves nothing and returns the stored version.
	same, err := r.AddDraft(ctx, task.ID, d1.Text, 6, writingT0.Add(time.Minute))
	if !errors.Is(err, domain.ErrWritingDraftUnchanged) || same.ID != d1.ID {
		t.Fatalf("identical text = %+v, %v; want the latest draft and ErrWritingDraftUnchanged", same, err)
	}
	d2 := mustDraft(t, r, task.ID, "Bonjour, je suis allé au grand parc.")
	if d2.Version != 2 || d2.ID == d1.ID {
		t.Errorf("revision = %+v", d2)
	}
	// Going back to the first text is a change from the latest version, so it is a new version.
	d3 := mustDraft(t, r, task.ID, d1.Text)
	if d3.Version != 3 {
		t.Errorf("reverted text = version %d, want 3", d3.Version)
	}
	got, err := r.GetDraft(ctx, d1.ID)
	if err != nil || got.Text != "Bonjour, je suis allé au parc." || got.Version != 1 {
		t.Errorf("the original draft changed: %+v, %v", got, err)
	}
	list, err := r.ListDrafts(ctx, task.ID)
	if err != nil || len(list) != 3 || list[0].Version != 1 || list[1].Version != 2 || list[2].Version != 3 {
		t.Errorf("ListDrafts = %+v, %v; want versions 1,2,3 in order", list, err)
	}
	if _, err := r.GetDraft(ctx, 9999); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("missing draft = %v", err)
	}
}

func TestWritingDraftForMissingTaskIsNotFoundAndStoresNothing(t *testing.T) {
	r := newTestWritingRepo(t)
	if _, err := r.AddDraft(context.Background(), 4242, "Bonjour", 1, writingT0); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("AddDraft for a missing task = %v, want ErrNotFound", err)
	}
	var n int
	if err := r.db.QueryRow(`SELECT COUNT(*) FROM writing_drafts`).Scan(&n); err != nil || n != 0 {
		t.Errorf("drafts stored = %d, %v", n, err)
	}
}

func TestWritingVersionCapIsEnforced(t *testing.T) {
	r := newTestWritingRepo(t)
	task := mustTask(t, r, learnerTask())
	for i := 1; i <= domain.MaxWritingVersions; i++ {
		mustDraft(t, r, task.ID, "version "+string(rune('a'+i)))
	}
	_, err := r.AddDraft(context.Background(), task.ID, "one more", 2, writingT0)
	if !errors.Is(err, domain.ErrWritingTooManyVersions) {
		t.Fatalf("version %d = %v, want ErrWritingTooManyVersions", domain.MaxWritingVersions+1, err)
	}
	if list, _ := r.ListDrafts(context.Background(), task.ID); len(list) != domain.MaxWritingVersions {
		t.Errorf("%d drafts stored, want %d", len(list), domain.MaxWritingVersions)
	}
}

func startRequest(t *testing.T, r *WritingRepository, op string, draftID int64, now time.Time, confirm bool) (domain.WritingFeedbackRequest, *domain.WritingDraft, bool, error) {
	t.Helper()
	return r.StartFeedbackRequest(context.Background(), domain.NewWritingFeedbackRequest{
		OperationID: op, DraftID: draftID, ConfirmUnknownRetry: confirm, Now: now, Deadline: now.Add(time.Minute)})
}

func completedFeedback(task, draft int64) domain.WritingFeedback {
	return domain.WritingFeedback{TaskID: task, DraftID: draft, Status: "completed", Generator: "test:writing_feedback_v1",
		Content: &domain.WritingFeedbackContent{
			TaskFulfilment: domain.WritingTaskFulfilment{Rating: "met", CommentEN: "ok", CommentZH: "好"},
			Clarity:        domain.WritingComment{CommentEN: "clear", CommentZH: "清楚"},
			Corrections:    []domain.WritingCorrection{{Quote: "allé", Category: "grammar", Suggestion: "allée", Grounding: domain.WritingLocated}},
		}}
}

func TestWritingFeedbackRequestLifecycle(t *testing.T) {
	r := newTestWritingRepo(t)
	ctx := context.Background()
	task := mustTask(t, r, learnerTask())
	d := mustDraft(t, r, task.ID, "Bonjour, je suis allé au parc.")

	req, draft, replay, err := startRequest(t, r, "op-1", d.ID, writingT0, false)
	if err != nil || replay || draft == nil || draft.ID != d.ID || req.FinishedAt != nil || req.Outcome != "" || req.AfterUnknown {
		t.Fatalf("start = %+v draft=%v replay=%v err=%v", req, draft, replay, err)
	}
	if req.State(writingT0) != domain.ListeningStateInProgress {
		t.Errorf("state = %q", req.State(writingT0))
	}
	// The same operation id replays the same request without a new row.
	again, _, replay, err := startRequest(t, r, "op-1", d.ID, writingT0.Add(time.Second), false)
	if err != nil || !replay || again.ID != req.ID {
		t.Errorf("replay = %+v replay=%v err=%v", again, replay, err)
	}
	// The same operation id for another draft is a conflict, not a replay.
	d2 := mustDraft(t, r, task.ID, "Bonjour, je suis allé au grand parc.")
	if _, _, _, err := startRequest(t, r, "op-1", d2.ID, writingT0, false); !errors.Is(err, domain.ErrWritingOperationConflict) {
		t.Errorf("reused operation id for another draft = %v, want ErrWritingOperationConflict", err)
	}
	// A request in progress for the task blocks a new one, even for a newer version.
	if _, _, _, err := startRequest(t, r, "op-2", d2.ID, writingT0.Add(10*time.Second), false); !errors.Is(err, domain.ErrWritingRequestInProgress) {
		t.Errorf("second request while one is running = %v, want ErrWritingRequestInProgress", err)
	}

	w, f, err := r.FinishFeedbackRequest(ctx, req.ID, "completed", completedFeedback(task.ID, d.ID), writingT0.Add(20*time.Second))
	if err != nil {
		t.Fatal(err)
	}
	if w.Outcome != "completed" || w.FinishedAt == nil || w.FeedbackID == nil || *w.FeedbackID != f.ID {
		t.Errorf("finished request = %+v", w)
	}
	if f.Status != "completed" || f.Content == nil || f.Content.Corrections[0].Quote != "allé" || f.Content.TaskFulfilment.Rating != "met" ||
		f.DraftID != d.ID || f.FailureCode != "" {
		t.Errorf("stored feedback = %+v", f)
	}
	// A request finishes once.
	if _, _, err := r.FinishFeedbackRequest(ctx, req.ID, "completed", completedFeedback(task.ID, d.ID), writingT0.Add(time.Hour)); err == nil {
		t.Error("a finished request was finished again")
	}
	var n int
	if err := r.db.QueryRow(`SELECT COUNT(*) FROM writing_feedback`).Scan(&n); err != nil || n != 1 {
		t.Errorf("feedback rows = %d, %v; a refused finish must roll its feedback back", n, err)
	}
	byOp, err := r.GetFeedbackRequestByOperation(ctx, "op-1")
	if err != nil || byOp.ID != req.ID || byOp.Outcome != "completed" {
		t.Errorf("by operation = %+v, %v", byOp, err)
	}
	if _, err := r.GetFeedbackRequestByOperation(ctx, "nope"); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("unknown operation = %v", err)
	}
	// With the first finished, the next version may ask.
	if _, _, _, err := startRequest(t, r, "op-2", d2.ID, writingT0.Add(time.Minute), false); err != nil {
		t.Errorf("request after the first finished = %v", err)
	}
	reqs, err := r.ListFeedbackRequests(ctx, task.ID)
	if err != nil || len(reqs) != 2 || reqs[0].OperationID != "op-2" {
		t.Errorf("ListFeedbackRequests = %+v, %v; want newest first", reqs, err)
	}
	fbs, err := r.ListFeedback(ctx, task.ID)
	if err != nil || len(fbs) != 1 || fbs[0].ID != f.ID {
		t.Errorf("ListFeedback = %+v, %v", fbs, err)
	}
	got, err := r.GetFeedback(ctx, f.ID)
	if err != nil || got.Content == nil || got.Content.Clarity.CommentZH != "清楚" {
		t.Errorf("GetFeedback = %+v, %v", got, err)
	}
	if _, err := r.GetFeedback(ctx, 777); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("missing feedback = %v", err)
	}
}

func TestWritingUnknownOutcomeNeedsConfirmationPerDraftVersion(t *testing.T) {
	r := newTestWritingRepo(t)
	task := mustTask(t, r, learnerTask())
	d1 := mustDraft(t, r, task.ID, "Bonjour, je suis allé au parc.")
	req, _, _, err := startRequest(t, r, "op-1", d1.ID, writingT0, false)
	if err != nil {
		t.Fatal(err)
	}
	// Past its deadline and never finished: the outcome is unknown.
	later := writingT0.Add(10 * time.Minute)
	if req.State(later) != domain.ListeningOutcomeUnknown {
		t.Fatalf("state = %q", req.State(later))
	}
	if _, _, _, err := startRequest(t, r, "op-2", d1.ID, later, false); !errors.Is(err, domain.ErrWritingOutcomeUnknown) {
		t.Errorf("retry of an unknown outcome without confirmation = %v, want ErrWritingOutcomeUnknown", err)
	}
	// A new version is a new input; the unknown request about the older one does not block it.
	d2 := mustDraft(t, r, task.ID, "Bonjour, je suis allé au grand parc.")
	if _, _, _, err := startRequest(t, r, "op-3", d2.ID, later, false); err != nil {
		t.Errorf("new version after an unknown request about the old one = %v", err)
	}
	// With the learner's acknowledgement the same version may be asked again and is marked.
	r2 := newTestWritingRepo(t)
	task2 := mustTask(t, r2, learnerTask())
	e1 := mustDraft(t, r2, task2.ID, "Bonjour, je suis allé au parc.")
	if _, _, _, err := startRequest(t, r2, "op-a", e1.ID, writingT0, false); err != nil {
		t.Fatal(err)
	}
	again, _, replay, err := startRequest(t, r2, "op-b", e1.ID, later, true)
	if err != nil || replay || !again.AfterUnknown {
		t.Errorf("confirmed retry = %+v replay=%v err=%v; want AfterUnknown", again, replay, err)
	}
}

func TestWritingStartRequestForMissingDraftIsNotFound(t *testing.T) {
	r := newTestWritingRepo(t)
	if _, _, _, err := startRequest(t, r, "op-1", 31337, writingT0, false); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("request for a missing draft = %v, want ErrNotFound", err)
	}
	var n int
	if err := r.db.QueryRow(`SELECT COUNT(*) FROM writing_feedback_requests`).Scan(&n); err != nil || n != 0 {
		t.Errorf("requests stored = %d, %v", n, err)
	}
}

func TestWritingFailedFeedbackStoresACodeAndNoContent(t *testing.T) {
	r := newTestWritingRepo(t)
	ctx := context.Background()
	task := mustTask(t, r, learnerTask())
	d := mustDraft(t, r, task.ID, "Bonjour, je suis allé au parc.")
	req, _, _, err := startRequest(t, r, "op-1", d.ID, writingT0, false)
	if err != nil {
		t.Fatal(err)
	}
	failed := domain.WritingFeedback{TaskID: task.ID, DraftID: d.ID, Status: "failed", FailureCode: "provider_timeout", Generator: "test"}
	w, f, err := r.FinishFeedbackRequest(ctx, req.ID, "failed", failed, writingT0.Add(time.Second))
	if err != nil {
		t.Fatal(err)
	}
	if w.Outcome != "failed" || f.Status != "failed" || f.FailureCode != "provider_timeout" || f.Content != nil {
		t.Errorf("failed finish = %+v / %+v", w, f)
	}
	// An inconsistent report (completed without content) is refused by the schema and leaves the request pending.
	req2, _, _, err := startRequest(t, r, "op-2", d.ID, writingT0.Add(time.Minute), false)
	if err != nil {
		t.Fatal(err)
	}
	bad := domain.WritingFeedback{TaskID: task.ID, DraftID: d.ID, Status: "completed", Generator: "test"}
	if _, _, err := r.FinishFeedbackRequest(ctx, req2.ID, "completed", bad, writingT0.Add(time.Minute)); err == nil {
		t.Fatal("a completed report without content was stored")
	}
	pending, err := r.GetFeedbackRequestByOperation(ctx, "op-2")
	if err != nil || pending.FinishedAt != nil || pending.Outcome != "" {
		t.Errorf("request after a refused finish = %+v, %v; want still pending", pending, err)
	}
}

func TestWritingFinishOfUnknownRequestStoresNoFeedback(t *testing.T) {
	r := newTestWritingRepo(t)
	task := mustTask(t, r, learnerTask())
	d := mustDraft(t, r, task.ID, "Bonjour")
	if _, _, err := r.FinishFeedbackRequest(context.Background(), 555, "completed", completedFeedback(task.ID, d.ID), writingT0); err == nil {
		t.Fatal("finishing a request that does not exist succeeded")
	}
	var n int
	if err := r.db.QueryRow(`SELECT COUNT(*) FROM writing_feedback`).Scan(&n); err != nil || n != 0 {
		t.Errorf("feedback rows = %d, %v; the orphan report must be rolled back", n, err)
	}
}
