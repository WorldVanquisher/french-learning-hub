import { useEffect, useSyncExternalStore } from "react";
import { currentAccess, onAccessChange } from "./api/access";
import { useI18n, type MessageKey } from "./i18n";

// Frontend freshness: tells a visitor when the server now serves a newer
// build than the one this page is running.
//
// One release holds both the server and the built page, so the server and the
// page it serves always match. A tab opened before an upgrade keeps running the
// old page, though, and may then call routes or load files the new release no
// longer has. Built pages name their entry script by content hash
// (/assets/index-XXXXXXXX.js); the server's current index.html (no-cache)
// names the current one. When they differ, this page is out of date.
//
// The check reads only GET / (a page the server already serves to everyone),
// when the tab becomes visible again, when a lazily loaded part of the page
// fails to load (Vite's vite:preloadError) and when the session ends (an
// upgrade always restarts FLH, which ends every session), at most once a minute
// except for the last two. It never
// reloads by itself: a reload loses what the page keeps only in memory (a
// recording not saved yet, text in a field that is not kept on this device,
// keptText.ts), so the visitor decides. Development servers (no
// hashed entry script) are never checked.

const ENTRY = /<script\b[^>]*\btype="module"[^>]*\bsrc="(\/assets\/[^"]+\.js)"/;

// entryScript returns the hashed entry script a page names, or null.
export function entryScript(html: string): string | null {
  const m = ENTRY.exec(html);
  return m ? m[1] : null;
}

// runningEntry is the entry script of the page this code runs in.
export function runningEntry(doc: Document = document): string | null {
  const el = doc.querySelector<HTMLScriptElement>('script[type="module"][src^="/assets/"]');
  const src = el?.getAttribute("src") ?? null;
  return src && /\.js$/.test(src) ? src : null;
}

export type Freshness = "current" | "newer";

// checkFreshness compares the running entry with the server's current page.
// Anything it cannot tell (no hashed entry, a failed or odd response) counts as
// current: the notice appears only on positive evidence.
export async function checkFreshness(running: string | null, fetchImpl: typeof fetch = fetch): Promise<Freshness> {
  if (!running) return "current";
  try {
    const res = await fetchImpl("/", { cache: "no-store", credentials: "same-origin" });
    if (!res.ok) return "current";
    const served = entryScript(await res.text());
    return served && served !== running ? "newer" : "current";
  } catch {
    return "current";
  }
}

const MIN_INTERVAL_MS = 60_000;

// Whether this page has seen the server serve a newer build. Page-wide, so the
// one notice (signedOut.tsx PageNotice) and a section that did not load
// (LazySection) agree; it never goes back to false before a reload.
let newerSeen = false;
const newerListeners = new Set<() => void>();
export function noteNewer(): void {
  if (newerSeen) return;
  newerSeen = true;
  newerListeners.forEach((notify) => notify());
}
const onNewerChange = (notify: () => void) => {
  newerListeners.add(notify);
  return () => void newerListeners.delete(notify);
};
const currentNewer = () => newerSeen;
export const useNewerSeen = () => useSyncExternalStore(onNewerChange, currentNewer);

// useNewerVersion runs the checks and is true once the server is seen to serve
// a newer build.
export function useNewerVersion(fetchImpl?: typeof fetch): boolean {
  const newer = useNewerSeen();
  useEffect(() => {
    const running = runningEntry();
    if (!running) return;
    let active = true;
    let last = 0;
    const check = (force = false) => {
      const now = Date.now();
      if (!force && now - last < MIN_INTERVAL_MS) return;
      last = now;
      void checkFreshness(running, fetchImpl).then((f) => {
        if (active && f === "newer") noteNewer();
      });
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") check();
    };
    // A lazily loaded part failed: most often its file is gone after a release.
    const onPreloadError = () => check(true);
    // The session ended: FLH restarted, maybe for an upgrade.
    const offAccess = onAccessChange(() => {
      if (currentAccess() !== "ok") check(true);
    });
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("vite:preloadError", onPreloadError);
    return () => {
      active = false;
      offAccess();
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("vite:preloadError", onPreloadError);
    };
  }, [fetchImpl]);
  return newer;
}

// VersionNotice says that a newer version is available and offers a reload.
// In the workbench `note` says what a reload of this page loses, only where it
// loses something (reloadNote in signedOut.tsx).
export function VersionNotice({ newer, keepsDrafts, note }: { newer: boolean; keepsDrafts: boolean; note?: MessageKey | null }) {
  const { t } = useI18n();
  if (!newer) return null;
  return (
    <div className="banner info version-notice" role="status">
      {t(keepsDrafts ? "app.newerVersion.workbench" : "app.newerVersion.demo")}{note ? ` ${t(note)}` : ""}{" "}
      <button type="button" onClick={() => window.location.reload()}>
        {t("app.newerVersion.reload")}
      </button>
    </div>
  );
}
