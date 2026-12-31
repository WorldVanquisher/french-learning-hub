// "Mark the structures I asked about" in Reading (F38A-002): off by default, reads
// GET /reading/lessons/{id}/asked-marks only when switched on, marks the passage
// only, never inside the shown exercise's evidence before reveal, and opens the
// learner's own question with a link to its record. Overlapping saved-word marks
// and asked marks are one button, so neither hides the other.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "../i18n";
import { Reading } from "./Reading";
import { lessonView, segments } from "../test/readingFixture";
import type { ReadingAskedMarks } from "../types/reading";
import type { VocabularyList } from "../types/vocabulary";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

const question = (entry: number, input: string) => ({ entry_id: entry, unit_id: entry * 10, unit_canonical: "u", original_input: input, original_context: "", created_at: "2026-12-01T10:00:00Z" });

// p1 "chaudière" (47–56) lies inside the evidence of question 1; p1 "technicien"
// (114–124) and p2 "chaudière" (125–134) do not.
const askedFixture = (passageId = 1): ReadingAskedMarks => ({
  schema_version: "reading_asked_marks_v1",
  lesson_id: 1,
  passage_id: passageId,
  passage_version: 1,
  terms_used: 2,
  terms_total: 2,
  marks: [
    { segment: "p1", start: 47, end: 56, text: "chaudière", concept_ids: [7] },
    { segment: "p1", start: 114, end: 124, text: "technicien", concept_ids: [8] },
    { segment: "p2", start: 125, end: 134, text: "chaudière", concept_ids: [7] },
  ],
  concepts: [
    { concept_id: 7, target: "chaudière", pedagogical_intent: "vocabulary", scope: "s", question_count: 7, questions: [question(31, "C'est quoi une chaudière ?")] },
    { concept_id: 8, target: "technicien", pedagogical_intent: "vocabulary", scope: "s", question_count: 1, questions: [question(32, "technicien ou technicienne ?")] },
  ],
});

const vocab: VocabularyList = {
  schema_version: "vocabulary_v1", rule: "r", query: "", tokens: [], saved: 1,
  items: [{
    concept_id: 1, saved: true, saved_at: "t", first_saved_at: "t", review_units: 1,
    concept: { id: 1, target: "chaudière", pedagogical_intent: "vocabulary", scope: "s", identity_features: {}, state: "active" },
    examples: [{
      unit_id: 1, entry_id: 41, extraction_id: 1, extraction_version: 1, saved_at: "t", status: "current", newer_extraction: false,
      term: "chaudière", kind: "vocabulary", meaning: "sens", meanings: { en: "boiler meaning", zh: null }, sentence: null, extractor: "x",
      source: { entry_id: 41, original_input: "saved question", original_context: "", created_at: "t" },
    }],
  }],
};

function serve(asked: ReadingAskedMarks | "fail" = askedFixture()) {
  const calls: string[] = [];
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    calls.push(`${(init?.method ?? "GET").toUpperCase()} ${url.pathname}`);
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    const gen = { enabled: true, generator: "g" };
    const view = lessonView();
    if (url.pathname === "/api/reading/lessons/1/asked-marks") return asked === "fail" ? json(500, { error: "boom" }) : json(200, asked);
    if (url.pathname === "/api/vocabulary") return json(200, vocab);
    if (url.pathname === "/api/reading/lessons") return json(200, { generation: gen, lessons: [{ lesson: view.lesson, passage_version: 1, paragraphs: view.passage.segments.length, state: view.state }] });
    if (url.pathname === "/api/reading/examples") return json(200, { pack: "p", notice: "n", examples: [] });
    if (url.pathname === "/api/reading/lessons/1") return json(200, { ...view, generation: gen });
    return json(200, {});
  }) as unknown as typeof fetch;
  return calls;
}

