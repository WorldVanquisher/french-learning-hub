// Package starter holds the embedded starter course (flh_starter_course_v1):
// machine-written daily practice that an empty instance can import with no
// provider call. The source of truth is content/starter/authoring (Python
// modules); build.py writes pack/starter_course_v1.json. Parse validates every
// day with the same rules the reading, listening and writing sections apply to
// authored material, so the server refuses to start with a bad pack.
package starter

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"strings"

	"french-learning-app/internal/domain"
)

//go:embed pack/starter_course_v1.json
var packJSON []byte

// PackJSON returns the embedded pack.
func PackJSON() []byte { return packJSON }

// MinDays is the least number of days a pack must hold (acceptance A2: at
// least fourteen days of ready-made practice).
const MinDays = 14

// SourceMachineAuthored is the only accepted source kind.
const SourceMachineAuthored = "machine_authored"

var levels = map[string]bool{"A2": true, "A2+": true, "B1": true}

// Source says where every day of the pack comes from, in both UI languages.
type Source struct {
	Kind     string `json:"kind"`
	NoticeEN string `json:"notice_en"`
	NoticeZH string `json:"notice_zh"`
}

// Line is one line of a listening script.
type Line struct {
	Speaker string `json:"speaker"`
	Text    string `json:"text"`
}

// Reading is one day's passage (paragraphs become p1..pN) and its exercise.
type Reading struct {
	Title             string               `json:"title"`
	Paragraphs        []string             `json:"paragraphs"`
	Items             []domain.ReadingItem `json:"items"`
	NoInferenceReason string               `json:"no_inference_reason,omitempty"`
}

// Listening is one day's script (read aloud by the device voice) and its exercise.
type Listening struct {
	Title string                 `json:"title"`
	Lines []Line                 `json:"lines"`
	Items []domain.ListeningItem `json:"items"`
}

// Writing is one day's writing task.
type Writing struct {
	Title        string   `json:"title"`
	Prompt       string   `json:"prompt"`
	Requirements []string `json:"requirements"`
	WordMin      int      `json:"word_min"`
	WordMax      int      `json:"word_max"`
}

// Day is one day of practice.
type Day struct {
	Day       int       `json:"day"`
	Level     string    `json:"level"`
	ThemeEN   string    `json:"theme_en"`
	ThemeZH   string    `json:"theme_zh"`
	Reading   Reading   `json:"reading"`
	Listening Listening `json:"listening"`
	Writing   Writing   `json:"writing"`

	// Derived by Parse.
	segments []domain.ReadingSegment
	script   domain.ListeningScript
	task     domain.WritingTask
}

// Pack is a parsed, validated starter course.
type Pack struct {
	SchemaVersion string `json:"schema_version"`
	Source        Source `json:"source"`
	Days          []Day  `json:"days"`
}

// ReadingSegments returns the day's passage paragraphs p1..pN.
func (d Day) ReadingSegments() []domain.ReadingSegment { return d.segments }

// ReadingContent returns the day's validated reading exercise.
func (d Day) ReadingContent() domain.ReadingExerciseContent {
	return domain.ReadingExerciseContent{Items: d.Reading.Items, NoInferenceReason: d.Reading.NoInferenceReason}
}

// ListeningSegments returns the day's script as transcript segments (speaker, no timestamp).
func (d Day) ListeningSegments() []domain.TranscriptSegment { return d.script.Segments() }

// ListeningContent returns the day's validated listening exercise.
func (d Day) ListeningContent() domain.ListeningExerciseContent { return d.script.Content() }

// WritingTask returns the day's validated, authored writing task.
func (d Day) WritingTask() domain.WritingTask { return d.task }

// Keys of a day's three records.
func (d Day) ReadingKey() string   { return domain.StarterKey(d.Day, "reading") }
func (d Day) ListeningKey() string { return domain.StarterKey(d.Day, "listening") }
func (d Day) WritingKey() string   { return domain.StarterKey(d.Day, "writing") }

