package http

// The limit on failed sign-ins under concurrent requests. Each held request has
// passed the early window check and is stopped at its first body read, so the
// interleaving is fixed by the test, not by timing.

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

type heldBody struct {
	once    sync.Once
	arrived chan<- struct{}
	release <-chan struct{}
	r       io.Reader
}

func (b *heldBody) Read(p []byte) (int, error) {
	b.once.Do(func() { b.arrived <- struct{}{}; <-b.release })
	return b.r.Read(p)
}

// holdSignIns starts n sign-ins from remoteAddr and returns once all of them
// are waiting for their body. The returned function lets them go and returns
// the finished responses.
func holdSignIns(t *testing.T, h http.Handler, n int, remoteAddr, body string) func() []*httptest.ResponseRecorder {
	t.Helper()
	arrived, release := make(chan struct{}, n), make(chan struct{})
	recs := make([]*httptest.ResponseRecorder, n)
	var done sync.WaitGroup
	for i := range recs {
		recs[i] = httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/auth/login", &heldBody{arrived: arrived, release: release, r: strings.NewReader(body)})
		// A declared length: without one the body limit reads the body before
		// the handler, and the request would be held ahead of the window check.
		req.ContentLength = int64(len(body))
		req.RemoteAddr = remoteAddr
		req.Header.Set("Content-Type", "application/json")
		done.Add(1)
		go func(rec *httptest.ResponseRecorder) {
			defer done.Done()
			h.ServeHTTP(rec, req)
		}(recs[i])
	}
	for i := 0; i < n; i++ {
		select {
		case <-arrived:
		case <-time.After(30 * time.Second):
			close(release)
			t.Fatalf("only %d of %d sign-ins reached their body", i, n)
		}
	}
	return func() []*httptest.ResponseRecorder {
		close(release)
		done.Wait()
		return recs
	}
}

func statusCounts(recs []*httptest.ResponseRecorder) map[int]int {
	count := map[int]int{}
	for _, r := range recs {
		count[r.Code]++
	}
	return count
}

const (
	wrongBody = `{"password":"definitely-wrong-guess"}`
	rightBody = `{"password":"` + testPassword + `"}`
	attacker  = "203.0.113.9:40000"
	owner     = "192.0.2.10:5000"
)

// Concurrent wrong passwords get no more answers than serial ones: only
// loginFailures of them learn "wrong password", the rest get the usual 429.
func TestThrottleCountsConcurrentFailures(t *testing.T) {
	h, now := gated(t, sessionConfig(t))
	const n = 50
	recs := holdSignIns(t, h, n, attacker, wrongBody)()
	if c := statusCounts(recs); c[http.StatusUnauthorized] != loginFailures || c[http.StatusTooManyRequests] != n-loginFailures {
		t.Fatalf("%d concurrent wrong passwords: %v, want %d x 401 and %d x 429", n, c, loginFailures, n-loginFailures)
	}
	// every 429, early or late, is the same answer
	serial := signIn(h, attacker, "nope nope nope", nil)
	if serial.Code != http.StatusTooManyRequests {
		t.Fatalf("next sequential attempt: %d", serial.Code)
	}
	for _, r := range recs {
		if r.Code == http.StatusTooManyRequests && (r.Body.String() != serial.Body.String() ||
			r.Header().Get("Retry-After") != serial.Header().Get("Retry-After") || r.Header().Get("Cache-Control") != "no-store") {
			t.Fatalf("concurrent 429 differs: %v %q, serial %v %q", r.Header(), r.Body.String(), serial.Header(), serial.Body.String())
		}
	}
	// another client is unaffected, and the window still expires
	if rec := signIn(h, owner, testPassword, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("owner locked out by another client: %d", rec.Code)
	}
	*now = now.Add(loginWindow)
	if rec := signIn(h, attacker, testPassword, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("after the window: %d", rec.Code)
	}
}

// A correct password that was already past the early check is refused too once
// the client's window has filled: otherwise a burst could still try any number
// of passwords and see which one is right.
func TestThrottleRefusesAHeldCorrectPasswordOnceTheWindowIsFull(t *testing.T) {
	h, _ := gated(t, sessionConfig(t))
	finish := holdSignIns(t, h, 1, attacker, rightBody)
	lockOut(t, h, attacker, nil)
	rec := finish()[0]
	if rec.Code != http.StatusTooManyRequests || rec.Header().Get("Retry-After") == "" || len(rec.Result().Cookies()) != 0 {
		t.Fatalf("held correct password after the window filled: %d %v", rec.Code, rec.Header())
	}
}

// Only failures use up the window: any number of correct concurrent sign-ins
// succeed, also one failure short of the limit, and they clear the count.
func TestThrottleAdmitsConcurrentCorrectSignIns(t *testing.T) {
	h, _ := gated(t, sessionConfig(t))
	for i := 0; i < loginFailures-1; i++ {
		signIn(h, owner, "nope nope nope", nil)
	}
	const n = 20
	if c := statusCounts(holdSignIns(t, h, n, owner, rightBody)()); c[http.StatusNoContent] != n {
		t.Fatalf("%d concurrent correct sign-ins: %v", n, c)
	}
	lockOut(t, h, owner, nil)
}

// Requests still waiting for their body, and requests that turn out to be
// invalid, are not failed sign-ins and use up nothing.
func TestThrottleIgnoresUnfinishedAndInvalidRequests(t *testing.T) {
	h, _ := gated(t, sessionConfig(t))
	finish := holdSignIns(t, h, 3*loginFailures, owner, "not json")
	if rec := signIn(h, owner, testPassword, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("sign-in while other requests wait for their body: %d", rec.Code)
	}
	if c := statusCounts(finish()); c[http.StatusBadRequest] != 3*loginFailures {
		t.Fatalf("invalid requests: %v", c)
	}
	lockOut(t, h, owner, nil)
}

// A failure counts from the moment the password is judged, not from the moment
// the request arrived: holding bodies back for longer than the window must not
// produce failures that have already expired.
func TestThrottleDatesAFailureWhenItIsJudged(t *testing.T) {
	h, now := gated(t, sessionConfig(t))
	var finish []func() []*httptest.ResponseRecorder
	for i := 0; i < loginFailures; i++ {
		finish = append(finish, holdSignIns(t, h, 1, attacker, wrongBody))
	}
	*now = now.Add(2 * loginWindow)
	for _, f := range finish {
		if rec := f()[0]; rec.Code != http.StatusUnauthorized {
			t.Fatalf("held wrong password: %d", rec.Code)
		}
	}
	if rec := signIn(h, attacker, testPassword, nil); rec.Code != http.StatusTooManyRequests || rec.Header().Get("Retry-After") != "60" {
		t.Fatalf("after %d late failures: %d, Retry-After %q", loginFailures, rec.Code, rec.Header().Get("Retry-After"))
	}
}
