package obsidianexport

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
)

// The wire shapes below name only the fields that are exported or needed to
// keep learner text out. Anything else in an answer is ignored.

type values struct {
	Category    string `json:"category"`
	Explanation string `json:"explanation"`
}

type record struct {
	EntryID         int64   `json:"entry_id"`
	OriginalInput   string  `json:"original_input"`
	OriginalContext string  `json:"original_context"`
	CreatedAt       string  `json:"entry_created_at"`
	State           string  `json:"state"`
	AnalysisID      *int64  `json:"analysis_id"`
	AnalysisVersion *int64  `json:"analysis_version"`
	Analyzer        *string `json:"analyzer"`
	AnalyzedAt      *string `json:"analysis_created_at"`
	effective       *effective
}

type variant struct {
	Text  *string `json:"text"`
	Basis string  `json:"basis"`
}

type effective struct {
	AnalysisID int64   `json:"analysis_id"`
	Resolution string  `json:"resolution"`
	FeedbackID *int64  `json:"feedback_id"`
	Effective  *values `json:"effective"`
	Variants   *struct {
		EN variant `json:"en"`
		ZH variant `json:"zh"`
	} `json:"effective_explanations"`
}

type concept struct {
	ID       int64             `json:"id"`
	Target   string            `json:"target"`
	Intent   string            `json:"pedagogical_intent"`
	Scope    string            `json:"scope"`
	Features map[string]string `json:"identity_features"`
	State    string            `json:"state"`
}

type support struct {
	UnitID  int64 `json:"unit_id"`
	EntryID int64 `json:"entry_id"`
}

type conceptDetail struct {
	Concept    concept    `json:"concept"`
	Supporting *[]support `json:"supporting_units"`
}

type ownText struct {
	OriginalInput   string `json:"original_input"`
	OriginalContext string `json:"original_context"`
}

type mistake struct {
	EntryID   int64  `json:"entry_id"`
	CaptureID string `json:"capture_id"`
	SavedAt   string `json:"saved_at"`
	Skill     string `json:"skill"`
	Source    struct {
		Type     string `json:"type"`
		RecordID int64  `json:"record_id"`
		Item     int    `json:"item"`
		Attempt  string `json:"attempt"` // the learner's answer
	} `json:"source"`
	Title         string  `json:"title"`
	Prompt        string  `json:"prompt"`
	Category      string  `json:"category"`
	Quote         *string `json:"quote"`
	Reference     string  `json:"reference"`
	Origin        string  `json:"reference_origin"`
	Generator     string  `json:"generator"`
	SourceStatus  string  `json:"source_status"`
	ExplanationEN string  `json:"explanation_en"`
	ExplanationZH string  `json:"explanation_zh"`
	HintEN        *string `json:"hint_en"`
	HintZH        *string `json:"hint_zh"`
	Record        ownText `json:"record"`
	Retry         struct {
		Marked bool    `json:"marked"`
		Since  *string `json:"since"`
	} `json:"retry"`
}

type example struct {
	UnitID            int64   `json:"unit_id"`
	EntryID           int64   `json:"entry_id"`
	ExtractionID      int64   `json:"extraction_id"`
	ExtractionVersion int64   `json:"extraction_version"`
	Status            string  `json:"status"`
	Term              *string `json:"term"`
	Meaning           *string `json:"meaning"`
	Meanings          struct {
		EN *string `json:"en"`
		ZH *string `json:"zh"`
	} `json:"meanings"`
	Sentence  *string  `json:"sentence"`
	Extractor *string  `json:"extractor"`
	Source    *ownText `json:"source"`
}

type word struct {
	ConceptID int64     `json:"concept_id"`
	SavedAt   string    `json:"saved_at"`
	Concept   *concept  `json:"concept"`
	Examples  []example `json:"examples"`
}

// week deliberately has no generation time: it would differ on every run.
type weekCounts struct {
	Production       int `json:"production"`
	Reviewed         int `json:"reviewed"`
	OwnCorrections   int `json:"own_corrections"`
	ProviderFeedback int `json:"provider_feedback"`
}

type week struct {
	Schema string `json:"schema_version"`
	Zone   string `json:"zone"`
	From   string `json:"from"`
	To     string `json:"to"`
	Days   []struct {
		Day string `json:"day"`
		weekCounts
	} `json:"days"`
	Totals      weekCounts `json:"totals"`
	Corrections []struct {
		Skill        string `json:"skill"`
		Title        string `json:"title"`
		Version      int    `json:"version"`
		PriorVersion int    `json:"prior_version"`
		Day          string `json:"day"`
		At           string `json:"at"`
		ExerciseID   int64  `json:"exercise_id"`
		TakeID       int64  `json:"take_id"`
		TakeNumber   int    `json:"take_number"`
		TaskID       int64  `json:"task_id"`
	} `json:"corrections"`
	Sources map[string]bool `json:"sources"`
}

