package application_test

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"french-learning-app/internal/application"
	"french-learning-app/internal/domain"
	"french-learning-app/internal/exam"
	"french-learning-app/internal/reading"
	"french-learning-app/internal/storage/sqlite"
)

// Mock Exam v1 service rules, over a real SQLite repository and a controllable
// server clock. The HTTP tests reach the same code through the handler; these
// pin the rules where they are decided.

const (
	examForm   = "ce-entrainement-express" // 3 questions, 90 s
	examKey1   = "6f1d2c3b-0000-4000-8000-0000000000b1"
	examKey2   = "6f1d2c3b-0000-4000-8000-0000000000b2"
	examKey3   = "6f1d2c3b-0000-4000-8000-0000000000b3"
	examFormSz = 3
)

type svcClock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *svcClock) Now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.now }
func (c *svcClock) Add(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

func newExamService(t *testing.T) (*application.ExamService, *svcClock) {
	t.Helper()
	db, err := sqlite.Open(filepath.Join(t.TempDir(), "exam.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	clock := &svcClock{now: time.Date(2026, 11, 10, 9, 0, 0, 0, time.UTC)}
	svc, err := application.NewExamService(sqlite.NewExamRepository(db), exam.Forms(), reading.ExamplePack(), application.WithExamClock(clock.Now))
	if err != nil {
		t.Fatal(err)
	}
	return svc, clock
}

func ip(n int) *int { return &n }

func TestExamServiceRefusesInvalidFormsOrPackAtStartup(t *testing.T) {
	db, err := sqlite.Open(filepath.Join(t.TempDir(), "exam.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	repo := sqlite.NewExamRepository(db)
	if _, err := application.NewExamService(repo, exam.Forms(), []byte(`{"not":"a pack"}`)); err == nil {
		t.Error("an invalid reading pack was accepted")
	}
	if _, err := application.NewExamService(repo, []byte(`not json`), reading.ExamplePack()); err == nil {
		t.Error("unparseable forms were accepted")
	}
	// Forms that name a question the pack does not have.
	broken := strings.Replace(string(exam.Forms()), "rd-annonce-ligne-b:q3", "rd-annonce-ligne-b:q99", 1)
	if broken == string(exam.Forms()) {
		t.Fatal("the test's edit of the forms did not apply")
	}
	if _, err := application.NewExamService(repo, []byte(broken), reading.ExamplePack()); err == nil {
		t.Error("forms naming an unknown question were accepted")
	}
}

func TestExamStartValidatesKeyAndFormBeforeWritingAnything(t *testing.T) {
	svc, _ := newExamService(t)
	ctx := context.Background()
	for _, key := range []string{"", "not-a-uuid", "12345"} {
		if _, _, err := svc.Start(ctx, examForm, key); !errors.Is(err, domain.ErrValidation) {
			t.Errorf("Start with key %q = %v, want ErrValidation", key, err)
		}
	}
	if _, _, err := svc.Start(ctx, "no-such-form", examKey1); !errors.Is(err, domain.ErrValidation) {
		t.Errorf("unknown form = %v, want ErrValidation", err)
	}
	if list, err := svc.List(ctx); err != nil || len(list) != 0 {
		t.Errorf("sessions after refused starts = %d, %v", len(list), err)
	}
}

func TestExamStartIsIdempotentAndServerOwnsTheDeadline(t *testing.T) {
	svc, clock := newExamService(t)
	ctx := context.Background()
	v, replay, err := svc.Start(ctx, examForm, examKey1)
	if err != nil || replay {
		t.Fatalf("Start = %v replay=%v", err, replay)
	}
	if v.State != domain.ExamInProgress || len(v.Session.Items) != examFormSz || v.Session.Kind != domain.ExamKindExam {
		t.Errorf("view = %+v", v)
	}
	if !v.Session.StartedAt.Equal(clock.Now()) || !v.Session.DeadlineAt.Equal(clock.Now().Add(90*time.Second)) {
		t.Errorf("deadline = %v from %v, want start+90s", v.Session.DeadlineAt, v.Session.StartedAt)
	}
	if v.Final != nil || v.Correct != 0 {
		t.Errorf("an open exam exposes a result: %+v", v)
	}
	clock.Add(30 * time.Second)
	again, replay, err := svc.Start(ctx, examForm, examKey1)
	if err != nil || !replay || again.Session.ID != v.Session.ID {
		t.Fatalf("repeat Start = %+v replay=%v err=%v", again, replay, err)
	}
	if !again.Session.DeadlineAt.Equal(v.Session.DeadlineAt) {
		t.Errorf("a replay moved the deadline: %v -> %v", v.Session.DeadlineAt, again.Session.DeadlineAt)
	}
	if list, _ := svc.List(ctx); len(list) != 1 {
		t.Errorf("%d sessions after a replay, want 1", len(list))
	}
}

func TestExamStartKeyReusedForAnotherFormIsAConflict(t *testing.T) {
	svc, _ := newExamService(t)
	ctx := context.Background()
	if _, _, err := svc.Start(ctx, examForm, examKey1); err != nil {
		t.Fatal(err)
	}
	if _, _, err := svc.Start(ctx, "ce-examen-blanc-1", examKey1); !errors.Is(err, domain.ErrExamOperationConflict) {
		t.Errorf("same key, other form = %v, want ErrExamOperationConflict", err)
	}
}

func TestExamSaveAnswerValidatesPositionAndChoice(t *testing.T) {
	svc, _ := newExamService(t)
	ctx := context.Background()
	v, _, err := svc.Start(ctx, examForm, examKey1)
	if err != nil {
		t.Fatal(err)
	}
	id := v.Session.ID
	choices := len(v.Session.Items[0].Choices)
	for _, bad := range []struct {
		pos    int
		choice *int
	}{{0, ip(0)}, {examFormSz + 1, ip(0)}, {1, ip(-1)}, {1, ip(choices)}} {
		if _, _, err := svc.SaveAnswer(ctx, id, bad.pos, bad.choice); !errors.Is(err, domain.ErrValidation) {
			t.Errorf("SaveAnswer(%d, %v) = %v, want ErrValidation", bad.pos, bad.choice, err)
		}
	}
	if _, _, err := svc.SaveAnswer(ctx, 99999, 1, ip(0)); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("unknown session = %v, want ErrNotFound", err)
	}
	a, view, err := svc.SaveAnswer(ctx, id, 1, ip(1))
	if err != nil || a.Choice == nil || *a.Choice != 1 || view.Answers[1].Choice == nil {
		t.Fatalf("SaveAnswer = %+v %v", a, err)
	}
	// A change is appended; the current answer is the latest. A blank clears it.
	if _, view, err = svc.SaveAnswer(ctx, id, 1, ip(0)); err != nil || *view.Answers[1].Choice != 0 {
		t.Errorf("changed answer = %+v, %v", view, err)
	}
	if _, view, err = svc.SaveAnswer(ctx, id, 1, nil); err != nil || view.Answers[1].Choice != nil {
		t.Errorf("cleared answer = %+v, %v", view, err)
	}
}

func TestExamAnswersAreRefusedAfterTheDeadlineAndTheExpiredResultKeepsOnlyTimelyAnswers(t *testing.T) {
	svc, clock := newExamService(t)
	ctx := context.Background()
	v, _, err := svc.Start(ctx, examForm, examKey1)
	if err != nil {
		t.Fatal(err)
	}
	id := v.Session.ID
	if _, _, err := svc.SaveAnswer(ctx, id, 1, ip(0)); err != nil {
		t.Fatal(err)
	}
	clock.Add(91 * time.Second)
	_, view, err := svc.SaveAnswer(ctx, id, 2, ip(0))
	if !errors.Is(err, domain.ErrExamExpired) {
		t.Fatalf("answer after the deadline = %v, want ErrExamExpired", err)
	}
	if view == nil || view.State != domain.ExamExpired || view.Final == nil {
		t.Fatalf("expired view = %+v", view)
	}
	if _, saved := view.Final[2]; saved {
		t.Error("an answer given after the deadline is part of the result")
	}
	if c := view.Final[1]; c == nil || *c != 0 {
		t.Errorf("the timely answer is missing from the result: %v", view.Final)
	}
	if view.Total != examFormSz {
		t.Errorf("total = %d, want %d", view.Total, examFormSz)
	}
	// A late submission returns the expired result with ErrExamExpired.
	late, _, err := svc.Submit(ctx, id, map[int]*int{2: ip(0)})
	if !errors.Is(err, domain.ErrExamExpired) || late == nil || late.State != domain.ExamExpired {
		t.Errorf("late Submit = %+v, %v", late, err)
	}
	if _, saved := late.Final[2]; saved {
		t.Error("a late submission changed the result")
	}
}

func TestExamSubmitScoresReplaysAndRefusesDifferentAnswers(t *testing.T) {
	svc, _ := newExamService(t)
	ctx := context.Background()
	v, _, err := svc.Start(ctx, examForm, examKey1)
	if err != nil {
		t.Fatal(err)
	}
	id := v.Session.ID
	answers := map[int]*int{}
	for pos, it := range v.Session.Items {
		answers[pos+1] = ip(it.Key) // all correct
	}
	// The one position left unanswered is wrong by definition.
	delete(answers, 3)
	done, replay, err := svc.Submit(ctx, id, answers)
	if err != nil || replay {
		t.Fatalf("Submit = %v replay=%v", err, replay)
	}
	if done.State != domain.ExamSubmitted || done.Submission == nil || done.Correct != 2 || done.Total != examFormSz {
		t.Errorf("submitted view = state %s correct %d/%d", done.State, done.Correct, done.Total)
	}
	again, replay, err := svc.Submit(ctx, id, answers)
	if err != nil || !replay || again.Correct != 2 {
		t.Errorf("repeat Submit = replay=%v err=%v correct=%d", replay, err, again.Correct)
	}
	other := map[int]*int{1: ip((v.Session.Items[0].Key + 1) % len(v.Session.Items[0].Choices))}
	if _, _, err := svc.Submit(ctx, id, other); !errors.Is(err, domain.ErrExamAlreadySubmitted) {
		t.Errorf("Submit with other answers = %v, want ErrExamAlreadySubmitted", err)
	}
	if _, _, err := svc.SaveAnswer(ctx, id, 1, ip(0)); !errors.Is(err, domain.ErrExamClosed) {
		t.Errorf("SaveAnswer after submit = %v, want ErrExamClosed", err)
	}
	if _, _, err := svc.Submit(ctx, id, map[int]*int{9: ip(0)}); !errors.Is(err, domain.ErrValidation) {
		t.Errorf("Submit with a bad position = %v, want ErrValidation", err)
	}
	if _, _, err := svc.Submit(ctx, 424242, answers); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("Submit of an unknown session = %v, want ErrNotFound", err)
	}
}

func TestExamRetryNeedsAClosedExamAndAValidPosition(t *testing.T) {
	svc, clock := newExamService(t)
	ctx := context.Background()
	v, _, err := svc.Start(ctx, examForm, examKey1)
	if err != nil {
		t.Fatal(err)
	}
	id := v.Session.ID
	if _, _, err := svc.StartRetry(ctx, id, 1, examKey2); !errors.Is(err, domain.ErrExamNotClosed) {
		t.Errorf("retry of an open exam = %v, want ErrExamNotClosed", err)
	}
	for _, pos := range []int{0, examFormSz + 1, -1} {
		if _, _, err := svc.StartRetry(ctx, id, pos, examKey2); !errors.Is(err, domain.ErrValidation) {
			t.Errorf("retry position %d = %v, want ErrValidation", pos, err)
		}
	}
	if _, _, err := svc.StartRetry(ctx, id, 1, "bad-key"); !errors.Is(err, domain.ErrValidation) {
		t.Errorf("retry with a bad key = %v, want ErrValidation", err)
	}
	if _, _, err := svc.StartRetry(ctx, 31337, 1, examKey2); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("retry of an unknown session = %v, want ErrNotFound", err)
	}
	clock.Add(2 * time.Minute) // expired is closed
	r, replay, err := svc.StartRetry(ctx, id, 1, examKey2)
	if err != nil || replay {
		t.Fatalf("StartRetry = %v replay=%v", err, replay)
	}
	if r.Session.Kind != domain.ExamKindRetry || r.Session.RetryOf == nil || *r.Session.RetryOf != id || r.Session.RetryOfPosition != 1 || len(r.Session.Items) != 1 {
		t.Errorf("retry session = %+v", r.Session)
	}
	if r.Session.DurationSeconds != 120 || !r.Session.DeadlineAt.Equal(clock.Now().Add(2*time.Minute)) {
		t.Errorf("retry duration = %d s, deadline %v; want the forms' 120 s from now", r.Session.DurationSeconds, r.Session.DeadlineAt)
	}
	// The two "on the original form" checks below are incidental here: this
	// form's questions all come from one passage, which the related-question
	// pick already skips while other passages remain, so they stay green even
	// when StartRetry stops excluding the original form. That exclusion is
	// guarded by TestExamRetriesNeverRepeatAnyQuestionOfTheOriginalFormOrAnEarlierRetry.
	inForm := map[string]bool{}
	for _, it := range v.Session.Items {
		inForm[it.QuestionID] = true
	}
	if q := r.Session.Items[0].QuestionID; inForm[q] {
		t.Errorf("the retry question %s is on the original form", q)
	}
	again, replay, err := svc.StartRetry(ctx, id, 1, examKey2)
	if err != nil || !replay || again.Session.ID != r.Session.ID {
		t.Errorf("repeat retry start = %+v replay=%v err=%v", again, replay, err)
	}
	// A second retry of the same position never repeats an earlier retry
	// question. Position 1 of this form is rd-annonce-ligne-b's main-idea
	// question and five other passages of the example pack have one, so the
	// second retry is a new session, not ErrExamNoRelated (running out is
	// TestExamRetryStartReplaysAfterTheRelatedQuestionsRanOut).
	next, replay, err := svc.StartRetry(ctx, id, 1, examKey3)
	if err != nil || replay || next.Session.ID == r.Session.ID {
		t.Fatalf("second retry = %+v replay=%v err=%v, want a new retry session", next, replay, err)
	}
	q := next.Session.Items[0]
	if q.QuestionID == r.Session.Items[0].QuestionID {
		t.Error("a second retry repeated the first retry's question")
	}
	if inForm[q.QuestionID] {
		t.Errorf("the second retry question %s is on the original form", q.QuestionID)
	}
	if q.Kind != v.Session.Items[0].Kind {
		t.Errorf("second retry kind = %s, want the retried position's %s", q.Kind, v.Session.Items[0].Kind)
	}
}

func TestExamListAndGetReportStateAndResultNewestFirst(t *testing.T) {
	svc, clock := newExamService(t)
	ctx := context.Background()
	first, _, err := svc.Start(ctx, examForm, examKey1)
	if err != nil {
		t.Fatal(err)
	}
	clock.Add(5 * time.Minute) // the first expires
	second, _, err := svc.Start(ctx, examForm, examKey2)
	if err != nil {
		t.Fatal(err)
	}
	list, err := svc.List(ctx)
	if err != nil || len(list) != 2 {
		t.Fatalf("List = %d, %v", len(list), err)
	}
	if list[0].Session.ID != second.Session.ID || list[0].State != domain.ExamInProgress || list[0].Closed {
		t.Errorf("newest = %+v", list[0])
	}
	if list[1].Session.ID != first.Session.ID || list[1].State != domain.ExamExpired || !list[1].Closed || list[1].Total != examFormSz {
		t.Errorf("older = %+v", list[1])
	}
	got, err := svc.Get(ctx, first.Session.ID)
	if err != nil || got.State != domain.ExamExpired || got.Final == nil {
		t.Errorf("Get = %+v, %v", got, err)
	}
	if _, err := svc.Get(ctx, 5150); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("Get unknown = %v", err)
	}
	if len(svc.Forms().Forms) != 2 {
		t.Errorf("forms exposed = %d, want the 2 authored forms", len(svc.Forms().Forms))
	}
}

func examUUID(n int) string {
	return fmt.Sprintf("6f1d2c3b-0000-4000-8000-%012d", n+1000)
}

// An expired exam is closed, so retries may start.
func closedExam(t *testing.T, svc *application.ExamService, clock *svcClock, form, key string) *application.ExamView {
	t.Helper()
	v, _, err := svc.Start(context.Background(), form, key)
	if err != nil {
		t.Fatal(err)
	}
	clock.Add(2 * time.Hour)
	return v
}

func TestExamRetriesNeverRepeatAnyQuestionOfTheOriginalFormOrAnEarlierRetry(t *testing.T) {
	for _, form := range []string{examForm, "ce-examen-blanc-1"} {
		svc, clock := newExamService(t)
		ctx := context.Background()
		orig := closedExam(t, svc, clock, form, examKey1)
		inForm := map[string]bool{}
		for _, it := range orig.Session.Items {
			inForm[it.QuestionID] = true
		}
		offered := 0
		for pos := 1; pos <= len(orig.Session.Items); pos++ {
			seen := map[string]bool{}
			for n := 0; ; n++ {
				r, replay, err := svc.StartRetry(ctx, orig.Session.ID, pos, examUUID(pos*100+n))
				if errors.Is(err, domain.ErrExamNoRelated) {
					break
				}
				if err != nil || replay {
					t.Fatalf("%s pos %d retry %d = replay %v, %v", form, pos, n, replay, err)
				}
				q := r.Session.Items[0].QuestionID
				if inForm[q] {
					t.Errorf("%s pos %d retry %d offers %s, a question of the original form", form, pos, n, q)
				}
				if seen[q] {
					t.Errorf("%s pos %d retry %d repeats %s", form, pos, n, q)
				}
				seen[q] = true
				if n > 200 {
					t.Fatalf("%s pos %d: retries never ran out", form, pos)
				}
			}
			offered += len(seen) // a position may have none left: every related question is in the form
		}
		if offered == 0 {
			t.Errorf("%s: no position could be retried at all", form)
		}
	}
}

func TestExamRetryStartReplaysAfterTheRelatedQuestionsRanOut(t *testing.T) {
	svc, clock := newExamService(t)
	ctx := context.Background()
	orig := closedExam(t, svc, clock, examForm, examKey1)
	id := orig.Session.ID
	var first, last *application.ExamView
	var firstKey, lastKey string
	for n := 0; ; n++ {
		key := examUUID(n)
		r, _, err := svc.StartRetry(ctx, id, 1, key)
		if errors.Is(err, domain.ErrExamNoRelated) {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		if first == nil {
			first, firstKey = r, key
		}
		last, lastKey = r, key
		if n > 200 {
			t.Fatal("retries never ran out")
		}
	}
	if first == nil {
		t.Fatal("no retry was possible")
	}
	// Nothing is left, a new key is refused ...
	if _, _, err := svc.StartRetry(ctx, id, 1, examUUID(500)); !errors.Is(err, domain.ErrExamNoRelated) {
		t.Fatalf("new key with nothing left = %v, want ErrExamNoRelated", err)
	}
	// ... but a repeat of an earlier start still finds its own session.
	for _, c := range []struct {
		key  string
		want *application.ExamView
	}{{firstKey, first}, {lastKey, last}} {
		got, replay, err := svc.StartRetry(ctx, id, 1, c.key)
		if err != nil || !replay || got.Session.ID != c.want.Session.ID || got.Session.Items[0].QuestionID != c.want.Session.Items[0].QuestionID {
			t.Errorf("repeat of %s with nothing left = %+v replay=%v err=%v", c.key, got, replay, err)
		}
	}
	// A key used for another position of the same exam is not a replay of this one.
	if other, _, err := svc.StartRetry(ctx, id, 2, examUUID(600)); err != nil {
		t.Fatal(err)
	} else if _, _, err := svc.StartRetry(ctx, id, 1, examUUID(600)); err == nil {
		t.Errorf("a key used for position 2 (%d) replayed as position 1", other.Session.ID)
	}
	// And another exam's retry key is not one either.
	other2 := closedExam(t, svc, clock, examForm, examKey2)
	if _, _, err := svc.StartRetry(ctx, other2.Session.ID, 1, firstKey); err == nil {
		t.Error("a retry key of one exam replayed (or started) under another exam")
	}
	// The same once the other exam has run out of related questions too: that
	// is the replayOnly path, which must still match the exam, not only the key.
	for n := 0; ; n++ {
		if _, _, err := svc.StartRetry(ctx, other2.Session.ID, 1, examUUID(700+n)); errors.Is(err, domain.ErrExamNoRelated) {
			break
		} else if err != nil || n > 200 {
			t.Fatalf("exhausting the second exam: %d, %v", n, err)
		}
	}
	if got, replay, err := svc.StartRetry(ctx, other2.Session.ID, 1, firstKey); err == nil {
		t.Errorf("with nothing left, a retry key of another exam replayed session %d (replay=%v)", got.Session.ID, replay)
	}
}
