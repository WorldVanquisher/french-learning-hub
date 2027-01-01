// Local read-aloud and sentence dictation inside a Listening lesson (private
// workbench), with a fake browser speech engine and a fake server. The lines
// are excerpted from the synthetic workbook unit u05.
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { installSpeech, voice, type FakeSynth, type FakeVoice } from "../test/fakeSpeech";
import type { ListeningExercise, ListeningLesson, ListeningMaterial, TranscriptSegment } from "../types/listening";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

const thomas = voice("Thomas", "fr-FR", true);
const amelie = voice("Amélie", "fr-CA", true);
const remote = voice("Google français", "fr-FR", false, true);
const english = voice("Samantha", "en-US", true, true);

const lines: TranscriptSegment[] = [
  { index: 1, start_seconds: null, speaker: "Mei, future élève", text: "Bonjour, je voudrais m'inscrire au cours du soir de français." },
  { index: 2, start_seconds: null, speaker: "Agent d'accueil", text: "Bonjour ! Vous avez déjà passé le test de niveau ?" },
  { index: 3, start_seconds: null, speaker: "Mei, future élève", text: "Oui, la semaine dernière." },
];
// What is queued: one utterance per sentence, speaker names never read.
const sentences = [
  "Bonjour, je voudrais m'inscrire au cours du soir de français.",
  "Bonjour !",
  "Vous avez déjà passé le test de niveau ?",
  "Oui, la semaine dernière.",
];

const material = (id: number, title: string): ListeningMaterial => ({
  id,
  source_kind: "authored_script",
  video_id: null,
  source_url: null,
  pack_script_id: `flh_listening_script_pack_v1/ls-wb1-u0${id}`,
  title,
  created_at: "2026-11-11T08:00:00Z",
});
const exercise: ListeningExercise = {
  id: 900,
  transcript_id: 500,
  status: "completed",
  failure_code: null,
  generator: "authored:flh_listening_script_pack_v1",
  created_at: "2026-11-11T08:00:00Z",
  content: {
    items: [{ id: "q1", kind: "main_idea", question: "Que fait Mei ?", expected_answer: "Elle s'inscrit.", rationale_en: "s1", rationale_zh: "s1", segments: [1] }],
    annotations: [],
  },
};
const lesson = (id: number, title: string): ListeningLesson => ({
  material: material(id, title),
  transcript: { id: 500, version: 1, has_timestamps: false, segments: lines, created_at: "2026-11-11T08:00:00Z" },
  exercises: [exercise],
  current_exercise_id: 900,
  generation: { enabled: false, generator: null },
  state: "prepared",
  in_playlist: false,
  preparations: [],
  notifications: [],
  notification: { enabled: false, channel: null },
});
const FIRST = "À l'accueil";
const SECOND = "Au guichet";

type Call = { method: string; path: string; body: string };
type Server = {
  calls: Call[];
  loseNextCapture?: boolean;
  // The next capture is answered with this error status; nothing is stored.
  refuseNextCapture?: number;
  captures: Map<string, string>;
  // The first lesson as another kind: a video lesson whose preparation is still
  // running (it offers "Check again"), or a script with a correction waiting.
  variant?: "preparing" | "correction";
  transcriptId?: number;
  // The next read of the first lesson fails; reads or captures wait for release().
  failNextRead?: boolean;
  holdReads?: boolean;
  holdCaptures?: boolean;
  waiting: Array<() => void>;
};
const release = async (server: Server) => {
  server.holdReads = server.holdCaptures = false;
  await act(async () => server.waiting.splice(0).forEach((go) => go()));
};

const FP1 = "sha256:" + "1".repeat(64);
const FP2 = "sha256:" + "2".repeat(64);

function current(server: Server, base: ListeningLesson): ListeningLesson {
  if (base.material.id !== 5) return base;
  if (server.variant === "preparing")
    return {
      ...base,
      material: { ...base.material, source_kind: "youtube", video_id: "abc123def45", source_url: "https://www.youtube.com/watch?v=abc123def45", pack_script_id: null },
      exercises: [],
      current_exercise_id: null,
      generation: { enabled: true, generator: "openai:test:listening_exercise_v1" },
      state: "in_progress",
      preparations: [
        { id: 1, operation_id: "p1", material_id: 5, transcript_id: 500, trigger: "explicit", pull_run_id: null, after_unknown: false, started_at: "2026-11-11T08:00:00Z", deadline_at: "2026-11-11T08:05:00Z", finished_at: null, state: "in_progress", exercise_id: null },
      ],
    };
  if (server.variant === "correction") {
    const id = server.transcriptId ?? 500;
    const revision = id - 499;
    return {
      ...base,
      transcript: { ...base.transcript!, id, version: revision },
      exercises: [{ ...exercise, transcript_id: id }],
      script_revision: { script_id: "ls-wb1-u05", revision, fingerprint: revision === 1 ? FP1 : FP2, pack_status: revision === 1 ? "update_available" : "up_to_date", pack_fingerprint: FP2 },
    };
  }
  return base;
}

