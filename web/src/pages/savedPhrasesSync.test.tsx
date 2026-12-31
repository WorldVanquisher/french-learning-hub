// The workbench keeps Vocabulary, Reading and Listening mounted (hidden) while another
// page is shown, so a list read once at mount goes stale (F31A-001), and the two text
// pages share one page-wide highlight registry (F31A-002). These tests mount the list
// and a text side by side, as the App does, with one fake /saved-phrases server.
// Synthetic French only.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "../i18n";
import { SectionShownContext } from "../speech/frenchVoice";
import type { SavedPhrase } from "../types/savedPhrases";
import { SavePhraseScope } from "./reading/SavePhraseScope";
import { SavedPhrases } from "./SavedPhrases";

let store: SavedPhrase[];
let gets: number;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  store = [];
  gets = 0;
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "GET") {
      gets++;
      return json({ schema_version: "saved_phrases_v1", rule: "r", saved: store.length, items: store });
    }
    if (method === "POST") {
      const b = JSON.parse(String(init?.body));
      const item: SavedPhrase = { id: store.length + 10, phrase: b.phrase, sentence: b.sentence, source_kind: b.source_kind, source_id: b.source_id, source_position: b.position, saved: true, saved_at: "t", changed_at: "t" };
      store = [item, ...store];
      return json({ item, changed: true });
    }
    const id = Number(url.pathname.split("/").pop());
    store = store.filter((p) => p.id !== id);
    return json({ id, saved: false, changed: true });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
  vi.restoreAllMocks();
});

const text = (kind: "reading" | "listening", id: number, sentence: string) => (
  <SavePhraseScope kind={kind} sourceId={id}>
    <p>
      <span lang="fr" data-phrase-unit="" data-phrase-position="p1" data-testid={`${kind}-text`}>
        {sentence}
      </span>
    </p>
  </SavePhraseScope>
);

async function pick(kind: string, word: string) {
  const node = screen.getByTestId(`${kind}-text`).firstChild!;
  const at = node.textContent!.indexOf(word);
  window.getSelection()!.setBaseAndExtent(node, at, node, at + word.length);
  await act(async () => void document.dispatchEvent(new Event("selectionchange")));
}

describe("saved phrases stay current across kept pages (F31A-001)", () => {
  it("a word saved in Reading appears in the already-open Vocabulary list", async () => {
    render(
      <LocaleProvider>
        <SavedPhrases />
        {text("reading", 7, "On a pris un rendez-vous pour jeudi.")}
      </LocaleProvider>,
    );
    expect(await screen.findByRole("heading", { name: "Saved from texts (0)" })).toBeTruthy();
    await pick("reading", "rendez-vous");
    fireEvent.click(screen.getByRole("button", { name: "Save word" }));
    expect(await screen.findByRole("heading", { name: "Saved from texts (1)" })).toBeTruthy();
  });

  it("a word removed in Vocabulary can be saved again in the already-open Reading text", async () => {
    store = [{ id: 1, phrase: "rendez-vous", sentence: "On a pris un rendez-vous pour jeudi.", source_kind: "reading", source_id: 7, source_position: "p1", saved: true, saved_at: "t", changed_at: "t" }];
    render(
      <LocaleProvider>
        <SavedPhrases />
        {text("reading", 7, "On a pris un rendez-vous pour jeudi.")}
      </LocaleProvider>,
    );
    const list = await screen.findByRole("heading", { name: "Saved from texts (1)" });
    await waitFor(() => expect(gets).toBe(2));
    fireEvent.click(within(list.closest("section")!).getByRole("button", { name: /Remove/ }));
    expect(await screen.findByRole("heading", { name: "Saved from texts (0)" })).toBeTruthy();
    await pick("reading", "rendez-vous");
    await waitFor(() => expect(screen.getByRole("button", { name: "Save word" })).toBeTruthy());
    expect(screen.queryByText(/already saved/)).toBeNull();
  });

  it("a page shown again reads the list again (a change made elsewhere)", async () => {
    const page = (shown: boolean) => (
      <LocaleProvider>
        <SectionShownContext.Provider value={shown}>
          <SavedPhrases />
          {text("reading", 7, "On a pris un rendez-vous pour jeudi.")}
        </SectionShownContext.Provider>
      </LocaleProvider>
    );
    const view = render(page(true));
    expect(await screen.findByRole("heading", { name: "Saved from texts (0)" })).toBeTruthy();
    view.rerender(page(false));
    store = [{ id: 1, phrase: "jeudi", sentence: "On a pris un rendez-vous pour jeudi.", source_kind: "reading", source_id: 7, source_position: "p1", saved: true, saved_at: "t", changed_at: "t" }];
    view.rerender(page(true));
    expect(await screen.findByRole("heading", { name: "Saved from texts (1)" })).toBeTruthy();
    await pick("reading", "jeudi");
    await waitFor(() => expect(screen.getByText("“jeudi” is already saved from this sentence.")).toBeTruthy());
  });
});

describe("saved-phrase marks of two kept pages (F31A-002)", () => {
  it("the Listening marks are kept when the Reading text marks its own", async () => {
    const registry = new Map<string, { ranges: Range[] }>();
    class FakeHighlight {
      ranges: Range[];
      constructor(...r: Range[]) {
        this.ranges = r;
      }
    }
    vi.stubGlobal("CSS", { highlights: registry });
    vi.stubGlobal("Highlight", FakeHighlight);
    store = [
      { id: 1, phrase: "hiver", sentence: "Il aime l'hiver.", source_kind: "listening", source_id: 3, source_position: "p1", saved: true, saved_at: "t", changed_at: "t" },
      { id: 2, phrase: "jeudi", sentence: "On a pris un rendez-vous pour jeudi.", source_kind: "reading", source_id: 7, source_position: "p1", saved: true, saved_at: "t", changed_at: "t" },
    ];
    render(
      <LocaleProvider>
        {text("listening", 3, "Il aime l'hiver.")}
        {text("reading", 7, "On a pris un rendez-vous pour jeudi.")}
      </LocaleProvider>,
    );
    const marked = () => [...registry.values()].flatMap((h) => h.ranges.map((r) => r.toString())).sort();
    await waitFor(() => expect(marked()).toEqual(["hiver", "jeudi"]));
    vi.unstubAllGlobals();
  });
});
