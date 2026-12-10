package config

import (
	"strings"
	"testing"
	"time"
)

const anthropicSecret = "sk-ant-config-secret-value"

func setAnthropic(t *testing.T) {
	t.Helper()
	t.Setenv("ANTHROPIC_API_KEY", anthropicSecret)
	t.Setenv("ANTHROPIC_MODEL", " claude-test ")
}

func TestLoad_AnthropicAnalyzerDefaults(t *testing.T) {
	clearAIEnv(t)
	t.Setenv("AI_PROVIDER", "anthropic")
	setAnthropic(t)
	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	a := cfg.AI.Anthropic
	if cfg.AI.Provider != ProviderAnthropic || a.APIKey != anthropicSecret || a.Model != "claude-test" {
		t.Fatalf("anthropic settings not loaded: provider=%s model=%q", cfg.AI.Provider, a.Model)
	}
	if a.BaseURL != "https://api.anthropic.com" || a.Timeout != 8*time.Second || a.WorkspaceID != "" || a.Effort != "" {
		t.Fatalf("defaults: base=%q timeout=%v ws=%q effort=%q", a.BaseURL, a.Timeout, a.WorkspaceID, a.Effort)
	}
	if cfg.Extractor.Provider != ExtractorDisabled {
		t.Fatalf("extractor must stay disabled by default")
	}
}

func TestLoad_AnthropicOptionalSettings(t *testing.T) {
	clearAIEnv(t)
	t.Setenv("EXTRACTOR_PROVIDER", "anthropic")
	setAnthropic(t)
	t.Setenv("ANTHROPIC_BASE_URL", "http://127.0.0.1:9999")
	t.Setenv("ANTHROPIC_TIMEOUT", "45")
	t.Setenv("ANTHROPIC_WORKSPACE_ID", "wrkspc_01")
	t.Setenv("ANTHROPIC_EFFORT", "low")
	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	a := cfg.Extractor.Anthropic
	if a.BaseURL != "http://127.0.0.1:9999" || a.Timeout != 45*time.Second || a.WorkspaceID != "wrkspc_01" || a.Effort != "low" {
		t.Fatalf("settings: %+v", a)
	}
	if cfg.AI.Provider != ProviderRuleBased {
		t.Fatalf("analyzer must stay rule-based")
	}
}

// Every combination resolves independently; none needs the other provider's key.
func TestLoad_ProviderCombinations(t *testing.T) {
	cases := []struct {
		ai, ext       string
		openai, anthr bool
		ok            bool
	}{
		{"rule-based", "disabled", false, false, true},
		{"anthropic", "anthropic", false, true, true},
		{"anthropic", "disabled", false, true, true},
		{"rule-based", "anthropic", false, true, true},
		{"openai", "anthropic", true, true, true},
		{"anthropic", "openai", true, true, true},
		{"openai", "openai", true, false, true},
		{"anthropic", "disabled", true, false, false}, // OpenAI key does not satisfy Anthropic
		{"openai", "disabled", false, true, false},    // and vice versa
		{"rule-based", "anthropic", true, false, false},
	}
	for _, tc := range cases {
		clearAIEnv(t)
		t.Setenv("AI_PROVIDER", tc.ai)
		t.Setenv("EXTRACTOR_PROVIDER", tc.ext)
		if tc.openai {
			t.Setenv("OPENAI_API_KEY", "sk-openai-secret")
			t.Setenv("OPENAI_MODEL", "gpt-test")
		}
		if tc.anthr {
			setAnthropic(t)
		}
		_, err := Load()
		if (err == nil) != tc.ok {
			t.Errorf("AI=%s EXT=%s openai=%v anthropic=%v: err=%v, want ok=%v", tc.ai, tc.ext, tc.openai, tc.anthr, err, tc.ok)
		}
		if err != nil && (strings.Contains(err.Error(), anthropicSecret) || strings.Contains(err.Error(), "sk-openai-secret")) {
			t.Errorf("error leaks a key: %v", err)
		}
	}
}