function serve(options: Partial<Server> = {}): Server {
  const server: Server = { calls: [], captures: new Map(), waiting: [], ...options };
  const held = () => new Promise<void>((go) => server.waiting.push(go));
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const all = [lesson(5, FIRST), lesson(6, SECOND)];
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const p = new URL(String(input), "http://localhost").pathname;
    const method = (init?.method ?? "GET").toUpperCase();
    const body = String(init?.body ?? "");
    server.calls.push({ method, path: p, body });
    if (p === "/api/listening/materials")
      return json(200, {
        generation: { enabled: false, generator: null },
        materials: all.map((l) => ({ material: l.material, transcript_version: 1, segment_count: 3, latest_exercise: null, state: "prepared", in_playlist: false })),
      });
    const m = /^\/api\/listening\/materials\/(\d+)$/.exec(p);
    if (m) {
      if (server.holdReads) await held();
      if (server.failNextRead) {
        server.failNextRead = false;
        return json(500, { error: "read failed" });
      }
      return json(200, current(server, all.find((l) => l.material.id === Number(m[1]))!));
    }
    if (p === "/api/listening/materials/5/script-update") {
      const preview = { material_id: 5, script_id: "ls-wb1-u05", current_revision: 1, current_fingerprint: FP1, pack_status: "update_available", pack_fingerprint: FP2, next_revision: 2, changes: { lines: [], questions: [], annotations_changed: true } };
      if (method === "GET") return json(200, preview);
      server.transcriptId = 501;
      return json(201, { revision: 2, replayed: false, lesson: current(server, all[0]) });
    }
    if (p === "/api/listening/materials/5/revisions")
      return json(200, {
        material_id: 5, title: FIRST, script_id: "ls-wb1-u05", current_revision: 1, pack_status: "update_available", pack_fingerprint: FP2,
        revisions: [{ revision: 2, current: false, created_at: "2026-11-11T08:00:00Z", fingerprint: FP2, transcript_id: 501, lines: 3, exercise_id: 901, generator: exercise.generator, questions: 1, audio: "none", linked_records: [] }],
      });
    if (p === "/api/listening/materials/5/restore") {
      const ref = (revision: number) => ({ revision, fingerprint: revision === 1 ? FP1 : FP2, exercise_id: 899 + revision, created_at: "2026-11-11T08:00:00Z" });
      return json(200, { material_id: 5, current_revision: 1, from: ref(1), to: ref(2), blocks: [], changes: { lines: [], questions: [], annotations_changed: true }, target_revision: 2, target_fingerprint: FP2, next_revision: 2, blocked: null, current_exercise_id: 900, records_on_current: [] });
    }
    if (p === "/api/listening/scripts") return json(200, { pack: "flh_listening_script_pack_v1", scripts: [] });
    if (p === "/api/listening/daily")
      return json(200, {
        pull_enabled: false,
        source: { enabled: false, name: null },
        preparation: { enabled: false, generator: null, daily_cap: 1, timezone: "UTC", today: "2026-11-11", used_today: 0 },
        notification: { enabled: false, channel: null },
        last_run: null,
      });
    if (method === "POST" && p === "/api/captures") {
      const refused = server.refuseNextCapture;
      if (refused !== undefined) {
        server.refuseNextCapture = undefined;
        return json(refused, { error: "refused by the test server" });
      }
      const doc = JSON.parse(body) as { capture_id: string };
      const known = server.captures.get(doc.capture_id);
      if (known !== undefined && known !== body) return json(409, { error: "capture_id already exists with different content" });
      server.captures.set(doc.capture_id, body);
      if (server.holdCaptures) await held();
      if (server.loseNextCapture) {
        server.loseNextCapture = false;
        throw new TypeError("network down");
      }
      return json(known === undefined ? 201 : 200, { capture_id: doc.capture_id, entry_id: 41, analysis_id: null, created: known === undefined });
    }
    if (p === "/api/learning-records") return json(200, { records: [], next_before_entry_id: null });
    if (p === "/api/reviewable-units") return json(200, { reviewable_units: [] });
    return json(200, { concepts: [] });
  }) as unknown as typeof fetch;
  return server;
}

async function openLesson(title = FIRST) {
  render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Listening" }));
  fireEvent.click(await screen.findByRole("button", { name: title }));
  await screen.findByRole("heading", { name: title });
}

async function openWith(voices: FakeVoice[], options: Partial<Server> = {}): Promise<{ synth: FakeSynth; server: Server }> {
  const synth = installSpeech(voices);
  const server = serve(options);
  await openLesson();
  return { synth, server };
}

const reading = () => screen.getByRole("region", { name: "Read aloud with a local voice" });
const dictation = () => screen.getByRole("region", { name: "Dictation" });
const openDictation = () => fireEvent.click(within(dictation()).getByRole("button", { name: "Open dictation" }));
const typeAnswer = (text: string) => fireEvent.change(within(dictation()).getByLabelText("Type what you hear"), { target: { value: text } });
const check = () => fireEvent.click(within(dictation()).getByRole("button", { name: "Check" }));
const pick = (n: number) => fireEvent.change(within(dictation()).getByLabelText("Sentence"), { target: { value: String(n) } });
// No script line, and no sentence of one, anywhere on the page.
const expectNoScriptText = () => {
  for (const text of [...lines.map((l) => l.text), ...sentences]) expect(document.body.textContent).not.toContain(text);
};

