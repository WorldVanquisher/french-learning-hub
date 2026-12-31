// The word under a text offset, for click-a-word lookup. A word is letters, marks
// and digits; an apostrophe (' ’ ʼ) or hyphen (- ‑) joins letters on both sides
// (l'eau, aujourd’hui, peut-être stay whole). The server decides what l'eau means.

const WORD = /[\p{L}\p{M}\p{N}]/u;
const JOIN = /['’ʼ\-‑]/;

const isWord = (text: string, i: number) => i >= 0 && i < text.length && WORD.test(text[i]);
const joins = (text: string, i: number) => i > 0 && i < text.length - 1 && JOIN.test(text[i]) && isWord(text, i - 1) && isWord(text, i + 1);

// wordSpanAt returns [start, end) of the word touching `offset` (a caret between two characters
// counts for the word on either side), or null when the caret is in a space or punctuation.
export function wordSpanAt(text: string, offset: number): [number, number] | null {
  let at = Math.max(0, Math.min(offset, text.length));
  if (!isWord(text, at) && !joins(text, at) && (isWord(text, at - 1) || joins(text, at - 1))) at -= 1;
  if (!isWord(text, at) && !joins(text, at)) return null;
  let start = at;
  while (start > 0 && (isWord(text, start - 1) || joins(text, start - 1))) start--;
  let end = at;
  while (end < text.length && (isWord(text, end) || joins(text, end))) end++;
  return [start, end];
}

// wordAt returns the word touching `offset`, or null when the caret is in a space or punctuation.
export function wordAt(text: string, offset: number): string | null {
  const span = wordSpanAt(text, offset);
  return span ? text.slice(span[0], span[1]) : null;
}

// wordBefore returns the word that ends just before `start` with only spaces between (la in "la tire"),
// or null when punctuation or nothing comes first. The server decides what that word means for the lookup.
export function wordBefore(text: string, start: number): string | null {
  const m = /([\p{L}\p{M}]+)[\s\u00a0\u202f]+$/u.exec(text.slice(0, start));
  return m ? m[1] : null;
}
