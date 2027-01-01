import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { listLearningRecords } from "./api/client";
import { getStarterCourse } from "./api/starter";
import { LocaleProvider } from "./i18n";
import { SignedOutNotice } from "./signedOut";

// With sign-in on, the API answers 401 once the session has ended. One notice
// says so and links to the sign-in page. The page remembers whether it ever
// loaded anything, so the tests that need a fresh page come first.

const answer = (status: number, body: unknown = {}) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch;
const signedOut = answer(401, { error: "authentication required" });
const read = (f: typeof fetch) => act(async () => void (await listLearningRecords({}, f).catch(() => undefined)));
const notice = () =>
  render(
    <LocaleProvider>
      <SignedOutNotice />
    </LocaleProvider>,
  );

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SignedOutNotice", () => {
  it("is absent while nothing has answered 401, whatever else fails", async () => {
    notice();
    for (const status of [403, 404, 429, 500, 503]) await read(answer(status, { error: "x" }));
    expect(screen.queryByRole("alert")).toBeNull();
    // No answer at all is not "signed out": the no-connection notice shows
    // instead (W2D-001), with no sign-in link, until the next answer.
    await read(vi.fn(async () => Promise.reject(new TypeError("offline"))) as unknown as typeof fetch);
    expect(document.querySelector(".signed-out-notice")).toBeNull();
    expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();
    expect(screen.getByRole("alert")).toHaveClass("connection-notice");
    await read(answer(404, { error: "x" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows one link to the sign-in page, in this tab, when the workbench opens without a session", async () => {
    vi.stubGlobal("fetch", signedOut);
    render(<App />);
    const link = await screen.findByRole("link", { name: "Sign in" });
    expect(link).toHaveAttribute("href", "/api/auth/login");
    expect(link).not.toHaveAttribute("target");
    expect(link.closest("[role=alert]")).toHaveTextContent("You are not signed in.");
    expect(screen.getAllByRole("link", { name: "Sign in" })).toHaveLength(1);
    // Each view's own "(401) authentication required" is hidden behind the one notice.
    expect(document.querySelector(".ws-main")).toHaveAttribute("data-never-signed-in");
  });

  it("hides every view's error banner on a page that never signed in", () => {
    const css = readFileSync(resolve(process.cwd(), "src/workspace.css"), "utf8");
    expect(css).toContain(':root[data-shell="workspace"] .ws-main[data-never-signed-in] .banner.error { display: none; }');
  });

  it("goes away with the next request that succeeds", async () => {
    notice();
    expect(screen.getByRole("alert")).toBeInTheDocument();
    await read(answer(503, { error: "x" }));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    await read(answer(200, { records: [] }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("opens a new tab when the session ends on a page that was in use, and says that typed text stays", async () => {
    notice();
    await read(signedOut);
    const link = screen.getByRole("link", { name: "Sign in" });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener");
    expect(screen.getByRole("alert")).toHaveTextContent("What you typed on this page is still here.");
  });

  it("also hears the starter course requests", async () => {
    notice();
    await act(async () => void (await getStarterCourse(answer(200, { days: [] }))));
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => void (await getStarterCourse(signedOut).catch(() => undefined)));
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
  });

  it("keeps the views' errors once the page was in use, since they may report a save that failed", async () => {
    vi.stubGlobal("fetch", signedOut);
    render(<App />);
    await screen.findByRole("link", { name: "Sign in" });
    expect(document.querySelector(".ws-main")).not.toHaveAttribute("data-never-signed-in");
  });
});

// A page that has not read anything yet can still hold typed text: a save that
// answers 401 means the session ended there, while a read alone means the page
// never signed in. Each test gets a fresh page (new modules), so order does not matter.
describe("SignedOutNotice on a page that has read nothing yet", () => {
  const freshPage = async () => {
    vi.resetModules();
    const client = await import("./api/client");
    const { SignedOutNotice: Notice } = await import("./signedOut");
    const { LocaleProvider: Locale } = await import("./i18n");
    render(
      <Locale>
        <Notice />
      </Locale>,
    );
    expect(screen.queryByRole("alert")).toBeNull();
    return client;
  };
  const attempt = (call: () => Promise<unknown>) => act(async () => void (await call().catch(() => undefined)));
  const expectSessionEnded = () => {
    const link = screen.getByRole("link", { name: "Sign in" });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener");
    expect(screen.getByRole("alert")).toHaveTextContent("What you typed on this page is still here.");
    expect(screen.getByRole("alert")).not.toHaveTextContent("You are not signed in.");
  };

  it("a POST that answers 401 says the session ended and opens sign-in in a new tab", async () => {
    const client = await freshPage();
    const fetchImpl = answer(401, { error: "authentication required" });
    await attempt(() => client.importCapture('{"text":"made up"}', fetchImpl));
    expect(fetchImpl).toHaveBeenCalledWith(expect.stringContaining("/captures"), expect.objectContaining({ method: "POST" }));
    expectSessionEnded();
  });

  it("a PUT that answers 401 says the session ended and opens sign-in in a new tab", async () => {
    const client = await freshPage();
    const fetchImpl = answer(401, { error: "authentication required" });
    await attempt(() => client.setCurrentExtraction(1, 2, fetchImpl));
    expect(fetchImpl).toHaveBeenCalledWith(expect.stringContaining("/current-extraction"), expect.objectContaining({ method: "PUT" }));
    expectSessionEnded();
  });

  it("reads alone that answer 401 say not signed in and open sign-in in this tab", async () => {
    const client = await freshPage();
    await attempt(() => client.listLearningRecords({}, signedOut));
    await attempt(() => client.getEntry(1, signedOut));
    const link = screen.getByRole("link", { name: "Sign in" });
    expect(link).toHaveAttribute("href", "/api/auth/login");
    expect(link).not.toHaveAttribute("target");
    expect(screen.getByRole("alert")).toHaveTextContent("You are not signed in.");
    expect(screen.getByRole("alert")).not.toHaveTextContent("What you typed on this page is still here.");
  });

  it("a save that answers 401 after reads that did turns the notice into the session-ended one", async () => {
    const client = await freshPage();
    await attempt(() => client.getEntry(1, signedOut));
    expect(screen.getByRole("link", { name: "Sign in" })).not.toHaveAttribute("target");
    await attempt(() => client.importCapture('{"text":"made up"}', signedOut));
    expectSessionEnded();
  });
});
