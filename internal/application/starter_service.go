package application

import (
	"context"
	"time"

	"french-learning-app/internal/domain"
	"french-learning-app/internal/starter"
)

// StarterStore is the persistence the starter course needs.
type StarterStore interface {
	Stored(ctx context.Context) (domain.StarterStored, error)
	Activity(ctx context.Context) (domain.StarterActivity, error)
	Import(ctx context.Context, days []domain.StarterDayRecords, now time.Time) (domain.StarterImportCounts, error)
	Remove(ctx context.Context) (domain.StarterRemoval, error)
}

// StarterService offers the embedded starter course (flh_starter_course_v1):
// list its days with what is imported, import all of it (idempotent), and
// remove what the learner has not worked on. It never calls a provider.
type StarterService struct {
	repo StarterStore
	pack starter.Pack
	now  func() time.Time
}

// NewStarterService validates the pack; an invalid pack is an error, so the
// server refuses to start with one.
func NewStarterService(repo StarterStore, packJSON []byte) (*StarterService, error) {
	p, err := starter.Parse(packJSON)
	if err != nil {
		return nil, err
	}
	return &StarterService{repo: repo, pack: p, now: func() time.Time { return time.Now().UTC() }}, nil
}

// StarterDay is one day and the IDs of its stored records (nil: not imported).
type StarterDay struct {
	Day                 int
	Level               string
	ThemeEN, ThemeZH    string
	ReadingTitle        string
	ListeningTitle      string
	WritingTitle        string
	ReadingLessonID     *int64
	ListeningMaterialID *int64
	WritingTaskID       *int64
	// The learner's latest action on each part (nil: none), and whether the
	// learner did anything on the day at all (any part has an action).
	ReadingActivity, ListeningActivity, WritingActivity *time.Time
	Done                                                bool
}

// StarterOverview is the course with its source notice.
type StarterOverview struct {
	Pack     string
	Source   starter.Source
	Days     []StarterDay
	Imported int // records present, out of 3 per day
	Total    int
}

// Overview lists the days, what is imported and what the learner has done on
// each (derived from stored rows, see domain.StarterActivity). Read only.
func (s *StarterService) Overview(ctx context.Context) (*StarterOverview, error) {
	stored, err := s.repo.Stored(ctx)
	if err != nil {
		return nil, err
	}
	activity, err := s.repo.Activity(ctx)
	if err != nil {
		return nil, err
	}
	at := func(key string) *time.Time {
		if t, ok := activity[key]; ok {
			return &t
		}
		return nil
	}
	out := &StarterOverview{Pack: domain.StarterCourseID, Source: s.pack.Source, Total: 3 * len(s.pack.Days)}
	ref := func(m map[string]int64, key string) *int64 {
		if id, ok := m[key]; ok {
			out.Imported++
			return &id
		}
		return nil
	}
	for _, d := range s.pack.Days {
		day := StarterDay{Day: d.Day, Level: d.Level, ThemeEN: d.ThemeEN, ThemeZH: d.ThemeZH,
			ReadingTitle: d.Reading.Title, ListeningTitle: d.Listening.Title, WritingTitle: d.Writing.Title,
			ReadingLessonID: ref(stored.Reading, d.ReadingKey()), ListeningMaterialID: ref(stored.Listening, d.ListeningKey()),
			WritingTaskID:   ref(stored.Writing, d.WritingKey()),
			ReadingActivity: at(d.ReadingKey()), ListeningActivity: at(d.ListeningKey()), WritingActivity: at(d.WritingKey())}
		day.Done = day.ReadingActivity != nil || day.ListeningActivity != nil || day.WritingActivity != nil
		out.Days = append(out.Days, day)
	}
	return out, nil
}

// Import stores every day's records that are missing. A second import adds
// nothing (Added 0).
func (s *StarterService) Import(ctx context.Context) (domain.StarterImportCounts, *StarterOverview, error) {
	days := make([]domain.StarterDayRecords, 0, len(s.pack.Days))
	for _, d := range s.pack.Days {
		days = append(days, domain.StarterDayRecords{Day: d.Day,
			ReadingKey: d.ReadingKey(), ReadingTitle: d.Reading.Title, ReadingSegments: d.ReadingSegments(), ReadingContent: d.ReadingContent(),
			ListeningKey: d.ListeningKey(), ListeningTitle: d.Listening.Title, ListeningSegments: d.ListeningSegments(), ListeningContent: d.ListeningContent(),
			Writing: d.WritingTask()})
	}
	counts, err := s.repo.Import(ctx, days, s.now())
	if err != nil {
		return counts, nil, err
	}
	ov, err := s.Overview(ctx)
	return counts, ov, err
}

// Remove deletes the starter records the learner has not worked on and keeps
// the others (listed by key). The learner's own records are never touched.
func (s *StarterService) Remove(ctx context.Context) (domain.StarterRemoval, *StarterOverview, error) {
	res, err := s.repo.Remove(ctx)
	if err != nil {
		return res, nil, err
	}
	ov, err := s.Overview(ctx)
	return res, ov, err
}
