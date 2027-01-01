// "Mark my saved words" in Reading (FLHR7 F7A): off by default, reads the saved
// list only when switched on, marks the passage only (never questions, answers
// or evidence), shows the stored content and a link to the source record.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "../i18n";
import { installSpeech, voice } from "../test/fakeSpeech";
import { Reading } from "./Reading";
import { authoredExercise, lessonView, segments } from "../test/readingFixture";
import type { VocabularyItem, VocabularyList } from "../types/vocabulary";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

const item = (id: number, target: string, extra: Partial<VocabularyItem["examples"][number]> = {}): VocabularyItem => ({
  concept_id: id,
  saved: true,
  saved_at: "t",
  first_saved_at: "t",
  concept: { id, target, pedagogical_intent: "vocabulary", scope: "s", identity_features: {}, state: "active" },
  review_units: 1,
  examples: [
    {
      unit_id: id, entry_id: 40 + id, extraction_id: 1, extraction_version: 1, saved_at: "t", status: "current", newer_extraction: false,
      term: target, kind: "vocabulary", meaning: `sens de ${target}`, meanings: { en: `meaning of ${target}`, zh: null }, sentence: `Phrase avec ${target}.`, extractor: "x",
      source: { entry_id: 40 + id, original_input: `ma question sur ${target}`, original_context: "", created_at: "t" },
      ...extra,
    },
  ],
});
const list = (items: VocabularyItem[]): VocabularyList => ({ schema_version: "vocabulary_v1", rule: "r", query: "", tokens: [], saved: items.length, items });

type Opts = { vocab?: VocabularyList | "fail" | Promise<VocabularyList>; view?: ReturnType<typeof lessonView> };
function serve(opts: Opts) {
  const calls: string[] = [];
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push(`${method} ${url.pathname}`);
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    const gen = { enabled: true, generator: "g" };
    if (url.pathname === "/api/vocabulary") {
      if (opts.vocab === "fail") return json(500, { error: "boom" });
      return json(200, await (opts.vocab ?? list([])));
    }
    const view = opts.view ?? lessonView();
    if (url.pathname === "/api/reading/lessons") return json(200, { generation: gen, lessons: [{ lesson: view.lesson, passage_version: 1, paragraphs: view.passage.segments.length, state: view.state }] });
    if (url.pathname === "/api/reading/examples") return json(200, { pack: "p", notice: "n", examples: [] });
    if (url.pathname === "/api/reading/lessons/1") return json(200, { ...view, generation: gen });
    return json(200, {});
  }) as unknown as typeof fetch;
  return calls;
}