async function open(onOpenRecord?: (id: number) => void) {
  render(
    <LocaleProvider>
      <Reading onOpenRecord={onOpenRecord} />
    </LocaleProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: /visite d'entretien/ }));
  return await screen.findByRole("region", { name: "Passage" });
}
const askedToggle = () => screen.getByRole("checkbox", { name: "Mark the structures I asked about" });
const savedToggle = () => screen.getByRole("checkbox", { name: /Mark my saved words/ });
const asked = (root: Element) => [...root.querySelectorAll(".asked-mark")].map((b) => `${b.closest("p")!.id.split("-").pop()}:${b.textContent}`);

describe("Reading: mark the structures I asked about", () => {
  it("is off by default, reads nothing until switched on, and says that other forms are missed", async () => {
    const calls = serve();
    const passage = await open();
    expect((askedToggle() as HTMLInputElement).checked).toBe(false);
    expect(asked(passage)).toEqual([]);
    expect(calls.some((c) => c.includes("asked-marks"))).toBe(false);
    expect(screen.getByText(/Other forms, such as conjugations, plurals or elisions, are missed/)).toBeTruthy();
    fireEvent.click(askedToggle());
    await waitFor(() => expect(asked(passage).length).toBeGreaterThan(0));
    expect(calls.filter((c) => c.includes("asked-marks"))).toEqual(["GET /api/reading/lessons/1/asked-marks"]);
    expect(calls.filter((c) => !c.startsWith("GET"))).toEqual([]);
    fireEvent.click(askedToggle());
    expect(asked(passage)).toEqual([]);
  });

  it("marks nothing inside the evidence until the answers are revealed, and never in the exercise", async () => {
    serve();
    const passage = await open();
    fireEvent.click(askedToggle());
    await waitFor(() => expect(asked(passage)).toEqual(["p1:technicien", "p2:chaudière"]));
    expect(screen.getByText("Until you reveal the answers, nothing is marked inside the cited evidence.")).toBeTruthy();
    const exercise = screen.getByRole("region", { name: /exercise/i });
    expect(exercise.querySelectorAll(".asked-mark")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: /Reveal answers and evidence/ }));
    await waitFor(() => expect(asked(passage)).toEqual(["p1:chaudière", "p1:technicien", "p2:chaudière"]));
    expect(screen.queryByText("Until you reveal the answers, nothing is marked inside the cited evidence.")).toBeNull();
    expect(exercise.querySelectorAll(".asked-mark")).toHaveLength(0);
    // A shown evidence excerpt is one plain highlight: the asked mark inside it stays plain.
    fireEvent.click(screen.getAllByRole("button", { name: /Show in the passage \(p1\)/ })[0]);
    const cited = passage.querySelector(".cited")!;
    expect(cited.querySelector("mark")!.querySelector(".asked-mark")).toBeNull();
    expect(cited.querySelector(".french")!.textContent).toBe(segments[0].text);
  });

  it("opens the question asked then, with a link to its record", async () => {
    serve();
    const onOpen = vi.fn();
    const passage = await open(onOpen);
    fireEvent.click(askedToggle());
    const mark = await within(passage).findByRole("button", { name: "You asked about: chaudière" });
    fireEvent.click(mark);
    expect(mark.getAttribute("aria-expanded")).toBe("true");
    const card = within(passage).getByRole("group", { name: "Your questions about chaudière" });
    expect(card.textContent).toContain("You asked on 2026-12-01:");
    expect(card.textContent).toContain("C'est quoi une chaudière ?");
    expect(card.textContent).toContain("6 more records support this structure.");
    fireEvent.click(within(card).getByRole("button", { name: "Open record #31" }));
    expect(onOpen).toHaveBeenCalledWith(31);
    fireEvent.click(within(card).getByRole("button", { name: "Close" }));
    expect(within(passage).queryByRole("group", { name: /Your questions/ })).toBeNull();
    expect(document.activeElement).toBe(mark);
  });

  it("draws a saved word that was also asked about as one button showing both", async () => {
    serve();
    const passage = await open();
    fireEvent.click(savedToggle());
    fireEvent.click(askedToggle());
    const both = await within(passage).findByRole("button", { name: "Saved word you also asked about: chaudière" });
    expect(both.className).toBe("saved-mark asked-mark");
    const p2 = passage.querySelector("[id$='-p2']")!;
    expect([...p2.querySelectorAll(".saved-mark, .asked-mark")].map((b) => b.textContent)).toEqual(["chaudière"]);
    fireEvent.click(both);
    const card = within(passage).getByRole("group", { name: "Saved word chaudière" });
    expect(card.textContent).toContain("boiler meaning");
    expect(card.textContent).toContain("C'est quoi une chaudière ?");
    // Turning the asked marks off leaves the saved word drawn alone, and closes the card.
    fireEvent.click(askedToggle());
    expect(within(passage).queryByRole("group", { name: /Saved word/ })).toBeNull();
    expect([...p2.querySelectorAll("button.saved-mark, button.asked-mark")].map((b) => b.className)).toEqual(["saved-mark"]);
  });

  it("keeps the passage readable and offers retry when the marks cannot be read", async () => {
    serve("fail");
    const passage = await open();
    fireEvent.click(askedToggle());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not read the structures you asked about");
    expect(passage.textContent).toContain(segments[0].text);
    expect(asked(passage)).toEqual([]);
  });

  it("marks nothing when the answer is for another passage version", async () => {
    serve(askedFixture(2));
    const passage = await open();
    fireEvent.click(askedToggle());
    await screen.findByText("None of the structures you asked about appears in this passage.");
    expect(asked(passage)).toEqual([]);
  });

  // Review of flh-marks2: `all: unset` on an asked-only mark (higher specificity) used
  // to wipe the dashed underline set by the lower-specificity `.asked-mark` rule, so
  // an asked-only mark showed no extent. The rule that unsets must set it again.
  it("keeps the dashed underline on a mark that is only an asked structure", () => {
    const css = readFileSync("src/styles.css", "utf8");
    const rule = css.match(/\.reading-paragraph \.asked-mark:not\(\.saved-mark\)\s*\{([^}]*)\}/);
    expect(rule).not.toBeNull();
    const body = rule![1];
    expect(body).toMatch(/all:\s*unset/);
    expect(body.slice(body.search(/all:\s*unset/))).toMatch(/border-bottom:\s*2px dashed/);
  });

  // Review of flh-marks2: the date shown is the learner's local day, as Prior
  // questions shows it, not the UTC day cut from the timestamp.
  it("shows the local day the question was asked", async () => {
    const late = "2026-12-02T03:30:00Z";
    const fixture = askedFixture();
    fixture.concepts[1].questions = [{ ...question(32, "technicien ou technicienne ?"), created_at: late }];
    serve(fixture);
    const passage = await open();
    fireEvent.click(askedToggle());
    fireEvent.click(await within(passage).findByRole("button", { name: "You asked about: technicien" }));
    const d = new Date(late);
    const local = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    expect(within(passage).getByRole("group", { name: "Your questions about technicien" }).textContent).toContain(`You asked on ${local}:`);
  });
});
