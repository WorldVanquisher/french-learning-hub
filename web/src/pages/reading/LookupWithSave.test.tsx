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
  it("publishes the lookup panel's height so the save bar can sit above it, not under it", async () => {
    const orig = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get() {
        return (this as HTMLElement).classList.contains("word-lookup-panel") ? 120 : 0;
      },
    });
    try {
      const { container } = mount();
      await screen.findByText(/3 entries/);
      expect((container.querySelector(".word-lookup") as HTMLElement).style.getPropertyValue("--word-lookup-h")).toBe("120px");
    } finally {
      if (orig) Object.defineProperty(HTMLElement.prototype, "offsetHeight", orig);
    }
  });

  it("the stylesheet puts the save bar above the published panel height (inside .word-lookup)", () => {
    const css = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
    expect(css).toMatch(/\.word-lookup \.save-phrase-bar\s*\{[^}]*bottom:\s*var\(--word-lookup-h/);
  });
});
