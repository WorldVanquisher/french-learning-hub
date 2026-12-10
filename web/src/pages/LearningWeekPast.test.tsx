// Earlier weeks on "This week": the same read with weeks_ago, one week at a
// time; the current week is asked for without the parameter, "Next week" stops
// there and "Previous week" stops at 52.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getLearningWeek } from "../api/client";
import { LocaleProvider } from "../i18n";
import type { LearningWeek as Week } from "../types/reviewToday";
import { LearningWeek } from "./LearningWeek";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const base = `/api/learning-week?zone=${encodeURIComponent(zone)}`;

// A week whose production count says which one it is.
const week = (ago: number): Week => {
  const end = Date.UTC(2026, 10, 19) - ago * 7 * 86_400_000;
  const days = [6, 5, 4, 3, 2, 1, 0].map((d) => new Date(end - d * 86_400_000).toISOString().slice(0, 10));
  return {
    schema_version: "learning_week_v1",
    generated_at: "t",
    zone,
    from: days[0],
    to: days[6],
    days: days.map((day) => ({ day, production: 0, reviewed: 0, own_corrections: 0, provider_feedback: 0 })),
    totals: { production: 100 + ago, reviewed: 0, own_corrections: 0, provider_feedback: 0, distinct_exercises: 1, active_days: 1, duplicates_ignored: 0 },
    sparse: true,
    min_for_shares: 20,
    production_share: null,
    corrections: [],
    sources: { speaking: true, writing: true, notebook: true },
  };
};

function serve(answer: (ago: number) => Response | Promise<Response> = (ago) => ok(week(ago))) {
  const calls: string[] = [];
  globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input), "http://localhost");
    calls.push(url.pathname + url.search);
    return answer(Number(url.searchParams.get("weeks_ago") ?? 0));
  }) as unknown as typeof fetch;
  return calls;
}
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const renderWeek = () =>
  render(
    <LocaleProvider>
      <LearningWeek onOpenSource={vi.fn()} />
    </LocaleProvider>,
  );
const button = (name: string) => screen.getByRole("button", { name });
const totals = () => document.querySelector('[data-week="totals"]')?.textContent ?? "";
// A paging button at its end stays focusable (no disabled attribute, so a
// keyboard user keeps their place), says it is off, and ignores clicks.
function expectOff(name: string, calls: string[]) {
  const el = button(name);
  expect(el).toHaveAttribute("aria-disabled", "true");
  expect(el).not.toHaveAttribute("disabled");
  el.focus();
  const before = calls.length;
  const shown = totals();
  fireEvent.click(el);
  expect(calls).toHaveLength(before);
  expect(totals()).toBe(shown);
  expect(el).toHaveFocus();
}
function expectOn(name: string) {
  expect(button(name)).toBeEnabled();
  expect(button(name)).not.toHaveAttribute("aria-disabled", "true");
}

