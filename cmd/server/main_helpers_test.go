package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log"
	"net"
	"net/http"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"french-learning-app/internal/config"
	"french-learning-app/internal/storage/sqlite"
)

func TestOnOffNamesTheDailyLimitOnlyWhenEnabled(t *testing.T) {
	if got := onOff(true); got != "daily (at most 1 lesson per day)" {
		t.Fatalf("onOff(true) = %q", got)
	}
	if got := onOff(false); got != "disabled" {
		t.Fatalf("onOff(false) = %q", got)
	}
}

// The deadline is the slowest provider the configuration actually uses plus 30 s:
// a provider that is configured but not selected must not stretch it, and one
// that is shorter than the OpenAI timeout must not shorten it.
func TestSpeakingDeadlineIgnoresUnselectedAndShorterProviders(t *testing.T) {
	cases := []struct {
		name string
		cfg  config.SpeakingConfig
		want time.Duration
	}{
		{"zero config is the bare margin", config.SpeakingConfig{}, 30 * time.Second},
		{"unselected anthropic timeout is ignored", config.SpeakingConfig{
			OpenAITimeout: 8 * time.Second, Anthropic: config.AnthropicConfig{Timeout: 300 * time.Second},
		}, 38 * time.Second},
		{"unselected local transcription timeout is ignored", config.SpeakingConfig{
			OpenAITimeout: 8 * time.Second, TranscriptionTimeout: 300 * time.Second,
		}, 38 * time.Second},
		{"shorter anthropic timeout does not shorten", config.SpeakingConfig{
			OpenAITimeout: 60 * time.Second, Feedback: config.SpeakingAnthropic, Anthropic: config.AnthropicConfig{Timeout: 10 * time.Second},
		}, 90 * time.Second},
		{"shorter local timeout does not shorten", config.SpeakingConfig{
			OpenAITimeout: 60 * time.Second, Transcription: config.SpeakingLocal, TranscriptionTimeout: 5 * time.Second,
		}, 90 * time.Second},
		{"equal timeouts add the margin once", config.SpeakingConfig{
			OpenAITimeout: 20 * time.Second, Feedback: config.SpeakingAnthropic, Anthropic: config.AnthropicConfig{Timeout: 20 * time.Second},
		}, 50 * time.Second},
	}
	for _, tc := range cases {
		if got := speakingDeadline(tc.cfg); got != tc.want {
			t.Errorf("%s: speakingDeadline = %v, want %v", tc.name, got, tc.want)
		}
	}
}

// The header and idle limits do not follow a configured ReadTimeout, in either
// direction: a short one does not shorten them and a zero one does not remove them.
func TestNewHTTPServerHeaderAndIdleLimitsAreIndependentOfReadTimeout(t *testing.T) {
	for _, read := range []time.Duration{0, time.Second, time.Hour} {
		srv := newHTTPServer(config.Config{Addr: ":0", ReadTimeout: read}, http.NotFoundHandler())
		if srv.ReadHeaderTimeout != 10*time.Second || srv.IdleTimeout != 60*time.Second {
			t.Errorf("ReadTimeout=%v: ReadHeaderTimeout=%v IdleTimeout=%v, want 10s and 60s", read, srv.ReadHeaderTimeout, srv.IdleTimeout)
		}
		if srv.ReadTimeout != read {
			t.Errorf("ReadTimeout = %v, want %v", srv.ReadTimeout, read)
		}
	}
}

func freeAddr(t *testing.T) string {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := l.Addr().String()
	if err := l.Close(); err != nil {
		t.Fatal(err)
	}
	return addr
}

