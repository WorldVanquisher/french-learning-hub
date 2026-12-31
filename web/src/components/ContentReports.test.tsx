import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "../i18n";
import { ContentReports } from "./ContentReports";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

const report = (id: number, note: string) => ({ id, report_id: `rep-${id}-abcdef`, kind: "reading", content_id: "3", title: "La visite", location: "exercise 1 question 2", category: "typo", note, excerpt: "Bonjour", created_at: "t" });

describe("ContentReports (F22D-002)", () => {
  it("asks nothing until opened, then lists the reports read-only with a JSON download", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ schema_version: "content_error_reports_v1", count: 2, reports: [report(2, "deuxième"), report(1, "première")] }), { status: 200, headers: { "Content-Type": "application/json" } }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    render(<LocaleProvider><ContentReports /></LocaleProvider>);
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Show my reports" }));
    expect(await screen.findByText("deuxième")).toBeInTheDocument();
    expect(screen.getByText("2 reports.")).toBeInTheDocument();
    expect(screen.getAllByText("La visite")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: /delete|edit/i })).toBeNull();
    expect(screen.getByRole("link", { name: /download my reports/i })).toHaveAttribute("href", "/api/content-error-reports/export");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("says so when there is none, and shows a failure with a retry", async () => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ error: "nope" }), { status: 500, headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch;
    render(<LocaleProvider><ContentReports /></LocaleProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Show my reports" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/could not read your reports/i);
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ schema_version: "v", count: 0, reports: [] }), { status: 200, headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("You have not saved any report yet.")).toBeInTheDocument();
  });

  it("does not ask again when the list is hidden", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ schema_version: "content_error_reports_v1", count: 0, reports: [] }), { status: 200, headers: { "Content-Type": "application/json" } }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    render(<LocaleProvider><ContentReports /></LocaleProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Show my reports" }));
    await screen.findByText(/not saved any report/i);
    fireEvent.click(screen.getByRole("button", { name: "Hide my reports" }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
