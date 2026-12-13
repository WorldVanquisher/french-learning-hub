package application

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"time"

	"french-learning-app/internal/domain"
)

// Repeated mistakes (repeated_mistakes_v1, private workbench): the correction
// categories that came back in the selected learning week and the weeks before
// it, each with the exact stored items behind it. Derived on every read from
// Writing and Speaking feedback and the Mistake Notebook; nothing is stored,
// scored or sent to a provider, and there is no share, level or ranking beyond
// the plain count.
//
// A mistake is one correction item of a completed feedback report. The category
// is the one the model wrote (validated against a closed list when stored);
// "confirmed" means the learner saved that very item to the Mistake Notebook.
// The same quote in the same category on the same draft or transcript version
// is one mistake however many reports repeat it. Sources with no category
// (notebook items from Listening and Reading) are counted apart and never
// guessed into a category.

const RepeatedMistakesVersion = "repeated_mistakes_v1"

const (
	// RepeatedMistakesWeeks is how many weeks the window covers: the selected
	// week and the weeks before it.
	RepeatedMistakesWeeks = 4
	// RepeatedMistakesMinTimes is how many times a category must occur in the
	// window (at least once in the selected week) to be listed as repeated.
	RepeatedMistakesMinTimes = 2
	// RepeatedMistakesMinForPattern is the smallest number of categorised
	// mistakes in the window for which the page speaks of a pattern.
	RepeatedMistakesMinForPattern = 5
	// RepeatedMistakesMaxItems caps the items listed per category.
	RepeatedMistakesMaxItems = 10
)

// MistakeItem is one correction item of one stored feedback report.
type MistakeItem struct {
	Skill      string // speaking or writing
	Category   string
	Quote      string
	Suggestion string
	FeedbackID int64
	Item       int // 1-based position in the report
	Generator  string
	Confirmed  bool // saved to the Mistake Notebook by the learner
	// Ungrounded: the stored quote was not found in the draft or transcript
	// (domain.WritingNotFound). Such an item is not a mistake of the learner's
	// words and is never counted or listed.
	Ungrounded bool
	At         time.Time
	// Where to reopen it.
	Title              string
	TaskID, DraftID    int64 // writing
	ExerciseID, TakeID int64 // speaking
	TakeNumber         int
	TranscriptID       int64
	Version            int
}

// RepeatedMistakeItem is a listed item of a repeated category.
type RepeatedMistakeItem struct {
	MistakeItem
	Day string
}

// RepeatedMistakeRow is one repeated category.
type RepeatedMistakeRow struct {
	Category  string
	Total     int // in the whole window
	ThisWeek  int
	PerWeek   []int // oldest week first, RepeatedMistakesWeeks long
	Confirmed int
	ModelOnly int
	Items     []RepeatedMistakeItem // newest first, at most RepeatedMistakesMaxItems
	More      int                   // items of the category not listed
}

// RepeatedMistakes is the derived answer.
type RepeatedMistakes struct {
	Zone, From, To string // the window: from its first day to the selected week's last day
	WeekFrom       string // the selected week's first day
	Rows           []RepeatedMistakeRow
	Categorised    int // distinct mistakes in the window
	Unlisted       int // categories seen in the window but not repeated into the selected week
	Duplicates     int // report items not counted again
	Ungrounded     int // report items whose quote is not in the draft or transcript: not counted
	Uncategorised  int // notebook items from Listening and Reading in the window
	TooFew         bool
	Unreadable     int // completed reports whose content could not be read
	Sources        map[string]bool
}

var apostrophes = strings.NewReplacer("\u2019", "'", "\u2018", "'", "\u02bc", "'", "\u2032", "'")

func normQuote(s string) string {
	return strings.ToLower(strings.Join(strings.Fields(apostrophes.Replace(s)), " "))
}

