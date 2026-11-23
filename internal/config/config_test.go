package config

import (
	"strings"
	"testing"
	"time"
)

// clearAIEnv sets all provider-related environment variables to empty for the test,
// so results do not depend on the host environment. t.Setenv restores them
// automatically at the end of the test.
func clearAIEnv(t *testing.T) {
	t.Helper()
	for _, k := range []string{
		"AI_PROVIDER", "SUGGESTION_PROVIDER", "LISTENING_PROVIDER", "READING_PROVIDER", "WRITING_PROVIDER", "SPEAKING_PROVIDER", "SPEAKING_TRANSCRIPTION_PROVIDER", "SPEAKING_TRANSCRIPTION_MODEL", "SPEAKING_TRANSCRIPTION_BASE_URL", "SPEAKING_TRANSCRIPTION_TIMEOUT", "OPENAI_API_KEY", "OPENAI_MODEL",
		"OPENAI_BASE_URL", "OPENAI_TIMEOUT", "EXTRACTOR_PROVIDER",
		"ANTHROPIC_API_KEY", "ANTHROPIC_MODEL", "ANTHROPIC_BASE_URL", "ANTHROPIC_TIMEOUT", "ANTHROPIC_WORKSPACE_ID", "ANTHROPIC_EFFORT",
		"EMBEDDING_PROVIDER", "EMBEDDING_API_KEY", "EMBEDDING_MODEL",
		"EMBEDDING_BASE_URL", "EMBEDDING_TIMEOUT",
		"SEMANTIC_SEARCH", "QDRANT_URL", "QDRANT_API_KEY", "QDRANT_TIMEOUT", "QDRANT_COLLECTION_PREFIX",
		"EMBEDDING_MODEL_ID", "EMBEDDING_DIMENSIONS", "SEMANTIC_BATCH_SIZE",
		"LISTENING_PLAYLIST_SOURCE", "LISTENING_PLAYLIST_ID", "YOUTUBE_API_KEY", "YOUTUBE_API_BASE_URL",
		"YOUTUBE_TIMEOUT", "LISTENING_PLAYLIST_MAX_ITEMS", "LISTENING_AUTO_PREPARE", "LISTENING_TIMEZONE",
		"LISTENING_NOTIFY", "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "TELEGRAM_API_BASE_URL", "TELEGRAM_TIMEOUT",
	} {
		t.Setenv(k, "")
	}
}

func TestLoad_DefaultProviderIsRuleBased(t *testing.T) {
	clearAIEnv(t)

	cfg, err := Load()
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if cfg.AI.Provider != ProviderRuleBased {
		t.Fatalf("default provider = %q, want %q", cfg.AI.Provider, ProviderRuleBased)
	}
	if cfg.Embedding.Provider != EmbeddingDisabled {
		t.Fatalf("default embedding provider = %q, want %q", cfg.Embedding.Provider, EmbeddingDisabled)
	}
}

func TestLoad_OpenAIConfigLoads(t *testing.T) {
	clearAIEnv(t)
	t.Setenv("AI_PROVIDER", "openai")
	t.Setenv("OPENAI_API_KEY", "sk-test-secret")
	t.Setenv("OPENAI_MODEL", "gpt-test")
	t.Setenv("OPENAI_BASE_URL", "https://gateway.example/v1")
	t.Setenv("OPENAI_TIMEOUT", "5")

	cfg, err := Load()
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if cfg.AI.Provider != ProviderOpenAI {
		t.Fatalf("provider = %q, want openai", cfg.AI.Provider)
	}
	if cfg.AI.OpenAIAPIKey != "sk-test-secret" {
		t.Fatalf("api key not loaded")
	}
	if cfg.AI.OpenAIModel != "gpt-test" {
		t.Fatalf("model = %q, want gpt-test", cfg.AI.OpenAIModel)
	}
	if cfg.AI.OpenAIBaseURL != "https://gateway.example/v1" {
		t.Fatalf("base url = %q", cfg.AI.OpenAIBaseURL)
	}
	if cfg.AI.OpenAITimeout != 5*time.Second {
		t.Fatalf("timeout = %v, want 5s", cfg.AI.OpenAITimeout)
	}
}

func TestLoad_OpenAIDefaultsBaseURLAndTimeout(t *testing.T) {
	clearAIEnv(t)
	t.Setenv("AI_PROVIDER", "openai")
	t.Setenv("OPENAI_API_KEY", "sk-test")
	t.Setenv("OPENAI_MODEL", "gpt-test")

	cfg, err := Load()
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if cfg.AI.OpenAIBaseURL != defaultOpenAIBaseURL {
		t.Fatalf("base url = %q, want default %q", cfg.AI.OpenAIBaseURL, defaultOpenAIBaseURL)
	}
	if cfg.AI.OpenAITimeout != defaultOpenAITimeout {
		t.Fatalf("timeout = %v, want default %v", cfg.AI.OpenAITimeout, defaultOpenAITimeout)
	}
	// The provider timeout must stay below the default HTTP write timeout so a
	// provider request cannot normally outlive the response deadline.
	if cfg.AI.OpenAITimeout >= cfg.WriteTimeout {
		t.Fatalf("provider timeout %v must be < HTTP write timeout %v", cfg.AI.OpenAITimeout, cfg.WriteTimeout)
	}
}

