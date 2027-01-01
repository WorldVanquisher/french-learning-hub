import type { LibraryStateFilter } from "./types/library";
import { useEffect, useRef } from "react";
import { VIEWS, type View } from "./workbenchViews";

// Workbench section addresses: each section has one canonical URL fragment,
// `#/<view>` (for example `#/speaking`). The server serves the workbench only
// at `/` and has deliberately no SPA fallback, so an address must be a
// fragment, which the browser never sends to the server. Choosing a section
// adds a history entry, so Back and Forward move between sections and a reload
// reopens the section.
//
// The Knowledge Library's keyword search is part of its address:
// `#/library?q=il+faut&state=active` (q at most 200 characters; state omitted
// when "all"), so a search can be reloaded, bookmarked or copied. Submitting a
// search replaces the current entry rather than adding one.
//
// An open lesson or task in Reading, Listening, Writing or Speaking is one
// history entry on its section's address (ST-003): opening it from the list
// adds one entry whose `history.state` names it (OPEN_ITEM_KEY), so phone Back
// shows the list again and the next Back leaves the section; the page's own
// "Back" uses that same entry. The address itself does not change. A reload
// keeps `history.state`, so the same lesson or task opens again (ST-002).
//
// Nothing else a section keeps (recorded audio, a reveal) is in the address.
// Unsaved typed text is kept in browser storage by keptText.ts, never here.

export const DEFAULT_VIEW: View = "home";
export const MAX_ADDRESS_QUERY = 200;

export interface LibraryAddress {
  q: string;
  state: LibraryStateFilter;
}

export interface Address {
  view: View;
  library?: LibraryAddress;
}

export const NO_LIBRARY_SEARCH: LibraryAddress = { q: "", state: "all" };
const STATES: readonly LibraryStateFilter[] = ["all", "active", "orphaned", "retired"];

export function sectionHash(view: View): string {
  return `#/${view}`;
}

// addressFor is the canonical fragment for a view (and the library's search).
export function addressFor(view: View, library: LibraryAddress = NO_LIBRARY_SEARCH): string {
  if (view !== "library" || (library.q === "" && library.state === "all")) return sectionHash(view);
  const params = new URLSearchParams();
  if (library.q) params.set("q", library.q);
  if (library.state !== "all") params.set("state", library.state);
  return `${sectionHash(view)}?${params.toString()}`;
}

// parseAddress reads a fragment strictly: the empty fragment is the default
// section, a known `#/<view>` is that section, the library may carry `q` and
// `state`, and anything else (an unknown section, an unknown or repeated
// parameter, a query on another section, an over-long query) is "unknown".
export function parseAddress(hash: string): Address | "unknown" {
  if (hash === "" || hash === "#") return { view: DEFAULT_VIEW };
  const m = /^#\/([a-z]{1,20})(?:\?(.*))?$/.exec(hash);
  if (!m || !(VIEWS as readonly string[]).includes(m[1])) return "unknown";
  const view = m[1] as View;
  if (m[2] === undefined) return view === "library" ? { view, library: NO_LIBRARY_SEARCH } : { view };
  if (view !== "library") return "unknown";
  const params = new URLSearchParams(m[2]);
  const keys = [...params.keys()];
  if (keys.some((k) => k !== "q" && k !== "state") || new Set(keys).size !== keys.length) return "unknown";
  const q = (params.get("q") ?? "").trim();
  const state = params.get("state") ?? "all";
  if (q.length > MAX_ADDRESS_QUERY || !STATES.includes(state as LibraryStateFilter)) return "unknown";
  return { view, library: { q, state: state as LibraryStateFilter } };
}

// viewFromHash is parseAddress's section only.
export function viewFromHash(hash: string): View | "unknown" {
  const a = parseAddress(hash);
  return a === "unknown" ? "unknown" : a.view;
}

export function sameLibrarySearch(a: LibraryAddress | undefined, b: LibraryAddress | undefined): boolean {
  const x = a ?? NO_LIBRARY_SEARCH;
  const y = b ?? NO_LIBRARY_SEARCH;
  return x.q === y.q && x.state === y.state;
}

// ---- Open lessons and tasks in history (ST-002, ST-003) ----