describe("local read-aloud", () => {
  it("plays nothing when the lesson opens (A2)", async () => {
    const { synth } = await openWith([thomas]);
    expect(within(reading()).getByRole("button", { name: "Read the whole text aloud" })).toBeEnabled();
    expect(reading()).toHaveTextContent("machine-synthesised");
    expect(synth.speakCalls).toBe(0);
  });

  it("queues every sentence once, in order, with the local voice, and shows none of the text (A1, A2, A3)", async () => {
    const { synth } = await openWith([remote, english, amelie]);
    fireEvent.click(within(reading()).getByRole("button", { name: "Read the whole text aloud" }));
    expect(synth.speakCalls).toBe(sentences.length);
    expect(synth.spoken.map((u) => u.text)).toEqual(sentences);
    expect(new Set(synth.spoken.map((u) => u.voice))).toEqual(new Set([amelie]));
    expect(synth.spoken.every((u) => u.rate === 1)).toBe(true);
    expectNoScriptText();
  });

  // The app is rendered in StrictMode, which runs state updaters twice and
  // mounts every effect twice. Neither may reach the speech queue: not on the
  // click, and not when the read-aloud panel is mounted again mid-reading.
  it("queues each sentence once under StrictMode, also when the panel mounts again (A2)", async () => {
    const { synth, server } = await openWith([thomas], { variant: "preparing" });
    fireEvent.click(within(reading()).getByRole("button", { name: "Read the whole text aloud" }));
    const cancelled = synth.cancelCalls;
    const queued = () => ({ calls: synth.speakCalls, cancelled: synth.cancelCalls - cancelled, live: synth.spoken.map((u) => u.text) });
    const once = { calls: sentences.length, cancelled: 0, live: sentences };
    expect(queued()).toEqual(once);

    act(() => synth.deliver([thomas, amelie])); // the voice list arrives again
    expect(queued()).toEqual(once);

    server.holdReads = true;
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText("Loading the lesson…")).toBeInTheDocument();
    await release(server);
    await screen.findByRole("region", { name: "Read aloud with a local voice" });
    expect(queued()).toEqual(once);

    openDictation();
    fireEvent.click(within(dictation()).getByRole("button", { name: "Play sentence" }));
    expect(synth.speakCalls).toBe(sentences.length + 1);
    expect(synth.spoken.map((u) => u.text)).toEqual([sentences[0]]);
  });

  it("reads slowly on request and alternates two local voices by speaker", async () => {
    const { synth } = await openWith([thomas, amelie]);
    fireEvent.click(within(reading()).getByRole("button", { name: "Read it slowly" }));
    expect(synth.spoken.map((u) => u.voice)).toEqual([thomas, amelie, amelie, thomas]);
    expect(synth.spoken.every((u) => u.rate < 1)).toBe(true);
  });

  it("cancels on Stop, on leaving the lesson and on another section (A2)", async () => {
    const { synth } = await openWith([thomas]);
    const read = () => fireEvent.click(within(reading()).getByRole("button", { name: "Read the whole text aloud" }));
    read();
    let before = synth.cancelCalls;
    fireEvent.click(within(reading()).getByRole("button", { name: "Stop reading" }));
    expect(synth.cancelCalls).toBeGreaterThan(before);

    read();
    before = synth.cancelCalls;
    fireEvent.click(screen.getByRole("button", { name: "Learning Records" })); // Listening stays mounted, hidden
    expect(synth.cancelCalls).toBeGreaterThan(before);
    expect(synth.spoken).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Listening" }));
    read();
    before = synth.cancelCalls;
    fireEvent.click(screen.getByRole("button", { name: "← All listening material" }));
    // The lesson is a history entry again after the other section (ST-003), so
    // its Back is a step back in history and the list follows the popstate.
    await waitFor(() => expect(synth.cancelCalls).toBeGreaterThan(before));

    fireEvent.click(await screen.findByRole("button", { name: SECOND }));
    await screen.findByRole("heading", { name: SECOND });
    read();
    before = synth.cancelCalls;
    cleanup(); // unmount
    expect(synth.cancelCalls).toBeGreaterThan(before);
  });

  it("shows a playback error", async () => {
    const { synth } = await openWith([thomas]);
    fireEvent.click(within(reading()).getByRole("button", { name: "Read the whole text aloud" }));
    act(() => synth.spoken[0].onerror?.({ error: "synthesis-failed" }));
    expect(within(reading()).getByRole("alert")).toHaveTextContent("synthesis-failed");
  });

  const speechButtons = () => [reading(), dictation()].flatMap((region) => within(region).queryAllByRole("button"));

  it("is unavailable with only remote French voices: nothing pressed there speaks (A1)", async () => {
    const { synth } = await openWith([remote, english]);
    expect(reading()).toHaveTextContent("No local French voice");
    // Press whatever the two panels offer before counting, so a button that
    // should not be there is caught by what it says, not only by being there.
    const offered = speechButtons();
    offered.forEach((button) => fireEvent.click(button));
    expect(synth.speakCalls).toBe(0);
    expect(offered).toEqual([]);
  });

  const PLAYERS = ["Read the whole text aloud", "Read it slowly", "Play sentence", "Play slowly"];
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

  it("gives nothing to a voice that stopped being local, though the buttons are still there (A1)", async () => {
    const turning = voice("Thomas", "fr-FR", true);
    const { synth } = await openWith([turning]);
    openDictation();
    PLAYERS.forEach(press);
    const spoken = synth.speakCalls;
    expect(spoken).toBeGreaterThan(0); // these buttons do speak
    turning.localService = false; // no voiceschanged: the page has not heard yet
    PLAYERS.forEach(press);
    expect(synth.speakCalls).toBe(spoken);
  });

  it("takes every play button away when the browser's list loses its local voice (A1)", async () => {
    const { synth } = await openWith([thomas]);
    openDictation();
    act(() => synth.deliver([remote, english]));
    for (const name of PLAYERS) expect(screen.queryByRole("button", { name })).toBeNull();
    speechButtons().forEach((button) => fireEvent.click(button));
    expect(synth.speakCalls).toBe(0);
  });

  it("becomes available when the browser delivers its voices late", async () => {
    const { synth } = await openWith([]);
    expect(reading()).toHaveTextContent("No local French voice");
    act(() => synth.deliver([thomas]));
    expect(within(reading()).getByRole("button", { name: "Read the whole text aloud" })).toBeEnabled();
  });

  it("says so, without failing, in a browser that has no speech synthesis (A1)", async () => {
    vi.stubGlobal("speechSynthesis", undefined);
    serve();
    await openLesson();
    expect(reading()).toHaveTextContent("This browser cannot read text aloud");
    expect(screen.getByRole("region", { name: "Listening exercise" })).toBeInTheDocument();
  });
});

