// Cloze round in Vocabulary against a read-only fake of GET /vocabulary: the
// learner ticks words (none by default), types the missing word, presses
// Check, and is told only how the answer compares with the saved sentence.
// Nothing is sent or stored. Synthetic French only.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "../i18n";
import { installSpeech, voice } from "../test/fakeSpeech";
import type { VocabularyItem } from "../types/vocabulary";
import { VocabularyBook } from "./Vocabulary";
import { resetVocabularyMemory } from "./vocabularyMemory";

beforeEach(() => resetVocabularyMemory());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

const example = (unit: number, term: string | null, sentence: string | null) => ({
  unit_id: unit, entry_id: unit, extraction_id: unit, extraction_version: 1, saved_at: "2026-11-21T08:00:00Z",
  status: "current" as const, newer_extraction: false, term, kind: "vocabulary", meaning: "m", meanings: { en: "m", zh: null },
  sentence, extractor: "stub", source: null,
});
const item = (id: number, target: string, examples: ReturnType<typeof example>[]): VocabularyItem => ({
  concept_id: id, saved: true, saved_at: "2026-11-21T08:00:00Z", first_saved_at: "2026-11-21T08:00:00Z",
  concept: { id, target, pedagogical_intent: "vocabulary", scope: "", identity_features: {}, state: "active" },
  review_units: examples.length, examples,
});
const base = (): VocabularyItem[] => [
  item(1, "apporter", [example(11, "apporter", "Il va apporter du pain."), example(12, "apporter", "Ils apportent du vin.")]),
  item(2, "été", [example(21, "été", "Elle a été très contente.")]),
  item(3, "amener", [example(31, "amener", null)]),
];

function serve(items: VocabularyItem[]) {
  const calls: { method: string; path: string }[] = [];
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.pathname === "/api/saved-phrases") return new Response(JSON.stringify({ schema_version: "saved_phrases_v1", rule: "r", saved: 0, items: [] }), { status: 200, headers: { "Content-Type": "application/json" } }); // not part of what this test reads
    calls.push({ method, path: url.pathname });
    if (url.pathname === "/api/vocabulary")
      return json({ schema_version: "vocabulary_v1", rule: "r", query: "", tokens: [], saved: items.length, items });
    if (url.pathname === "/api/mistake-notebook/concepts")
      return json({ rule: "concept_kind_view_v1", kind: "vocabulary", query: "", tokens: [], classified: 0, truncated: false, concepts: [] });
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  return calls;
}

const renderBook = () =>
  render(
    <LocaleProvider>
      <VocabularyBook />
    </LocaleProvider>,
  );
const tick = (term: string) => fireEvent.click(screen.getByRole("checkbox", { name: `Include ${term} in a cloze round` }));
const startButton = () => screen.getByRole("button", { name: /Start a cloze round/ });
const startRound = async (...terms: string[]) => {
  await screen.findByRole("list", { name: "Saved terms" });
  terms.forEach(tick);
  fireEvent.click(startButton());
  return screen.findByRole("region", { name: "Cloze round" });
};
const answer = (typed: string) => {
  const box = screen.getByRole("textbox", { name: "Missing word" });
  fireEvent.change(box, { target: { value: typed } });
  fireEvent.submit(box.closest("form")!);
};

