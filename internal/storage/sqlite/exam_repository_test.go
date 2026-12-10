package sqlite

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"french-learning-app/internal/domain"
)

var examT0 = time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)

func newTestExamRepo(t *testing.T) *ExamRepository {
	t.Helper()
	db, err := Open(filepath.Join(t.TempDir(), "exam.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	return NewExamRepository(db)
}

func examItem(q string, key int) domain.ExamItem {
	return domain.ExamItem{PackID: "pack", PassageID: "p-" + q, QuestionID: q, PackItem: 1, Question: "Question " + q,
		Choices: []string{"a", "b", "c"}, Key: key, WhyWrong: []*domain.ExamWhyWrong{nil, {EN: "no", ZH: "不"}, {EN: "no", ZH: "不"}},
		ExplanationEN: "because", ExplanationZH: "因为"}
}

func examSession(op string, items ...domain.ExamItem) domain.ExamSession {
	return domain.ExamSession{OperationID: op, Kind: domain.ExamKindExam, FormID: "form-1", FormTitle: "Form one",
		FormsSHA256: "fsha", PackSHA256: "psha", DurationSeconds: 60, StartedAt: examT0,
		DeadlineAt: examT0.Add(time.Minute), Items: items}
}

func mustExam(t *testing.T, r *ExamRepository, s domain.ExamSession) domain.ExamSession {
	t.Helper()
	got, replay, err := r.CreateSession(context.Background(), s)
	if err != nil || replay {
		t.Fatalf("CreateSession(%s) = replay %v, %v", s.OperationID, replay, err)
	}
	return got
}

func cp(n int) *int { return &n }

func TestExamSessionRoundTripKeepsItemsInOrderWithTheirHashes(t *testing.T) {
	r := newTestExamRepo(t)
	saved := mustExam(t, r, examSession("op-1", examItem("q1", 0), examItem("q2", 2)))
	if saved.ID == 0 || len(saved.ItemSHA256) != 2 {
		t.Fatalf("saved = %+v", saved)
	}
	got, err := r.GetSession(context.Background(), saved.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.OperationID != "op-1" || got.Kind != domain.ExamKindExam || got.FormID != "form-1" || got.FormTitle != "Form one" ||
		got.FormsSHA256 != "fsha" || got.PackSHA256 != "psha" || got.DurationSeconds != 60 || got.RetryOf != nil ||
		!got.StartedAt.Equal(examT0) || !got.DeadlineAt.Equal(examT0.Add(time.Minute)) {
		t.Errorf("session did not round-trip: %+v", got)
	}
	if len(got.Items) != 2 || got.Items[0].QuestionID != "q1" || got.Items[1].QuestionID != "q2" || got.Items[1].Key != 2 {
		t.Errorf("items = %+v", got.Items)
	}
	if got.Items[0].WhyWrong[0] != nil || got.Items[0].WhyWrong[1] == nil || got.Items[0].WhyWrong[1].ZH != "不" {
		t.Errorf("why_wrong did not round-trip: %+v", got.Items[0].WhyWrong)
	}
	for i := range got.Items {
		want, _, _ := got.Items[i].ContentSHA256()
		if got.ItemSHA256[i] != want || saved.ItemSHA256[i] != want {
			t.Errorf("item %d hash stored %s / returned %s, recomputed %s", i, got.ItemSHA256[i], saved.ItemSHA256[i], want)
		}
	}
	if _, err := r.GetSession(context.Background(), saved.ID+100); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("missing session = %v, want ErrNotFound", err)
	}
}

func TestExamCreateSessionReplaysTheSameOperationAndRefusesAnotherTarget(t *testing.T) {
	r := newTestExamRepo(t)
	ctx := context.Background()
	first := mustExam(t, r, examSession("op-1", examItem("q1", 0)))
	again, replay, err := r.CreateSession(ctx, examSession("op-1", examItem("q1", 0)))
	if err != nil || !replay || again.ID != first.ID || len(again.Items) != 1 {
		t.Fatalf("replay = %+v replay=%v err=%v", again, replay, err)
	}
	other := examSession("op-1", examItem("q1", 0))
	other.FormID = "form-2"
	if _, _, err := r.CreateSession(ctx, other); !errors.Is(err, domain.ErrExamOperationConflict) {
		t.Errorf("same key, other form = %v, want ErrExamOperationConflict", err)
	}
	asRetry := examSession("op-1", examItem("q1", 0))
	asRetry.RetryOf, asRetry.RetryOfPosition = &first.ID, 1
	if _, _, err := r.CreateSession(ctx, asRetry); !errors.Is(err, domain.ErrExamOperationConflict) {
		t.Errorf("same key, now a retry = %v, want ErrExamOperationConflict", err)
	}
	list, _ := r.ListSessions(ctx)
	if len(list) != 1 {
		t.Errorf("%d sessions after replay and conflicts, want 1", len(list))
	}
}

func TestExamRetrySessionKeepsItsTargetAndReplaysOnlyForTheSameTarget(t *testing.T) {
	r := newTestExamRepo(t)
	ctx := context.Background()
	orig := mustExam(t, r, examSession("op-1", examItem("q1", 0), examItem("q2", 0)))
	retry := examSession("op-2", examItem("q9", 1))
	retry.Kind, retry.RetryOf, retry.RetryOfPosition = domain.ExamKindRetry, &orig.ID, 2
	saved := mustExam(t, r, retry)
	got, err := r.GetSession(ctx, saved.ID)
	if err != nil || got.RetryOf == nil || *got.RetryOf != orig.ID || got.RetryOfPosition != 2 || got.Kind != domain.ExamKindRetry {
		t.Fatalf("retry = %+v, %v", got, err)
	}
	if _, replay, err := r.CreateSession(ctx, retry); err != nil || !replay {
		t.Errorf("same retry target = replay %v, %v", replay, err)
	}
	moved := retry
	moved.RetryOfPosition = 1
	if _, _, err := r.CreateSession(ctx, moved); !errors.Is(err, domain.ErrExamOperationConflict) {
		t.Errorf("same key, other position = %v, want ErrExamOperationConflict", err)
	}
}

func TestExamListSessionsIsNewestFirstWithoutItems(t *testing.T) {
	r := newTestExamRepo(t)
	ctx := context.Background()
	if list, err := r.ListSessions(ctx); err != nil || list == nil || len(list) != 0 {
		t.Errorf("empty list = %#v, %v; want a non-nil empty list", list, err)
	}
	a := mustExam(t, r, examSession("op-1", examItem("q1", 0)))
	b := mustExam(t, r, examSession("op-2", examItem("q2", 0)))
	list, err := r.ListSessions(ctx)
	if err != nil || len(list) != 2 || list[0].ID != b.ID || list[1].ID != a.ID {
		t.Fatalf("list = %+v, %v", list, err)
	}
	if len(list[0].Items) != 0 {
		t.Errorf("the list carries items: %+v", list[0].Items)
	}
}

func TestExamRetryQuestionIDsListsOnlyThisSessionsRetriesInOrder(t *testing.T) {
	r := newTestExamRepo(t)
	ctx := context.Background()
	a := mustExam(t, r, examSession("op-1", examItem("q1", 0)))
	b := mustExam(t, r, examSession("op-2", examItem("q2", 0)))
	for _, q := range []string{"r1", "r2"} {
		s := examSession("op-a"+q, examItem(q, 0))
		s.Kind, s.RetryOf, s.RetryOfPosition = domain.ExamKindRetry, &a.ID, 1
		mustExam(t, r, s)
	}
	s := examSession("op-b", examItem("rb", 0))
	s.Kind, s.RetryOf, s.RetryOfPosition = domain.ExamKindRetry, &b.ID, 1
	mustExam(t, r, s)
	got, err := r.RetryQuestionIDs(ctx, a.ID)
	if err != nil || len(got) != 2 || got[0] != "r1" || got[1] != "r2" {
		t.Errorf("retry questions of a = %v, %v", got, err)
	}
	if got, err := r.RetryQuestionIDs(ctx, 9999); err != nil || got == nil || len(got) != 0 {
		t.Errorf("no retries = %#v, %v; want a non-nil empty list", got, err)
	}
}

func TestExamSaveAnswerAppendsOnlyChangesAndTheLatestEventWins(t *testing.T) {
	r := newTestExamRepo(t)
	ctx := context.Background()
	s := mustExam(t, r, examSession("op-1", examItem("q1", 0), examItem("q2", 0)))
	at := examT0.Add(5 * time.Second)

	if a, wrote, err := r.SaveAnswer(ctx, s.ID, 1, cp(1), at); err != nil || !wrote || a.Choice == nil || *a.Choice != 1 || !a.SavedAt.Equal(at) {
		t.Fatalf("first answer = %+v wrote=%v err=%v", a, wrote, err)
	}
	if _, wrote, err := r.SaveAnswer(ctx, s.ID, 1, cp(1), at.Add(time.Second)); err != nil || wrote {
		t.Errorf("same answer again: wrote=%v err=%v, want no new event", wrote, err)
	}
	if _, wrote, err := r.SaveAnswer(ctx, s.ID, 1, cp(2), at.Add(2*time.Second)); err != nil || !wrote {
		t.Errorf("changed answer: wrote=%v err=%v", wrote, err)
	}
	// Clearing a position that was never answered writes nothing.
	if a, wrote, err := r.SaveAnswer(ctx, s.ID, 2, nil, at); err != nil || wrote || a.Position != 2 || a.Choice != nil {
		t.Errorf("clear of an unanswered position = %+v wrote=%v err=%v", a, wrote, err)
	}
	// Clearing an answered position is an event (a nil choice).
	if _, wrote, err := r.SaveAnswer(ctx, s.ID, 1, nil, at.Add(3*time.Second)); err != nil || !wrote {
		t.Errorf("clear of an answered position: wrote=%v err=%v", wrote, err)
	}
	if _, wrote, _ := r.SaveAnswer(ctx, s.ID, 1, nil, at.Add(4*time.Second)); wrote {
		t.Error("clearing an already-cleared position wrote another event")
	}
	cur, err := r.CurrentAnswers(ctx, s.ID)
	if err != nil || len(cur) != 1 || cur[1].Choice != nil || !cur[1].SavedAt.Equal(at.Add(3*time.Second)) {
		t.Errorf("current answers = %+v, %v", cur, err)
	}
	var events int
	if err := r.db.QueryRow(`SELECT COUNT(*) FROM exam_answers WHERE session_id = ?`, s.ID).Scan(&events); err != nil || events != 3 {
		t.Errorf("answer events = %d, %v; want 3 (set, change, clear)", events, err)
	}
	if got, err := r.CurrentAnswers(ctx, 9999); err != nil || got == nil || len(got) != 0 {
		t.Errorf("answers of no session = %#v, %v", got, err)
	}
}

func TestExamSaveAnswerChecksTheDeadlineAtItsOwnTimeInclusive(t *testing.T) {
	r := newTestExamRepo(t)
	ctx := context.Background()
	s := mustExam(t, r, examSession("op-1", examItem("q1", 0)))
	if _, wrote, err := r.SaveAnswer(ctx, s.ID, 1, cp(0), s.DeadlineAt); err != nil || !wrote {
		t.Errorf("answer exactly at the deadline: wrote=%v err=%v, want accepted", wrote, err)
	}
	if _, _, err := r.SaveAnswer(ctx, s.ID, 1, cp(1), s.DeadlineAt.Add(time.Nanosecond)); !errors.Is(err, domain.ErrExamExpired) {
		t.Errorf("answer after the deadline = %v, want ErrExamExpired", err)
	}
	cur, _ := r.CurrentAnswers(ctx, s.ID)
	if cur[1].Choice == nil || *cur[1].Choice != 0 {
		t.Errorf("a refused answer changed the current one: %+v", cur[1])
	}
	if _, _, err := r.SaveAnswer(ctx, 9999, 1, cp(0), examT0); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("unknown session = %v, want ErrNotFound", err)
	}
}

func TestExamSubmitScoresMergesAndReplaysOnlyForTheSameAnswers(t *testing.T) {
	r := newTestExamRepo(t)
	ctx := context.Background()
	s := mustExam(t, r, examSession("op-1", examItem("q1", 1), examItem("q2", 2), examItem("q3", 0)))
	if sub, _ := r.GetSubmission(ctx, s.ID); sub != nil {
		t.Fatalf("submission before submit = %+v", sub)
	}
	// Saved: q1 right, q2 wrong. Submitted over it: q2 corrected, q3 right.
	r.SaveAnswer(ctx, s.ID, 1, cp(1), examT0.Add(time.Second))
	r.SaveAnswer(ctx, s.ID, 2, cp(0), examT0.Add(2*time.Second))
	at := examT0.Add(10 * time.Second)
	sub, replay, err := r.Submit(ctx, s.ID, map[int]*int{2: cp(2), 3: cp(0)}, at)
	if err != nil || replay {
		t.Fatalf("Submit = %v replay=%v", err, replay)
	}
	if sub.Correct != 3 || sub.Total != 3 || !sub.SubmittedAt.Equal(at) || sub.SessionID != s.ID {
		t.Errorf("submission = %+v", sub)
	}
	stored, err := r.GetSubmission(ctx, s.ID)
	if err != nil || stored == nil || stored.Correct != 3 || stored.AnswersSHA256 != sub.AnswersSHA256 ||
		len(stored.Answers) != 3 || *stored.Answers[2] != 2 || !stored.SubmittedAt.Equal(at) {
		t.Fatalf("stored = %+v, %v", stored, err)
	}
	cur, _ := r.CurrentAnswers(ctx, s.ID)
	if len(cur) != 3 || *cur[2].Choice != 2 || *cur[3].Choice != 0 {
		t.Errorf("submit did not append the merged answers as events: %+v", cur)
	}
	// Same final answers (here: nothing new, merged state is identical) replay, even after the deadline.
	late := s.DeadlineAt.Add(time.Hour)
	if again, replay, err := r.Submit(ctx, s.ID, map[int]*int{}, late); err != nil || !replay || !again.SubmittedAt.Equal(at) {
		t.Errorf("replay = %+v replay=%v err=%v", again, replay, err)
	}
	if _, _, err := r.Submit(ctx, s.ID, map[int]*int{1: cp(0)}, at); !errors.Is(err, domain.ErrExamAlreadySubmitted) {
		t.Errorf("other answers = %v, want ErrExamAlreadySubmitted", err)
	}
	if _, _, err := r.SaveAnswer(ctx, s.ID, 1, cp(0), at); !errors.Is(err, domain.ErrExamClosed) {
		t.Errorf("SaveAnswer after submit = %v, want ErrExamClosed", err)
	}
}

func TestExamSubmitAfterTheDeadlineWritesNothing(t *testing.T) {
	r := newTestExamRepo(t)
	ctx := context.Background()
	s := mustExam(t, r, examSession("op-1", examItem("q1", 0)))
	if _, _, err := r.Submit(ctx, s.ID, map[int]*int{1: cp(0)}, s.DeadlineAt.Add(time.Second)); !errors.Is(err, domain.ErrExamExpired) {
		t.Fatalf("late submit = %v, want ErrExamExpired", err)
	}
	if sub, _ := r.GetSubmission(ctx, s.ID); sub != nil {
		t.Errorf("a refused submit stored %+v", sub)
	}
	cur, _ := r.CurrentAnswers(ctx, s.ID)
	if len(cur) != 0 {
		t.Errorf("a refused submit appended answers: %+v", cur)
	}
	// At the deadline itself it is still accepted.
	if _, _, err := r.Submit(ctx, s.ID, map[int]*int{1: cp(0)}, s.DeadlineAt); err != nil {
		t.Errorf("submit at the deadline = %v, want accepted", err)
	}
	if _, _, err := r.Submit(ctx, 9999, nil, examT0); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("unknown session = %v, want ErrNotFound", err)
	}
}

