// Package config loads runtime configuration from the process environment and an
// optional .env file in the working directory, applying safe defaults for local
// development.
package config

import (
	"fmt"
	"net"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// AIProvider selects which analyzer implementation the server wires in.
type AIProvider string

const (
	// ProviderRuleBased is the default, local, no-cost analyzer. It calls no
	// external service.
	ProviderRuleBased AIProvider = "rule-based"
	// ProviderOpenAI selects the OpenAI-backed analyzer (opt-in).
	ProviderOpenAI AIProvider = "openai"
	// ProviderAnthropic selects the Anthropic-backed analyzer (opt-in). It reads
	// the ANTHROPIC_* settings.
	ProviderAnthropic AIProvider = "anthropic"
)

// ExtractorProvider selects which knowledge extractor the server wires in. It is
// deliberately decoupled from AIProvider: knowledge extraction is a separate,
// opt-in capability with its own on/off switch, so a deployment may run the
// rule-based analyzer and the OpenAI extractor at the same time (or neither).
type ExtractorProvider string

const (
	// ExtractorDisabled is the default. No extractor is wired in; the extraction
	// endpoints return a safe service-unavailable error rather than silently
	// falling back to another provider.
	ExtractorDisabled ExtractorProvider = "disabled"
	// ExtractorOpenAI selects the OpenAI-backed knowledge extractor (opt-in). It
	// reuses the OPENAI_* settings below.
	ExtractorOpenAI ExtractorProvider = "openai"
	// ExtractorAnthropic selects the Anthropic-backed knowledge extractor
	// (opt-in). It reads the ANTHROPIC_* settings.
	ExtractorAnthropic ExtractorProvider = "anthropic"
)

// SuggestionProvider selects the FLH-097 Concept membership suggester. It is
// independent of the analyzer and extractor selections and reuses OPENAI_*.
type SuggestionProvider string

const (
	// SuggestionDisabled is the default: no suggester is wired in and the
	// generation endpoint reports the feature as unavailable.
	SuggestionDisabled SuggestionProvider = "disabled"
	// SuggestionOpenAI selects the OpenAI-backed suggester (opt-in).
	SuggestionOpenAI SuggestionProvider = "openai"
	// SuggestionAnthropic selects the Anthropic-backed suggester (opt-in,
	// R6-EXT-061); it reads ANTHROPIC_*.
	SuggestionAnthropic SuggestionProvider = "anthropic"
)

// ListeningProvider selects the Exam Listening Lesson v1 exercise generator. It
// is independent of every other provider selection and reuses OPENAI_*.
type ListeningProvider string

const (
	// ListeningDisabled is the default: no generator is wired in; materials and
	// transcripts can still be saved, and preparation reports it is not enabled.
	ListeningDisabled ListeningProvider = "disabled"
	// ListeningOpenAI selects the OpenAI-backed generator (opt-in).
	ListeningOpenAI ListeningProvider = "openai"
)

// EmbeddingProvider selects the text-to-vector implementation used only by the
// semantic retrieval baseline. It is independent of analyzer and extractor
// provider selection.
type EmbeddingProvider string

const (
	// EmbeddingDisabled is the default. The server starts without an embedding
	// service and does not register the semantic retriever.
	EmbeddingDisabled EmbeddingProvider = "disabled"
	// EmbeddingHTTP selects the generic OpenAI-compatible HTTP embedding client.
	// The endpoint may be remote, rented, or hosted on another local machine.
	EmbeddingHTTP EmbeddingProvider = "http"
)

// Config holds the server's runtime settings.
type Config struct {
	// Addr is the TCP address the HTTP server listens on (e.g. ":8080", or
	// "127.0.0.1:8080" when LISTEN_HOST is set).
	Addr string
	// DBPath is the filesystem path to the SQLite database file.
	DBPath string
	// HTTPBoundary protects browser requests and validates destination hosts.
	HTTPBoundary HTTPBoundaryConfig
	// ReadTimeout and WriteTimeout bound HTTP request handling.
	ReadTimeout  time.Duration
	WriteTimeout time.Duration

	// AI holds analyzer-provider configuration.
	AI AIConfig

	// Extractor holds knowledge-extractor configuration, independent of AI.
	Extractor ExtractorConfig
	// Suggestion holds the Concept suggester configuration (FLH-097).
	Suggestion SuggestionConfig
	// Listening holds the listening exercise generator configuration.
	Listening ListeningConfig
	// ListeningDaily holds Daily Listening: playlist pull, the daily automatic
	// preparation and the lesson-ready notification. Every part is off by default.
	ListeningDaily ListeningDailyConfig
	// Reading holds the Exam Reading v1 exercise generator configuration.
	Reading ReadingConfig
	// Dictionary holds the optional local word-lookup file (off by default).
	Dictionary DictionaryConfig
	// Writing holds the Exam Writing v1 feedback generator configuration.
	Writing WritingConfig
	// Speaking holds the Speaking v1 transcription and feedback configuration.
	Speaking SpeakingConfig

	// Embedding holds semantic-retrieval provider configuration, independent of
	// both the analyzer and extractor.
	Embedding EmbeddingConfig

	// Semantic holds the optional persistent semantic index (FLH-040).
	Semantic SemanticConfig
}

// SemanticMode selects the optional persistent semantic search index.
type SemanticMode string

const (
	// SemanticDisabled is the default: no vector store, no semantic search.
	SemanticDisabled SemanticMode = "disabled"
	// SemanticQdrant uses one Qdrant instance as a disposable vector index.
	SemanticQdrant SemanticMode = "qdrant"
)

// SemanticConfig configures the persistent semantic index. ModelID is the
// operator-declared identity of the embedding model and deployment (for
// example "openai/text-embedding-3-small" or a local model name plus its
// weights digest). It, not the provider display name, keys cached vectors, so
// change it whenever the model, its version or its weights change.
// QdrantAPIKey must never be logged.
type SemanticConfig struct {
	Mode             SemanticMode
	QdrantURL        string
	QdrantAPIKey     string
	QdrantTimeout    time.Duration
	CollectionPrefix string
	ModelID          string
	Dimensions       int
	BatchSize        int
}

// AIConfig holds analyzer-provider selection and OpenAI settings. Secrets in
// this struct (OpenAIAPIKey) must never be logged or placed in error messages.
type AIConfig struct {
	// Provider selects the analyzer implementation. Defaults to rule-based.
	Provider AIProvider
	// OpenAIAPIKey authenticates OpenAI requests. Required only when
	// Provider is openai. Never has a default and must never be logged.
	OpenAIAPIKey string
	// OpenAIModel is the model identifier. Required when Provider is openai.
	// Intentionally has no permanent application default.
	OpenAIModel string
	// OpenAIBaseURL is the API base (default https://api.openai.com/v1). Kept
	// configurable for tests and compatible gateways.
	OpenAIBaseURL string
	// OpenAITimeout bounds a single provider request. Kept below the HTTP
	// write timeout so a provider call cannot normally outlive the response
	// deadline.
	OpenAITimeout time.Duration
	// Anthropic holds the ANTHROPIC_* settings, used when Provider is anthropic.
	Anthropic AnthropicConfig
}

// AnthropicConfig holds the ANTHROPIC_* settings. Each selection that uses
// Anthropic (analyzer, extractor) resolves and validates its own copy. APIKey
// must never be logged or placed in error messages.
type AnthropicConfig struct {
	// APIKey authenticates requests (x-api-key). Required; never logged.
	APIKey string
	// Model is the model identifier. Required; no application default.
	Model string
	// BaseURL is the API root (default https://api.anthropic.com); the client
	// appends /v1/messages.
	BaseURL string
	// WorkspaceID, when set, is sent as the anthropic-workspace-id header
	// (needed by keys that are not bound to one workspace).
	WorkspaceID string
	// Effort, when set, is sent as output_config.effort.
	Effort string
	// Timeout bounds one request.
	Timeout time.Duration
}

// ExtractorConfig holds knowledge-extractor selection and its OpenAI settings.
// When Provider is openai it reuses the same OPENAI_* environment variables the
// analyzer reads, but it resolves and validates them independently so extractor
// wiring never depends on the analyzer's configuration. Secrets in this struct
// (OpenAIAPIKey) must never be logged or placed in error messages.
type ExtractorConfig struct {
	// Provider selects the extractor implementation. Defaults to disabled.
	Provider ExtractorProvider
	// OpenAIAPIKey authenticates OpenAI requests. Required only when Provider is
	// openai. Never has a default and must never be logged.
	OpenAIAPIKey string
	// OpenAIModel is the model identifier. Required when Provider is openai.
	OpenAIModel string
	// OpenAIBaseURL is the API base (default https://api.openai.com/v1).
	OpenAIBaseURL string
	// OpenAITimeout bounds a single provider request.
	OpenAITimeout time.Duration
	// Anthropic holds the ANTHROPIC_* settings, used when Provider is anthropic.
	Anthropic AnthropicConfig
	// Contract is the extraction instruction contract (EXTRACTOR_CONTRACT):
	// knowledge_extraction_v2 (the default) or knowledge_extraction_v3 (opt-in,
	// R6-EXT-056). It is part of stored provenance.
	Contract string
}

// Extraction contracts selectable with EXTRACTOR_CONTRACT. v2 is the default
// and unchanged; v3 adds classification rules (depuis/pendant) to the same
// instruction and output schema.
const (
	ExtractorContractV2 = "knowledge_extraction_v2"
	ExtractorContractV3 = "knowledge_extraction_v3"
)

// SuggestionConfig holds the Concept suggester selection and its OpenAI
// settings, resolved and validated independently of the other providers. The
// API key must never be logged or placed in error messages.
type SuggestionConfig struct {
	Provider      SuggestionProvider
	OpenAIAPIKey  string
	OpenAIModel   string
	OpenAIBaseURL string
	OpenAITimeout time.Duration
	// Anthropic holds the ANTHROPIC_* settings, used when Provider is anthropic.
	Anthropic AnthropicConfig
}

// ListeningConfig holds the listening exercise generator selection and its
// OpenAI settings, resolved and validated independently of the other providers.
// The API key must never be logged or placed in error messages.
type ListeningConfig struct {
	Provider      ListeningProvider
	OpenAIAPIKey  string
	OpenAIModel   string
	OpenAIBaseURL string
	OpenAITimeout time.Duration
}

// EmbeddingConfig holds the optional semantic-retrieval provider settings.
// APIKey is optional so a trusted local service can be used without credentials;
// when present it must never be logged or included in errors.
type EmbeddingConfig struct {
	Provider EmbeddingProvider
	APIKey   string
	Model    string
	BaseURL  string
	Timeout  time.Duration
}

// anthropicEfforts are the accepted ANTHROPIC_EFFORT values.
var anthropicEfforts = []string{"low", "medium", "high", "xhigh", "max"}

const (
	defaultOpenAIBaseURL    = "https://api.openai.com/v1"
	defaultAnthropicBaseURL = "https://api.anthropic.com"
	// defaultAnthropicTimeout matches the OpenAI default: below the default
	// HTTP write timeout. Raise both together for models that think longer.
	defaultAnthropicTimeout = 8 * time.Second
	// defaultOpenAITimeout is deliberately below the default HTTP write
	// timeout (10s) so the provider request cannot normally exceed it.
	defaultOpenAITimeout    = 8 * time.Second
	defaultEmbeddingTimeout = 8 * time.Second
	defaultQdrantTimeout    = 5 * time.Second
	defaultCollectionPrefix = "flh_concepts"
	defaultSemanticBatch    = 32
	maxSemanticBatch        = 256
	maxSemanticDimensions   = 8192
	maxModelIDBytes         = 200
)

// Load builds a Config from environment variables, falling back to defaults
// suitable for local development, then validates it. It returns an error rather
// than silently selecting a provider when configuration is invalid (unknown
// AI_PROVIDER, or missing required OpenAI settings).
//
// Each key is resolved from the process environment first; a key that is not
// present there is read from the optional DotEnvFile in the working directory.
// A missing .env is valid. An unreadable or malformed .env is an error whose
// message never contains file contents. Empty values behave as unset.
//
//	PORT             -> Addr (":" + PORT), default ":8080"
//	LISTEN_HOST      -> optional IP literal for Addr (LISTEN_HOST:PORT); empty
//	                    keeps ":" + PORT (all interfaces); a hostname is rejected
//	DB_PATH          -> DBPath, default "data/app.db"
//	HTTP_ALLOWED_HOSTS -> additional exact hosts; loopback hosts always allowed
//	HTTP_TRUSTED_ORIGINS -> exact browser-origin exceptions; default loopback :5173
//	AI_PROVIDER      -> AI.Provider, default "rule-based"
//	OPENAI_API_KEY   -> AI.OpenAIAPIKey (required for openai; never logged)
//	OPENAI_MODEL     -> AI.OpenAIModel (required for openai)
//	OPENAI_BASE_URL  -> AI.OpenAIBaseURL, default https://api.openai.com/v1
//	OPENAI_TIMEOUT   -> AI.OpenAITimeout (seconds), default 8
//	EXTRACTOR_PROVIDER -> Extractor.Provider, default disabled (or openai, anthropic)
//	EXTRACTOR_CONTRACT -> Extractor.Contract, default knowledge_extraction_v2 (or knowledge_extraction_v3)
//	ANTHROPIC_API_KEY  -> *.Anthropic.APIKey (required for anthropic; never logged)
//	ANTHROPIC_MODEL    -> *.Anthropic.Model (required for anthropic; no default)
//	ANTHROPIC_BASE_URL -> *.Anthropic.BaseURL, default https://api.anthropic.com
//	ANTHROPIC_TIMEOUT  -> *.Anthropic.Timeout (seconds), default 8
//	ANTHROPIC_WORKSPACE_ID -> *.Anthropic.WorkspaceID (optional header)
//	ANTHROPIC_EFFORT   -> *.Anthropic.Effort (optional: low, medium, high, xhigh, max)
//	SUGGESTION_PROVIDER -> Suggestion.Provider, default disabled (openai reuses OPENAI_*, anthropic ANTHROPIC_*)
//	LISTENING_PROVIDER  -> Listening.Provider, default disabled (reuses OPENAI_*)
//	READING_PROVIDER    -> Reading.Provider, default disabled (openai reuses OPENAI_*, anthropic ANTHROPIC_*)
//	FLH_DICTIONARY_FILE -> Dictionary.File, default empty (no dictionary; nothing is read)
//	WRITING_PROVIDER    -> Writing.Provider, default disabled (openai reuses OPENAI_*, anthropic ANTHROPIC_*)
//	SPEAKING_PROVIDER   -> Speaking.Feedback, default disabled (openai reuses OPENAI_*, anthropic ANTHROPIC_*)
//	SPEAKING_TRANSCRIPTION_PROVIDER, SPEAKING_TRANSCRIPTION_MODEL ->
//	Speaking.Transcription, default disabled (openai reuses OPENAI_API_KEY/BASE_URL/TIMEOUT;
//	local uses SPEAKING_TRANSCRIPTION_BASE_URL and SPEAKING_TRANSCRIPTION_TIMEOUT, default 60 s)
//	LISTENING_PLAYLIST_SOURCE, LISTENING_AUTO_PREPARE, LISTENING_NOTIFY and their
//	settings -> ListeningDaily (see loadListeningDaily), all default disabled
//	EMBEDDING_PROVIDER -> Embedding.Provider, default disabled
//	EMBEDDING_MODEL    -> Embedding.Model (required for http)
//	EMBEDDING_BASE_URL -> Embedding.BaseURL (required for http)
//	EMBEDDING_API_KEY  -> Embedding.APIKey (optional; never logged)
//	EMBEDDING_TIMEOUT  -> Embedding.Timeout (seconds), default 8
//	SEMANTIC_SEARCH    -> Semantic.Mode, default disabled (or qdrant)
//	QDRANT_URL         -> Semantic.QdrantURL (required for qdrant)
//	QDRANT_API_KEY     -> Semantic.QdrantAPIKey (optional; never logged)
//	QDRANT_TIMEOUT     -> Semantic.QdrantTimeout (seconds), default 5
//	QDRANT_COLLECTION_PREFIX -> Semantic.CollectionPrefix, default flh_concepts
//	EMBEDDING_MODEL_ID   -> Semantic.ModelID (required for qdrant)
//	EMBEDDING_DIMENSIONS -> Semantic.Dimensions (required for qdrant)
//	SEMANTIC_BATCH_SIZE  -> Semantic.BatchSize, default 32, max 256
func Load() (Config, error) {
	dotenv, err := readDotEnv(DotEnvFile)
	if err != nil {
		return Config{}, err
	}
	return load(source{dotenv: dotenv})
}

// load builds and validates a Config from one resolved key source.
func load(src source) (Config, error) {
	getenv := func(key, def string) string {
		if v := src.get(key); v != "" {
			return v
		}
		return def
	}
	getdur := func(key string, def time.Duration) time.Duration {
		if v := src.get(key); v != "" {
			if secs, err := strconv.Atoi(v); err == nil && secs > 0 {
				return time.Duration(secs) * time.Second
			}
		}
		return def
	}

	addr, err := listenAddr(src.get("LISTEN_HOST"), getenv("PORT", "8080"))
	if err != nil {
		return Config{}, err
	}
	cfg := Config{
		Addr:         addr,
		DBPath:       getenv("DB_PATH", "data/app.db"),
		ReadTimeout:  getdur("HTTP_READ_TIMEOUT", 10*time.Second),
		WriteTimeout: getdur("HTTP_WRITE_TIMEOUT", 10*time.Second),
		AI: AIConfig{
			Provider:      AIProvider(getenv("AI_PROVIDER", string(ProviderRuleBased))),
			OpenAIAPIKey:  src.get("OPENAI_API_KEY"),
			OpenAIModel:   strings.TrimSpace(src.get("OPENAI_MODEL")),
			OpenAIBaseURL: getenv("OPENAI_BASE_URL", defaultOpenAIBaseURL),
			OpenAITimeout: getdur("OPENAI_TIMEOUT", defaultOpenAITimeout),
			Anthropic:     loadAnthropic(src, getenv, getdur),
		},
		Extractor: ExtractorConfig{
			Provider:      ExtractorProvider(getenv("EXTRACTOR_PROVIDER", string(ExtractorDisabled))),
			OpenAIAPIKey:  src.get("OPENAI_API_KEY"),
			OpenAIModel:   strings.TrimSpace(src.get("OPENAI_MODEL")),
			OpenAIBaseURL: getenv("OPENAI_BASE_URL", defaultOpenAIBaseURL),
			OpenAITimeout: getdur("OPENAI_TIMEOUT", defaultOpenAITimeout),
			Anthropic:     loadAnthropic(src, getenv, getdur),
			Contract:      strings.TrimSpace(getenv("EXTRACTOR_CONTRACT", ExtractorContractV2)),
		},
		Suggestion: SuggestionConfig{
			Provider:      SuggestionProvider(getenv("SUGGESTION_PROVIDER", string(SuggestionDisabled))),
			OpenAIAPIKey:  src.get("OPENAI_API_KEY"),
			OpenAIModel:   strings.TrimSpace(src.get("OPENAI_MODEL")),
			OpenAIBaseURL: getenv("OPENAI_BASE_URL", defaultOpenAIBaseURL),
			OpenAITimeout: getdur("OPENAI_TIMEOUT", defaultOpenAITimeout),
			Anthropic:     loadAnthropic(src, getenv, getdur),
		},
		Listening: ListeningConfig{
			Provider:      ListeningProvider(getenv("LISTENING_PROVIDER", string(ListeningDisabled))),
			OpenAIAPIKey:  src.get("OPENAI_API_KEY"),
			OpenAIModel:   strings.TrimSpace(src.get("OPENAI_MODEL")),
			OpenAIBaseURL: getenv("OPENAI_BASE_URL", defaultOpenAIBaseURL),
			OpenAITimeout: getdur("OPENAI_TIMEOUT", defaultOpenAITimeout),
		},
		Reading: ReadingConfig{
			Provider:      ReadingProvider(getenv("READING_PROVIDER", string(ReadingDisabled))),
			OpenAIAPIKey:  src.get("OPENAI_API_KEY"),
			OpenAIModel:   strings.TrimSpace(src.get("OPENAI_MODEL")),
			OpenAIBaseURL: getenv("OPENAI_BASE_URL", defaultOpenAIBaseURL),
			OpenAITimeout: getdur("OPENAI_TIMEOUT", defaultOpenAITimeout),
			Anthropic:     loadAnthropic(src, getenv, getdur),
		},
		Dictionary: DictionaryConfig{File: strings.TrimSpace(src.get("FLH_DICTIONARY_FILE"))},
		Writing: WritingConfig{
			Provider:      WritingProvider(getenv("WRITING_PROVIDER", string(WritingDisabled))),
			OpenAIAPIKey:  src.get("OPENAI_API_KEY"),
			OpenAIModel:   strings.TrimSpace(src.get("OPENAI_MODEL")),
			OpenAIBaseURL: getenv("OPENAI_BASE_URL", defaultOpenAIBaseURL),
			OpenAITimeout: getdur("OPENAI_TIMEOUT", defaultOpenAITimeout),
			Anthropic:     loadAnthropic(src, getenv, getdur),
		},
		Speaking: SpeakingConfig{
			Feedback:             SpeakingProvider(getenv("SPEAKING_PROVIDER", string(SpeakingDisabled))),
			Transcription:        SpeakingProvider(getenv("SPEAKING_TRANSCRIPTION_PROVIDER", string(SpeakingDisabled))),
			TranscriptionModel:   strings.TrimSpace(src.get("SPEAKING_TRANSCRIPTION_MODEL")),
			TranscriptionBaseURL: strings.TrimSpace(src.get("SPEAKING_TRANSCRIPTION_BASE_URL")),
			TranscriptionTimeout: getdur("SPEAKING_TRANSCRIPTION_TIMEOUT", defaultSpeakingTranscriptionTimeout),
			OpenAIAPIKey:         src.get("OPENAI_API_KEY"),
			OpenAIModel:          strings.TrimSpace(src.get("OPENAI_MODEL")),
			OpenAIBaseURL:        getenv("OPENAI_BASE_URL", defaultOpenAIBaseURL),
			OpenAITimeout:        getdur("OPENAI_TIMEOUT", defaultOpenAITimeout),
			Anthropic:            loadAnthropic(src, getenv, getdur),
		},
		Embedding: EmbeddingConfig{
			Provider: EmbeddingProvider(getenv("EMBEDDING_PROVIDER", string(EmbeddingDisabled))),
			APIKey:   src.get("EMBEDDING_API_KEY"),
			Model:    strings.TrimSpace(src.get("EMBEDDING_MODEL")),
			BaseURL:  strings.TrimSpace(src.get("EMBEDDING_BASE_URL")),
			Timeout:  getdur("EMBEDDING_TIMEOUT", defaultEmbeddingTimeout),
		},
	}

	semantic, err := loadSemantic(src, getenv, getdur)
	if err != nil {
		return Config{}, err
	}
	cfg.Semantic = semantic

	boundary, err := loadHTTPBoundary(src)
	if err != nil {
		return Config{}, err
	}
	cfg.HTTPBoundary = boundary
	if err := cfg.AI.validate(); err != nil {
		return Config{}, err
	}
	if err := cfg.Extractor.validate(); err != nil {
		return Config{}, err
	}
	if err := cfg.Suggestion.validate(); err != nil {
		return Config{}, err
	}
	if err := cfg.Listening.validate(); err != nil {
		return Config{}, err
	}
	if err := cfg.Reading.validate(); err != nil {
		return Config{}, err
	}
	if err := cfg.Writing.validate(); err != nil {
		return Config{}, err
	}
	if err := cfg.Speaking.validate(); err != nil {
		return Config{}, err
	}
	daily, err := loadListeningDaily(src, getenv, getdur, cfg.Listening.Provider)
	if err != nil {
		return Config{}, err
	}
	cfg.ListeningDaily = daily
	if err := cfg.Embedding.validate(); err != nil {
		return Config{}, err
	}
	if cfg.Semantic.Mode == SemanticQdrant && cfg.Embedding.Provider != EmbeddingHTTP {
		return Config{}, fmt.Errorf("SEMANTIC_SEARCH=qdrant requires EMBEDDING_PROVIDER=http")
	}
	return cfg, nil
}

// listenAddr returns ":"+port when host is empty, preserving the default
// all-interfaces listener. A non-empty host must be an IP literal (for example
// 127.0.0.1 or ::1), so the bound interface never depends on name resolution.
func listenAddr(host, port string) (string, error) {
	host = strings.TrimSpace(host)
	if host == "" {
		return ":" + port, nil
	}
	if net.ParseIP(host) == nil {
		return "", fmt.Errorf("LISTEN_HOST must be an IP address such as 127.0.0.1 or ::1")
	}
	return net.JoinHostPort(host, port), nil
}

// validate checks provider selection and required OpenAI settings. Error
// messages never include the API key value.
func (c *AIConfig) validate() error {
	switch c.Provider {
	case ProviderRuleBased:
		return nil
	case ProviderOpenAI:
		if strings.TrimSpace(c.OpenAIAPIKey) == "" {
			return fmt.Errorf("AI_PROVIDER=openai requires OPENAI_API_KEY to be set")
		}
		if c.OpenAIModel == "" {
			return fmt.Errorf("AI_PROVIDER=openai requires OPENAI_MODEL to be set")
		}
		if strings.TrimSpace(c.OpenAIBaseURL) == "" {
			return fmt.Errorf("OPENAI_BASE_URL must not be empty")
		}
		return nil
	case ProviderAnthropic:
		return c.Anthropic.validate("AI_PROVIDER=anthropic")
	case "disabled":
		// Unlike the other provider switches, analysis has no off state: the
		// rule-based analyzer is the local, no-cost default and calls nothing.
		return fmt.Errorf("AI_PROVIDER has no disabled mode; use rule-based (the local, no-cost default that calls no service), openai or anthropic")
	default:
		return fmt.Errorf("unknown AI_PROVIDER %q (supported: rule-based, openai, anthropic)", string(c.Provider))
	}
}

// loadAnthropic reads the ANTHROPIC_* settings. Empty values behave as unset.
func loadAnthropic(src source, getenv func(string, string) string, getdur func(string, time.Duration) time.Duration) AnthropicConfig {
	return AnthropicConfig{
		APIKey:      src.get("ANTHROPIC_API_KEY"),
		Model:       strings.TrimSpace(src.get("ANTHROPIC_MODEL")),
		BaseURL:     strings.TrimSpace(getenv("ANTHROPIC_BASE_URL", defaultAnthropicBaseURL)),
		WorkspaceID: strings.TrimSpace(src.get("ANTHROPIC_WORKSPACE_ID")),
		Effort:      strings.TrimSpace(src.get("ANTHROPIC_EFFORT")),
		Timeout:     getdur("ANTHROPIC_TIMEOUT", defaultAnthropicTimeout),
	}
}

// validate checks the settings one selection needs. who names that selection
// (for example "EXTRACTOR_PROVIDER=anthropic"). Messages never include the key
// or workspace values.
func (c *AnthropicConfig) validate(who string) error {
	if strings.TrimSpace(c.APIKey) == "" {
		return fmt.Errorf("%s requires ANTHROPIC_API_KEY to be set", who)
	}
	if strings.ContainsFunc(c.APIKey, func(r rune) bool { return r < 0x21 || r == 0x7f }) {
		return fmt.Errorf("ANTHROPIC_API_KEY must not contain spaces or control characters")
	}
	if c.Model == "" {
		return fmt.Errorf("%s requires ANTHROPIC_MODEL to be set", who)
	}
	u, err := url.Parse(c.BaseURL)
	if c.BaseURL == "" || err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return fmt.Errorf("ANTHROPIC_BASE_URL must be an absolute http(s) URL")
	}
	if strings.ContainsFunc(c.WorkspaceID, func(r rune) bool { return r < 0x21 || r == 0x7f }) {
		return fmt.Errorf("ANTHROPIC_WORKSPACE_ID must not contain spaces or control characters")
	}
	if c.Effort != "" {
		ok := false
		for _, e := range anthropicEfforts {
			ok = ok || c.Effort == e
		}
		if !ok {
			return fmt.Errorf("ANTHROPIC_EFFORT must be one of %s", strings.Join(anthropicEfforts, ", "))
		}
	}
	return nil
}

