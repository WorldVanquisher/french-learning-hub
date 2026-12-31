// Click-a-word lookup and select-to-save are mounted together (Reading passage, revealed
// Listening transcript; WordLookup wraps SavePhraseScope). Interaction rules between them:
// - a click on one word looks it up and offers no save bar change;
// - a drag over several words is the learner choosing a phrase to SAVE: it must not also
//   open a dictionary lookup (the "Look up the selected text" button stays for that);
// - a double-click (one word selected) is a lookup of that word.
// Synthetic French only; both servers are fakes.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WordLookup } from "../../components/WordLookup";
import { LocaleProvider } from "../../i18n";
import { SavePhraseScope } from "./SavePhraseScope";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
let lookups: string[];

beforeEach(() => {
  lookups = [];
  globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/dictionary/status") return json({ schema_version: "dictionary_lookup_v1", format: "dictionary_v1", state: "ready", entries: 3, message: "" });
    if (url.pathname === "/api/dictionary/lookup") {
      lookups.push(url.searchParams.get("word") ?? "");
      return json({ schema_version: "dictionary_lookup_v1", word: "x", normalized: "x", found: true, match: "exact", entries: [{ word: "mot", pos: "", meanings: ["a word"] }] });
    }
    return json({ schema_version: "saved_phrases_v1", rule: "r", saved: 0, items: [] });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
  delete (document as unknown as Record<string, unknown>).caretPositionFromPoint;
  vi.restoreAllMocks();
});

const TEXT = "On a pris un rendez-vous pour jeudi.";

function mount() {
  return render(
    <LocaleProvider>
      <WordLookup>
        <SavePhraseScope kind="reading" sourceId={1}>
          <p>
            <span lang="fr" data-phrase-unit="" data-phrase-position="p1">{TEXT}</span>
          </p>
        </SavePhraseScope>
      </WordLookup>
    </LocaleProvider>,
  );
}

async function select(text: string) {
  const node = document.querySelector("[data-phrase-unit]")!.firstChild!;
  const at = TEXT.indexOf(text);
  window.getSelection()!.setBaseAndExtent(node, at, node, at + text.length);
  await act(async () => void document.dispatchEvent(new Event("selectionchange")));
  return node;
}

describe("lookup and select-to-save together", () => {
  it("a drag over several words offers Save and does not also open a lookup", async () => {
    mount();
    await screen.findByText(/3 entries/);
    const node = await select("pris un rendez-vous");
    // the mouse-up of a drag is a click on the text
    fireEvent.click(node.parentElement!);
    expect(await screen.findByRole("button", { name: /^Save/ })).toBeTruthy();
    await new Promise((r) => setTimeout(r, 30));
    expect(lookups).toEqual([]);
    expect(screen.queryByRole("group", { name: /Meaning of/ })).toBeNull();
  });

  it("a long drag (over 100 characters, too long to look up) is still not a lookup of the word under the pointer", async () => {
    const LONGER = "Extraordinairement incompréhensibles circonstances accompagnaient immédiatement l'anticonstitutionnellement";
    const text = `${LONGER} fin.`;
    render(
      <LocaleProvider>
        <WordLookup>
          <SavePhraseScope kind="reading" sourceId={1}>
            <p>
              <span lang="fr" data-phrase-unit="" data-phrase-position="p1">{text}</span>
            </p>
          </SavePhraseScope>
        </WordLookup>
      </LocaleProvider>,
    );
    await screen.findByText(/3 entries/);
    const node = document.querySelector("[data-phrase-unit]")!.firstChild!;
    expect([...LONGER].length).toBeGreaterThan(100);
    window.getSelection()!.setBaseAndExtent(node, 0, node, LONGER.length);
    await act(async () => void document.dispatchEvent(new Event("selectionchange")));
    fireEvent.click(node.parentElement!);
    await new Promise((r) => setTimeout(r, 30));
    expect(lookups).toEqual([]);
  });

  it("a double-click (one word selected) still looks that word up", async () => {
    mount();
    await screen.findByText(/3 entries/);
    const node = await select("jeudi");
    fireEvent.click(node.parentElement!);
    await screen.findByRole("group", { name: /Meaning of jeudi/ });
    expect(lookups).toEqual(["jeudi"]);
  });

  it("a single click on a word looks it up and leaves the save bar at its hint", async () => {
    mount();
    await screen.findByText(/3 entries/);
    const node = document.querySelector("[data-phrase-unit]")!.firstChild!;
    (document as unknown as Record<string, unknown>).caretPositionFromPoint = () => ({ offsetNode: node, offset: TEXT.indexOf("pris") + 1 });
    fireEvent.click(node.parentElement!);
    await screen.findByRole("group", { name: /Meaning of pris/ });
    expect(screen.queryByRole("button", { name: /^Save/ })).toBeNull();
  });

  it("the lookup button still looks up a multi-word selection on request", async () => {
    mount();
    await screen.findByText(/3 entries/);
    await select("pris un");
    fireEvent.click(screen.getByRole("button", { name: "Look up the selected text" }));
    await waitFor(() => expect(lookups).toEqual(["pris un"]));
  });
});

