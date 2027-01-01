// Exam Listening Lesson v1 and Daily Listening in the private workbench, against
// a stateful fake server built from the authored French fixture
// (test/listeningFixture).
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { LocaleProvider } from "../i18n";
import { Listening } from "./Listening";
import PublicDemoApp from "../PublicDemoApp";
import {
  completed,
  content,
  currentExerciseId,
  lesson,
  material,
  notificationAttempt,
  parseTranscript,
  preparation,
  segments,
  transcriptText,
} from "../test/listeningFixture";
import type {
  ListeningDaily,
  ListeningExercise,
  ListeningLesson,
  ListeningNotification,
  ListeningPreparationResult,
  ListeningPullRun,
} from "../types/listening";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

type Call = { method: string; path: string; body: string; key: string | null };
type Server = {
  lessons: ListeningLesson[];
  prepare: "ok" | "invalid_output" | "disabled" | "timeout" | "lost";
  calls: Call[];
  // Daily Listening; off when absent.
  daily?: ListeningDaily;
  pull?: "ok" | "busy" | "lost";
  notify?: "ok";
  // Attempts and runs recorded under their keys.
  prepared?: Map<string, ListeningPreparationResult>;
  runs?: Map<string, ListeningPullRun>;
  sent?: Map<string, ListeningNotification>;
};

const dailyOff: ListeningDaily = {
  pull_enabled: false,
  source: { enabled: false, name: null },
  preparation: { enabled: false, generator: null, daily_cap: 1, timezone: "UTC", today: "2026-11-09", used_today: 0 },
  notification: { enabled: false, channel: null },
  last_run: null,
};
const dailyOn: ListeningDaily = {
  pull_enabled: true,
  source: { enabled: true, name: "youtube-data-api-v3:playlistItems" },
  preparation: { enabled: true, generator: "openai:fake-model:listening_exercise_v1", daily_cap: 1, timezone: "Europe/Paris", today: "2026-11-09", used_today: 0 },
  notification: { enabled: true, channel: "telegram" },
  last_run: null,
};

const pullRun = (id: number, key: string, overrides: Partial<ListeningPullRun> = {}): ListeningPullRun => ({
  id,
  operation_id: key,
  trigger: "manual",
  status: "finished",
  started_at: "2026-11-09T07:30:00Z",
  lease_expires_at: "2026-11-09T07:33:00Z",
  finished_at: "2026-11-09T07:30:02Z",
  source: { outcome: "ok", failure: null },
  items: { seen: 1, created: 1, known: 0, skipped: 0 },
  preparation: { outcome: "nothing_to_prepare", attempt: null },
  notification: { outcome: "nothing_ready", attempt: null },
  ...overrides,
});

// stateOf derives a material's state the way the backend does.
function stateOf(l: ListeningLesson): ListeningLesson["state"] {
  if (!l.transcript) return "waiting_for_transcript";
  const p = l.preparations[0];
  if (p?.state === "in_progress") return "in_progress";
  if (p?.state === "unknown") return "outcome_unknown";
  const ex = l.exercises.filter((e) => e.transcript_id === l.transcript!.id);
  if (ex.some((e) => e.status === "completed")) return "prepared";
  return ex[0]?.status === "failed" ? "failed" : "ready_to_prepare";
}

