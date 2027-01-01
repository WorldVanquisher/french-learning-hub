// Save inside the lookup panel (FLHR44 SP-001). The 7-day phone walk found the save bar stuck ABOVE the answer panel: 6 of
// 7 saves covered the tapped line, the old "Saved … Undo" bar covered the next word to tap 4 times, and no panel offered Save
// (saving needed a long press). Rules:
// - a tapped word's answer offers Save for that word, inside the panel (with its sentence and position, as a selection would);
// - at most one bar at the bottom of the screen: while the panel is open the save bar's content is inside it;
// - the next tap drops the old "Saved … Undo";
// - the scroll after a tap is measured from the top of everything shown at the bottom, and again when that top moves.
// Synthetic French only; fake server.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WordLookup } from "../../components/WordLookup";
import { LocaleProvider } from "../../i18n";
import { SavePhraseScope } from "./SavePhraseScope";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const TEXT = "On a pris un rendez-vous pour jeudi. Il pleut.";
let saves: Record<string, unknown>[];
let nextId: number;

beforeEach(() => {
  saves = [];
  nextId = 1;
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/dictionary/status") return json({ schema_version: "dictionary_lookup_v1", format: "dictionary_v1", state: "ready", entries: 3, message: "" });
    if (url.pathname === "/api/dictionary/lookup") {
      const word = url.searchParams.get("word") ?? "";
      return json({ schema_version: "dictionary_lookup_v1", word, normalized: word, found: true, match: "exact", entries: [{ word, pos: "", meanings: ["a meaning"] }] });
    }
    if (url.pathname === "/api/saved-phrases" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      saves.push(body);
      return json({ item: { id: nextId++, ...body, created_at: "2027-01-01T00:00:00Z" } }, 201);
    }
    if (url.pathname.startsWith("/api/saved-phrases/") && init?.method === "DELETE") return new Response(null, { status: 204 });
    return json({ schema_version: "saved_phrases_v1", rule: "r", saved: 0, items: [] });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
  delete (document as unknown as Record<string, unknown>).caretPositionFromPoint;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function mount() {
  return render(
    <LocaleProvider>
      <WordLookup>
        <SavePhraseScope kind="reading" sourceId={7}>
          <p>
            <span lang="fr" data-testid="fr" data-phrase-unit="" data-phrase-position="p2">
              {TEXT}
            </span>
          </p>
        </SavePhraseScope>
      </WordLookup>
    </LocaleProvider>,
  );
}

function tap(needle: string, clientY = 100) {
  const node = screen.getByTestId("fr").firstChild as Text;
  (document as unknown as Record<string, unknown>).caretPositionFromPoint = () => ({ offsetNode: node, offset: TEXT.indexOf(needle) + 1 });
  fireEvent.click(screen.getByTestId("fr"), { clientY });
}

const panel = () => screen.getByRole("region", { name: "Look up a word" });
// What is stuck to the bottom edge: an active save bar and a panel with an answer.
const stuck = () => [...document.querySelectorAll(".save-phrase-bar:not(.idle), .word-lookup-panel:not(.idle)")];

describe("Save inside the lookup panel", () => {
  it("a tapped word's answer offers Save for that word inside the panel, and saving sends its sentence and position", async () => {
    mount();
    await screen.findByText(/3 entries/);
    tap("pris");
    await screen.findByRole("group", { name: /Meaning of pris/ });
    const save = within(panel()).getByRole("button", { name: "Save word" });
    expect(within(panel()).getByText("Selected: “pris”")).toBeTruthy();
    fireEvent.click(save);
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]).toMatchObject({ phrase: "pris", sentence: "On a pris un rendez-vous pour jeudi.", source_kind: "reading", source_id: 7, position: "p2" });
    expect(await within(panel()).findByText("Saved “pris” to My vocabulary.")).toBeTruthy();
    expect(within(panel()).getByRole("button", { name: "Undo" })).toBeTruthy();
  });

  it("at most one bar at the bottom: with the panel open, a selection's save bar is inside the panel, not stuck above it", async () => {
    mount();
    await screen.findByText(/3 entries/);
    tap("pris");
    await screen.findByRole("group", { name: /Meaning of pris/ });
    // a drag over a phrase while the answer is open
    const node = screen.getByTestId("fr").firstChild as Text;
    const at = TEXT.indexOf("un rendez-vous");
    window.getSelection()!.setBaseAndExtent(node, at, node, at + "un rendez-vous".length);
    await act(async () => void document.dispatchEvent(new Event("selectionchange")));
    expect(within(panel()).getByText("Selected: “un rendez-vous”")).toBeTruthy();
    expect(stuck()).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Save word" })).toHaveLength(1);
    // Escape inside the panel's save row still cancels the selection
    fireEvent.keyDown(within(panel()).getByText("Selected: “un rendez-vous”"), { key: "Escape" });
    expect(screen.queryByText("Selected: “un rendez-vous”")).toBeNull();
  });

  it("with the panel closed a selection still gets the one save bar (the long-press path is kept)", async () => {
    mount();
    await screen.findByText(/3 entries/);
    const node = screen.getByTestId("fr").firstChild as Text;
    const at = TEXT.indexOf("rendez-vous");
    window.getSelection()!.setBaseAndExtent(node, at, node, at + "rendez-vous".length);
    await act(async () => void document.dispatchEvent(new Event("selectionchange")));
    expect(screen.getByRole("button", { name: "Save word" })).toBeTruthy();
    expect(stuck()).toHaveLength(1);
    expect(stuck()[0].classList.contains("save-phrase-bar")).toBe(true);
  });

  it("the next tap drops the old “Saved … Undo” and offers Save for the new word", async () => {
    mount();
    await screen.findByText(/3 entries/);
    tap("pris");
    await screen.findByRole("group", { name: /Meaning of pris/ });
    fireEvent.click(within(panel()).getByRole("button", { name: "Save word" }));
    await screen.findByText("Saved “pris” to My vocabulary.");
    tap("jeudi");
    await screen.findByRole("group", { name: /Meaning of jeudi/ });
    expect(screen.queryByText(/Saved “pris”/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(within(panel()).getByText("Selected: “jeudi”")).toBeTruthy();
  });

  it("closing the panel does not leave a “Saved … Undo” bar stuck over the text", async () => {
    mount();
    await screen.findByText(/3 entries/);
    tap("pris");
    await screen.findByRole("group", { name: /Meaning of pris/ });
    fireEvent.click(within(panel()).getByRole("button", { name: "Save word" }));
    await screen.findByText("Saved “pris” to My vocabulary.");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByText(/Saved “pris”/)).toBeNull());
    expect(stuck()).toHaveLength(0);
  });

  it("a word typed in the box (not tapped) offers no Save: there is no sentence for it", async () => {
    mount();
    const box = await screen.findByRole("textbox", { name: "Word to look up" });
    fireEvent.change(box, { target: { value: "jeudi" } });
    fireEvent.submit(box.closest("form")!);
    await screen.findByRole("group", { name: /Meaning of jeudi/ });
    expect(screen.queryByRole("button", { name: "Save word" })).toBeNull();
  });
});