func TestLoad_OpenAIWithoutAPIKeyFails(t *testing.T) {
	clearAIEnv(t)
	t.Setenv("AI_PROVIDER", "openai")
	t.Setenv("OPENAI_MODEL", "gpt-test")

	_, err := Load()
	if err == nil {
		t.Fatal("expected error when OPENAI_API_KEY is missing")
	}
	if !strings.Contains(err.Error(), "OPENAI_API_KEY") {
		t.Fatalf("error should mention OPENAI_API_KEY, got %q", err.Error())
	}
}

func TestLoad_OpenAIWithoutModelFails(t *testing.T) {
	clearAIEnv(t)
	t.Setenv("AI_PROVIDER", "openai")
	t.Setenv("OPENAI_API_KEY", "sk-test")

	_, err := Load()
	if err == nil {
		t.Fatal("expected error when OPENAI_MODEL is missing")
	}
	if !strings.Contains(err.Error(), "OPENAI_MODEL") {
		t.Fatalf("error should mention OPENAI_MODEL, got %q", err.Error())
	}
}

func TestLoad_UnknownProviderFails(t *testing.T) {
	clearAIEnv(t)
	t.Setenv("AI_PROVIDER", "banana")

	_, err := Load()
	if err == nil {
		t.Fatal("expected error for unknown provider")
	}
	if !strings.Contains(err.Error(), "banana") {
		t.Fatalf("error should name the unknown provider, got %q", err.Error())
	}
}

// TestLoad_ErrorDoesNotLeakAPIKey ensures the API key value never appears in a
// formatted validation error, even when other required settings are missing.
func TestLoad_ErrorDoesNotLeakAPIKey(t *testing.T) {
	clearAIEnv(t)
	const secret = "sk-super-secret-value"
	t.Setenv("AI_PROVIDER", "openai")
	t.Setenv("OPENAI_API_KEY", secret)
	// Model missing -> validation fails.

	_, err := Load()
	if err == nil {
		t.Fatal("expected validation error")
	}
	if strings.Contains(err.Error(), secret) {
		t.Fatalf("error message leaked the API key: %q", err.Error())
	}
}

func TestLoad_HTTPEmbeddingConfigLoadsIndependently(t *testing.T) {
	clearAIEnv(t)
	t.Setenv("EMBEDDING_PROVIDER", "http")
	t.Setenv("EMBEDDING_API_KEY", "embedding-test-secret")
	t.Setenv("EMBEDDING_MODEL", "multilingual-test")
	t.Setenv("EMBEDDING_BASE_URL", "https://embeddings.example/v1")
	t.Setenv("EMBEDDING_TIMEOUT", "6")

	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.AI.Provider != ProviderRuleBased || cfg.Extractor.Provider != ExtractorDisabled {
		t.Fatalf("embedding selection changed other providers: AI=%q extractor=%q", cfg.AI.Provider, cfg.Extractor.Provider)
	}
	if cfg.Embedding.Provider != EmbeddingHTTP || cfg.Embedding.APIKey != "embedding-test-secret" || cfg.Embedding.Model != "multilingual-test" || cfg.Embedding.BaseURL != "https://embeddings.example/v1" || cfg.Embedding.Timeout != 6*time.Second {
		t.Fatalf("embedding config = %+v", cfg.Embedding)
	}
}

func TestLoad_HTTPEmbeddingAllowsNoAPIKey(t *testing.T) {
	clearAIEnv(t)
	t.Setenv("EMBEDDING_PROVIDER", "http")
	t.Setenv("EMBEDDING_MODEL", "local-model")
	t.Setenv("EMBEDDING_BASE_URL", "http://embedding-workstation:8080/v1")

	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.Embedding.APIKey != "" || cfg.Embedding.Timeout != defaultEmbeddingTimeout {
		t.Fatalf("embedding config = %+v", cfg.Embedding)
	}
}

func TestLoad_HTTPEmbeddingRequiresModelAndBaseURL(t *testing.T) {
	for _, tc := range []struct {
		name    string
		model   string
		baseURL string
		want    string
	}{
		{name: "missing model", baseURL: "https://embeddings.example/v1", want: "EMBEDDING_MODEL"},
		{name: "missing base URL", model: "multilingual-test", want: "EMBEDDING_BASE_URL"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			clearAIEnv(t)
			t.Setenv("EMBEDDING_PROVIDER", "http")
			t.Setenv("EMBEDDING_MODEL", tc.model)
			t.Setenv("EMBEDDING_BASE_URL", tc.baseURL)
			_, err := Load()
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("error = %v, want mention of %s", err, tc.want)
			}
		})
	}
}

