// Local dictionary lookup (GET /dictionary/status, GET /dictionary/lookup; docs/DICTIONARY.md).

export type DictionaryState = "disabled" | "ready" | "error";

export interface DictionaryStatus {
  schema_version: string;
  format: string;
  state: DictionaryState;
  entries: number;
  // A reason fit for the learner when state is "error"; empty otherwise.
  message: string;
}

export interface DictionaryEntry {
  word: string;
  pos: string;
  meanings: string[];
}

export type DictionaryMatch = "" | "exact" | "accent_folded" | "after_elision";

export interface DictionaryLookup {
  schema_version: string;
  word: string;
  normalized: string;
  found: boolean;
  match: DictionaryMatch;
  entries: DictionaryEntry[];
}
