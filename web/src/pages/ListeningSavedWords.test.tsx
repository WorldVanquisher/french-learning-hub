// "Mark my saved words" in a Listening transcript (FLHR16 F16B): the same
// switch and marks as Reading, shown only on the full transcript the learner
// opens after revealing the answers. Off by default; the saved list is read
// only once it is on. Questions, answers, evidence lines, the script a reader
// may open before answering, and dictation are never marked.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "../i18n";
import { completed, lesson, material, segments } from "../test/listeningFixture";
import type { ListeningLesson } from "../types/listening";
import type { VocabularyItem, VocabularyList } from "../types/vocabulary";
import { findMarks } from "./reading/vocabMarks";
import { Listening } from "./Listening";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

const item = (id: number, target: string): VocabularyItem => ({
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
    },
  ],
});
const list = (items: VocabularyItem[]): VocabularyList => ({ schema_version: "vocabulary_v1", rule: "r", query: "", tokens: [], saved: items.length, items });

function serve(l: ListeningLesson, vocab: VocabularyList | "fail" = list([])) {
  const calls: string[] = [];
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push(`${method} ${url.pathname}`);
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    const gen = l.generation;
    const view = { ...l, notification: { enabled: false, channel: null } };
    if (url.pathname === "/api/vocabulary") return vocab === "fail" ? json(500, { error: "boom" }) : json(200, vocab);
    if (url.pathname === "/api/listening/materials")
      return json(200, { generation: gen, materials: [{ material: l.material, transcript_version: 1, segment_count: segments.length, latest_exercise: null, state: l.state, in_playlist: false }] });
    if (url.pathname === `/api/listening/materials/${l.material.id}`) return json(200, view);
    if (url.pathname === "/api/listening/daily") return json(404, { error: "off" });
    if (url.pathname === "/api/listening/scripts") return json(200, { pack: "p", scripts: [] });
    return json(200, {});
  }) as unknown as typeof fetch;
  return calls;
}

async function openLesson(l: ListeningLesson, vocab?: VocabularyList | "fail") {
  const calls = serve(l, vocab);
  render(
    <LocaleProvider>
      <Listening />
    </LocaleProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: l.material.title }));
  await screen.findByRole("region", { name: "Listening exercise" });
  return calls;
}

const toggle = () => screen.getByRole("checkbox", { name: /Mark my saved words/ });
const marked = (root: HTMLElement) => [...root.querySelectorAll(".saved-mark")].map((b) => b.textContent);
const withExercise = () => lesson({ exercises: [completed()], state: "prepared" });
async function revealAndOpenTranscript() {
  fireEvent.click(screen.getByRole("button", { name: "Reveal answers and evidence" }));
  fireEvent.click(screen.getByRole("button", { name: "Show the full transcript" }));
  return screen.getByRole("region", { name: "Full transcript" });
}

