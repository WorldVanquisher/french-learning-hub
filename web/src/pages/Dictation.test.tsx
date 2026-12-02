// Local read-aloud and sentence dictation inside a Listening lesson (private
// workbench), with a fake browser speech engine and a fake server. The lines
// are excerpted from the synthetic workbook unit u05.
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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
type Server = { calls: Call[]; loseNextCapture?: boolean; captures: Map<string, string> };

function serve(): Server {
  const server: Server = { calls: [], captures: new Map() };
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
    if (m) return json(200, all.find((l) => l.material.id === Number(m[1])));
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
      const doc = JSON.parse(body) as { capture_id: string };
      const known = server.captures.get(doc.capture_id);
      if (known !== undefined && known !== body) return json(409, { error: "capture_id already exists with different content" });
      server.captures.set(doc.capture_id, body);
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

async function openWith(voices: FakeVoice[]): Promise<{ synth: FakeSynth; server: Server }> {
  const synth = installSpeech(voices);
  const server = serve();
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
    expect(synth.speakCalls).toBe(sentences.length); // StrictMode queues nothing twice
    expect(synth.spoken.map((u) => u.text)).toEqual(sentences);
    expect(new Set(synth.spoken.map((u) => u.voice))).toEqual(new Set([amelie]));
    expect(synth.spoken.every((u) => u.rate === 1)).toBe(true);
    expectNoScriptText();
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
    expect(synth.cancelCalls).toBeGreaterThan(before);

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

  it("is unavailable with only remote French voices, and never calls speak (A1)", async () => {
    const { synth } = await openWith([remote, english]);
    expect(reading()).toHaveTextContent("No local French voice");
    expect(within(reading()).queryByRole("button", { name: "Read the whole text aloud" })).toBeNull();
    expect(within(dictation()).queryByRole("button", { name: "Open dictation" })).toBeNull();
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