func TestLoad_AnthropicValidationErrors(t *testing.T) {
	cases := []struct {
		name string
		env  map[string]string
		want string
	}{
		{"missing key", map[string]string{"ANTHROPIC_API_KEY": "", "ANTHROPIC_MODEL": "m"}, "AI_PROVIDER=anthropic requires ANTHROPIC_API_KEY"},
		{"blank key", map[string]string{"ANTHROPIC_API_KEY": "   ", "ANTHROPIC_MODEL": "m"}, "requires ANTHROPIC_API_KEY"},
		{"key with space", map[string]string{"ANTHROPIC_API_KEY": "sk-ant x" + anthropicSecret, "ANTHROPIC_MODEL": "m"}, "ANTHROPIC_API_KEY must not contain"},
		{"missing model", map[string]string{"ANTHROPIC_API_KEY": anthropicSecret, "ANTHROPIC_MODEL": " "}, "requires ANTHROPIC_MODEL"},
		{"relative base", map[string]string{"ANTHROPIC_API_KEY": anthropicSecret, "ANTHROPIC_MODEL": "m", "ANTHROPIC_BASE_URL": "api.anthropic.com"}, "ANTHROPIC_BASE_URL must be an absolute"},
		{"ftp base", map[string]string{"ANTHROPIC_API_KEY": anthropicSecret, "ANTHROPIC_MODEL": "m", "ANTHROPIC_BASE_URL": "ftp://x"}, "ANTHROPIC_BASE_URL must be an absolute"},
		{"bad effort", map[string]string{"ANTHROPIC_API_KEY": anthropicSecret, "ANTHROPIC_MODEL": "m", "ANTHROPIC_EFFORT": "extreme"}, "ANTHROPIC_EFFORT must be one of low, medium, high, xhigh, max"},
		{"workspace newline", map[string]string{"ANTHROPIC_API_KEY": anthropicSecret, "ANTHROPIC_MODEL": "m", "ANTHROPIC_WORKSPACE_ID": "a\nb"}, "ANTHROPIC_WORKSPACE_ID must not contain"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			clearAIEnv(t)
			t.Setenv("AI_PROVIDER", "anthropic")
			for k, v := range tc.env {
				t.Setenv(k, v)
			}
			_, err := Load()
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("err = %v, want %q", err, tc.want)
			}
			if strings.Contains(err.Error(), anthropicSecret) {
				t.Fatalf("error leaks the key: %v", err)
			}
		})
	}
	clearAIEnv(t)
	t.Setenv("EXTRACTOR_PROVIDER", "anthropic")
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "EXTRACTOR_PROVIDER=anthropic requires ANTHROPIC_API_KEY") {
		t.Fatalf("extractor error should name its own selection: %v", err)
	}
}

func TestLoad_UnknownProvidersListAnthropic(t *testing.T) {
	clearAIEnv(t)
	t.Setenv("AI_PROVIDER", "claude")
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "supported: rule-based, openai, anthropic") {
		t.Fatalf("err = %v", err)
	}
	clearAIEnv(t)
	t.Setenv("EXTRACTOR_PROVIDER", "claude")
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "supported: disabled, openai, anthropic") {
		t.Fatalf("err = %v", err)
	}
}

// R6-EXT-049: AI_PROVIDER has no disabled mode; the error says what to use.
func TestLoad_AIProviderDisabledExplainsRuleBased(t *testing.T) {
	clearAIEnv(t)
	t.Setenv("AI_PROVIDER", "disabled")
	_, err := Load()
	if err == nil || !strings.Contains(err.Error(), "no disabled mode") || !strings.Contains(err.Error(), "rule-based") {
		t.Fatalf("err = %v", err)
	}
}

// R6-EXT-056: EXTRACTOR_CONTRACT selects knowledge_extraction_v3; unset keeps
// v2; anything else is refused at startup, also while extraction is disabled.
func TestLoad_ExtractorContract(t *testing.T) {
	for _, tc := range []struct {
		value, want, err string
	}{
		{"", ExtractorContractV2, ""},
		{"knowledge_extraction_v2", ExtractorContractV2, ""},
		{" knowledge_extraction_v3 ", ExtractorContractV3, ""},
		{"knowledge_extraction_v1", "", "unknown EXTRACTOR_CONTRACT"},
		{"v3", "", "unknown EXTRACTOR_CONTRACT"},
	} {
		for _, provider := range []string{"disabled", "anthropic"} {
			clearAIEnv(t)
			setAnthropic(t)
			t.Setenv("EXTRACTOR_PROVIDER", provider)
			t.Setenv("EXTRACTOR_CONTRACT", tc.value)
			cfg, err := Load()
			if tc.err != "" {
				if err == nil || !strings.Contains(err.Error(), tc.err) || strings.Contains(err.Error(), anthropicSecret) {
					t.Fatalf("%q/%s: err = %v", tc.value, provider, err)
				}
				continue
			}
			if err != nil || cfg.Extractor.Contract != tc.want {
				t.Fatalf("%q/%s: contract %q, err %v", tc.value, provider, cfg.Extractor.Contract, err)
			}
		}
	}
}