export type ItemView = "reading" | "listening" | "writing" | "speaking";
export const OPEN_ITEM_KEY = "flhOpen";
// overList: the entry below this one is the same section's list, so leaving the
// item is a step back; otherwise (opened from another section, or the entry was
// reached some other way) leaving it replaces this entry with the list.
type OpenItem = { view: ItemView; id: number; overList: boolean };

function currentItem(view: ItemView): OpenItem | null {
  const a = parseAddress(window.location.hash);
  if (a === "unknown" || a.view !== view) return null;
  const st: unknown = window.history.state;
  const item = st && typeof st === "object" ? (st as Record<string, unknown>)[OPEN_ITEM_KEY] : undefined;
  if (!item || typeof item !== "object") return null;
  const it = item as Partial<OpenItem>;
  return it.view === view && typeof it.id === "number" && Number.isInteger(it.id) && it.id > 0 ? { view, id: it.id, overList: it.overList === true } : null;
}

function stateWithout(): Record<string, unknown> | null {
  const st: unknown = window.history.state;
  if (!st || typeof st !== "object") return null;
  const rest = { ...(st as Record<string, unknown>) };
  delete rest[OPEN_ITEM_KEY];
  return Object.keys(rest).length > 0 ? rest : null;
}

// openedItem is the id of the lesson or task the current history entry opened
// in `view`, or null (the list).
export function openedItem(view: ItemView): number | null {
  return currentItem(view)?.id ?? null;
}

// recordOpenedItem adds the history entry for an opened item. Opening the same
// item again adds nothing; opening another item from an open one replaces it,
// so Back still leads to the list.
export function recordOpenedItem(view: ItemView, id: number): void {
  const now = currentItem(view);
  if (now && now.id === id) return;
  const a = parseAddress(window.location.hash);
  const onList = a !== "unknown" && a.view === view && now === null;
  if (now) window.history.replaceState({ ...(stateWithout() ?? {}), [OPEN_ITEM_KEY]: { view, id, overList: now.overList } }, "", sectionHash(view));
  else window.history.pushState({ [OPEN_ITEM_KEY]: { view, id, overList: onList } }, "", sectionHash(view));
}

// leaveOpenedItem is the page's own "Back to the list": a step back when the
// list is the entry below ("back": the popstate listener then shows the list),
// otherwise the entry becomes the list in place ("replaced": the caller shows it).
export function leaveOpenedItem(view: ItemView): "back" | "replaced" {
  const now = currentItem(view);
  if (now?.overList) {
    window.history.back();
    return "back";
  }
  if (now) window.history.replaceState(stateWithout(), "", window.location.hash);
  return "replaced";
}

// A new section entry that App adds (a section chosen in the menu) is
// announced with ADDRESS_EVENT, since pushState fires no event of its own.
export const ADDRESS_EVENT = "flh:section-address";
export function announceSectionAddress(): void {
  window.dispatchEvent(new Event(ADDRESS_EVENT));
}

// useOpenedItemKept: a section stays mounted while another is shown, so coming
// back to it through the menu shows the lesson or task it left open on a new
// entry that names nothing. That entry becomes the list and one entry for the
// item is added over it, so phone Back shows the list and a reload reopens the
// item, as when it was opened from the list.
export function useOpenedItemKept(view: ItemView, shownId: number | null): void {
  const shown = useRef(shownId);
  shown.current = shownId;
  useEffect(() => {
    const handler = () => {
      const a = parseAddress(window.location.hash);
      if (a === "unknown" || a.view !== view || shown.current === null || openedItem(view) !== null) return;
      recordOpenedItem(view, shown.current);
    };
    window.addEventListener(ADDRESS_EVENT, handler);
    return () => window.removeEventListener(ADDRESS_EVENT, handler);
  }, [view]);
}

// useOpenedItemPop calls `onPop` with the item the entry names (null: the list)
// after Back or Forward within `view`'s address; a move to another section is
// App's and is ignored here.
export function useOpenedItemPop(view: ItemView, onPop: (id: number | null) => void): void {
  const latest = useRef(onPop);
  latest.current = onPop;
  useEffect(() => {
    const handler = () => {
      const a = parseAddress(window.location.hash);
      if (a === "unknown" || a.view !== view) return;
      latest.current(openedItem(view));
    };
    window.addEventListener("popstate", handler);
    return () => window.removeEventListener("popstate", handler);
  }, [view]);
}
