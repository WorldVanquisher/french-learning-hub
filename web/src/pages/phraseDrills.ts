// Saved phrases in practice (pure): the cloze/dictation candidates and the Anki rows
// built from the list the page has already read. Nothing here sends or stores anything.
import { phraseKey } from "./reading/phraseSelection";
import type { AnkiRow } from "./anki";
import type { ClozeCandidate } from "./cloze";
import type { SavedPhrase } from "../types/savedPhrases";

// Candidates for buildRound / buildDictationRound: the phrase and the sentence it was
// saved in. The cloze finds the phrase as written (accents and apostrophe marks are
// compared the way makeCloze does); a sentence without it is skipped, not guessed.
export function phraseCandidates(items: readonly SavedPhrase[]): ClozeCandidate[] {
  return items.map((p) => ({ key: `phrase-${p.id}`, group: phraseKey(p.phrase), terms: [p.phrase], sentence: p.sentence }));
}

export type SourceLabel = (p: SavedPhrase) => string;

// One Anki note per phrase (its key): the phrase in front; every sentence it was saved
// in, and where each came from, behind. The same phrase from two sentences is one note.
export function ankiPhraseRows(items: readonly SavedPhrase[], example: string, source: SourceLabel): AnkiRow[] {
  const byKey = new Map<string, { front: string; back: string[] }>();
  for (const p of [...items].sort((a, b) => a.id - b.id)) {
    const key = phraseKey(p.phrase);
    const row = byKey.get(key) ?? { front: p.phrase, back: [] };
    row.back.push(`${example}: ${p.sentence}`, source(p));
    byKey.set(key, row);
  }
  return [...byKey.values()];
}
