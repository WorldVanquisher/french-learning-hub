// Review Today across midnight and zone changes (docs/TIMEZONE.md, T1 and T2).
// A tab left open overnight, or on a device whose zone has just changed (a
// laptop moved from Tokyo to Toronto), keeps the day it was read for. When the
// tab is shown again and the browser's day or zone is no longer the one the
// server answered for, the page reads again; otherwise it reads nothing more.
// "Last 8 weeks" reads each round in the zone of that moment. The clock and
// the zone are fixed (TZ and a faked Date only); synthetic data only.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "../i18n";
import { LearningWeekRecent } from "./LearningWeekRecent";
import { ReviewToday } from "./ReviewToday";

beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  window.localStorage.clear();
});

// The browser's calendar day in zone, as the server names it (YYYY-MM-DD).
const dayIn = (zone: string, at: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);

// Like the backend: today and zone are those of the ?zone= sent (UTC without one).
function serve() {
  const reads: string[] = [];
  globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input), "http://localhost");
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    const zone = url.searchParams.get("zone") || "UTC";
    if (url.pathname === "/api/review-today") {
      reads.push(zone);
      return json(200, { schema_version: "review_today_v1", generated_at: new Date().toISOString(), zone, today: dayIn(zone, new Date()), items: [],
        history: { notebook_items: 0, speaking_exercises: 0, speaking_takes: 0 }, sources: { speaking: true, notebook: true } });
    }
    if (url.pathname === "/api/learning-week") {
      reads.push(`week ${zone} ${url.searchParams.get("weeks_ago") ?? 0}`);
      return json(503, { error: "the learning week is not available on this server" });
    }
    return json(404, { error: "not found" });
  }) as unknown as typeof fetch;
  return reads;
}
const todayReads = (reads: string[]) => reads.filter((r) => !r.startsWith("week "));

const renderPage = () =>
  render(
    <LocaleProvider>
      <ReviewToday onOpenSpeaking={vi.fn()} onOpenSource={vi.fn()} onShow={vi.fn()} />
    </LocaleProvider>,
  );
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));
// The tab is hidden (phone locked, laptop asleep), then shown again.
const showAgain = async () => {
  for (const state of ["hidden", "visible"]) {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue(state as DocumentVisibilityState);
    fireEvent(document, new Event("visibilitychange"));
  }
  await settle();
};

describe("Review Today across days and zones", () => {
  it("reads again when shown after the learner's midnight, and not before it", async () => {
    vi.stubEnv("TZ", "America/Toronto");
    vi.setSystemTime(new Date("2027-01-01T04:30:00Z")); // 2026-12-31 23:30 in Toronto
    const reads = serve();
    renderPage();
    await waitFor(() => expect(todayReads(reads)).toEqual(["America/Toronto"]));

    vi.setSystemTime(new Date("2027-01-01T04:50:00Z")); // 23:50, still 12-31
    await showAgain();
    expect(todayReads(reads)).toEqual(["America/Toronto"]);

    vi.setSystemTime(new Date("2027-01-01T05:10:00Z")); // 00:10 on 01-01
    await showAgain();
    await waitFor(() => expect(todayReads(reads)).toEqual(["America/Toronto", "America/Toronto"]));
    // The week under it is read again with the page (its epoch).
    await waitFor(() => expect(reads.filter((r) => r === "week America/Toronto 0")).toHaveLength(2));
  });

  it("reads again in the new zone when the device's zone has changed (Tokyo to Toronto)", async () => {
    vi.stubEnv("TZ", "Asia/Tokyo");
    vi.setSystemTime(new Date("2026-12-31T15:00:00Z")); // 01-01 00:00 Tokyo, 12-31 10:00 Toronto
    const reads = serve();
    renderPage();
    await waitFor(() => expect(todayReads(reads)).toEqual(["Asia/Tokyo"]));

    vi.stubEnv("TZ", "America/Toronto");
    await showAgain();
    await waitFor(() => expect(todayReads(reads)).toEqual(["Asia/Tokyo", "America/Toronto"]));
    // Shown again in the same zone and day: nothing more is read.
    await showAgain();
    expect(todayReads(reads)).toEqual(["Asia/Tokyo", "America/Toronto"]);
    // Another zone on the same calendar day still reads again: each item's day is named in the zone sent.
    vi.stubEnv("TZ", "America/Vancouver"); // 12-31 07:00 there
    await showAgain();
    await waitFor(() => expect(todayReads(reads)).toEqual(["Asia/Tokyo", "America/Toronto", "America/Vancouver"]));
  });
});

describe("Last 8 weeks across a zone change", () => {
  it("reads each round in the zone of that moment, all eight weeks of a round in one zone", async () => {
    vi.stubEnv("TZ", "Asia/Tokyo");
    const reads = serve();
    const ui = (epoch: number) => (
      <LocaleProvider>
        <LearningWeekRecent epoch={epoch} />
      </LocaleProvider>
    );
    const view = render(ui(0));
    fireEvent.click(screen.getByRole("button", { name: /Last 8 weeks/ }));
    await waitFor(() => expect(reads).toHaveLength(8));
    expect(new Set(reads.map((r) => r.split(" ")[1]))).toEqual(new Set(["Asia/Tokyo"]));

    vi.stubEnv("TZ", "America/Toronto");
    view.rerender(ui(1));
    await waitFor(() => expect(reads).toHaveLength(16));
    expect(new Set(reads.slice(8).map((r) => r.split(" ")[1]))).toEqual(new Set(["America/Toronto"]));
  });
});
