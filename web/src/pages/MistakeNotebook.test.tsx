// Mistake Notebook v1 in the private workbench, against a stateful fake server:
// items from all four skills (as the backend resolves them from stored source
// items), explicit retry marks, a retry session across skills, exact source
// links into the skill views, the Grammar/Vocabulary views and a record's
// source line.
import { StrictMode } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import PublicDemoApp from "../PublicDemoApp";
import { RecordSource } from "../components/RecordSource";
import { LocaleProvider } from "../i18n";
import { sourceOpen, type KindConcept, type NotebookItem } from "../types/notebook";
import type { SpeakingExerciseView } from "../types/speaking";
import type { WritingTaskView } from "../types/writing";
import { MistakeNotebook } from "./MistakeNotebook";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

const base = { capture_id: "c", saved_at: "2026-11-09T10:00:00Z", explanation_zh: "原因", hint_en: null, hint_zh: null, retry: { marked: false, since: null },
  source_status: "resolved" as const, reference_origin: "generated" as const, generator: "openai:fake-model:feedback_v1", latest_version: null };
const ITEMS: NotebookItem[] = [
  {
    ...base,
    entry_id: 41,
    skill: "speaking",
    source: { type: "speaking_improvement", record_id: 9, item: 1, attempt: null },
    title: "Répondre à une invitation",
    prompt: "Votre amie Léa vous a laissé un message…",
    category: "grammar",
    quote: "je suis arrivé vers midi et demi",
    reference: "j'arriverai vers midi et demi",
    explanation_en: "A future arrival needs the future tense.",
    hint_en: "Which tense describes an arrival that has not happened yet?",
    hint_zh: "应该用哪个时态？",
    link: { speaking_exercise_id: 2, speaking_take_id: 3, speaking_take_number: 1, speaking_transcript_id: 7, speaking_transcript_version: 1, speaking_feedback_id: 9 },
    record: { original_input: "« je suis arrivé » → « j'arriverai »", original_context: "Speaking exercise #2" },
  },
  {
    ...base,
    entry_id: 40,
    skill: "writing",
    source: { type: "writing_correction", record_id: 500, item: 1, attempt: null },
    title: "Répondre à une invitation (courriel)",
    prompt: "Votre collègue Sophie vous invite…",
    category: "grammar",
    quote: "Je suis arrivé vers 20 heures",
    reference: "J'arriverai vers 20 heures",
    explanation_en: "Future tense for a future arrival.",
    hint_en: "The party is on Saturday.",
    hint_zh: "聚会在周六。",
    link: { writing_task_id: 1, writing_draft_id: 101, writing_draft_version: 1, writing_feedback_id: 500 },
    record: { original_input: "« Je suis arrivé » → « J'arriverai »", original_context: "Writing task #1" },
  },
  {
    ...base,
    entry_id: 39,
    skill: "reading",
    source: { type: "reading_item", record_id: 5, item: 2, attempt: "Le lundi." },
    reference_origin: "authored",
    generator: "authored:reading_pack_v1",
    title: "Piscine municipale : horaires d'été",
    prompt: "Quel jour la piscine est-elle fermée ?",
    category: "detail",
    quote: null,
    reference: "Le mardi.",
    explanation_en: "Paragraph 2 says Tuesday.",
    link: { reading_lesson_id: 4, reading_passage_version: 1, reading_exercise_id: 5 },
    record: { original_input: "J'ai confondu lundi et mardi.", original_context: "Reading lesson #4" },
  },
  {
    ...base,
    entry_id: 38,
    skill: "listening",
    source: { type: "listening_item", record_id: 100, item: 2, attempt: null },
    title: "Annonce en gare",
    prompt: "Combien de minutes de retard ?",
    category: "detail",
    quote: null,
    reference: "Vingt minutes.",
    explanation_en: "Segment 1 says twenty.",
    link: { listening_material_id: 7, listening_exercise_id: 100, listening_transcript_version: 1 },
    record: { original_input: "J'ai entendu « dix ».", original_context: "Listening exercise" },
  },
];
const CONCEPTS: Record<string, KindConcept[]> = {
  grammar: [{ concept_id: 11, target: "accord du participe passé", pedagogical_intent: "grammar", scope: "", state: "active", class: "grammar", reason: null, kinds: ["grammar"], supporting_unit_count: 2, match_tier: "browse" }],
  vocabulary: [{ concept_id: 12, target: "apporter", pedagogical_intent: "vocabulary", scope: "", state: "active", class: "vocabulary", reason: null, kinds: ["vocabulary"], supporting_unit_count: 1, match_tier: "browse" }],
  unclassified: [
    { concept_id: 13, target: "venir au futur", pedagogical_intent: "grammar", scope: "", state: "active", class: "unclassified", reason: "mixed_kinds", kinds: ["grammar", "vocabulary"], supporting_unit_count: 2, match_tier: "browse" },
  ],
};

const writingTask = (): WritingTaskView => ({
  task: { id: 1, title: "Répondre à une invitation (courriel)", prompt: "Votre collègue Sophie vous invite…", requirements: [], word_min: 60, word_max: 90, origin: "authored", prompt_id: "wr-invitation-anniversaire", created_at: "t" },
  drafts: [
    { id: 101, version: 1, text: "Je suis arrivé vers 20 heures.", word_count: 6, created_at: "t" },
    { id: 102, version: 2, text: "J'arriverai vers 20 heures.", word_count: 5, created_at: "t" },
  ],
  feedback: [],
  requests: [],
  generation: { enabled: false, generator: null },
  word_convention: "w",
});
const speakingExercise = (): SpeakingExerciseView => ({
  exercise: { id: 2, prompt_id: "sp-invitation-reponse", title: "Répondre à une invitation", situation: "Votre amie Léa…", requirements: ["Remerciez Léa."], seconds_min: 30, seconds_max: 90, created_at: "t", prompt_set: "flh_speaking_prompts_v1", content_fingerprint: "f".repeat(64), pack_status: "current" },
  takes: [
    { id: 3, number: 1, audio_source: "none", audio_mime: null, audio_bytes: null, audio_sha256: null, duration_ms: null, created_at: "t" },
    { id: 4, number: 2, audio_source: "none", audio_mime: null, audio_bytes: null, audio_sha256: null, duration_ms: null, created_at: "t" },
  ],
  transcriptions: [],
  transcription_requests: [],
  transcripts: [
    { id: 7, take_id: 3, version: 1, text: "Salut Léa, je suis arrivé vers midi et demi.", word_count: 9, origin: "typed", transcription_id: null, created_at: "t" },
    { id: 8, take_id: 3, version: 2, text: "Salut Léa, je suis arrivé vers midi.", word_count: 7, origin: "corrected", transcription_id: null, created_at: "t" },
    { id: 9, take_id: 4, version: 1, text: "Salut Léa, j'arriverai vers midi et demi.", word_count: 7, origin: "typed", transcription_id: null, created_at: "t" },
  ],
  feedback: [],
  feedback_requests: [],
  example_transcript: "",
  providers: { transcription: { enabled: false, name: null }, feedback: { enabled: false, name: null } },
  limits: { max_audio_bytes: 8 << 20, max_duration_ms: 120_000, accepted_types: ["audio/webm"], max_transcript_chars: 2000, max_takes: 20, max_transcript_versions: 10 },
  word_convention: "w",
});

