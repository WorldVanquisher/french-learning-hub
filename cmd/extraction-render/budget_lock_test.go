package main

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"french-learning-app/internal/extractor"
	"french-learning-app/internal/llm/anthropic"
)

// slowAPI is fakeAPI that holds every request until release is closed.
type slowAPI struct {
	calls   atomic.Int64
	arrived chan struct{}
	release chan struct{}
}

func newSlowAPI(t *testing.T) (*slowAPI, *httptest.Server) {
	t.Helper()
	s := &slowAPI{arrived: make(chan struct{}, 64), release: make(chan struct{})}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		s.calls.Add(1)
		s.arrived <- struct{}{}
		<-s.release
		_, _ = io.WriteString(w, `{"content":[{"type":"tool_use","name":"record_knowledge_units","input":{"units":[]}}],"stop_reason":"tool_use","usage":{"input_tokens":1000,"output_tokens":300}}`)
	}))
	t.Cleanup(srv.Close)
	return s, srv
}

func fakeExtractor(url string) *extractor.Anthropic {
	return extractor.NewAnthropic(anthropic.Config{APIKey: "k", Model: "claude-test", BaseURL: url, HTTPClient: http.DefaultClient, Logf: func(string, ...any) {}})
}

func waitFor(t *testing.T, what string, c <-chan struct{}) {
	t.Helper()
	select {
	case <-c:
	case <-time.After(30 * time.Second):
		t.Fatalf("timed out waiting for %s", what)
	}
}

// Two runs on one -out must not each spend the whole -max-requests: while one
// run holds the files, a second one stops before sending anything.
func TestBudgetSecondRunOnTheSameOutSendsNothing(t *testing.T) {
	api, srv := newSlowAPI(t)
	_, in, out := newBudgetFixture(t, 4, &fakeAPI{})
	ex := fakeExtractor(srv.URL)
	first := make(chan error, 1)
	go func() {
		_, err := budgetRun(ex, in, out, cfgFor(3, 10), nil)
		first <- err
	}()
	waitFor(t, "the first request", api.arrived)

	var sum BudgetSummary
	var err error
	second := make(chan struct{})
	go func() {
		sum, err = budgetRun(ex, in, out, cfgFor(3, 10), nil)
		close(second)
	}()
	select {
	case <-second:
	case <-api.arrived: // the second run sent a request of its own
	case <-time.After(30 * time.Second):
		t.Error("the second run neither stopped nor sent")
	}
	close(api.release)
	waitFor(t, "the second run", second)
	if e := <-first; e != nil {
		t.Fatal(e)
	}
	if n := api.calls.Load(); n != 3 {
		t.Errorf("two runs with -max-requests 3 sent %d requests", n)
	}
	if err == nil || !strings.Contains(err.Error(), out+".lock") || sum.Sent != 0 {
		t.Errorf("second run: sent=%d err=%v; want a refusal naming %s.lock", sum.Sent, err, out)
	}
	if _, err := os.Stat(out + ".lock"); !os.IsNotExist(err) {
		t.Errorf("the finished run left its lock: %v", err)
	}
}

const lockHelperEnv = "BUDGET_LOCK_HELPER"

// TestBudgetLockHelperProcess is not a test: it is the second process of
// TestBudgetLockHoldsAcrossProcesses.
func TestBudgetLockHelperProcess(t *testing.T) {
	args := strings.Split(os.Getenv(lockHelperEnv), "\n")
	if len(args) != 3 {
		t.Skip("helper process only")
	}
	if _, err := budgetRun(fakeExtractor(args[0]), args[1], args[2], cfgFor(1, 10), nil); err != nil {
		t.Fatal(err)
	}
}

// The same with two real processes, then a killed one: its lock stays and the
// next run refuses instead of taking it over.
func TestBudgetLockHoldsAcrossProcesses(t *testing.T) {
	api, srv := newSlowAPI(t)
	_, in, out := newBudgetFixture(t, 4, &fakeAPI{})
	cmd := exec.Command(os.Args[0], "-test.run=^TestBudgetLockHelperProcess$")
	cmd.Env = append(os.Environ(), lockHelperEnv+"="+strings.Join([]string{srv.URL, in, out}, "\n"))
	var childOut bytes.Buffer
	cmd.Stdout, cmd.Stderr = &childOut, &childOut
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = cmd.Process.Kill() }()
	defer close(api.release)
	waitFor(t, "the other process's request", api.arrived)

	refused := func(when string) {
		t.Helper()
		done := make(chan error, 1)
		go func() {
			_, err := budgetRun(fakeExtractor(srv.URL), in, out, cfgFor(5, 10), nil)
			done <- err
		}()
		select {
		case err := <-done:
			if err == nil || !strings.Contains(err.Error(), out+".lock") || !strings.Contains(err.Error(), "delete") {
				t.Fatalf("%s: err=%v", when, err)
			}
		case <-api.arrived:
			t.Fatalf("%s: a second run sent a request", when)
		case <-time.After(30 * time.Second):
			t.Fatalf("%s: no answer", when)
		}
	}
	refused("while the other process runs")
	if err := cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = cmd.Wait()
	refused("after the other process was killed")
	if n := api.calls.Load(); n != 1 {
		t.Fatalf("requests = %d, want 1; child: %s", n, childOut.String())
	}
}

