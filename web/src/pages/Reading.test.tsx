// Exam Reading v1 in the private workbench, against a stateful fake server
// built from the authored fixture (test/readingFixture, generated from the
// embedded pack).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { notebookItemDomId } from "../components/NotebookOrigin";
import { isUnreadableText, MAX_TEXT_FILE_BYTES, readFileText } from "../components/readFileText";
import { LocaleProvider } from "../i18n";
import { Reading } from "./Reading";
import PublicDemoApp from "../PublicDemoApp";
import { authoredExercise, generatedItems, items, lessonView, passageText, segments } from "../test/readingFixture";
import type { ReadingExercise, ReadingLessonView, ReadingPreparation } from "../types/reading";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

type Call = { method: string; path: string; body: string; key: string | null };
type Server = {
  lessons: ReadingLessonView[];
  prepare: "ok" | "lost" | "disabled";
  calls: Call[];
  prepared: Map<string, { preparation: ReadingPreparation; exercise: ReadingExercise }>;
};

const newServer = (lessons: ReadingLessonView[] = [], prepare: Server["prepare"] = "ok"): Server => ({ lessons, prepare, calls: [], prepared: new Map() });

function serve(server: Server) {
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    const body = String(init?.body ?? "");
    const key = (init?.headers as Record<string, string> | undefined)?.["Idempotency-Key"] ?? null;
    server.calls.push({ method, path: url.pathname, body, key });
    const p = url.pathname;
    const generation = server.prepare === "disabled" ? { enabled: false, generator: null } : { enabled: true, generator: "openai:fake-model:reading_exercise_v1" };
    const view = (l: ReadingLessonView) => ({ ...l, generation });
    const find = (id: number) => server.lessons.find((l) => l.lesson.id === id);
    let m: RegExpExecArray | null;
    if (p === "/api/saved-phrases" && method === "GET") return json(200, { schema_version: "saved_phrases_v1", rule: "r", saved: 0, items: [] });
    if (p === "/api/saved-phrases" && method === "POST") {
      const b = JSON.parse(body) as { phrase: string; sentence: string; source_kind: string; source_id: number; position: string };
      return json(200, { changed: true, item: { id: 1, phrase: b.phrase, sentence: b.sentence, source_kind: b.source_kind, source_id: b.source_id, source_position: b.position, saved: true, saved_at: "t", changed_at: "t" } });
    }
    if (method === "GET" && p === "/api/reading/lessons")
      return json(200, {
        generation,
        lessons: server.lessons.map((l) => ({ lesson: l.lesson, passage_version: l.passage.version, paragraphs: l.passage.segments.length, state: l.state })),
      });
    if (method === "GET" && p === "/api/reading/examples")
      return json(200, {
        pack: "flh_reading_pack_v1",
        notice: "Authored practice material: not an official exam item, no certified CEFR level.",
        examples: [
          { id: "rd-email-chaudiere", title: "Objet : visite d'entretien de la chaudière", format: "email", style_level: "B1", paragraphs: 4, questions: 3, has_inference: true,
            imported_lesson_id: server.lessons.find((l) => l.lesson.pack_passage_id?.endsWith("rd-email-chaudiere"))?.lesson.id ?? null },
        ],
      });
    if (method === "POST" && p === "/api/reading/examples/rd-email-chaudiere") {
      const existing = server.lessons.find((l) => l.lesson.pack_passage_id?.endsWith("rd-email-chaudiere"));
      if (existing) return json(200, view(existing));
      const l = lessonView({ lesson: { ...lessonView().lesson, id: server.lessons.length + 1 } });
      server.lessons.push(l);
      return json(201, view(l));
    }
    if (method === "POST" && p === "/api/reading/lessons") {
      const req = JSON.parse(body) as { title: string; text: string; source_url: string };
      const id = server.lessons.length + 1;
      const l: ReadingLessonView = {
        ...lessonView(),
        lesson: { id, title: req.title, source_url: req.source_url || null, origin: "learner", pack_passage_id: null, created_at: "t" },
        passage: { id: id * 10, version: 1, segments: req.text.split(/\n\s*\n/).map((text, i) => ({ id: `p${i + 1}`, text: text.trim() })), created_at: "t" },
        exercises: [],
        state: "ready_to_prepare",
      };
      server.lessons.push(l);
      return json(201, view(l));
    }
    if ((m = /^\/api\/reading\/lessons\/(\d+)$/.exec(p)) && method === "GET") {
      const l = find(Number(m[1]));
      return l ? json(200, view(l)) : json(404, { error: "not found" });
    }
    if ((m = /^\/api\/reading\/lessons\/(\d+)\/exercises$/.exec(p)) && method === "POST") {
      const l = find(Number(m[1]))!;
      if (server.prepare === "disabled") return json(503, { error: "reading exercise generation is not enabled (READING_PROVIDER)" });
      if (key && server.prepared.has(key)) return json(200, server.prepared.get(key));
      const confirm = body.includes('"confirm_unknown_retry":true');
      if (l.preparations[0]?.state === "unknown" && !confirm) return json(409, { code: "outcome_unknown", error: "unknown", preparation: l.preparations[0] });
      const ex: ReadingExercise = { ...authoredExercise(100 + l.exercises.length, l.passage.id), generator: "openai:fake-model:reading_exercise_v1", content: { items: generatedItems } };
      const prep: ReadingPreparation = { id: 50 + l.preparations.length, operation_id: key ?? "k", passage_id: l.passage.id, after_unknown: confirm, started_at: "t", deadline_at: "t", finished_at: "t", state: "completed", exercise_id: ex.id };
      l.exercises.unshift(ex);
      l.preparations.unshift(prep);
      l.state = "prepared";
      const result = { preparation: prep, exercise: { ...ex, content: null } };
      server.prepared.set(key ?? "k", result);
      if (server.prepare === "lost") throw new TypeError("network down");
      return json(201, result);
    }
    if ((m = /^\/api\/reading\/preparations\/(.+)$/.exec(p)) && method === "GET") {
      const r = server.prepared.get(decodeURIComponent(m[1]));
      return r ? json(200, r) : json(404, { error: "no preparation is recorded under this key" });
    }
    if (p === "/api/captures" && method === "POST") {
      const doc = JSON.parse(body) as { capture_id: string };
      return json(201, { capture_id: doc.capture_id, entry_id: 88, analysis_id: null, created: true });
    }
    if (p === "/api/knowledge-library/demo")
      return json(200, {
        schema_version: "knowledge_library_public_demo_v1", read_only: true, data: "synthetic",
        artifact: { version: "v", manifest_sha256: "m", vector_source: "mechanical-test", real_model: false, vector_generator: "g", model_id: "x",
          dimensions: 4, document_representation: "d", query_representation: "q", release_status: "blocked", notice: "n", domain_fingerprint_sha256: "f" },
        query_policy: "presets only", presets: [], counters: { preset_vector_lookups: 0, refused_vector_lookups: 0 },
      });
    if (p === "/api/knowledge-library/concepts")
      return json(200, { schema_version: "knowledge_library_search_v1", query: "", tokens: [], state: "all", limit: 20, total_matches: 0, truncated: false, results: [] });
    if (p === "/api/reviewable-units") return json(200, { reviewable_units: [] });
    if (p === "/api/learning-records") return json(200, { records: [], next_before_entry_id: null });
    return json(200, { concepts: [] });
  }) as unknown as typeof fetch;
}

const writes = (s: Server) => s.calls.filter((c) => c.method !== "GET");
const passageRegion = () => screen.getByRole("region", { name: "Passage" });

async function openReading() {
  render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Reading" }));
  return await screen.findByRole("region", { name: "Saved reading lessons" });
}


// holdCaptures holds every capture POST until release() is called: a slow
// response, so the test can act while the save is on its way (F36A-001).
function holdCaptures() {
  const inner = globalThis.fetch;
  let open: () => void = () => {};
  const gate = new Promise<void>((resolve) => (open = resolve));
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/captures" && (init?.method ?? "GET") === "POST") await gate;
    return inner(input, init);
  }) as typeof fetch;
  return () => open();
}

