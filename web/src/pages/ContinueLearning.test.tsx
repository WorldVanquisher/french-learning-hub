import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "../i18n";
import { messages as en } from "../i18n/en/home";
import { messages as zh } from "../i18n/zh-CN/home";
import { ContinueLearning, defaultFetchers, loadContinue, type ContinueItem } from "./ContinueLearning";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const item = (skill: ContinueItem["skill"], id: number, createdAt: string, title = `${skill} ${id}`): ContinueItem => ({ skill, id, title, createdAt, detail: null });
const ok = (items: ContinueItem[]) => () => Promise.resolve(items);
const fail = () => Promise.reject(new Error("unavailable"));

describe("loadContinue", () => {
  it("keeps the newest item per section, newest section first, and names sections that failed", async () => {
    const r = await loadContinue({
      listening: fail,
      reading: ok([item("reading", 1, "2026-11-01T10:00:00Z"), item("reading", 4, "2026-11-03T10:00:00Z")]),
      writing: ok([]),
      speaking: ok([item("speaking", 2, "2026-11-05T09:00:00Z"), item("speaking", 3, "2026-11-05T09:00:00Z")]),
    });
    expect(r.items.map((i) => `${i.skill}#${i.id}`)).toEqual(["speaking#3", "reading#4"]);
    expect(r.failed).toEqual(["listening"]);
  });
  // The server writes RFC 3339 with fractional seconds and may write an offset; as text
  // "…10:00:00.250Z" sorts before "…10:00:00Z" and "06:00:00-05:00" before "10:30:00Z".
  it("compares times as instants, not as text (fractional seconds, offsets)", async () => {
    const r = await loadContinue({
      listening: ok([]),
      reading: ok([item("reading", 5, "2026-12-03T10:00:00Z"), item("reading", 4, "2026-12-03T10:00:00.250Z")]),
      writing: ok([item("writing", 1, "2026-12-03T10:00:00.5Z")]),
      speaking: ok([item("speaking", 2, "2026-12-03T06:00:00-05:00")]),
    });
    expect(r.items.map((i) => `${i.skill}#${i.id}`)).toEqual(["speaking#2", "writing#1", "reading#4"]);
  });
  // RFC3339Nano keeps up to nine digits; Date.parse keeps three. Within one millisecond the
  // later time still comes first, whatever the IDs (they come from different tables).
  it("orders times inside one millisecond by their remaining digits, before the ID", async () => {
    const r = await loadContinue({
      listening: ok([item("listening", 1, "2026-12-03T10:00:00.000999Z")]),
      reading: ok([item("reading", 2, "2026-12-03T10:00:00.000111Z")]),
      writing: ok([item("writing", 3, "2026-12-03T10:00:00.0005Z")]),
      speaking: ok([]),
    });
    expect(r.items.map((i) => `${i.skill}#${i.id}`)).toEqual(["listening#1", "writing#3", "reading#2"]);
  });
  it("puts an unreadable time last, in a section and between sections", async () => {
    const r = await loadContinue({
      listening: ok([item("listening", 9, "not a time")]),
      reading: ok([item("reading", 1, "2026-12-03T10:00:00Z"), item("reading", 2, "")]),
      writing: ok([]),
      speaking: ok([]),
    });
    expect(r.items.map((i) => `${i.skill}#${i.id}`)).toEqual(["reading#1", "listening#9"]);
  });
});

