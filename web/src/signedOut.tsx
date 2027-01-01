import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { currentAccess, currentConnection, onAccessChange, onConnectionChange } from "./api/access";
import { ApiError, checkConnection, getDictionaryStatus, NetworkError } from "./api/client";
import { useI18n, type MessageKey } from "./i18n";

export const SIGN_IN = `${import.meta.env.VITE_FLH_API_BASE || "/api"}/auth/login`;

// useAccess is the page's current Access (see api/access.ts).
export const useAccess = () => useSyncExternalStore(onAccessChange, currentAccess);
export const useConnection = () => useSyncExternalStore(onConnectionChange, currentConnection);

// The sign-in page always leads back to "/", which opens the default section.
// Following the link remembers this page's address (the section lives in the
// fragment, sectionAddress.ts) for RETURN_MINUTES; the next page load that
// opens without an address of its own opens it instead, once.
export const RETURN_KEY = "flh.return.v1";
export const RETURN_MINUTES = 30;

export function rememberReturnAddress(now = Date.now()): void {
  const hash = window.location.hash;
  if (!hash.startsWith("#/") || hash.length > 1000) return;
  try {
    window.localStorage.setItem(RETURN_KEY, JSON.stringify({ hash, at: now }));
  } catch {
    // storage unavailable: signing in opens the default section, as before
  }
}

