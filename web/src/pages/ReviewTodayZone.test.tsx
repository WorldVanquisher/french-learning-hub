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
// While gate.hold is set, an answer to Review Today waits for it (a slow first
// request on a phone that has just woken up); it still names what was true
// when the request arrived.
function serve(gate: { hold: Promise<void> | null } = { hold: null }) {
  const reads: string[] = [];
  globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input), "http://localhost");
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    const zone = url.searchParams.get("zone") || "UTC";
    if (url.pathname === "/api/review-today") {
      reads.push(zone);
      const body = { schema_version: "review_today_v1", generated_at: new Date().toISOString(), zone, today: dayIn(zone, new Date()), items: [],
        history: { notebook_items: 0, speaking_exercises: 0, speaking_takes: 0 }, sources: { speaking: true, notebook: true } };
      const hold = gate.hold;
      if (hold) await hold;
      return json(200, body);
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
// Waits until an answer is on screen (the page also listens before that; see
// "before its first answer has landed" below).
const answered = () => waitFor(() => expect(screen.queryByText("Loading what is due…")).toBeNull());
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
    await answered();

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
    await answered();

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

// A phone woken up in another zone can be shown again while the first read is
// still on its way: the page listens from the start, so that return is not
// missed, and it compares with the day and zone that read was sent for, so a
// return in the same zone and day reads nothing more.
describe("Review Today shown again before its first answer has landed", () => {
  it("reads again in the new zone, and the old answer landing late does not replace the new one", async () => {
    vi.stubEnv("TZ", "Asia/Tokyo");
    vi.setSystemTime(new Date("2026-12-31T15:00:00Z")); // 01-01 00:00 Tokyo, 12-31 10:00 Toronto
    let release!: () => void;
    const gate = { hold: new Promise<void>((r) => (release = r)) as Promise<void> | null };
    const reads = serve(gate);
    renderPage();
    await waitFor(() => expect(todayReads(reads)).toEqual(["Asia/Tokyo"]));
    gate.hold = null; // only the first answer is held

    vi.stubEnv("TZ", "America/Toronto");
    await showAgain();
    await waitFor(() => expect(todayReads(reads)).toEqual(["Asia/Tokyo", "America/Toronto"]));
    await answered();
    release(); // the Tokyo answer lands after the Toronto one
    await settle();
    await settle();
    expect(todayReads(reads)).toEqual(["Asia/Tokyo", "America/Toronto"]);
    // The Toronto answer stays: shown again in Toronto reads nothing more.
    await showAgain();
    expect(todayReads(reads)).toEqual(["Asia/Tokyo", "America/Toronto"]);
  });

  it("reads nothing more when shown again in the same zone and day before the answer lands", async () => {
    vi.stubEnv("TZ", "Asia/Tokyo");
    vi.setSystemTime(new Date("2026-12-31T15:00:00Z"));
    let release!: () => void;
    const gate = { hold: new Promise<void>((r) => (release = r)) as Promise<void> | null };
    const reads = serve(gate);
    renderPage();
    await waitFor(() => expect(todayReads(reads)).toEqual(["Asia/Tokyo"]));
    await showAgain();
    await showAgain();
    expect(todayReads(reads)).toEqual(["Asia/Tokyo"]);
    release();
    await answered();
    await showAgain();
    expect(todayReads(reads)).toEqual(["Asia/Tokyo"]);
  });

  it("reads again after midnight even while the first answer is on its way", async () => {
    vi.stubEnv("TZ", "America/Toronto");
    vi.setSystemTime(new Date("2027-01-01T04:59:00Z")); // 12-31 23:59 in Toronto
    let release!: () => void;
    const gate = { hold: new Promise<void>((r) => (release = r)) as Promise<void> | null };
    const reads = serve(gate);
    renderPage();
    await waitFor(() => expect(todayReads(reads)).toEqual(["America/Toronto"]));
    gate.hold = null;
    vi.setSystemTime(new Date("2027-01-01T05:01:00Z")); // 01-01 00:01
    await showAgain();
    await waitFor(() => expect(todayReads(reads)).toEqual(["America/Toronto", "America/Toronto"]));
    release();
    await answered();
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

// A phone waking up often has no network for a moment (Tailscale reconnecting),
// and its first request can be slow. A re-read on coming back must not wipe the
// list that is shown, and one that lands after a Done must not undo it.
describe("Review Today re-read on coming back, when it fails or is slow", () => {
  const item = {
    key: "notebook:entry:41", source: "notebook", reason: "retry_marked", priority: 6, since: "2026-11-18T10:00:00Z", speaking: null,
    notebook: {
      entry_id: 41, capture_id: "listening-7-900-41", saved_at: "2026-11-18T09:00:00Z", skill: "listening",
      source: { type: "listening_item", record_id: 900, item: 2, attempt: "Parce qu'il est moins cher." },
      title: "Inscription au cours de français", prompt: "Pourquoi choisit-elle le cours du soir ?", category: "detail", quote: null,
      reference: "Parce qu'elle travaille la journée.", explanation_en: "e", explanation_zh: "z", hint_en: null, hint_zh: null,
      link: { listening_material_id: 7, listening_exercise_id: 900, listening_transcript_version: 1 },
      record: { original_input: "x", original_context: "y" }, retry: { marked: true, since: "2026-11-18T10:00:00Z" },
      source_status: "resolved", reference_origin: "authored", generator: "authored:flh_listening_script_pack_v1", latest_version: null,
    },
  };
  type State = { marked: boolean; fail: boolean; hold: Promise<void> | null; holdSave?: Promise<void> | null };
  function serveItem(state: State) {
    const reads: string[] = [];
    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
      const zone = url.searchParams.get("zone") || "UTC";
      if (url.pathname === "/api/review-today") {
        reads.push(zone);
        if (state.fail) throw new TypeError("Failed to fetch");
        // The answer is what was true when the request arrived, however late it lands.
        const body = { schema_version: "review_today_v1", generated_at: new Date().toISOString(), zone, today: dayIn(zone, new Date()),
          items: state.marked ? [item] : [], history: { notebook_items: 1, speaking_exercises: 0, speaking_takes: 0 }, sources: { speaking: true, notebook: true } };
        const hold = state.hold;
        if (hold) await hold;
        return json(200, body);
      }
      if (url.pathname === "/api/mistake-notebook/items/41/retry" && init?.method === "PUT") {
        if (state.holdSave) await state.holdSave;
        state.marked = false;
        return json(200, { item: { ...item.notebook, retry: { marked: false, since: null } }, changed: true });
      }
      if (url.pathname === "/api/learning-week") return json(503, { error: "the learning week is not available on this server" });
      return json(404, { error: "not found" });
    }) as unknown as typeof fetch;
    return reads;
  }
  const row = () => document.querySelector('li[data-key="notebook:entry:41"]');

  it("keeps the list shown and says so when the re-read fails", async () => {
    vi.stubEnv("TZ", "America/Toronto");
    vi.setSystemTime(new Date("2027-01-01T04:30:00Z")); // 12-31 23:30 in Toronto
    const state: State = { marked: true, fail: false, hold: null };
    const reads = serveItem(state);
    renderPage();
    await waitFor(() => expect(row()).not.toBeNull());

    vi.setSystemTime(new Date("2027-01-01T05:10:00Z")); // 01-01 00:10
    state.fail = true;
    await showAgain();
    await waitFor(() => expect(todayReads(reads)).toHaveLength(2));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/Could not load Review Today/));
    expect(row()).not.toBeNull();

    // Shown again with the network back: the re-read replaces it, the alert goes.
    state.fail = false;
    await showAgain();
    await waitFor(() => expect(todayReads(reads)).toHaveLength(3));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(row()).not.toBeNull();
  });

  it("a slow re-read that lands after Done does not bring the item back", async () => {
    vi.stubEnv("TZ", "America/Toronto");
    vi.setSystemTime(new Date("2027-01-01T04:30:00Z"));
    const state: State = { marked: true, fail: false, hold: null };
    serveItem(state);
    renderPage();
    await waitFor(() => expect(row()).not.toBeNull());

    let release!: () => void;
    state.hold = new Promise<void>((r) => (release = r));
    vi.setSystemTime(new Date("2027-01-01T05:10:00Z"));
    await showAgain(); // the re-read is now in flight, held
    state.hold = null;
    fireEvent.click(screen.getByRole("button", { name: /^Done/ }));
    await waitFor(() => expect(row()).toBeNull());
    release();
    await settle();
    await settle();
    expect(row()).toBeNull();
  });

  it("does not read again while a save is running; the save's own read names the new day", async () => {
    vi.stubEnv("TZ", "America/Toronto");
    vi.setSystemTime(new Date("2027-01-01T04:30:00Z"));
    let release!: () => void;
    const state: State = { marked: true, fail: false, hold: null, holdSave: new Promise<void>((r) => (release = r)) };
    const reads = serveItem(state);
    renderPage();
    await waitFor(() => expect(row()).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /^Done/ })); // the save is held
    vi.setSystemTime(new Date("2027-01-01T05:10:00Z"));
    await showAgain();
    expect(todayReads(reads)).toHaveLength(1);
    release();
    await waitFor(() => expect(row()).toBeNull());
    expect(todayReads(reads)).toHaveLength(2);
    // That read named 01-01: shown again on 01-01 reads nothing more.
    await showAgain();
    expect(todayReads(reads)).toHaveLength(2);
  });
});