// savedPhrase is a word or phrase saved straight from a Reading passage or a
// Listening transcript (GET /saved-phrases, migration 026). Phrase and Sentence
// are learner text: the learner chose them, and the text may be the learner's own.
type savedPhrase struct {
	ID             int64  `json:"id"`
	Phrase         string `json:"phrase"`
	Sentence       string `json:"sentence"`
	SourceKind     string `json:"source_kind"`
	SourceID       int64  `json:"source_id"`
	SourcePosition string `json:"source_position"`
	SourceLessonID *int64 `json:"source_lesson_id"`
	SourceVersion  *int64 `json:"source_version"`
	Saved          bool   `json:"saved"`
	SavedAt        string `json:"saved_at"`
	ChangedAt      string `json:"changed_at"`
}

type starterPart struct {
	LessonID   *int64  `json:"lesson_id"`
	MaterialID *int64  `json:"material_id"`
	TaskID     *int64  `json:"task_id"`
	Last       *string `json:"last_activity_at"`
}

// starterDay is one day of GET /starter-course. Done is the server's own rule;
// the export never derives it again. Titles are not read.
type starterDay struct {
	Day       int         `json:"day"`
	Level     string      `json:"level"`
	ThemeZH   string      `json:"theme_zh"`
	Done      bool        `json:"done"`
	Reading   starterPart `json:"reading"`
	Listening starterPart `json:"listening"`
	Writing   starterPart `json:"writing"`
}

type dataset struct {
	records  []record
	concepts []conceptDetail // only those a record or a saved word belongs to
	mistakes []mistake
	words    []word
	week     week
	// phrases and starter are nil when the server does not offer them (404 or
	// 503: an older server, or a part that is off); their notes say so.
	phrases []savedPhrase
	starter []starterDay
}

// maxResponseBytes bounds one answer.
const maxResponseBytes = 64 << 20

const pageSize = "200"

