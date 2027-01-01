import { VersionNotice } from "./freshness";
import { useI18n, type MessageKey } from "./i18n";
import { rememberReturnAddress, SIGN_IN, SignedOutNotice, useAccess, useConnection } from "./signedOut";
import type { View } from "./workbenchViews";

// PageNotice is the workbench's one notice (OBA-001): at most one box at a
// time, by priority, and a lower one appears only once the higher ones are gone:
//   1. no connection at all (ConnectionNotice, signedOut.tsx);
//   2. signed out, with or without a newer version (SignedOutNotice, UpgradedSignIn);
//   3. a newer version (VersionNotice, freshness.tsx);
//   4. "this page did not load" (LazySection, which stays empty while 1–3 show).
// App renders it in .page-notice, which sticks to the top of the screen
// (styles.css, OBA-004), so it is seen even far down a page.
// Workbench only: the public demo has no sign-in and shows VersionNotice itself.
export function PageNotice({ newer, view }: { newer: boolean; view?: View }) {
  const access = useAccess();
  const connection = useConnection();
  if (connection !== "lost" && access === "session-ended" && newer) return <UpgradedSignIn view={view} />;
  if (connection === "lost" || access !== "ok") return <SignedOutNotice />;
  return <VersionNotice newer={newer} keepsDrafts note={view ? reloadNote(view) : null} />;
}

// What leaving this page (a reload, signing in in this tab) loses, said only
// where it loses something (OBA-002). Writing, Reading answers, a Speaking
// transcript and Make practice are kept on this device (keptText.ts) and come
// back; audio never is (docs/contracts/speaking.md). The views in TEXT_AT_RISK
// have text fields that are not kept (a question being captured, a dictation,
// a mock-exam answer, a notebook retry, notes). The views in PARTLY_KEPT keep
// their draft or typed answers but also have a form that is not kept (the
// new-task form in Writing.tsx, the Add a passage form in Reading.tsx).
const TEXT_AT_RISK: readonly View[] = ["records", "library", "listening", "notebook", "exam", "review"];
const PARTLY_KEPT: readonly View[] = ["writing", "reading"];

export function reloadNote(view: View): MessageKey | null {
  if (view === "speaking") return "app.reloadNote.speaking";
  if (PARTLY_KEPT.includes(view)) return "app.reloadNote.partly";
  return TEXT_AT_RISK.includes(view) ? "app.reloadNote.text" : null;
}

function leaveNote(view: View | undefined): MessageKey | null {
  if (!view) return null;
  if (view === "speaking") return "app.upgraded.keptSpeaking";
  if (PARTLY_KEPT.includes(view)) return "app.upgraded.keptPartly";
  return TEXT_AT_RISK.includes(view) ? "app.upgraded.keptText" : null;
}

// UpgradedSignIn: the session ended and FLH was updated (an upgrade restarts
// FLH, which ends every session). This tab's files are gone, so signing in in
// another tab would not bring it back: the one link signs in in this tab, and
// the sign-in leads back to this page's address in the new version
// (rememberReturnAddress; restoreReturnAddress in main.tsx).
function UpgradedSignIn({ view }: { view?: View }) {
  const { t } = useI18n();
  const note = leaveNote(view);
  return (
    <div className="banner info signed-out-notice upgraded-notice" role="alert">
      {t("app.upgraded.body")}
      {note ? ` ${t(note)}` : ""}{" "}
      <a className="notice-action" href={SIGN_IN} onClick={() => rememberReturnAddress()}>
        {t("app.upgraded.link")}
      </a>
    </div>
  );
}
