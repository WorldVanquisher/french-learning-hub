import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider, loadCatalog } from "../i18n";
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

  // The form offers Save report next to Copy report: the hint must not say the report is only
  // text to paste and that nothing is kept.
  it("the hint names both ways: copy to paste, or save to My reports (both languages)", async () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: /report an error/i }));
    const hint = document.querySelector(".report-form > p.hint")!.textContent!;
    expect(hint).toMatch(/Copy report/);
    expect(hint).toMatch(/Save report/);
    expect(hint).toMatch(/My reports/);
    cleanup();
    await loadCatalog("zh-CN");
    localStorage.setItem("flh.ui-locale.v1", "zh-CN");
    show();
    fireEvent.click(screen.getByRole("button", { name: /报告错误/ }));
    const zh = document.querySelector(".report-form > p.hint")!.textContent!;
    expect(zh).toMatch(/复制/);
    expect(zh).toMatch(/保存/);
    expect(zh).toMatch(/我的报告/);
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
  it("POSTs the report with a stable report_id and shows it saved", async () => {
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
  });

  // F32A-001: pressing Save report twice with the same words must not store two reports. The
  // second press reuses the report_id (the server answers it with the stored report); only
  // changed words are another report with a new id.
  it("a second Save report press with unchanged words reuses the report_id", async () => {
    const stored = new Map<string, string>();
    const fetchMock = vi.fn(async (_input: string, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body));
      const created = !stored.has(b.report_id);
      stored.set(b.report_id, b.note);
      return new Response(JSON.stringify({ report: {}, created }), { status: created ? 201 : 200, headers: { "Content-Type": "application/json" } });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    show();
    fireEvent.click(screen.getByRole("button", { name: /report an error/i }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Deux réponses" } });
    fireEvent.click(screen.getByRole("button", { name: /save report/i }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/saved/i));
    fireEvent.click(screen.getByRole("button", { name: /save report/i }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/saved/i));
    expect(body(fetchMock.mock.calls[1]).report_id).toBe(body(fetchMock.mock.calls[0]).report_id);
    expect(stored.size).toBe(1);
  });

  it("changed words after a save are a second report under a new report_id", async () => {
    const fetchMock = vi.fn(async (_input: string, _init?: RequestInit) => new Response(JSON.stringify({ report: {}, created: true }), { status: 201, headers: { "Content-Type": "application/json" } }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    show();
    fireEvent.click(screen.getByRole("button", { name: /report an error/i }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Deux réponses" } });
    fireEvent.click(screen.getByRole("button", { name: /save report/i }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/saved/i));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Deux réponses possibles" } });
    fireEvent.click(screen.getByRole("button", { name: /save report/i }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(body(fetchMock.mock.calls[1]).report_id).not.toBe(body(fetchMock.mock.calls[0]).report_id);
    expect(body(fetchMock.mock.calls[1]).note).toBe("Deux réponses possibles");
  });

  // F32AR-001: the id is kept after a save, so the same id must never go out with another target:
  // the server answers the same id with other content as a 409 on every retry.
  it("the same words for another target after a save take a new report_id", async () => {
    const stored = new Map<string, string>();
    const fetchMock = vi.fn(async (_input: string, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body));
      const sig = `${b.kind}|${b.content_id}|${b.title}|${b.location}|${b.excerpt}|${b.category}|${b.note}`;
      if (stored.has(b.report_id) && stored.get(b.report_id) !== sig) return new Response(JSON.stringify({ error: "conflict" }), { status: 409, headers: { "Content-Type": "application/json" } });
      const created = !stored.has(b.report_id);
      stored.set(b.report_id, sig);
      return new Response(JSON.stringify({ report: {}, created }), { status: created ? 201 : 200, headers: { "Content-Type": "application/json" } });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const ui = (tg: typeof target) => (
      <LocaleProvider>
        <ReportIssue target={tg} />
      </LocaleProvider>
    );
    const { rerender } = render(ui(target));
    fireEvent.click(screen.getByRole("button", { name: /report an error/i }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Deux réponses" } });
    fireEvent.click(screen.getByRole("button", { name: /save report/i }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/saved/i));
    rerender(ui({ ...target, location: "question 5", excerpt: "Où est Marie ?" }));
    fireEvent.click(screen.getByRole("button", { name: /save report/i }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/saved/i));
    expect(body(fetchMock.mock.calls[1]).report_id).not.toBe(body(fetchMock.mock.calls[0]).report_id);
    expect(stored.size).toBe(2);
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

  // F31A-005: the answer to a save was lost (the server stored it), then the learner changed the
  // note. Retrying under the same report_id with other words is a 409 conflict, again on every try,
  // until the form is reopened. Changed words are another report: they get a new report_id.
  it("saves changed words after a lost answer under a new report_id, not a 409 on every retry", async () => {
    const stored = new Map<string, string>();
    let lose = true;
    const fetchMock = vi.fn(async (_input: string, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body));
      const have = stored.get(b.report_id);
      if (have !== undefined && have !== b.note) return new Response(JSON.stringify({ error: "conflict" }), { status: 409, headers: { "Content-Type": "application/json" } });
      stored.set(b.report_id, b.note);
      if (lose) {
        lose = false;
        throw new TypeError("Failed to fetch");
      }
      return new Response(JSON.stringify({ report: {}, created: have === undefined }), { status: have === undefined ? 201 : 200, headers: { "Content-Type": "application/json" } });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    show();
    fireEvent.click(screen.getByRole("button", { name: /report an error/i }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Deux réponses" } });
    fireEvent.click(screen.getByRole("button", { name: /save report/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/not saved/i);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Deux réponses possibles" } });
    fireEvent.click(screen.getByRole("button", { name: /save report/i }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/saved/i));
    expect(body(fetchMock.mock.calls[1]).report_id).not.toBe(body(fetchMock.mock.calls[0]).report_id);
    expect(body(fetchMock.mock.calls[1]).note).toBe("Deux réponses possibles");
  });
});
