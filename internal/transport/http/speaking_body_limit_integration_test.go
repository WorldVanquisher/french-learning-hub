package http_test

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"testing"

	"french-learning-app/internal/domain"
)

// The per-route limits (79ad134) sit in front of the speaking upload: the
// largest recording a take may declare still reaches the provider through the
// whole handler, whether or not the request states its length.
func TestSpeaking_LargestRecordingPassesTheRequestLimits(t *testing.T) {
	f := newSpeakingFixture(t, true, 0)
	ex := f.start(t)
	for i, chunked := range []bool{false, true} {
		// Different audio each time: the same take metadata would only be replayed.
		audio := synthAudio(fmt.Sprintf("the longest take, chunked %v", chunked), domain.MaxSpeakingAudioBytes)
		take, _ := f.recordTake(t, ex, audio)
		raw, err := json.Marshal(map[string]any{"audio_base64": base64.StdEncoding.EncodeToString(audio), "audio_mime": "audio/wav", "confirm_unknown_retry": false})
		if err != nil {
			t.Fatal(err)
		}
		var body io.Reader = bytes.NewReader(raw)
		if chunked {
			body = io.MultiReader(body) // hides the length from the client
		}
		req, err := http.NewRequest(http.MethodPost, fmt.Sprintf("%s/speaking/takes/%d/transcriptions", f.srv.URL, take), body)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		out, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != http.StatusCreated || f.stt.Calls() != i+1 {
			t.Fatalf("chunked %v: %d after %d calls: %.300s", chunked, resp.StatusCode, f.stt.Calls(), out)
		}
	}
}