describe("sentence dictation", () => {
  it("is closed at first and warns that checking shows the sentence", async () => {
    await openWith([thomas]);
    expect(dictation()).toHaveTextContent("Checking shows the original sentence");
    expect(within(dictation()).queryByLabelText("Type what you hear")).toBeNull();
    openDictation();
    expect(within(dictation()).getByLabelText("Type what you hear")).toHaveAttribute("spellcheck", "false");
    expect(within(dictation()).getByLabelText("Type what you hear")).toHaveAttribute("autocorrect", "off");
    expectNoScriptText();
  });

  it("plays the chosen sentence, keeps it hidden until Check, then shows the differences without a score (A4)", async () => {
    const { synth, server } = await openWith([thomas]);
    const fetches = server.calls.length;
    const stored = [window.localStorage.length, window.sessionStorage.length];
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    openDictation();
    pick(2); // the third sentence
    expect(synth.speakCalls).toBe(0);
    fireEvent.click(within(dictation()).getByRole("button", { name: "Play sentence" }));
    fireEvent.click(within(dictation()).getByRole("button", { name: "Play slowly" }));
    expect(synth.speakCalls).toBe(2);
    expect(synth.spoken.map((u) => u.text)).toEqual([sentences[2]]);
    expect(synth.spoken[0].rate).toBeLessThan(1);
    const before = synth.cancelCalls;
    fireEvent.click(within(dictation()).getByRole("button", { name: "Stop playing" }));
    expect(synth.cancelCalls).toBeGreaterThan(before);
    typeAnswer("vous avez deja passé le test niveau");
    expectNoScriptText();
    check();
    const result = within(dictation()).getByRole("region", { name: "Dictation result" });
    expect(result).toHaveTextContent(sentences[2]);
    const items = within(result).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent(/May be only an accent or cedilla.*déjà.*deja/);
    expect(items[1]).toHaveTextContent(/may be missing.*de/);
    expect(result.textContent).not.toMatch(/%|score|\d\s*\/\s*\d/i);
    expect(server.calls.length).toBe(fetches);
    expect(setItem).not.toHaveBeenCalled();
    expect([window.localStorage.length, window.sessionStorage.length]).toEqual(stored);
  });

  it("says when the words match, and offers no record then", async () => {
    await openWith([thomas]);
    openDictation();
    pick(3);
    typeAnswer("oui la semaine dernière");
    check();
    expect(within(dictation()).getByRole("region", { name: "Dictation result" })).toHaveTextContent("No difference in the words");
    expect(within(dictation()).queryByRole("button", { name: "Save a learning record about this sentence…" })).toBeNull();
  });

  it("keeps each sentence's attempt while moving around, and Try again hides the sentence", async () => {
    await openWith([thomas]);
    openDictation();
    typeAnswer("bonjour");
    check();
    expect(within(dictation()).getByLabelText("Type what you hear")).toHaveAttribute("readonly");
    pick(1);
    expectNoScriptText();
    expect(within(dictation()).getByLabelText("Type what you hear")).toHaveValue("");
    pick(0);
    expect(within(dictation()).getByLabelText("Type what you hear")).toHaveValue("bonjour");
    fireEvent.click(within(dictation()).getByRole("button", { name: "Try this sentence again" }));
    expectNoScriptText();
  });

  it("closing the panel takes the checked sentence off the page and stops playback", async () => {
    const { synth } = await openWith([thomas]);
    openDictation();
    check();
    fireEvent.click(within(dictation()).getByRole("button", { name: "Play sentence" }));
    const before = synth.cancelCalls;
    fireEvent.click(within(dictation()).getByRole("button", { name: "Close dictation" }));
    expect(synth.cancelCalls).toBeGreaterThan(before);
    expectNoScriptText();
  });
});

