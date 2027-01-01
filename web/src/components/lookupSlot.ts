import { createContext } from "react";

// What the dictionary panel (WordLookup) tells the save scope inside it (pages/reading/SavePhraseScope.tsx), so that the
// phone shows at most one bar at the bottom edge: while the panel shows an answer, the save bar's content is drawn inside the
// panel (slot) instead of in a second sticky bar above it, and the word that was tapped can be saved from there.
// - slot: the element inside the open panel that holds the save row; null while the panel has no answer.
// - seq: counts lookups; each new one drops the previous "Saved … Undo".
// - range: the tapped (or double-clicked) word in the text; null for a word typed in the box.
export type LookupSlot = { slot: HTMLElement | null; seq: number; range: Range | null };

export const LookupSlotContext = createContext<LookupSlot | null>(null);
