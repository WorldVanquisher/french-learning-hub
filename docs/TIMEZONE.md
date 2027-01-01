# Time zones: whose clock names "today"

What "today", "this week" and "day N" mean when the server, the phone and the
laptop are in different time zones, or when a device's zone has just changed
(for example a laptop moved from Asia/Tokyo to America/Toronto, 14 hours back).
Every finding names the code, the test that shows it, and how to reproduce it.

## The rule

Records store instants in UTC (`ts()` in `internal/transport/http/listening.go`,
`rfc()` in `internal/application/history_export.go`). A calendar day is never
stored for learning records: it is derived on every read, from the instant, in
the zone the reader sends.

- The browser sends its IANA zone as `?zone=` (`learnerZone()` in
  `web/src/api/client.ts`, from `Intl.DateTimeFormat().resolvedOptions()`).
  Without one the server uses UTC and says so in the answer's `zone`.
- The server process's own zone (`TZ`, `time.Local`) decides nothing: the NAS
  runs America/Toronto, a container usually UTC, and both give the same days.
  `TestTimezone_ServerProcessZoneChangesNoDay`
  (`internal/application/timezone_test.go`) runs the week, the schedule and
  "today" under four process zones and compares them.

The one stored day is the listening daily cap's `pull_day` (T5).

## Where each "day" comes from

| Place | Whose clock | Code |
| --- | --- | --- |
| Review Today: `today`, each item's `since_day`, the next review's `due_day` | browser zone (`?zone=`), server instant | `internal/transport/http/review_today.go`, `internal/application/review_schedule.go` (`LocalDay`, `addDays`) |
| This week, Last 8 weeks, Repeated mistakes | browser zone (`?zone=`) | `internal/application/learning_week.go` (`BuildLearningWeek`, `localNoon`), `repeated_mistakes.go` |
| Starter course "day N" | no clock: N is the first pack day not worked on yet | `web/src/pages/StarterCourse.tsx`, `internal/transport/http/starter_course.go` |
| Daily listening cap ("one automatic lesson per day") | `LISTENING_TIMEZONE` (server setting, default UTC) | `internal/config/listening_daily.go`, `domain.ListeningDay` |
| History export (NDJSON and text copy) | UTC instants (`...Z`), no days | `internal/application/history_export.go` |
| Anki file name, dates shown next to saved items | the browser's zone | `web/src/pages/anki.ts`, `toLocaleDateString` in the pages |
| `cmd/history-export` default file name | the zone of the machine running it | `cmd/history-export/main.go` |
| `cmd/obsidian-export` learning week | `-zone` flag, default UTC | `cmd/obsidian-export/main.go` |

There is no streak ("days in a row") in the app; This week's `active_days` is
the nearest count.

## Findings

### T1. An open tab kept yesterday after midnight (fixed)

Review Today was read once when the page opened. A phone tab left open
overnight, shown again in the morning, kept the previous day's `today`, its
`due_day`s and This week. Now the page reads again when it is shown
(`visibilitychange`, `pageshow`) and the browser's day in its zone is no longer
the answer's `today`. Shown again on the same day, it reads nothing more.
The page listens from the moment it opens: shown again while its read is
still on the way (a phone woken up with a slow network), it compares with the
day and zone that read was sent for, so that return is not missed either.

Reproduce: `web/src/pages/ReviewTodayZone.test.tsx`, "reads again when shown
after the learner's midnight" (TZ America/Toronto, 23:30, then 00:10).

### T2. A zone change kept the old zone on the screen (fixed)

The same tab after the device's zone changed (Tokyo to Toronto) kept Tokyo's
days. Review Today now also reads again when the browser's zone is not the
answer's `zone`, even on the same calendar day. "Last 8 weeks" kept the zone it
was opened in for every later round, so after a refresh the screen showed two
zones; it now takes the zone at the start of each round of eight reads (still
one zone for all eight).

Reproduce: `ReviewTodayZone.test.tsx`, "reads again in the new zone" and "Last
8 weeks across a zone change".

### T3. After a zone change, past records are regrouped (by design; known)

Days are the reader's. Read from Toronto, a record made at 08:00 on a Tokyo
morning is on the day before (18:00 Toronto). It moves a day; it is not lost
and not counted twice in one reading. But "once per kind, key and local day"
is also the reader's day: one item done twice on one Tokyo day (08:00 and
20:00) counts once from Tokyo and twice from Toronto (two Toronto days), and
`active_days` grows by one. The reverse move (Toronto to Tokyo) can merge two
days into one.

Reproduce: `TestTimezone_TokyoMorningRecordIsOnThePreviousDayInToronto`,
`TestTimezone_OneTokyoDayCanBeTwoTorontoDays`.

Fixing this would need the zone the learner was in to be stored with each
record (a schema change). Recommendation: keep it as is; the week is a
summary, nothing is scheduled or scored from it.

### T4. A record at a week's edge moves to the week before (by design)

A record on the first day of Tokyo's week is, from Toronto, on the last day of
the previous week: This week no longer shows it, `weeks_ago=1` does. No week
counts it twice.

Reproduce: `TestTimezone_EdgeRecordMovesToTheWeekBefore`.

### T5. Changing `LISTENING_TIMEZONE` can skip or double one automatic lesson (known)

The cap stores each automatic preparation's day as a date in
`LISTENING_TIMEZONE` at that moment (`pull_day`) and compares it with today in
the zone set now. Moved 14 hours back (Tokyo to Toronto), the Tokyo day
2027-01-01 already holds the preparation made on the Toronto evening of 12-31,
so Toronto's 01-01 finds its cap used and prepares nothing that day. Moved
forward, one day can get two. Explicit Prepare clicks are not affected, and no
lesson is lost.

Reproduce: `TestPullDay_ZoneSettingMovedBackSkipsOneAutomaticDay`
(`internal/storage/sqlite/listening_daily_timezone_test.go`).

Recommendation: set `LISTENING_TIMEZONE` once, to the zone the learner lives
in (the daily timer's `OnCalendar` zone with it), and expect one skipped day
after changing it. Storing instants instead of days would need a migration.

### T6. Phone and laptop in different zones at once (by design)

Each device reads in its own zone, so the same record can be on a different
day on each, and their "today" can differ for up to a day. Nothing is stored
per day, so neither device's reading changes what the other sees, and "Done
for today" (the notebook's retry save) is not tied to a day.

### T7. Exports and other dates

- The history export keeps UTC instants with `Z`; nothing moves a day. The text
  copy prints them as they are (UTC), so a Toronto evening reads as the next
  date there. Suggestion (not done: it changes an export format): add the
  learner's local day next to each instant in the text copy.
- `cmd/obsidian-export` writes the learning week in UTC unless `-zone` is
  given: a Toronto learner should pass `-zone America/Toronto`.
- `cmd/history-export`'s default name uses the local date of the machine that
  runs it, which is the learner's machine; dates inside the file are UTC.

## Tests

```sh
go test -run 'TestTimezone' ./internal/application/
go test -run 'TestPullDay_' ./internal/storage/sqlite/
cd web && npx vitest run src/pages/ReviewTodayZone.test.tsx
```

The Go tests fix the clock and set `time.Local`; the web test fixes `TZ` and a
faked `Date`.