// serve keeps lessons across renders (a "reload" re-reads the same state).
function serve(server: Server) {
  server.prepared ??= new Map();
  server.runs ??= new Map();
  server.sent ??= new Map();
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    const body = String(init?.body ?? "");
    const key = (init?.headers as Record<string, string> | undefined)?.["Idempotency-Key"] ?? null;
    server.calls.push({ method, path: url.pathname, body, key });
    const p = url.pathname;
    const generation = server.prepare === "disabled" ? { enabled: false, generator: null } : lesson().generation;
    const notification = { enabled: !!server.daily?.notification.enabled, channel: server.daily?.notification.channel ?? null };
    const view = (l: ListeningLesson) => ({ ...l, generation, notification, state: stateOf(l), current_exercise_id: currentExerciseId(l) });
    const find = (id: number) => server.lessons.find((l) => l.material.id === id);
    let m: RegExpExecArray | null;
    if (p === "/api/saved-phrases" && method === "GET") return json(200, { schema_version: "saved_phrases_v1", rule: "r", saved: 0, items: [] });
    if (p === "/api/saved-phrases" && method === "POST") {
      const b = JSON.parse(body) as { phrase: string; sentence: string; source_kind: string; source_id: number; position: string };
      return json(200, { changed: true, item: { id: 1, phrase: b.phrase, sentence: b.sentence, source_kind: b.source_kind, source_id: b.source_id, source_position: b.position, saved: true, saved_at: "t", changed_at: "t" } });
    }
    if (method === "GET" && p === "/api/listening/materials") {
      return json(200, {
        generation,
        materials: server.lessons.map((l) => ({
          material: l.material,
          transcript_version: l.transcript?.version ?? null,
          segment_count: l.transcript?.segments.length ?? 0,
          latest_exercise: l.exercises[0] ? { ...l.exercises[0], content: null } : null,
          state: stateOf(l),
          in_playlist: l.in_playlist,
        })),
      });
    }
    if (method === "POST" && p === "/api/listening/materials") {
      const req = JSON.parse(body) as { source_url: string; title: string; transcript: string };
      const id = server.lessons.length + 1;
      const l: ListeningLesson = lesson({
        material: { ...material, id, title: req.title },
        transcript: req.transcript.trim() ? { id: id * 10, version: 1, has_timestamps: true, segments: parseTranscript(req.transcript), created_at: "t" } : null,
      });
      server.lessons.push(l);
      return json(201, view(l));
    }
    if ((m = /^\/api\/listening\/materials\/(\d+)$/.exec(p)) && method === "GET") {
      const l = find(Number(m[1]));
      return l ? json(200, view(l)) : json(404, { error: "listening material not found" });
    }
    if ((m = /^\/api\/listening\/materials\/(\d+)\/exercises$/.exec(p)) && method === "POST") {
      const l = find(Number(m[1]))!;
      if (server.prepare === "disabled") return json(503, { error: "listening exercise generation is not enabled (LISTENING_PROVIDER)" });
      if (!l.transcript) return json(409, { code: "no_transcript", error: "this material has no transcript, so no exercise can be prepared" });
      if (key && server.prepared!.has(key)) return json(200, server.prepared!.get(key));
      const confirm = body.includes('"confirm_unknown_retry":true');
      const latest = l.preparations[0];
      if (latest?.state === "unknown" && !confirm)
        return json(409, { code: "outcome_unknown", error: "unknown", preparation: latest, exercise: null });
      const n = 100 + l.exercises.length;
      const prep = preparation({ id: n, operation_id: key ?? "generated", material_id: l.material.id, transcript_id: l.transcript.id, trigger: "explicit", pull_run_id: null, after_unknown: confirm && latest?.state === "unknown", exercise_id: n });
      let ex: ListeningExercise = { ...completed(n), transcript_id: l.transcript.id };
      if (server.prepare === "invalid_output" || server.prepare === "timeout") {
        const timeout = server.prepare === "timeout";
        ex = { ...ex, status: "failed", failure_code: timeout ? "provider_timeout" : "invalid_output", content: null };
        prep.state = timeout ? "unknown" : "failed";
      }
      l.exercises.unshift(ex);
      l.preparations.unshift(prep);
      const result = { preparation: prep, exercise: { ...ex, content: null } };
      server.prepared!.set(key ?? "generated", result);
      if (server.prepare === "lost") throw new TypeError("network down"); // stored, but the response is lost
      if (prep.state === "failed") return json(502, { ...result, error: "the exercise provider returned output that does not fit the transcript; the material and transcript are kept" });
      if (prep.state === "unknown") return json(504, { ...result, error: "the exercise provider timed out, so the outcome is unknown" });
      return json(201, result);
    }
    if ((m = /^\/api\/listening\/preparations\/(.+)$/.exec(p)) && method === "GET") {
      const r = server.prepared!.get(decodeURIComponent(m[1]));
      return r ? json(200, r) : json(404, { error: "no preparation is recorded under this key" });
    }
    if (method === "GET" && p === "/api/listening/daily") return json(200, server.daily ?? dailyOff);
    if (method === "GET" && p === "/api/listening/scripts") return json(200, { pack: "flh_listening_script_pack_v1", scripts: [] });
    if (method === "POST" && p === "/api/listening/pull") {
      if (!key) return json(400, { error: "exactly one Idempotency-Key header is required" });
      if (server.runs!.has(key)) return json(200, server.runs!.get(key));
      if (server.pull === "busy")
        return json(409, { code: "busy", error: "another listening pull is running", run: pullRun(9, "other", { trigger: "scheduled", status: "running", finished_at: null }) });
      if (server.pull === "lost") {
        server.pull = "ok"; // the request never arrived; the next one will
        throw new TypeError("network down");
      }
      const id = server.lessons.length + 1;
      server.lessons.push(lesson({ material: { ...material, id, video_id: "FLHplayl01", title: "Vidéo de la playlist" }, transcript: null, in_playlist: true }));
      const run = pullRun(server.runs!.size + 1, key);
      server.runs!.set(key, run);
      return json(201, run);
    }
    if ((m = /^\/api\/listening\/pull-runs\/(.+)$/.exec(p)) && method === "GET") {
      const r = server.runs!.get(decodeURIComponent(m[1]));
      return r ? json(200, r) : json(404, { error: "no pull is recorded under this key" });
    }
    if ((m = /^\/api\/listening\/exercises\/(\d+)\/notifications$/.exec(p)) && method === "POST") {
      if (key && server.sent!.has(key)) return json(200, server.sent!.get(key));
      const l = server.lessons.find((x) => x.exercises.some((e) => e.id === Number(m![1])))!;
      const latest = l.notifications[0];
      const confirm = body.includes('"confirm_unknown_retry":true');
      if (latest?.state === "unknown" && !confirm) return json(409, { code: "outcome_unknown", error: "unknown", notification: latest });
      const n = notificationAttempt({ id: l.notifications.length + 1, operation_id: key!, trigger: "explicit", pull_run_id: null, after_unknown: confirm, state: "sent" });
      l.notifications.unshift(n);
      server.sent!.set(key!, n);
      return json(201, n);
    }
    if (p === "/api/captures" && method === "POST") {
      const doc = JSON.parse(body) as { capture_id: string };
      return json(201, { capture_id: doc.capture_id, entry_id: 77, analysis_id: null, created: true });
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

const writes = (server: Server) => server.calls.filter((c) => c.method !== "GET");
const exercisePosts = (server: Server) => server.calls.filter((c) => c.method === "POST" && c.path.endsWith("/exercises"));

async function openListening() {
  render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Listening" }));
  return await screen.findByRole("region", { name: "Saved listening material" });
}

async function openLesson(title = material.title) {
  const list = await openListening();
  fireEvent.click(await within(list).findByRole("button", { name: title }));
  return await screen.findByRole("heading", { name: title });
}

const exerciseRegion = () => screen.getByRole("region", { name: "Listening exercise" });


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

describe("Listening (private workbench)", () => {
  it("saves a link without a transcript as waiting, and never prepares a lesson for it", async () => {
    const server: Server = { lessons: [], prepare: "ok", calls: [] };
    serve(server);
    await openListening();
    fireEvent.change(screen.getByLabelText("YouTube video link"), { target: { value: "https://youtu.be/FLHlisten01" } });
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Sans transcription" } });
    fireEvent.click(screen.getByRole("button", { name: "Save material" }));
    expect(await screen.findByRole("heading", { name: "Sans transcription" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Waiting for a transcript" })).toBeInTheDocument();
    expect(screen.getByText("No transcript yet.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Prepare exercise" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Listening exercise" })).toBeNull();
    expect(exercisePosts(server)).toEqual([]);
    expect(writes(server).map((c) => c.path)).toEqual(["/api/listening/materials"]);
  });

  it("prepares only on request, hides the transcript, answers and notes until reveal, and browsing or playback calls nothing", async () => {
    const server: Server = { lessons: [lesson()], prepare: "ok", calls: [] };
    serve(server);
    await openLesson();
    const video = screen.getByRole("link", { name: "Open the video on YouTube ↗" });
    expect(video).toHaveAttribute("href", "https://www.youtube.com/watch?v=FLHlisten01");
    expect(video).toHaveAttribute("target", "_blank");
    expect(video).toHaveAttribute("rel", "noopener noreferrer");
    fireEvent.click(video);
    expect(writes(server)).toEqual([]); // browsing and opening the video sent nothing but GETs

    fireEvent.click(screen.getByRole("button", { name: "Prepare exercise" }));
    await screen.findByRole("region", { name: "Listening exercise" });
    expect(exercisePosts(server)).toHaveLength(1);

    // Default exercise view: the French questions only.
    for (const item of content.items) expect(within(exerciseRegion()).getByText(item.question)).toBeInTheDocument();
    for (const hidden of [
      ...segments.map((s) => s.text),
      ...content.items.flatMap((i) => [i.expected_answer, i.rationale_en, i.rationale_zh]),
      ...content.annotations.flatMap((a) => [a.note_en, a.note_zh]),
    ])
      expect(screen.queryByText(hidden, { exact: false })).toBeNull();

    fireEvent.change(screen.getByLabelText("Your answer to question 2"), { target: { value: "une carte d'identité" } });
    fireEvent.click(screen.getByRole("button", { name: "Reveal answers and evidence" }));

    const second = screen.getByRole("group", { name: "Reference for question 2" });
    expect(within(second).getByText("Un justificatif de domicile.")).toBeInTheDocument();
    expect(within(second).getByText("Segment 4 states the condition.")).toBeInTheDocument();
    expect(within(second).getByText("第4段说明了条件。")).toBeInTheDocument();
    expect(within(second).getByText(segments[3].text)).toBeInTheDocument(); // the cited French, as supplied
    expect(within(second).getByRole("link", { name: "0:16" })).toHaveAttribute("href", "https://www.youtube.com/watch?v=FLHlisten01&t=16s");
    expect(screen.getByLabelText("Your answer to question 2")).toHaveValue("une carte d'identité");
    expect(screen.getByText("proof of address")).toBeInTheDocument();
    expect(screen.getByText(/not an official exam score or a CEFR level/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show the full transcript" }));
    const full = screen.getByRole("region", { name: "Full transcript" });
    for (const s of segments) expect(within(full).getByText(s.text)).toBeInTheDocument();
    expect(exercisePosts(server)).toHaveLength(1);
    expect(writes(server)).toHaveLength(1);
  });

  it("saves a word selected in the revealed transcript (line number and transcript id sent) and offers it nowhere before the reveal", async () => {
    const server: Server = { lessons: [lesson({ exercises: [completed()] })], prepare: "ok", calls: [] };
    serve(server);
    await openLesson();
    expect(document.querySelector("[data-phrase-unit]")).toBeNull(); // nothing to select before the reveal
    fireEvent.click(screen.getByRole("button", { name: "Reveal answers and evidence" }));
    fireEvent.click(screen.getByRole("button", { name: "Show the full transcript" }));
    const full = screen.getByRole("region", { name: "Full transcript" });
    const unit = full.querySelector<HTMLElement>('[data-phrase-unit][data-phrase-position="4"]')!;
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
    expect(JSON.parse(posts[0].body)).toMatchObject({ phrase: word, source_kind: "listening", source_id: lesson().transcript!.id, position: "4" });
  });

  // D7: like Reading, "I missed it" offers a one-click save to the Mistake Notebook; the typed
  // answer goes with it only when the learner ticks it.
  it("I missed it saves nothing by itself, then one click saves it to the Mistake Notebook", async () => {
    const server: Server = { lessons: [lesson({ exercises: [completed()] })], prepare: "ok", calls: [] };
    serve(server);
    await openLesson();
    fireEvent.change(screen.getByLabelText("Your answer to question 2"), { target: { value: "réponse-secrète-xyz" } });
    fireEvent.click(screen.getByRole("button", { name: "Reveal answers and evidence" }));
    const second = screen.getByRole("group", { name: "Reference for question 2" });
    expect(within(second).queryByRole("button", { name: "Save to Mistake Notebook" })).toBeNull();
    fireEvent.click(within(second).getByRole("button", { name: "I missed it" }));
    expect(writes(server)).toEqual([]);
    expect(within(second).getByText(/Not saved yet/)).toBeInTheDocument();
    expect(within(second).getByText(/\(one tap;/)).toBeInTheDocument(); // W2A-003: phones tap
    expect(within(second).getByRole("checkbox", { name: "Include my answer in the record: réponse-secrète-xyz" })).not.toBeChecked();
    fireEvent.click(within(second).getByRole("button", { name: "Save to Mistake Notebook" }));
    expect(await within(second).findByText(/Saved to your Mistake Notebook as learning record #77/)).toBeInTheDocument();
    const posts = writes(server);
    expect(posts.map((c) => c.path)).toEqual(["/api/captures"]);
    const doc = JSON.parse(posts[0].body) as { original_input: string; original_context: string; source_ref: unknown; source: string; capture_id: string };
    expect(doc.source).toBe("manual");
    expect(doc.original_input).toBe(content.items[1].question);
    expect(doc.original_context).toContain(segments[3].text);
    expect(doc.capture_id).toMatch(/^listening-1-100-2-/);
    expect(doc.source_ref).toEqual({ type: "listening_item", record_id: 100, item: 2 });
    expect(server.calls.some((c) => c.body.includes("réponse-secrète-xyz"))).toBe(false);
    expect(within(second).queryByRole("button", { name: "Save to Mistake Notebook" })).toBeNull();
    const first = screen.getByRole("group", { name: "Reference for question 1" });
    fireEvent.click(within(first).getByRole("button", { name: "I got it" }));
    expect(within(first).queryByRole("button", { name: "Save to Mistake Notebook" })).toBeNull();
  });

  // F35A finding 3: a lost response, then a changed answer, then Save again. The
  // record was stored the first time, so the page must say so, never a 409 "Not saved".
  it("after a lost response and a changed answer, Save again says saved, never Not saved", async () => {
    const server: Server = { lessons: [lesson({ exercises: [completed()] })], prepare: "ok", calls: [] };
    serve(server);
    await openLesson();
    const sent = lostFirstCapture(77);
    const answer = await screen.findByLabelText("Your answer to question 2");
    fireEvent.change(answer, { target: { value: "dix minutes" } });
    fireEvent.click(screen.getByRole("button", { name: "Reveal answers and evidence" }));
    const group = screen.getByRole("group", { name: "Reference for question 2" });
    fireEvent.click(within(group).getByRole("button", { name: "I missed it" }));
    fireEvent.click(within(group).getByRole("checkbox", { name: "Include my answer in the record: dix minutes" }));
    fireEvent.click(within(group).getByRole("button", { name: "Save to Mistake Notebook" }));
    expect(await within(group).findByText(/No response from the server/)).toBeInTheDocument();
    fireEvent.change(answer, { target: { value: "vingt minutes" } });
    fireEvent.click(within(group).getByRole("button", { name: "Save to Mistake Notebook" }));
    expect(await within(group).findByText(/(Saved to your Mistake Notebook as|already saved as) learning record #77[ .]/)).toBeInTheDocument();
    expect(within(group).queryByText(/Not saved/)).toBeNull();
    expect(sent).toHaveLength(2);
    const [a, b] = sent.map((x) => JSON.parse(x) as { capture_id: string });
    expect(b.capture_id).not.toBe(a.capture_id);
  });

  it("a resend with the answer unchanged replays the same capture and says saved", async () => {
    const server: Server = { lessons: [lesson({ exercises: [completed()] })], prepare: "ok", calls: [] };
    serve(server);
    await openLesson();
    const sent = lostFirstCapture(77);
    fireEvent.change(await screen.findByLabelText("Your answer to question 2"), { target: { value: "dix minutes" } });
    fireEvent.click(screen.getByRole("button", { name: "Reveal answers and evidence" }));
    const group = screen.getByRole("group", { name: "Reference for question 2" });
    fireEvent.click(within(group).getByRole("button", { name: "I missed it" }));
    fireEvent.click(within(group).getByRole("button", { name: "Save to Mistake Notebook" }));
    await within(group).findByText(/No response from the server/);
    fireEvent.click(within(group).getByRole("button", { name: "Save to Mistake Notebook" }));
    expect(await within(group).findByText(/(Saved to your Mistake Notebook as|already saved as) learning record #77[ .]/)).toBeInTheDocument();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toBe(sent[0]);
  });

  // F35A finding 6: the Save button is replaced by the saved message; focus goes to
  // that message, not to the page body.
  it("after the one-click save, keyboard focus is on the saved message, not the page body", async () => {
    const server: Server = { lessons: [lesson({ exercises: [completed()] })], prepare: "ok", calls: [] };
    serve(server);
    await openLesson();
    fireEvent.change(await screen.findByLabelText("Your answer to question 2"), { target: { value: "dix minutes" } });
    fireEvent.click(screen.getByRole("button", { name: "Reveal answers and evidence" }));
    const group = screen.getByRole("group", { name: "Reference for question 2" });
    fireEvent.click(within(group).getByRole("button", { name: "I missed it" }));
    const save = within(group).getByRole("button", { name: "Save to Mistake Notebook" });
    save.focus();
    fireEvent.click(save);
    const saved = await within(group).findByText(/Saved to your Mistake Notebook as learning record #77/);
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(saved.closest("[role=status]")).toBe(document.activeElement);
  });

  // F36A-001: the response is held back (as a slow network would); while it is on
  // its way the learner goes on to another answer box and types. The saved message
  // must not take the focus away from that box. When the learner stayed on the
  // pressed button, focus still goes to the message.
  describe("focus after a slow save (F36A-001)", () => {
    const openQ2 = async () => {
      const server = { lessons: [lesson({ exercises: [completed()] })], prepare: "ok", calls: [] } as Server;
      serve(server);
      const release = holdCaptures();
      await openLesson();
      fireEvent.change(await screen.findByLabelText("Your answer to question 2"), { target: { value: "dix minutes" } });
      fireEvent.click(screen.getByRole("button", { name: "Reveal answers and evidence" }));
      const q2 = screen.getByRole("group", { name: "Reference for question 2" });
      return { q2, release };
    };
    const openForm = async () => {
      const { q2, release } = await openQ2();
      fireEvent.click(within(q2).getByRole("button", { name: "Save as a learning question…" }));
      const form = screen.getByRole("form", { name: "Save a missed point from question 2" });
      fireEvent.change(within(form).getByLabelText("What did you miss, or what do you want to ask?"), { target: { value: "Le délai m'a échappé." } });
      return { form, release };
    };
    const typeElsewhere = () => {
      const other = screen.getByLabelText("Your answer to question 1");
      other.focus();
      fireEvent.change(other, { target: { value: "le samedi" } });
      return other;
    };

    it("the one-click save leaves focus in the answer box the learner went to", async () => {
      const { q2, release } = await openQ2();
      fireEvent.click(within(q2).getByRole("button", { name: "I missed it" }));
      const save = within(q2).getByRole("button", { name: "Save to Mistake Notebook" });
      save.focus();
      fireEvent.click(save);
      const other = typeElsewhere();
      release();
      await within(q2).findByText(/Saved to your Mistake Notebook as learning record #77/);
      await act(async () => {});
      expect(document.activeElement).toBe(other);
      expect(other).toHaveValue("le samedi");
    });

    it("the save-as-question form leaves focus in the answer box the learner went to", async () => {
      const { form, release } = await openForm();
      const save = within(form).getByRole("button", { name: "Save learning record" });
      save.focus();
      fireEvent.click(save);
      const other = typeElsewhere();
      release();
      await screen.findByText("Saved as learning record #77.");
      await act(async () => {});
      expect(document.activeElement).toBe(other);
    });

    it("when the learner stayed on the button, focus goes to the saved message (one-click and form)", async () => {
      const { q2, release } = await openQ2();
      fireEvent.click(within(q2).getByRole("button", { name: "I missed it" }));
      const save = within(q2).getByRole("button", { name: "Save to Mistake Notebook" });
      save.focus();
      fireEvent.click(save);
      release();
      const saved = await within(q2).findByText(/Saved to your Mistake Notebook as learning record #77/);
      await waitFor(() => expect(saved.closest("[role=status]")).toBe(document.activeElement));
      cleanup();
      window.history.replaceState(null, "", "/"); // a fresh start through the list, not a reload (ST-002 would reopen the item)
      const f = await openForm();
      const confirm = within(f.form).getByRole("button", { name: "Save learning record" });
      confirm.focus();
      fireEvent.click(confirm);
      f.release();
      const message = await screen.findByText("Saved as learning record #77.");
      await waitFor(() => expect(message.closest("[role=status]")).toBe(document.activeElement));
    });
    it("the move to the saved message does not scroll the page (preventScroll)", async () => {
      const focus = vi.spyOn(HTMLElement.prototype, "focus");
      const { q2, release } = await openQ2();
      fireEvent.click(within(q2).getByRole("button", { name: "I missed it" }));
      const save = within(q2).getByRole("button", { name: "Save to Mistake Notebook" });
      save.focus();
      fireEvent.click(save);
      release();
      const saved = await within(q2).findByText(/Saved to your Mistake Notebook as learning record #77/);
      const status = saved.closest("[role=status]");
      await waitFor(() => expect(status).toBe(document.activeElement));
      const onStatus = focus.mock.calls.filter((_, k) => focus.mock.contexts[k] === status);
      expect(onStatus).toEqual([[{ preventScroll: true }]]);
    });
  });

  it("the one-click save includes the typed answer when the learner ticks it", async () => {
    const server: Server = { lessons: [lesson({ exercises: [completed()] })], prepare: "ok", calls: [] };
    serve(server);
    await openLesson();
    fireEvent.change(screen.getByLabelText("Your answer to question 2"), { target: { value: "dix minutes" } });
    fireEvent.click(screen.getByRole("button", { name: "Reveal answers and evidence" }));
    const second = screen.getByRole("group", { name: "Reference for question 2" });
    fireEvent.click(within(second).getByRole("button", { name: "I missed it" }));
    fireEvent.click(within(second).getByRole("checkbox", { name: "Include my answer in the record: dix minutes" }));
    fireEvent.click(within(second).getByRole("button", { name: "Save to Mistake Notebook" }));
    await within(second).findByText(/Saved to your Mistake Notebook as learning record #77/);
    expect(JSON.parse(writes(server)[0].body).source_ref).toEqual({ type: "listening_item", record_id: 100, item: 2, attempt: "dix minutes" });
  });

  it("saves one missed point as a normal learning record only after explicit confirmation", async () => {
    const server: Server = { lessons: [lesson({ exercises: [completed()] })], prepare: "ok", calls: [] };
    serve(server);
    const stored = vi.spyOn(Storage.prototype, "setItem");
    await openLesson();
    fireEvent.change(screen.getByLabelText("Your answer to question 2"), { target: { value: "réponse-secrète-xyz" } });
    fireEvent.click(screen.getByRole("button", { name: "Reveal answers and evidence" }));
    const second = screen.getByRole("group", { name: "Reference for question 2" });
    fireEvent.click(within(second).getByRole("button", { name: "I missed it" }));
    fireEvent.click(within(second).getByRole("button", { name: "Save as a learning question…" }));

    const form = screen.getByRole("form", { name: "Save a missed point from question 2" });
    expect(within(form).getByText(/Video: https:\/\/www\.youtube\.com\/watch\?v=FLHlisten01&t=16s/)).toBeInTheDocument();
    expect(within(form).getByText(/Excerpt \(segment 4, 0:16\): « L'inscription est gratuite/)).toBeInTheDocument();
    expect(within(form).getByRole("button", { name: "Save learning record" })).toBeDisabled();
    expect(writes(server)).toEqual([]); // opening the form and self-checking sent nothing

    const mistake = "J'ai compris « justificatif d'identité » au lieu de « justificatif de domicile ».";
    fireEvent.change(within(form).getByLabelText("What did you miss, or what do you want to ask?"), { target: { value: mistake } });
    fireEvent.click(within(form).getByRole("button", { name: "Save learning record" }));
    expect(await screen.findByText("Saved as learning record #77.")).toBeInTheDocument();

    const posts = writes(server);
    expect(posts.map((c) => c.path)).toEqual(["/api/captures"]);
    const doc = JSON.parse(posts[0].body) as Record<string, string>;
    expect(doc.schema_version).toBe("learning_capture_v1");
    expect(doc.source).toBe("manual");
    expect(doc.capture_id).toMatch(/^listening-1-100-2-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(doc.original_input).toBe(mistake);
    expect(doc.original_context).toContain("https://www.youtube.com/watch?v=FLHlisten01&t=16s");
    expect(doc.original_context).toContain(segments[3].text);
    expect(doc.original_context).toContain(content.items[1].question);
    expect(Object.keys(doc).sort()).toEqual(["capture_id", "original_context", "original_input", "schema_version", "source", "source_ref"]);
    // Mistake Notebook v1: the exact stored item, never the typed answer unless the learner includes it.
    expect((doc as unknown as { source_ref: unknown }).source_ref).toEqual({ type: "listening_item", record_id: 100, item: 2 });
    // Typed answers and self-checks never leave the page.
    expect(server.calls.some((c) => c.body.includes("réponse-secrète-xyz"))).toBe(false);
    expect(stored.mock.calls.some((args) => JSON.stringify(args).includes("réponse-secrète-xyz"))).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Open record #77 in Learning Records" }));
    expect(await screen.findByText("Opened from a listening lesson.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "← Back to Listening" }));
    expect(screen.getByLabelText("Your answer to question 2")).toHaveValue("réponse-secrète-xyz"); // kept while mounted
  });

  it("states a stored provider failure honestly and keeps the material and transcript", async () => {
    const server: Server = { lessons: [lesson()], prepare: "invalid_output", calls: [] };
    serve(server);
    await openLesson();
    fireEvent.click(screen.getByRole("button", { name: "Prepare exercise" }));
    expect(await screen.findByText(/The last preparation failed: the provider's output did not fit your transcript/)).toBeInTheDocument();
    expect(screen.getByText("Transcript version 1: 8 lines, with timestamps from your source.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Prepare exercise" })).toBeEnabled(); // a new attempt is the learner's explicit choice
    expect(screen.queryByRole("region", { name: "Listening exercise" })).toBeNull();
    expect(exercisePosts(server)).toHaveLength(1); // no automatic retry
  });

  it("says when preparation is off and offers no provider action", async () => {
    const server: Server = { lessons: [lesson()], prepare: "disabled", calls: [] };
    serve(server);
    await openLesson();
    // DF-004: the learner's sentence names no setting; the folded operator hint does.
    const off = screen.getByText("Exercise preparation is off on this FLH. Your material and transcript are saved.");
    expect(off.textContent).not.toMatch(/LISTENING_PROVIDER/);
    expect(screen.getByText("Server setting: LISTENING_PROVIDER=disabled").closest("details")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Prepare exercise" })).toBeNull();
  });

  it("opens a lesson whose transcript and exercise have the same number without React duplicate-key warnings", async () => {
    // Both rows are 1 in a fresh database; the page keys its two siblings by those numbers.
    const server: Server = { lessons: [lesson({ exercises: [{ ...completed(10), transcript_id: 10 }] })], prepare: "ok", calls: [] };
    serve(server);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await openLesson();
      await screen.findByRole("region", { name: "Listening exercise" });
      expect(errors.mock.calls.map((c) => String(c[0]))).not.toContainEqual(expect.stringContaining("same key"));
    } finally {
      errors.mockRestore();
    }
  });

  it("opens the same lesson again after a reload", async () => {
    const server: Server = { lessons: [], prepare: "ok", calls: [] };
    serve(server);
    await openListening();
    fireEvent.change(screen.getByLabelText("YouTube video link"), { target: { value: "https://www.youtube.com/watch?v=FLHlisten01" } });
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: material.title } });
    fireEvent.change(screen.getByLabelText("French transcript (optional)"), { target: { value: transcriptText } });
    fireEvent.click(screen.getByRole("button", { name: "Save material" }));
    fireEvent.click(await screen.findByRole("button", { name: "Prepare exercise" }));
    await screen.findByRole("region", { name: "Listening exercise" });
    cleanup(); // the page goes away; the server, the address and its history entry keep state

    // ST-002: the reload opens the same lesson again, without going through the list.
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    await screen.findByRole("heading", { name: material.title });
    expect(await screen.findByRole("region", { name: "Listening exercise" })).toBeInTheDocument();
    expect(screen.getByText(content.items[0].question)).toBeInTheDocument();
    expect(screen.queryByText(content.items[0].expected_answer)).toBeNull(); // hidden again after reload
    expect(exercisePosts(server)).toHaveLength(1);
  });

  it("is offered in Simplified Chinese", async () => {
    window.localStorage.setItem("flh.ui-locale.v1", "zh-CN");
    serve({ lessons: [lesson({ exercises: [completed()] })], prepare: "ok", calls: [] });
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    fireEvent.click(screen.getByRole("button", { name: "听力" }));
    fireEvent.click(await screen.findByRole("button", { name: material.title }));
    expect(await screen.findByRole("button", { name: "显示答案和依据" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "在 YouTube 上打开视频 ↗" })).toBeInTheDocument();
    expect(screen.getByText(content.items[0].question)).toBeInTheDocument(); // the French stays French
  });

  it("is not part of the public demo", async () => {
    const server: Server = { lessons: [lesson()], prepare: "ok", calls: [] };
    serve(server);
    render(
      <StrictMode>
        <PublicDemoApp />
      </StrictMode>,
    );
    expect(await screen.findByRole("search")).toBeInTheDocument(); // the demo's Knowledge Library rendered
    expect(screen.queryByRole("button", { name: "Listening" })).toBeNull();
    // R5: the demo's feature gallery describes Listening as private only, with no
    // control; nothing else in the demo names it.
    expect(screen.queryAllByText(/Listening/).filter((e) => !e.closest("[data-gallery]"))).toEqual([]);
    const card = document.querySelector('[data-gallery="listening"]');
    expect(card).not.toBeNull();
    expect(card!.textContent).toContain("Private only");
    expect(card!.querySelector("button, a")).toBeNull();
    expect(server.calls.filter((c) => c.path.startsWith("/api/listening"))).toEqual([]);
  });

  it("Pull now records new playlist videos as waiting for a transcript, and prepares nothing for them", async () => {
    const server: Server = { lessons: [], prepare: "ok", calls: [], daily: dailyOn, pull: "ok" };
    serve(server);
    const list = await openListening();
    const daily = screen.getByRole("region", { name: "Daily listening" });
    expect(within(daily).getByText(/at most 1 lesson per day \(Europe\/Paris\); 0 used on 2026-11-09/)).toBeInTheDocument();
    expect(within(daily).getByText("Notification: telegram, only for a lesson a pull prepared.")).toBeInTheDocument();
    expect(within(daily).getByText("No pull has run yet.")).toBeInTheDocument();
    expect(writes(server)).toEqual([]); // opening Listening sends nothing

    fireEvent.click(within(daily).getByRole("button", { name: "Pull now" }));
    expect(await within(daily).findByText("Playlist: 1 new (waiting for a transcript), 0 already known, 0 skipped.")).toBeInTheDocument();
    expect(within(daily).getByText("Preparation: nothing to prepare. Playlist videos need your transcript first.")).toBeInTheDocument();
    expect(within(daily).getByText("Notification: nothing to announce.")).toBeInTheDocument();
    const row = (await within(list).findByRole("button", { name: "Vidéo de la playlist" })).closest("li")!;
    expect(within(row).getByText("Waiting for a transcript")).toBeInTheDocument();
    expect(within(row).getByText("From your playlist")).toBeInTheDocument();

    const posts = writes(server);
    expect(posts.map((c) => c.path)).toEqual(["/api/listening/pull"]);
    expect(posts[0].key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(posts[0].body).toBe("");
    expect(exercisePosts(server)).toEqual([]);
  });

  it("after a lost pull response, looks the key up and sends the same request again only on request", async () => {
    const server: Server = { lessons: [], prepare: "ok", calls: [], daily: dailyOn, pull: "lost" };
    serve(server);
    await openListening();
    const daily = screen.getByRole("region", { name: "Daily listening" });
    fireEvent.click(within(daily).getByRole("button", { name: "Pull now" }));
    expect(await within(daily).findByText(/No answer arrived, and nothing is recorded under this request yet/)).toBeInTheDocument();
    const first = writes(server)[0];
    expect(server.calls.filter((c) => c.method === "GET" && c.path === `/api/listening/pull-runs/${first.key}`)).toHaveLength(1);
    expect(writes(server)).toHaveLength(1); // nothing was resent by itself

    fireEvent.click(within(daily).getByRole("button", { name: "Send the same request again" }));
    expect(await within(daily).findByText("Playlist: 1 new (waiting for a transcript), 0 already known, 0 skipped.")).toBeInTheDocument();
    const posts = writes(server);
    expect(posts).toHaveLength(2);
    expect(posts[1].key).toBe(first.key); // the same key: the server can only replay it
  });

  it("says another pull is running and that nothing was started", async () => {
    const server: Server = { lessons: [], prepare: "ok", calls: [], daily: dailyOn, pull: "busy" };
    serve(server);
    await openListening();
    const daily = screen.getByRole("region", { name: "Daily listening" });
    fireEvent.click(within(daily).getByRole("button", { name: "Pull now" }));
    expect(await within(daily).findByText(/Another pull is running \(by the timer, started .*\)\. Nothing was started\./)).toBeInTheDocument();
    expect(writes(server)).toHaveLength(1);
  });

  it("shows when daily listening is off and offers no pull", async () => {
    const server: Server = { lessons: [], prepare: "ok", calls: [] };
    serve(server);
    await openListening();
    const daily = screen.getByRole("region", { name: "Daily listening" });
    expect(within(daily).getByText(/Daily listening is off/)).toBeInTheDocument();
    // DF-004: the learner's sentence names no setting; the folded operator hint does.
    expect(within(daily).getByText(/Daily listening is off/).textContent).not.toMatch(/LISTENING_/);
    expect(within(daily).getByText("Server setting: LISTENING_PLAYLIST_SOURCE, LISTENING_AUTO_PREPARE").closest("details")).toBeInTheDocument();
    expect(within(daily).queryByRole("button", { name: "Pull now" })).toBeNull();
  });

  it("after a lost Prepare response, finds the stored result by its key instead of asking again", async () => {
    const server: Server = { lessons: [lesson()], prepare: "lost", calls: [] };
    serve(server);
    await openLesson();
    fireEvent.click(screen.getByRole("button", { name: "Prepare exercise" }));
    expect(await screen.findByRole("region", { name: "Listening exercise" })).toBeInTheDocument();
    const posts = exercisePosts(server);
    expect(posts).toHaveLength(1);
    expect(server.calls.filter((c) => c.path === `/api/listening/preparations/${posts[0].key}`)).toHaveLength(1);
  });

  it("an unknown preparation outcome needs an acknowledged retry", async () => {
    const failed: ListeningExercise = { ...completed(100), status: "failed", failure_code: "provider_timeout", content: null };
    const server: Server = {
      lessons: [lesson({ exercises: [failed], preparations: [preparation({ state: "unknown", exercise_id: 100 })], in_playlist: true })],
      prepare: "ok",
      calls: [],
    };
    serve(server);
    const list = await openListening();
    expect(await within(list).findByText("Outcome unknown")).toBeInTheDocument();
    fireEvent.click(within(list).getByRole("button", { name: material.title }));
    expect(await screen.findByText(/The last preparation's outcome is unknown: .* It may have been processed and billed\./)).toBeInTheDocument();
    expect(screen.queryByText(/The last preparation failed/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Prepare exercise" })).toBeNull();
    expect(screen.getByText("This video is in your daily playlist.")).toBeInTheDocument();
    expect(writes(server)).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Retry preparation (may be billed again)" }));
    expect(await screen.findByRole("region", { name: "Listening exercise" })).toBeInTheDocument();
    const posts = exercisePosts(server);
    expect(posts).toHaveLength(1);
    expect(JSON.parse(posts[0].body)).toEqual({ confirm_unknown_retry: true });
  });

  it("states an unknown notification delivery, and sends again only on an acknowledged request", async () => {
    const server: Server = {
      lessons: [lesson({ exercises: [completed()], notifications: [notificationAttempt({ state: "unknown", failure_code: "no_response", finished_at: "t" })] })],
      prepare: "ok",
      calls: [],
      daily: dailyOn,
    };
    serve(server);
    await openLesson();
    const section = screen.getByRole("region", { name: "Notifications" });
    expect(within(section).getByText("delivery unknown")).toBeInTheDocument();
    expect(within(section).getByText(/it may have arrived\. Send it again only if it did not\./)).toBeInTheDocument();
    expect(writes(server)).toEqual([]);

    fireEvent.click(within(section).getByRole("button", { name: "Send again anyway (it may arrive twice)" }));
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Notifications" })).getByText("sent")).toBeInTheDocument());
    const posts = writes(server);
    expect(posts.map((c) => c.path)).toEqual(["/api/listening/exercises/100/notifications"]);
    expect(JSON.parse(posts[0].body)).toEqual({ confirm_unknown_retry: true });
    expect(posts[0].key).toMatch(/^[0-9a-f-]{36}$/);
    expect(screen.queryByRole("button", { name: /Send/ })).toBeNull(); // nothing left to retry
  });

  it("keeps what is typed in the exercise when a notification is sent again (the page is read again)", async () => {
    const server: Server = {
      lessons: [lesson({ exercises: [completed()], notifications: [notificationAttempt({ state: "failed", failure_code: "not_sent", finished_at: "t" })] })],
      prepare: "ok",
      calls: [],
      daily: dailyOn,
    };
    serve(server);
    await openLesson();
    fireEvent.change(screen.getByLabelText("Your answer to question 2"), { target: { value: "ma réponse" } });
    const lessonReads = () => server.calls.filter((c) => c.method === "GET" && c.path === "/api/listening/materials/1").length;
    const before = lessonReads();
    fireEvent.click(within(screen.getByRole("region", { name: "Notifications" })).getByRole("button", { name: /Send/ }));
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Notifications" })).getByText("sent")).toBeInTheDocument());
    expect(lessonReads()).toBeGreaterThan(before); // the page was read again ...
    expect(screen.getByLabelText("Your answer to question 2")).toHaveValue("ma réponse"); // ... and the typed answer stayed
  });
});

describe("Transcript from a subtitle file or a pasted transcript panel", () => {
  const box = () => screen.getByLabelText("French transcript (optional)") as HTMLTextAreaElement;
  const pick = (content: string | ArrayBuffer, name = "entretien.vtt") => {
    const input = screen.getByLabelText("Load a subtitle file (.srt, .vtt, .txt)") as HTMLInputElement;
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
  const vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n<v Anne>Bonjour &amp; bienvenue\n\n00:01:04.000 --> 00:01:06.000\nà la radio\n";
  const manyCues = (n: number) =>
    Array.from({ length: n }, (_, i) => `${Math.floor(i / 60)}:${String(i % 60).padStart(2, "0")}\nmot${i}`).join("\n");

  async function open() {
    const server: Server = { lessons: [], prepare: "ok", calls: [] };
    serve(server);
    await openListening();
    return server;
  }

  it("fills the transcript box from a file, keeps nothing, and saves only on the button", async () => {
    const server = await open();
    const stored = vi.spyOn(Storage.prototype, "setItem");
    const before = server.calls.length;
    pick(vtt);
    await waitFor(() => expect(box().value).toBe("[00:01] Bonjour & bienvenue\n[01:04] à la radio"));
    expect(screen.getByText("Loaded entretien.vtt: 2 timed lines. Read them before saving.")).toBeInTheDocument();
    expect(server.calls.length).toBe(before); // converted in the browser: no request at all
    expect(stored).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("YouTube video link"), { target: { value: "https://youtu.be/FLHlisten01" } });
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Radio" } });
    fireEvent.click(screen.getByRole("button", { name: "Save material" }));
    expect(await screen.findByRole("heading", { name: "Radio" })).toBeInTheDocument();
    expect(writes(server).map((c) => c.path)).toEqual(["/api/listening/materials"]);
    expect(JSON.parse(writes(server)[0].body)).toEqual({
      source_url: "https://youtu.be/FLHlisten01",
      title: "Radio",
      transcript: "[00:01] Bonjour & bienvenue\n[01:04] à la radio",
    });
  });

  it("converts pasted panel text in the box, can put it back, and says what is wrong without changing anything", async () => {
    const server = await open();
    const convert = screen.getByRole("button", { name: "Convert the pasted text" });
    expect(convert).toBeDisabled();
    fireEvent.change(box(), { target: { value: "0:01\nbonjour\n0:04\nsalut" } });
    fireEvent.click(convert);
    expect(box().value).toBe("[00:01] bonjour\n[00:04] salut");
    expect(screen.getByText("Converted the pasted text: 2 timed lines. Read them before saving.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Put the previous text back" }));
    expect(box().value).toBe("0:01\nbonjour\n0:04\nsalut");

    fireEvent.change(box(), { target: { value: "0:09\nb\n0:04\na" } });
    fireEvent.click(convert);
    expect(screen.getByRole("alert")).toHaveTextContent("Nothing was changed. The time goes backwards at line 3.");
    expect(box().value).toBe("0:09\nb\n0:04\na");

    // Putting text back loses nothing: what it replaced can be put back too.
    fireEvent.click(convert);
    fireEvent.change(box(), { target: { value: "[00:01] bonjour, corrigé" } });
    fireEvent.click(screen.getByRole("button", { name: "Put the previous text back" }));
    fireEvent.click(screen.getByRole("button", { name: "Put the previous text back" }));
    expect(box().value).toBe("[00:01] bonjour, corrigé");
    fireEvent.change(box(), { target: { value: "0:09\nb\n0:04\na" } });

    pick("Bonjour à tous.", "notes.txt");
    expect(await screen.findByText(/No timed lines were found/)).toBeInTheDocument();
    expect(box().value).toBe("0:09\nb\n0:04\na");
    expect(writes(server)).toEqual([]);
  });

  it("keeps the earlier text at hand when converting again changes nothing", async () => {
    await open();
    fireEvent.change(box(), { target: { value: "0:01\nbonjour" } });
    fireEvent.click(screen.getByRole("button", { name: "Convert the pasted text" }));
    fireEvent.click(screen.getByRole("button", { name: "Convert the pasted text" }));
    expect(box().value).toBe("[00:01] bonjour");
    fireEvent.click(screen.getByRole("button", { name: "Put the previous text back" }));
    expect(box().value).toBe("0:01\nbonjour");
  });

  it("does not read a file larger than 1 MB", async () => {
    await open();
    const read = vi.spyOn(FileReader.prototype, "readAsText");
    pick(new ArrayBuffer(1024 * 1024 + 1), "gros.srt");
    expect(await screen.findByRole("alert")).toHaveTextContent("gros.srt is larger than 1 MB, so it was not read.");
    expect(read).not.toHaveBeenCalled();
    expect(box().value).toBe("");
  });

  it("states how far over the limits a transcript is, cuts nothing, and merges only on request", async () => {
    const server = await open();
    pick(manyCues(450), "long.txt");
    await waitFor(() => expect(box().value.split("\n")).toHaveLength(450));
    expect(screen.getByText("450 lines: 250 over the limit of 200. Nothing was cut.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Merge neighbouring lines to fit 200" }));
    expect(box().value.split("\n").length).toBeLessThanOrEqual(200);
    expect(box().value).toContain("mot449");
    expect(screen.getByText("Merged into 150 lines; no words were removed.")).toBeInTheDocument();
    expect(screen.queryByText(/over the limit/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Put the previous text back" }));
    expect(box().value.split("\n")).toHaveLength(450);
    expect(writes(server)).toEqual([]);
  });

  it("asks for a shorter extract when the bytes stay over, and names a segment that is too long", async () => {
    await open();
    const long = "é".repeat(300);
    fireEvent.change(box(), { target: { value: Array.from({ length: 30 }, (_, i) => `0:${String(i).padStart(2, "0")} ${long}`).join("\n") } });
    fireEvent.click(screen.getByRole("button", { name: "Convert the pasted text" }));
    expect(screen.getByText(/^18,269 bytes: 6,269 over the limit of 12,000\. Nothing was cut\./)).toBeInTheDocument();
    expect(screen.getByText(/Choose a shorter extract\./)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Merge neighbouring lines to fit 200" })).toBeNull();
    // The note follows the box as it is edited.
    fireEvent.change(box(), { target: { value: `[00:01] ${"a".repeat(501)}` } });
    expect(screen.queryByText(/bytes:/)).toBeNull();
    expect(screen.getByText("Segment 1 has 501 characters; the limit is 500. Split it.")).toBeInTheDocument();
  });

  it("is offered where a waiting lesson takes its transcript", async () => {
    const server: Server = { lessons: [lesson({ transcript: null })], prepare: "ok", calls: [] };
    serve(server);
    await openLesson();
    pick(vtt);
    await waitFor(() => expect(box().value).toBe("[00:01] Bonjour & bienvenue\n[01:04] à la radio"));
    expect(writes(server)).toEqual([]);
  });

  it("lets a file that finishes reading late change nothing once a newer file was chosen", async () => {
    await open();
    const reads = holdReads();
    pick("0:01\nvieux", "vieux.txt");
    pick("0:02\nnouveau", "nouveau.txt");
    expect(reads.count()).toBe(2);
    await reads.finish(1, "0:02\nnouveau");
    await waitFor(() => expect(box().value).toBe("[00:02] nouveau"));
    await reads.finish(0, "0:01\nvieux");
    expect(box().value).toBe("[00:02] nouveau");
    expect(screen.queryByText(/vieux\.txt/)).toBeNull();
  });

  it("lets a file that finishes reading late change nothing once Convert was pressed", async () => {
    await open();
    const reads = holdReads();
    fireEvent.change(box(), { target: { value: "0:05\nmon texte" } });
    pick("0:01\nfichier", "fichier.txt");
    fireEvent.click(screen.getByRole("button", { name: "Convert the pasted text" }));
    expect(box().value).toBe("[00:05] mon texte");
    await reads.finish(0, "0:01\nfichier");
    expect(box().value).toBe("[00:05] mon texte");
    expect(screen.queryByText(/fichier\.txt/)).toBeNull();
  });

  it("lets a file that fails to read late say nothing once a newer file was chosen", async () => {
    await open();
    const reads = holdReads();
    pick("0:01\nvieux", "vieux.txt");
    pick("0:02\nnouveau", "nouveau.txt");
    await reads.finish(1, "0:02\nnouveau");
    await waitFor(() => expect(box().value).toBe("[00:02] nouveau"));
    await reads.fail(0);
    expect(box().value).toBe("[00:02] nouveau");
    expect(screen.queryByText(/vieux\.txt/)).toBeNull();
  });
});

describe("ST-005: a failed load says what happened in words", () => {
  it("names no status code when the session has ended", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "authentication required" }), { status: 401, headers: { "Content-Type": "application/json" } })));
    render(
      <LocaleProvider>
        <Listening />
      </LocaleProvider>,
    );
    const alert = await screen.findByText(/^Could not load your listening material:/);
    expect(alert.textContent).toContain("You are signed out, so nothing was done.");
    expect(alert.textContent).not.toMatch(/\(401\)/);
    vi.unstubAllGlobals();
  });
});

describe("ST-003: an open lesson is one history entry", () => {
  const back = async () => {
    await act(async () => {
      window.history.back();
      await new Promise((r) => setTimeout(r, 30));
    });
  };

  it("phone Back from a lesson shows the list, the next Back leaves Listening; the page's Back uses the same entry", async () => {
    serve({ lessons: [lesson()], prepare: "ok", calls: [] });
    await openListening();
    const before = window.history.length;
    await openLessonFromList();
    expect(window.history.length).toBe(before + 1);
    await back();
    expect(await screen.findByRole("region", { name: "Saved listening material" })).toBeInTheDocument();
    await act(async () => {
      window.history.forward();
      await new Promise((r) => setTimeout(r, 30));
    });
    await screen.findByRole("heading", { name: material.title });
    fireEvent.click(screen.getByRole("button", { name: "← All listening material" }));
    expect(await screen.findByRole("region", { name: "Saved listening material" })).toBeInTheDocument();
    await waitFor(() => expect(window.history.state?.flhOpen ?? null).toBeNull());
    await back();
    await waitFor(() => expect(window.location.hash).not.toBe("#/listening"));
  });
});

async function openLessonFromList() {
  fireEvent.click(await within(screen.getByRole("region", { name: "Saved listening material" })).findByRole("button", { name: material.title }));
  return await screen.findByRole("heading", { name: material.title });
}