// lostFirstCapture stands for the capture endpoint as the server keeps it
// (internal/transport/http/handler.go handleCreateCapture), with the first
// response lost: the record is stored, the browser hears nothing. Then a
// replay with the same capture_id and body is 200, the same capture_id with a
// changed body 409 (different content), and a new capture_id for the same
// source item 409 source_already_saved.
function lostFirstCapture(entryId: number) {
  const inner = globalThis.fetch;
  const stored = new Map<string, string>();
  const bySource = new Map<string, number>();
  const sent: string[] = [];
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname !== "/api/captures" || (init?.method ?? "GET") !== "POST") return inner(input, init);
    const body = String(init?.body ?? "");
    sent.push(body);
    const doc = JSON.parse(body) as { capture_id: string; source_ref: { type: string; record_id: number; item: number } };
    const src = `${doc.source_ref.type}:${doc.source_ref.record_id}:${doc.source_ref.item}`;
    const reply = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
    const prior = stored.get(doc.capture_id);
    if (prior !== undefined) {
      return prior === body
        ? reply(200, { capture_id: doc.capture_id, entry_id: entryId, analysis_id: null, created: false })
        : reply(409, { error: "capture_id already exists with different content" });
    }
    if (bySource.has(src)) return reply(409, { error: "source item already saved", code: "source_already_saved", entry_id: bySource.get(src) });
    stored.set(doc.capture_id, body);
    bySource.set(src, entryId);
    if (sent.length === 1) throw new TypeError("Failed to fetch");
    return reply(201, { capture_id: doc.capture_id, entry_id: entryId, analysis_id: null, created: true });
  }) as typeof fetch;
  return sent;
}