// D5: a starter course record exists from the import, which is not the learner's start.
// It is ordered and dated by the learner's latest action on it (GET /starter-course
// last_activity_at), and left out while the learner has done nothing on it.
describe("loadContinue with the starter course", () => {
  const imported = "2026-12-01T08:00:00Z"; // every starter record, same import time
  const lists = {
    listening: ok([item("listening", 201, imported, "Jour 1 · Écoute"), item("listening", 200, imported, "Jour 2 · Écoute")]),
    reading: ok([item("reading", 101, imported, "Jour 1 · Lecture"), item("reading", 100, imported, "Jour 2 · Lecture"), item("reading", 7, "2026-11-20T08:00:00Z", "Mon article")]),
    writing: ok([item("writing", 301, imported, "Jour 1 · Écrire"), item("writing", 300, imported, "Jour 2 · Écrire")]),
    speaking: ok([]),
  };
  it("orders starter records by the learner's last action and drops the untouched ones", async () => {
    const starter = () =>
      Promise.resolve(
        new Map<string, string | null>([
          ["listening:201", null],
          ["listening:200", null],
          ["reading:101", "2026-12-02T09:00:00Z"],
          ["reading:100", "2026-12-03T09:00:00Z"],
          ["writing:301", null],
          ["writing:300", "2026-12-03T10:00:00Z"],
        ]),
      );
    const r = await loadContinue({ ...lists, starter });
    expect(r.items.map((i) => `${i.skill}#${i.id}@${i.createdAt}`)).toEqual(["writing#300@2026-12-03T10:00:00Z", "reading#100@2026-12-03T09:00:00Z"]);
    expect(r.items.every((i) => i.lastWorked)).toBe(true);
    expect(r.failed).toEqual([]);
  });
  it("shows nothing for a course nobody has worked on, but keeps the learner's own lesson", async () => {
    const none = () => Promise.resolve(new Map<string, string | null>(["listening:201", "listening:200", "reading:101", "reading:100", "writing:301", "writing:300"].map((k) => [k, null])));
    const r = await loadContinue({ ...lists, starter: none });
    expect(r.items.map((i) => `${i.skill}#${i.id}`)).toEqual(["reading#7"]);
    expect(r.items[0].lastWorked).toBeFalsy();
  });
  it("says Last worked on, never Started, for a starter record", async () => {
    render(
      <LocaleProvider>
        <ContinueLearning onContinue={() => {}} fetchers={{ ...lists, starter: () => Promise.resolve(new Map([["reading:100", "2026-12-03T09:00:00Z"]])) }} />
      </LocaleProvider>,
    );
    await screen.findByRole("button", { name: "Continue Reading: Jour 2 · Lecture" });
    const line = screen.getByText("Jour 2 · Lecture").closest("li")!;
    expect(line).toHaveTextContent(/Last worked on Dec 3, 2026/);
    expect(line).not.toHaveTextContent(/Started/);
  });
});

