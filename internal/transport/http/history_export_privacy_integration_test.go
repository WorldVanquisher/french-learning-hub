package http_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"testing"
)

// R6-WB-024: the portable history never carries audio or credentials. First a
// plain search of the bytes, then a structural walk of every JSON value, so a
// renamed field or an encoded payload is caught too.

var (
	// Keys the export may use that mention audio: metadata only, never bytes.
	allowedAudioKeys = map[string]bool{"audio_source": true, "audio_mime": true, "audio_size": true, "audio_sha256": true, "audio_bytes_exported": true, "audio": true}
	secretKey        = regexp.MustCompile(`(?i)(api[_-]?key|token|secret|password|passwd|bearer|authorization|credential|cookie|session)`)
	longBase64       = regexp.MustCompile(`^[A-Za-z0-9+/=_-]{200,}$`)
)

func walk(t *testing.T, where string, v any, visit func(path, key string, val any)) {
	switch x := v.(type) {
	case map[string]any:
		for k, val := range x {
			visit(where+"."+k, k, val)
			walk(t, where+"."+k, val, visit)
		}
	case []any:
		for i, val := range x {
			walk(t, fmt.Sprintf("%s[%d]", where, i), val, visit)
		}
	}
}

func TestHistoryExport_NoAudioOrCredentialsByteOrStructure(t *testing.T) {
	// Credentials present in the process environment must never reach an export.
	t.Setenv("OPENAI_API_KEY", "sk-history-export-canary-0123456789")
	t.Setenv("ANTHROPIC_API_KEY", "sk-ant-history-export-canary")
	srv, _, _ := buildReviewTodayServer(t)
	seedHistory(t, srv)
	// A recorded take: metadata of real (synthetic) audio is stored; the bytes never are.
	audio := bytes.Repeat([]byte("RIFFfakeaudio"), 64)
	_, started := doJSON(t, http.MethodPost, srv.URL+"/speaking/prompts/sp-invitation-reponse", "")
	ex := int64(path(started, "exercise", "id").(float64))
	body, _ := json.Marshal(map[string]any{"audio_source": "recording", "audio_mime": "audio/wav", "audio_bytes": len(audio), "audio_sha256": digest(audio), "duration_ms": 30_000})
	if status, out := doJSON(t, http.MethodPost, fmt.Sprintf("%s/speaking/exercises/%d/takes", srv.URL, ex), string(body)); status != http.StatusCreated && status != http.StatusOK {
		t.Fatalf("recorded take: %d %v", status, out)
	}
	for _, q := range []string{"", "?transcripts=true&notes=true"} {
		_, raw := rawGet(t, srv.URL+"/learning-history/export"+q)
		// 1. Bytes: no canary, no audio container magic, no key-looking prefix.
		for _, bad := range []string{"sk-history-export-canary", "sk-ant-history-export-canary", "RIFFfakeaudio", "UklGRmZha2VhdWRpbw", "sk-", "Bearer ", "OPENAI_API_KEY", "ANTHROPIC"} {
			if bytes.Contains(raw, []byte(bad)) {
				t.Fatalf("export%s contains %q", q, bad)
			}
		}
		// 2. Structure: every line is JSON; every key and value is checked.
		recorded := 0
		for n, line := range bytes.Split(bytes.TrimSpace(raw), []byte("\n")) {
			var rec map[string]any
			if err := json.Unmarshal(line, &rec); err != nil {
				t.Fatalf("line %d is not JSON: %v", n+1, err)
			}
			if rec["kind"] == "speaking_take" && rec["audio_source"] == "recording" {
				recorded++
				if rec["audio_bytes_exported"] != false || rec["audio_sha256"] != digest(audio) {
					t.Fatalf("recorded take: %v", rec)
				}
			}
			walk(t, fmt.Sprintf("line%d", n+1), rec, func(p, key string, val any) {
				if strings.Contains(strings.ToLower(key), "audio") && !allowedAudioKeys[key] {
					t.Errorf("%s: unexpected audio field %q", p, key)
				}
				if key == "audio" { // the header's included.audio flag only
					if val != false {
						t.Errorf("%s: audio = %v", p, val)
					}
				}
				if secretKey.MatchString(key) && key != "credentials" {
					t.Errorf("%s: credential-like key %q", p, key)
				}
				if key == "credentials" && val != false {
					t.Errorf("%s: credentials = %v", p, val)
				}
				if s, ok := val.(string); ok && longBase64.MatchString(s) {
					t.Errorf("%s: long encoded value (%d chars)", p, len(s))
				}
			})
		}
		if recorded != 1 {
			t.Fatalf("export%s: %d recorded takes, want 1", q, recorded)
		}
	}
}
