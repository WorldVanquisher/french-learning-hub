package config

import "testing"

func TestLoad_DictionaryIsOffByDefault(t *testing.T) {
	clearAIEnv(t)
	t.Setenv("FLH_DICTIONARY_FILE", "")
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Dictionary.File != "" {
		t.Fatalf("default dictionary file = %q", cfg.Dictionary.File)
	}
}

func TestLoad_DictionaryFileFromEnvironment(t *testing.T) {
	clearAIEnv(t)
	t.Setenv("FLH_DICTIONARY_FILE", "  /somewhere/outside/dict.jsonl \n")
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Dictionary.File != "/somewhere/outside/dict.jsonl" {
		t.Fatalf("dictionary file = %q", cfg.Dictionary.File)
	}
}
