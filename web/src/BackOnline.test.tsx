import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { noteAccess, noteConnection } from "./api/access";
import { deferredSection } from "./deferredSection";
import { LocaleProvider } from "./i18n";
import { PageNotice } from "./pageNotice";

// LF-002: back online, the "No connection" notice checks by itself, once: the
// browser's `online` event, or the tab shown again, runs the same check as its
// "Check connection" button (one GET /readyz, nothing resent). A success clears
// the notice, and a section whose file had not arrived asks for it once more;
// a failure leaves the notice; a check already running is never doubled.

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  noteConnection("ok");
  noteAccess(200, "GET");
});

const Body = ({ label }: { label: string }) => <p>Section body {label}</p>;

type Call = { method: string; path: string };

// offline: every request fails with no answer. online: every request answers
// 404 (sign-in off), which is an answer: the connection is back.
function network() {
  const calls: Call[] = [];
  let online = false;
  let hold: Promise<void> | null = null;
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ method: (init?.method ?? "GET").toUpperCase(), path: new URL(String(input), "http://localhost").pathname });
    if (hold) await hold;
    if (!online) throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify({ error: "not found" }), { status: 404, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  return {
    calls,
    readyz: () => calls.filter((c) => c.path === "/api/readyz"),
    setOnline: (v: boolean) => (online = v),
    // Requests wait until the returned function is called.
    holdRequests: () => {
      let release: () => void = () => {};
      hold = new Promise<void>((r) => (release = r));
      return () => {
        hold = null;
        release();
      };
    },
  };
}

function missingFile(times: number) {
  let calls = 0;
  return vi.fn(async () => {
    calls += 1;
    if (calls <= times) throw new TypeError("Failed to fetch dynamically imported module");
    return Body;
  });
}

async function offlinePage(load: ReturnType<typeof missingFile>) {
  const Section = deferredSection(load);
  render(
    <LocaleProvider>
      <PageNotice newer={false} />
      <Section label="reading" />
    </LocaleProvider>,
  );
  expect(await screen.findByText(/No connection/)).toBeInTheDocument();
  expect(load).toHaveBeenCalledTimes(1);
}

const goOnline = () => act(async () => void window.dispatchEvent(new Event("online")));

describe("back online: the connection is checked by itself (LF-002)", () => {
  it("the online event runs one check; on success the notice goes and the missing page loads once", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const net = network();
    const load = missingFile(1);
    await offlinePage(load);
    const before = net.calls.length;
    net.setOnline(true);
    await goOnline();
    expect(await screen.findByText("Section body reading")).toBeInTheDocument();
    expect(screen.queryByText(/No connection/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(net.readyz()).toHaveLength(1);
    expect(load).toHaveBeenCalledTimes(2);
    // Only reads: nothing was resent.
    expect(net.calls.slice(before).every((c) => c.method === "GET")).toBe(true);
  });

  it("the tab shown again runs the same check", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const net = network();
    const load = missingFile(1);
    await offlinePage(load);
    net.setOnline(true);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    expect(await screen.findByText("Section body reading")).toBeInTheDocument();
    expect(net.readyz()).toHaveLength(1);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("a failed check leaves the notice, and the page does not ask for its file again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const net = network();
    const load = missingFile(1);
    await offlinePage(load);
    await goOnline(); // the browser says online, but the server does not answer
    expect(net.readyz()).toHaveLength(1);
    expect(screen.getByText(/No connection/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Check connection" })).toBeEnabled();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("while a check runs, another online event or the button starts no second one", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const net = network();
    const load = missingFile(1);
    await offlinePage(load);
    net.setOnline(true);
    const release = net.holdRequests();
    await goOnline();
    await goOnline();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    const button = screen.getByRole("button", { name: "Checking…" });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(net.readyz()).toHaveLength(1);
    await act(async () => release());
    expect(await screen.findByText("Section body reading")).toBeInTheDocument();
    expect(net.readyz()).toHaveLength(1);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("the tab being hidden runs no check", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const net = network();
    const load = missingFile(1);
    await offlinePage(load);
    net.setOnline(true);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    expect(net.readyz()).toHaveLength(0);
    expect(screen.getByText(/No connection/)).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("the page asks for its file once per return, never in a loop", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const net = network();
    const load = missingFile(99);
    await offlinePage(load);
    net.setOnline(true);
    await goOnline();
    await act(async () => undefined);
    expect(screen.queryByText(/No connection/)).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
    await goOnline(); // no notice now: nothing checks, nothing loads
    await act(async () => undefined);
    expect(load).toHaveBeenCalledTimes(2);
    expect(net.readyz()).toHaveLength(1);
  });
});
