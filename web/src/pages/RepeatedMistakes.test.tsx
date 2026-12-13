// "Repeated mistakes" under This week: closed until asked for; each category row
// opens to the stored items with the exact words and a link back to the take
// or draft. Counts only (no percentage, no mastery wording), and sources that
// could not be read are said apart.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "../i18n";
import type { RepeatedMistakes as Data } from "../types/reviewToday";
import { RepeatedMistakes } from "./RepeatedMistakes";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

const data = (over: Partial<Data> = {}): Data => ({
  schema_version: "repeated_mistakes_v1",
  generated_at: "t",
  zone: "UTC",
  from: "2026-10-23",
  to: "2026-11-19",
  week_from: "2026-11-13",
  weeks: 4,
  min_times: 2,
  min_for_pattern: 5,
  max_items: 10,
  rows: [
    {
      category: "grammar",
      total: 4,
      this_week: 3,
      per_week: [1, 0, 0, 3],
      confirmed: 2,
      model_only: 2,
      more: 1,
      items: [
        { skill: "speaking", title: "Invitation", quote: "je veux que tu viens", suggestion: "que tu viennes", feedback_id: 200, item: 1, version: 2, day: "2026-11-19", at: "t", generator: "g", confirmed: true, exercise_id: 1, take_id: 1, take_number: 1, transcript_id: 6 },
        { skill: "writing", title: "Lettre", quote: "je suis allé", suggestion: "", feedback_id: 102, item: 2, version: 2, day: "2026-11-15", at: "t", generator: "g", confirmed: false, task_id: 1, draft_id: 11 },
      ],
    },
  ],
  categorised: 8,
  unlisted_categories: 1,
  duplicates_ignored: 1,
  too_few: false,
  uncategorised: 2,
  unreadable: 0,
  sources: { speaking: true, writing: true, notebook: true },
  ...over,
});

function serve(body: Data | number) {
  const urls: string[] = [];
  globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
    urls.push(String(input));
    return typeof body === "number"
      ? new Response(JSON.stringify({ error: "nope" }), { status: body, headers: { "Content-Type": "application/json" } })
      : new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  return urls;
}
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));
const show = (weeksAgo = 0, onOpen = vi.fn()) =>
  render(
    <LocaleProvider>
      <RepeatedMistakes weeksAgo={weeksAgo} onOpenSource={onOpen} />
    </LocaleProvider>,
  );

describe("RepeatedMistakes", () => {
  it("reads nothing until opened, then lists the category with its counts", async () => {
    const urls = serve(data());
    show();
    await settle();
    expect(urls).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Repeated mistakes" }));
    await settle();
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("/learning-week/repeated-mistakes");
    const row = screen.getByRole("button", { name: /^Grammar: 4 times in 4 weeks, 3 of them this week \(2 saved by you, 2 only suggested by the provider\)/ });
    expect(screen.getByText(/Per week, oldest first: 1 · 0 · 0 · 3/)).toBeTruthy();
    expect(screen.getByText("1 other category appeared in these weeks but not this week.")).toBeTruthy();
    expect(screen.getByText(/2 Listening or Reading notebook items have no correction category/)).toBeTruthy();
    // No percentage, score or mastery wording anywhere.
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/%|mastery|score:|weak/i);
    expect(row.getAttribute("aria-expanded")).toBe("false");
  });

  it("opens a row to the exact words and links back to the take and the draft", async () => {
    serve(data());
    const onOpen = vi.fn();
    show(0, onOpen);
    fireEvent.click(screen.getByRole("button", { name: "Repeated mistakes" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /^Grammar: 4 times/ }));
    const list = screen.getByRole("list", { name: "Grammar" });
    const items = within(list).getAllByRole("listitem");
    expect(items[0].textContent).toContain("je veux que tu viens");
    expect(items[0].textContent).toContain("Saved by you");
    expect(items[1].textContent).toContain("je suis allé");
    expect(items[1].textContent).toContain("Provider's suggestion only");
    expect(items[2].textContent).toBe("1 more item of this category is not listed.");
    fireEvent.click(within(items[0]).getByRole("button", { name: "Open take 1, version 2" }));
    expect(onOpen).toHaveBeenLastCalledWith({ skill: "speaking", exerciseId: 1, takeId: 1, transcriptVersion: 2 });
    fireEvent.click(within(items[1]).getByRole("button", { name: "Open draft 2" }));
    expect(onOpen).toHaveBeenLastCalledWith({ skill: "writing", taskId: 1, draftVersion: 2 });
  });

  it("says when there is too little to see a pattern, and which sources it could not read", async () => {
    serve(data({ rows: [], categorised: 3, too_few: true, unreadable: 1, sources: { speaking: false, writing: true, notebook: false } }));
    show(2);
    fireEvent.click(screen.getByRole("button", { name: "Repeated mistakes" }));
    await settle();
    expect(screen.getByText(/Too few corrections in these 4 weeks \(3, fewer than 5\) to see a pattern/)).toBeTruthy();
    expect(screen.getByText("No category came back this week.")).toBeTruthy();
    expect(screen.getByText("Speaking records cannot be read here, so Speaking feedback is not counted.")).toBeTruthy();
    expect(screen.getByText(/The Mistake Notebook cannot be read here/)).toBeTruthy();
    expect(screen.getByText("1 completed feedback report could not be read and is not counted.")).toBeTruthy();
  });

  it("shows an unavailable server as a message, not an empty list", async () => {
    serve(503);
    show();
    fireEvent.click(screen.getByRole("button", { name: "Repeated mistakes" }));
    await settle();
    expect(screen.getByRole("status").textContent).toMatch(/^Repeated mistakes are not available: \(503\)/);
  });
});
