// Package anthropic is a minimal Anthropic Messages API client for structured
// output through one strict tool. It uses only net/http, sends no sampling
// parameters and no thinking setting, never retries and never falls back to
// another provider.
//
// Errors are *llm.ProviderError values with a reason code and the upstream
// status; they never contain the API key, a header value, the request or
// response body, or learner text.
package anthropic

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptrace"
	"regexp"
	"strings"
	"sync/atomic"
	"time"

	"french-learning-app/internal/config"
	"french-learning-app/internal/llm"
)

const (
	// Provider is the provenance prefix and log name of this provider.
	Provider = "anthropic"
	// DefaultBaseURL is the API root; "/v1/messages" is appended.
	DefaultBaseURL = "https://api.anthropic.com"
	// APIVersion is sent as the anthropic-version header.
	APIVersion = "2026-10-21"
	// DefaultMaxTokens leaves room for thinking plus one short tool call.
	DefaultMaxTokens = 16000
	// maxResponseBytes bounds how much of a response is read. A larger answer
	// is reported as invalid output rather than parsed truncated.
	maxResponseBytes = 1 << 20
	// maxErrorBytes bounds how much of an error body is read (only its error
	// type is used).
	maxErrorBytes = 16 << 10
)

// Efforts lists the accepted output_config.effort values.
var Efforts = []string{"low", "medium", "high", "xhigh", "max"}

// Config configures a Client. APIKey and Model are required by the caller's
// configuration validation; WorkspaceID and Effort are optional.
type Config struct {
	APIKey      string
	Model       string
	BaseURL     string
	WorkspaceID string
	Effort      string
	Timeout     time.Duration
	MaxTokens   int
	// HTTPClient replaces the default client (tests). When nil, a client with
	// Timeout is used.
	HTTPClient *http.Client
	// Logf receives one usage line per answered request and one failure line
	// per failed request. Nil means llm.DefaultLogf.
	Logf llm.Logf
}

// FromConfig converts validated ANTHROPIC_* settings into a client
// configuration (shared by the analyzer and the extractor factories).
func FromConfig(c config.AnthropicConfig) Config {
	return Config{
		APIKey:      c.APIKey,
		Model:       c.Model,
		BaseURL:     c.BaseURL,
		WorkspaceID: c.WorkspaceID,
		Effort:      c.Effort,
		Timeout:     c.Timeout,
	}
}

// Client calls the Messages API.
type Client struct {
	cfg  Config
	http *http.Client
	logf llm.Logf
}

// New builds a Client.
func New(cfg Config) *Client {
	cfg.BaseURL = strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	if cfg.BaseURL == "" {
		cfg.BaseURL = DefaultBaseURL
	}
	if cfg.MaxTokens <= 0 {
		cfg.MaxTokens = DefaultMaxTokens
	}
	hc := cfg.HTTPClient
	if hc == nil {
		hc = &http.Client{Timeout: cfg.Timeout}
	}
	logf := cfg.Logf
	if logf == nil {
		logf = llm.DefaultLogf
	}
	return &Client{cfg: cfg, http: hc, logf: logf}
}

// Model returns the configured model identifier.
func (c *Client) Model() string { return c.cfg.Model }

// Tool is the single tool the model must call. InputSchema is sent as given;
// build it with StrictSchema.
type Tool struct {
	Name        string
	Description string
	InputSchema map[string]any
	// NotStrict sends the tool without strict: true (ANT-018, Reading only:
	// grammar-constrained decoding let claude-opus-5-5 submit an empty but
	// schema-valid exercise). The zero value keeps every other caller strict;
	// the caller still decodes strictly and validates in code.
	NotStrict bool
}

// Request is one structured-output call. System holds trusted instructions;
// User is the untrusted payload, sent as the only user message. Contract names
// the output contract in logs (for example knowledge_extraction_v2).
type Request struct {
	Contract string
	System   string
	User     string
	Tool     Tool
}

// Result is the tool input the model produced, undecoded, plus usage.
type Result struct {
	Input json.RawMessage
	Usage llm.Usage
}

