import { useSyncExternalStore } from "react";
import { currentAccess, onAccessChange } from "./api/access";
import { useI18n } from "./i18n";

const SIGN_IN = `${import.meta.env.VITE_FLH_API_BASE || "/api"}/auth/login`;

// useAccess is the page's current Access (see api/access.ts).
export const useAccess = () => useSyncExternalStore(onAccessChange, currentAccess);

// SignedOutNotice links to the server's sign-in page while the API answers 401.
// A page that never loaded anything opens it in place (signing in leads back to
// the workbench). A page that did may hold unsaved drafts, so there the link
// opens a new tab; the notice goes away with the next request that succeeds.
export function SignedOutNotice() {
  const { t } = useI18n();
  const access = useAccess();
  if (access === "ok") return null;
  const ended = access === "session-ended";
  return (
    <div className="banner info signed-out-notice" role="alert">
      {t(ended ? "app.signedOut.ended" : "app.signedOut.never")}{" "}
      <a href={SIGN_IN} {...(ended ? { target: "_blank", rel: "noopener" } : {})}>
        {t("app.signedOut.link")}
      </a>
    </div>
  );
}