// fetch reads everything the export needs, with GET requests only. The answers
// are separate reads, not one snapshot.
func fetch(client *http.Client, base, zone string, hasToken bool) (*dataset, error) {
	// read GETs path into into. With optional, a 404 or 503 answer is "not
	// offered" (false, nil) instead of an error.
	read := func(path string, into any, optional bool) (bool, error) {
		resp, err := client.Get(base + path)
		if err != nil {
			return false, fmt.Errorf("the server did not answer: %w", err)
		}
		defer resp.Body.Close()
		if resp.StatusCode == http.StatusUnauthorized {
			if hasToken {
				return false, errors.New("the server refused the command-line token (401)")
			}
			return false, errors.New("the server asks for sign-in (401): set FRENCH_HUB_TOKEN_FILE to a file holding the command-line token")
		}
		if optional && (resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusServiceUnavailable) {
			return false, nil
		}
		if resp.StatusCode != http.StatusOK {
			return false, fmt.Errorf("GET %s: the server answered %d", path, resp.StatusCode)
		}
		body, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes+1))
		if err != nil {
			return false, fmt.Errorf("GET %s: %w", path, err)
		}
		if len(body) > maxResponseBytes {
			return false, fmt.Errorf("GET %s: the answer is longer than %d bytes", path, maxResponseBytes)
		}
		if err := json.Unmarshal(body, into); err != nil {
			return false, fmt.Errorf("GET %s: the answer is not the expected JSON", path)
		}
		return true, nil
	}
	get := func(path string, into any) error {
		_, err := read(path, into, false)
		return err
	}
	unexpected := func(path string) error {
		return fmt.Errorf("GET %s: the answer is not what a French Learning Hub server sends", path)
	}
	d := &dataset{}

	var before int64
	for {
		q := url.Values{"limit": {pageSize}}
		if before != 0 {
			q.Set("before_entry_id", strconv.FormatInt(before, 10))
		}
		path := "/learning-records?" + q.Encode()
		var page struct {
			Records *[]record `json:"records"`
			Next    *int64    `json:"next_before_entry_id"`
		}
		if err := get(path, &page); err != nil {
			return nil, err
		}
		if page.Records == nil {
			return nil, unexpected(path)
		}
		d.records = append(d.records, *page.Records...)
		if page.Next == nil {
			break
		}
		if *page.Next <= 0 || (before != 0 && *page.Next >= before) {
			return nil, unexpected(path)
		}
		before = *page.Next
	}
	slices.SortFunc(d.records, func(a, b record) int { return int(a.EntryID - b.EntryID) })
	for i := range d.records {
		r := &d.records[i]
		if r.EntryID <= 0 || (i > 0 && d.records[i-1].EntryID == r.EntryID) {
			return nil, unexpected("/learning-records")
		}
		if r.AnalysisID == nil {
			continue
		}
		path := fmt.Sprintf("/analyses/%d/effective", *r.AnalysisID)
		var e effective
		if err := get(path, &e); err != nil {
			return nil, err
		}
		if e.AnalysisID != *r.AnalysisID || e.Resolution == "" {
			return nil, unexpected(path)
		}
		r.effective = &e
	}

	var notebook struct {
		Items *[]mistake `json:"items"`
	}
	if err := get("/mistake-notebook/items", &notebook); err != nil {
		return nil, err
	}
	if notebook.Items == nil {
		return nil, unexpected("/mistake-notebook/items")
	}
	d.mistakes = *notebook.Items
	slices.SortFunc(d.mistakes, func(a, b mistake) int { return int(a.EntryID - b.EntryID) })

	var vocabulary struct {
		Schema string  `json:"schema_version"`
		Items  *[]word `json:"items"`
	}
	if err := get("/vocabulary", &vocabulary); err != nil {
		return nil, err
	}
	if vocabulary.Schema != "vocabulary_v1" || vocabulary.Items == nil {
		return nil, unexpected("/vocabulary")
	}
	d.words = *vocabulary.Items
	slices.SortFunc(d.words, func(a, b word) int { return int(a.ConceptID - b.ConceptID) })
	for _, w := range d.words {
		slices.SortFunc(w.Examples, func(a, b example) int { return int(a.UnitID - b.UnitID) })
	}

	weekPath := "/learning-week?" + url.Values{"zone": {zone}}.Encode()
	if err := get(weekPath, &d.week); err != nil {
		return nil, err
	}
	if d.week.Schema != "learning_week_v1" {
		return nil, unexpected(weekPath)
	}

	// Saved phrases (only those saved now) and the starter course days, both
	// optional: an older server has neither route.
	var phrases struct {
		Schema string         `json:"schema_version"`
		Items  *[]savedPhrase `json:"items"`
	}
	if ok, err := read("/saved-phrases", &phrases, true); err != nil {
		return nil, err
	} else if ok {
		if phrases.Schema != "saved_phrases_v1" || phrases.Items == nil {
			return nil, unexpected("/saved-phrases")
		}
		d.phrases = []savedPhrase{}
		for _, p := range *phrases.Items {
			if p.Saved { // a removed phrase is not exported
				d.phrases = append(d.phrases, p)
			}
		}
		slices.SortFunc(d.phrases, func(a, b savedPhrase) int { return int(a.ID - b.ID) })
	}
	var course struct {
		Pack string        `json:"pack"`
		Days *[]starterDay `json:"days"`
	}
	if ok, err := read("/starter-course", &course, true); err != nil {
		return nil, err
	} else if ok {
		if course.Pack != "flh_starter_course_v1" || course.Days == nil {
			return nil, unexpected("/starter-course")
		}
		d.starter = slices.Clone(*course.Days)
		slices.SortFunc(d.starter, func(a, b starterDay) int { return a.Day - b.Day })
	}

	var list struct {
		Concepts *[]struct {
			ID int64 `json:"id"`
		} `json:"concepts"`
	}
	if err := get("/concepts", &list); err != nil {
		return nil, err
	}
	if list.Concepts == nil {
		return nil, unexpected("/concepts")
	}
	exported, saved := map[int64]bool{}, map[int64]bool{}
	for _, r := range d.records {
		exported[r.EntryID] = true
	}
	for _, w := range d.words {
		saved[w.ConceptID] = true
	}
	ids := []int64{}
	for _, c := range *list.Concepts {
		ids = append(ids, c.ID)
	}
	slices.Sort(ids)
	for _, id := range slices.Compact(ids) {
		path := fmt.Sprintf("/knowledge-library/concepts/%d", id)
		var c conceptDetail
		if err := get(path, &c); err != nil {
			return nil, err
		}
		if c.Concept.ID != id || id <= 0 || c.Supporting == nil {
			return nil, unexpected(path)
		}
		slices.SortFunc(*c.Supporting, func(a, b support) int { return int(a.UnitID - b.UnitID) })
		if saved[id] || slices.ContainsFunc(*c.Supporting, func(s support) bool { return exported[s.EntryID] }) {
			d.concepts = append(d.concepts, c)
		}
	}
	return d, nil
}
