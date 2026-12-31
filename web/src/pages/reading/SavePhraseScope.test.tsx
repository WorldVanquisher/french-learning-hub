// Select-to-save in a text: one press saves, a repeat says "already saved", Undo removes,
// and the selection stays when focus moves. A fake of /saved-phrases; synthetic French only.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "../../i18n";
import type { SavedPhrase } from "../../types/savedPhrases";
import { readFileSync } from "node:fs";
import { SavePhraseScope } from "./SavePhraseScope";

type Call = { method: string; path: string; body: string };
let calls: Call[];
let store: SavedPhrase[];
let failSave: boolean;
let sourceGone: boolean;

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  calls = [];
  store = [];
  failSave = false;
  sourceGone = false;
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    const body = String(init?.body ?? "");
    calls.push({ method, path: url.pathname, body });
    if (method === "GET") return json({ schema_version: "saved_phrases_v1", rule: "r", saved: store.length, items: store });
    if (method === "POST") {
      if (failSave) return json({ error: "boom" }, 500);
      if (sourceGone) return json({ error: "the text this was selected in no longer exists" }, 410);
      const b = JSON.parse(body);
      const key = (s: string) => s.toLowerCase().replace(/[’ʼ]/g, "'");
      const have = store.find((p) => key(p.phrase) === key(b.phrase) && key(p.sentence) === key(b.sentence));
      if (have) return json({ item: have, changed: false });
      const item: SavedPhrase = { id: store.length + 1, phrase: b.phrase, sentence: b.sentence, source_kind: b.source_kind, source_id: b.source_id, source_position: b.position, saved: true, saved_at: "t", changed_at: "t" };
      store.push(item);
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

function renderScope(sourceId = 7) {
  return render(
    <LocaleProvider>
      <SavePhraseScope kind="reading" sourceId={sourceId}>
        <p>
          <span lang="fr" data-phrase-unit="" data-phrase-position="p2">On a pris un rendez-vous pour jeudi. Fin.</span>
        </p>
        <p>
          <span lang="fr" data-phrase-unit="" data-phrase-position="p3">Il aime l’hiver.</span>
        </p>
      </SavePhraseScope>
    </LocaleProvider>,
  );
}
async function pick(text: string, unit = 0) {
  const node = document.querySelectorAll("[data-phrase-unit]")[unit].firstChild!;
  const at = node.textContent!.indexOf(text);
  window.getSelection()!.setBaseAndExtent(node, at, node, at + text.length);
  await act(async () => void document.dispatchEvent(new Event("selectionchange")));
}
const posts = () => calls.filter((c) => c.method === "POST");

describe("select to save", () => {
  // The bar is sticky inside the text's own box: when the text starts near the bottom of the screen (a phone, the first
  // screen of a lesson) the bar lies below the fold, so a learner who has just selected a word cannot see the button.
  // The first-use walk measured the button at y=811 of an 812 px viewport and y=810 of 800.
  it("is not sticky while nothing is selected, so it never lies over the first lines of the text", async () => {
    renderScope();
    const bar = document.querySelector(".save-phrase-bar")!;
    expect(bar.classList.contains("idle")).toBe(true);
    await pick("rendez-vous");
    expect(bar.classList.contains("idle")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(bar.classList.contains("idle")).toBe(true);
    const css = readFileSync("src/styles.css", "utf8") + readFileSync("src/components/WordLookup.css", "utf8");
    expect(css).toMatch(/\.save-phrase-bar\.idle\s*\{[^}]*position:\s*static/);
    expect(css).toMatch(/\.word-lookup-panel\.idle\s*\{[^}]*position:\s*static/);
  });
  it("brings the save bar into view when a word is selected, once per selection", async () => {
    const into = vi.fn();
    Element.prototype.scrollIntoView = into;
    renderScope();
    await pick("rendez-vous");
    await waitFor(() => expect(into).toHaveBeenCalledTimes(1));
    expect(into.mock.instances[0]).toBe(document.querySelector(".save-phrase-bar"));
    expect(into.mock.calls[0][0]).toEqual({ block: "nearest" });
    await pick("rendez-vous"); // the same selection reported again: no second jump
    expect(into).toHaveBeenCalledTimes(1);
    await pick("hiver", 1); // another word: the bar is brought in view again
    await waitFor(() => expect(into).toHaveBeenCalledTimes(2));
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it("shows a hint first, then the selection, and saves it with one press (one POST)", async () => {
    renderScope();
    expect(screen.getByText("Select a word or phrase in the text to save it to your list.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save word" })).toBeNull();
    await pick("rendez-vous");
    expect(screen.getByText("Selected: “rendez-vous”")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save word" }));
    await waitFor(() => expect(screen.getByText("Saved “rendez-vous” to My vocabulary.")).toBeTruthy());
    expect(posts()).toHaveLength(1);
    expect(JSON.parse(posts()[0].body)).toEqual({ phrase: "rendez-vous", sentence: "On a pris un rendez-vous pour jeudi.", source_kind: "reading", source_id: 7, position: "p2" });
    expect(screen.queryByRole("button", { name: "Save word" })).toBeNull(); // nothing left to save
  });

  it("keeps the selection when it is lost (a tap on a phone can clear it)", async () => {
    renderScope();
    await pick("rendez-vous");
    window.getSelection()!.removeAllRanges();
    await act(async () => void document.dispatchEvent(new Event("selectionchange")));
    expect(screen.getByRole("button", { name: "Save word" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("button", { name: "Save word" })).toBeNull();
  });

  it("says a phrase is already saved (also with the other apostrophe) and offers to remove it instead", async () => {
    store = [{ id: 1, phrase: "l'hiver", sentence: "Il aime l'hiver.", source_kind: "reading", source_id: 7, source_position: "p3", saved: true, saved_at: "t", changed_at: "t" }];
    renderScope();
    await waitFor(() => expect(calls.some((c) => c.method === "GET")).toBe(true));
    await pick("l’hiver", 1);
    await waitFor(() => expect(screen.getByText("“l’hiver” is already saved from this sentence.")).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Save word" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove from my list" }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.path === "/api/saved-phrases/1")).toBe(true));
    expect(posts()).toHaveLength(0);
  });

  it("Undo removes what was just saved", async () => {
    renderScope();
    await pick("jeudi");
    fireEvent.click(screen.getByRole("button", { name: "Save word" }));
    const undo = await screen.findByRole("button", { name: "Undo" });
    await waitFor(() => expect(document.activeElement).toBe(undo)); // focus is not lost when the Save button goes
    fireEvent.click(undo);
    await waitFor(() => expect(screen.getByText("Removed “jeudi”. Its history is kept.")).toBeTruthy());
    expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
  });

  it("refuses seven words without a request, and a selection across two paragraphs", async () => {
    renderScope();
    await pick("On a pris un rendez-vous pour jeudi"); // 7 words
    expect(screen.getByText(/Too long to save: select at most 6 words \(you selected 7\)/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save word" })).toBeNull();
    const [a, b] = [...document.querySelectorAll("[data-phrase-unit]")].map((e) => e.firstChild!);
    window.getSelection()!.setBaseAndExtent(a, 3, b, 5);
    await act(async () => void document.dispatchEvent(new Event("selectionchange")));
    expect(screen.getByText("Select inside one paragraph or line.")).toBeTruthy();
    expect(posts()).toHaveLength(0);
  });

  it("the same word in another sentence is not 'already saved' and can be saved", async () => {
    store = [{ id: 1, phrase: "hiver", sentence: "L'hiver est long.", source_kind: "reading", source_id: 7, source_position: "p1", saved: true, saved_at: "t", changed_at: "t" }];
    renderScope();
    await waitFor(() => expect(calls.some((c) => c.method === "GET")).toBe(true));
    await pick("hiver", 1); // "Il aime l’hiver." is another sentence
    expect(screen.getByRole("button", { name: "Save word" })).toBeTruthy();
    expect(screen.queryByText(/already saved/)).toBeNull();
  });

  it("Escape in the bar cancels the kept selection", async () => {
    renderScope();
    await pick("jeudi");
    const bar = screen.getByRole("region");
    fireEvent.keyDown(screen.getByRole("button", { name: "Save word" }), { key: "Escape" });
    expect(bar).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save word" })).toBeNull();
  });

  it("a kept selection is dropped when the text's source changes (never saved against the new source)", async () => {
    const view = renderScope(7);
    await pick("jeudi");
    expect(screen.getByRole("button", { name: "Save word" })).toBeTruthy();
    view.rerender(
      <LocaleProvider>
        <SavePhraseScope kind="reading" sourceId={8}>
          <p>
            <span lang="fr" data-phrase-unit="" data-phrase-position="p1">Autre texte.</span>
          </p>
        </SavePhraseScope>
      </LocaleProvider>,
    );
    window.getSelection()?.removeAllRanges();
    await act(async () => void document.dispatchEvent(new Event("selectionchange")));
    expect(screen.queryByRole("button", { name: "Save word" })).toBeNull();
    expect(posts()).toHaveLength(0);
  });

  // A starter lesson removed while its page stayed open: the server answers 410. The bar says
  // plainly that this text is gone and how to go on, and offers no Save to press again.
  it("says plainly that the text was removed when the server answers 410", async () => {
    sourceGone = true;
    renderScope();
    await pick("rendez-vous");
    fireEvent.click(screen.getByRole("button", { name: "Save word" }));
    await waitFor(() => expect(screen.getByText(/This text no longer exists/)).toBeTruthy());
    expect(screen.queryByText(/\(410\)/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Save word" })).toBeNull();
  });

  it("shows a failed save and keeps the selection for another try", async () => {
    renderScope();
    failSave = true;
    await pick("hiver", 1);
    fireEvent.click(screen.getByRole("button", { name: "Save word" }));
    await waitFor(() => expect(screen.getByText(/Not saved: .*boom/)).toBeTruthy());
    failSave = false;
    expect(screen.getByRole("button", { name: "Save word" })).toBeTruthy(); // still there: no new selection needed
    fireEvent.click(screen.getByRole("button", { name: "Save word" }));
    await waitFor(() => expect(screen.getByText("Saved “hiver” to My vocabulary.")).toBeTruthy());
  });
});