describe("Listening: mark my saved words in the transcript", () => {
  it("is off by default, never read before it is switched on, and marks only the full transcript", async () => {
    const calls = await openLesson(withExercise(), list([item(1, "bibliothèque"), item(2, "justificatif de domicile")]));
    // Before the reveal there is no switch and the saved list is untouched.
    expect(screen.queryByRole("checkbox", { name: /Mark my saved words/ })).toBeNull();
    const full = await revealAndOpenTranscript();
    expect((toggle() as HTMLInputElement).checked).toBe(false);
    expect(marked(full)).toEqual([]);
    expect(calls.some((c) => c.includes("/vocabulary"))).toBe(false);

    fireEvent.click(toggle());
    await waitFor(() => expect(marked(full)).toEqual(["bibliothèque", "justificatif de domicile"]));
    expect(calls.filter((c) => c.includes("/vocabulary"))).toEqual(["GET /api/vocabulary"]);
    expect(calls.filter((c) => !c.startsWith("GET"))).toEqual([]);

    // The questions, the reference answers and the cited evidence lines stay plain.
    const region = screen.getByRole("region", { name: "Listening exercise" });
    for (const g of screen.getAllByRole("group", { name: /Reference for question/ })) expect(marked(g)).toEqual([]);
    expect(marked(region).length).toBe(2); // only the two in the transcript
    for (const q of region.querySelectorAll("li, label")) expect(q.querySelector(".saved-mark")).toBeNull();
  });

  it("opens a card with the stored meaning and the source record, and closes with Escape", async () => {
    const opened: number[] = [];
    serve(withExercise(), list([item(1, "bibliothèque")]));
    render(
      <LocaleProvider>
        <Listening onOpenRecord={(id) => opened.push(id)} />
      </LocaleProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: material.title }));
    await screen.findByRole("region", { name: "Listening exercise" });
    const full = await revealAndOpenTranscript();
    fireEvent.click(toggle());
    const mark = await within(full).findByRole("button", { name: "Saved word: bibliothèque" });
    fireEvent.click(mark);
    expect(mark).toHaveAttribute("aria-expanded", "true");
    const card = within(full).getByRole("group", { name: "Saved word bibliothèque" });
    expect(within(card).getByText(/meaning of bibliothèque/)).toBeInTheDocument();
    fireEvent.click(within(card).getByRole("button", { name: "Open record #41" }));
    expect(opened).toEqual([41]);
    fireEvent.keyDown(mark, { key: "Escape" });
    expect(within(full).queryByRole("group", { name: "Saved word bibliothèque" })).toBeNull();
  });

  it("keeps one card open in the whole transcript and returns the focus to the mark when it closes (FLHR18)", async () => {
    await openLesson(withExercise(), list([item(1, "bibliothèque"), item(2, "justificatif de domicile")]));
    const full = await revealAndOpenTranscript();
    fireEvent.click(toggle());
    const first = await within(full).findByRole("button", { name: "Saved word: bibliothèque" });
    const second = within(full).getByRole("button", { name: "Saved word: justificatif de domicile" });
    fireEvent.click(first);
    fireEvent.click(second);
    expect(within(full).getAllByRole("group", { name: /Saved word/ })).toHaveLength(1);
    expect(first).toHaveAttribute("aria-expanded", "false");
    const close = within(within(full).getByRole("group", { name: /Saved word/ })).getByRole("button", { name: "Close" });
    close.focus();
    fireEvent.click(close);
    expect(document.activeElement).toBe(second);
    fireEvent.click(second);
    fireEvent.click(toggle());
    fireEvent.click(toggle());
    await within(full).findByRole("button", { name: "Saved word: bibliothèque" });
    expect(within(full).queryByRole("group", { name: /Saved word/ })).toBeNull();
  });

  it("says so when the saved list cannot be read, and leaves the transcript as it was", async () => {
    await openLesson(withExercise(), "fail");
    const full = await revealAndOpenTranscript();
    fireEvent.click(toggle());
    expect(await screen.findByRole("alert")).toHaveTextContent(/Could not read your saved words/);
    expect(marked(full)).toEqual([]);
    expect(within(full).getByText(segments[1].text)).toBeInTheDocument();
  });

  it("offers no switch and marks nothing in the script a reader opens before answering", async () => {
    const script = lesson({
      material: { ...material, source_kind: "authored_script", video_id: null, source_url: null, pack_script_id: "s1" },
      exercises: [{ ...completed(), generator: "authored:x" }],
      state: "prepared",
    });
    const calls = await openLesson(script, list([item(1, "bibliothèque")]));
    fireEvent.click(screen.getByRole("button", { name: /Show the script to the person/ }));
    const reader = screen.getByRole("region", { name: "Script to read aloud" });
    expect(within(reader).getByText(/bibliothèque/)).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /Mark my saved words/ })).toBeNull();
    expect(reader.querySelector(".saved-mark")).toBeNull();
    expect(calls.some((c) => c.includes("/vocabulary"))).toBe(false);
  });
});

// Counts how often a paragraph of the transcript is drawn again (not how long it takes).
const drawn = vi.hoisted(() => ({ n: 0 }));
vi.mock("./reading/SavedWordMarks", async (importOriginal) => {
  const m = await importOriginal<typeof import("./reading/SavedWordMarks")>();
  return {
    ...m,
    SavedWordText: (props: Parameters<typeof m.SavedWordText>[0]) => {
      drawn.n += 1;
      return m.SavedWordText(props);
    },
  };
});