// R6-EXT-061: SUGGESTION_PROVIDER=anthropic reads ANTHROPIC_* and needs no
// OpenAI key; the default and openai are unchanged.
func TestLoad_SuggestionAnthropic(t *testing.T) {
	clearAIEnv(t)
	setAnthropic(t)
	t.Setenv("SUGGESTION_PROVIDER", "anthropic")
	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.Suggestion.Provider != SuggestionAnthropic || cfg.Suggestion.Anthropic.Model != "claude-test" || cfg.Suggestion.Anthropic.APIKey != anthropicSecret {
		t.Fatalf("suggestion config %+v", cfg.Suggestion.Provider)
	}
	if cfg.AI.Provider != ProviderRuleBased || cfg.Extractor.Provider != ExtractorDisabled {
		t.Fatal("other providers must keep their defaults")
	}
	for _, missing := range []string{"ANTHROPIC_API_KEY", "ANTHROPIC_MODEL"} {
		clearAIEnv(t)
		setAnthropic(t)
		t.Setenv("SUGGESTION_PROVIDER", "anthropic")
		t.Setenv(missing, "")
		_, err := Load()
		if err == nil || !strings.Contains(err.Error(), "SUGGESTION_PROVIDER=anthropic") || !strings.Contains(err.Error(), missing) || strings.Contains(err.Error(), anthropicSecret) {
			t.Fatalf("missing %s: %v", missing, err)
		}
	}
	clearAIEnv(t)
	if cfg, err := Load(); err != nil || cfg.Suggestion.Provider != SuggestionDisabled {
		t.Fatalf("default: %v %v", cfg.Suggestion.Provider, err)
	}
	t.Setenv("SUGGESTION_PROVIDER", "claude")
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "supported: disabled, openai, anthropic") {
		t.Fatalf("unknown: %v", err)
	}
}

// R6-EXT-063: WRITING_PROVIDER=anthropic reads ANTHROPIC_* and needs no OpenAI
// key; its feedback deadline follows ANTHROPIC_TIMEOUT.
func TestLoad_WritingAnthropic(t *testing.T) {
	clearAIEnv(t)
	setAnthropic(t)
	t.Setenv("WRITING_PROVIDER", "anthropic")
	t.Setenv("ANTHROPIC_TIMEOUT", "45")
	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.Writing.Provider != WritingAnthropic || cfg.Writing.Anthropic.Model != "claude-test" || cfg.Writing.ProviderTimeout() != 45*time.Second {
		t.Fatalf("writing config: %s %v", cfg.Writing.Provider, cfg.Writing.ProviderTimeout())
	}
	t.Setenv("ANTHROPIC_API_KEY", "")
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "WRITING_PROVIDER=anthropic") || strings.Contains(err.Error(), anthropicSecret) {
		t.Fatalf("missing key: %v", err)
	}
	clearAIEnv(t)
	t.Setenv("WRITING_PROVIDER", "claude")
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "supported: disabled, openai, anthropic") {
		t.Fatalf("unknown: %v", err)
	}
}

// SPEAKING_PROVIDER=anthropic reads ANTHROPIC_* (workspace included), needs no
// OpenAI key and runs beside local transcription.
func TestLoad_SpeakingAnthropic(t *testing.T) {
	clearAIEnv(t)
	setAnthropic(t)
	t.Setenv("SPEAKING_PROVIDER", "anthropic")
	t.Setenv("ANTHROPIC_TIMEOUT", "45")
	t.Setenv("ANTHROPIC_WORKSPACE_ID", "wrkspc_01")
	t.Setenv("ANTHROPIC_EFFORT", "low")
	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	a := cfg.Speaking.Anthropic
	if cfg.Speaking.Feedback != SpeakingAnthropic || cfg.Speaking.Transcription != SpeakingDisabled || a.APIKey != anthropicSecret || a.Model != "claude-test" ||
		a.BaseURL != "https://api.anthropic.com" || a.Timeout != 45*time.Second || a.WorkspaceID != "wrkspc_01" || a.Effort != "low" || cfg.Speaking.SlowestProviderTimeout() != 45*time.Second {
		t.Fatalf("speaking config: %s %s %v", cfg.Speaking.Feedback, a.Model, a.Timeout)
	}
	if cfg.AI.Provider != ProviderRuleBased || cfg.Writing.Provider != WritingDisabled {
		t.Fatal("other providers must keep their defaults")
	}
	t.Setenv("SPEAKING_TRANSCRIPTION_PROVIDER", "local")
	t.Setenv("SPEAKING_TRANSCRIPTION_MODEL", "deployment")
	t.Setenv("SPEAKING_TRANSCRIPTION_BASE_URL", "http://127.0.0.1:8765/v1")
	if cfg, err = Load(); err != nil || cfg.Speaking.Transcription != SpeakingLocal || cfg.Speaking.Feedback != SpeakingAnthropic {
		t.Fatalf("beside local transcription: %v", err)
	}
	t.Setenv("ANTHROPIC_API_KEY", "")
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "SPEAKING_PROVIDER=anthropic") || strings.Contains(err.Error(), anthropicSecret) {
		t.Fatalf("missing key: %v", err)
	}
	// With another feedback selection, bad ANTHROPIC_* values are not Speaking's business.
	t.Setenv("SPEAKING_PROVIDER", "disabled")
	t.Setenv("ANTHROPIC_EFFORT", "extreme")
	if _, err := Load(); err != nil {
		t.Fatalf("disabled feedback: %v", err)
	}
}
