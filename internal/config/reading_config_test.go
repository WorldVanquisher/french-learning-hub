package config

import (
	"strings"
	"testing"
	"time"
)

func TestLoad_ReadingDefaultsToDisabledAndIsIndependent(t *testing.T) {
	clearAIEnv(t)
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Reading.Provider != ReadingDisabled {
		t.Fatalf("default reading provider = %q", cfg.Reading.Provider)
	}
	clearAIEnv(t)
	t.Setenv("EXTRACTOR_PROVIDER", "disabled")
	t.Setenv("READING_PROVIDER", "openai")
	t.Setenv("OPENAI_API_KEY", "sk-reading-secret")
	t.Setenv("OPENAI_MODEL", "gpt-test")
	t.Setenv("OPENAI_TIMEOUT", "12")
	cfg, err = Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Reading.Provider != ReadingOpenAI || cfg.Reading.OpenAITimeout != 12*time.Second || cfg.Listening.Provider != ListeningDisabled || cfg.AI.Provider != ProviderRuleBased {
		t.Fatalf("config = %+v", cfg.Reading)
	}
}

func TestLoad_ReadingRequiresKeyAndModelWithoutLeakingKey(t *testing.T) {
	const secret = "sk-reading-secret"
	for name, env := range map[string]map[string]string{
		"no key":   {"READING_PROVIDER": "openai", "OPENAI_MODEL": "m"},
		"no model": {"READING_PROVIDER": "openai", "OPENAI_API_KEY": secret},
		"unknown":  {"READING_PROVIDER": "claude", "OPENAI_API_KEY": secret},
		// anthropic reads ANTHROPIC_*, never OPENAI_*.
		"anthropic without ANTHROPIC_API_KEY": {"READING_PROVIDER": "anthropic", "OPENAI_API_KEY": secret, "OPENAI_MODEL": "m", "ANTHROPIC_MODEL": "claude-test"},
	} {
		t.Run(name, func(t *testing.T) {
			clearAIEnv(t)
			t.Setenv("EXTRACTOR_PROVIDER", "disabled")
			for k, v := range env {
				t.Setenv(k, v)
			}
			_, err := Load()
			if err == nil || !strings.Contains(err.Error(), "READING_PROVIDER") || strings.Contains(err.Error(), secret) {
				t.Fatalf("err = %v", err)
			}
		})
	}
}

// ANT-002: READING_PROVIDER=anthropic reads ANTHROPIC_* (shared with the other
// Anthropic selections) and its timeout drives the preparation deadline.
func TestLoad_ReadingAnthropic(t *testing.T) {
	clearAIEnv(t)
	setAnthropic(t)
	t.Setenv("READING_PROVIDER", "anthropic")
	t.Setenv("ANTHROPIC_TIMEOUT", "45")
	t.Setenv("ANTHROPIC_WORKSPACE_ID", "wrkspc_reading")
	t.Setenv("ANTHROPIC_EFFORT", "low")
	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	a := cfg.Reading.Anthropic
	if cfg.Reading.Provider != ReadingAnthropic || a.Model != "claude-test" || a.WorkspaceID != "wrkspc_reading" || a.Effort != "low" ||
		cfg.Reading.ProviderTimeout() != 45*time.Second || cfg.Writing.Provider != WritingDisabled || cfg.Listening.Provider != ListeningDisabled {
		t.Fatalf("reading config: %s %v %+v", cfg.Reading.Provider, cfg.Reading.ProviderTimeout(), cfg.Writing.Provider)
	}
	t.Setenv("ANTHROPIC_EFFORT", "turbo")
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "ANTHROPIC_EFFORT") {
		t.Fatalf("bad effort: %v", err)
	}
	t.Setenv("ANTHROPIC_EFFORT", "")
	t.Setenv("ANTHROPIC_API_KEY", "")
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "READING_PROVIDER=anthropic") || strings.Contains(err.Error(), anthropicSecret) {
		t.Fatalf("missing key: %v", err)
	}
	clearAIEnv(t)
	t.Setenv("READING_PROVIDER", "claude")
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "supported: disabled, openai, anthropic") {
		t.Fatalf("unknown: %v", err)
	}
	// The default stays disabled even when ANTHROPIC_* is set for other features.
	clearAIEnv(t)
	setAnthropic(t)
	if cfg, err := Load(); err != nil || cfg.Reading.Provider != ReadingDisabled {
		t.Fatalf("default: %v %v", cfg.Reading.Provider, err)
	}
}

func TestReadingProviderTimeoutFollowsTheSelectedProvider(t *testing.T) {
	base := ReadingConfig{OpenAITimeout: 12 * time.Second, Anthropic: AnthropicConfig{Timeout: 45 * time.Second}}
	for provider, want := range map[ReadingProvider]time.Duration{
		ReadingAnthropic: 45 * time.Second,
		ReadingOpenAI:    12 * time.Second,
		ReadingDisabled:  12 * time.Second,
	} {
		c := base
		c.Provider = provider
		if got := c.ProviderTimeout(); got != want {
			t.Errorf("provider %q: ProviderTimeout = %v, want %v", provider, got, want)
		}
	}
}
