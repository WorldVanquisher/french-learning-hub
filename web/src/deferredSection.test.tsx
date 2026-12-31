import { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deferredSection, prefetchWhenIdle } from "./deferredSection";
import { LocaleProvider } from "./i18n";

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
    const c = controllable();
    const Section = deferredSection(c.load);
    render(
      <LocaleProvider>
        <Section label="four" />
      </LocaleProvider>,
    );
    await act(async () => c.reject(new TypeError("Failed to fetch dynamically imported module")));
    expect(await screen.findByRole("alert")).toHaveTextContent("This section could not be loaded");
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