// validate checks extractor selection and required OpenAI settings. It is
// independent of the analyzer configuration, so EXTRACTOR_PROVIDER=openai is
// valid regardless of AI_PROVIDER. Error messages never include the API key
// value. The default (disabled) requires nothing: the server runs normally and
// the extraction endpoints report the feature as unavailable.
func (c *ExtractorConfig) validate() error {
	switch c.Contract {
	case "", ExtractorContractV2, ExtractorContractV3:
	default:
		return fmt.Errorf("unknown EXTRACTOR_CONTRACT %q (supported: %s, %s)", c.Contract, ExtractorContractV2, ExtractorContractV3)
	}
	switch c.Provider {
	case ExtractorDisabled:
		return nil
	case ExtractorOpenAI:
		if strings.TrimSpace(c.OpenAIAPIKey) == "" {
			return fmt.Errorf("EXTRACTOR_PROVIDER=openai requires OPENAI_API_KEY to be set")
		}
		if c.OpenAIModel == "" {
			return fmt.Errorf("EXTRACTOR_PROVIDER=openai requires OPENAI_MODEL to be set")
		}
		if strings.TrimSpace(c.OpenAIBaseURL) == "" {
			return fmt.Errorf("OPENAI_BASE_URL must not be empty")
		}
		return nil
	case ExtractorAnthropic:
		return c.Anthropic.validate("EXTRACTOR_PROVIDER=anthropic")
	default:
		return fmt.Errorf("unknown EXTRACTOR_PROVIDER %q (supported: disabled, openai, anthropic)", string(c.Provider))
	}
}

