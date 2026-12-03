import { cleanup, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RecordDetail } from "./RecordDetail";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const entry = { id: 7, original_input: "Pourquoi « tu me manques » ?", original_context: "", created_at: "2026-10-01T00:00:00Z", updated_at: "2026-10-01T00:00:00Z" };

type Read = { status: number; body: unknown } | "pending";

function serve(record: Read, source: Read = { status: 200, body: { linked: false } }) {
  globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
    const path = new URL(String(input), "http://localhost").pathname;
    const read: Read =
      path === "/api/entries/7" ? record
      : path === "/api/entries/7/analyses" ? { status: 200, body: { analyses: [] } }
      : path.includes("source") ? source
      : { status: 404, body: { error: "not found" } };
    if (read === "pending") return new Promise<Response>(() => undefined);
    return new Response(JSON.stringify(read.body), { status: read.status, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
}

// The evidence column scrolls on a wide screen (workspace.css), so in every state
// it must be reachable itself: several of them hold nothing focusable.
function expectReachableColumn() {
  const column = screen.getByRole("complementary", { name: "Source evidence" });
  expect(column).toHaveClass("record-evidence");
  expect(column).toHaveAttribute("tabindex", "0");
  column.focus();
  expect(column).toHaveFocus();
}

describe("RecordDetail evidence column", () => {
  it("FLHX-WEB-007: is keyboard reachable while the record is loading", () => {
    serve("pending", "pending");
    render(<RecordDetail entryId={7} onBack={() => {}} />);
    expect(screen.getByText("Loading the original record…")).toBeInTheDocument();
    expectReachableColumn();
  });

  it("FLHX-WEB-007: is keyboard reachable when the record cannot be read", async () => {
    serve({ status: 404, body: { error: "entry not found" } });
    render(<RecordDetail entryId={7} onBack={() => {}} />);
    await screen.findByText(/Could not load the original record/);
    expectReachableColumn();
  });

  it("FLHX-WEB-007: is keyboard reachable with the record shown, with and without a source panel", async () => {
    serve({ status: 200, body: entry });
    render(<RecordDetail entryId={7} onBack={() => {}} />);
    await screen.findByText(entry.original_input);
    expectReachableColumn();
    cleanup();
    serve({ status: 200, body: entry }, { status: 500, body: { error: "x" } });
    render(<RecordDetail entryId={7} onBack={() => {}} onOpenSource={() => {}} />);
    await screen.findByText(entry.original_input);
    await screen.findByRole("complementary", { name: "Source evidence" });
    expectReachableColumn();
  });

  it("FLHX-WEB-007: the evidence column shows the app's focus ring", () => {
    const css = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
    expect(css).toMatch(/\.record-evidence:focus-visible[^{}]*\{\s*outline:\s*3px solid var\(--text\);/);
  });
});