// F37E-003: when GET /starter-course fails, the lists are still shown, but a starter
// record (authored) the learner has no action on is not labelled "Started" with its
// import time; the learner's own record keeps "Started".
describe("loadContinue when the starter course cannot be read", () => {
  const imported = "2026-12-01T08:00:00Z";
  const authored = (skill: ContinueItem["skill"], id: number, title: string, extra: Partial<ContinueItem> = {}): ContinueItem => ({ ...item(skill, id, imported, title), authored: true, ...extra });
  const lists = {
    listening: ok([authored("listening", 201, "Jour 1 · Écoute")]),
    reading: ok([authored("reading", 101, "Jour 1 · Lecture")]),
    writing: ok([authored("writing", 301, "Jour 1 · Écrire", { detail: { key: "home.continue.writingVersions", count: 0 } })]),
    speaking: ok([item("speaking", 4, "2026-11-20T08:00:00Z", "Se présenter")]),
    starter: fail,
  };
  it("keeps the lists, and never says Started for an authored record", async () => {
    const r = await loadContinue(lists);
    expect(r.items.map((i) => `${i.skill}#${i.id}`)).toEqual(["writing#301", "listening#201", "reading#101", "speaking#4"]);
    expect(r.failed).toEqual([]);
    render(
      <LocaleProvider>
        <ContinueLearning onContinue={() => {}} fetchers={lists} />
      </LocaleProvider>,
    );
    await screen.findByRole("button", { name: "Continue Reading: Jour 1 · Lecture" });
    for (const title of ["Jour 1 · Écoute", "Jour 1 · Lecture", "Jour 1 · Écrire"]) {
      expect(screen.getByText(title).closest("li")!).not.toHaveTextContent(/Started|Last worked/);
    }
    expect(screen.getByText("Jour 1 · Écrire").closest("li")!).toHaveTextContent(/0 saved versions/);
    expect(screen.getByText("Se présenter").closest("li")!).toHaveTextContent(/Started Nov 20, 2026/);
  });
  it("still dates an authored record by the learner's own later action", async () => {
    const r = await loadContinue({ ...lists, reading: ok([authored("reading", 101, "Jour 1 · Lecture", { lastActivityAt: "2026-12-03T09:00:00Z" })]) });
    expect(r.items.find((i) => i.skill === "reading")).toMatchObject({ createdAt: "2026-12-03T09:00:00Z", lastWorked: true });
    expect(r.items.find((i) => i.skill === "reading")!.undated).toBeFalsy();
  });
  it("reads authored from the reading, listening and writing lists", async () => {
    const body = (url: string) =>
      url.includes("/reading/lessons")
        ? { lessons: [{ lesson: { id: 7, title: "Jour 1", origin: "authored", created_at: imported }, last_activity_at: null }] }
        : url.includes("/writing/tasks")
          ? { tasks: [{ task: { id: 9, title: "Ma lettre", origin: "learner", created_at: imported }, versions: 0, last_activity_at: null }] }
          : { materials: [{ material: { id: 11, title: "Jour 1", source_kind: "authored_script", created_at: imported }, transcript_version: 1, last_activity_at: null }] };
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve(new Response(JSON.stringify(body(String(url))), { status: 200, headers: { "Content-Type": "application/json" } }))));
    try {
      expect((await defaultFetchers.reading())[0].authored).toBe(true);
      expect((await defaultFetchers.listening())[0].authored).toBe(true);
      expect((await defaultFetchers.writing())[0].authored).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

// F35A finding 2: the learner's own record is ordered by their latest action on it
// too (a saved writing version, a speaking take), not by when it was created, so a
// starter day worked on earlier does not hide the learner's own task saved since.
describe("loadContinue with the learner's own work", () => {
  it("puts the learner's own task, saved last, ahead of a starter day saved before it", async () => {
    const r = await loadContinue({
      listening: ok([]),
      reading: ok([]),
      writing: ok([
        item("writing", 300, "2026-12-01T08:00:00Z", "Jour 2 · Écrire"),
        { ...item("writing", 9, "2026-12-02T08:00:00Z", "Ma lettre"), lastActivityAt: "2026-12-03T11:00:00Z" },
      ]),
      speaking: ok([]),
      starter: () => Promise.resolve(new Map([["writing:300", "2026-12-03T10:00:00Z"]])),
    });
    expect(r.items.map((i) => `${i.skill}#${i.id}@${i.createdAt}`)).toEqual(["writing#9@2026-12-03T11:00:00Z"]);
    expect(r.items[0].lastWorked).toBe(true);
  });
  it("orders sections by the latest action too, and keeps Started for an own record with none", async () => {
    const r = await loadContinue({
      listening: ok([]),
      reading: ok([item("reading", 7, "2026-12-04T08:00:00Z", "Mon article")]),
      writing: ok([{ ...item("writing", 9, "2026-12-02T08:00:00Z", "Ma lettre"), lastActivityAt: "2026-12-05T08:00:00Z" }]),
      speaking: ok([{ ...item("speaking", 4, "2026-12-01T08:00:00Z", "Se présenter"), lastActivityAt: null }]),
    });
    expect(r.items.map((i) => `${i.skill}#${i.id}`)).toEqual(["writing#9", "reading#7", "speaking#4"]);
    expect(r.items.map((i) => Boolean(i.lastWorked))).toEqual([true, false, false]);
  });
  // Review of F35A finding 2: the learner's own Reading and Listening lessons
  // are dated by their latest saved mistake or word too, not by their start.
  it("puts the learner's own reading or listening lesson, worked on last, ahead of a starter day", async () => {
    const r = await loadContinue({
      listening: ok([
        item("listening", 200, "2026-12-01T08:00:00Z", "Jour 2 · Écouter"),
        { ...item("listening", 11, "2026-12-02T08:00:00Z", "Mon balado"), lastActivityAt: "2026-12-03T12:00:00Z" },
      ]),
      reading: ok([
        item("reading", 100, "2026-12-01T08:00:00Z", "Jour 2 · Lire"),
        { ...item("reading", 7, "2026-12-02T08:00:00Z", "Mon article"), lastActivityAt: "2026-12-03T11:00:00Z" },
      ]),
      writing: ok([]),
      speaking: ok([]),
      starter: () =>
        Promise.resolve(
          new Map([
            ["listening:200", "2026-12-03T10:00:00Z"],
            ["reading:100", "2026-12-03T10:00:00Z"],
          ]),
        ),
    });
    expect(r.items.map((i) => `${i.skill}#${i.id}@${i.createdAt}`)).toEqual([
      "listening#11@2026-12-03T12:00:00Z",
      "reading#7@2026-12-03T11:00:00Z",
    ]);
  });
  it("reads last_activity_at from the reading and listening lists", async () => {
    const body = (url: string) =>
      url.includes("/reading/lessons")
        ? { lessons: [{ lesson: { id: 7, title: "Mon article", created_at: "2026-12-02T08:00:00Z" }, passage_version: 1, paragraphs: 1, state: "ready", last_activity_at: "2026-12-03T11:00:00Z" }] }
        : { materials: [{ material: { id: 11, title: "Mon balado", created_at: "2026-12-02T08:00:00Z" }, transcript_version: 1, last_activity_at: null }] };
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve(new Response(JSON.stringify(body(String(url))), { status: 200, headers: { "Content-Type": "application/json" } }))));
    try {
      expect((await defaultFetchers.reading())[0]).toMatchObject({ id: 7, createdAt: "2026-12-02T08:00:00Z", lastActivityAt: "2026-12-03T11:00:00Z" });
      expect((await defaultFetchers.listening())[0]).toMatchObject({ id: 11, lastActivityAt: null });
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("reads last_activity_at from the writing and speaking lists", async () => {
    const body = (url: string) =>
      url.includes("/writing/tasks")
        ? { tasks: [{ task: { id: 9, title: "Ma lettre", created_at: "2026-12-02T08:00:00Z" }, versions: 2, feedback: 0, last_activity_at: "2026-12-03T11:00:00Z" }] }
        : { exercises: [{ exercise: { id: 4, title: "Se présenter", created_at: "2026-12-01T08:00:00Z" }, takes: 0, last_activity_at: null }] };
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve(new Response(JSON.stringify(body(String(url))), { status: 200, headers: { "Content-Type": "application/json" } }))));
    try {
      expect((await defaultFetchers.writing())[0]).toMatchObject({ id: 9, createdAt: "2026-12-02T08:00:00Z", lastActivityAt: "2026-12-03T11:00:00Z" });
      expect((await defaultFetchers.speaking())[0]).toMatchObject({ id: 4, lastActivityAt: null });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("ContinueLearning", () => {
  it("lists what was started and opens the chosen item", async () => {
    const onContinue = vi.fn();
    const fetchers = {
      listening: ok([]),
      reading: ok([]),
      writing: ok([{ ...item("writing", 7, "2026-11-02T08:00:00Z", "Une lettre à Camille"), detail: { key: "home.continue.writingVersions" as const, count: 3 } }]),
      speaking: ok([item("speaking", 5, "2026-11-04T08:00:00Z", "Répondre à une invitation")]),
    };
    render(
      <LocaleProvider>
        <ContinueLearning onContinue={onContinue} fetchers={fetchers} />
      </LocaleProvider>,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Looking for what you started");
    const first = await screen.findByRole("button", { name: "Continue Speaking: Répondre à une invitation" });
    expect(screen.getByText("Une lettre à Camille")).toHaveAttribute("lang", "fr");
    expect(screen.getByText(/3 saved versions/)).toBeInTheDocument();
    const buttons = screen.getAllByRole("button", { name: /^Continue / });
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(["Continue Speaking: Répondre à une invitation", "Continue Writing: Une lettre à Camille"]);
    fireEvent.click(first);
    expect(onContinue).toHaveBeenCalledWith(expect.objectContaining({ skill: "speaking", id: 5 }));
  });

  it("says when nothing was started, and names a section it could not read", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const { unmount } = render(
      <LocaleProvider>
        <ContinueLearning onContinue={() => {}} fetchers={{ listening: ok([]), reading: ok([]), writing: ok([]), speaking: ok([]) }} />
      </LocaleProvider>,
    );
    // F35A finding 4: the server cannot know that nothing was started (an answer typed,
    // a reveal, a self-check store nothing), so the empty list asserts nothing about it.
    expect(await screen.findByText("Nothing to continue yet. Reading and listening lessons and writing and speaking tasks you work on can appear here. Choose a section below.")).toBeInTheDocument();
    expect(screen.queryByText(/Nothing started/)).toBeNull();
    unmount();
    render(
      <LocaleProvider>
        <ContinueLearning onContinue={() => {}} fetchers={{ listening: ok([]), reading: fail, writing: ok([]), speaking: ok([item("speaking", 1, "2026-11-04T08:00:00Z")]) }} />
      </LocaleProvider>,
    );
    expect(await screen.findByText("Could not read Reading. The other sections are shown.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Continue Speaking/ })).toBeInTheDocument();
    expect(setItem).not.toHaveBeenCalled();
  });
});

// F36A-002: the cards are ordered by the learner's last action on each item, so
// the hint under them says "last worked on", in both languages, never "started".
describe("the Continue hint", () => {
  it("says the item last worked on in each section, in English and Chinese", () => {
    expect(en["home.continue.hint"]).toMatch(/^The item you last worked on in each section,/);
    expect(zh["home.continue.hint"]).toMatch(/^每个部分中你最后做过的一项，/);
    for (const text of [en["home.continue.hint"], zh["home.continue.hint"]]) expect(text).not.toMatch(/started|开始/);
  });
});
