import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { DEFAULT_VIEW, NO_LIBRARY_SEARCH, sameLibrarySearch, sectionHash, viewFromHash } from "./sectionAddress";
import { VIEWS } from "./workbenchViews";

// Workbench section addresses: `#/<view>` keeps the section across a reload,
// Back and Forward, without any request or browser storage.

function mockApi(calls: string[]) {
  globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url), "http://localhost").pathname;
    calls.push(`${(init?.method ?? "GET").toUpperCase()} ${path}`);
    const body =
      path === "/api/reviewable-units"
        ? { reviewable_units: [] }
        : path === "/api/learning-records"
          ? { records: [], next_before_entry_id: null }
          : { concepts: [] };
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("section address parsing", () => {
  it("accepts every section's canonical fragment and nothing else", () => {
    for (const v of VIEWS) expect(viewFromHash(sectionHash(v))).toBe(v);
    expect(viewFromHash("")).toBe(DEFAULT_VIEW);
    expect(viewFromHash("#")).toBe(DEFAULT_VIEW);
    for (const bad of ["#/", "#/Speaking", "#speaking", "#/speaking/", "#/speaking?x=1", "#/nope", "#concept=12", "#/__proto__", "#/constructor"]) {
      expect(viewFromHash(bad)).toBe("unknown");
    }
  });
});

describe("workbench section addresses", () => {
  it("opens the section named by the address, as after a reload", async () => {
    const calls: string[] = [];
    mockApi(calls);
    window.history.replaceState(null, "", "/#/home");
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Learning home" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Home" })).toHaveAttribute("aria-pressed", "true");
    expect(document.title).toBe("Home — French Learning Hub");
    expect(window.location.hash).toBe("#/home");
    expect(calls.every((c) => c.startsWith("GET "))).toBe(true);
  });

  it("keeps an empty address on the default section and adds an entry per section chosen", async () => {
    mockApi([]);
    const before = window.history.length;
    render(<App />);
    expect(window.location.hash).toBe("");
    expect(screen.getByRole("button", { name: "Home" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Learning Records" }));
    expect(window.location.hash).toBe("#/records");
    fireEvent.click(screen.getByRole("button", { name: "Concept Review" }));
    expect(window.location.hash).toBe("#/review");
    expect(window.history.length).toBe(before + 2);
    expect(document.title).toBe("Concept Review — French Learning Hub");
  });

  it("moves between sections with Back and Forward", async () => {
    mockApi([]);
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Learning Records" }));
    fireEvent.click(screen.getByRole("button", { name: "Concept Review" }));
    await act(async () => {
      window.history.back();
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "Learning Records" })).toHaveAttribute("aria-pressed", "true"));
    expect(window.location.hash).toBe("#/records");
    // Focus moves to the section's title after Back.
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
    await act(async () => {
      window.history.back();
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "Home" })).toHaveAttribute("aria-pressed", "true"));
    expect(window.location.hash).toBe("");
    await act(async () => {
      window.history.forward();
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "Learning Records" })).toHaveAttribute("aria-pressed", "true"));
    // Back and Forward add no entries of their own.
    expect(window.location.hash).toBe("#/records");
  });

  it("opens the default section for an unknown address and corrects it in place", async () => {
    mockApi([]);
    window.history.replaceState(null, "", "/#/nope");
    const before = window.history.length;
    render(<App />);
    expect(screen.getByRole("button", { name: "Home" })).toHaveAttribute("aria-pressed", "true");
    expect(window.location.hash).toBe("#/home");
    expect(window.history.length).toBe(before);
  });

  // R6-WB-017 / WBN-002 (OWNER-DECISIONS-v1.2 W2, option A, 按推荐，待 owner 确认):
  // Home is the default section. The empty address stays empty, Concept Review
  // keeps its own address, and focus handling around Home is unchanged.
  it("opens Home for an empty address, without reading the Concept Review queue", async () => {
    const calls: string[] = [];
    mockApi(calls);
    expect(DEFAULT_VIEW).toBe("home");
    const before = window.history.length;
    render(<App />);
    expect(await screen.findByRole("heading", { level: 1, name: "Learning home" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Home" })).toHaveAttribute("aria-pressed", "true");
    expect(document.title).toBe("Home — French Learning Hub");
    expect(window.location.hash).toBe("");
    expect(window.history.length).toBe(before);
    expect(calls.some((c) => c.includes("/api/reviewable-units"))).toBe(false);
    expect(calls.every((c) => c.startsWith("GET "))).toBe(true);
  });

  it("still opens Concept Review from its deep link, and Back from Home returns to it with focus on its title", async () => {
    mockApi([]);
    window.history.replaceState(null, "", "/#/review");
    const before = window.history.length;
    render(<App />);
    expect(screen.getByRole("button", { name: "Concept Review" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("heading", { level: 1, name: "Concept Review" })).toBeInTheDocument();
    expect(window.location.hash).toBe("#/review");
    expect(window.history.length).toBe(before);
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    expect(window.location.hash).toBe("#/home");
    await act(async () => {
      window.history.back();
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "Concept Review" })).toHaveAttribute("aria-pressed", "true"));
    expect(window.location.hash).toBe("#/review");
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Concept Review" }));
  });

  it("hands focus to the opened section's title when a Home card replaces the default section", async () => {
    // Listening reads its materials and authored scripts when it opens: empty lists are enough here.
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ materials: [], scripts: [] }), { status: 200, headers: { "Content-Type": "application/json" } }),
    ) as unknown as typeof fetch;
    render(<App />);
    const open = await screen.findByRole("button", { name: "Open Listening" });
    open.focus();
    expect(document.activeElement).toBe(open);
    await act(async () => {
      fireEvent.click(open);
    });
    if (document.activeElement === open) open.blur();
    expect(window.location.hash).toBe("#/listening");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Listening" })));
    // Back returns to the default section, whose address is the empty one.
    await act(async () => {
      window.history.back();
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "Home" })).toHaveAttribute("aria-pressed", "true"));
    expect(window.location.hash).toBe("");
  });

  it("writes nothing to browser storage", async () => {
    mockApi([]);
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Knowledge Library" }));
    fireEvent.click(screen.getByRole("button", { name: "Speaking" }));
    expect(window.location.hash).toBe("#/speaking");
    expect(setItem).not.toHaveBeenCalled();
  });
});

describe("sameLibrarySearch", () => {
  it("treats a missing library search as the empty one and compares text and status", () => {
    expect(sameLibrarySearch(undefined, undefined)).toBe(true);
    expect(sameLibrarySearch(undefined, { q: "", state: "all" })).toBe(true);
    expect(sameLibrarySearch(NO_LIBRARY_SEARCH, undefined)).toBe(true);
    expect(sameLibrarySearch(undefined, { q: "il faut", state: "all" })).toBe(false);
    expect(sameLibrarySearch({ q: "", state: "active" }, undefined)).toBe(false);
    expect(sameLibrarySearch({ q: "il faut", state: "active" }, { q: "il faut", state: "active" })).toBe(true);
    expect(sameLibrarySearch({ q: "il faut", state: "active" }, { q: "il faut", state: "retired" })).toBe(false);
    expect(sameLibrarySearch({ q: "il faut", state: "active" }, { q: "Il faut", state: "active" })).toBe(false);
  });
});
