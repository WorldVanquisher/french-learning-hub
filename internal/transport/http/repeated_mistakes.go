package http

import (
	"context"
	"net/http"
	"time"

	"french-learning-app/internal/application"
)

// RepeatedMistakesService is the optional repeated_mistakes_v1 capability of
// the learning-week service. Without it the route answers 503.
type RepeatedMistakesService interface {
	RepeatedMistakes(ctx context.Context, loc *time.Location, weeksAgo int) (application.RepeatedMistakes, error)
}

// handleRepeatedMistakes lists the correction categories that came back in the
// selected week and the three before it, with the stored items behind each.
// Read-only and private: the public demo's allowlist never reaches it.
func (h *Handler) handleRepeatedMistakes(w http.ResponseWriter, r *http.Request) {
	svc, _ := h.week.(RepeatedMistakesService)
	if svc == nil {
		writeError(w, http.StatusServiceUnavailable, "the repeated mistakes are not available on this server")
		return
	}
	loc, ok := learnerZone(w, r)
	if !ok {
		return
	}
	weeksAgo, ok := learnerWeeksAgo(w, r)
	if !ok {
		return
	}
	res, err := svc.RepeatedMistakes(r.Context(), loc, weeksAgo)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not read the repeated mistakes")
		return
	}
	rows := make([]map[string]any, 0, len(res.Rows))
	for _, row := range res.Rows {
		items := make([]map[string]any, 0, len(row.Items))
		for _, it := range row.Items {
			m := map[string]any{"skill": it.Skill, "title": it.Title, "quote": it.Quote, "suggestion": it.Suggestion, "feedback_id": it.FeedbackID,
				"item": it.Item, "version": it.Version, "day": it.Day, "at": ts(it.At), "generator": it.Generator, "confirmed": it.Confirmed}
			if it.Skill == "speaking" {
				m["exercise_id"], m["take_id"], m["take_number"], m["transcript_id"] = it.ExerciseID, it.TakeID, it.TakeNumber, it.TranscriptID
			} else {
				m["task_id"], m["draft_id"] = it.TaskID, it.DraftID
			}
			items = append(items, m)
		}
		rows = append(rows, map[string]any{"category": row.Category, "total": row.Total, "this_week": row.ThisWeek, "per_week": row.PerWeek,
			"confirmed": row.Confirmed, "model_only": row.ModelOnly, "items": items, "more": row.More})
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"schema_version": application.RepeatedMistakesVersion, "generated_at": ts(h.week.Now()), "zone": res.Zone,
		"from": res.From, "to": res.To, "week_from": res.WeekFrom, "weeks": application.RepeatedMistakesWeeks,
		"min_times": application.RepeatedMistakesMinTimes, "min_for_pattern": application.RepeatedMistakesMinForPattern,
		"max_items": application.RepeatedMistakesMaxItems,
		"rows":      rows, "categorised": res.Categorised, "unlisted_categories": res.Unlisted, "duplicates_ignored": res.Duplicates, "ungrounded_ignored": res.Ungrounded,
		"too_few": res.TooFew, "uncategorised": res.Uncategorised, "unreadable": res.Unreadable, "sources": res.Sources,
	})
}
