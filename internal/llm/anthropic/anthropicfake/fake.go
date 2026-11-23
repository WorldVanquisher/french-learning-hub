// Package anthropicfake is a local stand-in for the Anthropic Messages API,
// for tests only (R6-EXT-063). It answers every request with one tool call
// whose input is the configured JSON, and can instead fail with a status, hang,
// or drop the connection after reading the request. It checks the x-api-key
// header and records request bodies; it never logs.
package anthropicfake

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"
)

// Modes.
const (
	ModeOK     = "ok"
	ModeStatus = "status" // answer with Status and an Anthropic error body
	ModeHang   = "hang"   // wait Delay (or until the client gives up), then answer
	ModeDrop   = "drop"   // read the request, then close the connection without an answer
	ModeText   = "text"   // 200 with a plain-text answer and no tool call
)

// Messages is the fake server.
type Messages struct {
	mu     sync.Mutex
	key    string
	tool   string
	input  string
	mode   string
	status int
	delay  time.Duration
	calls  int
	bodies []string
	Server *httptest.Server
}

// New starts the fake. key is the x-api-key it accepts; tool is the tool name
// it calls; input is the tool input JSON.
func New(t testing.TB, key, tool, input string) *Messages {
	f := &Messages{key: key, tool: tool, input: input, mode: ModeOK}
	f.Server = httptest.NewServer(http.HandlerFunc(f.handle))
	t.Cleanup(f.Server.Close)
	return f
}

// URL is the API root (the client appends /v1/messages).
func (f *Messages) URL() string { return f.Server.URL }

// Set changes how the next requests are answered.
func (f *Messages) Set(mode string, status int, delay time.Duration) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.mode, f.status, f.delay = mode, status, delay
}

// SetInput replaces the tool input JSON.
func (f *Messages) SetInput(input string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.input = input
}

// Calls counts requests received.
func (f *Messages) Calls() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.calls
}

// Bodies returns the request bodies received, in order.
func (f *Messages) Bodies() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.bodies...)
}

func (f *Messages) handle(w http.ResponseWriter, r *http.Request) {
	raw, _ := io.ReadAll(r.Body)
	f.mu.Lock()
	f.calls++
	f.bodies = append(f.bodies, string(raw))
	mode, status, delay, input, tool := f.mode, f.status, f.delay, f.input, f.tool
	f.mu.Unlock()
	if r.URL.Path != "/v1/messages" || r.Header.Get("x-api-key") != f.key {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = io.WriteString(w, `{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}`)
		return
	}
	switch mode {
	case ModeHang:
		select {
		case <-time.After(delay):
		case <-r.Context().Done():
			return
		}
	case ModeDrop:
		if hj, ok := w.(http.Hijacker); ok {
			if conn, _, err := hj.Hijack(); err == nil {
				_ = conn.Close()
			}
		}
		return
	case ModeStatus:
		w.WriteHeader(status)
		_, _ = io.WriteString(w, `{"type":"error","error":{"type":"api_error","message":"fake failure"}}`)
		return
	case ModeText:
		_, _ = io.WriteString(w, `{"content":[{"type":"text","text":"Très bien !"}],"stop_reason":"end_turn","usage":{"input_tokens":10,"output_tokens":3}}`)
		return
	}
	body, _ := json.Marshal(map[string]any{
		"type": "message", "stop_reason": "tool_use",
		"content": []any{map[string]any{"type": "tool_use", "id": "toolu_1", "name": tool, "input": json.RawMessage(input)}},
		"usage":   map[string]any{"input_tokens": 1500, "output_tokens": 400},
	})
	w.Header().Set("content-type", "application/json")
	_, _ = w.Write(body)
}
