package http_test

import (
	"fmt"
	"net/http"
	"testing"
)

// A starter script has no workbook pack to compare with, so the Listening lesson
// must carry no script-revision state: otherwise the page tells the learner that
// "the workbook changed this script" on every starter lesson.
func TestStarterListeningLessonHasNoWorkbookRevisionState(t *testing.T) {
	f := newStarterFixture(t)
	_, imp := f.do(t, http.MethodPost, "/starter-course/import", nil)
	for _, d := range starterDays(t, imp) {
		id, ok := partID(t, d, "listening", "material_id")
		if !ok {
			t.Fatalf("day %v: no listening lesson", d["day"])
		}
		code, lesson := f.do(t, http.MethodGet, fmt.Sprintf("/listening/materials/%d", id), nil)
		if code != http.StatusOK {
			t.Fatalf("day %v listening = %d", d["day"], code)
		}
		if lesson["script_revision"] != nil {
			t.Fatalf("day %v: script_revision = %v, want null for a starter script", d["day"], lesson["script_revision"])
		}
		if lesson["current_exercise_id"] == nil {
			t.Fatalf("day %v: no current exercise", d["day"])
		}
	}
}
