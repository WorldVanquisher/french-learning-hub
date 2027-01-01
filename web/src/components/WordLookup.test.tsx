// Click-a-word lookup (docs/DICTIONARY.md): the dictionary is the server's; here
// it is a fake. Covers the states (no file, bad file, ready), click and tap,
// phrases by selection, the keyboard path, and what must not be clickable.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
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
  ils: {
    found: true,
    match: "inflected",
    entries: [
      { word: "il", pos: "pron", meanings: ["he"] },
      { word: "ilre", pos: "", meanings: ["a second base word, for this test"] },
    ],
    forms: [
      { lemma: "il", of: "ils", rules: ["plural"], entries: [{ word: "il", pos: "pron", meanings: ["he"] }] },
      { lemma: "ilre", of: "ils", rules: ["verb_re"], entries: [{ word: "ilre", pos: "", meanings: ["a second base word, for this test"] }] },
    ],
  },
  arrive: {
    found: true,
    match: "inflected",
    entries: [{ word: "arriver", pos: "verbe", meanings: ["to arrive"] }],
    forms: [{ lemma: "arriver", of: "arrive", rules: ["verb_er"], entries: [{ word: "arriver", pos: "verbe", meanings: ["to arrive"] }] }],
  },
  a: {
    found: true,
    match: "accent_folded",
    entries: [{ word: "à", pos: "prép", meanings: ["to"] }],
    forms: [{ lemma: "avoir", of: "a", rules: ["irregular_verb"], entries: [{ word: "avoir", pos: "verbe", meanings: ["to have"] }] }],
  },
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
      return json(200, { schema_version: "dictionary_lookup_v1", word, normalized: word, found: !!a?.found, match: a?.match ?? "", entries: a?.entries ?? [], forms: a?.forms ?? [] });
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
  // The panel is sticky to the bottom edge. Where the text starts at the fold of a phone that clamps it onto the text's first
  // lines (a tap there hit the panel or the save bar, not the word), so it only sticks once it has something to show, and a
  // result is scrolled into view.
  it("is not sticky until it shows a result, and brings the result into view", async () => {
    serve(status("ready"));
    const into = vi.fn();
    Element.prototype.scrollIntoView = into;
    page();
    const panel = await screen.findByRole("region", { name: "Look up a word" });
    await screen.findByText(/Click or tap a word/);
    expect(panel.classList.contains("idle")).toBe(true);
    expect(into).not.toHaveBeenCalled();
    // An answer that is already on screen must not move the page: a double-click's second click would land elsewhere
    // (the first-use walk saw "Click" of the panel's own text selected instead of the word).
    const rect = vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({ top: 100 } as DOMRect);
    caretAt("rendre");
    fireEvent.click(screen.getByTestId("fr"));
    await screen.findByText("to give back");
    expect(panel.classList.contains("idle")).toBe(false);
    expect(into).not.toHaveBeenCalled();
    // An answer wholly below the screen is brought in.
    rect.mockReturnValue({ top: window.innerHeight + 50 } as DOMRect);
    caretAt("l’eau");
    fireEvent.click(screen.getByTestId("fr"));
    await screen.findByText("water");
    expect(into).toHaveBeenCalledWith({ block: "nearest" });
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });
  // Near the bottom edge the first click of a double-click opens the answer, and the panel (now sticky) lies over that line:
  // the second click then hit the panel and the word was never selected (found by the first-use walk, dictionary file on).
  it("lets clicks through the new answer for a moment, so the second click of a double-click reaches the word", async () => {
    serve(status("ready"));
    page();
    const panel = await screen.findByRole("region", { name: "Look up a word" });
    await screen.findByText(/Click or tap a word/);
    expect(panel.classList.contains("settling")).toBe(false);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      caretAt("rendre");
      fireEvent.click(screen.getByTestId("fr"));
      await vi.waitFor(() => expect(panel.classList.contains("settling")).toBe(true));
      await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
      expect(panel.classList.contains("settling")).toBe(false);
      expect(panel.classList.contains("idle")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
    const css = readFileSync("src/components/WordLookup.css", "utf8");
    expect(css).toMatch(/\.word-lookup-panel\.settling\s*\{[^}]*pointer-events:\s*none/);
  });
  // The second click of a double-click can follow the first within a millisecond, before any effect has run: the class has to be
  // in the very first render of the answer (a real browser blocked step 19 of the first-use walk when it came a render later).
  it("the first render of a new answer already carries the settling class", async () => {
    serve(status("ready"));
    page();
    const panel = await screen.findByRole("region", { name: "Look up a word" });
    await screen.findByText(/Click or tap a word/);
    const seen: string[] = [];
    // every class value the panel had, in order: each record's old value is the class before that change
    const mo = new MutationObserver((records) => records.forEach((r) => seen.push(r.oldValue ?? "")));
    mo.observe(panel, { attributes: true, attributeFilter: ["class"], attributeOldValue: true });
    try {
      caretAt("rendre");
      fireEvent.click(screen.getByTestId("fr"));
      await screen.findByText("to give back");
      await new Promise((r) => setTimeout(r, 0));
      mo.takeRecords().forEach((r) => seen.push(r.oldValue ?? ""));
      seen.push(panel.className);
      // idle, then settling at once; never a plain clickable panel before settling
      expect(seen.slice(0, 2)).toEqual(["word-lookup-panel idle", "word-lookup-panel settling"]);
    } finally {
      mo.disconnect();
    }
  });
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
    expect(calls).toContain("/api/dictionary/lookup?word=rendre&before=veulent");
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
    expect(calls).toContain("/api/dictionary/lookup?word=l%E2%80%99eau&before=rendre");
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
    expect(card.textContent).toContain("local spelling rules (plurals, feminine forms, verb endings) lead to no entry");
    expect(card.querySelector("ol")).toBeNull();
  });

  it("names the base word and the rule when a word-form rule found it", async () => {
    serve(status("ready"));
    page();
    await screen.findByText(/3 entries/);
    caretAt("arrive");
    fireEvent.click(screen.getByTestId("fr"));
    const card = await screen.findByRole("group", { name: "Meaning of arrive" });
    expect(card.textContent).toContain("“arrive” is not in the dictionary as written");
    expect(card.textContent).toContain("A form of “arriver”");
    expect(within(card).getByText("-er verb ending")).toBeTruthy();
    expect(within(card).getByText("to arrive")).toBeTruthy();
  });

  it("shows every base word when the rules allow several, and says so", async () => {
    serve(status("ready"));
    page();
    await screen.findByText(/3 entries/);
    caretAt("Ils");
    fireEvent.click(screen.getByTestId("fr"));
    const card = await screen.findByRole("group", { name: "Meaning of Ils" });
    expect(card.textContent).toContain("any of these 2 words");
    expect(card.textContent).toContain("A form of “il”");
    expect(card.textContent).toContain("A form of “ilre”");
    expect(within(card).getByText("plural")).toBeTruthy();
    expect(within(card).getByText("-re verb ending")).toBeTruthy();
    expect(card.querySelectorAll(".word-lookup-entry")).toHaveLength(2);
  });

  it("says when a found word may also be a form of another word, in Chinese too", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-CN");
    serve(status("ready"));
    page();
    await screen.findByText(/3 条/);
    const input = screen.getByRole("textbox", { name: "要查的词" });
    fireEvent.change(input, { target: { value: "a" } });
    fireEvent.submit(input.closest("form")!);
    const card = await screen.findByRole("group", { name: "a 的释义" });
    expect(card.textContent).toContain("忽略重音后找到了“à”");
    expect(card.textContent).toContain("“a”也可能是另一个词的变形");
    expect(card.textContent).toContain("“avoir”的变形");
    expect(within(card).getByText("不规则动词表")).toBeTruthy();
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
    await waitFor(() => expect(calls).toContain("/api/dictionary/lookup?word=rendre+l%E2%80%99eau&before=veulent"));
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

  // F37E-002: a selection or a typed query of punctuation only (a double-clicked comma, «) is not a word: nothing is
  // asked, and a sentence says why instead of "not in the dictionary".
  it("does not look up punctuation only, and says it is not a word", async () => {
    const calls = serve(status("ready"));
    page();
    await screen.findByText(/3 entries/);
    const node = screen.getByTestId("fr").firstChild as Text;
    const sel = window.getSelection()!;
    const range = document.createRange();
    range.setStart(node, TEXT.indexOf("."));
    range.setEnd(node, TEXT.indexOf(".") + 1);
    sel.removeAllRanges();
    sel.addRange(range);
    fireEvent.click(screen.getByTestId("fr"));
    expect(screen.getByText("“.” is punctuation, not a word: click or select a word.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Look up the selected text" }));
    expect(screen.getByText("“.” is punctuation, not a word: click or select a word.")).toBeTruthy();
    const box = screen.getByRole("textbox", { name: "Word to look up" });
    fireEvent.change(box, { target: { value: " « , » " } });
    fireEvent.submit(box.closest("form")!);
    expect(screen.getByText("“« , »” is punctuation, not a word: click or select a word.")).toBeTruthy();
    expect(calls.filter((c) => c.includes("/lookup"))).toEqual([]);
    expect(screen.queryByRole("alert")).toBeNull();
    // A word next to punctuation is still looked up.
    fireEvent.change(box, { target: { value: "rendre" } });
    fireEvent.submit(box.closest("form")!);
    await screen.findByRole("group", { name: "Meaning of rendre" });
    expect(screen.queryByText(/is punctuation/)).toBeNull();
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
    await waitFor(() => expect(calls).toContain("/api/dictionary/lookup?word=rendre&before=veulent"));
  });

  it("is in Chinese when the interface is", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-CN");
    serve(status("disabled", "", 0));
    page();
    expect(await screen.findByText(/还没有设置词典文件/)).toBeTruthy();
    expect(screen.getByRole("region", { name: "查词" })).toBeTruthy();
  });
});

// Reading and Listening are both kept mounted, each with its own lookup panel: the type-a-word
// field must not share one element id (a duplicate id breaks the label of the second field).
describe("WordLookup ids", () => {
  it("gives each mounted panel its own field id, each labelled", async () => {
    serve(status("ready"));
    render(
      <LocaleProvider>
        <WordLookup>
          <p lang="fr">Un texte.</p>
        </WordLookup>
        <WordLookup>
          <p lang="fr">Un autre texte.</p>
        </WordLookup>
      </LocaleProvider>,
    );
    await waitFor(() => expect(document.querySelectorAll(".word-lookup-form input").length).toBe(2));
    const ids = [...document.querySelectorAll(".word-lookup-form input")].map((i) => i.id);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) expect(document.querySelectorAll(`label[for="${CSS.escape(id)}"]`).length).toBe(1);
  });
});
