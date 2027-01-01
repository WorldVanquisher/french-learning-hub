import { useEffect, useRef, useState } from "react";

// Text the learner typed but has not saved yet, kept in this browser
// (localStorage, KEPT_PREFIX) so that a reload, a lost connection or signing in
// again does not lose it. It is never sent anywhere: the page's own explicit
// save is still the only way it reaches the server, and a successful save drops
// it. A kept text expires after KEPT_DAYS; unavailable storage keeps the text in
// the page only, as before. Audio is never kept (docs/contracts/speaking.md).

export const KEPT_PREFIX = "flh.kept.v1:";
export const KEPT_DAYS = 14;
const MAX_AGE_MS = KEPT_DAYS * 24 * 60 * 60 * 1000;

type Stored<T> = { savedAt: number; value: T };

export function readKept<T>(key: string, now = Date.now()): T | null {
  try {
    const raw = window.localStorage.getItem(KEPT_PREFIX + key);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as Stored<T>;
    if (!parsed || typeof parsed.savedAt !== "number" || now - parsed.savedAt > MAX_AGE_MS || !("value" in parsed)) {
      window.localStorage.removeItem(KEPT_PREFIX + key);
      return null;
    }
    return parsed.value;
  } catch {
    return null; // unavailable storage or a value this version cannot read
  }
}

export function writeKept<T>(key: string, value: T, now = Date.now()): void {
  try {
    window.localStorage.setItem(KEPT_PREFIX + key, JSON.stringify({ savedAt: now, value } satisfies Stored<T>));
  } catch {
    // storage full or unavailable: the text stays in the page only
  }
}

export function dropKept(key: string): void {
  try {
    window.localStorage.removeItem(KEPT_PREFIX + key);
  } catch {
    // nothing to drop
  }
}

// A text kept for version N stays under that key when N was saved without this
// page knowing (a lost answer, another device): the editor then opens N+1. So
// when nothing is kept for `key`, the newest text kept for an earlier version is
// taken over, unless it is already one of the saved versions.
export type KeptVersions = { earlier: string[]; saved: string[] };

const plain = (text: string) => text.replace(/\r\n/g, "\n").trim();

// versionKeys names `next` and the versions before it, newest first.
export function versionKeys(prefix: string, next: number): { key: string; earlier: string[] } {
  return { key: `${prefix}:${next}`, earlier: Array.from({ length: next - 1 }, (_, i) => `${prefix}:${next - 1 - i}`) };
}

// Opened: `from` is the earlier key the text was taken from, dropped once the
// text is kept under `key`.
type Opened = { key: string; text: string; restored: boolean; from?: string };

function openKept(key: string, initial: string, versions?: KeptVersions): Opened {
  const own = readKept<string>(key);
  if (typeof own === "string" && own !== initial) return { key, text: own, restored: true };
  const saved = (versions?.saved ?? []).map(plain);
  for (const from of versions?.earlier ?? []) {
    const kept = readKept<string>(from);
    if (typeof kept === "string" && plain(kept) && !saved.includes(plain(kept))) return { key, text: kept, restored: true, from };
  }
  return { key, text: initial, restored: false };
}

// useKeptText is useState for one text field whose unsaved text is kept under
// `key`. It starts from the kept text when there is one that differs from
// `initial` (`restored` says so, for the page to tell the learner), otherwise
// from `initial`. Typing keeps the text; typing it back to `initial` drops it.
// `saved()` is called after the explicit save succeeded; text typed while that
// save was on its way stays kept, so the editor of the next version takes it over.
export function useKeptText(key: string, initial: string, versions?: KeptVersions) {
  const [state, setState] = useState<Opened>(() => openKept(key, initial, versions));
  const initialRef = useRef(initial);
  initialRef.current = initial;
  // A new key (another task, take or version) starts again from its own kept text.
  let current = state;
  if (state.key !== key) {
    current = openKept(key, initial, versions);
    setState(current);
  }
  const textRef = useRef(current.text);
  textRef.current = current.text;
  useEffect(() => {
    if (current.text === initialRef.current) dropKept(current.key);
    else writeKept(current.key, current.text);
    if (current.from) dropKept(current.from);
  }, [current.key, current.text]);
  const setText = (text: string) => setState((s) => ({ key: s.key, text, restored: s.restored && text.length > 0 }));
  const saved = () => {
    if (textRef.current === current.text) dropKept(current.key);
    setState((s) => ({ ...s, restored: false }));
  };
  return { text: current.text, setText, restored: current.restored, saved };
}