describe("Vocabulary cloze", () => {
  it("names the blank in the interface language, not as French (a screen reader would read it with a French voice)", async () => {
    installSpeech([voice("Thomas", "fr-FR", true)]);
    serve(base());
    renderBook();
    const round = await startRound("apporter");
    const hidden = within(round).getByText("(blank)");
    expect(hidden.closest("[lang]")).toHaveAttribute("lang", "en");
    expect(round.querySelector('[data-cloze="sentence"]')).toHaveAttribute("lang", "fr");
  });

  it("starts with no word ticked, and the start button waits for a tick (K2)", async () => {
    serve(base());
    renderBook();
    await screen.findByRole("list", { name: "Saved terms" });
    for (const c of screen.getAllByRole("checkbox", { name: /Include .* in a cloze round/ })) expect(c).not.toBeChecked();
    expect(startButton()).toBeDisabled();
    expect(startButton()).toHaveTextContent("0 ticked");
    tick("apporter");
    expect(startButton()).toBeEnabled();
    expect(startButton()).toHaveTextContent("1 ticked");
  });

  it("shows the sentence with a blank, reveals only after Check, and keeps focus moving by keyboard (K2, K3)", async () => {
    serve(base());
    renderBook();
    await startRound("apporter", "été");
    // apporter has two examples: the inflected one is skipped; été has one
    const sentence = () => document.querySelector("[data-cloze=sentence]")!;
    expect(sentence()).toHaveTextContent("Il va ＿＿＿＿(blank) du pain.");
    expect(sentence()).not.toHaveTextContent("apporter");
    expect(screen.getByText("Sentence 1 of 2")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Missing word" })).toHaveFocus();
    expect(document.querySelector("[data-cloze=result]")).toBeNull();
    expect(within(screen.getByRole("region", { name: "Cloze round" })).queryByText(/Il va apporter du pain/)).toBeNull();
    answer("apporter");
    const result = document.querySelector("[data-cloze=result]") as HTMLElement;
    expect(within(result).getByRole("status")).toHaveTextContent("Same as the original sentence.");
    expect(document.querySelector("[data-cloze=original]")).toHaveTextContent("Il va apporter du pain.");
    expect(result).toHaveTextContent("Other wordings may also be right");
    // the list behind (hidden) is not part of the round
    expect(document.querySelector("section.vocabulary")).toHaveAttribute("hidden");
    const next = screen.getByRole("button", { name: "Next sentence" });
    expect(next).toHaveFocus();
    fireEvent.click(next);
    // focus lands on the answer box of the next sentence, emptied
    expect(sentence()).toHaveTextContent("Elle a ＿＿＿＿(blank) très contente.");
    expect(screen.getByRole("textbox", { name: "Missing word" })).toHaveFocus();
    expect(screen.getByRole("textbox", { name: "Missing word" })).toHaveValue("");
    answer("ete");
    expect(document.querySelector("[data-result]")).toHaveAttribute("data-result", "accentOrCase");
    expect(document.querySelector("[data-result]")).toHaveTextContent("Differs from the original only in accents or capitals.");
    fireEvent.click(screen.getByRole("button", { name: "Finish" }));
    expect(screen.getByRole("heading", { name: "Round finished: 2 sentences" })).toHaveFocus();
    expect(screen.getByText("Nothing from this round was saved.")).toBeInTheDocument();
    expect(document.querySelector("[data-cloze=skipped]")).toHaveTextContent("1 saved examples were left out");
  });

  it("says different, shows the original, and never says right, wrong, score or mastered (K3)", async () => {
    serve(base());
    renderBook();
    await startRound("apporter");
    answer("amener");
    expect(document.querySelector("[data-result]")).toHaveTextContent("Different from the original sentence.");
    const result = document.querySelector("[data-cloze=result]")!;
    expect(result).toHaveTextContent("Il va apporter du pain.");
    // the fixed note says "nothing is scored"; everything else is a comparison
    const text = (result.textContent ?? "").replace(/nothing is scored or saved/, "");
    expect(text).not.toMatch(/correct|incorrect|wrong|right answer|score|points|mastered|✓|✗/i);
    answer("apporter"); // already checked: a second submit changes nothing
    expect(document.querySelector("[data-result]")).toHaveTextContent("Different from the original sentence.");
  });

  it("runs in Chinese too (K3)", async () => {
    window.localStorage.setItem("flh.ui-locale.v1", "zh-CN");
    serve(base());
    renderBook();
    await screen.findByRole("list", { name: "收藏的词" });
    fireEvent.click(screen.getByRole("checkbox", { name: "把 apporter 加入填空练习" }));
    fireEvent.click(screen.getByRole("button", { name: "开始填空（已勾选 1 个）" }));
    await screen.findByRole("region", { name: "填空练习" });
    const box = screen.getByRole("textbox", { name: "缺失的词" });
    fireEvent.change(box, { target: { value: "amener" } });
    fireEvent.submit(box.closest("form")!);
    expect(document.querySelector("[data-result]")).toHaveTextContent("和原句不同。");
    expect(document.querySelector("[data-cloze=result]")).toHaveTextContent("别的写法也可能是对的");
    expect(screen.getByRole("button", { name: "完成" })).toHaveFocus();
  });

  it("takes at most ten sentences and says how many were left out (K2)", async () => {
    const items = [item(1, "mot", Array.from({ length: 13 }, (_, i) => example(100 + i, "mot", `Un mot numéro ${i}.`)))];
    serve(items);
    renderBook();
    await startRound("mot");
    expect(screen.getByText("Sentence 1 of 10")).toBeInTheDocument();
    expect(document.querySelector("[data-cloze=left-out]")).toHaveTextContent("3 more usable sentences were left out");
  });

  it("starts nothing when no ticked word has a usable sentence, and says so (K1)", async () => {
    serve(base());
    renderBook();
    await screen.findByRole("list", { name: "Saved terms" });
    tick("amener");
    fireEvent.click(startButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("No cloze sentence for the ticked words");
    expect(screen.queryByRole("region", { name: "Cloze round" })).toBeNull();
    await waitFor(() => expect(startButton()).toHaveFocus());
  });

  it("ending the round returns to the list with focus on the start button, and a new round starts clean (K4)", async () => {
    serve(base());
    renderBook();
    await startRound("apporter");
    answer("apporter");
    fireEvent.click(screen.getByRole("button", { name: /End the cloze round/ }));
    await waitFor(() => expect(startButton()).toHaveFocus());
    fireEvent.click(startButton());
    await screen.findByRole("region", { name: "Cloze round" });
    expect(screen.getByRole("textbox", { name: "Missing word" })).toHaveValue("");
    expect(document.querySelector("[data-cloze=result]")).toBeNull();
  });

  it("sends no write, stores nothing in the browser (K4)", async () => {
    const calls = serve(base());
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const cookie = vi.spyOn(document, "cookie", "set");
    renderBook();
    await startRound("apporter", "été");
    answer("faux");
    fireEvent.click(screen.getByRole("button", { name: "Next sentence" }));
    answer("été");
    fireEvent.click(screen.getByRole("button", { name: "Finish" }));
    fireEvent.click(screen.getByRole("button", { name: /End the cloze round/ }));
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
    expect(setItem).not.toHaveBeenCalled();
    expect(cookie).not.toHaveBeenCalled();
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it("is not part of the public demo (K4)", () => {
    const files = [resolve(process.cwd(), "src/PublicDemoApp.tsx"), ...readdirSync(resolve(process.cwd(), "src/demo")).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f)).map((f) => resolve(process.cwd(), "src/demo", f))];
    for (const f of files) expect(readFileSync(f, "utf8"), f).not.toMatch(/pages\/Vocabulary|pages\/cloze|VocabularyCloze/);
  });
});

describe("Vocabulary: hearing words and sentences (local French voice only)", () => {
  const thomas = voice("Thomas", "fr-FR", true);
  const listen = (text: string) => ({ name: `Listen to this sentence: ${text}` });

  it("offers Listen for each saved word and example sentence, and reads one at a time", async () => {
    const synth = installSpeech([thomas]);
    serve(base());
    renderBook();
    await screen.findByRole("list", { name: "Saved terms" });
    fireEvent.click(screen.getByRole("button", { name: "Listen to this word: apporter" }));
    expect(synth.spoken.map((u) => u.text)).toEqual(["apporter"]);
    fireEvent.click(screen.getByRole("button", { name: listen("Il va apporter du pain.").name }));
    expect(synth.spoken.map((u) => u.text)).toEqual(["Il va apporter du pain."]);
    expect(screen.getByRole("button", { name: "Stop reading: Il va apporter du pain." })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Listen to this word: apporter" })).toBeInTheDocument();
    for (const name of ["Listen to this word: été", "Listen to this word: amener", listen("Ils apportent du vin.").name, listen("Elle a été très contente.").name])
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Stop reading: Il va apporter du pain." }));
    expect(synth.spoken).toEqual([]);
  });

  it("stops when a new round starts, and shows no Listen before Check", async () => {
    const synth = installSpeech([thomas]);
    serve(base());
    renderBook();
    await screen.findByRole("list", { name: "Saved terms" });
    fireEvent.click(screen.getByRole("button", { name: listen("Elle a été très contente.").name }));
    expect(synth.spoken).toHaveLength(1);
    tick("été");
    fireEvent.click(startButton());
    const round = await screen.findByRole("region", { name: "Cloze round" });
    expect(synth.spoken).toEqual([]);
    expect(within(round).queryByRole("button", { name: /Listen/ })).toBeNull();
    expect(round.innerHTML).not.toMatch(/Listen|Elle a été/);
    answer("été");
    const heard = within(round).getByRole("button", { name: listen("Elle a été très contente.").name });
    fireEvent.click(heard);
    expect(synth.spoken.map((u) => u.text)).toEqual(["Elle a été très contente."]);
    fireEvent.click(within(round).getByRole("button", { name: /Finish/ }));
    expect(synth.spoken).toEqual([]);
  });

  it("stops when the round is left", async () => {
    const synth = installSpeech([thomas]);
    serve(base());
    renderBook();
    const round = await startRound("été");
    answer("été");
    fireEvent.click(within(round).getByRole("button", { name: listen("Elle a été très contente.").name }));
    expect(synth.spoken).toHaveLength(1);
    fireEvent.click(within(round).getByRole("button", { name: /End the cloze round/ }));
    expect(synth.spoken).toEqual([]);
  });

  it("explains a missing voice once for the whole list, and not at all inside the round before Check", async () => {
    installSpeech([voice("Google français", "fr-FR", false, true)]);
    serve(base());
    renderBook();
    await screen.findByRole("list", { name: "Saved terms" });
    expect(screen.queryByRole("button", { name: /Listen/ })).toBeNull();
    // The Listen buttons explain once; the dictation start has its own note beside it (VocabularyDictation.test.tsx).
    expect(document.querySelectorAll("[data-say-unavailable]")).toHaveLength(1);
    expect(document.querySelectorAll("[data-dictation=no-voice]")).toHaveLength(1);
  });
});
