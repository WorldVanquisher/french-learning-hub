import { useContext, useEffect, useRef } from "react";
import { SectionShownContext } from "../../speech/frenchVoice";

// The workbench keeps Vocabulary, Reading and Listening mounted (hidden) while another
// page is shown, so a saved-phrase list read once at mount goes stale. Every view that
// holds the list (SavedPhrases, SavePhraseScope) reads it again:
// - after a save or a removal made anywhere in this tab (savedPhrasesChanged), and
// - when its page is shown again (a change made in another tab or window).
// The server stays the authority: the signal carries no data, only "read again".

type Listener = () => void;
const listeners = new Set<Listener>();

// savedPhrasesChanged is called after a successful POST or DELETE /saved-phrases.
export function savedPhrasesChanged(): void {
  for (const l of [...listeners]) l();
}

// useSavedPhrasesFresh calls read after any change and when the page is shown again.
export function useSavedPhrasesFresh(read: () => void): void {
  const shown = useContext(SectionShownContext);
  const wasShown = useRef(shown);
  const latest = useRef(read);
  latest.current = read;
  useEffect(() => {
    const l = () => latest.current();
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  useEffect(() => {
    if (shown && !wasShown.current) latest.current();
    wasShown.current = shown;
  }, [shown]);
}

// The saved-phrase marks use one CSS highlight name (styles.css ::highlight(saved-phrase)),
// and the highlight registry is page-wide. Each text publishes its own ranges here and the
// registered highlight is the union, so the Reading text no longer replaces the marks of a
// Listening transcript that is still mounted.
export const HIGHLIGHT = "saved-phrase";
const marks = new Map<symbol, Range[]>();

type Registry = { set(name: string, h: unknown): unknown; delete(name: string): unknown };

function registry(): { highlights: Registry; Highlight: new (...r: Range[]) => unknown } | null {
  const highlights = typeof CSS !== "undefined" && "highlights" in CSS ? (CSS as unknown as { highlights: Registry }).highlights : null;
  const Highlight = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
  return highlights && Highlight ? { highlights, Highlight } : null;
}

export function highlightsAvailable(): boolean {
  return registry() !== null;
}

// publishMarks sets (or, with no ranges, withdraws) one text's ranges.
export function publishMarks(owner: symbol, ranges: Range[]): void {
  if (ranges.length === 0) marks.delete(owner);
  else marks.set(owner, ranges);
  const r = registry();
  if (!r) return;
  const all = [...marks.values()].flat();
  if (all.length === 0) r.highlights.delete(HIGHLIGHT);
  else r.highlights.set(HIGHLIGHT, new r.Highlight(...all));
}
