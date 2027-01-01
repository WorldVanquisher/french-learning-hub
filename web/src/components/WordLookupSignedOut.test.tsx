// After the service restarts (or the session ends) a tap on a word (FLHR44 SP-002). The phone walk saw
// "The lookup failed: (401) authentication required" in the panel, with the sign-in notice 387 px above the screen, and the
// first tab still saying "signed out" after signing in again in another tab. Rules:
// - the panel and the save row say it in words (describeFailure, like every other page): no status code;
// - the panel itself offers the way to sign in, which brings the learner back to this page;
// - when the tab is shown again the session is asked once more: signed in elsewhere, the notice goes and the panel works again.
// Synthetic French only; fake server.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { noteAccess } from "../api/access";
import { LocaleProvider } from "../i18n";
import { SavePhraseScope } from "../pages/reading/SavePhraseScope";
import { SignedOutNotice } from "../signedOut";
import { WordLookup } from "./WordLookup";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const TEXT = "Le métro reste normal.";
let signedIn: boolean;
let statusReads: number;

beforeEach(() => {
  signedIn = true;
  statusReads = 0;
  noteAccess(200); // the page-wide access state starts signed in
  globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/dictionary/status") statusReads++;
    if (!signedIn) return json({ error: "authentication required" }, 401);
    if (url.pathname === "/api/dictionary/status") return json({ schema_version: "dictionary_lookup_v1", format: "dictionary_v1", state: "ready", entries: 3, message: "" });
    if (url.pathname === "/api/dictionary/lookup") {
      const word = url.searchParams.get("word") ?? "";
      return json({ schema_version: "dictionary_lookup_v1", word, normalized: word, found: true, match: "exact", entries: [{ word, pos: "", meanings: ["a meaning"] }] });
    }
    return json({ schema_version: "saved_phrases_v1", rule: "r", saved: 0, items: [] });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  delete (document as unknown as Record<string, unknown>).caretPositionFromPoint;
  vi.restoreAllMocks();
  noteAccess(200);
});

function mount() {
  return render(
    <LocaleProvider>
      <SignedOutNotice />
      <WordLookup>
        <SavePhraseScope kind="reading" sourceId={3}>
          <p>
            <span lang="fr" data-testid="fr" data-phrase-unit="" data-phrase-position="p1">
              {TEXT}
            </span>
          </p>
        </SavePhraseScope>
      </WordLookup>
    </LocaleProvider>,
  );
}

function tap(needle: string) {
  const node = screen.getByTestId("fr").firstChild as Text;
  (document as unknown as Record<string, unknown>).caretPositionFromPoint = () => ({ offsetNode: node, offset: TEXT.indexOf(needle) + 1 });
  fireEvent.click(screen.getByTestId("fr"), { clientY: 100 });
}

const panel = () => screen.getByRole("region", { name: "Look up a word" });
const showTab = () => act(async () => {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  document.dispatchEvent(new Event("visibilitychange"));
});

describe("a tap on a word after the service restarted", () => {
  it("says it in words with no status code, and the panel itself offers Sign in", async () => {
    mount();
    await screen.findByText(/3 entries/);
    signedIn = false; // the service restarted: sessions live in memory
    tap("métro");
    const alert = await within(panel()).findByRole("alert");
    expect(alert.textContent).not.toMatch(/401|authentication required/);
    expect(alert.textContent).toMatch(/signed out/i);
    expect(alert.textContent).not.toMatch(/top of the page/);
    const link = within(panel()).getByRole("link", { name: "Sign in" });
    expect(link.getAttribute("href")).toBe("/api/auth/login");
    expect(link.getAttribute("target")).toBe("_blank"); // the page holds text: signing in opens a new tab and brings the learner back
  });

  it("a save that answers 401 says it in words, with Sign in next to it", async () => {
    mount();
    await screen.findByText(/3 entries/);
    tap("métro");
    await screen.findByRole("group", { name: /Meaning of métro/ });
    signedIn = false;
    fireEvent.click(within(panel()).getByRole("button", { name: "Save word" }));
    const msg = await within(panel()).findByText(/^Not saved:/);
    expect(msg.textContent).not.toMatch(/401|authentication required/);
    expect(msg.textContent).toMatch(/signed out/i);
    expect(msg.textContent).not.toMatch(/top of the page/); // the page notice may be far above the screen (reviewer)
    expect(within(panel()).getAllByRole("link", { name: "Sign in" }).length).toBeGreaterThan(0);
  });

  it("the dictionary check itself answering 401 is said in words, and is read again once signed in", async () => {
    signedIn = false;
    mount();
    const hint = await within(panel()).findByText(/Could not check the dictionary/);
    expect(hint.textContent).not.toMatch(/401|authentication required/);
    expect(within(panel()).getByRole("link", { name: "Sign in" })).toBeTruthy();
    const before = statusReads;
    signedIn = true; // signed in in another tab
    await showTab();
    await screen.findByText(/3 entries/);
    expect(statusReads).toBeGreaterThan(before);
  });
});

describe("the tab shown again", () => {
  it("asks the session once more: signed in in another tab, the signed-out notice goes by itself", async () => {
    mount();
    await screen.findByText(/3 entries/);
    signedIn = false;
    tap("métro");
    await within(panel()).findByRole("alert");
    await waitFor(() => expect(document.querySelector(".signed-out-notice")).not.toBeNull());
    signedIn = true;
    await showTab();
    await waitFor(() => expect(document.querySelector(".signed-out-notice")).toBeNull());
    // the panel's own "signed out" goes with the notice
    await waitFor(() => expect(within(panel()).queryByText(/You are signed out/)).toBeNull());
    // and a tap works again
    tap("normal");
    expect(await screen.findByRole("group", { name: /Meaning of normal/ })).toBeTruthy();
  });

  it("asks nothing while signed in (no request on every tab switch)", async () => {
    mount();
    await screen.findByText(/3 entries/);
    const calls = (globalThis.fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
    await showTab();
    await new Promise((r) => setTimeout(r, 20));
    expect((globalThis.fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(calls);
  });
});
