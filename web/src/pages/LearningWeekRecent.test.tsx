// "Last 8 weeks" under This week: closed until asked for; then weeks_ago 0 to 7
// read one after another in one learner zone, one row of counts each. A week
// that fails says so in its own row; closing, leaving or a newer read stops the
// older one, and its late answer is never written into the table.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as api from "../api/client";
import { LocaleProvider } from "../i18n";
import { SignedOutNotice } from "../signedOut";
import type { LearningWeek as Week } from "../types/reviewToday";
import { LearningWeek } from "./LearningWeek";
import { LearningWeekRecent } from "./LearningWeekRecent";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  window.localStorage.clear();
});

// Seven days ending 7*ago days before 2026-12-03; the counts say which week.
const week = (ago: number, mark = 0): Week => {
  const end = Date.UTC(2026, 11, 3) - ago * 7 * 86_400_000;
  const days = [6, 5, 4, 3, 2, 1, 0].map((d) => new Date(end - d * 86_400_000).toISOString().slice(0, 10));
  return {
    schema_version: "learning_week_v1",
    generated_at: "t",
    zone: "America/Toronto",
    from: days[0],
    to: days[6],
    days: days.map((day) => ({ day, production: 0, reviewed: 0, own_corrections: 0, provider_feedback: 0 })),
    totals: { production: mark + 10 + ago, reviewed: mark + 20 + ago, own_corrections: mark + 30 + ago, provider_feedback: mark + 40 + ago, distinct_exercises: 77, active_days: 6, duplicates_ignored: 5 },
    sparse: false,
    min_for_shares: 20,
    production_share: 63,
    corrections: [],
    sources: { speaking: true, writing: true, notebook: true },
  };
};

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
interface Call {
  url: string;
  method: string;
  ago: number;
  signal: AbortSignal | null | undefined;
}
// A fetch that ignores abort signals, so a late answer really arrives.
function serve(answer: (ago: number, nth: number) => Response | Promise<Response> = (ago) => json(200, week(ago))) {
  const calls: Call[] = [];
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const ago = Number(url.searchParams.get("weeks_ago") ?? 0);
    calls.push({ url: url.pathname + url.search, method: init?.method ?? "GET", ago, signal: init?.signal });
    return answer(ago, calls.length);
  }) as unknown as typeof fetch;
  return calls;
}
// Answers held back until the test releases them.
function held() {
  const waiting: ((r: Response) => void)[] = [];
  return { next: () => new Promise<Response>((resolve) => waiting.push(resolve)), waiting };
}
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));
const ui = (epoch = 0) => (
  <LocaleProvider>
    <LearningWeekRecent epoch={epoch} />
  </LocaleProvider>
);
const toggle = () => screen.getByRole("button", { name: "Last 8 weeks" });
const table = () => screen.getByRole("table", { name: /^Counts for each of the last 8 weeks/ });
const rows = () => within(table()).getAllByRole("row").slice(1);
const cells = (row: HTMLElement) => [...row.querySelectorAll("td")].map((c) => c.textContent);
const header = (row: HTMLElement) => row.querySelector("th")?.textContent ?? "";
const base = () => `/api/learning-week?zone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`;
const allEight = () => [0, 1, 2, 3, 4, 5, 6, 7].map((n) => (n === 0 ? base() : `${base()}&weeks_ago=${n}`));