// validate checks semantic-retrieval provider selection independently. The
// default requires no model, endpoint, key, GPU, or external service.
// loadSemantic reads and validates the semantic index settings. With the
// default SEMANTIC_SEARCH=disabled no other semantic variable is required.
func loadSemantic(src source, getenv func(string, string) string, getdur func(string, time.Duration) time.Duration) (SemanticConfig, error) {
	c := SemanticConfig{
		Mode:             SemanticMode(getenv("SEMANTIC_SEARCH", string(SemanticDisabled))),
		QdrantURL:        strings.TrimSpace(src.get("QDRANT_URL")),
		QdrantAPIKey:     src.get("QDRANT_API_KEY"),
		QdrantTimeout:    getdur("QDRANT_TIMEOUT", defaultQdrantTimeout),
		CollectionPrefix: getenv("QDRANT_COLLECTION_PREFIX", defaultCollectionPrefix),
		ModelID:          strings.TrimSpace(src.get("EMBEDDING_MODEL_ID")),
		BatchSize:        defaultSemanticBatch,
	}
	switch c.Mode {
	case SemanticDisabled:
		return c, nil
	case SemanticQdrant:
	default:
		return c, fmt.Errorf("unknown SEMANTIC_SEARCH %q (supported: disabled, qdrant)", string(c.Mode))
	}
	u, err := url.Parse(c.QdrantURL)
	if c.QdrantURL == "" || err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return c, fmt.Errorf("SEMANTIC_SEARCH=qdrant requires QDRANT_URL to be an absolute http(s) URL")
	}
	if !validCollectionPrefix(c.CollectionPrefix) {
		return c, fmt.Errorf("QDRANT_COLLECTION_PREFIX must be 1-48 letters, digits, '_' or '-'")
	}
	if c.ModelID == "" || len(c.ModelID) > maxModelIDBytes || strings.ContainsFunc(c.ModelID, func(r rune) bool { return r < 0x20 || r == 0x7f }) {
		return c, fmt.Errorf("SEMANTIC_SEARCH=qdrant requires EMBEDDING_MODEL_ID (1-%d bytes, no control characters)", maxModelIDBytes)
	}
	dims, err := strconv.Atoi(strings.TrimSpace(src.get("EMBEDDING_DIMENSIONS")))
	if err != nil || dims < 1 || dims > maxSemanticDimensions {
		return c, fmt.Errorf("SEMANTIC_SEARCH=qdrant requires EMBEDDING_DIMENSIONS between 1 and %d", maxSemanticDimensions)
	}
	c.Dimensions = dims
	if v := strings.TrimSpace(src.get("SEMANTIC_BATCH_SIZE")); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > maxSemanticBatch {
			return c, fmt.Errorf("SEMANTIC_BATCH_SIZE must be between 1 and %d", maxSemanticBatch)
		}
		c.BatchSize = n
	}
	return c, nil
}

