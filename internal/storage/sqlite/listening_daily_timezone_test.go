package sqlite

import (
	"context"
	"testing"
	"time"
	_ "time/tzdata"

	"french-learning-app/internal/domain"
)

// The daily cap stores each automatic preparation's day (pull_day) as a
// calendar day in LISTENING_TIMEZONE at the time, and later compares it with
// today's day in the zone set now. When that setting moves 14 hours back
// (Asia/Tokyo to America/Toronto), the Tokyo day 2027-01-01 already holds a
// preparation made on the Toronto evening of 12-31: Toronto's 01-01 then
// finds its cap used and prepares nothing. One automatic lesson is skipped;
// none is lost from the library. docs/TIMEZONE.md (T5).
func TestPullDay_ZoneSettingMovedBackSkipsOneAutomaticDay(t *testing.T) {
	tokyo, err := time.LoadLocation("Asia/Tokyo")
	if err != nil {
		t.Fatal(err)
	}
	toronto, err := time.LoadLocation("America/Toronto")
	if err != nil {
		t.Fatal(err)
	}
	r := newDailyRig(t)
	ctx := context.Background()
	for i, at := range []time.Time{
		time.Date(2026, 12, 31, 9, 0, 0, 0, tokyo), // Toronto 12-30 19:00
		time.Date(2027, 1, 1, 9, 0, 0, 0, tokyo),   // Toronto 12-31 19:00
	} {
		m, _, run := r.playlisted(t, []string{"aaaaaaaaaaa", "bbbbbbbbbbb"}[i])
		if _, _, _, err := r.repo.StartPreparation(ctx, r.pullPrep([]string{"p1", "p2"}[i], m, run, domain.ListeningDay(at, tokyo), at)); err != nil {
			t.Fatal(err)
		}
	}
	// LISTENING_TIMEZONE is now America/Toronto.
	for _, c := range []struct {
		now  time.Time
		want int
	}{
		{time.Date(2026, 12, 31, 20, 0, 0, 0, toronto), 1}, // the Tokyo 12-31 one
		{time.Date(2027, 1, 1, 10, 0, 0, 0, toronto), 1},   // the Tokyo 01-01 one, made the evening before
		{time.Date(2027, 1, 2, 10, 0, 0, 0, toronto), 0},
	} {
		day := domain.ListeningDay(c.now, toronto)
		n, err := r.repo.PullPreparationsOnDay(ctx, day)
		if err != nil || n != c.want {
			t.Errorf("Toronto %s: %d used (%v), want %d", day, n, err, c.want)
		}
	}
	if n := r.count(t, `SELECT COUNT(*) FROM listening_preparations WHERE trigger = 'pull'`); n != 2 {
		t.Fatalf("pull preparations = %d, want 2", n)
	}
}
