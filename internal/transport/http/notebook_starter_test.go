package http

import (
	"encoding/json"
	"strings"
	"testing"

	"french-learning-app/internal/application"
	"french-learning-app/internal/domain"
)

// F37E-004: a notebook item carries starter_course, so the page names a starter
// day the same way whoever wrote the exercise.
func TestNotebookItemCarriesStarterCourse(t *testing.T) {
	for _, want := range []bool{true, false} {
		raw, err := json.Marshal(toNotebookItem(application.NotebookItem{Resolved: domain.ResolvedSource{Skill: domain.SkillReading, StarterCourse: want}}))
		if err != nil {
			t.Fatal(err)
		}
		field := `"starter_course":false`
		if want {
			field = `"starter_course":true`
		}
		if !strings.Contains(string(raw), field) {
			t.Errorf("starter %v: %s has no %s", want, raw, field)
		}
	}
}
