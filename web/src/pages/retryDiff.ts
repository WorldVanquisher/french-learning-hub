// What a Mistake Notebook retry card compares after Reveal: the typed answer
// against the revealed reference, word by word, with the dictation comparison.
// Pure functions: nothing here is sent, stored or scored.

import type { NotebookItem } from "../types/notebook";
import { compareDictation, type WordDiff } from "./dictation/diagnose";

export type RetryDiff =
  // Nothing to compare: no word typed, or a reference without a word.
  | { status: "none" }
  | { status: "same" }
  // Only the words that differ: expected is the reference's side.
  | { status: "differs"; differences: WordDiff[] };

const hasWord = (text: string) => /[\p{L}\p{N}]/u.test(text);

export function retryDiff(reference: string, typed: string): RetryDiff {
  if (!hasWord(reference) || !hasWord(typed)) return { status: "none" };
  const differences = compareDictation(reference, typed).filter((d) => d.category !== null);
  return differences.length === 0 ? { status: "same" } : { status: "differs", differences };
}

// Only a reference stored as authored is called a reference answer; a generated
// one, or one of unknown origin, is a suggestion.
export const diffSide = (origin: NotebookItem["reference_origin"]): "authored" | "suggestion" => (origin === "authored" ? "authored" : "suggestion");
