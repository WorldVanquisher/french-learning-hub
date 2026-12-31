// Dictation round over saved example sentences in Vocabulary, against a
// read-only fake of GET /vocabulary and a fake speech engine: only "Listen
// once" and a box before Check, the saved sentence and the word comparison
// after it, an end list with "go over these again". Nothing is sent or stored.
// Synthetic French only.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "../i18n";
import { SectionShownContext } from "../speech/frenchVoice";
import { installSpeech, voice } from "../test/fakeSpeech";
import type { VocabularyItem } from "../types/vocabulary";
import { buildDictationRound, buildRound, takeTurns } from "./cloze";
import { VocabularyBook } from "./Vocabulary";
import { resetVocabularyMemory } from "./vocabularyMemory";

beforeEach(() => resetVocabularyMemory());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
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
  const calls: { method: string }[] = [];
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/saved-phrases") return new Response(JSON.stringify({ schema_version: "saved_phrases_v1", rule: "r", saved: 0, items: [] }), { status: 200, headers: { "Content-Type": "application/json" } }); // not part of what this test reads
    calls.push({ method: (init?.method ?? "GET").toUpperCase() });
    if (url.pathname === "/api/vocabulary") return json({ schema_version: "vocabulary_v1", rule: "r", query: "", tokens: [], saved: items.length, items });
    if (url.pathname === "/api/mistake-notebook/concepts")
      return json({ rule: "concept_kind_view_v1", kind: "vocabulary", query: "", tokens: [], classified: 0, truncated: false, concepts: [] });
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  return calls;
}
const renderBook = () => render(<LocaleProvider><VocabularyBook /></LocaleProvider>);
const tick = (term: string) => fireEvent.click(screen.getByRole("checkbox", { name: `Include ${term} in a cloze round` }));
const dictateButton = () => screen.getByRole("button", { name: /Dictate these sentences/ });
const thomas = voice("Thomas", "fr-FR", true);
const startRound = async (...terms: string[]) => {
  await screen.findByRole("list", { name: "Saved terms" });
  terms.forEach(tick);
  fireEvent.click(dictateButton());
  return screen.findByRole("region", { name: "Dictation round" });
};
const typeAndCheck = (typed: string) => {
  const box = screen.getByRole("textbox", { name: "What you heard" });
  fireEvent.change(box, { target: { value: typed } });
  fireEvent.submit(box.closest("form")!);
};

describe("round picking is shared (K1)", () => {
  it("takeTurns lets saved words take turns beyond ten, for both rounds", () => {
    const cands = [
      ...Array.from({ length: 8 }, (_, i) => ({ key: `a${i}`, group: "a", terms: ["mot"], sentence: `Le mot a${i}.` })),
      ...Array.from({ length: 8 }, (_, i) => ({ key: `b${i}`, group: "b", terms: ["mot"], sentence: `Le mot b${i}.` })),
    ];
    const dictation = buildDictationRound(cands);
    const cloze = buildRound(cands);
    expect(dictation.sentences).toHaveLength(10);
    expect(dictation.leftOut).toBe(6);
    expect(dictation.sentences.map((s) => s.key)).toEqual(cloze.questions.map((q) => q.key));
    expect(dictation.sentences.slice(0, 4).map((s) => s.key)).toEqual(["a0", "b0", "a1", "b1"]);
    expect(takeTurns([{ group: "x" }]).leftOut).toBe(0);
  });
  it("skips an empty sentence and a repeated one, but not a sentence without the word", () => {
    const r = buildDictationRound([
      { key: "1", terms: ["x"], sentence: null },
      { key: "2", terms: ["x"], sentence: "  " },
      { key: "3", terms: ["zzz"], sentence: "Une phrase." },
      { key: "4", terms: ["zzz"], sentence: "Une phrase." },
    ]);
    expect(r.sentences.map((s) => s.key)).toEqual(["3"]);
    expect(r.skipped).toBe(2);
  });
});