describe("Last 8 weeks", () => {
  it("is closed and reads nothing until opened; then eight reads in order in one zone, one row each", async () => {
    vi.stubEnv("TZ", "America/Toronto");
    const calls = serve();
    const stored = vi.spyOn(Storage.prototype, "setItem");
    render(ui());
    await settle();
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("table")).toBeNull();
    expect(calls).toHaveLength(0);

    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    await waitFor(() => expect(cells(rows()[7])).toEqual(["17", "27", "37", "47"]));
    expect(base()).toBe("/api/learning-week?zone=America%2FToronto");
    expect(calls.map((c) => c.url)).toEqual(allEight());
    expect(calls.map((c) => c.method)).toEqual(Array(8).fill("GET"));
    expect(rows()).toHaveLength(8);
    expect(within(table()).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Week", "Production practice", "Reviewed", "Your corrections", "Feedback received"]);
    expect(cells(rows()[0])).toEqual(["10", "20", "30", "40"]);
    expect(header(rows()[0])).toBe("Fri, Nov 27 to Thu, Dec 3");
    // The week in which Toronto's clocks went back (2026-11-01) keeps the server's days.
    expect(header(rows()[4])).toBe("Fri, Oct 30 to Thu, Nov 5");
    expect(header(rows()[7])).toBe("Fri, Oct 9 to Thu, Oct 15");
    // Counts only: no share, no score, none of the other totals.
    const region = screen.getByRole("region", { name: /^Counts for each of the last 8 weeks/ });
    expect(region).toHaveClass("week-table-scroll");
    expect(region).toHaveAttribute("tabindex", "0");
    expect(table()).toHaveClass("week-table");
    // Every row is its four counts and nothing else (the fake's share is 63, its
    // distinct exercises 77): [10, 20, 30, 40] for this week, one more per week back.
    expect(rows().map(cells)).toEqual([0, 1, 2, 3, 4, 5, 6, 7].map((n) => [10, 20, 30, 40].map((v) => String(v + n))));
    expect(table().textContent).not.toContain("%");
    expect(stored).not.toHaveBeenCalled();
  });

  it("reads one week at a time", async () => {
    const wait = held();
    const calls = serve(() => wait.next());
    render(ui());
    fireEvent.click(toggle());
    await settle();
    expect(calls).toHaveLength(1);
    expect(rows().map(header).slice(0, 3)).toEqual(["This week", "1 week ago", "2 weeks ago"]);
    expect(cells(rows()[0])).toEqual(["Loading…"]);
    wait.waiting[0](json(200, week(0)));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(cells(rows()[0])).toEqual(["10", "20", "30", "40"]);
    expect(cells(rows()[1])).toEqual(["Loading…"]);
  });

  it("keeps a failed week to its own row and shows an empty week as zeros", async () => {
    const empty = { ...week(5), totals: { production: 0, reviewed: 0, own_corrections: 0, provider_feedback: 0, distinct_exercises: 0, active_days: 0, duplicates_ignored: 0 } };
    const calls = serve((ago) => {
      if (ago === 2) return json(500, { error: "could not read the learning week" });
      if (ago === 3) return Promise.reject(new TypeError("offline"));
      return json(200, ago === 5 ? empty : week(ago));
    });
    render(ui());
    fireEvent.click(toggle());
    await waitFor(() => expect(cells(rows()[7])).toEqual(["17", "27", "37", "47"]));
    expect(calls).toHaveLength(8);
    expect(header(rows()[2])).toBe("2 weeks ago");
    expect(cells(rows()[2])).toEqual(["Not available: (500) could not read the learning week"]);
    expect(cells(rows()[3])[0]).toMatch(/^Not available: /);
    expect(cells(rows()[1])).toEqual(["11", "21", "31", "41"]);
    expect(cells(rows()[4])).toEqual(["14", "24", "34", "44"]);
    expect(cells(rows()[5])).toEqual(["0", "0", "0", "0"]);
  });

  it("stops reading when closed: the signal is aborted and no further week is asked for", async () => {
    const wait = held();
    const calls = serve(() => wait.next());
    render(ui());
    fireEvent.click(toggle());
    await settle();
    expect(calls[0].signal?.aborted).toBe(false);
    fireEvent.click(toggle());
    expect(screen.queryByRole("table")).toBeNull();
    expect(calls[0].signal?.aborted).toBe(true);
    wait.waiting[0](json(200, week(0)));
    await settle();
    expect(calls).toHaveLength(1);
  });

  // OS-007: a browser rejects an aborted read (AbortError). Closing the table
  // while a week loads must not leave a "No connection" notice behind.
  it("closing while a week loads leaves no No connection notice", async () => {
    globalThis.fetch = vi.fn(
      (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))),
    ) as unknown as typeof fetch;
    render(
      <LocaleProvider>
        <SignedOutNotice />
        <LearningWeekRecent epoch={0} />
      </LocaleProvider>,
    );
    fireEvent.click(toggle());
    await settle();
    fireEvent.click(toggle());
    await settle();
    const lost = screen.queryByText(/^No connection:/);
    // The connection state lives for the module: end with an answered read either way.
    await act(async () => void (await api.listLearningRecords({}, (async () => json(200, { records: [], next_before_entry_id: null })) as unknown as typeof fetch)));
    expect(lost).toBeNull();
  });

  it("stops reading when the page is left", async () => {
    const wait = held();
    const calls = serve(() => wait.next());
    const view = render(ui());
    fireEvent.click(toggle());
    await settle();
    view.unmount();
    expect(calls[0].signal?.aborted).toBe(true);
    wait.waiting[0](json(200, week(0)));
    await settle();
    expect(calls).toHaveLength(1);
  });

  it("reads again after a change, and never writes the older read's late answer into the table", async () => {
    const wait = held();
    const calls = serve(() => wait.next());
    const view = render(ui(0));
    fireEvent.click(toggle());
    await settle();
    view.rerender(ui(1));
    await settle();
    expect(calls).toHaveLength(2);
    expect(calls[0].signal?.aborted).toBe(true);
    expect(calls[1].signal?.aborted).toBe(false);
    wait.waiting[0](json(200, week(0, 500)));
    await settle();
    expect(cells(rows()[0])).toEqual(["Loading…"]);
    expect(calls).toHaveLength(2);
    wait.waiting[1](json(200, week(0)));
    await waitFor(() => expect(cells(rows()[0])).toEqual(["10", "20", "30", "40"]));
    expect(calls.map((c) => c.ago)).toEqual([0, 0, 1]);
  });

  it("sits under This week and is not read again when paging through weeks", async () => {
    const calls = serve();
    render(
      <LocaleProvider>
        <LearningWeek onOpenSource={vi.fn()} />
      </LocaleProvider>,
    );
    const section = await screen.findByRole("region", { name: "This week" });
    expect(calls).toHaveLength(1);
    fireEvent.click(within(section).getByRole("button", { name: "Last 8 weeks" }));
    await waitFor(() => expect(cells(rows()[7])).toEqual(["17", "27", "37", "47"]));
    expect(calls).toHaveLength(9);
    fireEvent.click(screen.getByRole("button", { name: "Previous week" }));
    await settle();
    expect(calls).toHaveLength(10);
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(cells(rows()[7])).toEqual(["17", "27", "37", "47"]);
  });

  it("names the zone the server used when the browser cannot tell its own", async () => {
    vi.spyOn(api, "learnerZone").mockReturnValue("");
    serve((ago) => json(200, { ...week(ago), zone: "UTC" }));
    render(ui());
    fireEvent.click(toggle());
    expect(await screen.findByRole("table", { name: "Counts for each of the last 8 weeks in UTC" })).toBeInTheDocument();
  });

  it("says it in Chinese too", async () => {
    window.localStorage.setItem("flh.ui-locale.v1", "zh-CN");
    serve((ago) => (ago === 1 ? json(500, { error: "x" }) : json(200, week(ago))));
    render(ui());
    fireEvent.click(screen.getByRole("button", { name: "最近 8 周" }));
    const t = await screen.findByRole("table", { name: /最近 8 周/ });
    await waitFor(() => expect(within(t).getAllByRole("row")[2]).toHaveTextContent("1 周前读取失败：(500) x"));
    expect(within(t).getAllByRole("columnheader")[0]).toHaveTextContent("周");
  });
});
