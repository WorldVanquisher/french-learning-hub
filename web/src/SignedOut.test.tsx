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
    await read(vi.fn(async () => Promise.reject(new TypeError("offline"))) as unknown as typeof fetch);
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
});
