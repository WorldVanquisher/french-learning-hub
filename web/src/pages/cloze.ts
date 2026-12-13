// Cloze practice (pure): blank a saved word out of one of its saved example
// sentences, and describe a typed answer against the removed word. Nothing here
// is sent, stored or scored; the description is a comparison with the original
// wording, never a verdict (another wording can be right).

export const MAX_CLOZE_QUESTIONS = 10;

export interface ClozeParts {
  before: string;
  answer: string; // the word as the sentence spells it
  after: string;
}

// Every mark a learner or a phone keyboard may use for the apostrophe.
const APOSTROPHES = /[’‘ʼ′´`]/g;

// fold: lower case, no accents, ligatures as two letters. The word and the
// sentence are folded the same way, so they are compared on letters alone.
const fold = (ch: string): string =>
  ch
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase("fr")
    .replace(/œ/g, "oe")
    .replace(/æ/g, "ae")
    .replace(APOSTROPHES, "'");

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
  group?: string; // the saved word it belongs to; defaults to its own key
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
  const usable: { group: string; question: ClozeQuestion }[] = [];
  let skipped = 0;
  for (const c of candidates) {
    let parts: ClozeParts | null = null;
    if (c.sentence)
      for (const term of c.terms) {
        parts = makeCloze(c.sentence, term);
        if (parts) break;
      }
    if (!parts) skipped++;
    else usable.push({ group: c.group ?? c.key, question: { key: c.key, ...parts } });
  }
  const turn = takeTurns(usable);
  return { questions: turn.picked.map((u) => u.question), skipped, leftOut: turn.leftOut };
}

// takeTurns: at most ten of the usable items. Beyond ten, the saved words take
// turns (in list order, one sentence each per turn) so the first words of the
// list cannot fill the round. Fixed order, no randomness. The cloze round and
// the dictation round both pick through this one function.
export function takeTurns<T extends { group: string }>(usable: T[]): { picked: T[]; leftOut: number } {
  if (usable.length <= MAX_CLOZE_QUESTIONS) return { picked: usable, leftOut: 0 };
  const byGroup = new Map<string, T[]>();
  for (const u of usable) byGroup.set(u.group, [...(byGroup.get(u.group) ?? []), u]);
  const queues = [...byGroup.values()];
  const picked: T[] = [];
  for (let i = 0; picked.length < MAX_CLOZE_QUESTIONS; i++)
    for (const q of queues) if (i < q.length && picked.length < MAX_CLOZE_QUESTIONS) picked.push(q[i]);
  return { picked, leftOut: usable.length - picked.length };
}

export interface DictationSentence {
  key: string;
  text: string;
}
export interface DictationRound {
  sentences: DictationSentence[];
  skipped: number; // no sentence saved
  leftOut: number; // usable, but beyond the ten of one round
}

// buildDictationRound: the saved sentences themselves (the word need not be
// found in them). An empty sentence is skipped, and so is a sentence already
// taken from another saved word's examples.
export function buildDictationRound(candidates: ClozeCandidate[]): DictationRound {
  const usable: { group: string; sentence: DictationSentence }[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const c of candidates) {
    const text = c.sentence?.trim() ?? "";
    if (!text) skipped++;
    else if (!seen.has(text)) {
      seen.add(text);
      usable.push({ group: c.group ?? c.key, sentence: { key: c.key, text } });
    }
  }
  const turn = takeTurns(usable);
  return { sentences: turn.picked.map((u) => u.sentence), skipped, leftOut: turn.leftOut };
}

export type ClozeAnswer = "same" | "accentOrCase" | "different";

// describeAnswer: the same letters as the original, differing only in accents
// or capitals, or different. Compared letter by letter here (not through the
// dictation word comparison, which ignores punctuation and ranks pairs such as
// ou / où as homophones rather than as an accent): anything typed beyond the
// word, a space inside it or a dropped apostrophe makes it different.
const letters = (s: string): string => [...s.normalize("NFC")].map(fold).join("");
// A saved phrase may hold runs of spaces or line breaks; one space stands for any run.
const oneSpaces = (s: string): string => s.replace(/\s+/g, " ");

export function describeAnswer(answer: string, typed: string): ClozeAnswer {
  const a = oneSpaces(answer.normalize("NFC")).trim();
  const t = oneSpaces(typed.trim().normalize("NFC"));
  // The kind of apostrophe is not a difference in accents or capitals (a keyboard types ', a phone ’).
  if (a === t || a.replace(APOSTROPHES, "'") === t.replace(APOSTROPHES, "'")) return "same";
  return t !== "" && letters(a) === letters(t) ? "accentOrCase" : "different";
}
