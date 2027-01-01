import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deferredSection, prefetchWhenIdle } from "./deferredSection";
import { noteAccess, noteConnection } from "./api/access";
import { LocaleProvider, loadCatalog } from "./i18n";
import { PageNotice } from "./pageNotice";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function controllable() {
  let resolve: (c: (p: { label: string }) => JSX.Element) => void = () => {};
  let reject: (e: unknown) => void = () => {};
  const load = vi.fn(
    () =>
      new Promise<(p: { label: string }) => JSX.Element>((res, rej) => {
        resolve = res;
        reject = rej;
      }),
  );
  return { load, resolve: (c: (p: { label: string }) => JSX.Element) => resolve(c), reject: (e: unknown) => reject(e) };
}

const Body = ({ label }: { label: string }) => <p>Section body {label}</p>;

describe("deferredSection", () => {
  it("shows the loading line until the section's file arrives, then the section with its props", async () => {
    const c = controllable();
    const Section = deferredSection(c.load);
    render(
      <LocaleProvider>
        <Section label="one" />
      </LocaleProvider>,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Loading this section…");
    c.resolve(Body);
    expect(await screen.findByText("Section body one")).toBeInTheDocument();
    expect(c.load).toHaveBeenCalledTimes(1);
  });

  it("renders a prefetched section at once, without a loading line", async () => {
    const c = controllable();
    const Section = deferredSection(c.load);
    const done = Section.preload();
    c.resolve(Body);
    await done;
    render(
      <LocaleProvider>
        <Section label="two" />
      </LocaleProvider>,
    );
    expect(screen.getByText("Section body two")).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(c.load).toHaveBeenCalledTimes(1);
  });

  it("keeps the section's state when its file arrives while it is shown", async () => {
    const c = controllable();
    const Section = deferredSection(c.load);
    function Counter({ label }: { label: string }) {
      const [n, setN] = useState(0);
      return (
        <button type="button" onClick={() => setN(n + 1)}>
          {label} {n}
        </button>
      );
    }
    const { rerender } = render(
      <LocaleProvider>
        <Section label="count" />
      </LocaleProvider>,
    );
    c.resolve(Counter);
    fireEvent.click(await screen.findByRole("button", { name: "count 0" }));
    rerender(
      <LocaleProvider>
        <Section label="count" />
      </LocaleProvider>,
    );
    expect(screen.getByRole("button", { name: "count 1" })).toBeInTheDocument();
  });

  it("a failed prefetch is quiet, and the section's own load asks again", async () => {
    const c = controllable();
    const Section = deferredSection(c.load);
    const done = Section.preload();
    c.reject(new TypeError("Failed to fetch dynamically imported module"));
    await expect(done).resolves.toBeUndefined();
    render(
      <LocaleProvider>
        <Section label="three" />
      </LocaleProvider>,
    );
    expect(c.load).toHaveBeenCalledTimes(2);
    await act(async () => c.resolve(Body));
    expect(await screen.findByText("Section body three")).toBeInTheDocument();
  });

  it("says what to do when the section's file cannot be loaded", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    serveSession(404);
    const c = controllable();
    const Section = deferredSection(c.load);
    render(
      <LocaleProvider>
        <Section label="four" />
      </LocaleProvider>,
    );
    await act(async () => c.reject(new TypeError("Failed to fetch dynamically imported module")));
    expect(await screen.findByRole("alert")).toHaveTextContent("This page did not load");
  });
});