// BuildRepeatedMistakes counts items in the window of RepeatedMistakesWeeks
// weeks ending on now's day in loc. Pure: the same items, clock and zone give
// the same answer.
func BuildRepeatedMistakes(items []MistakeItem, now time.Time, loc *time.Location) RepeatedMistakes {
	end := localNoon(now, 0, loc)
	weekStart := localNoon(now, -6, loc)
	winStart := localNoon(now, -(7*RepeatedMistakesWeeks - 1), loc)
	out := RepeatedMistakes{Zone: loc.String(), From: LocalDay(winStart, loc), To: LocalDay(end, loc), WeekFrom: LocalDay(weekStart, loc), Rows: []RepeatedMistakeRow{}}
	endDay, startDay, weekDay := out.To, out.From, out.WeekFrom
	sorted := append([]MistakeItem(nil), items...)
	sort.SliceStable(sorted, func(i, j int) bool {
		if !sorted[i].At.Equal(sorted[j].At) {
			return sorted[i].At.Before(sorted[j].At)
		}
		if sorted[i].FeedbackID != sorted[j].FeedbackID {
			return sorted[i].FeedbackID < sorted[j].FeedbackID
		}
		return sorted[i].Item < sorted[j].Item
	})
	type kept struct {
		item MistakeItem
		day  string
	}
	seen := map[string]int{}
	var list []kept
	for _, it := range sorted {
		if it.At.IsZero() || it.Category == "" {
			continue
		}
		day := LocalDay(it.At, loc)
		if day < startDay || day > endDay {
			continue
		}
		if it.Ungrounded {
			out.Ungrounded++
			continue
		}
		// One mistake: the same words, category and version of the same piece.
		id := fmt.Sprintf("%s|%d|%d|%d|%s|%s", it.Skill, it.TaskID+it.ExerciseID, it.TakeID, it.Version, it.Category, normQuote(it.Quote))
		if n, ok := seen[id]; ok {
			out.Duplicates++
			if it.Confirmed {
				list[n].item.Confirmed = true
			}
			continue
		}
		seen[id] = len(list)
		list = append(list, kept{it, day})
	}
	byCat := map[string][]kept{}
	for _, k := range list {
		byCat[k.item.Category] = append(byCat[k.item.Category], k)
	}
	out.Categorised = len(list)
	out.TooFew = out.Categorised < RepeatedMistakesMinForPattern
	for cat, ks := range byCat {
		row := RepeatedMistakeRow{Category: cat, Total: len(ks), PerWeek: make([]int, RepeatedMistakesWeeks)}
		for _, k := range ks {
			if k.day >= weekDay {
				row.ThisWeek++
			}
			// Week index from the oldest: day offsets from the window's first day.
			w := weekIndex(k.day, startDay, loc)
			row.PerWeek[w]++
			if k.item.Confirmed {
				row.Confirmed++
			} else {
				row.ModelOnly++
			}
		}
		if row.Total < RepeatedMistakesMinTimes || row.ThisWeek == 0 {
			out.Unlisted++
			continue
		}
		for i := len(ks) - 1; i >= 0; i-- { // newest first
			if len(row.Items) == RepeatedMistakesMaxItems {
				row.More = len(ks) - RepeatedMistakesMaxItems
				break
			}
			row.Items = append(row.Items, RepeatedMistakeItem{MistakeItem: ks[i].item, Day: ks[i].day})
		}
		out.Rows = append(out.Rows, row)
	}
	sort.SliceStable(out.Rows, func(i, j int) bool {
		if out.Rows[i].Total != out.Rows[j].Total {
			return out.Rows[i].Total > out.Rows[j].Total
		}
		return out.Rows[i].Category < out.Rows[j].Category
	})
	return out
}

// weekIndex is which of the window's weeks (0 = oldest) a local day falls in.
func weekIndex(day, startDay string, loc *time.Location) int {
	d, _ := time.ParseInLocation("2006-01-02", day, time.UTC)
	s, _ := time.ParseInLocation("2006-01-02", startDay, time.UTC)
	i := int(d.Sub(s).Hours()/24) / 7
	if i < 0 {
		return 0
	}
	if i >= RepeatedMistakesWeeks {
		return RepeatedMistakesWeeks - 1
	}
	return i
}

