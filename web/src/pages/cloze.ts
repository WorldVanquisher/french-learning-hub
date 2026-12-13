// Cloze practice (pure): blank a saved word out of one of its saved example
// sentences, and describe a typed answer against the removed word. Nothing here
// is sent, stored or scored; the description is a comparison with the original
// wording, never a verdict (another wording can be right).
import { compareDictation } from "./dictation/diagnose";

export const MAX_CLOZE_QUESTIONS = 10;

export interface ClozeParts {
  before: string;
  answer: string; // the word as the sentence spells it
  after: string;
}

// fold: lower case, no accents, ligatures as two letters. The word and the
// sentence are folded the same way, so they are compared on letters alone.
const fold = (ch: string): string =>
  ch
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase("fr")
    .replace(/œ/g, "oe")
    .replace(/æ/g, "ae")
    .replace(/[’‘ʼ′´`]/g, "'");

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// makeCloze blanks the first whole-word occurrence of `term` in `sentence`, or
// returns null when it is not there: an inflected form is never guessed. A word
// is whole when no letter, digit or hyphen touches it (an apostrophe does not).
export function makeCloze(sentence: string, term: string): ClozeParts | null {
  const words = term.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  const foldedTerm = words.map((w) => [...w.normalize("NFC")].map(fold).join(""));
  if (!foldedTerm.some((w) => /[\p{L}\p{N}]/u.test(w))) return null;
  const chars = [...sentence.normalize("NFC")];
  let folded = "";
  const origin: number[] = []; // folded index -> index in chars
  chars.forEach((ch, i) => {
    for (const f of fold(ch)) {
      for (let k = 0; k < f.length; k++) origin.push(i);
      folded += f;
    }
  });
  const re = new RegExp(`(?<![\\p{L}\\p{N}-])${foldedTerm.map(escape).join("\\s+")}(?![\\p{L}\\p{N}-])`, "u");
  const m = re.exec(folded);
  if (!m) return null;
  const start = origin[m.index];
  const end = origin[m.index + m[0].length - 1] + 1;
  return {
    before: chars.slice(0, start).join(""),
    answer: chars.slice(start, end).join(""),
    after: chars.slice(end).join(""),
  };
}

export interface ClozeCandidate {
  key: string;
  terms: string[]; // spellings to look for, in order; the first found is used
  sentence: string | null;
}
export interface ClozeQuestion extends ClozeParts {
  key: string;
}
export interface ClozeRound {
  questions: ClozeQuestion[];
  skipped: number; // no sentence, or the word is not in it
  leftOut: number; // usable, but beyond the ten of one round
}

export function buildRound(candidates: ClozeCandidate[]): ClozeRound {
  const questions: ClozeQuestion[] = [];
  let skipped = 0;
  let leftOut = 0;
  for (const c of candidates) {
    let parts: ClozeParts | null = null;
    if (c.sentence)
      for (const term of c.terms) {
        parts = makeCloze(c.sentence, term);
        if (parts) break;
      }
    if (!parts) skipped++;
    else if (questions.length < MAX_CLOZE_QUESTIONS) questions.push({ key: c.key, ...parts });
    else leftOut++;
  }
  return { questions, skipped, leftOut };
}

export type ClozeAnswer = "same" | "accentOrCase" | "different";

// describeAnswer: the same letters as the original, differing only in accents
// or capitals, or different. It reuses the dictation comparison (capitals and
// punctuation are not compared there; accents are a category of their own).
export function describeAnswer(answer: string, typed: string): ClozeAnswer {
  const a = answer.normalize("NFC");
  const t = typed.trim().normalize("NFC");
  if (a === t) return "same";
  const diffs = compareDictation(a, t);
  const near = diffs.every((d) => d.category === null || d.category === "accent");
  // Punctuation inside the word (an apostrophe) is part of what was typed.
  const sameMarks = [...a].filter((c) => /['’-]/.test(c)).length === [...t].filter((c) => /['’-]/.test(c)).length;
  return t !== "" && near && sameMarks ? "accentOrCase" : "different";
}
