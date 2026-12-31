// Vitest setup: adds jest-dom matchers (toBeInTheDocument, etc.) to expect().
import "@testing-library/jest-dom/vitest";
import { configure } from "@testing-library/react";

// The workbench keeps its section in the address (sectionAddress.ts) and
// jsdom keeps one window per test file, so every test starts at "/".
import { afterEach } from "vitest";
import { resetReviewTodayMemory } from "../pages/reviewTodayMemory";

// findBy* and waitFor give up after 1 s by default, which a lazily loaded view
// can exceed on a busy machine. A passing lookup still returns as soon as it
// matches; only a failing one waits this long.
configure({ asyncUtilTimeout: 5_000 });
afterEach(() => {
  window.history.replaceState(null, "", "/");
  // Review Today's page memory (hidden steps, the item to return to) lives for
  // the page's lifetime, which is the whole test file here: each test starts
  // without it, as after a reload.
  resetReviewTodayMemory();
  // Recent Knowledge Library searches (pages/recentSearches.ts) are kept in
  // localStorage; each test starts without them.
  try {
    window.localStorage.removeItem("flh.library.recent.v1");
    // Unsaved text kept on this device (keptText.ts) and the address to
    // return to after signing in (signedOut.tsx): each test starts without them.
    for (const key of Object.keys(window.localStorage)) if (key.startsWith("flh.kept.v1:") || key === "flh.return.v1") window.localStorage.removeItem(key);
  } catch {
    // storage unavailable: nothing to reset
  }
});