describe("Listening: marking cost", () => {
  it("does not draw the transcript again when one letter is typed in an answer (counted, not timed)", async () => {
    const long = Array.from({ length: 40 }, (_, n) => ({
      index: n + 1,
      start_seconds: null,
      text: `Ligne ${n} : ${Array.from({ length: 5 }, (_, k) => `mot${(n + k) % 50}`).join(" ")}, la bibliothèque ouvre samedi.`,
    }));
    const vocab = list(Array.from({ length: 50 }, (_, i) => item(i + 1, `mot${i}`)));
    const base = withExercise();
    await openLesson({ ...base, transcript: { ...base.transcript!, segments: long } }, vocab);
    const full = await revealAndOpenTranscript();
    fireEvent.click(toggle());
    await waitFor(() => expect(marked(full).length).toBe(200));
    const answer = screen.getByLabelText("Your answer to question 2");
    const before = drawn.n;
    expect(before).toBeGreaterThanOrEqual(long.length); // the marked transcript was drawn
    fireEvent.change(answer, { target: { value: "a" } });
    expect((answer as HTMLTextAreaElement | HTMLInputElement).value).toBe("a");
    // Memoised transcript: a keystroke re-renders the exercise, not the 40 marked lines.
    expect(drawn.n - before).toBe(0);
  }, 20000);

  it("opening and closing a card draws only the lines concerned, not the whole transcript (counted)", async () => {
    const long = Array.from({ length: 40 }, (_, n) => ({
      index: n + 1,
      start_seconds: null,
      text: `Ligne ${n} : ${Array.from({ length: 5 }, (_, k) => `mot${(n + k) % 50}`).join(" ")}, la bibliothèque ouvre samedi.`,
    }));
    const vocab = list(Array.from({ length: 50 }, (_, i) => item(i + 1, `mot${i}`)));
    const base = withExercise();
    await openLesson({ ...base, transcript: { ...base.transcript!, segments: long } }, vocab);
    const full = await revealAndOpenTranscript();
    fireEvent.click(toggle());
    await waitFor(() => expect(marked(full).length).toBe(200));
    const buttons = [...full.querySelectorAll<HTMLElement>(".saved-mark")];
    const before = drawn.n;
    fireEvent.click(buttons[0]);
    expect(within(full).getAllByRole("group", { name: /Saved word/ })).toHaveLength(1);
    expect(drawn.n - before).toBeLessThanOrEqual(2); // not the 40 lines
    const afterOpen = drawn.n;
    fireEvent.click(buttons[buttons.length - 1]); // another line: the first closes
    expect(within(full).getAllByRole("group", { name: /Saved word/ })).toHaveLength(1);
    expect(drawn.n - afterOpen).toBeLessThanOrEqual(2);
  }, 20000);

  // Not a stopwatch: a wall-clock bound goes red when the machine is loaded. The
  // work is counted instead. findMarks indexes the terms by first word, so it
  // must (1) read each term once, (2) normalise each word of the text and of the
  // terms once, and (3) cost the same per line however many lines or terms there
  // are. A scan of every term at every position (terms x words) breaks all three.
  it("finds 500 saved words in a long transcript with work linear in the text (counted, not timed)", () => {
    const words = Array.from({ length: 500 }, (_, i) => `mot${i}`);
    const makeTerms = (n: number) => words.slice(0, n).map((w, i) => ({ term: i % 5 === 0 ? `${w} mot${i + 1}` : w, id: String(i) }));
    const makeLines = (n: number) => Array.from({ length: n }, (_, k) => `Ligne ${k} : ${words.slice(k % 400, (k % 400) + 25).join(" ")}, la bibliothèque ouvre samedi.`);
    const measure = (nTerms: number, nLines: number) => {
      const terms = makeTerms(nTerms);
      let termReads = 0;
      const counted = terms.map((t) => ({
        get term() { termReads++; return t.term; },
        id: t.id,
      }));
      const lines = makeLines(nLines);
      const calls = { normalize: 0, test: 0, get: 0 };
      const spies = [
        vi.spyOn(String.prototype, "normalize").mockImplementation(function (this: string, ...a) { calls.normalize++; return origNormalize.apply(this, a as []); }),
        vi.spyOn(RegExp.prototype, "test").mockImplementation(function (this: RegExp, s: string) { calls.test++; return origTest.call(this, s); }),
        vi.spyOn(Map.prototype, "get").mockImplementation(function (this: Map<unknown, unknown>, k: unknown) { calls.get++; return origGet.call(this, k); }),
      ];
      let found = 0;
      try {
        for (const l of lines) found += findMarks(l, counted).length;
      } finally {
        spies.forEach((s) => s.mockRestore());
      }
      return { ...calls, termReads, found, lines: nLines };
    };
    const origNormalize = String.prototype.normalize;
    const origTest = RegExp.prototype.test;
    const origGet = Map.prototype.get;

    const one = measure(500, 200);
    const two = measure(500, 400);
    console.log(`findMarks counted: 500 terms x 200 lines ${JSON.stringify(one)}; x 400 lines ${JSON.stringify(two)}`);
    expect(one.found).toBeGreaterThan(0);
    // (1) every term is read once per call (one call per line), never per position.
    expect(one.termReads).toBe(500 * 200);
    expect(two.termReads).toBe(500 * 400);
    // (2)+(3) doubling the lines doubles the work: no term x text growth.
    expect(two.normalize).toBeLessThanOrEqual(one.normalize * 2 + 2);
    expect(two.test).toBeLessThanOrEqual(one.test * 2 + 2);
    expect(two.get).toBeLessThanOrEqual(one.get * 2 + 2);
    // Per line: the 500 terms are normalised (<= 2 words each), the text words once
    // (<= 40 words per line), the index is asked once per word and the gap pattern
    // only for a phrase whose first word matched.
    expect(one.normalize / one.lines).toBeLessThanOrEqual(500 * 2 + 40);
    expect(one.get / one.lines).toBeLessThanOrEqual(500 + 40 * 2);
    // Lower bound: the first-word index really is used. Without it (a scan of all
    // terms at each position) nothing above changes, since term reads, normalising
    // and gap tests all stay the same, but the per-word index lookups disappear.
    expect(one.get / one.lines).toBeGreaterThanOrEqual(500 + 25);
    expect(one.test / one.lines).toBeLessThanOrEqual(40);
    // Phrases do match here (mot5 mot6 ...), so the gap pattern is really exercised.
    expect(one.test).toBeGreaterThan(0);
  });
});