describe("Reading (private workbench)", () => {
  it("FLHX-WEB-005: the passage is in the tab order and named, and showing evidence leaves focus where it was", async () => {
    serve(newServer([lessonView()]));
    await openReading();
    fireEvent.click(await screen.findByRole("button", { name: lessonView().lesson.title }));
    fireEvent.click(await screen.findByRole("button", { name: "Reveal answers and evidence" }));
    const passage = passageRegion();
    expect(passage).toHaveClass("reading-passage");
    expect(passage).toHaveAttribute("tabindex", "0");
    passage.focus();
    expect(passage).toHaveFocus();
    const show = within(screen.getByRole("group", { name: "Reference for question 2" })).getByRole("button", { name: "Show in the passage (p3)" });
    show.focus();
    fireEvent.click(show);
    expect(passage.querySelector("mark")?.closest("p")?.id).toBe("reading-1-p3");
    expect(show).toHaveFocus();
    const css = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
    expect(css).toMatch(/\.reading-passage:focus-visible[^{}]*\{\s*outline:\s*3px solid var\(--text\);/);
  });

  it("saves a word selected in the passage with one press: the paragraph, its sentence and the passage are sent", async () => {
    const lesson = lessonView({ passage: { ...lessonView().passage, id: 41 } });
    const server = newServer([lesson]);
    serve(server);
    await openReading();
    fireEvent.click(await screen.findByRole("button", { name: lesson.lesson.title }));
    const unit = (await screen.findByRole("region", { name: "Passage" })).querySelector<HTMLElement>('[data-phrase-unit][data-phrase-position="p2"]')!;
    expect(unit).toBeTruthy();
    const node = unit.firstChild!;
    const word = (node.textContent ?? "").split(/\s+/).find((w) => /^[\p{L}]{5,}$/u.test(w))!;
    const at = node.textContent!.indexOf(word);
    window.getSelection()!.setBaseAndExtent(node, at, node, at + word.length);
    await act(async () => void document.dispatchEvent(new Event("selectionchange")));
    fireEvent.click(await screen.findByRole("button", { name: "Save word" }));
    await screen.findByText(`Saved “${word}” to My vocabulary.`);
    const posts = server.calls.filter((c) => c.method === "POST" && c.path === "/api/saved-phrases");
    expect(posts).toHaveLength(1);
    const sent = JSON.parse(posts[0].body);
    expect(sent).toMatchObject({ phrase: word, source_kind: "reading", source_id: 41, position: "p2" });
    expect(unit.textContent).toContain(sent.sentence);
    expect(writes(server).filter((c) => c.path !== "/api/saved-phrases")).toEqual([]); // nothing else was written
  });

  it("imports an authored example without a provider call, keeps the passage visible and hides answers and evidence until reveal", async () => {
    const server = newServer();
    serve(server);
    await openReading();
    const examples = screen.getByRole("region", { name: "Authored examples" });
    expect(within(examples).getByText(/not official exam items and carry no certified level/)).toBeInTheDocument();
    fireEvent.click(within(examples).getByRole("button", { name: "Use this example" }));
    await screen.findByRole("region", { name: "Reading exercise" });
    expect(writes(server).map((c) => c.path)).toEqual(["/api/reading/examples/rd-email-chaudiere"]);
    expect(server.calls.some((c) => c.path.startsWith("/api/reading/") && c.path.endsWith("/exercises"))).toBe(false);

    // The passage is visible while answering, with paragraph IDs and no highlight.
    for (const s of segments) expect(within(passageRegion()).getByText(s.text)).toBeInTheDocument();
    expect(within(passageRegion()).getByText("p3")).toBeInTheDocument();
    expect(passageRegion().querySelector("mark")).toBeNull();
    expect(screen.getByText(/this is not an official exam assessment/)).toBeInTheDocument();
    expect(screen.getByText("Inference — not stated directly in the text")).toBeInTheDocument();
    for (const hidden of [items[1].reference_answer, items[1].explanation_en, items[1].explanation_zh, items[1].wrong_answers[0].answer, items[0].accepted_alternatives[0]])
      expect(screen.queryByText(hidden, { exact: false })).toBeNull();

    fireEvent.change(screen.getByLabelText("Your answer to question 2"), { target: { value: "Appeler l'entreprise." } });
    fireEvent.click(screen.getByRole("button", { name: "Reveal answers and evidence" }));
    const q2 = screen.getByRole("group", { name: "Reference for question 2" });
    expect(within(q2).getByText(items[1].reference_answer)).toBeInTheDocument();
    expect(within(q2).getByText(items[1].accepted_alternatives.join(" / "))).toBeInTheDocument();
    expect(within(q2).getByText(items[1].explanation_en)).toBeInTheDocument();
    expect(within(q2).getByText(items[1].explanation_zh)).toBeInTheDocument();
    expect(within(q2).getByText(items[1].wrong_answers[0].answer)).toBeInTheDocument();
    expect(screen.getByLabelText("Your answer to question 2")).toHaveValue("Appeler l'entreprise.");

    // Jump to the cited excerpt: it is marked inside its paragraph.
    fireEvent.click(within(q2).getByRole("button", { name: "Show in the passage (p3)" }));
    const mark = passageRegion().querySelector("mark");
    expect(mark?.textContent).toBe(items[1].evidence[0].excerpt);
    expect(mark?.closest("p")?.id).toBe("reading-1-p3");
    expect(writes(server)).toHaveLength(1); // reading, answering, revealing and highlighting sent nothing
  });

  it("does not call a starter course passage a reviewed exercise", async () => {
    const base = lessonView();
    serve(newServer([lessonView({ lesson: { ...base.lesson, pack_passage_id: "flh_starter_course_v1/d01-reading" } })]));
    await openReading();
    fireEvent.click(await screen.findByRole("button", { name: base.lesson.title }));
    await screen.findByRole("region", { name: "Reading exercise" });
    expect(screen.getByText("Starter course passage: machine-written, not reviewed by a teacher.")).toBeInTheDocument();
    expect(screen.queryByText("Authored example with a reviewed exercise.")).toBeNull();
  });

  it("follows the explanation-language preference", async () => {
    window.localStorage.setItem("flh.explanation-language.v1", "zh");
    serve(newServer([lessonView()]));
    await openReading();
    fireEvent.click(await screen.findByRole("button", { name: lessonView().lesson.title }));
    fireEvent.click(await screen.findByRole("button", { name: "Reveal answers and evidence" }));
    const q2 = screen.getByRole("group", { name: "Reference for question 2" });
    expect(within(q2).getByText(items[1].explanation_zh)).toBeInTheDocument();
    expect(within(q2).queryByText(items[1].explanation_en)).toBeNull();
  });

  it("saves a missed point only after explicit confirmation, with the question, source and excerpt, and a way back", async () => {
    const server = newServer([lessonView()]);
    serve(server);
    const stored = vi.spyOn(Storage.prototype, "setItem");
    await openReading();
    fireEvent.click(await screen.findByRole("button", { name: lessonView().lesson.title }));
    fireEvent.change(await screen.findByLabelText("Your answer to question 3"), { target: { value: "réponse-privée-123" } });
    fireEvent.click(screen.getByRole("button", { name: "Reveal answers and evidence" }));
    const q3 = screen.getByRole("group", { name: "Reference for question 3" });
    fireEvent.click(within(q3).getByRole("button", { name: "I missed it" }));
    fireEvent.click(within(q3).getByRole("button", { name: "Save as a learning question…" }));
    const form = screen.getByRole("form", { name: "Save a missed point from question 3" });
    expect(within(form).getByText(/Excerpt \(p3\): « le technicien ne reviendra pas/)).toBeInTheDocument();
    expect(writes(server)).toEqual([]); // opening the form and self-checking sent nothing
    fireEvent.change(within(form).getByLabelText("What did you miss, or what do you want to ask?"), { target: { value: "« Passé ce délai » : je n'ai pas compris." } });
    fireEvent.click(within(form).getByRole("button", { name: "Save learning record" }));
    expect(await screen.findByText("Saved as learning record #88.")).toBeInTheDocument();
    const posts = writes(server);
    expect(posts.map((c) => c.path)).toEqual(["/api/captures"]);
    const doc = JSON.parse(posts[0].body) as Record<string, string>;
    expect(Object.keys(doc).sort()).toEqual(["capture_id", "original_context", "original_input", "schema_version", "source", "source_ref"]);
    // Mistake Notebook v1: the exact stored item, never the typed answer unless the learner includes it.
    expect((doc as unknown as { source_ref: unknown }).source_ref).toEqual({ type: "reading_item", record_id: 1, item: 3 });
    expect(doc.source).toBe("manual");
    expect(doc.capture_id).toMatch(/^reading-1-1-3-[0-9a-f-]{36}$/);
    expect(doc.original_context).toContain("Reading lesson #1:");
    expect(doc.original_context).toContain("authored example flh_reading_pack_v1/rd-email-chaudiere");
    expect(doc.original_context).toContain(items[2].question);
    expect(server.calls.some((c) => c.body.includes("réponse-privée-123"))).toBe(false);
    // ST-002: the typed answer is kept on this device only, under the kept-text key, and never sent.
    expect(stored.mock.calls.filter((args) => JSON.stringify(args).includes("réponse-privée-123")).every(([key]) => String(key).startsWith("flh.kept.v1:reading:"))).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Open record #88 in Learning Records" }));
    expect(await screen.findByText("Opened from a reading lesson.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "← Back to Reading" }));
    expect(screen.getByLabelText("Your answer to question 3")).toHaveValue("réponse-privée-123");
  });

  it("I missed it saves nothing by itself, then one click saves it to the Mistake Notebook", async () => {
    const server = newServer([lessonView()]);
    serve(server);
    await openReading();
    fireEvent.click(await screen.findByRole("button", { name: lessonView().lesson.title }));
    fireEvent.change(await screen.findByLabelText("Your answer to question 3"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Reveal answers and evidence" }));
    const q3 = screen.getByRole("group", { name: "Reference for question 3" });
    expect(within(q3).queryByRole("button", { name: "Save to Mistake Notebook" })).toBeNull();
    fireEvent.click(within(q3).getByRole("button", { name: "I missed it" }));
    expect(writes(server)).toEqual([]); // the self-check alone stores nothing
    expect(within(q3).getByText(/Not saved yet/)).toBeInTheDocument();
    expect(within(q3).getByText(/\(one tap;/)).toBeInTheDocument(); // W2A-003: phones tap
    fireEvent.click(within(q3).getByRole("button", { name: "Save to Mistake Notebook" }));
    expect(await within(q3).findByText(/Saved to your Mistake Notebook as learning record #88/)).toBeInTheDocument();
    const posts = writes(server);
    expect(posts.map((c) => c.path)).toEqual(["/api/captures"]);
    const doc = JSON.parse(posts[0].body) as { original_input: string; source_ref: unknown; source: string };
    expect(doc.source).toBe("manual");
    expect(doc.original_input).toBe(items[2].question);
    expect(doc.source_ref).toEqual({ type: "reading_item", record_id: 1, item: 3 });
    expect(within(q3).queryByRole("button", { name: "Save to Mistake Notebook" })).toBeNull();
    // "I got it" never offers the save.
    const q1 = screen.getByRole("group", { name: "Reference for question 1" });
    fireEvent.click(within(q1).getByRole("button", { name: "I got it" }));
    expect(within(q1).queryByRole("button", { name: "Save to Mistake Notebook" })).toBeNull();
  });

  // D7: the one-click save can carry the typed answer, only when the learner ticks it
  // (mistake-notebook contract: attempt only when the learner ticks it).
  // F35A finding 3: a lost response, then a changed answer, then Save again. The
  // record was stored the first time, so the page must say so, never a 409 "Not saved".
  it("after a lost response and a changed answer, Save again says saved, never Not saved", async () => {
    const server = newServer([lessonView()]);
    serve(server);
    await openReading();
    fireEvent.click(await screen.findByRole("button", { name: lessonView().lesson.title }));
    const sent = lostFirstCapture(88);
    const answer = await screen.findByLabelText("Your answer to question 3");
    fireEvent.change(answer, { target: { value: "le mardi" } });
    fireEvent.click(screen.getByRole("button", { name: "Reveal answers and evidence" }));
    const group = screen.getByRole("group", { name: "Reference for question 3" });
    fireEvent.click(within(group).getByRole("button", { name: "I missed it" }));
    fireEvent.click(within(group).getByRole("checkbox", { name: "Include my answer in the record: le mardi" }));
    fireEvent.click(within(group).getByRole("button", { name: "Save to Mistake Notebook" }));
    expect(await within(group).findByText(/No response from the server/)).toBeInTheDocument();
    fireEvent.change(answer, { target: { value: "le jeudi" } });
    fireEvent.click(within(group).getByRole("button", { name: "Save to Mistake Notebook" }));
    expect(await within(group).findByText(/(Saved to your Mistake Notebook as|already saved as) learning record #88[ .]/)).toBeInTheDocument();
    expect(within(group).queryByText(/Not saved/)).toBeNull();
    expect(sent).toHaveLength(2);
    const [a, b] = sent.map((x) => JSON.parse(x) as { capture_id: string });
    expect(b.capture_id).not.toBe(a.capture_id);
  });

  it("a resend with the answer unchanged replays the same capture and says saved", async () => {
    const server = newServer([lessonView()]);
    serve(server);
    await openReading();
    fireEvent.click(await screen.findByRole("button", { name: lessonView().lesson.title }));
    const sent = lostFirstCapture(88);
    fireEvent.change(await screen.findByLabelText("Your answer to question 3"), { target: { value: "le mardi" } });
    fireEvent.click(screen.getByRole("button", { name: "Reveal answers and evidence" }));
    const group = screen.getByRole("group", { name: "Reference for question 3" });
    fireEvent.click(within(group).getByRole("button", { name: "I missed it" }));
    fireEvent.click(within(group).getByRole("button", { name: "Save to Mistake Notebook" }));
    await within(group).findByText(/No response from the server/);
    fireEvent.click(within(group).getByRole("button", { name: "Save to Mistake Notebook" }));
    expect(await within(group).findByText(/(Saved to your Mistake Notebook as|already saved as) learning record #88[ .]/)).toBeInTheDocument();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toBe(sent[0]);
  });

  // F35A finding 6: the Save button is replaced by the saved message; focus goes to
  // that message, not to the page body.
  it("after the one-click save, keyboard focus is on the saved message, not the page body", async () => {
    const server = newServer([lessonView()]);
    serve(server);
    await openReading();
    fireEvent.click(await screen.findByRole("button", { name: lessonView().lesson.title }));
    fireEvent.change(await screen.findByLabelText("Your answer to question 3"), { target: { value: "le mardi" } });
    fireEvent.click(screen.getByRole("button", { name: "Reveal answers and evidence" }));
    const group = screen.getByRole("group", { name: "Reference for question 3" });
    fireEvent.click(within(group).getByRole("button", { name: "I missed it" }));
    const save = within(group).getByRole("button", { name: "Save to Mistake Notebook" });
    save.focus();
    fireEvent.click(save);
    const saved = await within(group).findByText(/Saved to your Mistake Notebook as learning record #88/);
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(saved.closest("[role=status]")).toBe(document.activeElement);
  });

  // F36A-001: the response is held back (as a slow network would); while it is on
  // its way the learner goes on to another answer box and types. The saved message
  // must not take the focus away from that box. When the learner stayed on the
  // pressed button, focus still goes to the message.
  describe("focus after a slow save (F36A-001)", () => {
    const openQ3 = async () => {
      const server = newServer([lessonView()]);
      serve(server);
      const release = holdCaptures();
      await openReading();
      fireEvent.click(await screen.findByRole("button", { name: lessonView().lesson.title }));
      fireEvent.change(await screen.findByLabelText("Your answer to question 3"), { target: { value: "le mardi" } });
      fireEvent.click(screen.getByRole("button", { name: "Reveal answers and evidence" }));
      const q3 = screen.getByRole("group", { name: "Reference for question 3" });
      return { q3, release };
    };
    const openForm = async () => {
      const { q3, release } = await openQ3();
      fireEvent.click(within(q3).getByRole("button", { name: "Save as a learning question…" }));
      const form = screen.getByRole("form", { name: "Save a missed point from question 3" });
      fireEvent.change(within(form).getByLabelText("What did you miss, or what do you want to ask?"), { target: { value: "Le délai m'a échappé." } });
      return { form, release };
    };
    const typeElsewhere = () => {
      const other = screen.getByLabelText("Your answer to question 2");
      other.focus();
      fireEvent.change(other, { target: { value: "Appeler l'entreprise." } });
      return other;
    };

    it("the one-click save leaves focus in the answer box the learner went to", async () => {
      const { q3, release } = await openQ3();
      fireEvent.click(within(q3).getByRole("button", { name: "I missed it" }));
      const save = within(q3).getByRole("button", { name: "Save to Mistake Notebook" });
      save.focus();
      fireEvent.click(save);
      const other = typeElsewhere();
      release();
      await within(q3).findByText(/Saved to your Mistake Notebook as learning record #88/);
      await act(async () => {});
      expect(document.activeElement).toBe(other);
      expect(other).toHaveValue("Appeler l'entreprise.");
    });

    it("the save-as-question form leaves focus in the answer box the learner went to", async () => {
      const { form, release } = await openForm();
      const save = within(form).getByRole("button", { name: "Save learning record" });
      save.focus();
      fireEvent.click(save);
      const other = typeElsewhere();
      release();
      await screen.findByText("Saved as learning record #88.");
      await act(async () => {});
      expect(document.activeElement).toBe(other);
    });

    it("when the learner stayed on the button, focus goes to the saved message (one-click and form)", async () => {
      const { q3, release } = await openQ3();
      fireEvent.click(within(q3).getByRole("button", { name: "I missed it" }));
      const save = within(q3).getByRole("button", { name: "Save to Mistake Notebook" });
      save.focus();
      fireEvent.click(save);
      release();
      const saved = await within(q3).findByText(/Saved to your Mistake Notebook as learning record #88/);
      await waitFor(() => expect(saved.closest("[role=status]")).toBe(document.activeElement));
      cleanup();
      // A fresh start, not a reload (a reload would reopen the same lesson, ST-002).
      window.history.replaceState(null, "", "/");
      window.localStorage.clear();
      const f = await openForm();
      const confirm = within(f.form).getByRole("button", { name: "Save learning record" });
      confirm.focus();
      fireEvent.click(confirm);
      f.release();
      const message = await screen.findByText("Saved as learning record #88.");
      await waitFor(() => expect(message.closest("[role=status]")).toBe(document.activeElement));
    });
    it("the move to the saved message does not scroll the page (preventScroll)", async () => {
      const focus = vi.spyOn(HTMLElement.prototype, "focus");
      const { q3, release } = await openQ3();
      fireEvent.click(within(q3).getByRole("button", { name: "I missed it" }));
      const save = within(q3).getByRole("button", { name: "Save to Mistake Notebook" });
      save.focus();
      fireEvent.click(save);
      release();
      const saved = await within(q3).findByText(/Saved to your Mistake Notebook as learning record #88/);
      const status = saved.closest("[role=status]");
      await waitFor(() => expect(status).toBe(document.activeElement));
      const onStatus = focus.mock.calls.filter((_, k) => focus.mock.contexts[k] === status);
      expect(onStatus).toEqual([[{ preventScroll: true }]]);
    });
  });

  // F37E-006: does focus drop to the page when a save fails or its outcome is unknown? The Save button stays, but it was
  // disabled while the request was on its way, and a browser moves focus off a focused button that becomes disabled (the
  // focus fixup rule; jsdom does neither that nor blur a disabled element, so the test blurs it just before the click's
  // re-render). Result: it does not. The workspace's focus rescue (workspace.tsx) gives focus back to the Save button once
  // it is enabled again, next to the message, which is announced (role=alert). A learner who went to another field keeps
  // their focus there.
  describe("focus after a failed or unknown save (F37E-006)", () => {
    const failCaptures = (how: "error" | "unknown") => {
      const inner = globalThis.fetch;
      globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input), "http://localhost");
        if (url.pathname === "/api/captures" && (init?.method ?? "GET") === "POST") {
          if (how === "unknown") throw new TypeError("Failed to fetch");
          return new Response(JSON.stringify({ error: "database is locked" }), { status: 500, headers: { "Content-Type": "application/json" } });
        }
        return inner(input, init);
      }) as typeof fetch;
    };
    const openQ3 = async (how: "error" | "unknown") => {
      serve(newServer([lessonView()]));
      failCaptures(how);
      await openReading();
      fireEvent.click(await screen.findByRole("button", { name: lessonView().lesson.title }));
      fireEvent.change(await screen.findByLabelText("Your answer to question 3"), { target: { value: "le mardi" } });
      fireEvent.click(screen.getByRole("button", { name: "Reveal answers and evidence" }));
      return screen.getByRole("group", { name: "Reference for question 3" });
    };
    const pressAndLoseFocus = (button: HTMLElement) => {
      button.focus();
      button.blur();
      fireEvent.click(button);
      expect(button).toBeDisabled();
      expect(document.activeElement).toBe(document.body);
    };
    for (const how of ["error", "unknown"] as const) {
      it(`one-click save (${how}): focus comes back to the Save button, not the page body`, async () => {
        const q3 = await openQ3(how);
        fireEvent.click(within(q3).getByRole("button", { name: "I missed it" }));
        const save = within(q3).getByRole("button", { name: "Save to Mistake Notebook" });
        pressAndLoseFocus(save);
        expect(await within(q3).findByRole("alert")).toHaveTextContent(how === "error" ? /Not saved/ : /No response from the server/);
        await waitFor(() => expect(document.activeElement).toBe(save));
        expect(save).toBeEnabled();
      });
      it(`save-as-question form (${how}): focus comes back to the submit button`, async () => {
        const q3 = await openQ3(how);
        fireEvent.click(within(q3).getByRole("button", { name: "Save as a learning question…" }));
        const form = screen.getByRole("form", { name: "Save a missed point from question 3" });
        fireEvent.change(within(form).getByLabelText("What did you miss, or what do you want to ask?"), { target: { value: "Le délai m'a échappé." } });
        const submit = within(form).getByRole("button", { name: "Save learning record" });
        pressAndLoseFocus(submit);
        await within(form).findByRole("alert");
        await waitFor(() => expect(document.activeElement).toBe(submit));
        expect(submit).toHaveTextContent(how === "unknown" ? "Send the same record again" : "Save learning record");
      });
    }
    it("a learner who went to another field keeps their focus when the save fails", async () => {
      const q3 = await openQ3("error");
      fireEvent.click(within(q3).getByRole("button", { name: "I missed it" }));
      pressAndLoseFocus(within(q3).getByRole("button", { name: "Save to Mistake Notebook" }));
      const other = screen.getByLabelText("Your answer to question 2");
      other.focus();
      await within(q3).findByRole("alert");
      await act(async () => {});
      expect(document.activeElement).toBe(other);
    });
  });

  it("the one-click save includes the typed answer when the learner ticks it", async () => {
    const server = newServer([lessonView()]);
    serve(server);
    await openReading();
    fireEvent.click(await screen.findByRole("button", { name: lessonView().lesson.title }));
    fireEvent.change(await screen.findByLabelText("Your answer to question 3"), { target: { value: "  le mardi " } });
    fireEvent.click(screen.getByRole("button", { name: "Reveal answers and evidence" }));
    const q3 = screen.getByRole("group", { name: "Reference for question 3" });
    fireEvent.click(within(q3).getByRole("button", { name: "I missed it" }));
    const tick = within(q3).getByRole("checkbox", { name: "Include my answer in the record: le mardi" });
    expect(tick).not.toBeChecked();
    fireEvent.click(tick);
    fireEvent.click(within(q3).getByRole("button", { name: "Save to Mistake Notebook" }));
    await within(q3).findByText(/Saved to your Mistake Notebook as learning record #88/);
    const doc = JSON.parse(writes(server)[0].body) as { source_ref: unknown };
    expect(doc.source_ref).toEqual({ type: "reading_item", record_id: 1, item: 3, attempt: "le mardi" });
  });

  it("the quick-save confirmation survives switching the self-check, and a repeat save says it is already saved", async () => {
    const server = newServer([lessonView()]);
    serve(server);
    const first = globalThis.fetch;
    let dup = false;
    globalThis.fetch = vi.fn(async (i: string | URL | Request, init?: RequestInit) => {
      if (dup && String(i).includes("/api/captures"))
        return new Response(JSON.stringify({ code: "source_already_saved", entry_id: 41, error: "saved" }), { status: 409, headers: { "Content-Type": "application/json" } });
      return first(i, init);
    }) as unknown as typeof fetch;
    await openReading();
    fireEvent.click(await screen.findByRole("button", { name: lessonView().lesson.title }));
    fireEvent.change(await screen.findByLabelText("Your answer to question 3"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Reveal answers and evidence" }));
    const q3 = screen.getByRole("group", { name: "Reference for question 3" });
    fireEvent.click(within(q3).getByRole("button", { name: "I missed it" }));
    fireEvent.click(within(q3).getByRole("button", { name: "Save to Mistake Notebook" }));
    await within(q3).findByText(/Saved to your Mistake Notebook as learning record #88/);
    fireEvent.click(within(q3).getByRole("button", { name: "I got it" }));
    fireEvent.click(within(q3).getByRole("button", { name: "I missed it" }));
    expect(within(q3).getByText(/Saved to your Mistake Notebook as learning record #88/)).toBeInTheDocument();
    expect(within(q3).queryByRole("button", { name: "Save to Mistake Notebook" })).toBeNull();
    expect(within(q3).queryByRole("button", { name: "Save as a learning question…" })).toBeNull();
    expect(writes(server).length).toBe(1);
  });

  it("a fast double click on Save to Mistake Notebook sends one capture", async () => {
    const server = newServer([lessonView()]);
    serve(server);
    await openReading();
    fireEvent.click(await screen.findByRole("button", { name: lessonView().lesson.title }));
    fireEvent.change(await screen.findByLabelText("Your answer to question 3"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Reveal answers and evidence" }));
    const q3 = screen.getByRole("group", { name: "Reference for question 3" });
    fireEvent.click(within(q3).getByRole("button", { name: "I missed it" }));
    const save = within(q3).getByRole("button", { name: "Save to Mistake Notebook" });
    fireEvent.click(save);
    fireEvent.click(save);
    await within(q3).findByText(/Saved to your Mistake Notebook as learning record #88/);
    expect(writes(server).length).toBe(1);
  });

  it("a quick save that finds the question already saved shows the existing record, not a second one", async () => {
    const server = newServer([lessonView()]);
    serve(server);
    const first = globalThis.fetch;
    globalThis.fetch = vi.fn(async (i: string | URL | Request, init?: RequestInit) => {
      if (String(i).includes("/api/captures"))
        return new Response(JSON.stringify({ code: "source_already_saved", entry_id: 41, error: "saved" }), { status: 409, headers: { "Content-Type": "application/json" } });
      return first(i, init);
    }) as unknown as typeof fetch;
    await openReading();
    fireEvent.click(await screen.findByRole("button", { name: lessonView().lesson.title }));
    fireEvent.change(await screen.findByLabelText("Your answer to question 3"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Reveal answers and evidence" }));
    const q3 = screen.getByRole("group", { name: "Reference for question 3" });
    fireEvent.click(within(q3).getByRole("button", { name: "I missed it" }));
    fireEvent.click(within(q3).getByRole("button", { name: "Save to Mistake Notebook" }));
    expect(await within(q3).findByText(/already saved as learning record #41/)).toBeInTheDocument();
    expect(within(q3).queryByText(/as learning record #88/)).toBeNull();
  });

  it("sends the typed answer with the record only when the learner ticks it (Mistake Notebook)", async () => {
    const server = newServer([lessonView()]);
    serve(server);
    await openReading();
    fireEvent.click(await screen.findByRole("button", { name: lessonView().lesson.title }));
    fireEvent.change(await screen.findByLabelText("Your answer to question 3"), { target: { value: "Le technicien revient demain." } });
    fireEvent.click(screen.getByRole("button", { name: "Reveal answers and evidence" }));
    const q3 = screen.getByRole("group", { name: "Reference for question 3" });
    fireEvent.click(within(q3).getByRole("button", { name: "Save as a learning question…" }));
    const form = screen.getByRole("form", { name: "Save a missed point from question 3" });
    const include = within(form).getByRole("checkbox", { name: "Include my answer in the record: Le technicien revient demain." });
    expect(include).not.toBeChecked();
    fireEvent.click(include);
    fireEvent.change(within(form).getByLabelText("What did you miss, or what do you want to ask?"), { target: { value: "Le délai m'a échappé." } });
    fireEvent.click(within(form).getByRole("button", { name: "Save learning record" }));
    expect(await screen.findByText("Saved as learning record #88.")).toBeInTheDocument();
    const doc = JSON.parse(writes(server)[0].body) as { source_ref: unknown };
    expect(doc.source_ref).toEqual({ type: "reading_item", record_id: 1, item: 3, attempt: "Le technicien revient demain." });
  });

  it("prepares an exercise for a learner passage under a key and, after a lost response, finds it by that key", async () => {
    const server = newServer([], "lost");
    serve(server);
    await openReading();
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Mon courriel" } });
    fireEvent.change(screen.getByLabelText("Source link (optional, https)"), { target: { value: "https://example.org/courriel" } });
    fireEvent.change(screen.getByLabelText("French passage"), { target: { value: passageText } });
    fireEvent.click(screen.getByRole("button", { name: "Save passage" }));
    expect(await screen.findByText("Passage version 1: 4 paragraphs.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the source ↗" })).toHaveAttribute("rel", "noopener noreferrer");
    fireEvent.click(screen.getByRole("button", { name: "Prepare exercise" }));
    expect(await screen.findByRole("region", { name: "Reading exercise" })).toBeInTheDocument();
    const prepares = server.calls.filter((c) => c.method === "POST" && c.path.endsWith("/exercises"));
    expect(prepares).toHaveLength(1);
    expect(prepares[0].key).toMatch(/^[0-9a-f-]{36}$/);
    expect(server.calls.filter((c) => c.path === `/api/reading/preparations/${prepares[0].key}`)).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Reveal answers and evidence" }));
    expect(screen.getByText(/Prepared by/)).toBeInTheDocument();
  });

  it("an unknown preparation outcome needs an acknowledged retry", async () => {
    const unknown: ReadingPreparation = { id: 9, operation_id: "x", passage_id: 1, after_unknown: false, started_at: "t", deadline_at: "t", finished_at: "t", state: "unknown", exercise_id: 3 };
    const failed: ReadingExercise = { ...authoredExercise(3), status: "failed", failure_code: "provider_timeout", content: null, generator: "openai:fake-model:reading_exercise_v1" };
    const server = newServer([lessonView({ lesson: { ...lessonView().lesson, origin: "learner", pack_passage_id: null }, exercises: [failed], preparations: [unknown], state: "outcome_unknown" })]);
    serve(server);
    const list = await openReading();
    expect(await within(list).findByText("Outcome unknown")).toBeInTheDocument();
    fireEvent.click(within(list).getByRole("button", { name: lessonView().lesson.title }));
    expect(await screen.findByText(/It may have been processed and billed/)).toBeInTheDocument();
    expect(screen.queryByText(/The last preparation failed/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry preparation (may be billed again)" }));
    await screen.findByRole("region", { name: "Reading exercise" });
    const posts = writes(server);
    expect(posts).toHaveLength(1);
    expect(JSON.parse(posts[0].body)).toEqual({ confirm_unknown_retry: true });
  });

  it("says when preparation is off, while authored examples still work", async () => {
    const server = newServer([lessonView({ lesson: { ...lessonView().lesson, origin: "learner", pack_passage_id: null }, exercises: [], state: "ready_to_prepare" })], "disabled");
    serve(server);
    await openReading();
    fireEvent.click(await screen.findByRole("button", { name: lessonView().lesson.title }));
    // DF-004: the learner's sentence names no setting; the folded operator hint does.
    const off = await screen.findByText("Exercise preparation is off on this FLH. Your passage is saved, and the authored examples still work.");
    expect(off.textContent).not.toMatch(/READING_PROVIDER/);
    expect(screen.getByText("Server setting: READING_PROVIDER=disabled").closest("details")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Prepare exercise" })).toBeNull();
  });

  it("is offered in Simplified Chinese, with the French kept as written", async () => {
    window.localStorage.setItem("flh.ui-locale.v1", "zh-CN");
    serve(newServer([lessonView()]));
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    fireEvent.click(screen.getByRole("button", { name: "阅读" }));
    fireEvent.click(await screen.findByRole("button", { name: lessonView().lesson.title }));
    expect(await screen.findByRole("button", { name: "显示答案和依据" })).toBeInTheDocument();
    expect(screen.getByText("推断——文中没有直接说明")).toBeInTheDocument();
    expect(screen.getByText(items[0].question)).toBeInTheDocument();
  });

  it("is not part of the public demo", async () => {
    const server = newServer([lessonView()]);
    serve(server);
    render(
      <StrictMode>
        <PublicDemoApp />
      </StrictMode>,
    );
    expect(await screen.findByRole("search")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reading" })).toBeNull();
    await waitFor(() => expect(server.calls.length).toBeGreaterThan(0));
    expect(server.calls.filter((c) => c.path.startsWith("/api/reading"))).toEqual([]);
  });
});

describe("Reading opened from the Mistake Notebook (FLH sections v1)", () => {
  it("marks the saved question when the lesson still shows its exercise", async () => {
    serve(newServer([lessonView()]));
    render(
      <LocaleProvider>
        <Reading openRequest={{ lessonId: 1, nonce: 1, target: { exerciseId: 1, item: 2, version: 1 } }} />
      </LocaleProvider>,
    );
    expect(await screen.findByText(/Opened from the Mistake Notebook for question 2 of exercise #1 \(passage version 1\)\. Question 2 is marked below\./)).toBeTruthy();
    expect(document.getElementById("reading-item-1-2")?.className).toContain("notebook-target");
    expect(document.getElementById("reading-item-1-1")?.className).not.toContain("notebook-target");
  });

  it("says so, instead of pointing at another question, when the lesson now shows a newer version", async () => {
    const newer = lessonView({ passage: { id: 2, version: 2, segments, created_at: "2026-11-10T09:00:00Z" }, versions: 2, exercises: [authoredExercise(7, 2), authoredExercise(1, 1)] });
    serve(newServer([newer]));
    render(
      <LocaleProvider>
        <Reading openRequest={{ lessonId: 1, nonce: 1, target: { exerciseId: 1, item: 2, version: 1 } }} />
      </LocaleProvider>,
    );
    expect(await screen.findByText(/This lesson now shows version 2, so that question is not shown here/)).toBeTruthy();
    expect(document.querySelector(".notebook-target")).toBeNull();
  });
});

describe("A passage from a .txt or .md file", () => {
  const box = () => screen.getByLabelText("French passage") as HTMLTextAreaElement;
  const title = () => screen.getByLabelText("Title") as HTMLInputElement;
  const pick = (content: string | ArrayBuffer, name = "abeilles.md") => {
    const input = screen.getByLabelText("Load a .txt or .md file") as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File([content], name)] } });
  };
  // Holds every file read until the test lets it finish, in any order.
  const holdReads = () => {
    const held: { reader: FileReader; content: string }[] = [];
    vi.spyOn(FileReader.prototype, "readAsText").mockImplementation(function (this: FileReader) {
      held.push({ reader: this, content: "" });
    });
    return {
      count: () => held.length,
      fail: async (index: number) => {
        const { reader } = held[index];
        Object.defineProperty(reader, "error", { value: new Error("disk gone"), configurable: true });
        await act(async () => {
          reader.onerror?.call(reader, new ProgressEvent("error") as ProgressEvent<FileReader>);
        });
      },
      finish: async (index: number, content: string) => {
        const { reader } = held[index];
        Object.defineProperty(reader, "result", { value: content, configurable: true });
        await act(async () => {
          reader.onload?.call(reader, new ProgressEvent("load") as ProgressEvent<FileReader>);
        });
      },
    };
  };
  const note = "﻿---\r\ntitle: Les abeilles\r\ntags: [nature]\r\n---\r\nLes [[abeille|abeilles]] vivent en [[ruche]].\r\n\r\nElles volent.\r\n";

  async function open() {
    const server = newServer([]);
    serve(server);
    await openReading();
    return server;
  }

  it("fills the title and the passage, keeps nothing, and saves only on the button", async () => {
    const server = await open();
    const stored = vi.spyOn(Storage.prototype, "setItem");
    const before = server.calls.length;
    pick(note);
    await waitFor(() => expect(box().value).toBe("Les abeilles vivent en ruche.\n\nElles volent."));
    expect(title().value).toBe("Les abeilles");
    expect(screen.getByText("Loaded abeilles.md. Read the text before saving.")).toBeInTheDocument();
    expect(server.calls.length).toBe(before);
    expect(stored).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Save passage" }));
    expect(await screen.findByText("Passage version 1: 2 paragraphs.")).toBeInTheDocument();
    expect(writes(server).map((c) => c.path)).toEqual(["/api/reading/lessons"]);
    expect(JSON.parse(writes(server)[0].body)).toEqual({ title: "Les abeilles", source_url: "", text: "Les abeilles vivent en ruche.\n\nElles volent." });
  });

  it("keeps a typed title, replaces one it filled itself, and can put the previous text back", async () => {
    await open();
    pick("# Premier\n\nUn.", "a.md");
    await waitFor(() => expect(title().value).toBe("Premier"));
    pick("# Second\n\nDeux.", "b.md");
    await waitFor(() => expect(title().value).toBe("Second"));
    pick("Trois, sans titre.", "c.txt");
    await waitFor(() => expect(box().value).toBe("Trois, sans titre."));
    expect(title().value).toBe(""); // the title it had filled belonged to the previous file
    fireEvent.change(title(), { target: { value: "Le mien" } });
    pick("# Quatrième\n\nQuatre.", "d.md");
    await waitFor(() => expect(box().value).toBe("# Quatrième\n\nQuatre."));
    expect(title().value).toBe("Le mien");
    fireEvent.click(screen.getByRole("button", { name: "Put the previous text back" }));
    expect(box().value).toBe("Trois, sans titre.");
    expect(title().value).toBe("Le mien");
    // Putting text back loses nothing: what it replaced can be put back too.
    fireEvent.click(screen.getByRole("button", { name: "Put the previous text back" }));
    expect(box().value).toBe("# Quatrième\n\nQuatre.");
    // A title a file filled in is still the file's after being put back.
    fireEvent.change(title(), { target: { value: "" } });
    pick("# Cinq\n\nCinq.", "e.md");
    await waitFor(() => expect(title().value).toBe("Cinq"));
    pick("# Six\n\nSix.", "f.md");
    await waitFor(() => expect(title().value).toBe("Six"));
    fireEvent.click(screen.getByRole("button", { name: "Put the previous text back" }));
    pick("# Sept\n\nSept.", "g.md");
    await waitFor(() => expect(title().value).toBe("Sept"));
  });

  it("keeps the earlier text at hand when the same file is loaded again", async () => {
    await open();
    fireEvent.change(box(), { target: { value: "Mon brouillon." } });
    pick("# Un\n\nUn.", "a.md");
    await waitFor(() => expect(title().value).toBe("Un"));
    pick("# Un\n\nUn.", "a.md");
    await new Promise((done) => setTimeout(done, 50)); // the second read has nothing new to wait for
    fireEvent.click(screen.getByRole("button", { name: "Put the previous text back" }));
    expect(box().value).toBe("Mon brouillon.");
    expect(title().value).toBe("");
  });

  it("names every limit that is exceeded, cuts nothing and follows the box", async () => {
    await open();
    const text = [...Array.from({ length: 31 }, (_, i) => `Paragraphe ${i}.`), "é".repeat(5800)].join("\n\n");
    pick(text, "long.txt");
    await waitFor(() => expect(box().value).toBe(text));
    expect(screen.getByText(/^6,\d{3} characters: \d+ over the limit of 6,000\.$/)).toBeInTheDocument();
    expect(screen.getByText("32 paragraphs: 2 over the limit of 30.")).toBeInTheDocument();
    expect(screen.getByText("Paragraph p32 has 5,800 characters; the limit is 1,500. Split it with a blank line.")).toBeInTheDocument();
    expect(screen.getByText("Nothing was cut. Shorten the text before saving.")).toBeInTheDocument();
    fireEvent.change(box(), { target: { value: "Court." } });
    expect(screen.queryByText(/over the limit|the limit is/)).toBeNull();
  });

  it("changes nothing for a file it cannot use, and does not read one over 1 MB", async () => {
    const server = await open();
    fireEvent.change(box(), { target: { value: "Mon texte." } });
    pick(new Uint8Array([0xe9, 0x74, 0xe9]).buffer, "latin1.txt");
    expect(await screen.findByRole("alert")).toHaveTextContent("Nothing was changed. This is not readable UTF-8 text");
    const read = vi.spyOn(FileReader.prototype, "readAsText");
    pick(new ArrayBuffer(1024 * 1024 + 1), "gros.md");
    expect(await screen.findByText(/gros\.md is larger than 1 MB, so it was not read\./)).toBeInTheDocument();
    expect(read).not.toHaveBeenCalled();
    expect(box().value).toBe("Mon texte.");
    expect(title().value).toBe("");
    expect(writes(server)).toEqual([]);
  });

  it("lets a file that finishes reading late change nothing once a newer file was chosen", async () => {
    await open();
    const reads = holdReads();
    pick("# Vieux\n\nVieux.", "vieux.md");
    pick("# Nouveau\n\nNouveau.", "nouveau.md");
    expect(reads.count()).toBe(2);
    await reads.finish(1, "# Nouveau\n\nNouveau.");
    await waitFor(() => expect(title().value).toBe("Nouveau"));
    await reads.finish(0, "# Vieux\n\nVieux.");
    expect(title().value).toBe("Nouveau");
    expect(box().value).toBe("# Nouveau\n\nNouveau.");
    expect(screen.queryByText(/vieux\.md/)).toBeNull();
  });

  it("lets a file that fails to read late say nothing once a newer file was chosen", async () => {
    await open();
    const reads = holdReads();
    pick("# Vieux\n\nVieux.", "vieux.md");
    pick("# Nouveau\n\nNouveau.", "nouveau.md");
    await reads.finish(1, "# Nouveau\n\nNouveau.");
    await waitFor(() => expect(title().value).toBe("Nouveau"));
    await reads.fail(0);
    expect(title().value).toBe("Nouveau");
    expect(screen.queryByText(/vieux\.md/)).toBeNull();
  });
});

describe("text file helpers", () => {
  it("notebookItemDomId names one item of one exercise per skill", () => {
    expect(notebookItemDomId("reading", 1, 2)).toBe("reading-item-1-2");
    expect(notebookItemDomId("listening", 1, 2)).toBe("listening-item-1-2");
    expect(notebookItemDomId("reading", 1, 23)).not.toBe(notebookItemDomId("reading", 12, 3));
  });

  it("readFileText decodes UTF-8, drops a byte-order mark and keeps line endings", async () => {
    expect(await readFileText(new File(["Où êtes-vous ?\r\nÀ Noël."], "a.txt"))).toBe("Où êtes-vous ?\r\nÀ Noël.");
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("ça")]);
    expect(await readFileText(new File([bom], "b.txt"))).toBe("ça");
    expect(await readFileText(new File([], "empty.txt"))).toBe("");
    // Bytes that are not UTF-8 come back as U+FFFD, which isUnreadableText refuses.
    const latin1 = await readFileText(new File([new Uint8Array([0x63, 0xe7, 0x61])], "c.txt"));
    expect(latin1).toBe("c\ufffda");
    expect(isUnreadableText(latin1)).toBe(true);
  });

  it("readFileText rejects with the reader's error", async () => {
    vi.spyOn(FileReader.prototype, "readAsText").mockImplementation(function (this: FileReader) {
      Object.defineProperty(this, "error", { value: new DOMException("gone", "NotReadableError"), configurable: true });
      this.onerror?.call(this, new ProgressEvent("error") as ProgressEvent<FileReader>);
    });
    await expect(readFileText(new File(["x"], "x.txt"))).rejects.toThrow("gone");
  });

  it("isUnreadableText allows tabs and line breaks but refuses other control characters", () => {
    expect(isUnreadableText("Ligne 1\tA\nLigne 2\r\n« guillemets » — œ")).toBe(false);
    expect(isUnreadableText("")).toBe(false);
    for (const bad of ["\u0000", "\u0008", "\u000b", "\u000c", "\u000e", "\u001f", "\u007f", "\u0085", "\u009f", "\ufffd"])
      expect(isUnreadableText(`a${bad}b`), JSON.stringify(bad)).toBe(true);
    // Just outside the refused ranges.
    for (const ok of ["\u00a0", "\u0020", "\ufffc", "\ufeff"]) expect(isUnreadableText(`a${ok}b`), JSON.stringify(ok)).toBe(false);
  });

  it("caps a text file at one mebibyte", () => {
    expect(MAX_TEXT_FILE_BYTES).toBe(1048576);
  });
});

describe("Reading: an example's kind in words (F14A)", () => {
  it("has a word in both languages for every kind the server can send", async () => {
    const { messages: enR } = await import("../i18n/en/reading");
    const { messages: zhR } = await import("../i18n/zh-CN/reading");
    const pack = JSON.parse(readFileSync(resolve(process.cwd(), "..", "internal/reading/pack/reading_pack_v1.json"), "utf8")) as { passages: { format: string }[] };
    const kinds = [...new Set(pack.passages.map((p) => p.format))];
    expect(kinds.length).toBeGreaterThanOrEqual(5);
    for (const k of kinds) {
      expect(enR[`reading.format.${k}` as keyof typeof enR], k).toMatch(/^[a-z ]+$/);
      expect(zhR[`reading.format.${k}` as keyof typeof zhR], k).toMatch(/[\u4e00-\u9fff]/);
    }
  });

  for (const loc of ["en", "zh-CN"] as const)
    it(`${loc}: shows the kind in words, and an unknown kind as it came`, async () => {
      window.localStorage.setItem("flh.ui-locale.v1", loc);
      serve(newServer());
      const base = globalThis.fetch;
      globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        if (new URL(String(input), "http://localhost").pathname !== "/api/reading/examples") return base(input, init);
        const r = await base(input, init);
        const body = (await r.json()) as { examples: Record<string, unknown>[] };
        body.examples = [...body.examples, { ...body.examples[0], id: "rd-odd", title: "Odd", format: "postcard" }];
        return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
      }) as unknown as typeof fetch;
      render(
        <StrictMode>
          <App />
        </StrictMode>,
      );
      fireEvent.click(screen.getByRole("button", { name: loc === "en" ? "Reading" : "阅读" }));
      const odd = (await screen.findByText("Odd")).parentElement!;
      expect(odd.textContent).toContain("postcard ·");
      const first = (await screen.findByText(/visite d'entretien de la chaudière/)).parentElement!;
      expect(first.textContent).toContain(loc === "en" ? "email ·" : "电子邮件 ·");
      expect(first.textContent).not.toMatch(/email · .*email/);
    });
});

describe("ST-005: a failed load says what happened in words", () => {
  it("names no status code when the session has ended", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "authentication required" }), { status: 401, headers: { "Content-Type": "application/json" } })));
    render(
      <LocaleProvider>
        <Reading />
      </LocaleProvider>,
    );
    const alert = await screen.findByText(/^Could not load your reading lessons:/);
    expect(alert.textContent).toContain("You are signed out, so nothing was done.");
    expect(alert.textContent).not.toMatch(/\(401\)/);
    vi.unstubAllGlobals();
  });
});

describe("ST-002/ST-003: a lesson stays put on reload and phone Back leads to the list", () => {
  const back = async () => {
    await act(async () => {
      window.history.back();
      await new Promise((r) => setTimeout(r, 30));
    });
  };

  it("opening a lesson adds one history entry; Back shows the list, Back again leaves Reading", async () => {
    window.history.replaceState(null, "", "#/today");
    serve(newServer([lessonView()]));
    await openReading();
    const before = window.history.length;
    fireEvent.click(await screen.findByRole("button", { name: lessonView().lesson.title }));
    await screen.findByRole("button", { name: "Reveal answers and evidence" });
    expect(window.history.length).toBe(before + 1);
    expect(window.location.hash).toBe("#/reading");
    await back();
    expect(await screen.findByRole("region", { name: "Saved reading lessons" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reveal answers and evidence" })).toBeNull();
    expect(window.location.hash).toBe("#/reading");
    await back();
    await waitFor(() => expect(window.location.hash).not.toBe("#/reading"));
  });

  it("the page's own Back uses the same entry, so phone Back afterwards does not show the list twice", async () => {
    serve(newServer([lessonView()]));
    await openReading();
    const before = window.history.length;
    fireEvent.click(await screen.findByRole("button", { name: lessonView().lesson.title }));
    await screen.findByRole("button", { name: "Reveal answers and evidence" });
    fireEvent.click(await screen.findByRole("button", { name: "← All reading lessons" }));
    expect(await screen.findByRole("region", { name: "Saved reading lessons" })).toBeInTheDocument();
    await waitFor(() => expect(window.history.state?.flhOpen ?? null).toBeNull());
    // Forward is still possible, but the list is the current entry, one below the lesson.
    expect(window.history.length).toBe(before + 1);
    // So the next phone Back leaves Reading at once instead of showing the list a second time.
    await back();
    await waitFor(() => expect(window.location.hash).not.toBe("#/reading"));
  });

  it("after another section and back, the lesson still shown is an entry again: Back shows the list, a reload reopens it", async () => {
    window.history.replaceState(null, "", "#/today");
    serve(newServer([lessonView()]));
    await openReading();
    fireEvent.click(await screen.findByRole("button", { name: lessonView().lesson.title }));
    await screen.findByRole("button", { name: "Reveal answers and evidence" });
    fireEvent.click(screen.getAllByRole("button", { name: "Review Today" })[0]);
    await waitFor(() => expect(window.location.hash).toBe("#/today"));
    fireEvent.click(screen.getByRole("button", { name: "Reading" }));
    await waitFor(() => expect(window.location.hash).toBe("#/reading"));
    // Reading was kept, so the lesson is still shown, and its entry names it.
    expect(screen.getByRole("button", { name: "Reveal answers and evidence" })).toBeInTheDocument();
    await waitFor(() => expect(window.history.state?.flhOpen?.id ?? null).toBe(lessonView().lesson.id));
    cleanup(); // reload
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    expect(await screen.findByRole("button", { name: "Reveal answers and evidence" })).toBeInTheDocument();
    await back();
    expect(await screen.findByRole("region", { name: "Saved reading lessons" })).toBeInTheDocument();
    expect(window.location.hash).toBe("#/reading");
    await back();
    await waitFor(() => expect(window.location.hash).toBe("#/today"));
  });

  it("a reload reopens the same lesson with the typed answer kept on this device", async () => {
    serve(newServer([lessonView()]));
    await openReading();
    fireEvent.click(await screen.findByRole("button", { name: lessonView().lesson.title }));
    fireEvent.change(await screen.findByLabelText("Your answer to question 1"), { target: { value: "Pour donner les clés." } });
    cleanup(); // the page goes away; the address, history entry and browser storage stay
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    const answer = (await screen.findByLabelText("Your answer to question 1")) as HTMLTextAreaElement;
    expect(answer.value).toBe("Pour donner les clés.");
    expect(screen.getByRole("heading", { name: lessonView().lesson.title })).toBeInTheDocument();
    expect(screen.getByText("This is the text you typed earlier on this device. It is not saved yet.")).toBeInTheDocument();
    // Nothing typed was sent anywhere.
  });

  // OS-005 check: the typed answers are kept per exercise, not per saved
  // version, and saving a mistake never drops them; an answer changed while
  // that save is on its way is still there after a reload.
  it("an answer changed while a mistake is being saved is kept through a reload", async () => {
    const server = newServer([lessonView()]);
    serve(server);
    await openReading();
    fireEvent.click(await screen.findByRole("button", { name: lessonView().lesson.title }));
    const release = holdCaptures();
    const answer = await screen.findByLabelText("Your answer to question 3");
    fireEvent.change(answer, { target: { value: "le mardi" } });
    fireEvent.click(screen.getByRole("button", { name: "Reveal answers and evidence" }));
    const group = screen.getByRole("group", { name: "Reference for question 3" });
    fireEvent.click(within(group).getByRole("button", { name: "I missed it" }));
    fireEvent.click(within(group).getByRole("checkbox", { name: "Include my answer in the record: le mardi" }));
    fireEvent.click(within(group).getByRole("button", { name: "Save to Mistake Notebook" }));
    fireEvent.change(answer, { target: { value: "le jeudi, je crois" } });
    await act(async () => release());
    expect(await within(group).findByText(/Saved to your Mistake Notebook as learning record/)).toBeInTheDocument();
    expect(answer).toHaveValue("le jeudi, je crois");
    cleanup();
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    expect(await screen.findByLabelText("Your answer to question 3")).toHaveValue("le jeudi, je crois");
  });
});

describe("ST-004: on a phone the lesson's French comes first", () => {
  const phone = (matches: boolean) =>
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: matches && query === "(max-width: 640px)", media: query, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false }));

  it("≤640 px: the notes fold into About this page and the passage comes before its switches; wide: unchanged", async () => {
    phone(true);
    serve(newServer([lessonView()]));
    render(
      <LocaleProvider>
        <Reading openRequest={{ lessonId: 1, nonce: 1 }} />
      </LocaleProvider>,
    );
    await screen.findByRole("heading", { name: lessonView().lesson.title });
    const lessonPanel = screen.getByRole("region", { name: "Reading lesson" });
    const about = lessonPanel.querySelector("details.page-about")!;
    expect(about).not.toBeNull();
    expect(about.hasAttribute("open")).toBe(false);
    expect(about.querySelector("summary")!.textContent).toBe("About this page");
    // Every word is still there, inside the fold.
    expect(about.textContent).toContain("Practice material: this is not an official exam assessment");
    const passage = passageRegion();
    const firstLine = passage.querySelector("p.reading-paragraph")!;
    const sw = screen.getByRole("checkbox", { name: "Mark my saved words in the passage" });
    expect(firstLine.compareDocumentPosition(sw) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    cleanup();
    phone(false);
    render(
      <LocaleProvider>
        <Reading openRequest={{ lessonId: 1, nonce: 2 }} />
      </LocaleProvider>,
    );
    await screen.findByRole("heading", { name: lessonView().lesson.title });
    const wide = screen.getByRole("region", { name: "Reading lesson" });
    expect(wide.querySelector("details.page-about")).toBeNull();
    expect(wide.textContent).toContain("Practice material: this is not an official exam assessment");
    const sw2 = screen.getByRole("checkbox", { name: "Mark my saved words in the passage" });
    expect(sw2.compareDocumentPosition(passageRegion().querySelector("p.reading-paragraph")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    vi.unstubAllGlobals();
  });
});
