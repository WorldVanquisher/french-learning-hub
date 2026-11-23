package config

import (
	"fmt"
	"strings"
	"time"
)

// ReadingProvider selects the Exam Reading v1 exercise generator. It is
// independent of every other provider.
type ReadingProvider string

const (
	// ReadingDisabled is the default: lessons and authored examples work, and
	// generation answers 503.
	ReadingDisabled ReadingProvider = "disabled"
	// ReadingOpenAI selects the OpenAI-backed generator (opt-in).
	ReadingOpenAI ReadingProvider = "openai"
	// ReadingAnthropic selects the Anthropic-backed generator (opt-in,
	// ANT-002); it reads ANTHROPIC_*.
	ReadingAnthropic ReadingProvider = "anthropic"
)

// ReadingConfig holds the reading generator selection and its OpenAI settings
// (reused from OPENAI_*) or Anthropic settings (ANTHROPIC_*). The key must
// never be logged or placed in errors.
type ReadingConfig struct {
	Provider      ReadingProvider
	OpenAIAPIKey  string
	OpenAIModel   string
	OpenAIBaseURL string
	OpenAITimeout time.Duration
	// Anthropic holds the ANTHROPIC_* settings, used when Provider is anthropic.
	Anthropic AnthropicConfig
}

// ProviderTimeout is the per-request timeout of the selected provider
// (ANTHROPIC_TIMEOUT for anthropic, otherwise OPENAI_TIMEOUT); the server
// derives the preparation deadline from it.
func (c ReadingConfig) ProviderTimeout() time.Duration {
	if c.Provider == ReadingAnthropic {
		return c.Anthropic.Timeout
	}
	return c.OpenAITimeout
}

func (c *ReadingConfig) validate() error {
	switch c.Provider {
	case ReadingDisabled:
		return nil
	case ReadingOpenAI:
		if strings.TrimSpace(c.OpenAIAPIKey) == "" {
			return fmt.Errorf("READING_PROVIDER=openai requires OPENAI_API_KEY to be set")
		}
		if c.OpenAIModel == "" {
			return fmt.Errorf("READING_PROVIDER=openai requires OPENAI_MODEL to be set")
		}
		if strings.TrimSpace(c.OpenAIBaseURL) == "" {
			return fmt.Errorf("OPENAI_BASE_URL must not be empty")
		}
		return nil
	case ReadingAnthropic:
		return c.Anthropic.validate("READING_PROVIDER=anthropic")
	default:
		return fmt.Errorf("unknown READING_PROVIDER %q (supported: disabled, openai, anthropic)", string(c.Provider))
	}
}