describe("Listening: saved-word marks, edge cases", () => {
  it("an empty transcript disables the switch and never reads the saved list", async () => {
    const base = withExercise();
    const calls = await openLesson({ ...base, transcript: { ...base.transcript!, segments: [{ index: 1, start_seconds: null, text: "   " }] } }, list([item(1, "bibliothèque")]));
    await revealAndOpenTranscript();
    expect(toggle()).toBeDisabled();
    expect(screen.getByText("The transcript is empty: nothing to mark.")).toBeInTheDocument();
    fireEvent.click(toggle());
    expect(calls.some((c) => c.includes("/vocabulary"))).toBe(false);
  });

  it("matches ignoring accents and both apostrophes, and says so when nothing is saved", async () => {
    await openLesson(withExercise(), list([item(1, "bibliotheque"), item(2, "n’hésitez pas"), item(3, "l’inscription")]));
    const full = await revealAndOpenTranscript();
    fireEvent.click(toggle());
    await waitFor(() => expect(marked(full)).toEqual(["bibliothèque", "L'inscription", "n'hésitez pas"]));
  });

  it("with an empty saved list says nothing is marked", async () => {
    await openLesson(withExercise(), list([]));
    const full = await revealAndOpenTranscript();
    fireEvent.click(toggle());
    expect(await screen.findByText("You have no saved words yet, so nothing is marked.")).toBeInTheDocument();
    expect(marked(full)).toEqual([]);
  });

  it("closing and reopening the transcript keeps the switch and the marks", async () => {
    await openLesson(withExercise(), list([item(1, "bibliothèque")]));
    await revealAndOpenTranscript();
    fireEvent.click(toggle());
    await screen.findByRole("button", { name: "Saved word: bibliothèque" });
    fireEvent.click(screen.getByRole("button", { name: "Hide the transcript" }));
    expect(screen.queryByRole("checkbox", { name: /Mark my saved words/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show the full transcript" }));
    expect((toggle() as HTMLInputElement).checked).toBe(true);
    await screen.findByRole("button", { name: "Saved word: bibliothèque" });
  });

  it("switching it off removes the marks and leaves the text", async () => {
    await openLesson(withExercise(), list([item(1, "bibliothèque")]));
    const full = await revealAndOpenTranscript();
    fireEvent.click(toggle());
    await screen.findByRole("button", { name: "Saved word: bibliothèque" });
    fireEvent.click(toggle());
    expect(marked(full)).toEqual([]);
    expect(full.textContent).toContain("la nouvelle bibliothèque qui ouvre samedi");
  });
});
