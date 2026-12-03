import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QuestionIntake } from "./QuestionIntake";
import { LocaleProvider, LOCALE_STORAGE_KEY } from "../i18n";
import { PRIOR_QUESTION_MAX } from "../api/client";
import type { PriorQuestion, PriorQuestions } from "../types/priorQuestions";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

type Reply = { status?: number; body: unknown };

function backend(answer: (url: string) => Reply | Promise<Reply>) {
  const calls: Array<{ method: string; url: string }> = [];
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const url = String(input);
    calls.push({ method, url });
    const reply = await answer(url);
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  return calls;
}

const record = (over: Partial<PriorQuestion> = {}): PriorQuestion => ({
  entry_id: 7,
  created_at: "2026-11-20T10:00:00Z",
  original_input: "Pourquoi « depuis » avec le présent ?",
  original_context: "Vu dans un message.",
  matched_terms: ["depuis"],
  interpretation: null,
  concepts: [],
  ...over,
});

const interpretation = (resolution: "unreviewed" | "accepted" | "corrected" | "rejected", effective: string | null) => ({
  analysis: {
    id: 3, entry_id: 7, version: 1, category: "grammar", explanation: "generated text", confidence: 0.8,
    uncertainty: "", analyzer: "stub", created_at: "2026-11-20T10:00:01Z",
  },
  effective: {
    analysis_id: 3, entry_id: 7, version: 1, resolution, feedback_id: resolution === "unreviewed" ? null : 9,
    original: { category: "grammar", explanation: "generated text" },
    effective: effective === null ? null : { category: "grammar", explanation: effective },
  },
});

const found = (results: PriorQuestion[], over: Partial<PriorQuestions> = {}): Reply => ({
  body: {
    schema_version: "prior_questions_v1", query: "depuis", terms: ["depuis"], terms_truncated: false,
    limit: 10, total_matches: results.length, truncated: false, results, ...over,
  },
});

const NAME = "Have I asked this before?";
const question = () => screen.getByLabelText("Your question");
const type = (value: string) => fireEvent.change(question(), { target: { value } });
const ask = () => fireEvent.click(screen.getByRole("button", { name: NAME }));

function renderIntake() {
  const onOpenRecord = vi.fn();
  render(<QuestionIntake onSaved={vi.fn()} onOpenRecord={onOpenRecord} />);
  return { onOpenRecord };
}

