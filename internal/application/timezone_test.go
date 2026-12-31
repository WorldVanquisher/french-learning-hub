package application

// Whose clock names "today" (docs/TIMEZONE.md). Records keep UTC instants; a
// day is the instant's calendar day in the zone the reader sends (?zone=, the
// browser's). These tests fix the clock and the zones: the server process's own
// zone (time.Local, TZ) never changes a day, and a learner whose device moves
// from Tokyo to Toronto (14 hours back) sees the same instants regrouped.

import (
	"testing"
	"time"
	_ "time/tzdata"
)

// withLocal runs f with the process zone set to name, as TZ=name would.
func withLocal(t *testing.T, name string, f func()) {
	t.Helper()
	saved := time.Local
	time.Local = zone(t, name)
	defer func() { time.Local = saved }()
	f()
}

func dayCounts(w LearningWeek) map[string]int {
	out := map[string]int{}
	for _, d := range w.Days {
		if d.Production > 0 {
			out[d.Day] = d.Production
		}
	}
	return out
}

// The server's own zone decides nothing: the same events, clock and learner
// zone give the same week, schedule and listening day whatever TZ the server
// process runs with (the NAS is America/Toronto, a container is often UTC).
func TestTimezone_ServerProcessZoneChangesNoDay(t *testing.T) {
	tokyo, toronto := zone(t, "Asia/Tokyo"), zone(t, "America/Toronto")
	now := time.Date(2026, 12, 31, 23, 30, 0, 0, time.UTC) // Toronto 18:30, Tokyo 08:30 next day
	events := []LearningEvent{
		{Kind: EventProduction, Key: "speaking:take:1", Exercise: "speaking:exercise:1", At: time.Date(2026, 12, 31, 4, 30, 0, 0, time.UTC)},
		{Kind: EventProduction, Key: "writing:draft:2", Exercise: "writing:task:2", At: time.Date(2026, 12, 30, 15, 0, 0, 0, time.UTC)},
	}
	attempt := ScheduleInput{Key: "k", Class: SchedReview, Completed: []time.Time{time.Date(2026, 12, 30, 23, 0, 0, 0, time.UTC)}}
	type answer struct {
		week     string
		due, day string
	}
	read := func() map[string]answer {
		out := map[string]answer{}
		for _, loc := range []*time.Location{time.UTC, tokyo, toronto} {
			w := BuildLearningWeek(events, now, loc)
			r := NextRecommendation(attempt, now, loc)
			out[loc.String()] = answer{week: w.From + ".." + w.To + " " + fmtCounts(dayCounts(w)), due: r.Day, day: LocalDay(now, loc)}
		}
		return out
	}
	var first map[string]answer
	for _, server := range []string{"UTC", "Asia/Tokyo", "America/Toronto", "Pacific/Kiritimati"} {
		withLocal(t, server, func() {
			got := read()
			if first == nil {
				first = got
				return
			}
			for k, v := range got {
				if first[k] != v {
					t.Errorf("server TZ=%s, learner %s: %+v, want %+v (as with TZ=UTC)", server, k, v, first[k])
				}
			}
		})
	}
	// And the learner's zone does decide: at this instant Toronto is on 12-31, Tokyo on 01-01.
	if first["America/Toronto"].day != "2026-12-31" || first["Asia/Tokyo"].day != "2027-01-01" {
		t.Fatalf("today = %+v", first)
	}
}

func fmtCounts(m map[string]int) string {
	s := ""
	for _, d := range []string{"2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01"} {
		if n := m[d]; n > 0 {
			s += d[5:] + "=" + string(rune('0'+n)) + " "
		}
	}
	return s
}

