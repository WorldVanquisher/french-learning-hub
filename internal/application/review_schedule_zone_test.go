package application

// Zones where clocks go forward at midnight (the day has no 00:00) must keep
// calendar-day arithmetic, and zones without such days must give, day for day,
// what they gave before that was fixed.

import (
	"crypto/sha256"
	"fmt"
	"strings"
	"testing"
	"time"
	_ "time/tzdata"
)

// scheduleYear lists every recommendation of 2026 in loc: each day, ladder
// steps 1 to 4 (+1, +3, +7, +14 days) from an attempt made just after
// midnight, at noon and just before midnight, and a recovery item that day.
func scheduleYear(loc *time.Location) string {
	var b strings.Builder
	for d := 0; d < 365; d++ {
		for _, clock := range [][2]int{{0, 30}, {12, 0}, {23, 30}} {
			now := time.Date(2026, 1, 1+d, clock[0], clock[1], 0, 0, loc)
			r := NextRecommendation(ScheduleInput{Class: SchedRecovery}, now, loc)
			fmt.Fprintf(&b, "%s %s %s\n", now.Format(time.RFC3339), r.Day, r.Due.Format(time.RFC3339))
			for n := 1; n <= len(SchedLadderDays); n++ {
				done := make([]time.Time, n)
				done[n-1] = now
				r := NextRecommendation(ScheduleInput{Class: SchedReview, Completed: done}, now, loc)
				fmt.Fprintf(&b, " %d %s %s %d %s\n", n, r.Day, r.Due.Format(time.RFC3339), IntervalDays(r, now, loc), r.Rule)
			}
		}
	}
	return b.String()
}

// The hashes were taken from the code before the skipped-midnight fix.
func TestSchedule_ZonesWithEveryMidnightAreUnchanged(t *testing.T) {
	for name, want := range map[string]string{
		"America/Toronto": "4450198a5ed4b5c899384ff101c82608aff4603061b8e3ccf6958f91c6a0f91b",
		"Europe/Paris":    "3d71361fe784ab8dcebea57d1d6f07222cfafbf1ea704013c5d24dd40b321fe0",
		"Asia/Shanghai":   "ed689ceacb560b18859796fe4ac56b6662b9e5487b379972ce4d45e0bbcc6557",
	} {
		if got := fmt.Sprintf("%x", sha256.Sum256([]byte(scheduleYear(zone(t, name))))); got != want {
			t.Errorf("%s: recommendations of 2026 changed: %s", name, got)
		}
	}
}

// Havana, Santiago and the Azores each skip one midnight in 2026.
func TestSchedule_SkippedMidnightKeepsCalendarDays(t *testing.T) {
	for _, c := range []struct {
		zone, done string
		n          int
		day        string
	}{
		{"America/Havana", "2026-03-07", 1, "2026-03-08"},
		{"America/Havana", "2026-03-05", 2, "2026-03-08"},
		{"America/Havana", "2026-03-08", 1, "2026-03-09"},
		{"America/Santiago", "2026-09-05", 1, "2026-09-06"},
		{"America/Santiago", "2026-09-06", 1, "2026-09-07"},
		{"Atlantic/Azores", "2026-03-28", 1, "2026-03-29"},
		{"Atlantic/Azores", "2026-03-29", 1, "2026-03-30"},
	} {
		loc := zone(t, c.zone)
		now := noonOf(t, c.done, loc)
		done := make([]time.Time, c.n)
		done[c.n-1] = now
		r := NextRecommendation(ScheduleInput{Class: SchedReview, Completed: done}, now, loc)
		if want := c.day; r.Day != want || LocalDay(r.Due, loc) != want || IntervalDays(r, now, loc) != SchedLadderDays[c.n-1] {
			t.Errorf("%s %s +%dd: due %s (%s), %d days; want %s", c.zone, c.done, SchedLadderDays[c.n-1], r.Day, r.Due, IntervalDays(r, now, loc), want)
		}
	}
}

// On the day without a midnight, "today" is still that day, its due time is the
// first instant the day has, and an overdue item is due on it.
func TestSchedule_TheDayWithoutMidnightIsItsOwnDay(t *testing.T) {
	for _, c := range []struct{ zone, day string }{
		{"America/Havana", "2026-03-08"},
		{"America/Santiago", "2026-09-06"},
		{"Atlantic/Azores", "2026-03-29"},
	} {
		loc := zone(t, c.zone)
		now := noonOf(t, c.day, loc)
		for name, in := range map[string]ScheduleInput{
			"recovery": {Class: SchedRecovery},
			"overdue":  {Class: SchedReview, Completed: []time.Time{now.AddDate(0, 0, -5)}},
		} {
			r := NextRecommendation(in, now, loc)
			if r.Day != c.day || LocalDay(r.Due, loc) != c.day || LocalDay(r.Due.Add(-time.Second), loc) >= c.day {
				t.Errorf("%s %s: due %s (%s), want the start of %s", c.zone, name, r.Day, r.Due, c.day)
			}
			if got := DueOn([]Recommendation{r}, now.AddDate(0, 0, -1), loc); len(got) != 0 {
				t.Errorf("%s %s: due the day before: %v", c.zone, name, got)
			}
		}
	}
}

// The simulated week has seven different calendar days, so the same items done
// on the same local dates give the same daily load as in a zone that never
// skips a midnight.
func TestSimulateWeek_NoDayTwiceAndNoneMissing(t *testing.T) {
	week := func(name, start string) string {
		loc := zone(t, name)
		now := noonOf(t, start, loc)
		return fmt.Sprint(SimulateWeek([]ScheduleInput{
			{Key: "A", Class: SchedNew},
			{Key: "B", Class: SchedReview, Completed: []time.Time{now.AddDate(0, 0, -1)}},
			{Key: "C", Class: SchedReview, Completed: []time.Time{now, now}},
			{Key: "D", Class: SchedReview, Completed: []time.Time{now.AddDate(0, 0, 1)}},
		}, now, loc))
	}
	for _, c := range []struct{ zone, start string }{
		{"America/Havana", "2026-03-05"},
		{"America/Havana", "2026-03-08"},
		{"America/Santiago", "2026-09-03"},
		{"Atlantic/Azores", "2026-03-26"},
	} {
		if got, want := week(c.zone, c.start), week("UTC", c.start); got != want {
			t.Errorf("%s from %s: daily load %s, want %s", c.zone, c.start, got, want)
		}
	}
}

func noonOf(t *testing.T, day string, loc *time.Location) time.Time {
	t.Helper()
	d, err := time.ParseInLocation("2006-01-02 15:04", day+" 12:00", loc)
	if err != nil {
		t.Fatal(err)
	}
	return d
}
