import { Component, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { currentConnection, noteAccess, onConnectionChange } from "./api/access";
import { fetchOrNetworkError } from "./api/client";
import { useNewerSeen } from "./freshness";
import { useI18n } from "./i18n";
import { useAccess, useConnection } from "./signedOut";

const BASE = import.meta.env.VITE_FLH_API_BASE || "/api";

// LazySection shows a lazily loaded workbench section (React.lazy): a loading
// line while its file arrives and, if the file cannot be loaded, one sentence
// and one button instead of a blank section (DF-005). The file fails when the
// phone lost its connection after the first screen, when FLH restarted (with
// sign-in on, the session is gone too), or when an upgrade removed the old file
// name this tab still asks for.
//
// - With `onRetry` (deferredSection), the first button asks for the file again
//   in place: nothing else on the page changes. `attempt` counts the retries;
//   each one starts a fresh boundary.
// - After a retry failed too (or without `onRetry`), the button reloads the
//   whole page. Unsaved text in Writing, Speaking and notebook practice is kept
//   on this device (keptText.ts) and comes back after the reload.
// - It is the lowest of the page's notices (PageNotice, OBA-001): while there
//   is no connection, the learner is signed out or a newer version is known, it
//   shows nothing and the one notice above says what to do. It appears once
//   those are gone (after signing in in another tab, Try again is here).
// - When the connection comes back after none (LF-002: the connection notice's
//   check, or any request, gets an answer), a failed section asks for its file
//   once more, as if Try again had been pressed: once per failure, never on a
//   timer. If that fails too, the usual message shows.
// Otherwise it never retries by itself. Vite's vite:preloadError also reaches
// freshness.tsx, which then checks for a newer version.
export function LazySection({ children, attempt = 0, onRetry }: { children: ReactNode; attempt?: number; onRetry?: () => void }) {
  return (
    <LoadBoundary key={attempt} failed={<SectionFailed retried={attempt > 0} onRetry={onRetry} />}>
      <Suspense fallback={<SectionLoading />}>{children}</Suspense>
    </LoadBoundary>
  );
}

function SectionLoading() {
  const { t } = useI18n();
  return (
    <p className="hint" role="status">
      {t("app.lazy.loading")}
    </p>
  );
}

function SectionFailed({ retried, onRetry }: { retried: boolean; onRetry?: () => void }) {
  const { t } = useI18n();
  const access = useAccess();
  const connection = useConnection();
  const newer = useNewerSeen();
  // One read-only question: has the session ended? (401 = yes; sign-in off
  // answers 404 and says nothing.) The answer goes where every request's goes.
  // Until it has answered (or failed), no reload is offered: with no connection
  // the check can take up to READ_TIMEOUT_MS to fail, and a reload then would
  // lose the page the connection notice says to keep.
  const [checked, setChecked] = useState(false);
  useEffect(() => {
    let active = true;
    fetchOrNetworkError(fetch, `${BASE}/auth/session`, { method: "GET", headers: {}, cache: "no-store" }, "GET").then(
      (res) => {
        if (!active) return;
        noteAccess(res.status, "GET");
        setChecked(true);
      },
      () => active && setChecked(true),
    );
    return () => {
      active = false;
    };
  }, []);
  useRetryWhenBackOnline(onRetry);
  // A higher notice is showing (PageNotice): one box at a time.
  if (access !== "ok" || connection === "lost" || newer) return null;
  if ((!retried || !checked) && onRetry)
    return (
      <div className="banner error" role="alert">
        {t("app.lazy.failed")}{" "}
        <button type="button" onClick={onRetry}>
          {t("app.lazy.retry")}
        </button>
      </div>
    );
  return (
    <div className="banner error" role="alert">
      {t("app.lazy.failedAgain")}{" "}
      <button type="button" onClick={() => window.location.reload()}>
        {t("app.lazy.reload")}
      </button>
    </div>
  );
}

// useRetryWhenBackOnline calls `retry` once, the first time the connection goes
// from "lost" back to "ok" while this failure is shown (LF-002).
function useRetryWhenBackOnline(retry: (() => void) | undefined) {
  const ref = useRef(retry);
  ref.current = retry;
  useEffect(() => {
    let was = currentConnection();
    let done = false;
    const off = onConnectionChange(() => {
      const now = currentConnection();
      if (!done && was === "lost" && now === "ok" && ref.current) {
        done = true;
        ref.current();
      }
      was = now;
    });
    return off;
  }, []);
}

class LoadBoundary extends Component<{ children: ReactNode; failed: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.failed : this.props.children;
  }
}