describe("Vocabulary dictation", () => {
  it("is off until a word is ticked, and starts only with a local French voice (K1, K3)", async () => {
    installSpeech([thomas]);
    serve(base());
    renderBook();
    await screen.findByRole("list", { name: "Saved terms" });
    expect(dictateButton()).toBeDisabled();
    tick("apporter");
    expect(dictateButton()).toBeEnabled();
    expect(dictateButton()).toHaveTextContent("1 ticked");
  });

  it("gives no start without a local French voice and says why in the reading explanation's words (K3)", async () => {
    installSpeech([voice("Google français", "fr-FR", false, true)]);
    serve(base());
    renderBook();
    await screen.findByRole("list", { name: "Saved terms" });
    tick("apporter");
    expect(dictateButton()).toBeDisabled();
    const why = document.querySelector("[data-dictation=no-voice]")!;
    expect(why.textContent).toMatch(/^No local French voice was found in this browser/);
    // the same sentence the Listen buttons give
    expect(document.querySelector("[data-say-unavailable]")!.textContent).toBe(why.textContent);
    fireEvent.click(dictateButton());
    expect(screen.queryByRole("region", { name: "Dictation round" })).toBeNull();
  });

  it("says the browser cannot speak when there is no speech synthesis at all (K3)", async () => {
    serve(base());
    renderBook();
    await screen.findByRole("list", { name: "Saved terms" });
    expect(dictateButton()).toBeDisabled();
    expect(document.querySelector("[data-dictation=no-voice]")!.textContent).toMatch(/cannot read text aloud/);
  });

  it("before Check the sentence is nowhere: not on the page, not in a name, not in the DOM (K2)", async () => {
    const synth = installSpeech([thomas]);
    serve(base());
    renderBook();
    const round = await startRound("été");
    expect(round.innerHTML).not.toMatch(/Elle a été|contente|très/);
    expect(within(round).getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual([
      "← End the dictation round and return to my vocabulary",
      "Listen once",
      "Check",
    ]);
    expect(screen.getByRole("textbox", { name: "What you heard" })).toHaveFocus();
    fireEvent.click(within(round).getByRole("button", { name: "Listen once" }));
    expect(synth.spoken.map((u) => u.text)).toEqual(["Elle a été très contente."]);
    expect(within(round).getByRole("button", { name: "Stop" })).toBeInTheDocument();
    expect(round.innerHTML).not.toMatch(/Elle a été|contente|très/);
  });

  it("before Check the sentence is not in the whole document either: the hidden word list is not kept (K2)", async () => {
    installSpeech([thomas]);
    serve(base());
    renderBook();
    expect(await screen.findByText("Elle a été très contente.")).toBeInTheDocument(); // the list shows it before the round
    await startRound("été");
    expect(document.body.innerHTML).not.toMatch(/Elle a été|contente|très/);
    const hits = [...document.querySelectorAll("*")].filter((el) =>
      [...el.attributes].some((a) => /Elle a été|contente/.test(a.value)),
    );
    expect(hits).toHaveLength(0);
    // after leaving the round the list is back, with the sentence
    fireEvent.click(screen.getByRole("button", { name: /End the dictation round/ }));
    expect(await screen.findByText("Elle a été très contente.")).toBeInTheDocument();
  });

  it("after Check shows the original, where the words differ, no grade, and can listen again (K2)", async () => {
    const synth = installSpeech([thomas]);
    serve(base());
    renderBook();
    const round = await startRound("été");
    fireEvent.click(within(round).getByRole("button", { name: "Listen once" }));
    typeAndCheck("Elle a etait tres contente");
    expect(synth.spoken).toEqual([]); // checking stops the reading
    const result = document.querySelector("[data-dictation=result]") as HTMLElement;
    expect(document.querySelector("[data-dictation=original]")).toHaveTextContent("Elle a été très contente.");
    expect(result.querySelectorAll(".dictation-differences li").length).toBeGreaterThan(0);
    expect(result).toHaveTextContent("été");
    expect(result).toHaveTextContent("etait");
    // the catalog's fixed notes are about the hints ("can be wrong") and "nothing is scored"
    const text = (result.textContent ?? "").replace(/they can be wrong/, "").replace(/Nothing is scored or saved/, "");
    expect(text).not.toMatch(/correct|incorrect|wrong|mistake|score|points|mastered|✓|✗/i);
    expect(screen.getByRole("button", { name: "Finish" })).toHaveFocus();
    fireEvent.click(within(result).getByRole("button", { name: "Listen to this sentence: Elle a été très contente." }));
    expect(synth.spoken.map((u) => u.text)).toEqual(["Elle a été très contente."]);
  });

  it("says no difference when the words are the same (capitals and punctuation aside) (K2)", async () => {
    installSpeech([thomas]);
    serve(base());
    await (async () => { renderBook(); await startRound("été"); })();
    typeAndCheck("elle a été très contente");
    expect(document.querySelector("[data-dictation=result] [role=status]")).toHaveTextContent("No difference in the words.");
    expect(document.querySelector(".dictation-differences")).toBeNull();
  });

  it("lists the differing sentences at the end and goes over only those again, within the round (K4)", async () => {
    installSpeech([thomas]);
    serve(base());
    renderBook();
    await startRound("apporter", "été");
    // three sentences, in list order (up to ten no turns are needed): 11, 12, 21
    typeAndCheck("Il va apporter du pain."); // same
    fireEvent.click(screen.getByRole("button", { name: "Next sentence" }));
    typeAndCheck("Ils apportent du vin"); // same
    fireEvent.click(screen.getByRole("button", { name: "Next sentence" }));
    typeAndCheck("Elle a ete tres contente."); // differs
    fireEvent.click(screen.getByRole("button", { name: "Finish" }));
    expect(screen.getByRole("heading", { name: "Round finished: 3 sentences" })).toHaveFocus();
    const list = document.querySelector("[data-dictation=differed]") as HTMLElement;
    expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Elle a été très contente."]);
    fireEvent.click(within(list).getByRole("button", { name: "Go over these sentences again (1)" }));
    expect(screen.getByText("Sentence 1 of 1")).toBeInTheDocument();
    expect(document.querySelector("[data-dictation=result]")).toBeNull();
    expect(screen.getByRole("textbox", { name: "What you heard" })).toHaveValue("");
    typeAndCheck("Elle a été très contente.");
    fireEvent.click(screen.getByRole("button", { name: "Finish" }));
    expect(screen.getByText("No sentence showed a difference in the words.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Go over these/ })).toBeNull();
  });

  it("stops reading on Next, on ending the round, and when the page unmounts (K4)", async () => {
    const synth = installSpeech([thomas]);
    serve(base());
    const view = renderBook();
    const round = await startRound("été");
    fireEvent.click(within(round).getByRole("button", { name: "Listen once" }));
    expect(synth.spoken).toHaveLength(1);
    fireEvent.click(within(round).getByRole("button", { name: /End the dictation round/ }));
    expect(synth.spoken).toEqual([]);
    await screen.findByRole("list", { name: "Saved terms" });
    fireEvent.click(dictateButton());
    fireEvent.click(await screen.findByRole("button", { name: "Listen once" }));
    expect(synth.spoken).toHaveLength(1);
    view.unmount();
    expect(synth.spoken).toEqual([]);
  });

  it("stops reading when the workbench switches to another section while the round is open (K4)", async () => {
    const synth = installSpeech([thomas]);
    serve(base());
    const ui = (shown: boolean) => (
      <LocaleProvider>
        <SectionShownContext.Provider value={shown}>
          <VocabularyBook />
        </SectionShownContext.Provider>
      </LocaleProvider>
    );
    const view = render(ui(true));
    await startRound("été");
    fireEvent.click(screen.getByRole("button", { name: "Listen once" }));
    expect(synth.spoken).toHaveLength(1);
    view.rerender(ui(false));
    expect(synth.spoken).toEqual([]);
  });

  it("starts nothing when no ticked word has a saved sentence, and says so (K1)", async () => {
    installSpeech([thomas]);
    serve(base());
    renderBook();
    await screen.findByRole("list", { name: "Saved terms" });
    tick("amener");
    fireEvent.click(dictateButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("No sentence to dictate for the ticked words");
    expect(screen.queryByRole("region", { name: "Dictation round" })).toBeNull();
  });

  it("sends no write and stores nothing in the browser (K4)", async () => {
    installSpeech([thomas]);
    const calls = serve(base());
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    renderBook();
    await startRound("été");
    typeAndCheck("autre chose");
    fireEvent.click(screen.getByRole("button", { name: "Finish" }));
    fireEvent.click(screen.getByRole("button", { name: /Go over these sentences again/ }));
    fireEvent.click(screen.getByRole("button", { name: /End the dictation round/ }));
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
    expect(setItem).not.toHaveBeenCalled();
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it("runs in Chinese too (K2)", async () => {
    window.localStorage.setItem("flh.ui-locale.v1", "zh-CN");
    installSpeech([thomas]);
    serve(base());
    renderBook();
    await screen.findByRole("list", { name: "收藏的词" });
    fireEvent.click(screen.getByRole("checkbox", { name: "把 été 加入填空练习" }));
    fireEvent.click(screen.getByRole("button", { name: "听写这些句子（已勾选 1 个）" }));
    const round = await screen.findByRole("region", { name: "听写练习" });
    expect(within(round).getByRole("button", { name: "听一遍" })).toBeInTheDocument();
    expect(round.innerHTML).not.toMatch(/Elle a été/);
    const box = screen.getByRole("textbox", { name: "你听到的内容" });
    fireEvent.change(box, { target: { value: "Elle a ete" } });
    fireEvent.submit(box.closest("form")!);
    expect(document.querySelector("[data-dictation=original]")).toHaveTextContent("Elle a été très contente.");
  });
});

describe("K5 small fixes", () => {
  it("shows a kind tag as a word in Chinese", async () => {
    window.localStorage.setItem("flh.ui-locale.v1", "zh-CN");
    installSpeech([thomas]);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    serve([]);
    const prior = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/mistake-notebook/concepts")
        return json({ rule: "concept_kind_view_v1", kind: "vocabulary", query: "", tokens: [], classified: 1, truncated: false, concepts: [
          { concept_id: 5, target: "boulot", pedagogical_intent: "vocabulary", supporting_unit_count: 1, state: "active", scope: "", identity_features: {}, kinds: ["vocabulary", "grammar", "autre"], reason: null },
        ] });
      return (prior as typeof fetch)(input, init);
    }) as unknown as typeof fetch;
    renderBook();
    await waitFor(() => expect(document.querySelectorAll(".tag").length).toBe(3));
    expect([...document.querySelectorAll(".tag")].map((e) => e.textContent)).toEqual(["词汇", "语法", "autre"]);
  });

  it("a link-styled button is left-aligned when its text wraps (the repeated-mistakes rows)", () => {
    const css = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
    const rule = /^button\.link-button \{([^}]*)\}/m.exec(css);
    expect(rule?.[1]).toMatch(/text-align:\s*left/);
  });
});