async function open(onOpenRecord?: (id: number) => void) {
  render(
    <LocaleProvider>
      <Reading onOpenRecord={onOpenRecord} />
    </LocaleProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: /visite d'entretien/ }));
  return await screen.findByRole("region", { name: "Passage" });
}
const toggle = () => screen.getByRole("checkbox", { name: /Mark my saved words/ });
const marked = (root: HTMLElement) => [...root.querySelectorAll(".saved-mark")].map((b) => b.textContent);

describe("Reading: mark my saved words", () => {
  it("is off by default and does not read the saved list until switched on (K2)", async () => {
    const calls = serve({ vocab: list([item(1, "chaudière")]) });
    const passage = await open();
    expect((toggle() as HTMLInputElement).checked).toBe(false);
    expect(marked(passage)).toEqual([]);
    expect(calls.some((c) => c.includes("/vocabulary"))).toBe(false);
    fireEvent.click(toggle());
    await waitFor(() => expect(marked(passage).length).toBeGreaterThan(0));
    expect(calls.filter((c) => c.includes("/vocabulary"))).toEqual(["GET /api/vocabulary"]);
    expect(calls.filter((c) => !c.startsWith("GET"))).toEqual([]);
    fireEvent.click(toggle());
    expect(marked(passage)).toEqual([]);
  });

  it("marks whole words regardless of case/accents and says verb forms may be missed (K1, K4)", async () => {
    serve({ vocab: list([item(1, "chaudiere"), item(2, "rendez vous")]) });
    const passage = await open();
    expect(screen.getByText(/Verb forms and plurals you did not save may be missed/)).toBeTruthy();
    fireEvent.click(toggle());
    await waitFor(() => expect(marked(passage)).toContain("chaudière"));
    expect(marked(passage)).toContain("rendez-vous");
  });

  it("opens the stored content and a working source link by click and by keyboard (K2)", async () => {
    serve({ vocab: list([item(1, "chaudière")]) });
    const onOpen = vi.fn();
    const passage = await open(onOpen);
    fireEvent.click(toggle());
    const first = await within(passage).findAllByRole("button", { name: /Saved word: chaudière/ });
    expect(first[0].tagName).toBe("BUTTON"); // focusable, Enter/Space activate a button
    expect(first[0].getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(first[0]);
    expect(first[0].getAttribute("aria-expanded")).toBe("true");
    const detail = within(passage).getByRole("group", { name: "Saved word chaudière" });
    expect(detail.textContent).toContain("meaning of chaudière");
    expect(detail.textContent).toContain("Phrase avec chaudière.");
    expect(detail.textContent).toContain("ma question sur chaudière");
    fireEvent.click(within(detail).getByRole("button", { name: "Open record #41" }));
    expect(onOpen).toHaveBeenCalledWith(41);
    fireEvent.keyDown(detail, { key: "Escape" });
    expect(within(passage).queryByRole("group", { name: /Saved word/ })).toBeNull();
  });

  it("shows the example whose term was marked, not just the first one, and closes on Escape from the mark (review)", async () => {
    const base = item(1, "rendez-vous");
    const second = { ...base.examples[0], unit_id: 99, entry_id: 77, term: "chaudière", meaning: "sens deux", meanings: { en: "second meaning", zh: null }, sentence: "Phrase deux.", source: { entry_id: 77, original_input: "ma deuxième question", original_context: "", created_at: "t" } };
    serve({ vocab: list([{ ...base, examples: [base.examples[0], second] }]) });
    const onOpen = vi.fn();
    const passage = await open(onOpen);
    fireEvent.click(toggle());
    const mark = (await within(passage).findAllByRole("button", { name: /Saved word: chaudière/ }))[0];
    fireEvent.click(mark);
    const detail = within(passage).getByRole("group", { name: "Saved word chaudière" });
    expect(detail.textContent).toContain("second meaning");
    expect(detail.textContent).toContain("ma deuxième question");
    expect(detail.textContent).not.toContain("meaning of rendez-vous");
    fireEvent.click(within(detail).getByRole("button", { name: "Open record #77" }));
    expect(onOpen).toHaveBeenCalledWith(77);
    mark.focus();
    fireEvent.keyDown(mark, { key: "Escape" });
    expect(within(passage).queryByRole("group", { name: /Saved word/ })).toBeNull();
  });

  it("never marks questions, answers or evidence quotes, before or after reveal (K3)", async () => {
    serve({ vocab: list([item(1, "chaudière"), item(2, "Moreau"), item(3, "gardienne")]) });
    const passage = await open();
    fireEvent.click(toggle());
    await waitFor(() => expect(marked(passage).length).toBeGreaterThan(0));
    const exercise = screen.getByRole("region", { name: /exercise/i });
    expect(exercise.querySelectorAll(".saved-mark, mark")).toHaveLength(0);
    expect(exercise.textContent).toContain("Moreau"); // the question does contain a saved word, unmarked
    fireEvent.click(screen.getByRole("button", { name: /Reveal answers and evidence/ }));
    expect(exercise.querySelectorAll(".saved-mark, mark")).toHaveLength(0);
    // an evidence highlight is one plain mark, with no saved-word button inside or overlapping it
    fireEvent.click(screen.getAllByRole("button", { name: /Show in the passage \(p1\)/ })[0]);
    const cited = passage.querySelector(".cited")!;
    expect(cited.querySelectorAll("mark")).toHaveLength(1);
    // the paragraph's wording is shown once and unchanged, whatever was saved inside the cited excerpt
    expect(cited.querySelector(".french")!.textContent).toBe(segments[0].text);
    expect(cited.querySelector("mark")!.querySelector(".saved-mark")).toBeNull();
    expect(cited.querySelector("mark")!.textContent).toBe("la chaudière de votre appartement doit être révisée avant l'hiver");
  });

  it("keeps the passage readable and offers retry when the list cannot be read (K4)", async () => {
    serve({ vocab: "fail" });
    const passage = await open();
    fireEvent.click(toggle());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not read your saved words");
    expect(passage.textContent).toContain(segments[0].text);
    expect(marked(passage)).toEqual([]);
    expect(within(alert).getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("says so when there are no saved words, and when the list is larger than the cap (K4)", async () => {
    serve({ vocab: list([]) });
    await open();
    fireEvent.click(toggle());
    expect(await screen.findByText(/no saved words yet/)).toBeTruthy();
    cleanup();
    window.history.replaceState(null, "", "/"); // a fresh start, not a reload (ST-002 reopens the lesson)
    const many = Array.from({ length: 2003 }, (_, i) => item(i + 1, `mot${i}x`));
    serve({ vocab: list(many) });
    await open();
    fireEvent.click(toggle());
    expect(await screen.findByText(/only the first 2000 of 2003 terms are marked/)).toBeTruthy();
  });

  it("does not read the list and disables the switch when the passage is empty (K4)", async () => {
    const view = lessonView({ passage: { id: 1, version: 1, segments: [{ id: "p1", text: "  " }], created_at: "t" }, exercises: [authoredExercise()] });
    const calls = serve({ vocab: list([item(1, "chaudière")]), view });
    await open();
    expect((toggle() as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(toggle());
    expect(screen.getByText(/The passage is empty/)).toBeTruthy();
    expect(calls.some((c) => c.includes("/vocabulary"))).toBe(false);
  });

  it("shows the Chinese text in the Chinese locale (K4)", async () => {
    window.localStorage.setItem("flh.ui-locale.v1", "zh-CN");
    serve({ vocab: list([item(1, "chaudière")]) });
    render(
      <LocaleProvider>
        <Reading />
      </LocaleProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: /visite d'entretien/ }));
    const box = await screen.findByRole("checkbox", { name: /在文章中标出我收藏的词/ });
    expect(screen.getByText(/变位和复数形式可能漏标/)).toBeTruthy();
    fireEvent.click(box);
    await waitFor(() => expect(document.querySelectorAll(".saved-mark").length).toBeGreaterThan(0));
  });
});

describe("Reading: hearing the saved example", () => {
  it("offers Listen only inside the opened detail, reads the saved sentence, and stops when it closes", async () => {
    const synth = installSpeech([voice("Thomas", "fr-FR", true)]);
    serve({ vocab: list([item(1, "chaudière")]) });
    const passage = await open();
    fireEvent.click(toggle());
    const mark = (await within(passage).findAllByRole("button", { name: /Saved word: chaudière/ }))[0];
    expect(screen.queryByRole("button", { name: /Listen/ })).toBeNull();
    fireEvent.click(mark);
    const detail = within(passage).getByRole("group", { name: "Saved word chaudière" });
    expect(screen.getAllByRole("button", { name: /Listen/ })).toHaveLength(1);
    fireEvent.click(within(detail).getByRole("button", { name: "Listen to this sentence: Phrase avec chaudière." }));
    expect(synth.spoken.map((u) => u.text)).toEqual(["Phrase avec chaudière."]);
    fireEvent.keyDown(detail, { key: "Escape" });
    expect(synth.spoken).toEqual([]);
    expect(screen.queryByRole("button", { name: /Listen|Stop reading/ })).toBeNull();
  });
});

describe("Reading: the opened detail (FLHR18 markfix)", () => {
  it("does not come back when the switch is turned off and on again (M1)", async () => {
    serve({ vocab: list([item(1, "chaudière")]) });
    const passage = await open();
    fireEvent.click(toggle());
    fireEvent.click((await within(passage).findAllByRole("button", { name: /Saved word: chaudière/ }))[0]);
    expect(within(passage).getAllByRole("group", { name: "Saved word chaudière" })).toHaveLength(1);
    fireEvent.click(toggle());
    expect(within(passage).queryByRole("group", { name: /Saved word/ })).toBeNull();
    fireEvent.click(toggle());
    await within(passage).findAllByRole("button", { name: /Saved word: chaudière/ });
    expect(within(passage).queryByRole("group", { name: /Saved word/ })).toBeNull();
  });

  it("keeps one detail open in the whole passage: opening another closes the first (M2)", async () => {
    const synth = installSpeech([voice("Thomas", "fr-FR", true)]);
    serve({ vocab: list([item(1, "chaudière"), item(2, "Moreau")]) });
    const passage = await open();
    fireEvent.click(toggle());
    const marks = await within(passage).findAllByRole("button", { name: /Saved word:/ });
    expect(marks.length).toBeGreaterThan(1);
    const second = marks.find((m) => m.closest("p") !== marks[0].closest("p"))!;
    expect(second).toBeDefined();
    fireEvent.click(marks[0]);
    fireEvent.click(within(within(passage).getByRole("group", { name: /Saved word/ })).getByRole("button", { name: /Listen to this sentence/ }));
    expect(synth.spoken).toHaveLength(1);
    fireEvent.click(second);
    expect(within(passage).getAllByRole("group", { name: /Saved word/ })).toHaveLength(1);
    expect(marks[0]).toHaveAttribute("aria-expanded", "false");
    expect(second).toHaveAttribute("aria-expanded", "true");
    expect(synth.spoken).toEqual([]);
    // The same mark again closes it.
    fireEvent.click(second);
    expect(within(passage).queryByRole("group", { name: /Saved word/ })).toBeNull();
  });

  it("puts the focus back on the mark when Escape or Close is used inside the detail (M3)", async () => {
    serve({ vocab: list([item(1, "chaudière")]) });
    const passage = await open();
    fireEvent.click(toggle());
    const mark = (await within(passage).findAllByRole("button", { name: /Saved word: chaudière/ }))[0];
    for (const how of ["escape", "close"]) {
      fireEvent.click(mark);
      const detail = within(passage).getByRole("group", { name: "Saved word chaudière" });
      const inside = within(detail).getByRole("button", { name: "Close" });
      inside.focus();
      if (how === "escape") fireEvent.keyDown(inside, { key: "Escape" });
      else fireEvent.click(inside);
      expect(within(passage).queryByRole("group", { name: /Saved word/ })).toBeNull();
      expect(document.activeElement).toBe(mark);
    }
  });

  it("puts the focus on the switch when the mark that opened the detail is gone (M3)", async () => {
    serve({ vocab: list([item(1, "chaudière")]) });
    const passage = await open();
    fireEvent.click(toggle());
    const mark = (await within(passage).findAllByRole("button", { name: /Saved word: chaudière/ }))[0];
    fireEvent.click(mark);
    const close = within(passage).getByRole("button", { name: "Close" });
    close.focus();
    mark.remove(); // the mark is no longer in the page (e.g. an evidence highlight now covers it)
    fireEvent.click(close);
    expect(document.activeElement).toBe(toggle());
  });
});