// DF-005: a section whose file fails to load (no network after the first screen,
// FLH restarted, or an old file name after an upgrade) says so in words with one
// button. The first press asks for the file again, in place; once that has
// failed too, the button reloads the whole page, which keeps the unsaved text
// kept on this device (keptText). A session that has ended shows the sign-in link.
function serveSession(status: number) {
  const paths: string[] = [];
  globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
    paths.push(new URL(String(input), "http://localhost").pathname);
    return new Response(JSON.stringify(status === 200 ? { authenticated: true } : { error: "x" }), { status, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  return paths;
}

function failOnce(times: number) {
  let calls = 0;
  const load = vi.fn(async () => {
    calls += 1;
    if (calls <= times) throw new TypeError("Failed to fetch dynamically imported module");
    return Body;
  });
  return load;
}

describe("deferredSection: a failed load (DF-005)", () => {
  afterEach(() => {
    noteAccess(200, "GET");
    localStorage.removeItem("flh.ui-locale.v1");
  });

  it("fails once, then loads on Try again, without reloading the page (English)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    serveSession(404); // sign-in off: the session route does not exist
    const reload = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, reload } as Location);
    const load = failOnce(1);
    const Section = deferredSection(load);
    render(
      <LocaleProvider>
        <Section label="five" />
      </LocaleProvider>,
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("This page did not load: the connection may have dropped, or FLH was restarted or updated.");
    expect(within(alert).getAllByRole("button")).toHaveLength(1);
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Section body five")).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(2);
    expect(reload).not.toHaveBeenCalled();
  });

  it("keeps failing: the button then reloads the whole page, and says what is kept (English)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    serveSession(404);
    const reload = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, reload } as Location);
    const load = failOnce(99);
    const Section = deferredSection(load);
    render(
      <LocaleProvider>
        <Section label="six" />
      </LocaleProvider>,
    );
    fireEvent.click(within(await screen.findByRole("alert")).getByRole("button", { name: "Try again" }));
    const alert = await screen.findByText(/This page still did not load/);
    expect(alert.closest("[role=alert]")).toHaveTextContent(
      "This page still did not load. Reload the whole page: unsaved text in the Writing editor, Reading answers, a Speaking transcript and Make practice is kept on this device; a recording not saved yet and any other unsaved text on this page is lost.",
    );
    expect(load).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Reload the page" }));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(2); // the reload button asks for nothing itself
  });

  it("the same, in Chinese", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await loadCatalog("zh-CN");
    localStorage.setItem("flh.ui-locale.v1", "zh-CN");
    serveSession(404);
    const reload = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, reload } as Location);
    const Section = deferredSection(failOnce(99));
    render(
      <LocaleProvider>
        <Section label="seven" />
      </LocaleProvider>,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("这一页没有加载出来：可能是网络断了，或者 FLH 刚重启或升级。");
    fireEvent.click(screen.getByRole("button", { name: "再试一次" }));
    expect(await screen.findByText(/这一页还是没有加载出来/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重新加载页面" }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("going to another page and back after a failure asks for the file again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    serveSession(404);
    const load = failOnce(1);
    const Section = deferredSection(load);
    const { unmount } = render(
      <LocaleProvider>
        <Section label="nine" />
      </LocaleProvider>,
    );
    await screen.findByRole("alert");
    unmount();
    render(
      <LocaleProvider>
        <Section label="nine" />
      </LocaleProvider>,
    );
    expect(await screen.findByText("Section body nine")).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(2);
  });

  // One box at a time (OBA-001): while there is no connection or the session has
  // ended, the page's one notice (PageNotice) says what to do and the section
  // shows nothing; its Try again appears once that notice is gone.
  const withNotice = (Section: (p: { label: string }) => JSX.Element, label: string) =>
    render(
      <LocaleProvider>
        <PageNotice newer={false} />
        <Section label={label} />
      </LocaleProvider>,
    );

  it("with no connection at all, only the connection notice shows; with the connection back, the section loads by itself once, never a reload", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    const reload = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, reload } as Location);
    const load = failOnce(1);
    const Section = deferredSection(load);
    const { container } = withNotice(Section, "ten");
    expect(await screen.findByText(/No connection/)).toBeInTheDocument();
    expect(container.querySelectorAll(".banner")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Reload the page" })).toBeNull();
    serveSession(404); // the connection is back
    fireEvent.click(screen.getByRole("button", { name: "Check connection" }));
    // LF-002: the answer clears the notice and the section asks for its file once more.
    expect(await screen.findByText("Section body ten")).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(2);
    expect(reload).not.toHaveBeenCalled();
    noteConnection("ok");
  });

  it("after a failed retry, no reload is offered until the connection check has answered", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    serveSession(404);
    const reload = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, reload } as Location);
    const Section = deferredSection(failOnce(99));
    render(
      <LocaleProvider>
        <Section label="eleven" />
      </LocaleProvider>,
    );
    fireEvent.click(within(await screen.findByRole("alert")).getByRole("button", { name: "Try again" }));
    // The connection drops now: the check hangs (a server that does not answer), then fails.
    let drop: () => void = () => {};
    globalThis.fetch = vi.fn(() => new Promise<Response>((_, reject) => (drop = () => reject(new TypeError("Failed to fetch"))))) as unknown as typeof fetch;
    const alert = await screen.findByRole("alert");
    expect(screen.queryByRole("button", { name: "Reload the page" })).toBeNull();
    expect(within(alert).getByRole("button", { name: "Try again" })).toBeInTheDocument();
    await act(async () => drop());
    // No connection now: the connection notice speaks; the section waits, still without a reload.
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Reload the page" })).toBeNull();
    expect(reload).not.toHaveBeenCalled();
    noteConnection("ok");
  });

  it("a session that has ended: only the signed-out notice shows; after signing in, Try again is back", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    noteAccess(200, "GET"); // this page had loaded something before
    const paths = serveSession(401);
    window.history.replaceState(null, "", "/#/writing");
    const Section = deferredSection(failOnce(1));
    const { container } = withNotice(Section, "eight");
    const link = await screen.findByRole("link", { name: "Sign in" });
    await act(async () => undefined);
    expect(paths).toContain("/api/auth/session");
    expect(container.querySelectorAll(".banner")).toHaveLength(1);
    expect(link.closest(".banner")).toHaveTextContent("You are signed out");
    expect(link).toHaveAttribute("href", "/api/auth/login");
    expect(link).toHaveAttribute("target", "_blank");
    fireEvent.click(link);
    expect(JSON.parse(localStorage.getItem("flh.return.v1")!).hash).toBe("#/writing");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    // Signed in in the other tab; the next request answers.
    serveSession(200);
    act(() => noteAccess(200, "GET"));
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Section body eight")).toBeInTheDocument();
    window.history.replaceState(null, "", "/");
  });
});

describe("prefetchWhenIdle", () => {
  it("waits for the page's load event and then an idle moment, and can be cancelled", () => {
    vi.useFakeTimers();
    const state = vi.spyOn(document, "readyState", "get").mockReturnValue("loading");
    const a = vi.fn(() => Promise.resolve());
    const cancel = prefetchWhenIdle([a]);
    vi.advanceTimersByTime(5000);
    expect(a).not.toHaveBeenCalled();
    state.mockReturnValue("complete");
    window.dispatchEvent(new Event("load"));
    expect(a).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2000);
    expect(a).toHaveBeenCalledTimes(1);
    cancel();

    const b = vi.fn(() => Promise.resolve());
    const cancelB = prefetchWhenIdle([b]);
    cancelB();
    vi.advanceTimersByTime(5000);
    expect(b).not.toHaveBeenCalled();
  });
});
