import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "../i18n";
import { ContinueLearning, loadContinue, type ContinueItem } from "./ContinueLearning";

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
    expect(await screen.findByText("Nothing started yet. Choose a section below to begin.")).toBeInTheDocument();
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