type Call = { method: string; path: string; search: string; body: string };
function serve(items: NotebookItem[]) {
  const calls: Call[] = [];
  const state = items.map((it) => ({ ...it, retry: { ...it.retry } }));
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    const body = String(init?.body ?? "");
    calls.push({ method, path: url.pathname, search: url.search, body });
    const p = url.pathname;
    let m: RegExpExecArray | null;
    if (p === "/api/mistake-notebook/items" && method === "GET") {
      const skill = url.searchParams.get("skill");
      const marked = url.searchParams.get("marked") === "true";
      return json(200, { items: state.filter((it) => (!skill || it.skill === skill) && (!marked || it.retry.marked)), unlinked_notice: "n" });
    }
    if ((m = /^\/api\/mistake-notebook\/items\/(\d+)\/retry$/.exec(p)) && method === "PUT") {
      const it = state.find((x) => x.entry_id === Number(m![1]))!;
      const marked = (JSON.parse(body) as { marked: boolean }).marked;
      const changed = it.retry.marked !== marked;
      it.retry = { marked, since: "t" };
      return json(200, { item: it, changed });
    }
    if (p === "/api/mistake-notebook/concepts") {
      const kind = url.searchParams.get("kind")!;
      const q = url.searchParams.get("q") ?? "";
      const rows = CONCEPTS[kind].filter((c) => c.target.includes(q));
      return json(200, { rule: "concept_kind_view_v1", kind, query: q, tokens: [], classified: 3, truncated: false, concepts: rows });
    }
    if ((m = /^\/api\/entries\/(\d+)\/source$/.exec(p))) {
      const it = state.find((x) => x.entry_id === Number(m![1]));
      return json(200, it ? { entry_id: it.entry_id, linked: true, item: it } : { entry_id: Number(m[1]), linked: false, notice: "n" });
    }
    if (p === "/api/writing/tasks/1") return json(200, writingTask());
    if (p === "/api/writing/prompts") return json(200, { set: "s", notice: "n", prompts: [] });
    if (p === "/api/writing/tasks") return json(200, { tasks: [], generation: { enabled: false, generator: null } });
    if (p === "/api/speaking/exercises/2") return json(200, speakingExercise());
    if (p === "/api/speaking/prompts") return json(200, { set: "s", notice: "n", prompts: [], providers: speakingExercise().providers, limits: speakingExercise().limits });
    if (p === "/api/speaking/exercises") return json(200, { exercises: [], providers: speakingExercise().providers });
    if (p.startsWith("/api/knowledge-library/concepts/")) return json(404, { error: "concept not found" });
    if (p === "/api/knowledge-library/concepts")
      return json(200, { schema_version: "knowledge_library_search_v1", query: "", tokens: [], state: "all", limit: 20, total_matches: 0, truncated: false, results: [] });
    if (p === "/api/knowledge-library/demo")
      return json(200, {
        schema_version: "knowledge_library_public_demo_v1", read_only: true, data: "synthetic",
        artifact: { version: "v", manifest_sha256: "m", vector_source: "mechanical-test", real_model: false, vector_generator: "g", model_id: "x",
          dimensions: 4, document_representation: "d", query_representation: "q", release_status: "blocked", notice: "n", domain_fingerprint_sha256: "f" },
        query_policy: "presets only", presets: [], counters: { preset_vector_lookups: 0, refused_vector_lookups: 0 },
      });
    if (p === "/api/reviewable-units") return json(200, { reviewable_units: [] });
    if (p === "/api/learning-records") return json(200, { records: [], next_before_entry_id: null });
    return json(200, { concepts: [] });
  }) as unknown as typeof fetch;
  return { calls, state };
}

async function openNotebook() {
  render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Mistake Notebook" }));
  return await screen.findByRole("region", { name: "Saved mistakes" });
}

describe("Mistake Notebook helpers", () => {
  it("opens each skill's exact source item from the stored link", () => {
    expect(sourceOpen(ITEMS[0])).toEqual({ skill: "speaking", exerciseId: 2, takeId: 3, transcriptVersion: 1 });
    expect(sourceOpen(ITEMS[1])).toEqual({ skill: "writing", taskId: 1, draftVersion: 1 });
    expect(sourceOpen(ITEMS[2])).toEqual({ skill: "reading", lessonId: 4, exerciseId: 5, item: 2, version: 1 });
    expect(sourceOpen(ITEMS[3])).toEqual({ skill: "listening", materialId: 7, exerciseId: 100, item: 2, version: 1 });
    expect(sourceOpen({ ...ITEMS[3], source_status: "missing" })).toBeNull();
    expect(sourceOpen({ ...ITEMS[1], link: {} })).toBeNull();
  });
});

