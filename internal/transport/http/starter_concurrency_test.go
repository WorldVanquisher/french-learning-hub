package http_test

import (
	"net/http"
	"sync"
	"testing"
)

// Eight imports at once (a double click, two tabs) must add the course exactly once: one 201, the
// rest 200 with nothing added, and no duplicate row of any starter key.
func TestStarterCourseConcurrentImportsAddItOnce(t *testing.T) {
	f := newStarterFixture(t)
	const n = 8
	codes := make([]int, n)
	added := make([]float64, n)
	var wg sync.WaitGroup
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			c, body := f.do(t, http.MethodPost, "/starter-course/import", nil)
			codes[i] = c
			added[i], _ = body["added"].(float64)
		}()
	}
	wg.Wait()
	created, total := 0, 0.0
	for i := range codes {
		switch codes[i] {
		case http.StatusCreated:
			created++
		case http.StatusOK:
		default:
			t.Errorf("import %d answered %d", i, codes[i])
		}
		total += added[i]
	}
	if created != 1 {
		t.Errorf("%d imports answered 201, want exactly 1 (codes %v)", created, codes)
	}
	if rows := float64(f.count(t, `SELECT COUNT(*) FROM reading_lessons`) + f.count(t, `SELECT COUNT(*) FROM listening_materials`) + f.count(t, `SELECT COUNT(*) FROM writing_tasks`)); rows != total {
		t.Errorf("imports reported %v added, the database holds %v starter rows", total, rows)
	}
	if dup := f.count(t, `SELECT COUNT(*) FROM (SELECT pack_passage_id FROM reading_lessons GROUP BY 1 HAVING COUNT(*) > 1)`); dup != 0 {
		t.Errorf("%d reading keys are stored twice", dup)
	}
}