// A record made on a Tokyo morning is, read from Toronto, on the day before:
// it moves a day, it is not lost and not counted twice.
func TestTimezone_TokyoMorningRecordIsOnThePreviousDayInToronto(t *testing.T) {
	tokyo, toronto := zone(t, "Asia/Tokyo"), zone(t, "America/Toronto")
	at := time.Date(2026, 12, 31, 8, 0, 0, 0, tokyo) // 2026-12-30 18:00 in Toronto
	now := time.Date(2026, 12, 31, 12, 0, 0, 0, toronto)
	events := []LearningEvent{{Kind: EventProduction, Key: "speaking:take:1", Exercise: "speaking:exercise:1", At: at}}

	if got := dayCounts(BuildLearningWeek(events, at.Add(time.Hour), tokyo)); got["2026-12-31"] != 1 || len(got) != 1 {
		t.Fatalf("read in Tokyo: %v, want 12-31 only", got)
	}
	w := BuildLearningWeek(events, now, toronto)
	if got := dayCounts(w); got["2026-12-30"] != 1 || len(got) != 1 {
		t.Fatalf("read in Toronto: %v, want 12-30 only", got)
	}
	if w.Production != 1 || w.ActiveDays != 1 {
		t.Fatalf("Toronto totals: production %d, active days %d; want 1, 1", w.Production, w.ActiveDays)
	}
	// Review Today's day for the same item, and its next due day (+1 day ladder step).
	if d := LocalDay(at, toronto); d != "2026-12-30" {
		t.Fatalf("since_day in Toronto = %s", d)
	}
	in := ScheduleInput{Key: "k", Class: SchedReview, Completed: []time.Time{at}}
	if r := NextRecommendation(in, at.Add(time.Hour), tokyo); r.Day != "2027-01-01" {
		t.Fatalf("due in Tokyo = %s (%s)", r.Day, r.Rule)
	}
	// From Toronto the step starts on 12-30, so it is due 12-31: today, one day
	// earlier than Tokyo said, never later and never skipped.
	if r := NextRecommendation(in, now, toronto); r.Day != "2026-12-31" {
		t.Fatalf("due in Toronto = %s (%s)", r.Day, r.Rule)
	}
}

// "Once per kind, key and local day" is per reader's day: two completions of
// one item on one Tokyo day (08:00 and 20:00) count once in Tokyo, but fall on
// two Toronto days and count twice there. Known; see docs/TIMEZONE.md (T3).
func TestTimezone_OneTokyoDayCanBeTwoTorontoDays(t *testing.T) {
	tokyo, toronto := zone(t, "Asia/Tokyo"), zone(t, "America/Toronto")
	events := []LearningEvent{
		{Kind: EventReviewed, Key: "notebook:entry:7", At: time.Date(2026, 12, 30, 8, 0, 0, 0, tokyo)},  // Toronto 12-29 18:00
		{Kind: EventReviewed, Key: "notebook:entry:7", At: time.Date(2026, 12, 30, 20, 0, 0, 0, tokyo)}, // Toronto 12-30 06:00
	}
	inTokyo := BuildLearningWeek(events, time.Date(2026, 12, 31, 12, 0, 0, 0, tokyo), tokyo)
	if inTokyo.Reviewed != 1 || inTokyo.Duplicates != 1 || inTokyo.ActiveDays != 1 {
		t.Fatalf("Tokyo: reviewed %d, duplicates %d, active days %d; want 1, 1, 1", inTokyo.Reviewed, inTokyo.Duplicates, inTokyo.ActiveDays)
	}
	inToronto := BuildLearningWeek(events, time.Date(2026, 12, 31, 12, 0, 0, 0, toronto), toronto)
	if inToronto.Reviewed != 2 || inToronto.Duplicates != 0 || inToronto.ActiveDays != 2 {
		t.Fatalf("Toronto: reviewed %d, duplicates %d, active days %d; want 2, 0, 2", inToronto.Reviewed, inToronto.Duplicates, inToronto.ActiveDays)
	}
}

// At a week's edge the move of one day takes a record into the week before:
// this week no longer shows it, weeks_ago=1 does. Nothing is counted in both.
func TestTimezone_EdgeRecordMovesToTheWeekBefore(t *testing.T) {
	tokyo, toronto := zone(t, "Asia/Tokyo"), zone(t, "America/Toronto")
	at := time.Date(2026, 12, 25, 8, 0, 0, 0, tokyo) // first day of Tokyo's week ending 12-31; Toronto 12-24
	events := []LearningEvent{{Kind: EventProduction, Key: "writing:draft:1", Exercise: "writing:task:1", At: at}}
	if w := BuildLearningWeek(events, time.Date(2026, 12, 31, 20, 0, 0, 0, tokyo), tokyo); w.From != "2026-12-25" || w.Production != 1 {
		t.Fatalf("Tokyo week %s..%s production %d", w.From, w.To, w.Production)
	}
	now := time.Date(2026, 12, 31, 12, 0, 0, 0, toronto)
	this := BuildLearningWeek(events, now, toronto)
	before := BuildLearningWeek(events, localNoon(now, -7, toronto), toronto)
	if this.Production != 0 || before.Production != 1 || before.To != "2026-12-24" {
		t.Fatalf("Toronto: this week %d, week before %d (to %s); want 0, 1, 2026-12-24", this.Production, before.Production, before.To)
	}
}
