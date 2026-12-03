package speaking_test

// R6-EXT-012: the whole configuration chain for SPEAKING_TRANSCRIPTION_PROVIDER=local,
// from the process environment (config.Load) through speaking.New to the HTTP
// request, against a contract-level stand-in: the base URL (with its path) and the
// timeout must arrive where the operator set them. No model is downloaded.

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"french-learning-app/internal/config"
	"french-learning-app/internal/domain"
	"french-learning-app/internal/speaking"
	"french-learning-app/internal/speaking/speakingfake"
)

// localEnv sets only the local transcription settings, clearing every other
// provider switch so the host environment cannot change the result.
func localEnv(t *testing.T, model, baseURL, timeout string) config.Config {
	t.Helper()
	for _, k := range []string{
		"AI_PROVIDER", "EXTRACTOR_PROVIDER", "SUGGESTION_PROVIDER", "LISTENING_PROVIDER", "READING_PROVIDER",
		"WRITING_PROVIDER", "SPEAKING_PROVIDER", "EMBEDDING_PROVIDER", "SEMANTIC_SEARCH", "LISTENING_PLAYLIST_SOURCE",
		"LISTENING_AUTO_PREPARE", "LISTENING_NOTIFY", "OPENAI_API_KEY", "OPENAI_MODEL", "OPENAI_BASE_URL", "OPENAI_TIMEOUT",
		"ANTHROPIC_API_KEY", "ANTHROPIC_MODEL",
	} {
		t.Setenv(k, "")
	}
	t.Setenv("SPEAKING_TRANSCRIPTION_PROVIDER", "local")
	t.Setenv("SPEAKING_TRANSCRIPTION_MODEL", model)
	t.Setenv("SPEAKING_TRANSCRIPTION_BASE_URL", baseURL)
	t.Setenv("SPEAKING_TRANSCRIPTION_TIMEOUT", timeout)
	cfg, err := config.Load()
	if err != nil {
		t.Fatalf("config.Load: %v", err)
	}
	return cfg
}

// pathRecorder serves the stand-in under /v1 and records every path asked for.
type pathRecorder struct {
	mu    sync.Mutex
	paths []string
	next  http.Handler
}

func (p *pathRecorder) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	p.mu.Lock()
	p.paths = append(p.paths, r.URL.Path)
	p.mu.Unlock()
	http.StripPrefix("/v1", p.next).ServeHTTP(w, r)
}

func (p *pathRecorder) got() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]string(nil), p.paths...)
}

func TestLocalChainForwardsBaseURLFromTheEnvironment(t *testing.T) {
	for _, suffix := range []string{"/v1", "/v1/"} {
		t.Run(suffix, func(t *testing.T) {
			fake := speakingfake.NewLocal(t, deployment, "Bonjour.")
			rec := &pathRecorder{next: fake.Server.Config.Handler}
			front := httptest.NewServer(rec)
			t.Cleanup(front.Close)

			cfg := localEnv(t, deployment, front.URL+suffix, "7")
			if cfg.Speaking.Transcription != config.SpeakingLocal || cfg.Speaking.TranscriptionBaseURL != front.URL+suffix || cfg.Speaking.TranscriptionTimeout != 7*time.Second {
				t.Fatalf("config = %+v", cfg.Speaking)
			}
			tr, _, err := speaking.New(cfg.Speaking)
			if err != nil {
				t.Fatal(err)
			}
			got, err := transcribeWAV(t, tr)
			if err != nil || got != "Bonjour." {
				t.Fatalf("text %q err %v", got, err)
			}
			if p := rec.got(); len(p) != 1 || p[0] != "/v1/audio/transcriptions" {
				t.Fatalf("paths = %v (the configured base URL path must be kept)", p)
			}
			if r := fake.Received(); len(r) != 1 || r[0].Auth != "" || r[0].Fields["model"] != deployment {
				t.Fatalf("received = %+v", r)
			}
			if tr.Name() != "local:"+deployment+":"+domain.SpeakingTranscriptionVersion {
				t.Fatalf("provenance = %s", tr.Name())
			}
		})
	}
}

func TestLocalChainForwardsTheTimeoutFromTheEnvironment(t *testing.T) {
	fake := speakingfake.NewLocal(t, deployment, "Bonjour.")
	fake.Set(speakingfake.ModeHang, 0, 30*time.Second)
	cfg := localEnv(t, deployment, fake.URL(), "1")
	tr, _, err := speaking.New(cfg.Speaking)
	if err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	_, err = transcribeWAV(t, tr)
	took := time.Since(start)
	if !errors.Is(err, domain.ErrProviderTimeout) {
		t.Fatalf("err = %v, want a provider timeout", err)
	}
	if took < 900*time.Millisecond || took > 5*time.Second {
		t.Fatalf("gave up after %v; SPEAKING_TRANSCRIPTION_TIMEOUT=1 was not applied", took)
	}
}

func TestLocalChainDefaultTimeoutIsSixtySeconds(t *testing.T) {
	cfg := localEnv(t, deployment, "http://127.0.0.1:1/v1", "")
	if cfg.Speaking.TranscriptionTimeout != 60*time.Second {
		t.Fatalf("default = %v", cfg.Speaking.TranscriptionTimeout)
	}
}

// Opt-in: the same chain against the real Python service with a stub model
// (tools/speaking/scripts/standin_service.py; needs NumPy and PyAV there).
// Skipped unless FLH_SPEAKING_STANDIN_URL and FLH_SPEAKING_STANDIN_DEPLOYMENT
// are set; FLH_SPEAKING_STANDIN_DELAY_S, when set, is the stand-in's delay and
// the test then also checks that a 1 s timeout gives up first.
func TestLocalChainAgainstPythonStandIn(t *testing.T) {
	url, dep := os.Getenv("FLH_SPEAKING_STANDIN_URL"), os.Getenv("FLH_SPEAKING_STANDIN_DEPLOYMENT")
	if url == "" || dep == "" {
		t.Skip("set FLH_SPEAKING_STANDIN_URL and FLH_SPEAKING_STANDIN_DEPLOYMENT (tools/speaking/scripts/standin_service.py)")
	}
	timeout := "10"
	if os.Getenv("FLH_SPEAKING_STANDIN_DELAY_S") != "" {
		timeout = "1"
	}
	cfg := localEnv(t, dep, url, timeout)
	tr, _, err := speaking.New(cfg.Speaking)
	if err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	got, err := tr.Transcribe(context.Background(), domain.SpeakingTranscriptionInput{Audio: synthWAV(), Format: wavFormat(t)})
	if timeout == "1" {
		if !errors.Is(err, domain.ErrProviderTimeout) || time.Since(start) > 5*time.Second {
			t.Fatalf("err = %v after %v, want a timeout near 1 s", err, time.Since(start))
		}
		return
	}
	if err != nil || strings.TrimSpace(got) == "" {
		t.Fatalf("text %q err %v", got, err)
	}
	t.Logf("stand-in answered %q in %v", got, time.Since(start))
}
