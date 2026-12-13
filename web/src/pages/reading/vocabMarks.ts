// Marks the learner's saved words in a passage (display only: nothing is stored,
// the text is never changed). Rules, tested in vocabMarks.test.ts:
//
// - A word is a run of letters/digits. Case and accents are ignored (NFD, marks
//   removed); the apostrophes ' ’ and ʼ, hyphens and spaces between words are all
//   the same separator, so "rendez-vous" matches "rendez vous" and "l’hiver"
//   matches "l'hiver". Other punctuation and line breaks end a phrase.
// - Whole words only. NO lemmatisation: plurals, conjugations and elisions of
//   other forms ("chevaux", "mangeait") are not found. The UI says so.
// - Multi-word terms match; when matches overlap the longest wins (then the
//   earliest). Terms of one letter after normalisation are skipped.
// - At most MAX_MARK_TERMS terms are used (the first ones); the caller shows a
//   notice when it had more.

export interface MarkTerm {
  term: string;
  id: string; // opaque to the matcher: the caller's key for the saved item
}

export interface Mark {
  start: number; // UTF-16 offsets into the original text
  end: number;
  ids: string[]; // every term that matched exactly this span
}

export const MAX_MARK_TERMS = 2000;

// \p{M}: a decomposed accent (e + U+0301) stays inside its word.
// U+02BC is a letter to Unicode but an apostrophe to the learner (the cloze round
// and the Anki file read it as one), so it is not part of a word.
const WORD = /(?:(?!\u02bc)[\p{L}\p{N}\p{M}])+/gu;
const SAME_LINE_GAP = /^[ \t'’\u02bc\-‐‑– ]+$/u;

export function normalizeWord(word: string): string {
  return word.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/œ/g, "oe").replace(/æ/g, "ae");
}

// normalizePhrase is the comparison key of a term or marked text: its words,
// normalised, joined by one space.
export function normalizePhrase(text: string): string {
  return words(text).map((w) => w.norm).join(" ");
}

function words(text: string): { norm: string; start: number; end: number }[] {
  const out: { norm: string; start: number; end: number }[] = [];
  for (const m of text.matchAll(WORD)) {
    const start = m.index ?? 0;
    out.push({ norm: normalizeWord(m[0]), start, end: start + m[0].length });
  }
  return out;
}

export function findMarks(text: string, terms: readonly MarkTerm[]): Mark[] {
  if (!text.trim() || terms.length === 0) return [];
  // first normalized word -> candidate phrases starting with it
  const byFirst = new Map<string, { seq: string[]; id: string }[]>();
  for (const { term, id } of terms.slice(0, MAX_MARK_TERMS)) {
    const seq = words(term).map((w) => w.norm);
    if (seq.length === 0 || seq.join("").length < 2) continue;
    const list = byFirst.get(seq[0]);
    if (list) list.push({ seq, id });
    else byFirst.set(seq[0], [{ seq, id }]);
  }
  if (byFirst.size === 0) return [];
  const ws = words(text);
  const cands = new Map<string, Mark>();
  for (let i = 0; i < ws.length; i++) {
    for (const c of byFirst.get(ws[i].norm) ?? []) {
      let j = i;
      let ok = true;
      for (let k = 1; k < c.seq.length && ok; k++) {
        const next = ws[j + 1];
        ok = !!next && next.norm === c.seq[k] && SAME_LINE_GAP.test(text.slice(ws[j].end, next.start));
        if (ok) j++;
      }
      if (!ok) continue;
      const key = `${ws[i].start}:${ws[j].end}`;
      const have = cands.get(key);
      if (have) have.ids.push(c.id);
      else cands.set(key, { start: ws[i].start, end: ws[j].end, ids: [c.id] });
    }
  }
  const order = [...cands.values()].sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start);
  const taken: Mark[] = [];
  for (const c of order) {
    if (taken.some((m) => c.start < m.end && m.start < c.end)) continue;
    taken.push({ start: c.start, end: c.end, ids: c.ids });
  }
  return taken.sort((a, b) => a.start - b.start);
}
