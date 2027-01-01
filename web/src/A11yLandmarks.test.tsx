import { cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";

// F37F-002 (docs/validation/A11Y.md): every workbench view puts its content in
// one main landmark, so a screen reader's "jump to main" lands on the view.
// Concept Review was the one view without it: its mode switch, unit queue and
// AI suggestions sat outside any <main>.
configure({ asyncUtilTimeout: 4000 });
vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

function fakeServer() {
  globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
    const path = new URL(String(url), "http://localhost").pathname;
    const body =
      path === "/api/reviewable-units"
        ? { reviewable_units: [] }
        : path === "/api/concept-suggestion-runs"
          ? {
              enabled: false,
              generator: null,
              candidate_policy: "none",
              limits: { max_units: 20, candidates_per_unit: 5, member_examples: 3, max_unit_text_chars: 500, max_concept_text_chars: 500, max_reason_chars: 300 },
              runs: [],
            }
          : { concepts: [] };
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
}

describe("Concept Review landmarks", () => {
  it("puts the mode switch and the unit queue in the one main landmark", async () => {
    fakeServer();
    window.history.replaceState(null, "", "/#/review");
    render(<App />);
    const mode = await screen.findByRole("group", { name: "Concept Review mode" });
    const main = screen.getByRole("main");
    expect(main).toContainElement(mode);
    expect(within(main).getByRole("button", { name: "Unit queue" })).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps the AI suggestions inside that main landmark, and only one main is exposed", async () => {
    fakeServer();
    window.history.replaceState(null, "", "/#/review");
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "AI suggestions" }));
    const main = screen.getByRole("main");
    expect(within(main).getByRole("button", { name: "AI suggestions" })).toHaveAttribute("aria-pressed", "true");
    expect(main.querySelector(".suggestions")).not.toBeNull();
    expect(screen.getAllByRole("main")).toHaveLength(1);
  });

  it("exposes no second main after leaving Concept Review with the suggestions kept mounted", async () => {
    fakeServer();
    window.history.replaceState(null, "", "/#/review");
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "AI suggestions" }));
    fireEvent.click(screen.getByRole("button", { name: "Annotation Inspector" }));
    await waitFor(() => expect(screen.queryByRole("group", { name: "Concept Review mode" })).toBeNull());
    expect(screen.getAllByRole("main")).toHaveLength(1);
  });
});