describe("Mistake Notebook (private workbench)", () => {
  it("lists misses from all four skills with prompt, attempt and record, hides the reference until shown, and filters by skill", async () => {
    const { calls } = serve(ITEMS);
    const list = await openNotebook();
    await within(list).findByText("4 items");
    const speaking = within(list).getByRole("group", { name: "Mistake, record #41" });
    expect(speaking).toHaveTextContent("Speaking");
    expect(speaking).toHaveTextContent("Your words « je suis arrivé vers midi et demi »");
    expect(speaking).toHaveTextContent("Speaking exercise #2, take 1, transcript version 1, feedback #9, improvement 1");
    expect(within(speaking).queryByText("j'arriverai vers midi et demi")).toBeNull();
    fireEvent.click(within(speaking).getByRole("button", { name: "Show reference" }));
    expect(within(speaking).getByText("j'arriverai vers midi et demi")).toBeInTheDocument();
    const reading = within(list).getByRole("group", { name: "Mistake, record #39" });
    expect(reading).toHaveTextContent("Your answer Le lundi.");
    expect(reading).toHaveTextContent("Reading lesson #4, passage version 1, exercise #5, question 2");
    const listening = within(list).getByRole("group", { name: "Mistake, record #38" });
    expect(listening).toHaveTextContent("Your answer was not saved with this item.");
    expect(list).toHaveTextContent("never linked here by guessing");

    fireEvent.click(within(list).getByRole("button", { name: "Writing" }));
    await waitFor(() => expect(within(list).getAllByRole("group", { name: /^Mistake, record/ })).toHaveLength(1));
    expect(calls.some((c) => c.path === "/api/mistake-notebook/items" && c.search === "?skill=writing")).toBe(true);
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("marks items for retry explicitly and runs a retry session across skills with nothing sent but explicit removals", async () => {
    const { calls } = serve(ITEMS);
    const list = await openNotebook();
    await within(list).findByText("4 items");
    for (const id of [41, 39, 38]) {
      const item = within(list).getByRole("group", { name: `Mistake, record #${id}` });
      fireEvent.click(within(item).getByRole("button", { name: "Mark for retry" }));
      await within(item).findByRole("button", { name: "Marked for retry: remove" });
    }
    const puts = calls.filter((c) => c.method === "PUT");
    expect(puts.map((c) => [c.path, c.body])).toEqual([
      ["/api/mistake-notebook/items/41/retry", '{"marked":true}'],
      ["/api/mistake-notebook/items/39/retry", '{"marked":true}'],
      ["/api/mistake-notebook/items/38/retry", '{"marked":true}'],
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Retry session" }));
    const session = await screen.findByRole("region", { name: "Retry session" });
    expect(await within(session).findByText(/3 items are marked for retry\./)).toHaveTextContent("Skills: Listening, Reading, Speaking.");
    fireEvent.click(within(session).getByRole("button", { name: "Start retry session" }));
    const before = calls.length;
    const answers = ["réponse-retry-aaa", "réponse-retry-bbb", "réponse-retry-ccc"];
    for (let n = 1; n <= 3; n++) {
      const card = await within(session).findByRole("group", { name: `Retry item ${n}` });
      expect(within(card).queryByRole("group", { name: "Reference" })).toBeNull();
      fireEvent.change(within(card).getByLabelText("Try again (not saved)"), { target: { value: answers[n - 1] } });
      fireEvent.click(within(card).getByRole("button", { name: "Reveal reference" }));
      expect(within(card).getByRole("group", { name: "Reference" })).toBeInTheDocument();
      fireEvent.click(within(card).getByRole("button", { name: n === 2 ? "Not yet" : "I had it" }));
      expect(within(card).getByRole("button", { name: n === 2 ? "Not yet" : "I had it" })).toHaveAttribute("aria-pressed", "true");
      fireEvent.click(within(card).getByRole("button", { name: n < 3 ? "Next item" : "Finish" }));
    }
    expect(await within(session).findByText("You went through 3: 2 you had, 1 not yet.")).toBeInTheDocument();
    expect(calls.slice(before).filter((c) => c.method !== "GET")).toEqual([]);
    expect(calls.some((c) => answers.some((a) => c.body.includes(a) || c.search.includes(a)))).toBe(false);
    // Taking an item you had off the list is one explicit PUT.
    fireEvent.click(within(session).getAllByRole("button", { name: "Marked for retry: remove" })[0]);
    await waitFor(() => expect(calls.filter((c) => c.method === "PUT")).toHaveLength(4));
    expect(calls.filter((c) => c.method === "PUT").at(-1)!.body).toBe('{"marked":false}');
  });

  it("keeps keyboard focus in the retry session: the button that was pressed is replaced, so focus moves to what replaced it", async () => {
    serve(ITEMS);
    const list = await openNotebook();
    await within(list).findByText("4 items");
    for (const id of [41, 39]) {
      const item = within(list).getByRole("group", { name: `Mistake, record #${id}` });
      fireEvent.click(within(item).getByRole("button", { name: "Mark for retry" }));
      await within(item).findByRole("button", { name: "Marked for retry: remove" });
    }
    fireEvent.click(screen.getByRole("button", { name: "Retry session" }));
    const session = await screen.findByRole("region", { name: "Retry session" });
    fireEvent.click(await within(session).findByRole("button", { name: "Start retry session" }));
    const card1 = await within(session).findByRole("group", { name: "Retry item 1" });
    await waitFor(() => expect(document.activeElement).toBe(within(session).getByRole("heading", { name: "Item 1 of 2" })));
    fireEvent.click(within(card1).getByRole("button", { name: "Reveal reference" }));
    // The Reveal button is gone; focus lands on the revealed reference, inside the card, never on <body>.
    await waitFor(() => expect(card1.contains(document.activeElement) && document.activeElement !== card1).toBe(true));
    fireEvent.click(within(card1).getByRole("button", { name: "Next item" }));
    await waitFor(() => expect(document.activeElement).toBe(within(session).getByRole("heading", { name: "Item 2 of 2" })));
    const card2 = within(session).getByRole("group", { name: "Retry item 2" });
    fireEvent.click(within(card2).getByRole("button", { name: "Reveal reference" }));
    fireEvent.click(within(card2).getByRole("button", { name: "Finish" }));
    await waitFor(() => expect(document.activeElement).toBe(within(session).getByRole("heading", { name: "Retry session finished" })));
  });

  it("opens the exact source: the writing task at its draft version and the speaking take at its transcript version, with a way back", async () => {
    serve(ITEMS);
    const list = await openNotebook();
    await within(list).findByText("4 items");
    fireEvent.click(within(within(list).getByRole("group", { name: "Mistake, record #40" })).getByRole("button", { name: "Open source" }));
    const versions = await screen.findByRole("region", { name: "Saved versions" });
    expect(within(versions).getByRole("button", { name: "Version 1 · 6 words" })).toHaveAttribute("aria-pressed", "true");
    expect(within(versions).getByRole("button", { name: "Version 2 · 5 words" })).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(screen.getByRole("button", { name: "← Back to Mistake Notebook" }));
    const again = await screen.findByRole("region", { name: "Saved mistakes" });
    fireEvent.click(within(within(again).getByRole("group", { name: "Mistake, record #41" })).getByRole("button", { name: "Open source" }));
    const take = await screen.findByRole("region", { name: "Take 1" });
    expect(screen.getByRole("region", { name: "Takes" }).querySelector('[aria-pressed="true"]')?.textContent).toBe("Take 1");
    expect(within(take).getByRole("button", { name: "v1 · typed" })).toHaveAttribute("aria-pressed", "true");
    expect(within(take).getByLabelText("Take 1, transcript version 1")).toHaveTextContent("je suis arrivé vers midi et demi");
    expect(screen.getByText("Opened from the Mistake Notebook.")).toBeInTheDocument();
  });

  it("shows Grammar, Vocabulary and Unclassified Concepts from the backend's classification, with reasons, and searches", async () => {
    const { calls } = serve(ITEMS);
    await openNotebook();
    fireEvent.click(screen.getByRole("button", { name: "Grammar" }));
    const g = await screen.findByRole("region", { name: "Grammar Concepts" });
    expect(await within(g).findByRole("button", { name: "accord du participe passé" })).toBeInTheDocument();
    expect(g).toHaveTextContent("all of the kind grammar");
    fireEvent.click(screen.getByRole("button", { name: "Unclassified" }));
    const u = await screen.findByRole("region", { name: "Unclassified Concepts" });
    expect(await within(u).findByText("mixed kinds")).toBeInTheDocument();
    expect(u).toHaveTextContent("Nothing is guessed.");
    // Vocabulary through the learning home: the same regions whether the notebook or the
    // shell's own #/vocabulary section hosts it (this branch alone, or the combined tree).
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    fireEvent.click(within(await screen.findByRole("region", { name: "What would you like to practise?" })).getByRole("button", { name: "Open Vocabulary" }));
    const v = await screen.findByRole("region", { name: "Vocabulary Concepts" });
    fireEvent.change(within(v).getByRole("searchbox", { name: "Search these Concepts" }), { target: { value: "apport" } });
    fireEvent.click(within(v).getByRole("button", { name: "Search" }));
    await within(v).findByRole("button", { name: "apporter" });
    expect(calls.some((c) => c.path === "/api/mistake-notebook/concepts" && c.search === "?kind=vocabulary&q=apport")).toBe(true);
    // Opening a Concept goes to the Knowledge Library by its ID.
    fireEvent.click(within(v).getByRole("button", { name: "apporter" }));
    await waitFor(() => expect(calls.some((c) => c.path === "/api/knowledge-library/concepts/12")).toBe(true));
  });

  it("has its own Vocabulary mode when the shell has no Vocabulary section (notebook behaviour, rendered directly)", async () => {
    serve(ITEMS);
    const onOpenConcept = vi.fn();
    render(
      <LocaleProvider>
        <MistakeNotebook onOpenConcept={onOpenConcept} />
      </LocaleProvider>,
    );
    const tab = within(screen.getByRole("group", { name: "Mistake Notebook views" })).getByRole("button", { name: "Vocabulary" });
    fireEvent.click(tab);
    expect(tab.getAttribute("aria-pressed")).toBe("true");
    const v = await screen.findByRole("region", { name: "Vocabulary Concepts" });
    fireEvent.click(await within(v).findByRole("button", { name: "apporter" }));
    expect(onOpenConcept).toHaveBeenCalledWith(12);
    expect(screen.getAllByRole("region", { name: "My vocabulary", hidden: true })).toHaveLength(1);
  });

  it("leaves Vocabulary to the shell's own section when it is given one: no tab, the request forwarded, one mount (VOC integration)", async () => {
    serve(ITEMS);
    const onOpenVocabulary = vi.fn();
    const { rerender } = render(
      <LocaleProvider>
        <MistakeNotebook onOpenVocabulary={onOpenVocabulary} />
      </LocaleProvider>,
    );
    const group = screen.getByRole("group", { name: "Mistake Notebook views" });
    expect(within(group).queryByRole("button", { name: "Vocabulary" })).toBeNull();
    expect(within(group).getByRole("button", { name: "Grammar" })).toBeInTheDocument();
    rerender(
      <LocaleProvider>
        <MistakeNotebook onOpenVocabulary={onOpenVocabulary} modeRequest={{ mode: "vocabulary", nonce: 1 }} />
      </LocaleProvider>,
    );
    await waitFor(() => expect(onOpenVocabulary).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("region", { name: "My vocabulary" })).toBeNull();
    expect(document.querySelectorAll('[id^="vocabulary-word-"], [id^="vocabulary-approved-"]')).toHaveLength(0);
  });

  it("shows a record's source, or says honestly that it has none", async () => {
    serve(ITEMS);
    const onOpenSource = vi.fn();
    render(
      <LocaleProvider>
        <RecordSource entryId={40} onOpenSource={onOpenSource} />
        <RecordSource entryId={7} onOpenSource={onOpenSource} />
      </LocaleProvider>,
    );
    expect(await screen.findByText("Saved from Writing: Répondre à une invitation (courriel).")).toBeInTheDocument();
    expect(screen.getByText("Writing task #1, draft version 1, feedback #500, correction 1")).toBeInTheDocument();
    expect(await screen.findByText(/This record has no structured source link/)).toHaveTextContent("It is not linked by guessing.");
    fireEvent.click(screen.getByRole("button", { name: "Open source" }));
    expect(onOpenSource).toHaveBeenCalledWith({ skill: "writing", taskId: 1, draftVersion: 1 });
  });

  it("is never offered in the public demo", async () => {
    const { calls } = serve(ITEMS);
    render(<PublicDemoApp />);
    await screen.findByText(/synthetic/i);
    expect(screen.queryByRole("button", { name: "Mistake Notebook" })).toBeNull();
    expect(calls.some((c) => c.path.startsWith("/api/mistake-notebook") || c.path.endsWith("/source"))).toBe(false);
  });
});

describe("Mistake Notebook: the seven sections (FLH sections v1)", () => {
  it("keeps what the learner got wrong apart from the reference, and says who wrote the reference", async () => {
    serve(ITEMS);
    const list = await openNotebook();
    const reading = within(list).getByRole("group", { name: "Mistake, record #39" });
    const mine = within(reading).getByRole("group", { name: "What I got wrong" });
    expect(mine.textContent).toContain("Le lundi.");
    expect(mine.textContent).not.toContain("Le mardi.");
    fireEvent.click(within(reading).getByRole("button", { name: "Show reference" }));
    const ref = within(reading).getByRole("group", { name: "Reference" });
    expect(ref.textContent).toContain("Authored reference (written by its author, not reviewed)");
    expect(ref.textContent).toContain("Le mardi.");
    const writing = within(list).getByRole("group", { name: "Mistake, record #40" });
    expect(within(writing).getByRole("group", { name: "What I got wrong" }).textContent).toContain("Je suis arrivé vers 20 heures");
    fireEvent.click(within(writing).getByRole("button", { name: "Show reference" }));
    expect(within(writing).getByRole("group", { name: "Reference" }).textContent).toContain(
      "System suggestion from openai:fake-model:feedback_v1 (no person reviewed it)",
    );
  });

  it("shows an unreadable source honestly, offers no guessed reference, and leaves it out of a retry session", async () => {
    const broken: NotebookItem = { ...ITEMS[3], source_status: "missing", title: "", prompt: "", reference: "", explanation_en: "", link: {}, retry: { marked: true, since: "t" } };
    const marked: NotebookItem = { ...ITEMS[1], retry: { marked: true, since: "t" } };
    const s = serve([ITEMS[0], marked, ITEMS[2], broken]);
    const list = await openNotebook();
    const item = within(list).getByRole("group", { name: "Mistake, record #38" });
    expect(item.textContent).toContain("can no longer be read (Listening item #100, item 2)");
    expect(within(item).queryByRole("button", { name: "Show reference" })).toBeNull();
    expect(within(item).queryByRole("button", { name: "Open source" })).toBeNull();
    expect(within(item).getByRole("button", { name: "Open record #38" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry session" }));
    const region = await screen.findByRole("region", { name: "Retry session" });
    expect(region.textContent).toContain("1 marked item is left out: its source can no longer be read.");
    expect(region.textContent).toContain("1 item is marked for retry.");
    expect(s.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("says when the source has a newer version and keeps the item as it was saved", async () => {
    serve([{ ...ITEMS[2], latest_version: 3 }]);
    const list = await openNotebook();
    const item = within(list).getByRole("group", { name: "Mistake, record #39" });
    expect(item.textContent).toContain("The source now has version 3. This item is shown as it was saved.");
    expect(item.textContent).toContain("Quel jour la piscine est-elle fermée ?");
  });

  it("opens the seven sections from the learning home, with Grammar and Vocabulary one click away", async () => {
    const s = serve(ITEMS);
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    const home = await screen.findByRole("region", { name: "What would you like to practise?" });
    const actions = within(home)
      .getAllByRole("button")
      .map((b) => b.textContent);
    expect(actions).toEqual([
      "Open Listening",
      "Open Reading",
      "Open Writing",
      "Open Speaking",
      "Open Grammar",
      "Open Vocabulary",
      "Open the Mistake Notebook",
      "Open the Mock Exam",
    ]);
    fireEvent.click(within(home).getByRole("button", { name: "Open Grammar" }));
    expect(await screen.findByText("accord du participe passé")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Grammar" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    fireEvent.click(within(await screen.findByRole("region", { name: "What would you like to practise?" })).getByRole("button", { name: "Open Vocabulary" }));
    expect(await screen.findByText("apporter")).toBeTruthy();
    // Who hosts Vocabulary (the notebook's mode here, the shell's #/vocabulary section in the
    // combined tree) is the shell's test; both trees show it exactly once.
    expect(screen.getByRole("region", { name: "My vocabulary" })).toBeInTheDocument();
    expect(screen.getAllByRole("region", { name: "My vocabulary", hidden: true })).toHaveLength(1);
    expect(s.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  // F35A finding 5: every way into the notebook lands on Mistakes, not only the navigation:
  // the home card and both Review Today links too, after the notebook was left at Grammar.
  it("opens the notebook at Mistakes from the home card and from Review Today, after Grammar", async () => {
    serve(ITEMS);
    const inner = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input), "http://localhost").pathname;
      if (path === "/api/learning-week") return new Response(JSON.stringify({ error: "not in this test" }), { status: 503, headers: { "Content-Type": "application/json" } });
      if (path === "/api/review-today")
        return new Response(JSON.stringify({ schema_version: "review_today_v1", generated_at: "t", items: [], history: { notebook_items: 2, speaking_exercises: 0, speaking_takes: 0 }, sources: { speaking: true, notebook: true } }), { status: 200, headers: { "Content-Type": "application/json" } });
      return inner(input, init);
    }) as typeof fetch;
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    const home = async () => {
      fireEvent.click(screen.getByRole("button", { name: "Home" }));
      return screen.findByRole("region", { name: "What would you like to practise?" });
    };
    const atGrammar = async () => {
      fireEvent.click(within(await home()).getByRole("button", { name: "Open Grammar" }));
      expect(await screen.findByText("accord du participe passé")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Grammar" }).getAttribute("aria-pressed")).toBe("true");
    };
    const atMistakes = async (how: string) => {
      await waitFor(() => expect(screen.getByRole("button", { name: "Mistakes" }).getAttribute("aria-pressed"), how).toBe("true"));
      expect(screen.getByRole("button", { name: "Grammar" }).getAttribute("aria-pressed"), how).toBe("false");
    };
    await atGrammar();
    fireEvent.click(within(await home()).getByRole("button", { name: "Open the Mistake Notebook" }));
    await atMistakes("home card");
    // ST-008: the empty state's one line and the history line each link to the notebook.
    for (const link of [".today-empty", ".today-history"]) {
      await atGrammar();
      fireEvent.click(screen.getAllByRole("button", { name: "Review Today" })[0]);
      await waitFor(() => expect(document.querySelector(link)).not.toBeNull());
      fireEvent.click(within(document.querySelector<HTMLElement>(link)!).getByRole("button", { name: "Mistake Notebook" }));
      await atMistakes(`Review Today: ${link}`);
    }
  });

  it("offers the learning home in Simplified Chinese", async () => {
    serve(ITEMS);
    window.localStorage.setItem("flh.ui-locale.v1", "zh-CN");
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "主页" }));
    const home = await screen.findByRole("region", { name: "你想练习什么？" });
    expect(within(home).getByRole("button", { name: "打开语法" })).toBeTruthy();
    expect(within(home).getByRole("button", { name: "打开词汇" })).toBeTruthy();
    expect(within(home).getByText(/你在阅读和听力里收藏的词/)).toBeTruthy();
  });

  // W2A-003: a word saved while reading is listed in Vocabulary; the card has to say so.
  it("tells on Home that Vocabulary holds the words saved while reading or listening", async () => {
    serve(ITEMS);
    window.localStorage.setItem("flh.ui-locale.v1", "en");
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    const home = await screen.findByRole("region", { name: "What would you like to practise?" });
    expect(within(home).getByText(/^Words you saved while reading or listening/)).toBeTruthy();
  });
});

// A retry session over the given items (all marked), rendered directly.
async function startRetry(items: NotebookItem[], locale: "en" | "zh-CN" = "en") {
  window.localStorage.setItem("flh.ui-locale.v1", locale);
  const server = serve(items.map((it) => ({ ...it, retry: { marked: true, since: "t" } })));
  render(
    <LocaleProvider>
      <MistakeNotebook modeRequest={{ mode: "retry", nonce: 1 }} />
    </LocaleProvider>,
  );
  const zh = locale === "zh-CN";
  fireEvent.click(await screen.findByRole("button", { name: zh ? "开始重练" : "Start retry session" }));
  return { ...server, session: () => screen.getByRole("region", { name: zh ? "重练" : "Retry session" }) };
}
const card = (n: number) => screen.getByRole("group", { name: `Retry item ${n}` });
const type = (n: number, value: string) => fireEvent.change(within(card(n)).getByLabelText("Try again (not saved)"), { target: { value } });
const press = (n: number, name: string) => fireEvent.click(within(card(n)).getByRole("button", { name }));
// Reveal, optionally self-check, and move on.
function pass(n: number, last: boolean, check?: "I had it" | "Not yet", typed?: string) {
  if (typed !== undefined) type(n, typed);
  press(n, "Reveal reference");
  if (check) press(n, check);
  press(n, last ? "Finish" : "Next item");
}
const storage = () => JSON.stringify([{ ...window.localStorage }, { ...window.sessionStorage }]);

describe("Mistake Notebook retry: differences after Reveal", () => {
  const [, writing, reading] = ITEMS;

  it("has neither the reference nor a comparison before Reveal, whatever is typed", async () => {
    const s = await startRetry([reading]);
    type(1, "Le lundi matin");
    const page = s.session();
    expect(page.textContent).not.toContain("Le mardi.");
    expect(page.textContent).not.toContain("mardi.");
    expect(page.querySelector("ins, del")).toBeNull();
    expect(within(page).queryByRole("group", { name: /^Differences from/ })).toBeNull();
  });

  it("shows the word differences with ins and del that are also said in words, as hints and never a count", async () => {
    await startRetry([reading]);
    type(1, "Le mardy matin");
    press(1, "Reveal reference");
    const diff = within(card(1)).getByRole("group", { name: "Differences from the reference answer" });
    expect(diff).toHaveTextContent("hints made on this page");
    const rows = within(diff).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.textContent).toMatch(/^May /);
    expect(rows[0].textContent).toContain("You typed: mardy In the reference: mardi");
    expect(rows[0].querySelector("del")!.textContent).toBe("mardy");
    expect(rows[0].querySelector("ins")!.textContent).toBe("mardi");
    expect(rows[1].textContent).toContain("You typed: matin");
    expect(rows[1].querySelector("del")!.textContent).toBe("matin");
    expect(rows[1].querySelector("ins")).toBeNull();
    for (const el of diff.querySelectorAll("ins, del")) expect(el.getAttribute("lang")).toBe("fr");
    expect(diff.textContent).not.toMatch(/[0-9%]/);
  });

  it("names a missing word as missing from what was typed", async () => {
    await startRetry([reading]);
    type(1, "mardi");
    press(1, "Reveal reference");
    const row = within(within(card(1)).getByRole("group", { name: "Differences from the reference answer" })).getByRole("listitem");
    expect(row.textContent).toBe("May be a word you left out. In the reference: Le");
    expect(row.querySelector("del")).toBeNull();
  });

  it("calls a generated reference a suggestion, not a reference answer", async () => {
    await startRetry([writing]);
    type(1, "Je suis arrivé vers 20 heures");
    press(1, "Reveal reference");
    const diff = within(card(1)).getByRole("group", { name: "Differences from the suggestion" });
    expect(diff.textContent).toContain("In the suggestion: J'arriverai");
    expect(diff.textContent).not.toContain("In the reference:");
    expect(within(card(1)).queryByRole("group", { name: "Differences from the reference answer" })).toBeNull();
  });

  it("does not label a generated answer without a quote a reference answer", async () => {
    await startRetry([ITEMS[3]]);
    press(1, "Reveal reference");
    expect(card(1)).toHaveTextContent("Suggested answer");
    expect(card(1)).not.toHaveTextContent("Reference answer");
  });

  it("says when the words are the same as the reference", async () => {
    await startRetry([reading]);
    type(1, "le mardi");
    press(1, "Reveal reference");
    const diff = within(card(1)).getByRole("group", { name: "Differences from the reference answer" });
    expect(diff).toHaveTextContent("Same words as the reference. Capitals, punctuation and symbols (such as € or %) are not compared.");
    expect(diff.querySelector("ins, del, li")).toBeNull();
  });

  it("shows no comparison when nothing was typed", async () => {
    await startRetry([reading]);
    type(1, "   ");
    press(1, "Reveal reference");
    expect(within(card(1)).getByRole("group", { name: "Reference" })).toBeInTheDocument();
    expect(within(card(1)).queryByRole("group", { name: /^Differences from/ })).toBeNull();
    expect(card(1).querySelector("ins, del")).toBeNull();
  });

  it("says it in Simplified Chinese for both kinds of reference", async () => {
    await startRetry([writing, reading], "zh-CN");
    const zh = (n: number) => screen.getByRole("group", { name: `重练条目 ${n}` });
    fireEvent.change(within(zh(1)).getByLabelText("再试一次（不保存）"), { target: { value: "Je suis arrivé vers 20 heures" } });
    fireEvent.click(within(zh(1)).getByRole("button", { name: "显示参考" }));
    const diff = within(zh(1)).getByRole("group", { name: "和建议的差别" });
    expect(diff.textContent).toContain("你输入的：");
    expect(diff.textContent).toContain("建议中：");
    for (const row of within(diff).getAllByRole("listitem")) expect(row.textContent).toMatch(/^可能/);
    fireEvent.click(within(zh(1)).getByRole("button", { name: "下一条" }));
    fireEvent.change(within(zh(2)).getByLabelText("再试一次（不保存）"), { target: { value: "Le mardi" } });
    fireEvent.click(within(zh(2)).getByRole("button", { name: "显示参考" }));
    expect(within(zh(2)).getByRole("group", { name: "和参考答案的差别" })).toHaveTextContent("和参考一致");
  });
});

describe("Mistake Notebook retry: practise only what is still not right", () => {
  it("runs again over the Not yet cards only, in order, empty, sending and storing nothing", async () => {
    const s = await startRetry(ITEMS);
    const before = s.calls.length;
    const stored = storage();
    pass(1, false, "Not yet", "premier essai");
    pass(2, false, "I had it", "deuxième essai");
    pass(3, false, undefined, "troisième essai"); // revealed, never self-checked
    pass(4, true, "Not yet", "quatrième essai");
    fireEvent.click(within(s.session()).getByRole("button", { name: "Practise only the 2 not yet right" }));
    expect(within(s.session()).getByRole("heading", { name: "Item 1 of 2" })).toBeInTheDocument();
    expect(card(1)).toHaveTextContent(ITEMS[0].title);
    expect(within(card(1)).getByLabelText("Try again (not saved)")).toHaveValue("");
    expect(within(card(1)).queryByRole("group", { name: "Reference" })).toBeNull();
    expect(card(1).querySelector("ins, del")).toBeNull();
    press(1, "Reveal reference");
    expect(within(card(1)).getByRole("button", { name: "Not yet" })).toHaveAttribute("aria-pressed", "false");
    press(1, "I had it");
    press(1, "Next item");
    expect(card(2)).toHaveTextContent(ITEMS[3].title);
    expect(within(card(2)).getByLabelText("Try again (not saved)")).toHaveValue("");
    pass(2, true, "Not yet");
    expect(within(s.session()).getByText("You went through 2: 1 you had, 1 not yet.")).toBeInTheDocument();
    // And again, down to the one that is left.
    fireEvent.click(within(s.session()).getByRole("button", { name: "Practise only the 1 not yet right" }));
    expect(within(s.session()).getByRole("heading", { name: "Item 1 of 1" })).toBeInTheDocument();
    expect(card(1)).toHaveTextContent(ITEMS[3].title);
    pass(1, true, "I had it");
    expect(within(s.session()).queryByRole("button", { name: /^Practise only/ })).toBeNull();
    expect(s.calls.slice(before)).toEqual([]);
    expect(storage()).toBe(stored);
  });

  it("keeps the items had in earlier rounds removable at the end", async () => {
    const s = await startRetry([ITEMS[0], ITEMS[1]]);
    pass(1, false, "I had it");
    pass(2, true, "Not yet");
    fireEvent.click(within(s.session()).getByRole("button", { name: "Practise only the 1 not yet right" }));
    pass(1, true, "I had it");
    const remove = within(s.session()).getAllByRole("button", { name: "Marked for retry: remove" });
    expect(remove).toHaveLength(2);
    expect(remove[0].closest("li")).toHaveTextContent(ITEMS[0].title);
    expect(s.calls.filter((c) => c.method !== "GET")).toEqual([]);
    fireEvent.click(remove[0]);
    await waitFor(() => expect(s.calls.filter((c) => c.method === "PUT").map((c) => c.path)).toEqual(["/api/mistake-notebook/items/41/retry"]));
    expect(await within(s.session()).findByText(/removed from the retry list/)).toBeInTheDocument();
  });

  it("offers nothing to repeat when no card was marked Not yet, and says which cards had no self-check", async () => {
    const s = await startRetry([ITEMS[0], ITEMS[1]]);
    pass(1, false, "I had it");
    pass(2, true);
    expect(within(s.session()).queryByRole("button", { name: /^Practise only/ })).toBeNull();
    expect(s.session()).toHaveTextContent("Cards without a self-check: 1. They are counted as not yet above; only items you marked Not yet can be practised again on their own.");
  });

  it("words the self-check note the same for one card and for several", async () => {
    const s = await startRetry([ITEMS[0], ITEMS[1], ITEMS[2]]);
    pass(1, false);
    pass(2, false);
    pass(3, true, "I had it");
    expect(s.session()).toHaveTextContent("Cards without a self-check: 2. They are counted as not yet above;");
    // No "1 ... are" / "2 ... is" mismatch: the sentence never refers back to the count.
    expect(s.session().textContent).not.toMatch(/These are counted/);
  });

  it("caps how much can be pasted into the retry box", async () => {
    await startRetry([ITEMS[0], ITEMS[1]]);
    const box = within(card(1)).getByLabelText("Try again (not saved)");
    expect(box).toHaveAttribute("maxlength", "2000");
    // The box keeps working normally under the cap.
    type(1, "Je suis arrivé vers midi");
    expect(box).toHaveValue("Je suis arrivé vers midi");
  });

  it("starts over from the whole list with Back to the start", async () => {
    const s = await startRetry([ITEMS[0], ITEMS[1]]);
    pass(1, false, "I had it");
    pass(2, true, "Not yet");
    fireEvent.click(within(s.session()).getByRole("button", { name: "Practise only the 1 not yet right" }));
    pass(1, true, "I had it");
    fireEvent.click(within(s.session()).getByRole("button", { name: "Back to the start" }));
    fireEvent.click(await screen.findByRole("button", { name: "Start retry session" }));
    expect(within(s.session()).getByRole("heading", { name: "Item 1 of 2" })).toBeInTheDocument();
    pass(1, false);
    pass(2, true);
    expect(within(s.session()).queryByRole("button", { name: "Marked for retry: remove" })).toBeNull();
  });
});

describe("Mistake Notebook: a source type in words (F14A)", () => {
  for (const [loc, word] of [["en", "Listening item #100"], ["zh-CN", "听力题 #100"]] as const)
    it(`${loc}: an unreadable source names its type in words`, async () => {
      window.localStorage.setItem("flh.ui-locale.v1", loc);
      serve([{ ...ITEMS[3], source_status: "missing", title: "", prompt: "", reference: "", explanation_en: "", link: {} }]);
      render(
        <StrictMode>
          <App />
        </StrictMode>,
      );
      fireEvent.click(screen.getByRole("button", { name: loc === "en" ? "Mistake Notebook" : "错题本" }));
      const item = await screen.findByText(new RegExp(word));
      expect(item.textContent).not.toContain("listening_item");
    });

  it("shows a source type the catalog does not know as it came", async () => {
    serve([{ ...ITEMS[3], source_status: "missing", title: "", prompt: "", reference: "", explanation_en: "", link: {}, source: { ...ITEMS[3].source, type: "podcast_item" as never } }]);
    await openNotebook();
    expect(await screen.findByText(/podcast_item #100/)).toBeInTheDocument();
  });
});

describe("Mistake Notebook retry: the end of a session points only at what is there (F32B-004)", () => {
  it("does not say 'remove them below' when no card was had and nothing is listed below", async () => {
    const s = await startRetry([ITEMS[0], ITEMS[1]]);
    pass(1, false, "Not yet");
    pass(2, true, "Not yet");
    expect(within(s.session()).getByText("Nothing about this session was saved.")).toBeInTheDocument();
    expect(s.session().textContent).not.toMatch(/remove them below/);
    expect(within(s.session()).queryByRole("button", { name: "Marked for retry: remove" })).toBeNull();
  });

  it("says 'remove them below' when a card that was had is listed below", async () => {
    const s = await startRetry([ITEMS[0], ITEMS[1]]);
    pass(1, false, "I had it");
    pass(2, true, "Not yet");
    expect(s.session()).toHaveTextContent("Nothing about this session was saved. To take items you had off the retry list, remove them below.");
    expect(within(s.session()).getAllByRole("button", { name: "Marked for retry: remove" })).toHaveLength(1);
  });
});

describe("Mistake Notebook retry, 简体中文: the end-of-session hint is one sentence pair without a stray space", () => {
  it("joins the two Chinese sentences as base did, with no ASCII space after 。", async () => {
    const s = await startRetry([ITEMS[0], ITEMS[1]], "zh-CN");
    const click = (name: string) => fireEvent.click(within(s.session()).getAllByRole("button", { name })[0]);
    click("显示参考");
    click("我答对了");
    click("下一条");
    click("显示参考");
    click("还没掌握");
    click("完成");
    expect(s.session().textContent).toContain("这次练习的任何内容都没有保存。要把答对的条目从重练列表中移除，请在下面操作。");
    expect(s.session().textContent).not.toMatch(/。 /);
  });

  it("keeps only the first sentence when nothing is listed below", async () => {
    const s = await startRetry([ITEMS[0], ITEMS[1]], "zh-CN");
    const click = (name: string) => fireEvent.click(within(s.session()).getAllByRole("button", { name })[0]);
    click("显示参考");
    click("还没掌握");
    click("下一条");
    click("显示参考");
    click("还没掌握");
    click("完成");
    expect(s.session().textContent).toContain("这次练习的任何内容都没有保存。");
    expect(s.session().textContent).not.toContain("请在下面操作");
  });
});

// D7 (fifteen-day walk): thirty saved mistakes looked alike. Each item says the day it
// was saved, and a starter course item names its day ("Jour N · …") instead of a lesson
// ID that, with the course imported last day first, read "#1" for day 15.
describe("Mistake Notebook: saved date and starter course source (F33A-003/004)", () => {
  const STARTER: NotebookItem[] = [
    {
      ...ITEMS[2],
      entry_id: 61,
      saved_at: "2026-12-14T15:00:00Z",
      generator: "authored:flh_starter_course_v1",
      title: "Jour 15 · Le dernier jour",
      link: { reading_lesson_id: 1, reading_passage_version: 1, reading_exercise_id: 1 },
    },
    {
      ...ITEMS[3],
      entry_id: 60,
      saved_at: "2026-12-06T15:00:00Z",
      reference_origin: "authored",
      generator: "authored:flh_starter_course_v1",
      title: "Jour 7 · Au comptoir de prêt",
      link: { listening_material_id: 9, listening_exercise_id: 9, listening_transcript_version: 1 },
    },
  ];
  it("shows the day each item was saved", async () => {
    serve(ITEMS);
    const list = await openNotebook();
    const reading = await within(list).findByRole("group", { name: "Mistake, record #39" });
    expect(reading).toHaveTextContent("Saved Nov 9, 2026");
  });
  it("names a starter course item by its day, not by a lesson or a workbook script", async () => {
    serve(STARTER);
    const list = await openNotebook();
    const reading = await within(list).findByRole("group", { name: "Mistake, record #61" });
    expect(reading).toHaveTextContent("Starter course · Jour 15 · Le dernier jour, question 2");
    expect(reading).not.toHaveTextContent("Reading lesson #1");
    const listening = within(list).getByRole("group", { name: "Mistake, record #60" });
    expect(listening).toHaveTextContent("Starter course · Jour 7 · Au comptoir de prêt, question 2");
    expect(listening).not.toHaveTextContent("Workbook script");
    expect(listening).toHaveTextContent("Saved Dec 6, 2026");
  });
  // F37E-004: the learner's own generated exercise on a starter lesson is named by its day too.
  it("names the learner's own exercise on a starter lesson by its day", async () => {
    serve([
      { ...STARTER[0], generator: "openai:test-model", reference_origin: "generated", starter_course: true },
      { ...STARTER[1], entry_id: 62, generator: "openai:test-model", reference_origin: "generated", starter_course: true },
      { ...ITEMS[2], entry_id: 63, title: "Mon article", starter_course: false, link: { reading_lesson_id: 4, reading_passage_version: 1, reading_exercise_id: 8 } },
    ]);
    const list = await openNotebook();
    const reading = await within(list).findByRole("group", { name: "Mistake, record #61" });
    expect(reading).toHaveTextContent("Starter course · Jour 15 · Le dernier jour, question 2");
    expect(reading).not.toHaveTextContent("Reading lesson #");
    const listening = within(list).getByRole("group", { name: "Mistake, record #62" });
    expect(listening).toHaveTextContent("Starter course · Jour 7 · Au comptoir de prêt, question 2");
    expect(listening).not.toHaveTextContent("Listening exercise #");
    expect(within(list).getByRole("group", { name: "Mistake, record #63" })).toHaveTextContent("Reading lesson #4");
  });
  it("keeps a running retry session when the navigation opens the notebook again", async () => {
    serve(ITEMS.map((it) => ({ ...it, retry: { marked: true, since: "t" } })));
    await openNotebook();
    fireEvent.click(within(screen.getByRole("group", { name: "Mistake Notebook views" })).getByRole("button", { name: "Retry session" }));
    fireEvent.click(await screen.findByRole("button", { name: "Start retry session" }));
    await screen.findByRole("heading", { name: "Item 1 of 4" });
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    fireEvent.click(screen.getByRole("button", { name: "Mistake Notebook" }));
    expect(await screen.findByRole("heading", { name: "Item 1 of 4" })).toBeInTheDocument();
  });
});
