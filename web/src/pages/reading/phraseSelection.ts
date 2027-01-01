// Select-to-save (Reading and Listening, private workbench). Pure helpers and the
// few DOM reads they need; nothing here sends or stores anything. Rules, tested in
// phraseSelection.test.ts:
//
// - The phrase is what the learner selected, trimmed, with punctuation cut from its
//   two ends. At most MAX_PHRASE_WORDS words and MAX_PHRASE_CHARS characters.
// - The sentence is the one the selection stands in (ends at . ! ? … or a line
//   break), cut to a window around the phrase when it is very long.
// - A selection must lie inside ONE unit (a paragraph or a transcript line, marked
//   data-phrase-unit): it never joins two units.
// - phraseKey is the same comparison as the server's phrase_key_v1: NFC, lower
//   case, ’ ‘ ʼ ′ as ', whitespace collapsed; accents kept.

import { findMarks, MAX_MARK_TERMS } from "./vocabMarks";

export const MAX_PHRASE_WORDS = 6;
export const MAX_PHRASE_CHARS = 120;
export const MAX_SENTENCE_CHARS = 600;
const WINDOW = 220; // characters kept each side of the phrase in a very long sentence

export function phraseKey(s: string): string {
  return s
    .normalize("NFC")
    .toLowerCase()
    .replace(/[’‘ʼ′]/g, "'")
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");
}

export function wordCount(phrase: string): number {
  return phrase.split(/\s+/).filter(Boolean).length;
}

// trimSelection: the selection without surrounding blanks and punctuation, and the
// offsets of what is kept inside `text` ([start, end) of the original selection).
export function trimSelection(text: string, start: number, end: number): { start: number; end: number } | null {
  let s = start;
  let e = end;
  const isEdge = (ch: string) => !/[\p{L}\p{N}]/u.test(ch);
  while (s < e && isEdge(text[s])) s++;
  while (e > s && isEdge(text[e - 1])) e--;
  return s < e ? { start: s, end: e } : null;
}

const STOP = /[.!?…\n]/;

// sentenceAround: the sentence of `text` that holds [start, end).
export function sentenceAround(text: string, start: number, end: number): string {
  let a = start;
  while (a > 0) {
    const ch = text[a - 1];
    if (ch === "\n" || (STOP.test(ch) && /\s/.test(text[a] ?? " "))) break;
    a--;
  }
  let b = end;
  while (b < text.length) {
    const ch = text[b];
    if (ch === "\n") break;
    if (STOP.test(ch)) {
      while (b < text.length && STOP.test(text[b]) && text[b] !== "\n") b++; // "?!" and "…"
      break;
    }
    b++;
  }
  // a selection that itself ends a sentence ("fini.") keeps its stop.
  let from = a;
  let to = b;
  if (to - from > MAX_SENTENCE_CHARS - 40) {
    from = Math.max(a, start - WINDOW);
    to = Math.min(b, end + WINDOW);
  }
  return text.slice(from, to).replace(/\s+/g, " ").trim();
}

export interface Picked {
  phrase: string;
  sentence: string;
  position: string;
}

export type PickResult = { ok: true; picked: Picked } | { ok: false; reason: "none" | "outside" | "several" };

const DETAIL = ".saved-mark-detail";

function unitOf(node: Node | null): HTMLElement | null {
  const el = node instanceof Element ? node : (node?.parentElement ?? null);
  return el ? el.closest<HTMLElement>("[data-phrase-unit]") : null;
}

function textNodes(unit: HTMLElement): Text[] {
  const out: Text[] = [];
  const walker = document.createTreeWalker(unit, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!(n.parentElement?.closest(DETAIL))) out.push(n as Text);
  }
  return out;
}

// unitText: the unit's own text, without a saved-word detail card opened inside it.
export function unitText(unit: HTMLElement): string {
  return textNodes(unit)
    .map((n) => n.data)
    .join("");
}

function offsetIn(unit: HTMLElement, container: Node, offset: number): number {
  const pre = document.createRange();
  pre.selectNodeContents(unit);
  pre.setEnd(container, offset);
  // Text of a detail card before the point is excluded (a card sits after the text, so
  // in practice none is).
  const frag = pre.cloneContents();
  frag.querySelectorAll(DETAIL).forEach((d) => d.remove());
  return (frag.textContent ?? "").length;
}

export function pickSelection(root: HTMLElement, sel: Selection | null): PickResult {
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return { ok: false, reason: "none" };
  return pickRange(root, sel.getRangeAt(0));
}

// pickRange: the same reading of a DOM range that is not the page's selection (a word tapped for the dictionary,
// components/lookupSlot.ts), so the lookup panel can offer to save it without selecting it.
export function pickRange(root: HTMLElement, range: Range): PickResult {
  if (range.collapsed) return { ok: false, reason: "none" };
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return { ok: false, reason: "outside" };
  const a = unitOf(range.startContainer);
  const b = unitOf(range.endContainer);
  if (!a && !b) return { ok: false, reason: "outside" };
  if (!a || !b || a !== b) return { ok: false, reason: "several" };
  const el = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  if (el?.closest(DETAIL) || (range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement)?.closest(DETAIL))
    return { ok: false, reason: "outside" };
  const text = unitText(a);
  const kept = trimSelection(text, offsetIn(a, range.startContainer, range.startOffset), offsetIn(a, range.endContainer, range.endOffset));
  if (!kept) return { ok: false, reason: "none" };
  return {
    ok: true,
    picked: {
      phrase: text.slice(kept.start, kept.end).replace(/\s+/g, " "),
      sentence: sentenceAround(text, kept.start, kept.end),
      position: a.dataset.phrasePosition ?? "",
    },
  };
}

// problem: why a picked phrase cannot be saved, or null.
export function phraseProblem(phrase: string): "words" | "chars" | null {
  if (wordCount(phrase) > MAX_PHRASE_WORDS) return "words";
  if ([...phrase].length > MAX_PHRASE_CHARS) return "chars";
  return null;
}

// ---- marking saved phrases in the text (display only) ----

// textRange: the DOM range of unit text [start, end), or null.
export function textRange(unit: HTMLElement, start: number, end: number): Range | null {
  let at = 0;
  let from: [Text, number] | null = null;
  let to: [Text, number] | null = null;
  for (const n of textNodes(unit)) {
    const next = at + n.data.length;
    if (!from && start < next) from = [n, start - at];
    if (from && end <= next) {
      to = [n, end - at];
      break;
    }
    at = next;
  }
  if (!from || !to) return null;
  const r = document.createRange();
  r.setStart(from[0], from[1]);
  r.setEnd(to[0], to[1]);
  return r;
}

// markRanges: where the saved phrases stand in the units of `root` (the same whole-word,
// accent- and case-blind matching as the saved-word marks, without lemmatisation).
export function markRanges(root: HTMLElement, phrases: readonly string[]): Range[] {
  const terms = phrases.slice(0, MAX_MARK_TERMS).map((term, i) => ({ term, id: String(i) }));
  if (terms.length === 0) return [];
  const out: Range[] = [];
  root.querySelectorAll<HTMLElement>("[data-phrase-unit]").forEach((unit) => {
    for (const m of findMarks(unitText(unit), terms)) {
      const r = textRange(unit, m.start, m.end);
      if (r) out.push(r);
    }
  });
  return out;
}