describe("Earlier weeks", () => {
  it("steps back and forth one week at a time and stops at the current week", async () => {
    const calls = serve();
    renderWeek();
    await screen.findByRole("region", { name: "This week" });
    expect(calls).toEqual([base]);
    await waitFor(() => expect(totals()).toContain("production practice 100"));
    expectOff("Next week", calls);
    expectOn("Previous week");

    fireEvent.click(button("Previous week"));
    await waitFor(() => expect(totals()).toContain("production practice 101"));
    expect(calls.at(-1)).toBe(`${base}&weeks_ago=1`);
    const past = screen.getByRole("region", { name: "An earlier week" });
    expect(within(past).getByRole("heading", { level: 3 }).textContent).toMatch(/^Earlier week: .*Nov 6.* to .*Nov 12/);
    expect(totals()).toMatch(/^That week: /);
    expect(past).toHaveTextContent("No corrections of your own in that week.");
    expect(past).toHaveTextContent("marked again since");
    expect(past.textContent).not.toMatch(/this week/i);

    fireEvent.click(button("Previous week"));
    await waitFor(() => expect(totals()).toContain("production practice 102"));
    expect(calls.at(-1)).toBe(`${base}&weeks_ago=2`);
    fireEvent.click(button("Next week"));
    await waitFor(() => expect(totals()).toContain("production practice 101"));
    button("Next week").focus();
    fireEvent.click(button("Next week"));
    await waitFor(() => expect(totals()).toContain("production practice 100"));
    expect(calls.at(-1)).toBe(base);
    // Reaching the end by keyboard leaves the focus on the button just used.
    expect(button("Next week")).toHaveFocus();
    expectOff("Next week", calls);
    expect(screen.getByRole("region", { name: "This week" })).not.toHaveTextContent("marked again since");
    expect(calls).toHaveLength(5);
  });

  it("stops 52 weeks back", async () => {
    const calls = serve();
    renderWeek();
    await screen.findByRole("region", { name: "This week" });
    // One role query for the whole loop: the button stays mounted while it is
    // clicked, which the per-click presence check confirms.
    const previous = button("Previous week");
    for (let i = 0; i < 52; i++) {
      expect(previous).toBeInTheDocument();
      fireEvent.click(previous);
    }
    await waitFor(() => expect(totals()).toContain("production practice 152"));
    expect(calls.at(-1)).toBe(`${base}&weeks_ago=52`);
    expectOff("Previous week", calls);
    expect(calls).toHaveLength(53);
    expectOn("Next week");
  });

  it("never shows one week's counts for another: late answers are dropped and a failure keeps the way back", async () => {
    let release: (r: Response) => void = () => undefined;
    serve((ago) => {
      if (ago === 1) return new Promise<Response>((resolve) => (release = resolve));
      if (ago === 2) return new Response(JSON.stringify({ error: "could not read the learning week" }), { status: 500 });
      return ok(week(ago));
    });
    renderWeek();
    await screen.findByRole("region", { name: "This week" });
    fireEvent.click(button("Previous week"));
    // While week 1 loads, the page says so and keeps the buttons.
    expect(screen.getByText("Loading that week…")).toBeInTheDocument();
    expect(totals()).toBe("");
    fireEvent.click(button("Previous week"));
    await screen.findByText("That week's summary is not available: (500) could not read the learning week");
    release(ok(week(1)));
    await new Promise((r) => setTimeout(r, 0));
    expect(totals()).toBe("");
    // The dropped answer must not push week 2's message back to "loading".
    expect(screen.getByText("That week's summary is not available: (500) could not read the learning week")).toBeInTheDocument();
    fireEvent.click(button("Next week"));
    release(ok(week(1)));
    fireEvent.click(button("Next week"));
    await waitFor(() => expect(totals()).toContain("production practice 100"));
  });

  it("says it in Chinese too", async () => {
    window.localStorage.setItem("flh.ui-locale.v1", "zh-CN");
    serve();
    renderWeek();
    fireEvent.click(await screen.findByRole("button", { name: "上一周" }));
    expect(await screen.findByRole("heading", { name: /^更早的一周：/ })).toBeInTheDocument();
    await screen.findByRole("button", { name: "下一周" });
    expectOn("下一周");
    expect(totals()).toMatch(/^那一周：/);
  });

  it("adds weeks_ago after the existing arguments of getLearningWeek", async () => {
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      urls.push(String(input));
      return ok(week(0));
    }) as unknown as typeof fetch;
    await getLearningWeek("Europe/Paris", fetchImpl);
    await getLearningWeek("Europe/Paris", fetchImpl, 3);
    await getLearningWeek("", fetchImpl, 2);
    await getLearningWeek("", fetchImpl);
    expect(urls).toEqual(["/api/learning-week?zone=Europe%2FParis", "/api/learning-week?zone=Europe%2FParis&weeks_ago=3", "/api/learning-week?weeks_ago=2", "/api/learning-week"]);
  });
});
