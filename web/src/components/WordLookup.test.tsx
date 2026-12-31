// Click-a-word lookup (docs/DICTIONARY.md): the dictionary is the server's; here
// it is a fake. Covers the states (no file, bad file, ready), click and tap,
// phrases by selection, the keyboard path, and what must not be clickable.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider, LOCALE_STORAGE_KEY } from "../i18n";
import type { DictionaryLookup, DictionaryStatus } from "../types/dictionary";
import { WordLookup } from "./WordLookup";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  delete (document as unknown as Record<string, unknown>).caretPositionFromPoint;
  delete (document as unknown as Record<string, unknown>).caretRangeFromPoint;
});
beforeEach(() => window.localStorage.clear());

const status = (state: DictionaryStatus["state"], message = "", entries = 3): DictionaryStatus => ({ schema_version: "dictionary_lookup_v1", format: "dictionary_v1", state, entries, message });

const answers: Record<string, Partial<DictionaryLookup> & { entries?: DictionaryLookup["entries"] }> = {
  rendre: { found: true, match: "exact", entries: [{ word: "rendre", pos: "verbe", meanings: ["to give back", "to make"] }] },
  "l’eau": { found: true, match: "after_elision", entries: [{ word: "eau", pos: "nom", meanings: ["water"] }] },
  paques: { found: true, match: "accent_folded", entries: [{ word: "Pâques", pos: "", meanings: ["Easter"] }] },
  "se rendre": { found: true, match: "exact", entries: [{ word: "se rendre", pos: "verbe", meanings: ["to go"] }] },
};

function serve(st: DictionaryStatus | "fail", lookupFails = false) {
  const calls: string[] = [];
  globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input), "http://localhost");
    calls.push(`${url.pathname}${url.search}`);
    const json = (code: number, body: unknown) => new Response(JSON.stringify(body), { status: code, headers: { "Content-Type": "application/json" } });
    if (url.pathname === "/api/dictionary/status") return st === "fail" ? json(500, { error: "boom" }) : json(200, st);
    if (url.pathname === "/api/dictionary/lookup") {
      if (lookupFails) return json(500, { error: "lookup down" });
      const word = url.searchParams.get("word") ?? "";
      const a = answers[word.toLowerCase()] ?? answers[word.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "")];
      return json(200, { schema_version: "dictionary_lookup_v1", word, normalized: word, found: !!a?.found, match: a?.match ?? "", entries: a?.entries ?? [] });
    }
    return json(404, { error: "unexpected " + url.pathname });
  }) as unknown as typeof fetch;
  return calls;
}

const TEXT = "Ils veulent rendre l’eau aujourd'hui. Pâques arrive.";

function page(extra?: React.ReactNode) {
  return render(
    <LocaleProvider>
      <p data-testid="outside" lang="fr">Question hors du texte</p>
      <WordLookup>
        <p>
          <span lang="fr" data-testid="fr">{TEXT}</span>
        </p>
        <p data-testid="en">English note without lang</p>
        <button type="button">Saved word: eau</button>
        <a href="#x" lang="fr">lien français</a>
        {extra}
      </WordLookup>
    </LocaleProvider>,
  );
}

function caretAt(needle: string, delta = 1) {
  const node = screen.getByTestId("fr").firstChild as Text;
  (document as unknown as Record<string, unknown>).caretPositionFromPoint = () => ({ offsetNode: node, offset: TEXT.indexOf(needle) + delta });
  return node;
}

