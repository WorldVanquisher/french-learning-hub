package application

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"
	_ "time/tzdata"

	"french-learning-app/internal/domain"
)

// savedAt is a notebook that saved one mistake at each of the given times.
type savedAt []time.Time

func (s savedAt) ListSources(context.Context) ([]domain.LearningCaptureSource, error) {
	var out []domain.LearningCaptureSource
	for i, at := range s {
		out = append(out, domain.LearningCaptureSource{EntryID: int64(i + 1), CreatedAt: at})
	}
	return out, nil
}
func (savedAt) CurrentMarks(context.Context) (map[int64]domain.RetryMark, error) { return nil, nil }

func weekAt(t *testing.T, saved savedAt, now time.Time, loc *time.Location, weeksAgo int) LearningWeek {
	t.Helper()
	s := NewLearningWeekService(nil, nil, saved)
	s.now = func() time.Time { return now.UTC() }
	w, err := s.Week(context.Background(), loc, weeksAgo)
	if err != nil {
		t.Fatal(err)
	}
	return w
}

func reviewedLine(w LearningWeek) string {
	parts := []string{}
	for _, d := range w.Days {
		parts = append(parts, fmt.Sprintf("%s=%d", d.Day[5:], d.Reviewed))
	}
	return strings.Join(parts, " ")
}

// Four weeks before 3 December 2026 is the Toronto week in which the clocks go
// back (1 November, a 25-hour day): one row per calendar day, and work done
// just after midnight or late in the evening stays on its own day.
func TestLearningWeek_AWeekBackAcrossTheTorontoClockChange(t *testing.T) {
	toronto := zone(t, "America/Toronto")
	var saved savedAt
	for d := 29; d <= 37; d++ { // 29 October to 6 November
		saved = append(saved, time.Date(2026, 10, d, 0, 30, 0, 0, toronto), time.Date(2026, 10, d, 23, 30, 0, 0, toronto))
	}
	w := weekAt(t, saved, time.Date(2026, 12, 3, 12, 0, 0, 0, toronto), toronto, 4)
	if got := reviewedLine(w); got != "10-30=2 10-31=2 11-01=2 11-02=2 11-03=2 11-04=2 11-05=2" {
		t.Fatalf("days: %s", got)
	}
	if w.From != "2026-10-30" || w.To != "2026-11-05" || w.Reviewed != 14 {
		t.Fatalf("window: %+v", w)
	}
}

// Weeks are moved by local calendar days, not by 168 hours or on the UTC date:
// close to midnight either of those lands on the wrong day.
func TestLearningWeek_MovesByLocalCalendarDays(t *testing.T) {
	toronto := zone(t, "America/Toronto")
	for _, c := range []struct {
		now      time.Time
		weeksAgo int
		from, to string
	}{
		{time.Date(2026, 11, 5, 23, 30, 0, 0, toronto), 1, "2026-10-23", "2026-10-29"}, // across the autumn change
		{time.Date(2026, 3, 12, 0, 30, 0, 0, toronto), 1, "2026-02-27", "2026-03-05"},  // across the spring change
		{time.Date(2026, 11, 8, 0, 15, 0, 0, toronto), 1, "2026-10-26", "2026-11-01"},
		{time.Date(2026, 12, 3, 22, 0, 0, 0, toronto), 0, "2026-11-27", "2026-12-03"},
		{time.Date(2026, 12, 3, 22, 0, 0, 0, toronto), 52, "2025-11-28", "2025-12-04"},
	} {
		w := weekAt(t, nil, c.now, toronto, c.weeksAgo)
		if w.From != c.from || w.To != c.to || len(w.Days) != 7 {
			t.Errorf("now %s, %d weeks ago: %s..%s, want %s..%s", c.now, c.weeksAgo, w.From, w.To, c.from, c.to)
		}
	}
}

// Some zones skip midnight when the clocks go forward (Havana, 8 March 2026;
// Santiago, 6 September 2026). The week still has seven different days.
func TestLearningWeek_ASkippedMidnightLosesNoDay(t *testing.T) {
	for _, c := range []struct {
		zone, want string
		now        time.Time
		weeksAgo   int
	}{
		{"America/Havana", "03-05=1 03-06=1 03-07=1 03-08=1 03-09=1 03-10=1 03-11=1", time.Date(2026, 3, 11, 17, 0, 0, 0, time.UTC), 0},
		{"America/Havana", "03-02=1 03-03=1 03-04=1 03-05=1 03-06=1 03-07=1 03-08=1", time.Date(2026, 3, 15, 17, 0, 0, 0, time.UTC), 1},
		{"America/Santiago", "09-06=1 09-07=1 09-08=1 09-09=1 09-10=1 09-11=1 09-12=1", time.Date(2026, 9, 12, 16, 0, 0, 0, time.UTC), 0},
	} {
		loc := zone(t, c.zone)
		var saved savedAt
		for d := -40; d <= 3; d++ {
			y, m, day := c.now.Date()
			saved = append(saved, time.Date(y, m, day+d, 12, 0, 0, 0, loc))
		}
		if got := reviewedLine(weekAt(t, saved, c.now, loc, c.weeksAgo)); got != c.want {
			t.Errorf("%s, %d weeks ago: %s", c.zone, c.weeksAgo, got)
		}
	}
}

// The share threshold applies to each week on its own.
func TestLearningWeek_ShareThresholdIsPerWeek(t *testing.T) {
	now := time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)
	var saved savedAt
	for i := 0; i < LearningWeekMinForShares; i++ {
		saved = append(saved, now.Add(-time.Hour))
	}
	for i := 0; i < LearningWeekMinForShares-1; i++ {
		saved = append(saved, now.AddDate(0, 0, -7))
	}
	if w := weekAt(t, saved, now, time.UTC, 0); w.Sparse || w.ProductionShare == nil || w.Reviewed != 20 {
		t.Fatalf("this week: %+v", w)
	}
	if w := weekAt(t, saved, now, time.UTC, 1); !w.Sparse || w.ProductionShare != nil || w.Reviewed != 19 {
		t.Fatalf("one week ago: %+v", w)
	}
}
