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

// useKeptText is useState for one text field whose unsaved text is kept under
// `key`. It starts from the kept text when there is one that differs from
// `initial` (`restored` says so, for the page to tell the learner), otherwise
// from `initial`. Typing keeps the text; typing it back to `initial` drops it.
// `saved()` is called after the explicit save succeeded.
export function useKeptText(key: string, initial: string) {
  const [state, setState] = useState(() => {
    const kept = readKept<string>(key);
    return typeof kept === "string" && kept !== initial ? { key, text: kept, restored: true } : { key, text: initial, restored: false };
  });
  const initialRef = useRef(initial);
  initialRef.current = initial;
  // A new key (another task, take or version) starts again from its own kept text.
  let current = state;
  if (state.key !== key) {
    const kept = readKept<string>(key);
    current = typeof kept === "string" && kept !== initial ? { key, text: kept, restored: true } : { key, text: initial, restored: false };
    setState(current);
  }
  useEffect(() => {
    if (current.text === initialRef.current) dropKept(current.key);
    else writeKept(current.key, current.text);
  }, [current.key, current.text]);
  const setText = (text: string) => setState((s) => ({ key: s.key, text, restored: s.restored && text.length > 0 }));
  const saved = () => {
    dropKept(current.key);
    setState((s) => ({ ...s, restored: false }));
  };
  return { text: current.text, setText, restored: current.restored, saved };
}
