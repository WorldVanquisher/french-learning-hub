package tenancy_test

import (
	"context"
	"flag"
	"os"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"strconv"
	"strings"
	"testing"
	"time"

	"french-learning-app/internal/storage/sqlite"
)

var (
	measureOpen    = flag.Int("tenancy.accounts", 0, "measure this many open accounts (0 skips)")
	measureRecords = flag.Int("tenancy.records", 0, "records (entry + analysis) written per measured account")
)

func rssKiB(t *testing.T) int {
	t.Helper()
	raw, err := os.ReadFile("/proc/self/status")
	if err != nil {
		t.Skip("no /proc/self/status")
	}
	for _, line := range strings.Split(string(raw), "\n") {
		if rest, ok := strings.CutPrefix(line, "VmRSS:"); ok {
			n, _ := strconv.Atoi(strings.Fields(rest)[0])
			return n
		}
	}
	t.Fatal("VmRSS missing")
	return 0
}

func heapKiB() int {
	debug.FreeOSMemory()
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	return int(m.HeapAlloc / 1024)
}

func dirBytes(t *testing.T, dir string) (total int64) {
	t.Helper()
	list, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range list {
		info, err := e.Info()
		if err != nil {
			t.Fatal(err)
		}
		total += info.Size()
	}
	return total
}

// TestMeasure reports resource numbers for the cost estimate. Run explicitly:
//
//	go test ./internal/tenancy -run Measure -v -tenancy.accounts=200 -tenancy.records=50
//
// The process also holds the test client and server, so the first account's
// growth is not representative; the per-account figure is a difference.
func TestMeasure(t *testing.T) {
	n := *measureOpen
	if n == 0 {
		t.Skip("pass -tenancy.accounts=N to measure")
	}
	root := t.TempDir()
	h := newHarness(t, root, n, sqlite.MigrateGate, nil)

	start := time.Now()
	users := []user{h.newUser()}
	for len(users) < n {
		users = append(users, h.newUser())
	}
	create := time.Since(start) / time.Duration(n)
	fresh := dirBytes(t, filepath.Join(root, "users", users[0].id))
	for _, u := range users {
		for i := range *measureRecords {
			e := u.must("POST", "/entries", map[string]any{
				"original_input":   "Pourquoi dit-on « il faut que je parte » et pas « il faut que je pars » ? " + strconv.Itoa(i),
				"original_context": "Question posée après un exercice sur le subjonctif présent.",
			})
			u.must("POST", "/entries/"+strconv.Itoa(int(e["id"].(float64)))+"/analysis", nil)
		}
	}
	if err := h.registry.Close(); err != nil {
		t.Fatal(err)
	}
	closedBytes := dirBytes(t, filepath.Join(root, "users", users[0].id))

	h = newHarness(t, root, n, sqlite.MigrateGate, nil)
	// One warm account first, so one-time costs are outside the difference.
	h.signIn(users[0].id).do("GET", "/review-today", "")
	rss0, heap0 := rssKiB(t), heapKiB()
	var slowest time.Duration
	start = time.Now()
	for _, u := range users[1:] {
		began := time.Now()
		lease, err := h.registry.Acquire(context.Background(), u.id)
		if err != nil {
			t.Fatal(err)
		}
		lease.Release()
		slowest = max(slowest, time.Since(began))
	}
	open := time.Since(start) / time.Duration(max(n-1, 1))
	rssOpen, heapOpen := rssKiB(t), heapKiB()
	for _, u := range users {
		s := h.signIn(u.id)
		for _, path := range []string{"/entries?limit=100", "/learning-records?limit=100", "/review-today", "/knowledge-library/concepts"} {
			if status, body := s.do("GET", path, ""); status != 200 {
				t.Fatalf("GET %s = %d %s", path, status, body)
			}
		}
	}
	rssUsed, heapUsed := rssKiB(t), heapKiB()
	per := func(a, b int) float64 { return float64(b-a) / float64(max(n-1, 1)) }
	t.Logf("accounts=%d records_per_account=%d GOMAXPROCS=%d", n, *measureRecords, runtime.GOMAXPROCS(0))
	t.Logf("disk per account: fresh (open, with WAL) %d bytes; after writes, closed %d bytes", fresh, closedBytes)
	t.Logf("time: create+migrate %v per account; reopen mean %v, slowest %v", create, open, slowest)
	t.Logf("RSS KiB: warm=%d all_open=%d all_used=%d; per open account=%.0f, per used account=%.0f",
		rss0, rssOpen, rssUsed, per(rss0, rssOpen), per(rss0, rssUsed))
	t.Logf("heap KiB: warm=%d all_open=%d all_used=%d; per open account=%.0f", heap0, heapOpen, heapUsed, per(heap0, heapOpen))
}
