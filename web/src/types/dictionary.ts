// Local dictionary lookup (GET /dictionary/status, GET /dictionary/lookup; docs/DICTIONARY.md).

export type DictionaryState = "disabled" | "ready" | "error";

export interface DictionaryStatus {
  schema_version: string;
  format: string;
  state: DictionaryState;
  entries: number;
  // A reason fit for the learner when state is "error"; empty otherwise.
  message: string;
  // From the LICENCE.txt next to the dictionary file; empty (or absent from an older server) when unknown.
  source?: string;
  licence?: string;
  licence_url?: string;
}

export interface DictionaryEntry {
  word: string;
  pos: string;
  meanings: string[];
}

export type DictionaryMatch = "" | "exact" | "accent_folded" | "after_elision" | "inflected";

// The local word-form rules that lead from a form to a base word (docs/DICTIONARY.md "Word forms").
export type DictionaryFormRule =
  | "plural"
  | "feminine"
  | "feminine_plural"
  | "verb_er"
  | "verb_ir"
  | "verb_re"
  | "irregular_verb"
  | "irregular_adjective"
  | "elision"
  | "hyphen";

// One base word a form may come from. With match "inflected" these are the answer (every
// one the rules found, none picked); with another match, other words the form may also be.
export interface DictionaryForm {
  lemma: string;
  of: string;
  rules: DictionaryFormRule[];
  entries: DictionaryEntry[];
}

export interface DictionaryLookup {
  schema_version: string;
  word: string;
  normalized: string;
  found: boolean;
  match: DictionaryMatch;
  entries: DictionaryEntry[];
  // Never null from this server; an older server may leave it out.
  forms?: DictionaryForm[];
  // The noun readings were put first: the word came after an article (le, la, les, un, une, des, l').
  noun_first?: boolean;
}