describe("WordLookup", () => {
  it("with no dictionary file says so and points at the document; a click asks nothing", async () => {
    const calls = serve(status("disabled", "", 0));
    page();
    expect(await screen.findByText(/No dictionary file is set up yet/)).toBeTruthy();
    expect(screen.getByText(/docs\/DICTIONARY\.md/)).toBeTruthy();
    caretAt("rendre");
    fireEvent.click(screen.getByTestId("fr"));
    expect(calls).toEqual(["/api/dictionary/status"]);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("with an unusable file shows the server's reason, and does not look up", async () => {
    const calls = serve(status("error", "the dictionary file is not valid dictionary_v1: line 2: not a JSON object"));
    page();
    expect(await screen.findByText(/line 2: not a JSON object/)).toBeTruthy();
    caretAt("rendre");
    fireEvent.click(screen.getByTestId("fr"));
    expect(calls).toEqual(["/api/dictionary/status"]);
  });

  it("when the status cannot be read, says so and the text stays usable", async () => {
    serve("fail");
    page();
    expect(await screen.findByText(/Could not check the dictionary/)).toBeTruthy();
    expect(screen.getByTestId("fr").textContent).toBe(TEXT);
  });

  it("looks up the clicked word and shows its meanings", async () => {
    const calls = serve(status("ready"));
    page();
    await screen.findByText(/3 entries/);
    caretAt("rendre");
    fireEvent.click(screen.getByTestId("fr"));
    const card = await screen.findByRole("group", { name: "Meaning of rendre" });
    expect(within(card).getByText("verbe")).toBeTruthy();
    expect(within(card).getByText("to give back")).toBeTruthy();
    expect(calls).toContain("/api/dictionary/lookup?word=rendre");
    fireEvent.click(within(card).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("group", { name: /Meaning of/ })).toBeNull();
  });

  it("sends an elided word whole, with its apostrophe, and explains the fallback", async () => {
    const calls = serve(status("ready"));
    page();
    await screen.findByText(/3 entries/);
    caretAt("l’eau", 2);
    fireEvent.click(screen.getByTestId("fr"));
    const card = await screen.findByRole("group", { name: /Meaning of l’eau/ });
    expect(calls).toContain("/api/dictionary/lookup?word=l%E2%80%99eau");
    expect(card.textContent).toContain("the word after the apostrophe");
    expect(card.textContent).toContain("water");
  });

  it("says when a word was found only by ignoring accents", async () => {
    serve(status("ready"));
    page();
    await screen.findByText(/3 entries/);
    fireEvent.change(screen.getByRole("textbox", { name: "Word to look up" }), { target: { value: "Paques" } });
    fireEvent.click(screen.getByRole("button", { name: "Look up" }));
    const card = await screen.findByRole("group", { name: "Meaning of Paques" });
    expect(card.textContent).toContain("by ignoring accents");
    expect(card.textContent).toContain("Easter");
  });

  it("says a word that is not there is not there, and does not guess a base form", async () => {
    serve(status("ready"));
    page();
    await screen.findByText(/3 entries/);
    caretAt("veulent");
    fireEvent.click(screen.getByTestId("fr"));
    const card = await screen.findByRole("group", { name: "Meaning of veulent" });
    expect(card.textContent).toContain("“veulent” is not in the dictionary");
    expect(card.textContent).toContain("not reduced to their base word");
    expect(card.querySelector("ol")).toBeNull();
  });

  it("does nothing for clicks outside French text, on buttons and links, or in punctuation", async () => {
    const calls = serve(status("ready"));
    page();
    await screen.findByText(/3 entries/);
    caretAt("rendre");
    fireEvent.click(screen.getByTestId("en"));
    fireEvent.click(screen.getByRole("button", { name: "Saved word: eau" }));
    fireEvent.click(screen.getByRole("link", { name: "lien français" }));
    // A caret between the full stop and the space touches no word.
    (document as unknown as Record<string, unknown>).caretPositionFromPoint = () => ({ offsetNode: screen.getByTestId("fr").firstChild, offset: TEXT.indexOf(". ") + 1 });
    fireEvent.click(screen.getByTestId("fr"));
    expect(calls).toEqual(["/api/dictionary/status"]);
  });

  it("text outside the wrapper is never clickable (questions, answers, evidence stay inert)", async () => {
    const calls = serve(status("ready"));
    page();
    await screen.findByText(/3 entries/);
    const node = screen.getByTestId("outside").firstChild as Text;
    (document as unknown as Record<string, unknown>).caretPositionFromPoint = () => ({ offsetNode: node, offset: 3 });
    fireEvent.click(screen.getByTestId("outside"));
    expect(calls.filter((c) => c.includes("/lookup"))).toEqual([]);
  });

  it("works with the typed box and Enter (keyboard), and Escape closes the result", async () => {
    const calls = serve(status("ready"));
    page();
    await screen.findByText(/3 entries/);
    const box = screen.getByRole("textbox", { name: "Word to look up" });
    expect((screen.getByRole("button", { name: "Look up" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(box, { target: { value: "  rendre " } });
    fireEvent.submit(box.closest("form")!);
    await screen.findByRole("group", { name: "Meaning of rendre" });
    expect(calls).toContain("/api/dictionary/lookup?word=rendre");
    fireEvent.keyDown(box, { key: "Escape" });
    expect(screen.queryByRole("group", { name: /Meaning of/ })).toBeNull();
  });

  it("looks up a selected phrase, from the button too", async () => {
    const calls = serve(status("ready"));
    page();
    await screen.findByText(/3 entries/);
    const node = screen.getByTestId("fr").firstChild as Text;
    const sel = window.getSelection()!;
    const range = document.createRange();
    const start = "Ils veulent rendre".indexOf("rendre");
    // "se rendre" is not in TEXT, so select the words we have: any phrase is sent as one query.
    range.setStart(node, start);
    range.setEnd(node, start + "rendre l’eau".length);
    sel.removeAllRanges();
    sel.addRange(range);
    fireEvent.click(screen.getByRole("button", { name: "Look up the selected text" }));
    await waitFor(() => expect(calls).toContain("/api/dictionary/lookup?word=rendre+l%E2%80%99eau"));
  });

  it("asks for a selection when there is none", async () => {
    const calls = serve(status("ready"));
    page();
    await screen.findByText(/3 entries/);
    window.getSelection()!.removeAllRanges();
    fireEvent.click(screen.getByRole("button", { name: "Look up the selected text" }));
    expect(screen.getByText("Select a word or a short phrase in the text first.")).toBeTruthy();
    expect(calls.filter((c) => c.includes("/lookup"))).toEqual([]);
  });

  it("shows a failed lookup as an error and keeps the text", async () => {
    serve(status("ready"), true);
    page();
    await screen.findByText(/3 entries/);
    caretAt("rendre");
    fireEvent.click(screen.getByTestId("fr"));
    expect((await screen.findByRole("alert")).textContent).toContain("The lookup failed");
    expect(screen.getByTestId("fr").textContent).toBe(TEXT);
  });

  it("falls back to caretRangeFromPoint (WebKit)", async () => {
    const calls = serve(status("ready"));
    page();
    await screen.findByText(/3 entries/);
    const node = screen.getByTestId("fr").firstChild as Text;
    (document as unknown as Record<string, unknown>).caretRangeFromPoint = () => ({ startContainer: node, startOffset: TEXT.indexOf("rendre") + 2 });
    fireEvent.click(screen.getByTestId("fr"));
    await waitFor(() => expect(calls).toContain("/api/dictionary/lookup?word=rendre"));
  });

  it("is in Chinese when the interface is", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-CN");
    serve(status("disabled", "", 0));
    page();
    expect(await screen.findByText(/还没有设置词典文件/)).toBeTruthy();
    expect(screen.getByRole("region", { name: "查词" })).toBeTruthy();
  });
});