func TestExamSubmitWithNoAnswersScoresZeroAndStoresBlanks(t *testing.T) {
	r := newTestExamRepo(t)
	ctx := context.Background()
	s := mustExam(t, r, examSession("op-1", examItem("q1", 0), examItem("q2", 0)))
	sub, _, err := r.Submit(ctx, s.ID, nil, examT0.Add(time.Second))
	if err != nil || sub.Correct != 0 || sub.Total != 2 || len(sub.Answers) != 2 || sub.Answers[1] != nil || sub.Answers[2] != nil {
		t.Fatalf("blank submit = %+v, %v", sub, err)
	}
	stored, _ := r.GetSubmission(ctx, s.ID)
	if stored == nil || len(stored.Answers) != 2 || stored.Answers[1] != nil {
		t.Errorf("stored blanks = %+v", stored)
	}
	if cur, _ := r.CurrentAnswers(ctx, s.ID); len(cur) != 0 {
		t.Errorf("blank positions were written as events: %+v", cur)
	}
}

func TestExamLoadItemsRefusesCorruptStoredRows(t *testing.T) {
	r := newTestExamRepo(t)
	ctx := context.Background()
	s := mustExam(t, r, examSession("op-1", examItem("q1", 0), examItem("q2", 0)))
	if _, err := r.db.Exec(`UPDATE exam_session_items SET position = 3 WHERE session_id = ? AND position = 2`, s.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := r.GetSession(ctx, s.ID); err == nil {
		t.Error("a gap in item positions was read as a session")
	}
	if _, err := r.db.Exec(`UPDATE exam_session_items SET position = 2, content_json = 'not json' WHERE session_id = ? AND position = 3`, s.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := r.GetSession(ctx, s.ID); err == nil {
		t.Error("an undecodable item was read as a session")
	}
}

func TestExamGetSubmissionRefusesCorruptStoredAnswers(t *testing.T) {
	r := newTestExamRepo(t)
	ctx := context.Background()
	s := mustExam(t, r, examSession("op-1", examItem("q1", 0), examItem("q2", 0)))
	if _, _, err := r.Submit(ctx, s.ID, map[int]*int{1: cp(0)}, examT0.Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	for name, answers := range map[string]string{
		"not json":         `not json`,
		"non-position key": `{"one": 0, "2": null}`,
	} {
		if _, err := r.db.Exec(`UPDATE exam_submissions SET answers_json = ? WHERE session_id = ?`, answers, s.ID); err != nil {
			t.Fatal(err)
		}
		sub, err := r.GetSubmission(ctx, s.ID)
		if err == nil || sub != nil {
			t.Errorf("%s: GetSubmission = %+v, %v; want an error and no submission", name, sub, err)
		}
	}
}
