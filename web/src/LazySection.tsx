import { Component, Suspense, useEffect, useState, type ReactNode } from "react";
import { noteAccess } from "./api/access";
import { fetchOrNetworkError } from "./api/client";
import { useI18n } from "./i18n";
import { rememberReturnAddress, useAccess, useConnection } from "./signedOut";

const BASE = import.meta.env.VITE_FLH_API_BASE || "/api";
const SIGN_IN = `${BASE}/auth/login`;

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
// - While there is no connection at all, the button keeps asking in place and
//   never offers a reload (ConnectionNotice says not to reload then).
// - If the session has ended, the sign-in link is shown, as SignedOutNotice
//   does, and signing in leads back to this page's address.
// It never retries by itself. Vite's vite:preloadError also reaches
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
  if (access !== "ok") {
    const ended = access === "session-ended";
    return (
      <div className="banner error" role="alert">
        {t(ended ? "app.lazy.signedOut" : "app.lazy.notSignedIn")}{" "}
        <a href={SIGN_IN} onClick={() => rememberReturnAddress()} {...(ended ? { target: "_blank", rel: "noopener" } : {})}>
          {t("app.signedOut.link")}
        </a>{" "}
        {ended && onRetry ? (
          <button type="button" onClick={onRetry}>
            {t("app.lazy.retry")}
          </button>
        ) : null}
      </div>
    );
  }
  // No connection (the check below got no answer): reloading would not help and
  // would lose the page, as the connection notice says; ask again in place.
  if (connection === "lost" && onRetry)
    return (
      <div className="banner error" role="alert">
        {t("app.lazy.offline")}{" "}
        <button type="button" onClick={onRetry}>
          {t("app.lazy.retry")}
        </button>
      </div>
    );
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

class LoadBoundary extends Component<{ children: ReactNode; failed: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.failed : this.props.children;
  }
}
