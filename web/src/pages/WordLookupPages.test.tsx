// Click-a-word lookup in Reading and Listening (docs/DICTIONARY.md): the lookup
// wraps the passage (Reading) and the full transcript opened after reveal
// (Listening) and nothing else: not the questions, answers, evidence or the
// script a reader may open before answering.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "../i18n";
import { completed, lesson, material, segments as lsegments } from "../test/listeningFixture";
import { lessonView } from "../test/readingFixture";
import type { ListeningLesson } from "../types/listening";
import { Listening } from "./Listening";
import { Reading } from "./Reading";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  delete (document as unknown as Record<string, unknown>).caretPositionFromPoint;
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const dictStatus = { schema_version: "dictionary_lookup_v1", format: "dictionary_v1", state: "ready", entries: 2, message: "" };

function dictionary(url: URL, calls: string[]) {
  if (url.pathname === "/api/dictionary/status") return json(200, dictStatus);
  if (url.pathname === "/api/dictionary/lookup") {
    calls.push(url.searchParams.get("word") ?? "");
    return json(200, { schema_version: "dictionary_lookup_v1", word: "x", normalized: "x", found: true, match: "exact", entries: [{ word: "mot", pos: "nom", meanings: ["a word"] }] });
  }
  return null;
}

function caretIn(node: Node, offset: number) {
  (document as unknown as Record<string, unknown>).caretPositionFromPoint = () => ({ offsetNode: node, offset });
}

describe("Reading: look up a word in the passage", () => {
  function serve() {
    const looked: string[] = [];
    const view = lessonView();
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), "http://localhost");
      const d = dictionary(url, looked);
      if (d) return d;
      const gen = { enabled: true, generator: "g" };
      if (url.pathname === "/api/reading/lessons") return json(200, { generation: gen, lessons: [{ lesson: view.lesson, passage_version: 1, paragraphs: view.passage.segments.length, state: view.state }] });
      if (url.pathname === "/api/reading/examples") return json(200, { pack: "p", notice: "n", examples: [] });
      if (url.pathname === "/api/reading/lessons/1") return json(200, { ...view, generation: gen });
      if (url.pathname === "/api/vocabulary") return json(200, { schema_version: "vocabulary_v1", rule: "r", query: "", tokens: [], saved: 0, items: [] });
      return json(200, {});
    }) as unknown as typeof fetch;
    return looked;
  }

  it("answers a click on a passage word, and never on a question, an answer or the interface text", async () => {
    const looked = serve();
    render(
      <LocaleProvider>
        <Reading />
      </LocaleProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: /visite d'entretien/ }));
    const passage = await screen.findByRole("region", { name: "Passage" });
    await within(passage).findByText(/2 entries/);
    const fr = passage.querySelector(".french") as HTMLElement;
    caretIn(fr.firstChild!, 3);
    fireEvent.click(fr);
    await within(passage).findByRole("group", { name: /Meaning of Bonjour/ });
    expect(looked).toEqual(["Bonjour"]);

    // The exercise column is a sibling of the passage: its French question is inert.
    const exercise = screen.getByRole("region", { name: /exercise/i });
    const question = exercise.querySelector("[lang='fr']") as HTMLElement;
    caretIn(question.firstChild!, 2);
    fireEvent.click(question);
    fireEvent.click(screen.getByRole("button", { name: /Reveal answers and evidence/ }));
    for (const el of exercise.querySelectorAll<HTMLElement>("[lang='fr'], mark")) {
      if (el.firstChild) caretIn(el.firstChild, 1);
      fireEvent.click(el);
    }
    await new Promise((r) => setTimeout(r, 30));
    expect(looked).toEqual(["Bonjour"]);
    expect(exercise.querySelector(".word-lookup")).toBeNull();
    expect(screen.getAllByRole("region", { name: "Look up a word" })).toHaveLength(1);
  });
});

describe("Listening: look up a word in the revealed transcript", () => {
  function serve(l: ListeningLesson) {
    const looked: string[] = [];
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), "http://localhost");
      const d = dictionary(url, looked);
      if (d) return d;
      const view = { ...l, notification: { enabled: false, channel: null } };
      if (url.pathname === "/api/listening/materials")
        return json(200, { generation: l.generation, materials: [{ material: l.material, transcript_version: 1, segment_count: lsegments.length, latest_exercise: null, state: l.state, in_playlist: false }] });
      if (url.pathname === `/api/listening/materials/${l.material.id}`) return json(200, view);
      if (url.pathname === "/api/listening/daily") return json(404, { error: "off" });
      if (url.pathname === "/api/listening/scripts") return json(200, { pack: "p", scripts: [] });
      return json(200, {});
    }) as unknown as typeof fetch;
    return looked;
  }

  it("offers no lookup before the answers are revealed, and answers a click in the full transcript after", async () => {
    const looked = serve(lesson({ exercises: [completed()], state: "prepared" }));
    render(
      <LocaleProvider>
        <Listening />
      </LocaleProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: material.title }));
    await screen.findByRole("region", { name: "Listening exercise" });
    expect(screen.queryByRole("region", { name: "Look up a word" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reveal answers and evidence" }));
    // The reference evidence lines under each answer are not lookup text either.
    expect(screen.queryByRole("region", { name: "Look up a word" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show the full transcript" }));
    const full = screen.getByRole("region", { name: "Full transcript" });
    await within(full).findByText(/2 entries/);
    const fr = full.querySelector("[lang='fr'].french") as HTMLElement;
    caretIn(fr.firstChild!, 1);
    fireEvent.click(fr);
    await within(full).findByRole("group", { name: /Meaning of/ });
    expect(looked).toHaveLength(1);
    for (const g of screen.getAllByRole("group", { name: /Reference for question/ })) {
      const line = g.querySelector<HTMLElement>("[lang='fr']");
      if (line?.firstChild) caretIn(line.firstChild, 1);
      if (line) fireEvent.click(line);
    }
    await waitFor(() => expect(looked).toHaveLength(1));
  });
});