func TestLoad_UnknownEmbeddingProviderFailsWithoutSecretLeak(t *testing.T) {
	clearAIEnv(t)
	const secret = "embedding-super-secret"
	t.Setenv("EMBEDDING_PROVIDER", "mystery")
	t.Setenv("EMBEDDING_API_KEY", secret)

	_, err := Load()
	if err == nil || !strings.Contains(err.Error(), "mystery") {
		t.Fatalf("error = %v", err)
	}
	if strings.Contains(err.Error(), secret) {
		t.Fatalf("error leaked embedding API key: %q", err.Error())
	}
}

func TestLoad_ListenHostDefaultsToAllInterfaces(t *testing.T) {
	clearAIEnv(t)
	t.Setenv("PORT", "18080")
	t.Setenv("LISTEN_HOST", "")

	cfg, err := Load()
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if cfg.Addr != ":18080" {
		t.Fatalf("addr = %q, want :18080 (unchanged default)", cfg.Addr)
	}
}

func TestLoad_ListenHostBindsExplicitIP(t *testing.T) {
	for host, want := range map[string]string{
		"127.0.0.1":   "127.0.0.1:18080",
		" 127.0.0.1 ": "127.0.0.1:18080",
		"::1":         "[::1]:18080",
		"0.0.0.0":     "0.0.0.0:18080",
	} {
		clearAIEnv(t)
		t.Setenv("PORT", "18080")
		t.Setenv("LISTEN_HOST", host)
		cfg, err := Load()
		if err != nil {
			t.Fatalf("LISTEN_HOST=%q: unexpected error: %v", host, err)
		}
		if cfg.Addr != want {
			t.Fatalf("LISTEN_HOST=%q: addr = %q, want %q", host, cfg.Addr, want)
		}
	}
}

func TestLoad_ListenHostRejectsNonIP(t *testing.T) {
	for _, host := range []string{"localhost", "example.com", "127.0.0.1:80", "[::1]", "256.0.0.1"} {
		clearAIEnv(t)
		t.Setenv("LISTEN_HOST", host)
		if _, err := Load(); err == nil || !strings.Contains(err.Error(), "LISTEN_HOST") {
			t.Fatalf("LISTEN_HOST=%q: err = %v, want LISTEN_HOST error", host, err)
		}
	}
}

func setSemanticEnv(t *testing.T) {
	t.Helper()
	clearAIEnv(t)
	t.Setenv("EMBEDDING_PROVIDER", "http")
	t.Setenv("EMBEDDING_MODEL", "m")
	t.Setenv("EMBEDDING_BASE_URL", "http://127.0.0.1:9/v1")
	t.Setenv("SEMANTIC_SEARCH", "qdrant")
	t.Setenv("QDRANT_URL", "http://127.0.0.1:6333")
	t.Setenv("EMBEDDING_MODEL_ID", "org/model@2026-01")
	t.Setenv("EMBEDDING_DIMENSIONS", "384")
}

func TestLoad_SemanticDefaultsToDisabled(t *testing.T) {
	clearAIEnv(t)
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Semantic.Mode != SemanticDisabled {
		t.Fatalf("mode = %q", cfg.Semantic.Mode)
	}
}

func TestLoad_SemanticQdrantLoads(t *testing.T) {
	setSemanticEnv(t)
	t.Setenv("QDRANT_API_KEY", "qdrant-secret")
	t.Setenv("SEMANTIC_BATCH_SIZE", "16")
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	s := cfg.Semantic
	if s.Mode != SemanticQdrant || s.QdrantURL != "http://127.0.0.1:6333" || s.ModelID != "org/model@2026-01" ||
		s.Dimensions != 384 || s.BatchSize != 16 || s.CollectionPrefix != "flh_concepts" || s.QdrantTimeout != 5*time.Second || s.QdrantAPIKey != "qdrant-secret" {
		t.Fatalf("semantic = %+v", s)
	}
}

func TestLoad_SemanticRejectsIncompleteOrUnsafeConfig(t *testing.T) {
	cases := map[string]map[string]string{
		"unknown mode":        {"SEMANTIC_SEARCH": "faiss"},
		"missing url":         {"QDRANT_URL": ""},
		"relative url":        {"QDRANT_URL": "qdrant:6333"},
		"missing model id":    {"EMBEDDING_MODEL_ID": ""},
		"control in model id": {"EMBEDDING_MODEL_ID": "a\nb"},
		"missing dimensions":  {"EMBEDDING_DIMENSIONS": ""},
		"zero dimensions":     {"EMBEDDING_DIMENSIONS": "0"},
		"huge dimensions":     {"EMBEDDING_DIMENSIONS": "9000"},
		"bad prefix":          {"QDRANT_COLLECTION_PREFIX": "a/b"},
		"bad batch":           {"SEMANTIC_BATCH_SIZE": "1000"},
		"provider disabled":   {"EMBEDDING_PROVIDER": "disabled"},
	}
	for name, env := range cases {
		t.Run(name, func(t *testing.T) {
			setSemanticEnv(t)
			for k, v := range env {
				t.Setenv(k, strings.ReplaceAll(v, "\\n", "\n"))
			}
			_, err := Load()
			if err == nil {
				t.Fatal("expected a configuration error")
			}
			if strings.Contains(err.Error(), "qdrant-secret") {
				t.Fatal("error leaked a secret")
			}
		})
	}
}
