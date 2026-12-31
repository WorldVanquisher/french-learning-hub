package domain

import (
	"fmt"
	"strings"
	"time"
)

// Starter course (flh_starter_course_v1). A machine-written, embedded set of
// daily practice (internal/starter/pack) that an empty instance can import with
// no provider call. It uses only existing tables: each day becomes an authored
// reading lesson with its exercise, an authored listening script with its
// exercise, and an authored writing task. Rows are named by a unique key under
// StarterCourseID (pack_passage_id, pack_script_id, prompt_id), so a second
// import adds nothing and removal touches only those rows.

// StarterCourseID is the pack format and the prefix of every starter key.
const StarterCourseID = "flh_starter_course_v1"

// StarterAuthoredGenerator is the provenance of an imported starter exercise
// (reading and listening). It is authored, never generated, and unreviewed.
const StarterAuthoredGenerator = "authored:" + StarterCourseID

// StarterKey is the stored key of one starter record, e.g.
// flh_starter_course_v1/d01-reading.
func StarterKey(day int, part string) string {
	return fmt.Sprintf("%s/d%02d-%s", StarterCourseID, day, part)
}

// IsStarterKey reports whether a stored pack key belongs to the starter course.
func IsStarterKey(key string) bool { return strings.HasPrefix(key, StarterCourseID+"/") }

// IsAuthoredListeningGenerator reports whether an exercise generator is one of
// the authored script provenances (the workbook pack or the starter course).
// A generated exercise (openai:…, anthropic:…) never is.
func IsAuthoredListeningGenerator(generator string) bool {
	return generator == ListeningAuthoredGenerator || generator == StarterAuthoredGenerator
}

// StarterDayRecords is one day as the import stores it.
type StarterDayRecords struct {
	Day               int
	ReadingKey        string
	ReadingTitle      string
	ReadingSegments   []ReadingSegment
	ReadingContent    ReadingExerciseContent
	ListeningKey      string
	ListeningTitle    string
	ListeningSegments []TranscriptSegment
	ListeningContent  ListeningExerciseContent
	Writing           WritingTask // PromptID is the writing key
}

// StarterStored maps a starter key to the ID of the stored row.
type StarterStored struct {
	Reading   map[string]int64
	Listening map[string]int64
	Writing   map[string]int64
}

// StarterActivity maps a starter key to the time of the learner's latest action
// on that record, derived from rows already stored (no table of its own): a
// saved writing version (writing_drafts) for a writing task; a saved mistake
// (learning_capture_sources) from one of the lesson's exercises, or a word
// saved from one of its passage or transcript versions (saved_phrase_events
// with saved = 1; removing a word is not an action), for a reading or
// listening lesson. A key with no such row is absent.
// Importing or removing the course writes none of these rows, so it is never an
// action.
type StarterActivity map[string]time.Time

// StarterImportCounts says what one import added and what was already there.
type StarterImportCounts struct {
	Added   int
	Present int
}

// StarterRemoval says what a removal deleted and what it kept, by key.
type StarterRemoval struct {
	Removed []string
	Kept    []string
}