// Parse decodes and validates a pack. Every error names the day and part.
func Parse(raw []byte) (Pack, error) {
	var p Pack
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&p); err != nil {
		return p, fmt.Errorf("%w: starter pack is not valid JSON: %v", domain.ErrValidation, err)
	}
	if dec.More() {
		return p, fmt.Errorf("%w: starter pack has data after its JSON object", domain.ErrValidation)
	}
	if p.SchemaVersion != domain.StarterCourseID {
		return p, fmt.Errorf("%w: starter pack schema_version must be %s, got %q", domain.ErrValidation, domain.StarterCourseID, p.SchemaVersion)
	}
	if p.Source.Kind != SourceMachineAuthored || strings.TrimSpace(p.Source.NoticeEN) == "" || strings.TrimSpace(p.Source.NoticeZH) == "" {
		return p, fmt.Errorf("%w: starter pack source must be %s with an English and a Chinese notice", domain.ErrValidation, SourceMachineAuthored)
	}
	if len(p.Days) < MinDays {
		return p, fmt.Errorf("%w: starter pack needs at least %d days, has %d", domain.ErrValidation, MinDays, len(p.Days))
	}
	for i := range p.Days {
		if err := validateDay(&p.Days[i], i+1, p.Source); err != nil {
			return p, err
		}
	}
	return p, nil
}

func validateDay(d *Day, want int, src Source) error {
	bad := func(part, format string, a ...any) error {
		return fmt.Errorf("%w: starter pack day %d %s: "+format, append([]any{domain.ErrValidation, want, part}, a...)...)
	}
	if d.Day != want {
		return fmt.Errorf("%w: starter pack day %d is numbered %d; days must be 1, 2, 3… in order", domain.ErrValidation, want, d.Day)
	}
	if !levels[d.Level] {
		return bad("level", "%q is not A2, A2+ or B1", d.Level)
	}
	if strings.TrimSpace(d.ThemeEN) == "" || strings.TrimSpace(d.ThemeZH) == "" {
		return bad("theme", "needs theme_en and theme_zh")
	}

	// Reading: the passage goes through the learner text parser, so the
	// paragraphs are exactly what Reading would store; the exercise through
	// the authored rules (evidence found once, a wrong answer per item).
	title, err := domain.NormalizeListeningTitle(d.Reading.Title)
	if err != nil {
		return bad("reading", "title: %v", err)
	}
	d.Reading.Title = title
	if len(d.Reading.Paragraphs) == 0 {
		return bad("reading", "has no paragraphs")
	}
	for k, para := range d.Reading.Paragraphs {
		if strings.TrimSpace(para) == "" || strings.Contains(para, "\n") {
			return bad("reading", "paragraph %d must be one non-empty line", k+1)
		}
	}
	segs, err := domain.ParseReadingText(strings.Join(d.Reading.Paragraphs, "\n\n"))
	if err != nil {
		return bad("reading", "%v", err)
	}
	if len(segs) != len(d.Reading.Paragraphs) {
		return bad("reading", "%d paragraphs became %d", len(d.Reading.Paragraphs), len(segs))
	}
	d.segments = segs
	content := d.ReadingContent()
	if err := domain.ValidateReadingExercise(segs, &content, true); err != nil {
		return bad("reading", "%v", err)
	}
	d.Reading.Items, d.Reading.NoInferenceReason = content.Items, content.NoInferenceReason

	// Listening: checked as an authored script (lines, speakers, no
	// timestamps, evidence heard in the cited line).
	sc := domain.ListeningScript{
		ID:         fmt.Sprintf("ls-starter-d%02d", d.Day),
		Title:      d.Listening.Title,
		Genre:      "dialogue",
		StyleLevel: d.Level,
		Source:     &domain.ListeningScriptSource{Kind: "authored", Pack: domain.StarterCourseID, Notice: src.NoticeEN},
		Questions:  d.Listening.Items,
	}
	for k, l := range d.Listening.Lines {
		sc.Lines = append(sc.Lines, domain.ListeningScriptLine{ID: fmt.Sprintf("s%d", k+1), Speaker: l.Speaker, Text: l.Text})
	}
	if err := domain.ValidateListeningScript(&sc); err != nil {
		return bad("listening", "%v", err)
	}
	d.Listening.Title, d.Listening.Items = sc.Title, sc.Questions
	d.script = sc

	// Writing: the task rules of the Writing section.
	task, err := domain.NormalizeWritingTask(domain.WritingTask{Title: d.Writing.Title, Prompt: d.Writing.Prompt,
		Requirements: d.Writing.Requirements, WordMin: d.Writing.WordMin, WordMax: d.Writing.WordMax})
	if err != nil {
		return bad("writing", "%v", err)
	}
	if d.Writing.WordMin == 0 || len(task.Requirements) == 0 {
		return bad("writing", "needs content points and an explicit word range")
	}
	task.Origin, task.PromptID = domain.ReadingOriginAuthored, d.WritingKey()
	d.task = task
	return nil
}