// restoreReturnAddress runs before the workbench reads its address (main.tsx).
export function restoreReturnAddress(now = Date.now()): boolean {
  let saved: { hash?: unknown; at?: unknown } | null = null;
  try {
    const raw = window.localStorage.getItem(RETURN_KEY);
    if (raw === null) return false;
    window.localStorage.removeItem(RETURN_KEY);
    saved = JSON.parse(raw) as { hash?: unknown; at?: unknown };
  } catch {
    return false;
  }
  const { hash, at } = saved ?? {};
  if (typeof hash !== "string" || !hash.startsWith("#/") || hash.length > 1000) return false;
  if (typeof at !== "number" || now - at < 0 || now - at > RETURN_MINUTES * 60 * 1000) return false;
  const here = window.location.hash;
  if (here !== "" && here !== "#" && here !== "#/") return false; // the page was opened with its own address
  window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}${hash}`);
  return true;
}

// SignedOutNotice: no connection first, then signed out; nothing otherwise. The
// workbench shows it through PageNotice (pageNotice.tsx), which adds the
// newer-version cases and keeps to one box at a time (OBA-001).
export function SignedOutNotice() {
  const access = useAccess();
  const connection = useConnection();
  useRecheckWhenShown(access !== "ok");
  if (connection === "lost") return <ConnectionNotice />;
  return access === "ok" ? null : <SignedOut />;
}

// SignedOut links to the server's sign-in page while the API answers 401.
// A page that never loaded anything opens it in place (signing in leads back to
// the workbench). A page that did may hold unsaved drafts, so there the link
// opens a new tab; the notice goes away with the next request that succeeds.
// Either way signing in opens this page's section again (rememberReturnAddress).
// When the tab is shown again (the learner may have signed in in another tab),
// the session is asked once: a success clears the notice (useRecheckWhenShown).
function SignedOut() {
  const { t } = useI18n();
  const ended = useAccess() === "session-ended";
  return (
    <div className="banner info signed-out-notice" role="alert">
      {t(ended ? "app.signedOut.ended" : "app.signedOut.never")} {t("app.signedOut.returns")} <SignInLink />
    </div>
  );
}

// SignInLink is the notice's "Sign in" link, for a part of the page that says
// "signed out" where the learner is looking (the dictionary panel): the notice
// itself may be far above the screen.
export function SignInLink() {
  const { t } = useI18n();
  const ended = useAccess() === "session-ended";
  return (
    <a href={SIGN_IN} onClick={() => rememberReturnAddress()} {...(ended ? { target: "_blank", rel: "noopener" } : {})}>
      {t("app.signedOut.link")}
    </a>
  );
}

// While signed out, each time the tab becomes visible one authenticated read asks
// whether the session is back (signed in in another tab). The dictionary status
// is used because it is a small read from memory that every signed-in page may
// make; its answer reaches access.ts like any request. Nothing runs while signed in.
function useRecheckWhenShown(signedOut: boolean) {
  useEffect(() => {
    if (!signedOut) return;
    const onVisible = () => {
      if (document.visibilityState === "visible") void getDictionaryStatus().catch(() => undefined);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [signedOut]);
}

// useBackOnline calls `again` once each time the connection comes back: the
// browser says it is online again, or a request gets an answer after none did.
// For a section whose reads failed with no connection (Speaking, OBA-005): it
// reads again, once; nothing is ever resent, and `enabled` is false while
// nothing failed.
export function useBackOnline(again: () => void, enabled: boolean): void {
  const ref = useRef(again);
  ref.current = again;
  useEffect(() => {
    if (!enabled) return;
    let was = currentConnection();
    const onOnline = () => ref.current();
    const off = onConnectionChange(() => {
      const now = currentConnection();
      if (was === "lost" && now === "ok") ref.current();
      was = now;
    });
    window.addEventListener("online", onOnline);
    return () => {
      off();
      window.removeEventListener("online", onOnline);
    };
  }, [enabled]);
}

// ConnectionNotice: one notice for "no answer at all", in words, with a check
// that asks the server without resending anything. Each section keeps its own
// Retry for what it was doing; the notice goes away with the next answer.
// While it shows, the same check also runs by itself when the browser says it
// is online again or the tab is shown again (LF-002): one GET, never resent,
// never on a timer, and never a second one while one is running. A success
// clears the notice; a section whose file had not arrived then asks for it
// once more (LazySection).
function ConnectionNotice() {
  const { t } = useI18n();
  const [check, setCheck] = useState<"idle" | "checking" | "still-lost">("idle");
  const run = useRef<() => Promise<void>>(async () => undefined);
  run.current = async () => {
    setCheck("checking");
    const answered = await checkOnce();
    setCheck(answered ? "idle" : "still-lost");
  };
  useEffect(() => {
    const onOnline = () => void run.current();
    const onVisible = () => {
      if (document.visibilityState === "visible") void run.current();
    };
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return (
    <div className="banner info connection-notice" role="alert">
      {t("app.connection.lost")}{" "}
      <button type="button" className="ghost" disabled={check === "checking"} onClick={() => void run.current()}>
        {check === "checking" ? t("app.connection.checking") : t("app.connection.check")}
      </button>
      {check === "still-lost" ? <span role="status"> {t("app.connection.stillLost")}</span> : null}
    </div>
  );
}

// The connection check running now, if any: the button, the online event and
// the tab shown again share it, so there is never a second one at a time.
let checking: Promise<boolean> | null = null;
function checkOnce(): Promise<boolean> {
  checking ??= checkConnection().finally(() => {
    checking = null;
  });
  return checking;
}

// failureKey: the plain-words message for a failure that is about the
// connection or the session rather than the request itself, or null.
export function failureKey(e: unknown): MessageKey | null {
  if (e instanceof NetworkError) return e.timedOut ? "app.failure.timedOut" : "app.failure.noResponse";
  if (e instanceof ApiError && e.status === 401) return "app.failure.signedOut";
  return null;
}

// isSignedOut: the failure is a 401 (the session ended, or the service restarted).
export const isSignedOut = (e: unknown): boolean => failureKey(e) === "app.failure.signedOut";

// describeFailure is a section's error detail: plain words for no answer, a
// timeout or a session that ended, otherwise the server's status and message.
export function describeFailure(t: (key: MessageKey) => string, e: unknown): string {
  const key = failureKey(e);
  if (key) return t(key);
  return e instanceof ApiError ? `(${e.status}) ${e.message}` : e instanceof Error ? e.message : String(e);
}