describe("two sticky bars on a phone", () => {
  // One layout, in DOM order: text, save bar, answer panel. The panel is the bottom-most thing and the bar sits just above it
  // (bar bottom = the panel's height), so the Save word button and the answer are both on the screen. (The reverse, panel
  // above bar, cannot work: the bar is stuck inside its own scope, so at the end of the page the panel's offset lies over it.)
  // Neither is stuck to the edge while it has nothing to show, so neither lies over the text, and an idle panel publishes 0.
  const sized = () => {
    const orig = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get() {
        return (this as HTMLElement).classList.contains("word-lookup-panel") ? 120 : 0;
      },
    });
    return () => orig && Object.defineProperty(HTMLElement.prototype, "offsetHeight", orig);
  };

  it("the idle panel publishes 0; with an answer it publishes its height, for the save bar to sit above it", async () => {
    const restore = sized();
    try {
      const { container } = mount();
      await screen.findByText(/3 entries/);
      const host = container.querySelector(".word-lookup") as HTMLElement;
      expect(host.style.getPropertyValue("--word-lookup-h")).toBe("0px");
      const node = await select("jeudi");
      fireEvent.click(node.parentElement!);
      await screen.findByRole("group", { name: /Meaning of jeudi/ });
      expect(host.style.getPropertyValue("--word-lookup-h")).toBe("120px");
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      await waitFor(() => expect(host.style.getPropertyValue("--word-lookup-h")).toBe("0px"));
    } finally {
      restore();
    }
  });

  it("with the text at the fold the page scrolls so that the answer and the Save word button fit (selection first)", async () => {
    const restore = sized();
    const by = vi.spyOn(window, "scrollBy").mockImplementation(() => {});
    Object.defineProperty(window, "innerHeight", { value: 812, configurable: true });
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ top: 743, bottom: 800, height: 57, left: 0, right: 0, width: 0, x: 0, y: 743 } as DOMRect);
    const barH = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("word-lookup-panel") ? 276 : this.classList.contains("save-phrase-bar") ? 61 : 0;
    });
    try {
      mount();
      await screen.findByText(/3 entries/);
      // a word is selected (the bar is up), then looked up (a double-click ends this way)
      const node = await select("jeudi");
      by.mockClear();
      fireEvent.click(node.parentElement!);
      await screen.findByRole("group", { name: /Meaning of jeudi/ });
      await waitFor(() => expect(by).toHaveBeenCalledWith(0, 337 + 16 - (812 - 743)));
    } finally {
      barH.mockRestore();
      rectSpy.mockRestore();
      restore();
    }
  });

  it("with the answer open first and a word selected after, the same room is made", async () => {
    const by = vi.spyOn(window, "scrollBy").mockImplementation(() => {});
    Object.defineProperty(window, "innerHeight", { value: 812, configurable: true });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ top: 743, bottom: 800, height: 57, left: 0, right: 0, width: 0, x: 0, y: 743 } as DOMRect);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("word-lookup-panel") ? 276 : this.classList.contains("save-phrase-bar") ? 61 : 0;
    });
    mount();
    await screen.findByText(/3 entries/);
    const node = document.querySelector("[data-phrase-unit]")!.firstChild!;
    (document as unknown as Record<string, unknown>).caretPositionFromPoint = () => ({ offsetNode: node, offset: TEXT.indexOf("pris") + 1 });
    fireEvent.click(node.parentElement!);
    await screen.findByRole("group", { name: /Meaning of pris/ });
    expect(by).not.toHaveBeenCalled(); // the bar is idle: nothing to make room for, and a double-click must not be disturbed
    await select("rendez-vous");
    await waitFor(() => expect(by).toHaveBeenCalledWith(0, 337 + 16 - (812 - 743)));
  });

  it("the stylesheet puts the save bar above the published panel height and the panel at the edge", () => {
    const css = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
    const lookupCss = readFileSync(resolve(process.cwd(), "src/components/WordLookup.css"), "utf8");
    expect(css).toMatch(/\.word-lookup \.save-phrase-bar\s*\{[^}]*bottom:\s*var\(--word-lookup-h/);
    expect(css).not.toMatch(/--save-bar-height/);
    expect(lookupCss).toMatch(/\.word-lookup-panel\s*\{[^}]*bottom:\s*0;/);
  });

  it("the panel comes after the save bar in the page, so it is the bottom-most of the two when the page ends", async () => {
    mount();
    await screen.findByText(/3 entries/);
    const bar = document.querySelector(".save-phrase-bar")!;
    const panel = document.querySelector(".word-lookup-panel")!;
    expect(bar.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("Escape inside the save bar still cancels the selection", async () => {
    mount();
    await screen.findByText(/3 entries/);
    await select("pris un rendez-vous");
    const bar = document.querySelector(".save-phrase-bar") as HTMLElement;
    expect(screen.getByRole("button", { name: /^Save/ })).toBeTruthy();
    fireEvent.keyDown(bar, { key: "Escape" });
    expect(screen.queryByRole("button", { name: /^Save/ })).toBeNull();
  });
});