func validCollectionPrefix(p string) bool {
	if len(p) < 1 || len(p) > 48 {
		return false
	}
	for _, r := range p {
		if !(r == '_' || r == '-' || r >= '0' && r <= '9' || r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z') {
			return false
		}
	}
	return true
}

func (c *EmbeddingConfig) validate() error {
	switch c.Provider {
	case EmbeddingDisabled:
		return nil
	case EmbeddingHTTP:
		if c.Model == "" {
			return fmt.Errorf("EMBEDDING_PROVIDER=http requires EMBEDDING_MODEL to be set")
		}
		if c.BaseURL == "" {
			return fmt.Errorf("EMBEDDING_PROVIDER=http requires EMBEDDING_BASE_URL to be set")
		}
		return nil
	default:
		return fmt.Errorf("unknown EMBEDDING_PROVIDER %q (supported: disabled, http)", string(c.Provider))
	}
}

// validate checks the suggester selection and its required OpenAI settings,
// independently of AI_PROVIDER and EXTRACTOR_PROVIDER. Messages never include
// the key value.
func (c *SuggestionConfig) validate() error {
	switch c.Provider {
	case SuggestionDisabled:
		return nil
	case SuggestionOpenAI:
		if strings.TrimSpace(c.OpenAIAPIKey) == "" {
			return fmt.Errorf("SUGGESTION_PROVIDER=openai requires OPENAI_API_KEY to be set")
		}
		if c.OpenAIModel == "" {
			return fmt.Errorf("SUGGESTION_PROVIDER=openai requires OPENAI_MODEL to be set")
		}
		if strings.TrimSpace(c.OpenAIBaseURL) == "" {
			return fmt.Errorf("OPENAI_BASE_URL must not be empty")
		}
		return nil
	case SuggestionAnthropic:
		return c.Anthropic.validate("SUGGESTION_PROVIDER=anthropic")
	default:
		return fmt.Errorf("unknown SUGGESTION_PROVIDER %q (supported: disabled, openai, anthropic)", string(c.Provider))
	}
}

// validate checks the listening generator selection and its required OpenAI
// settings, independently of every other provider. Messages never include the
// key value.
func (c *ListeningConfig) validate() error {
	switch c.Provider {
	case ListeningDisabled:
		return nil
	case ListeningOpenAI:
		if strings.TrimSpace(c.OpenAIAPIKey) == "" {
			return fmt.Errorf("LISTENING_PROVIDER=openai requires OPENAI_API_KEY to be set")
		}
		if c.OpenAIModel == "" {
			return fmt.Errorf("LISTENING_PROVIDER=openai requires OPENAI_MODEL to be set")
		}
		if strings.TrimSpace(c.OpenAIBaseURL) == "" {
			return fmt.Errorf("OPENAI_BASE_URL must not be empty")
		}
		return nil
	default:
		return fmt.Errorf("unknown LISTENING_PROVIDER %q (supported: disabled, openai)", string(c.Provider))
	}
}