describe("saving a dictation as a learning record (A6)", () => {
  const captures = (s: Server) => s.calls.filter((c) => c.method === "POST");
  const start = () => {
    openDictation();
    pick(3);
    typeAnswer("oui la semaine derniere");
    check();
    fireEvent.click(within(dictation()).getByRole("button", { name: "Save a learning record about this sentence…" }));
    return within(dictation()).getByRole("form", { name: "Save a dictation sentence" });
  };

  it("sends nothing until the explicit click; no source_ref; typed text only when ticked", async () => {
    const { server } = await openWith([thomas]);
    const form = start();
    expect(form).toHaveTextContent("Learning Records, not to the Mistake Notebook");
    expect(within(form).getByRole("button", { name: "Save learning record" })).toBeDisabled();
    fireEvent.change(within(form).getByLabelText("What did you miss, or what do you want to ask?"), { target: { value: "L'accent de dernière" } });
    expect(captures(server)).toEqual([]);
    fireEvent.click(within(form).getByRole("button", { name: "Save learning record" }));
    expect(await within(dictation()).findByText("Saved as learning record #41.")).toBeInTheDocument();
    expect(captures(server).map((c) => c.path)).toEqual(["/api/captures"]);
    const doc = JSON.parse(captures(server)[0].body) as Record<string, string>;
    expect(Object.keys(doc).sort()).toEqual(["capture_id", "original_context", "original_input", "schema_version", "source"]);
    expect(doc.source).toBe("manual");
    expect(doc.capture_id).toMatch(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/);
    expect(doc.original_input).toBe("L'accent de dernière");
    expect(doc.original_context).toBe(
      [
        `Listening dictation: ${FIRST}`,
        "Source: authored script, no audio or video (flh_listening_script_pack_v1/ls-wb1-u05)",
        "Transcript version 1, line 3, sentence 1",
        "Sentence: « Oui, la semaine dernière. »",
      ].join("\n"),
    );
    expect(doc.original_context).not.toContain("derniere");
  });

  // An answer with an error status is an answer: unlike a lost response, the
  // form stays editable and may be dropped.
  it.each([400, 409, 500, 503])("shows a refused save (HTTP %i), keeps the form editable and sends again only on a click", async (status) => {
    const { server } = await openWith([thomas]);
    server.refuseNextCapture = status;
    const form = start();
    const note = within(form).getByLabelText("What did you miss, or what do you want to ask?");
    fireEvent.change(note, { target: { value: "accent" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save learning record" }));
    const alert = await within(form).findByRole("alert");
    expect(alert).toHaveTextContent(`(${status}) refused by the test server`);
    expect(alert).not.toHaveTextContent("may or may not be saved");
    expect(captures(server)).toHaveLength(1);
    expect(note).toHaveValue("accent");
    expect(note).toBeEnabled();
    expect(within(form).getByRole("checkbox", { name: /Include what I typed/ })).toBeEnabled();
    expect(within(form).getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(within(dictation()).getByRole("button", { name: "Try this sentence again" })).toBeEnabled();
    expect(within(form).queryByRole("button", { name: "Send the same record again" })).toBeNull();
    fireEvent.change(note, { target: { value: "accent grave" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save learning record" }));
    expect(await within(dictation()).findByText("Saved as learning record #41.")).toBeInTheDocument();
    const sent = captures(server).map((c) => JSON.parse(c.body) as Record<string, string>);
    expect(sent.map((d) => d.original_input)).toEqual(["accent", "accent grave"]);
    expect(sent[1].capture_id).toBe(sent[0].capture_id);
  });

  it("includes the typed text when ticked, and a resend after a lost response reuses the capture_id", async () => {
    const { server } = await openWith([thomas]);
    server.loseNextCapture = true;
    const form = start();
    fireEvent.change(within(form).getByLabelText("What did you miss, or what do you want to ask?"), { target: { value: "accent" } });
    fireEvent.click(within(form).getByRole("checkbox", { name: /Include what I typed/ }));
    fireEvent.click(within(form).getByRole("button", { name: "Save learning record" }));
    expect(await within(form).findByRole("alert")).toHaveTextContent("may or may not be saved");
    // Locked: the resend must be identical, and nothing may discard this form.
    expect(within(form).getByLabelText("What did you miss, or what do you want to ask?")).toBeDisabled();
    expect(within(dictation()).getByRole("button", { name: "Try this sentence again" })).toBeDisabled();
    pick(0);
    fireEvent.click(within(dictation()).getByRole("button", { name: "Close dictation" }));
    openDictation();
    pick(3);
    const same = within(dictation()).getByRole("form", { name: "Save a dictation sentence" });
    fireEvent.click(within(same).getByRole("button", { name: "Send the same record again" }));
    expect(await within(dictation()).findByText("Already saved as learning record #41.")).toBeInTheDocument();
    const sent = captures(server);
    expect(sent).toHaveLength(2);
    expect(sent[1].body).toBe(sent[0].body);
    expect((JSON.parse(sent[0].body) as Record<string, string>).original_context).toContain("Typed: « oui la semaine derniere »");
  });
});

// Reading the lesson again unmounts its panels while the request runs; the
// learner has not left the lesson.
describe("reading the lesson again", () => {
  const NOTE = "What did you miss, or what do you want to ask?";
  const answer = () => within(dictation()).getByLabelText("Type what you hear");
  const form = () => within(dictation()).getByRole("form", { name: "Save a dictation sentence" });
  const startSave = (note: string) => {
    pick(3);
    typeAnswer("oui la semaine derniere");
    check();
    fireEvent.click(within(dictation()).getByRole("button", { name: "Save a learning record about this sentence…" }));
    fireEvent.change(within(form()).getByLabelText(NOTE), { target: { value: note } });
    fireEvent.click(within(form()).getByRole("checkbox", { name: /Include what I typed/ }));
  };
  // "Check again" on a running preparation re-reads the lesson.
  const reread = async (server: Server) => {
    server.holdReads = true;
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText("Loading the lesson…")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Dictation" })).toBeNull();
  };
  const back = async (server: Server) => {
    await release(server);
    await screen.findByRole("region", { name: "Dictation" });
  };

  it("keeps what was typed, the open panel and a save of unknown outcome with its capture_id", async () => {
    const { server } = await openWith([thomas], { variant: "preparing", loseNextCapture: true });
    openDictation();
    pick(1);
    typeAnswer("vous avez");
    startSave("accent");
    fireEvent.click(within(form()).getByRole("button", { name: "Save learning record" }));
    expect(await within(form()).findByRole("alert")).toHaveTextContent("may or may not be saved");

    await reread(server);
    await back(server);
    expect(within(dictation()).getByLabelText("Sentence")).toHaveValue("3");
    expect(answer()).toHaveValue("oui la semaine derniere");
    expect(within(form()).getByLabelText(NOTE)).toHaveValue("accent");
    expect(within(form()).getByLabelText(NOTE)).toBeDisabled();
    fireEvent.click(within(form()).getByRole("button", { name: "Send the same record again" }));
    expect(await within(dictation()).findByText("Already saved as learning record #41.")).toBeInTheDocument();
    const sent = server.calls.filter((c) => c.method === "POST");
    expect(sent).toHaveLength(2);
    expect(sent[1].body).toBe(sent[0].body);
    pick(1);
    expect(answer()).toHaveValue("vous avez");
  });

  it("records the answer to a save that arrives while the lesson is being read", async () => {
    const { server } = await openWith([thomas], { variant: "preparing", holdCaptures: true });
    openDictation();
    startSave("accent");
    fireEvent.click(within(form()).getByRole("button", { name: "Save learning record" }));
    await reread(server);
    await back(server);
    expect(await within(dictation()).findByText("Saved as learning record #41.")).toBeInTheDocument();
    expect(server.calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });

  it("keeps the work when the read fails and is retried", async () => {
    const { server, synth } = await openWith([thomas], { variant: "preparing" });
    openDictation();
    typeAnswer("bonjour je voudrais");
    fireEvent.click(within(reading()).getByRole("button", { name: "Read the whole text aloud" }));
    const before = synth.cancelCalls;
    server.failNextRead = true;
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("read failed");
    // The error page has no Stop button, so nothing keeps playing behind it.
    expect(synth.cancelCalls).toBeGreaterThan(before);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("region", { name: "Dictation" });
    expect(answer()).toHaveValue("bonjour je voudrais");
    expect(reading()).not.toHaveTextContent("Playing the local voice");
  });

  it("goes on reading aloud, with its Stop button back afterwards", async () => {
    const { server, synth } = await openWith([thomas], { variant: "preparing" });
    fireEvent.click(within(reading()).getByRole("button", { name: "Read the whole text aloud" }));
    const before = synth.cancelCalls;
    await reread(server);
    await back(server);
    expect(synth.cancelCalls).toBe(before);
    expect(synth.speakCalls).toBe(sentences.length);
    expect(reading()).toHaveTextContent("Playing the local voice");
    fireEvent.click(within(reading()).getByRole("button", { name: "Stop reading" }));
    expect(synth.cancelCalls).toBeGreaterThan(before);
  });

  it("forgets the work once the lesson is left", async () => {
    await openWith([thomas]);
    openDictation();
    typeAnswer("bonjour");
    fireEvent.click(screen.getByRole("button", { name: "← All listening material" }));
    fireEvent.click(await screen.findByRole("button", { name: FIRST }));
    await screen.findByRole("heading", { name: FIRST });
    openDictation();
    expect(answer()).toHaveValue("");
  });

  const WARNING = /dictation work on this page/;
  const review = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Review the changes" }));
    return screen.findByRole("button", { name: "Update this lesson to revision 2" });
  };

  it("warns in the update preview about dictation work, and a new transcript starts clean and silent", async () => {
    const { synth } = await openWith([thomas], { variant: "correction" });
    openDictation();
    typeAnswer("bonjour");
    fireEvent.click(within(reading()).getByRole("button", { name: "Read the whole text aloud" }));
    const confirm = await review();
    expect(screen.getByText(WARNING)).toBeInTheDocument();
    const before = synth.cancelCalls;
    fireEvent.click(confirm);
    await screen.findByText(/This lesson now shows revision 2/);
    await waitFor(() => expect(synth.cancelCalls).toBeGreaterThan(before));
    expect(reading()).not.toHaveTextContent("Playing the local voice");
    openDictation();
    expect(answer()).toHaveValue("");
  });

  it("warns in the restore preview too", async () => {
    await openWith([thomas], { variant: "correction" });
    openDictation();
    typeAnswer("bonjour");
    fireEvent.click(screen.getByRole("button", { name: /Revision history/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Preview restoring revision 2" }));
    await screen.findByRole("group", { name: "Restore preview" });
    expect(screen.getByText(WARNING)).toBeInTheDocument();
  });

  it("gives no dictation warning when there is nothing to lose", async () => {
    await openWith([thomas], { variant: "correction" });
    openDictation();
    typeAnswer("   ");
    await review();
    expect(screen.queryByText(WARNING)).toBeNull();
  });
});

describe("the French accent bar in dictation", () => {
  const accents = () => within(dictation()).getByRole("toolbar", { name: "French characters" });
  const insert = (ch: string) => fireEvent.click(within(accents()).getByRole("button", { name: `Insert ${ch}` }));
  const answer = () => within(dictation()).getByLabelText("Type what you hear") as HTMLTextAreaElement;

  it("writes into the answer, which is checked and saved with the character in it", async () => {
    const { synth, server } = await openWith([thomas]);
    openDictation();
    pick(3);
    const fetches = server.calls.length;
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    typeAnswer("oui franais");
    answer().focus();
    answer().setSelectionRange(8, 8);
    insert("ç");
    expect(answer()).toHaveValue("oui français");
    expect(document.activeElement).toBe(answer());
    expect(server.calls.length).toBe(fetches);
    expect(setItem).not.toHaveBeenCalled();
    expect(synth.speakCalls).toBe(0);
    check();
    expect(within(dictation()).getByRole("region", { name: "Dictation result" })).toHaveTextContent("français");
    // Checked: the answer is read-only and so is the bar.
    expect(within(accents()).getByRole("button", { name: "Insert é" })).toBeDisabled();
    fireEvent.click(within(dictation()).getByRole("button", { name: "Save a learning record about this sentence…" }));
    const form = within(dictation()).getByRole("form", { name: "Save a dictation sentence" });
    fireEvent.change(within(form).getByRole("textbox"), { target: { value: "la cédille" } });
    fireEvent.click(within(form).getByRole("checkbox"));
    fireEvent.click(within(form).getByRole("button", { name: "Save learning record" }));
    await waitFor(() => expect(server.captures.size).toBe(1));
    expect(JSON.parse([...server.captures.values()][0]).original_context).toContain("Typed: « oui français »");
  });

  it("respects the answer's length limit", async () => {
    await openWith([thomas]);
    openDictation();
    typeAnswer("a".repeat(1000));
    insert("é");
    expect(answer().value).toHaveLength(1000);
    expect(answer().value).not.toContain("é");
  });
});

const answerBox = () => within(dictation()).getByLabelText("Type what you hear") as HTMLTextAreaElement;
const chosen = () => (within(dictation()).getByLabelText("Sentence") as HTMLSelectElement).value;
const listed = () => Array.from((within(dictation()).getByLabelText("Sentence") as HTMLSelectElement).options, (o) => Number(o.value));
const result = () => within(dictation()).queryByRole("region", { name: "Dictation result" });
// false: the page took the key (preventDefault).
const keyOn = (el: Element, key: string, init: KeyboardEventInit & { keyCode?: number } = {}) => fireEvent.keyDown(el, { key, ...init });
const ctrlEnter = (init: KeyboardEventInit & { keyCode?: number } = {}) => keyOn(answerBox(), "Enter", { ctrlKey: true, ...init });
const alt = (key: "ArrowUp" | "ArrowDown", el: Element = answerBox()) => keyOn(el, key, { altKey: true });
const button = (name: string) => within(dictation()).getByRole("button", { name });
const onlyDiffering = () => within(dictation()).getByRole("checkbox", { name: "Only sentences that showed differences" }) as HTMLInputElement;

describe("dictation keys", () => {
  it("Ctrl+Enter or ⌘+Enter in the answer checks, exactly as the button does", async () => {
    const { server } = await openWith([thomas]);
    const fetches = server.calls.length;
    openDictation();
    typeAnswer("bonjour");
    answerBox().focus();
    expect(keyOn(answerBox(), "Enter")).toBe(true); // a new line, as before
    expect(keyOn(answerBox(), "Enter", { shiftKey: true })).toBe(true);
    keyOn(answerBox(), "Enter", { ctrlKey: true, altKey: true });
    keyOn(answerBox(), "Enter", { ctrlKey: true, repeat: true });
    expect(result()).toBeNull();
    expectNoScriptText();
    expect(ctrlEnter()).toBe(false);
    expect(result()).toHaveTextContent(sentences[0]);
    expect(answerBox()).toHaveAttribute("readonly");
    expect(document.activeElement).toBe(within(result()!).getByRole("heading", { name: "Compare" }));
    // Pressing it again neither erases the answer nor starts over.
    ctrlEnter();
    expect(answerBox()).toHaveValue("bonjour");
    expect(result()).not.toBeNull();
    expect(onlyDiffering()).toBeEnabled();
    fireEvent.click(button("Try this sentence again"));
    expect(keyOn(answerBox(), "Enter", { metaKey: true })).toBe(false);
    expect(result()).not.toBeNull();
    expect(server.calls.length).toBe(fetches);
  });

  it("Alt+↓ and Alt+↑ go to the next and previous sentence, and so do the buttons", async () => {
    const { synth } = await openWith([thomas]);
    openDictation();
    expect(button("Previous sentence")).toBeDisabled();
    answerBox().focus();
    expect(alt("ArrowUp")).toBe(false);
    expect(chosen()).toBe("0");
    fireEvent.click(button("Play sentence"));
    const before = synth.cancelCalls;
    expect(alt("ArrowDown")).toBe(false);
    expect(chosen()).toBe("1");
    expect(synth.cancelCalls).toBeGreaterThan(before);
    expect(document.activeElement).toBe(answerBox());
    typeAnswer("bonjour");
    check();
    alt("ArrowDown", within(result()!).getByRole("heading", { name: "Compare" })); // after a check
    expect(chosen()).toBe("2");
    expect(document.activeElement).toBe(answerBox());
    expectNoScriptText();
    alt("ArrowUp");
    expect(chosen()).toBe("1");
    expect(answerBox()).toHaveValue("bonjour");
    fireEvent.click(button("Next sentence"));
    fireEvent.click(button("Next sentence"));
    expect(chosen()).toBe("3");
    expect(button("Next sentence")).toBeDisabled();
    alt("ArrowDown");
    expect(chosen()).toBe("3");
    fireEvent.click(button("Previous sentence"));
    expect(chosen()).toBe("2");
    for (const init of [{}, { ctrlKey: true }, { metaKey: true }, { altKey: true, shiftKey: true }, { altKey: true, ctrlKey: true }])
      expect(keyOn(answerBox(), "ArrowDown", init)).toBe(true);
    expect(chosen()).toBe("2");
  });

  it("leaves the sentence list and the record being written their own keys", async () => {
    await openWith([thomas]);
    openDictation();
    pick(1);
    typeAnswer("salut");
    check();
    fireEvent.click(button("Save a learning record about this sentence…"));
    const note = within(within(dictation()).getByRole("form", { name: "Save a dictation sentence" })).getByRole("textbox");
    for (const el of [note, within(dictation()).getByLabelText("Sentence")]) {
      expect(alt("ArrowDown", el)).toBe(true);
      expect(keyOn(el, "Enter", { ctrlKey: true, shiftKey: true })).toBe(true);
    }
    expect(chosen()).toBe("1");
    expect(onlyDiffering().checked).toBe(false);
  });

  it("Esc stops the sentence being played, and nothing else", async () => {
    const { synth } = await openWith([thomas]);
    openDictation();
    answerBox().focus();
    let before = synth.cancelCalls;
    expect(keyOn(answerBox(), "Escape")).toBe(true);
    expect(synth.cancelCalls).toBe(before);
    // The whole-text reading is not dictation's to stop.
    fireEvent.click(within(reading()).getByRole("button", { name: "Read the whole text aloud" }));
    before = synth.cancelCalls;
    keyOn(answerBox(), "Escape");
    expect(synth.cancelCalls).toBe(before);
    fireEvent.click(button("Play sentence"));
    expect(dictation()).toHaveTextContent("Playing the local voice");
    before = synth.cancelCalls;
    expect(keyOn(answerBox(), "Escape", { isComposing: true })).toBe(true); // the input method's Esc
    expect(synth.cancelCalls).toBe(before);
    expect(keyOn(answerBox(), "Escape")).toBe(false);
    expect(synth.cancelCalls).toBeGreaterThan(before);
    expect(dictation()).not.toHaveTextContent("Playing the local voice");
  });

  it("does nothing while an input method is composing", async () => {
    await openWith([thomas]);
    openDictation();
    answerBox().focus();
    typeAnswer("ni");
    const nothing = () => {
      expect(result()).toBeNull();
      expect(chosen()).toBe("0");
    };
    fireEvent.compositionStart(answerBox());
    expect(ctrlEnter()).toBe(true);
    alt("ArrowDown");
    nothing();
    fireEvent.compositionEnd(answerBox());
    expect(ctrlEnter({ isComposing: true })).toBe(true);
    ctrlEnter({ keyCode: 229 }); // how some browsers report the composing key
    keyOn(answerBox(), "ArrowDown", { altKey: true, isComposing: true });
    nothing();
    ctrlEnter();
    expect(result()).not.toBeNull();
  });

  const KEYS = ["Enter", " ", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageDown", "MediaPlayPause", "F8", "p", "r", "."];
  const HELD: KeyboardEventInit[] = [{}, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { metaKey: true }, { ctrlKey: true, shiftKey: true }, { altKey: true, shiftKey: true }];
  const pressEverything = (targets: () => Element[]) => {
    for (const key of KEYS) {
      const now = targets(); // looked up per key: a key may change the page
      for (const held of HELD)
        for (const el of now) {
          if (!el.isConnected) continue;
          fireEvent.keyDown(el, { key, ...held });
          fireEvent.keyUp(el, { key, ...held });
        }
    }
  };
  // The two panels stay mounted; their controls are looked up per key.
  const everywhere = () => {
    const panels = [reading(), dictation()];
    // Every field, list, heading and action button of dictation (the play
    // buttons among them), and one key of the accent bar.
    return () =>
      [document.body, ...panels, ...panels[1].querySelectorAll("textarea, select, h4, input, .actions button, .accent-bar button:first-child")];
  };

  it("no key, with any modifier, starts the voice", async () => {
    const { synth } = await openWith([thomas]);
    openDictation();
    typeAnswer("bonjour");
    const targets = everywhere();
    ctrlEnter(); // the state after a check, then whatever the keys lead to
    pressEverything(targets);
    expect(onlyDiffering()).toBeEnabled(); // the keys did work
    expect(synth.speakCalls).toBe(0);
  }, 60_000); // thousands of events; slow on a loaded machine

  it("no key speaks without a local French voice (A1)", async () => {
    const { synth } = await openWith([remote, english]);
    pressEverything(everywhere());
    expect(synth.speakCalls).toBe(0);
  });

  it("no key gives text to a voice that stopped being local (A1)", async () => {
    const turning = voice("Thomas", "fr-FR", true);
    const { synth } = await openWith([turning]);
    openDictation();
    turning.localService = false;
    pressEverything(everywhere());
    expect(synth.speakCalls).toBe(0);
  });

  it("lists the keys on the page and on the controls they work", async () => {
    await openWith([thomas]);
    openDictation();
    for (const text of ["Ctrl+Enter", "Alt+↓", "Alt+↑", "Esc", "Ctrl+Shift+Enter", "No shortcut starts playback"]) expect(dictation()).toHaveTextContent(text);
    expect(answerBox()).toHaveAttribute("aria-keyshortcuts", "Control+Enter Meta+Enter Control+Shift+Enter Meta+Shift+Enter Alt+ArrowUp Alt+ArrowDown Escape");
    expect(button("Check")).toHaveAttribute("aria-keyshortcuts", "Control+Enter Meta+Enter");
    expect(button("Previous sentence")).toHaveAttribute("aria-keyshortcuts", "Alt+ArrowUp");
    expect(button("Next sentence")).toHaveAttribute("aria-keyshortcuts", "Alt+ArrowDown");
    expect(button("Stop playing")).toHaveAttribute("aria-keyshortcuts", "Escape");
    expect(onlyDiffering()).toHaveAttribute("aria-keyshortcuts", "Control+Shift+Enter Meta+Shift+Enter");
    for (const name of ["Play sentence", "Play slowly"]) expect(button(name)).not.toHaveAttribute("aria-keyshortcuts");
  });
});

describe("only sentences that showed differences", () => {
  const attempt = (n: number, text: string) => {
    pick(n);
    typeAnswer(text);
    check();
  };
  // Sentences 1 and 4 differ; sentence 3 matches; sentence 2 is untried.
  const practise = () => {
    openDictation();
    attempt(0, "bonjour");
    attempt(3, "oui la semaine derniere");
    attempt(2, "vous avez déjà passé le test de niveau");
  };

  it("is unavailable until a check has shown a difference", async () => {
    await openWith([thomas]);
    openDictation();
    expect(onlyDiffering()).toBeDisabled();
    expect(onlyDiffering().checked).toBe(false);
    expect(keyOn(answerBox(), "Enter", { ctrlKey: true, shiftKey: true })).toBe(false);
    expect(onlyDiffering().checked).toBe(false);
    attempt(3, "oui la semaine dernière");
    expect(onlyDiffering()).toBeDisabled();
    attempt(0, "bonjour");
    expect(onlyDiffering()).toBeEnabled();
  });

  it("lists and steps through only those, without a count, a request or anything stored", async () => {
    const { synth, server } = await openWith([thomas]);
    const fetches = server.calls.length;
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    practise();
    fireEvent.click(onlyDiffering());
    expect(chosen()).toBe("0"); // the one shown matched, so the first that differed
    expect(listed()).toEqual([0, 3]);
    expect(dictation().textContent!.replace(/Sentence \d+ of \d+ \(line \d+\)/g, "")).not.toMatch(/%|\bscores?\b|\d+\s*(\/|of)\s*\d+/i);
    expect(button("Previous sentence")).toBeDisabled();
    alt("ArrowDown");
    expect(chosen()).toBe("3");
    expect(button("Next sentence")).toBeDisabled();
    fireEvent.click(button("Previous sentence"));
    expect(chosen()).toBe("0");

    // Trying a sentence again keeps it in the list until a check matches, and
    // the one on screen stays until it is left.
    fireEvent.click(button("Try this sentence again"));
    expectNoScriptText();
    expect(listed()).toEqual([0, 3]);
    alt("ArrowDown"); // left unchecked, it is still there to come back to
    expect(listed()).toEqual([0, 3]);
    alt("ArrowUp");
    expect(chosen()).toBe("0");
    typeAnswer(sentences[0]);
    check();
    expect(listed()).toEqual([0, 3]);
    expect(chosen()).toBe("0");
    alt("ArrowDown");
    expect(listed()).toEqual([3]);
    expect(button("Previous sentence")).toBeDisabled();

    fireEvent.click(onlyDiffering());
    expect(listed()).toEqual([0, 1, 2, 3]);
    expect(chosen()).toBe("3");
    expect(server.calls.length).toBe(fetches);
    expect(setItem).not.toHaveBeenCalled();
    expect(synth.speakCalls).toBe(0);
  });

  it("says when none is left, and can still be turned off", async () => {
    await openWith([thomas]);
    openDictation();
    attempt(3, "oui");
    fireEvent.click(onlyDiffering());
    expect(dictation()).not.toHaveTextContent("No sentence with differences is left");
    fireEvent.click(button("Try this sentence again"));
    typeAnswer("oui la semaine dernière");
    check();
    expect(dictation()).toHaveTextContent("No sentence with differences is left");
    expect(listed()).toEqual([3]);
    expect(button("Next sentence")).toBeDisabled();
    expect(onlyDiffering()).toBeEnabled();
    fireEvent.click(onlyDiffering());
    expect(listed()).toEqual([0, 1, 2, 3]);
    expect(onlyDiffering()).toBeDisabled();
  });

  it("Ctrl+Shift+Enter turns it on and off without checking the answer", async () => {
    await openWith([thomas]);
    openDictation();
    attempt(0, "bonjour");
    pick(1);
    answerBox().focus();
    expect(keyOn(answerBox(), "Enter", { ctrlKey: true, shiftKey: true })).toBe(false);
    expect(onlyDiffering().checked).toBe(true);
    expect(chosen()).toBe("0");
    expect(document.activeElement).toBe(answerBox());
    keyOn(answerBox(), "Enter", { metaKey: true, shiftKey: true });
    expect(onlyDiffering().checked).toBe(false);
    pick(1);
    expect(result()).toBeNull();
  });

  it("survives reading the lesson again and is gone with the lesson", async () => {
    const { server } = await openWith([thomas], { variant: "preparing" });
    openDictation();
    attempt(0, "bonjour");
    fireEvent.click(onlyDiffering());
    server.holdReads = true;
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText("Loading the lesson…")).toBeInTheDocument();
    await release(server);
    await screen.findByRole("region", { name: "Dictation" });
    expect(onlyDiffering().checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "← All listening material" }));
    fireEvent.click(await screen.findByRole("button", { name: SECOND }));
    await screen.findByRole("heading", { name: SECOND });
    openDictation();
    expect(onlyDiffering().checked).toBe(false);
    expect(onlyDiffering()).toBeDisabled();
  });
});
