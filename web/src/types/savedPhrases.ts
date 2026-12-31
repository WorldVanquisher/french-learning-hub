// GET /saved-phrases (saved_phrases_v1): words and phrases the learner saved
// straight from a Reading passage or a Listening transcript. Not Concepts.

export type SavedPhraseSourceKind = "reading" | "listening";

export interface SavedPhrase {
  id: number;
  phrase: string; // as selected
  sentence: string; // the sentence it stood in, as written
  source_kind: SavedPhraseSourceKind;
  source_id: number; // reading passage id / listening transcript id
  source_position: string; // paragraph id (p2) or line number
  // reading lesson id / listening material id (the number My reports shows); null once gone.
  // Optional: a server older than this field leaves it out.
  source_lesson_id?: number | null;
  saved: boolean;
  saved_at: string;
  changed_at: string;
}

export interface SavedPhraseList {
  schema_version: "saved_phrases_v1";
  rule: string;
  saved: number;
  items: SavedPhrase[];
}

export interface SavedPhraseSaveResult {
  item: SavedPhrase;
  changed: boolean; // false: this phrase in this sentence was already saved
}

export interface SavedPhraseRemoveResult {
  id: number;
  saved: boolean;
  changed: boolean;
}