type wireTool struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"input_schema"`
	Strict      bool           `json:"strict"`
}

type wireMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type wireRequest struct {
	Model        string            `json:"model"`
	MaxTokens    int               `json:"max_tokens"`
	System       string            `json:"system"`
	Messages     []wireMessage     `json:"messages"`
	Tools        []wireTool        `json:"tools"`
	ToolChoice   map[string]string `json:"tool_choice"`
	OutputConfig map[string]string `json:"output_config,omitempty"`
}

type wireResponse struct {
	StopReason string `json:"stop_reason"`
	Content    []struct {
		Type  string          `json:"type"`
		Name  string          `json:"name"`
		Input json.RawMessage `json:"input"`
	} `json:"content"`
	Usage *struct {
		InputTokens              int `json:"input_tokens"`
		OutputTokens             int `json:"output_tokens"`
		CacheCreationInputTokens int `json:"cache_creation_input_tokens"`
		CacheReadInputTokens     int `json:"cache_read_input_tokens"`
	} `json:"usage"`
}

type wireError struct {
	Error *struct {
		Type    string `json:"type"`
		Message string `json:"message"`
	} `json:"error"`
}

// workspaceRequired reports whether an error answer is Anthropic's "this
// organization key is not scoped to a workspace; send the
// anthropic-workspace-id header" refusal. Only the presence of fixed phrases
// is checked; the message itself is never logged or returned.
func workspaceRequired(status int, message string) bool {
	if status < 400 || status >= 500 {
		return false
	}
	m := strings.ToLower(message)
	return strings.Contains(m, "anthropic-workspace-id") || strings.Contains(m, "not scoped to a workspace")
}

var errorTypePattern = regexp.MustCompile(`^[a-z_]{1,40}$`)

// CallTool sends req and returns the input of the one tool call it asked for.
// Failures are logged (status and reason only) and returned classified.
func (c *Client) CallTool(ctx context.Context, req Request) (res Result, err error) {
	defer func() { llm.LogFailure(c.logf, Provider, c.cfg.Model, req.Contract, err) }()

	if c.http.Timeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, c.http.Timeout)
		defer cancel()
	}

	body := wireRequest{
		Model:     c.cfg.Model,
		MaxTokens: c.cfg.MaxTokens,
		System:    req.System,
		Messages:  []wireMessage{{Role: "user", Content: req.User}},
		Tools: []wireTool{{
			Name:        req.Tool.Name,
			Description: req.Tool.Description,
			InputSchema: req.Tool.InputSchema,
			Strict:      !req.Tool.NotStrict,
		}},
		// Forced tool choice ("any"/"tool") is rejected by current models; the
		// system prompt asks for the call and a missing call is invalid output.
		ToolChoice: map[string]string{"type": "auto"},
	}
	if c.cfg.Effort != "" {
		body.OutputConfig = map[string]string{"effort": c.cfg.Effort}
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return Result{}, llm.Fail(Provider, llm.ReasonUnavailable, 0, "encode request")
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, c.cfg.BaseURL+"/v1/messages", bytes.NewReader(raw))
	if err != nil {
		return Result{}, llm.Fail(Provider, llm.ReasonRequestRejected, 0, "build request (check ANTHROPIC_BASE_URL)")
	}
	httpReq.Header.Set("content-type", "application/json")
	httpReq.Header.Set("x-api-key", c.cfg.APIKey)
	httpReq.Header.Set("anthropic-version", APIVersion)
	if c.cfg.WorkspaceID != "" {
		httpReq.Header.Set("anthropic-workspace-id", c.cfg.WorkspaceID)
	}

	// Whether the request left this process decides between "not sent" (a
	// definite failure) and "sent, no usable answer" (outcome unknown: the
	// provider may have finished and billed), as in the OpenAI clients.
	var wrote atomic.Bool
	httpReq = httpReq.WithContext(httptrace.WithClientTrace(httpReq.Context(), &httptrace.ClientTrace{
		WroteRequest: func(info httptrace.WroteRequestInfo) { wrote.Store(info.Err == nil) },
	}))

	resp, err := c.http.Do(httpReq)
	if err != nil {
		// The transport error can contain the URL; it is never returned.
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return Result{}, llm.Fail(Provider, llm.ReasonTimeout, 0, "request deadline exceeded")
		}
		if errors.Is(ctx.Err(), context.Canceled) {
			return Result{}, llm.Fail(Provider, llm.ReasonUnavailable, 0, "request canceled")
		}
		if wrote.Load() {
			return Result{}, llm.SentNoAnswer(Provider, "no response to the sent request")
		}
		return Result{}, llm.Fail(Provider, llm.ReasonUnavailable, 0, "request failed")
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		pe := llm.HTTPFailure(Provider, resp.StatusCode)
		errBody, _ := io.ReadAll(io.LimitReader(resp.Body, maxErrorBytes))
		var we wireError
		if json.Unmarshal(errBody, &we) == nil && we.Error != nil && errorTypePattern.MatchString(we.Error.Type) {
			pe.Reason = refineReason(pe.Reason, we.Error.Type)
			pe.Detail += " (" + we.Error.Type + ")"
			if workspaceRequired(resp.StatusCode, we.Error.Message) {
				pe.Reason = llm.ReasonWorkspaceRequired
				pe.Detail += ": the key needs a workspace (set ANTHROPIC_WORKSPACE_ID)"
			}
		}
		return Result{}, pe
	}

	data, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes+1))
	if err != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return Result{}, llm.Fail(Provider, llm.ReasonTimeout, 0, "reading response timed out")
		}
		return Result{}, llm.SentNoAnswer(Provider, "reading response body")
	}
	if len(data) > maxResponseBytes {
		return Result{}, llm.InvalidOutput(Provider, "response too large")
	}

	var parsed wireResponse
	if err := json.Unmarshal(data, &parsed); err != nil {
		return Result{}, llm.InvalidOutput(Provider, "malformed response JSON")
	}
	if parsed.Usage != nil {
		res.Usage = llm.Usage{
			InputTokens:              parsed.Usage.InputTokens,
			OutputTokens:             parsed.Usage.OutputTokens,
			CacheCreationInputTokens: parsed.Usage.CacheCreationInputTokens,
			CacheReadInputTokens:     parsed.Usage.CacheReadInputTokens,
			Present:                  true,
		}
	}
	llm.LogUsage(c.logf, Provider, c.cfg.Model, req.Contract, res.Usage)
	llm.ReportUsage(ctx, Provider, c.cfg.Model, res.Usage)

	switch parsed.StopReason {
	case "refusal":
		return res, llm.Fail(Provider, llm.ReasonRefused, 0, "the model declined the request")
	case "max_tokens", "model_context_window_exceeded":
		return res, llm.InvalidOutput(Provider, "output truncated ("+parsed.StopReason+")")
	}

	calls := 0
	for _, block := range parsed.Content {
		if block.Type != "tool_use" {
			continue
		}
		if block.Name != req.Tool.Name {
			return res, llm.InvalidOutput(Provider, "the model called an unknown tool")
		}
		calls++
		res.Input = block.Input
	}
	switch calls {
	case 0:
		return res, llm.InvalidOutput(Provider, "the model did not call the output tool")
	case 1:
		return res, nil
	default:
		return res, llm.InvalidOutput(Provider, "the model called the output tool more than once")
	}
}

// refineReason uses the documented Anthropic error type where it is more
// precise than the status (529 overloaded, 402 billing, permission errors).
func refineReason(r llm.Reason, errType string) llm.Reason {
	switch errType {
	case "authentication_error", "permission_error":
		return llm.ReasonAuthFailed
	case "billing_error":
		return llm.ReasonBilling
	case "rate_limit_error":
		return llm.ReasonRateLimited
	case "not_found_error":
		return llm.ReasonModelUnavailable
	case "overloaded_error", "api_error":
		return llm.ReasonUnavailable
	}
	return r
}

// StrictSchema returns a copy of a JSON schema usable as a strict tool schema:
// numeric and string-length constraints (unsupported there) are removed, and a
// type list such as ["string","null"] becomes anyOf. The caller still
// validates the removed constraints in code.
func StrictSchema(schema map[string]any) map[string]any {
	out, _ := strictCopy(schema).(map[string]any)
	return out
}

var unsupportedKeywords = map[string]bool{
	"minimum": true, "maximum": true, "exclusiveMinimum": true, "exclusiveMaximum": true,
	"multipleOf": true, "minLength": true, "maxLength": true,
}

func strictCopy(v any) any {
	switch t := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(t))
		for k, val := range t {
			if unsupportedKeywords[k] {
				continue
			}
			out[k] = strictCopy(val)
		}
		if types, ok := t["type"].([]string); ok && len(types) > 1 {
			delete(out, "type")
			anyOf := make([]any, 0, len(types))
			for _, ty := range types {
				anyOf = append(anyOf, map[string]any{"type": ty})
			}
			out["anyOf"] = anyOf
		}
		return out
	case []any:
		out := make([]any, len(t))
		for i, val := range t {
			out[i] = strictCopy(val)
		}
		return out
	default:
		return v
	}
}