describe("the scroll after a tap", () => {
  it("is measured from the top of everything shown, and measured again when that top moves (the panel grows)", async () => {
    mount();
    await screen.findByText(/3 entries/);
    let top = 600;
    const p = panel();
    vi.spyOn(p, "getBoundingClientRect").mockImplementation(() => ({ top }) as DOMRect);
    // Only what watches the panel's size hears it grow (reviewer: a callback that observes nothing must not pass).
    const watchers: (() => void)[] = [];
    const grow = () => watchers.forEach((cb) => cb());
    const RO = globalThis.ResizeObserver;
    class FakeRO {
      cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
      }
      observe(el: Element) {
        if (el === p) watchers.push(this.cb);
      }
      unobserve() {}
      disconnect() {
        const i = watchers.indexOf(this.cb);
        if (i >= 0) watchers.splice(i, 1);
      }
    }
    globalThis.ResizeObserver = FakeRO as unknown as typeof ResizeObserver;
    const scrollBy = vi.fn();
    window.scrollBy = scrollBy as unknown as typeof window.scrollBy;
    try {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      tap("jeudi", 560); // the line ends at 560 + 28 = 588: above the panel's first top (600)
      await vi.waitFor(() => expect(screen.getByRole("group", { name: /Meaning of jeudi/ })).toBeTruthy());
      await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
      expect(scrollBy).not.toHaveBeenCalled();
      // the panel grows (its top rises to 450): the tapped line is now under it, so the page moves again
      top = 450;
      await act(async () => void grow());
      expect(scrollBy).toHaveBeenCalledTimes(1);
      expect((scrollBy.mock.calls[0][0] as ScrollToOptions).top).toBe(588 - 450);
    } finally {
      globalThis.ResizeObserver = RO;
    }
  });

  it("a tapped line already below the screen is left alone (reviewer, flh-savepanelrev)", async () => {
    mount();
    await screen.findByText(/3 entries/);
    const p = panel();
    vi.spyOn(p, "getBoundingClientRect").mockImplementation(() => ({ top: 600 }) as DOMRect);
    const scrollBy = vi.fn();
    window.scrollBy = scrollBy as unknown as typeof window.scrollBy;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    tap("jeudi", window.innerHeight + 10); // the line's top is below the screen: moving the page for it would jump
    await vi.waitFor(() => expect(screen.getByRole("group", { name: /Meaning of jeudi/ })).toBeTruthy());
    await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it("a tap while a selection's bar is up leaves one thing at the bottom: the panel, with the bar's content inside it", async () => {
    mount();
    await screen.findByText(/3 entries/);
    const node = screen.getByTestId("fr").firstChild as Text;
    const at = TEXT.indexOf("rendez-vous");
    window.getSelection()!.setBaseAndExtent(node, at, node, at + "rendez-vous".length);
    await act(async () => void document.dispatchEvent(new Event("selectionchange")));
    expect(stuck().map((e) => e.className)).toEqual(["save-phrase-bar"]);
    window.getSelection()!.removeAllRanges();
    tap("pleut");
    await screen.findByRole("group", { name: /Meaning of pleut/ });
    expect(stuck()).toHaveLength(1);
    expect(stuck()[0]).toBe(panel());
    expect(within(panel()).getByText("Selected: “pleut”")).toBeTruthy();
  });
});