// The lock is taken before the torn-line repair: a refused run (and a dry run,
// which takes no lock) must not cut a line another run may be writing.
func TestBudgetLockedFilesAreNotTouched(t *testing.T) {
	f := &fakeAPI{}
	ex, in, out := newBudgetFixture(t, 3, f)
	torn := `{"event":"start","id":"c1","at":"2026-12-03T00:00:00Z"}` + "\n" + `{"event":"start","id":"c2`
	if err := os.WriteFile(out+".ledger", []byte(torn), 0o600); err != nil {
		t.Fatal(err)
	}
	writeLines(t, out+".lock", "pid 1 started 2026-12-03T00:00:00Z")
	same := func(when string) {
		t.Helper()
		if b, err := os.ReadFile(out + ".ledger"); err != nil || string(b) != torn {
			t.Fatalf("%s changed the ledger: %q %v", when, b, err)
		}
		if _, err := os.Stat(out + ".lock"); err != nil {
			t.Fatalf("%s removed a lock it does not own: %v", when, err)
		}
	}
	if _, err := budgetRun(ex, in, out, cfgFor(5, 10), nil); err == nil || !strings.Contains(err.Error(), "pid 1 started") {
		t.Fatalf("locked run: %v", err)
	}
	same("a refused run")
	cfg := cfgFor(5, 10)
	cfg.DryRun = true
	var notes bytes.Buffer
	cfg.Notes = &notes
	sum, err := budgetRun(nil, in, out, cfg, nil)
	if err != nil || sum.SentTotal != 1 || len(sum.Repaired) != 0 {
		t.Fatalf("dry run beside a lock: %+v %v", sum, err)
	}
	if !strings.Contains(notes.String(), out+".lock") {
		t.Fatalf("the dry run does not mention the lock:\n%s", notes.String())
	}
	same("a dry run")
	if f.calls.Load() != 0 {
		t.Fatalf("calls = %d", f.calls.Load())
	}
}

// A dry run takes no lock, so it never cuts a torn line itself; it plans from
// the complete lines and says what a real run will cut.
func TestBudgetDryRunLeavesTornLinesAndTakesNoLock(t *testing.T) {
	f := &fakeAPI{}
	_, in, out := newBudgetFixture(t, 3, f)
	torn := `{"id":"c1","valid":tr`
	if err := os.WriteFile(out, []byte(torn), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg := cfgFor(5, 10)
	cfg.DryRun = true
	var notes bytes.Buffer
	cfg.Notes = &notes
	sum, err := budgetRun(nil, in, out, cfg, nil)
	if err != nil || sum.AlreadyDone != 0 || len(sum.Repaired) != 0 {
		t.Fatalf("dry run: %+v %v", sum, err)
	}
	if b, _ := os.ReadFile(out); string(b) != torn {
		t.Fatalf("dry run changed -out: %q", b)
	}
	if !strings.Contains(notes.String(), "incomplete last line") {
		t.Fatalf("notes:\n%s", notes.String())
	}
	if _, err := os.Stat(out + ".lock"); !os.IsNotExist(err) {
		t.Fatalf("dry run created a lock: %v", err)
	}
}

// A link to a locked -out is the same -out.
func TestBudgetLockFollowsASymlinkedOut(t *testing.T) {
	f := &fakeAPI{}
	ex, in, out := newBudgetFixture(t, 1, f)
	writeLines(t, out)
	if err := os.Symlink(out, out+".alias"); err != nil {
		t.Fatal(err)
	}
	writeLines(t, out+".lock", "pid 1 started 2026-12-03T00:00:00Z")
	if _, err := budgetRun(ex, in, out+".alias", cfgFor(5, 10), nil); err == nil || !strings.Contains(err.Error(), "pid 1 started") {
		t.Fatalf("run through a link: %v", err)
	}
	if f.calls.Load() != 0 {
		t.Fatalf("calls = %d", f.calls.Load())
	}
}

// A run that fails after taking the lock releases it.
func TestBudgetLockReleasedOnError(t *testing.T) {
	f := &fakeAPI{}
	ex, in, out := newBudgetFixture(t, 1, f)
	writeLines(t, out, `{"not":"a result"}`)
	if _, err := budgetRun(ex, in, out, cfgFor(5, 10), nil); err == nil {
		t.Fatal("bad -out accepted")
	}
	if _, err := os.Stat(out + ".lock"); !os.IsNotExist(err) {
		t.Fatalf("lock left after an error: %v", err)
	}
}
