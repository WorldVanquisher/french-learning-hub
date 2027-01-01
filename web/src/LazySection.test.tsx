import { lazy } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LazySection } from "./LazySection";
import { LocaleProvider } from "./i18n";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("LazySection", () => {
  it("shows a loading line, then the section", async () => {
    let done: (m: { default: () => JSX.Element }) => void = () => {};
    const Section = lazy(() => new Promise<{ default: () => JSX.Element }>((r) => (done = r)));
    render(
      <LocaleProvider>
        <LazySection>
          <Section />
        </LazySection>
      </LocaleProvider>,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Loading this section…");
    done({ default: () => <p>Section body</p> });
    expect(await screen.findByText("Section body")).toBeInTheDocument();
  });

  it("says what to do when the section's file cannot be loaded", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    globalThis.fetch = vi.fn(async () => new Response("{}", { status: 404 })) as unknown as typeof fetch;
    const Section = lazy(() => Promise.reject(new TypeError("Failed to fetch dynamically imported module")));
    render(
      <LocaleProvider>
        <LazySection>
          <Section />
        </LazySection>
      </LocaleProvider>,
    );
    // Without a retry of its own (a plain React.lazy), the one button reloads the page (DF-005).
    expect(await screen.findByRole("alert")).toHaveTextContent("This page still did not load. Reload the whole page");
    expect(screen.getByRole("button", { name: "Reload the page" })).toBeInTheDocument();
  });
});