describe("Have I asked this before?", () => {
  it("looks nothing up while typing, and the click requests only the lookup route", async () => {
    const calls = backend(() => found([]));
    renderIntake();
    const button = screen.getByRole("button", { name: NAME });
    expect(button).toHaveProperty("disabled", true);
    type("  ");
    expect(button).toHaveProperty("disabled", true);
    type("Dépuis quand ?\n&x=1");
    fireEvent.change(screen.getByLabelText("Where it came from (optional)"), { target: { value: "private context" } });
    expect(calls).toEqual([]);
    ask();
    await screen.findByText("No earlier question close to this one was found. Only shared words are compared (Chinese by pairs of adjacent characters), not meaning, so try other wording or a French word.");
    expect(calls).toEqual([{ method: "GET", url: `/api/prior-questions?${new URLSearchParams({ q: "Dépuis quand ?\n&x=1" })}` }]);
    expect(window.localStorage.length).toBe(0);
  });

  it("says when the text has no word to look up", async () => {
    backend(() => found([], { terms: [] }));
    renderIntake();
    type("?!");
    ask();
    await screen.findByText(/no word that can be looked up/);
    expect(screen.queryByText("No earlier question close to this one was found. Only shared words are compared (Chinese by pairs of adjacent characters), not meaning, so try other wording or a French word.")).toBeNull();
  });

  it("shows the original words, the source, the explanation in force and the Concepts", async () => {
    backend(() =>
      found([
        record({
          interpretation: interpretation("corrected", "the person's correction"),
          concepts: [{ concept_id: 4, target: "depuis + présent", pedagogical_intent: "grammar", scope: "", state: "orphaned", unit_id: 11, unit_canonical: "depuis" }],
        }),
        record({ entry_id: 6, original_input: "second", original_context: "", interpretation: interpretation("unreviewed", "generated text") }),
        record({ entry_id: 5, original_input: "third", interpretation: interpretation("rejected", null) }),
        record({ entry_id: 4, original_input: "fourth", interpretation: interpretation("accepted", "generated text") }),
        record({ entry_id: 3, original_input: "fifth" }),
      ], { total_matches: 12, truncated: true }),
    );
    const { onOpenRecord } = renderIntake();
    type("depuis");
    ask();
    const items = await screen.findAllByRole("article");
    expect(items).toHaveLength(5);
    const first = within(items[0]);
    first.getByText("Pourquoi « depuis » avec le présent ?");
    first.getByText("Vu dans un message.");
    first.getByText(/Record #7/);
    first.getByText("Corrected by a person.");
    first.getByText("the person's correction");
    expect(items[0].textContent).not.toContain("generated text");
    first.getByText(/depuis \+ présent/);
    first.getByText(/orphaned/);
    within(items[1]).getByText("Not reviewed by a person.");
    within(items[1]).getByText("generated text");
    within(items[1]).getByText("Not filed under any Concept.");
    within(items[2]).getByText("A person rejected the explanation, so none is shown.");
    expect(items[2].textContent).not.toContain("generated text");
    within(items[3]).getByText("Accepted by a person.");
    within(items[4]).getByText("This record has not been analyzed, so it has no explanation.");
    screen.getByText("Showing the 5 closest of 12 matching records.");
    fireEvent.click(first.getByRole("button", { name: "Open saved record #7" }));
    expect(onOpenRecord).toHaveBeenCalledWith(7);
  });

  it("announces one status line, not the list of records", async () => {
    let reply: Reply = found([record(), record({ entry_id: 6, original_input: "second" })]);
    backend(() => reply);
    renderIntake();
    type("depuis");
    const live = () => {
      const regions = screen.getByRole("button", { name: NAME }).closest(".prior-questions")!.querySelectorAll("[aria-live]");
      expect(regions).toHaveLength(1);
      expect(regions[0]).toHaveAttribute("aria-live", "polite");
      return regions[0];
    };
    // The region is there before there is anything to announce.
    expect(live().textContent).toBe("");
    ask();
    await screen.findAllByRole("article");
    expect(live().textContent).toBe("Matching records found: 2.");
    expect(live().querySelector("article")).toBeNull();
    reply = found([record()], { total_matches: 12, truncated: true });
    ask();
    await screen.findByText("Showing the 1 closest of 12 matching records.");
    expect(live().textContent).toBe("Showing the 1 closest of 12 matching records.");
    reply = found([]);
    ask();
    await screen.findByText(/No earlier question close/);
    expect(live().textContent).toMatch(/^No earlier question close/);
    reply = { status: 500, body: { error: "boom" } };
    ask();
    await screen.findByText(/Could not look/);
    expect(live().textContent).toMatch(/^Could not look for earlier questions.*boom/);
  });

  it("can look the same text up again once the answer is in", async () => {
    const calls = backend(() => found([]));
    renderIntake();
    type("depuis");
    ask();
    await screen.findByText(/No earlier question close/);
    ask();
    await waitFor(() => expect(calls).toHaveLength(2));
  });

  it("says when a correction changed only the category", async () => {
    backend(() => found([record({ interpretation: interpretation("corrected", "generated text") })]));
    renderIntake();
    type("depuis");
    ask();
    await screen.findByText("Corrected by a person (the explanation itself is unchanged).");
  });

  it("marks the results as belonging to the earlier text once the question changes", async () => {
    backend(() => found([record()]));
    renderIntake();
    type("depuis");
    ask();
    await screen.findByRole("article");
    expect(screen.queryByText(/for the earlier text/)).toBeNull();
    type("pendant");
    screen.getByText(/for the earlier text/);
  });

  it("reports a failed lookup and shows only the latest lookup's answer", async () => {
    let release!: (r: Reply) => void;
    const held = new Promise<Reply>((r) => (release = r));
    const calls = backend((url) => (url.endsWith("q=slow") ? held : url.endsWith("q=bad") ? { status: 500, body: { error: "boom" } } : found([])));
    renderIntake();
    type("slow");
    ask();
    const waiting = screen.getByRole("button", { name: "Looking…" });
    // Not disabled, which would drop the keyboard focus: marked, and a further press does nothing.
    expect(waiting).toHaveProperty("disabled", false);
    expect(waiting).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(waiting);
    fireEvent.click(waiting);
    expect(calls).toHaveLength(1);
    type("bad");
    expect(screen.getByRole("button", { name: NAME })).not.toHaveAttribute("aria-disabled");
    // The earlier lookup is still out; the changed text can be looked up at once.
    ask();
    await screen.findByText(/Could not look for earlier questions.*boom/);
    release(found([record()]));
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByRole("article")).toBeNull();
  });

  it("sends the first part of a very long question and says so", async () => {
    const calls = backend(() => found([]));
    renderIntake();
    type("é".repeat(PRIOR_QUESTION_MAX - 1) + "😀tail");
    ask();
    await screen.findByText(`Only the first ${PRIOR_QUESTION_MAX} characters were looked up.`);
    const sent = new URL(calls[0].url, "http://x").searchParams.get("q")!;
    expect(sent).toBe("é".repeat(PRIOR_QUESTION_MAX - 1) + "😀");
  });

  it("keeps the saved question's draft rules: a save clears the shown results", async () => {
    backend((url) => (url === "/api/captures" ? { status: 201, body: { capture_id: "x", entry_id: 12, analysis_id: null, created: true } } : found([record()])));
    renderIntake();
    type("depuis");
    ask();
    await screen.findByRole("article");
    fireEvent.click(screen.getByRole("button", { name: "Save question" }));
    await waitFor(() => expect(screen.queryByRole("article")).toBeNull());
  });

  it("is in Simplified Chinese when the interface is", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-CN");
    backend(() => found([]));
    render(
      <LocaleProvider>
        <QuestionIntake onSaved={vi.fn()} onOpenRecord={vi.fn()} />
      </LocaleProvider>,
    );
    fireEvent.change(await screen.findByLabelText("您的问题"), { target: { value: "depuis" } });
    fireEvent.click(screen.getByRole("button", { name: "这个我问过吗" }));
    await screen.findByText("没有找到以前相近的问题。这里只比较相同的词（中文按相邻两个字比较），不理解意思；可以换个说法，或改查法语词。");
  });
});