func TestServeMigrationBlockedRejectsAnUnusableBoundaryBeforeListening(t *testing.T) {
	var logs syncBuffer
	log.SetOutput(&logs)
	defer log.SetOutput(io.Discard)
	cfg := config.Config{Addr: freeAddr(t), DBPath: "/data/app.db"} // no allowed hosts
	refused := &sqlite.MigrationRefusedError{DBPath: cfg.DBPath, Pending: []string{"022_x.sql"}, Marker: "no marker"}

	// Run it aside: a regression that ignores the boundary error starts a
	// real server that only returns on a signal, and must fail fast, not hang.
	done := make(chan error, 1)
	go func() { done <- serveMigrationBlocked(cfg, refused) }()

	var err error
	select {
	case err = <-done:
	case <-time.After(2 * time.Second):
		// serve logs "listening on" only after it has taken SIGTERM over, so
		// the signal then ends the stray server instead of the test binary.
		if strings.Contains(logs.String(), "listening on") {
			if kerr := syscall.Kill(syscall.Getpid(), syscall.SIGTERM); kerr == nil {
				select {
				case <-done:
				case <-time.After(5 * time.Second):
				}
			}
		}
		t.Fatalf("serveMigrationBlocked did not return within 2s: the server started although the boundary was invalid; log: %q", logs.String())
	}
	if err == nil || !strings.Contains(err.Error(), "allowed hosts") {
		t.Fatalf("err = %v, want the boundary refusal", err)
	}
	if !strings.Contains(logs.String(), "migrations: REFUSED, not ready") {
		t.Fatalf("the refusal was not logged: %q", logs.String())
	}
	if strings.Contains(logs.String(), "listening on") {
		t.Fatalf("server started although the boundary was invalid: %q", logs.String())
	}
}

// A refused database keeps the server up: /healthz is 200, /readyz and every
// other route are 503 with the fixed reason and no path or migration name, and
// SIGTERM ends it cleanly.
func TestServeMigrationBlockedServesHealthAndRefusesTheRest(t *testing.T) {
	var logs syncBuffer
	log.SetOutput(&logs)
	defer log.SetOutput(io.Discard)
	addr := freeAddr(t)
	cfg := config.Config{
		Addr: addr, DBPath: "/secret/place/app.db",
		HTTPBoundary: config.HTTPBoundaryConfig{AllowedHosts: []string{"127.0.0.1"}},
	}
	refused := &sqlite.MigrationRefusedError{DBPath: cfg.DBPath, Pending: []string{"099_secret_name.sql"}, Marker: "no marker"}

	done := make(chan error, 1)
	go func() { done <- serveMigrationBlocked(cfg, refused) }()

	get := func(path string) (int, string) {
		deadline := time.Now().Add(5 * time.Second)
		for {
			resp, err := http.Get("http://" + addr + path)
			if err == nil {
				body, _ := io.ReadAll(resp.Body)
				resp.Body.Close()
				return resp.StatusCode, string(body)
			}
			if time.Now().After(deadline) {
				t.Fatalf("GET %s: %v", path, err)
			}
			time.Sleep(10 * time.Millisecond)
		}
	}

	if code, _ := get("/healthz"); code != http.StatusOK {
		t.Fatalf("/healthz = %d, want 200", code)
	}
	code, body := get("/readyz")
	var ready map[string]string
	if err := json.Unmarshal([]byte(body), &ready); err != nil {
		t.Fatalf("readyz body %q: %v", body, err)
	}
	if code != http.StatusServiceUnavailable || ready["reason"] != sqlite.MigrationBackupRequiredReason {
		t.Fatalf("/readyz = %d %q, want 503 %s", code, body, sqlite.MigrationBackupRequiredReason)
	}
	code, body = get("/entries")
	if code != http.StatusServiceUnavailable || !strings.Contains(body, sqlite.MigrationBackupRequiredReason) {
		t.Fatalf("/entries = %d %q, want 503 with the reason", code, body)
	}
	for _, leak := range []string{"099_secret_name", "/secret/place"} {
		if strings.Contains(body, leak) {
			t.Fatalf("response leaks %q: %s", leak, body)
		}
	}
	// The log, not the response, carries the full refusal.
	if out := logs.String(); !strings.Contains(out, "099_secret_name.sql") || !strings.Contains(out, "migration gate: not ready") {
		t.Fatalf("log lacks the refusal: %q", out)
	}

	if err := syscall.Kill(syscall.Getpid(), syscall.SIGTERM); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("shutdown returned %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("serveMigrationBlocked did not return after SIGTERM")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if _, err := (&net.Dialer{}).DialContext(ctx, "tcp", addr); err == nil {
		t.Fatal("listener still accepting after shutdown")
	}
}

// syncBuffer is a log sink the server goroutine writes while the test reads.
type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}