// MistakeItems reads every correction item of every completed report, and the
// counts the window needs from the notebook.
func (s *LearningWeekService) mistakeInputs(ctx context.Context) (items []MistakeItem, uncategorised []time.Time, unreadable []time.Time, err error) {
	confirmed := map[string]bool{}
	if s.notebook != nil {
		srcs, err := s.notebook.ListSources(ctx)
		if err != nil {
			return nil, nil, nil, err
		}
		for _, src := range srcs {
			switch src.Ref.Type {
			case domain.SourceWritingCorrection:
				confirmed[fmt.Sprintf("writing|%d|%d", src.Ref.RecordID, src.Ref.Item)] = true
			case domain.SourceSpeakingImprovement:
				confirmed[fmt.Sprintf("speaking|%d|%d", src.Ref.RecordID, src.Ref.Item)] = true
			default:
				uncategorised = append(uncategorised, src.CreatedAt)
			}
		}
	}
	if s.speaking != nil {
		exs, err := s.speaking.ListExercises(ctx)
		if err != nil {
			return nil, nil, nil, err
		}
		for _, ex := range exs {
			transcripts, err := s.speaking.ListTranscripts(ctx, ex.ID)
			if err != nil {
				return nil, nil, nil, err
			}
			takes, err := s.speaking.ListTakes(ctx, ex.ID)
			if err != nil {
				return nil, nil, nil, err
			}
			feedback, err := s.speaking.ListFeedback(ctx, ex.ID)
			if err != nil {
				return nil, nil, nil, err
			}
			number := map[int64]int{}
			for _, k := range takes {
				number[k.ID] = k.Number
			}
			tr := map[int64]domain.SpeakingTranscript{}
			for _, t := range transcripts {
				tr[t.ID] = t
			}
			for _, f := range feedback {
				if f.Status != domain.ListeningExerciseCompleted {
					continue
				}
				if f.Content == nil {
					unreadable = append(unreadable, f.CreatedAt)
					continue
				}
				t := tr[f.TranscriptID]
				for i, imp := range f.Content.Improvements {
					items = append(items, MistakeItem{Skill: "speaking", Category: imp.Category, Quote: imp.Quote, Suggestion: imp.Suggestion, Ungrounded: imp.Grounding == domain.WritingNotFound,
						FeedbackID: f.ID, Item: i + 1, Generator: f.Generator, At: f.CreatedAt, Title: ex.Title,
						ExerciseID: ex.ID, TakeID: t.TakeID, TakeNumber: number[t.TakeID], TranscriptID: f.TranscriptID, Version: t.Version,
						Confirmed: confirmed[fmt.Sprintf("speaking|%d|%d", f.ID, i+1)]})
				}
			}
		}
	}
	if s.writing != nil {
		tasks, err := s.writing.ListTasks(ctx)
		if err != nil {
			return nil, nil, nil, err
		}
		for _, task := range tasks {
			drafts, err := s.writing.ListDrafts(ctx, task.ID)
			if err != nil {
				return nil, nil, nil, err
			}
			feedback, err := s.writing.ListFeedback(ctx, task.ID)
			if err != nil {
				return nil, nil, nil, err
			}
			ver := map[int64]int{}
			for _, d := range drafts {
				ver[d.ID] = d.Version
			}
			for _, f := range feedback {
				if f.Status != domain.ListeningExerciseCompleted {
					continue
				}
				if f.Content == nil {
					unreadable = append(unreadable, f.CreatedAt)
					continue
				}
				for i, c := range f.Content.Corrections {
					items = append(items, MistakeItem{Skill: "writing", Category: c.Category, Quote: c.Quote, Suggestion: c.Suggestion, Ungrounded: c.Grounding == domain.WritingNotFound,
						FeedbackID: f.ID, Item: i + 1, Generator: f.Generator, At: f.CreatedAt, Title: task.Title,
						TaskID: task.ID, DraftID: f.DraftID, Version: ver[f.DraftID],
						Confirmed: confirmed[fmt.Sprintf("writing|%d|%d", f.ID, i+1)]})
				}
			}
		}
	}
	return items, uncategorised, unreadable, nil
}

// RepeatedMistakes is the answer for the week ending weeksAgo weeks before today.
func (s *LearningWeekService) RepeatedMistakes(ctx context.Context, loc *time.Location, weeksAgo int) (RepeatedMistakes, error) {
	items, unc, unread, err := s.mistakeInputs(ctx)
	if err != nil {
		return RepeatedMistakes{}, err
	}
	at := localNoon(s.now(), -7*weeksAgo, loc)
	out := BuildRepeatedMistakes(items, at, loc)
	inWindow := func(t time.Time) bool {
		d := LocalDay(t, loc)
		return !t.IsZero() && d >= out.From && d <= out.To
	}
	for _, t := range unc {
		if inWindow(t) {
			out.Uncategorised++
		}
	}
	for _, t := range unread {
		if inWindow(t) {
			out.Unreadable++
		}
	}
	out.Sources = s.Sources()
	return out, nil
}
