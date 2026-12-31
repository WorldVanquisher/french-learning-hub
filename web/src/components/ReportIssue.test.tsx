import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "../i18n";
import { ReportIssue } from "./ReportIssue";
import { buildReportText, MAX_NOTE, REPORT_CATEGORIES } from "./reportText";

const target = { kind: "listening" as const, contentId: "12", title: "U05 Au café", location: "question 4", excerpt: "Où est Paul ?" };

let written: string[] = [];
beforeEach(() => {
  written = [];
  window.localStorage.clear();
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: vi.fn(async (s: string) => void written.push(s)) },
  });
});
afterEach(cleanup);

const show = () =>
  render(
    <LocaleProvider>
      <ReportIssue target={target} />
    </LocaleProvider>,
  );

describe("buildReportText (F22D-001)", () => {
  it("carries content id, source, location, category, the learner's words and the excerpt", () => {
    const text = buildReportText(target, "wrong_answer", "La réponse devrait être B.");
    expect(text).toContain("FLH content error report");
    expect(text).toContain("kind: listening");
    expect(text).toContain("content_id: 12");
    expect(text).toContain("source: U05 Au café");
    expect(text).toContain("location: question 4");
    expect(text).toContain("category: wrong_answer");
    expect(text).toContain("note: La réponse devrait être B.");
    expect(text).toContain("excerpt: Où est Paul ?");
  });
  it("cuts the note at the limit and keeps it on one labelled block", () => {
    const text = buildReportText(target, "other", "x".repeat(MAX_NOTE + 50));
    expect(text).toContain("x".repeat(MAX_NOTE));
    expect(text).not.toContain("x".repeat(MAX_NOTE + 1));
  });
  it("offers every category the proposal lists", () => {
    expect(REPORT_CATEGORIES).toEqual(["wrong_answer", "ambiguous", "not_in_text", "typo", "bad_explanation", "other"]);
  });
});

describe("ReportIssue (F22D-001)", () => {
  it("is closed until asked, opens by keyboard, and copies the report", async () => {
    show();
    const open = screen.getByRole("button", { name: /report an error/i });
    expect(open).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("group")).toBeNull();
    open.focus();
    fireEvent.click(open); // a keyboard Enter on a button is a click
    expect(open).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByRole("radio", { name: /not in the text/i }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Pas dans le texte" } });
    fireEvent.click(screen.getByRole("button", { name: /copy report/i }));
    await waitFor(() => expect(written).toHaveLength(1));
    expect(written[0]).toContain("category: not_in_text");
    expect(written[0]).toContain("note: Pas dans le texte");
    expect(screen.getByRole("status")).toHaveTextContent(/copied/i);
  });

  it("shows the text to copy by hand when the browser refuses the clipboard", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn(async () => { throw new Error("no"); }) } });
    show();
    fireEvent.click(screen.getByRole("button", { name: /report an error/i }));
    fireEvent.click(screen.getByRole("button", { name: /copy report/i }));
    const box = await screen.findByLabelText(/select and copy/i);
    expect((box as HTMLTextAreaElement).value).toContain("content_id: 12");
  });

  it("closes with Escape and returns focus to the opener", async () => {
    show();
    const open = screen.getByRole("button", { name: /report an error/i });
    fireEvent.click(open);
    fireEvent.keyDown(screen.getByRole("group"), { key: "Escape" });
    expect(screen.queryByRole("group")).toBeNull();
    expect(open).toHaveFocus();
  });

  it("is available in Chinese", async () => {
    window.localStorage.setItem("flh.ui-locale.v1", "zh-CN");
    show();
    expect(await screen.findByRole("button", { name: /报告错误/ })).toBeInTheDocument();
  });
});

describe("ReportIssue: Save report (F22D-002)", () => {
  const body = (call: unknown[]) => JSON.parse(String((call[1] as RequestInit).body));
  it("POSTs the report with a stable report_id, shows it saved, and saves a second one under a new id", async () => {
    const fetchMock = vi.fn(async (_input: string, _init?: RequestInit) => new Response(JSON.stringify({ report: {}, created: true }), { status: 201, headers: { "Content-Type": "application/json" } }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    show();
    fireEvent.click(screen.getByRole("button", { name: /report an error/i }));
    fireEvent.click(screen.getByRole("radio", { name: /ambiguous/i }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Deux réponses possibles" } });
    fireEvent.click(screen.getByRole("button", { name: /save report/i }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/saved/i));
    const sent = body(fetchMock.mock.calls[0]);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/content-error-reports");
    expect(sent).toMatchObject({ kind: "listening", content_id: "12", category: "ambiguous", note: "Deux réponses possibles", location: "question 4", excerpt: "Où est Paul ?" });
    expect(sent.report_id).toMatch(/^[0-9a-f-]{36}$/);
    fireEvent.click(screen.getByRole("button", { name: /save report/i }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(body(fetchMock.mock.calls[1]).report_id).not.toBe(sent.report_id);
  });

  it("tells the learner when saving failed and keeps Copy report working", async () => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ error: "boom" }), { status: 500, headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch;
    show();
    fireEvent.click(screen.getByRole("button", { name: /report an error/i }));
    fireEvent.click(screen.getByRole("button", { name: /save report/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/not saved/i);
    fireEvent.click(screen.getByRole("button", { name: /copy report/i }));
    await waitFor(() => expect(written).toHaveLength(1));
  });

  it("retries a failed save under the same report_id, so a lost answer cannot make a duplicate", async () => {
    let n = 0;
    const fetchMock = vi.fn(async (_input: string, _init?: RequestInit) =>
      n++ === 0
        ? new Response(JSON.stringify({ error: "boom" }), { status: 500, headers: { "Content-Type": "application/json" } })
        : new Response(JSON.stringify({ report: {}, created: false }), { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    show();
    fireEvent.click(screen.getByRole("button", { name: /report an error/i }));
    fireEvent.click(screen.getByRole("button", { name: /save report/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/not saved/i);
    fireEvent.click(screen.getByRole("button", { name: /save report/i }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(body(fetchMock.mock.calls[1]).report_id).toBe(body(fetchMock.mock.calls[0]).report_id);
  });
});
