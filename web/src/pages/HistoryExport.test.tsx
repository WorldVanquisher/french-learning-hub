// Portable learning history panel against a fake of the export preview and
// the import preview: texts off by default, omitted told from absent, audio
// never offered, the two files named with how each opens, and a file check
// that reports integrity and conflicts and writes nothing.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "../i18n";
import type { HistoryExportPreview, HistoryImportPreview } from "../types/history";
import * as api from "../api/client";
import { HistoryExport } from "./HistoryExport";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const preview = (transcripts: boolean, notes: boolean): HistoryExportPreview => ({
  header: {
    format: "learning_history_export_v1", exported_at: "t",
    included: { transcripts, notes, audio: false, credentials: false },
    never_exported: ["audio bytes (never stored)", "credentials and configuration (never read)"],
    parts: { speaking: true, writing: true, notebook: true, listening: true },
    counts: { listening_material: 1, speaking_take: 2, writing_draft: 1, notebook_record: 1 },
    omitted_texts: transcripts ? (notes ? {} : { text: 1, original_input: 1, original_context: 1 }) : notes ? { transcripts: 1 } : { transcripts: 1, text: 1, original_input: 1, original_context: 1 },
  },
  footer: { records: 5, sha256: "a".repeat(64) },
  bytes: 1234,
  files: [
    { format: "ndjson", extension: ".ndjson", opens_as_text: true, app_import: "preview_only", description: "d" },
    { format: "text", extension: ".txt", opens_as_text: true, app_import: "none", description: "d" },
  ],
});
const checked: HistoryImportPreview = {
  format: "learning_history_export_v1", integrity: "complete", problems: [], counts: { speaking_take: 2 }, missing_fields: [], included: { transcripts: true },
  rows: [
    { line: 2, kind: "speaking_take", key: "speaking:prompt:sp-invitation-reponse:take:1", status: "conflict", fields: ["transcripts"], resolution: "server text" },
    { line: 3, kind: "speaking_take", key: "speaking:prompt:sp-invitation-reponse:take:2", status: "same", fields: [], resolution: "server text" },
  ],
  new: 0, same: 1, conflicts: 1, writes: false,
};

function serve(check: HistoryImportPreview = checked, size: { bytes?: number; check_max_bytes?: number } = {}) {
  const calls: { method: string; url: string; body: string }[] = [];
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ method, url: url.pathname + url.search, body: String(init?.body ?? "") });
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (url.pathname === "/api/learning-history/export-preview")
      return json(200, { ...preview(url.searchParams.get("transcripts") === "true", url.searchParams.get("notes") === "true"), ...size });
    if (url.pathname === "/api/learning-history/import-preview" && method === "POST") return json(200, check);
    return json(404, { error: "not found" });
  }) as unknown as typeof fetch;
  return calls;
}

const renderPanel = () =>
  render(
    <LocaleProvider>
      <HistoryExport />
    </LocaleProvider>,
  );

describe("Portable learning history", () => {
  it("previews an export with texts off by default, tells omitted from absent, and names how each file opens", async () => {
    const calls = serve();
    renderPanel();
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Export or check your learning history…" }));
    expect(screen.getByLabelText("Speaking transcripts")).not.toBeChecked();
    expect(screen.getByLabelText(/Notes and drafts/)).not.toBeChecked();
    expect(screen.queryByLabelText(/audio/i)).toBeNull();
    expect(screen.getByText("Never exported: audio (it is never stored) and credentials or settings (never read).")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Preview the export" }));
    const region = await screen.findByRole("group", { name: "Export preview" });
    expect(within(region).getByRole("status")).toHaveTextContent("5 records in learning_history_export_v1.");
    expect(region.querySelector('[data-kind="speaking_take"]')).toHaveTextContent("Speaking takes: 2");
    expect(region.querySelector('[data-text="transcripts"]')).toHaveTextContent("omitted: 1 record has this text, not selected");
    expect(region.querySelector('[data-text="notes"]')).toHaveTextContent("omitted: 3 records have this text, not selected");
    fireEvent.click(screen.getByLabelText("Speaking transcripts"));
    await waitFor(() => expect(screen.getByRole("group", { name: "Export preview" }).querySelector('[data-text="transcripts"]')).toHaveTextContent("included"));
    expect(calls.map((c) => c.url)).toEqual(["/api/learning-history/export-preview", "/api/learning-history/export-preview?transcripts=true"]);
    const files = within(screen.getByRole("group", { name: "Export preview" })).getByRole("list", { name: "Files" });
    const [nd, txt] = within(files).getAllByRole("listitem");
    expect(within(nd).getByRole("link", { name: "Download .ndjson" })).toHaveAttribute("href", "/api/learning-history/export?transcripts=true");
    expect(nd).toHaveTextContent("opens as text (one JSON record per line); the app's check below reads it. There is no import yet.");
    expect(within(txt).getByRole("link", { name: "Download .txt" })).toHaveAttribute("href", "/api/learning-history/export?transcripts=true&format=text");
    expect(txt).toHaveTextContent("for reading only, not importable");
  });

  it("checks a file without writing: integrity, counts and the resolution of each conflict", async () => {
    const calls = serve();
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Export or check your learning history…" }));
    const text = '{"kind":"header","format":"learning_history_export_v1"}\n';
    const file = new File([text], "day.ndjson", { type: "application/x-ndjson" });
    fireEvent.change(screen.getByLabelText("Export file"), { target: { files: [file] } });
    const result = await screen.findByRole("group", { name: "File check" });
    expect(result).toHaveAttribute("data-integrity", "complete");
    expect(within(result).getByRole("status")).toHaveTextContent("day.ndjson (learning_history_export_v1) is complete: its footer counts and checksum match.");
    expect(result).toHaveTextContent("New: 0 · already stored: 1 · conflicting: 1.");
    const conflict = result.querySelector('[data-status="conflict"]')!;
    expect(conflict).toHaveTextContent("speaking:prompt:sp-invitation-reponse:take:1 (transcripts) — keep the stored record (records are never overwritten); the file's version would be skipped.");
    expect(result).toHaveTextContent("Nothing was written.");
    const posts = calls.filter((c) => c.method === "POST");
    expect(posts).toEqual([{ method: "POST", url: "/api/learning-history/import-preview", body: text }]);
  });

  it("says what is and is not exported (R6-WB-039)", () => {
    serve();
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Export or check your learning history…" }));
    expect(
      screen.getByText("Exported: Listening lessons, Speaking takes, Writing drafts and Mistake Notebook records. Only when you tick them: your everyday questions (every learning entry, Mistake Notebook records included; their original text is a further box) and your saved vocabulary (each term with its Concept's identity). Not exported: analyses and the Concept catalogue."),
    ).toBeInTheDocument();
  });

  it("does not show per-line results as trustworthy when the file failed its integrity check (R6-WB-045)", async () => {
    serve({
      ...checked,
      integrity: "corrupted",
      problems: ["the records do not match the footer's SHA-256: the file was changed after export"],
      rows: checked.rows.map((r) => ({ ...r, status: "untrusted", fields: [], resolution: "server text" })),
      new: 0, same: 0, conflicts: 0, untrusted: 2,
    });
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Export or check your learning history…" }));
    fireEvent.change(screen.getByLabelText("Export file"), { target: { files: [new File(["x"], "edited.ndjson")] } });
    const result = await screen.findByRole("group", { name: "File check" });
    expect(result).toHaveAttribute("data-integrity", "corrupted");
    expect(result).toHaveTextContent("Not compared: the file failed its integrity check, so none of its 2 lines can be trusted. Export again from the source.");
    expect(result).not.toHaveTextContent("already stored");
    expect(result.querySelector('[data-status="same"]')).toBeNull();
    expect(result.querySelectorAll('[data-status="untrusted"]')).toHaveLength(2);
    expect(result.querySelector('[data-status="untrusted"]')).toHaveTextContent("not compared");
    expect(result).toHaveTextContent("Nothing was written.");
  });
});

describe("FLHXHist008: an export too large for the page's own check", () => {
  const max = 8 * 1024 * 1024;
  const show = async () => {
    fireEvent.click(screen.getByRole("button", { name: /Export or check your learning history…|导出或检查你的学习记录…/ }));
    fireEvent.click(screen.getByRole("button", { name: /Preview the export|预览导出/ }));
    return screen.findByRole("group", { name: /Export preview|导出预览/ });
  };
  afterEach(() => window.localStorage.clear());

  it.each([
    ["en", `This export is ${max + 1} bytes, but the app's check below reads at most ${max} bytes, so it cannot check this file. You can still download it.`],
    ["zh-CN", `此导出有 ${max + 1} 字节，而下方的应用检查最多读取 ${max} 字节，因此无法检查这个文件。仍然可以下载。`],
  ])("says so with both sizes (%s) and still offers both downloads", async (locale, note) => {
    window.localStorage.setItem("flh.ui-locale.v1", locale);
    serve(checked, { bytes: max + 1, check_max_bytes: max });
    renderPanel();
    const region = await show();
    expect(within(region).getByRole("note")).toHaveTextContent(note);
    expect(within(region).getAllByRole("link")).toHaveLength(2);
  });

  it.each([
    ["exactly the limit", { bytes: max, check_max_bytes: max }],
    ["a small export", { bytes: 1234, check_max_bytes: max }],
    ["a server that gives no limit", { bytes: max + 1 }],
  ])("shows no note for %s", async (_name, size) => {
    serve(checked, size);
    renderPanel();
    const region = await show();
    expect(within(region).queryByRole("note")).toBeNull();
    expect(region).not.toHaveTextContent("at most");
  });
});

describe("FLHXHist009: kinds the check did not compare", () => {
  afterEach(() => window.localStorage.clear());
  const check = async (result: HistoryImportPreview) => {
    serve(result);
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /Export or check your learning history…|导出或检查你的学习记录…/ }));
    fireEvent.change(screen.getByLabelText(/Export file|导出文件/, { selector: "input" }), { target: { files: [new File(["x"], "newer.ndjson")] } });
    return screen.findByRole("group", { name: /File check|文件检查/ });
  };

  it.each([
    ["en", "Not compared with what is stored, whatever status their lines show: concept, review_plan (file revision 3)."],
    ["zh-CN", "以下类型没有与已存储的内容比较（无论其各行显示什么状态）：concept, review_plan（文件修订版 3）。"],
  ])("names them and the file's revision (%s)", async (locale, note) => {
    window.localStorage.setItem("flh.ui-locale.v1", locale);
    const result = await check({ ...checked, revision: 3, uncompared_kinds: ["concept", "review_plan"] });
    expect(within(result).getByRole("note")).toHaveTextContent(note);
    // The server's statuses are shown as before.
    expect(result.querySelectorAll('[data-status="same"]')).toHaveLength(1);
    expect(result.querySelectorAll('[data-status="conflict"]')).toHaveLength(1);
  });

  it.each([
    ["an empty list", { revision: 2, uncompared_kinds: [] }],
    ["a server that gives none", {}],
  ])("adds nothing for %s", async (_name, extra) => {
    const result = await check({ ...checked, ...extra });
    expect(within(result).queryByRole("note")).toBeNull();
    expect(result).not.toHaveTextContent("revision");
  });
});

describe("HIST-D2: the message for a changed file", () => {
  afterEach(() => window.localStorage.clear());
  // Here the checksum matches: only the header was changed. The message must be
  // true for every cause, so it points at the problems listed under it.
  const problem = "the header says included.entries is false, but the file holds what it covers: the file was changed after export";

  it.each([
    ["en", "edited.ndjson (learning_history_export_v1) was changed after export: see the problems listed.", "Export again from the source."],
    ["zh-CN", "edited.ndjson（learning_history_export_v1）在导出后被修改：见下列问题。", "请从来源重新导出。"],
  ])("says it was changed, lists why and says what to do (%s)", async (locale, message, action) => {
    window.localStorage.setItem("flh.ui-locale.v1", locale);
    serve({
      ...checked,
      integrity: "corrupted",
      problems: [problem],
      rows: checked.rows.map((r) => ({ ...r, status: "untrusted", fields: [], resolution: "server text" })),
      new: 0, same: 0, conflicts: 0, untrusted: 2,
    });
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /Export or check your learning history…|导出或检查你的学习记录…/ }));
    fireEvent.change(screen.getByLabelText(/Export file|导出文件/, { selector: "input" }), { target: { files: [new File(["x"], "edited.ndjson")] } });
    const result = await screen.findByRole("group", { name: /File check|文件检查/ });
    expect(within(result).getByRole("status").textContent).toBe(message);
    expect(within(result).getByText(problem)).toBeInTheDocument();
    expect(result).toHaveTextContent(action);
    expect(result).not.toHaveTextContent(/checksum does not match|校验和不一致/);
  });
});

// The three revision-2 options the server already reads (entries, entry_texts,
// vocabulary). The fake echoes the choices the way the server's header does.
describe("History export: everyday questions, their original text and saved vocabulary", () => {
  afterEach(() => window.localStorage.clear());

  function serveSections() {
    const calls: string[] = [];
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), "http://localhost");
      calls.push(url.pathname + url.search);
      const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
      if (url.pathname !== "/api/learning-history/export-preview") return json(404, { error: "not found" });
      const on = (k: string) => url.searchParams.get(k) === "true";
      if (on("entry_texts") && !on("entries")) return json(400, { error: "entry_texts needs entries=true" });
      const base = preview(on("transcripts"), on("notes"));
      return json(200, {
        ...base,
        header: {
          ...base.header,
          included: { ...base.header.included, entries: on("entries"), entry_texts: on("entry_texts"), vocabulary: on("vocabulary") },
          counts: { ...base.header.counts, ...(on("entries") ? { entry: 7 } : {}), ...(on("vocabulary") ? { vocabulary_term: 4 } : {}) },
          // 7 questions, 2 of them with a context too: 7 records have omitted text.
          omitted_texts: { ...base.header.omitted_texts, ...(on("entries") && !on("entry_texts") ? { entry_original_input: 7, entry_original_context: 2 } : {}) },
        },
      });
    }) as unknown as typeof fetch;
    return calls;
  }

  const PREVIEW = "/api/learning-history/export-preview";
  const DOWNLOAD = "/api/learning-history/export";
  const open = () => fireEvent.click(screen.getByRole("button", { name: /Export or check your learning history…|导出或检查你的学习记录…/ }));
  const box = (name: RegExp) => screen.getByRole("checkbox", { name });
  const questions = () => box(/^Everyday questions$/);
  const originals = () => box(/^Original text of those questions/);
  const vocabulary = () => box(/^Saved vocabulary$/);
  const region = () => screen.getByRole("group", { name: "Export preview" });
  const hrefs = () => within(region()).getAllByRole("link").map((a) => a.getAttribute("href"));
  const run = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Preview the export" }));
    await screen.findByRole("group", { name: "Export preview" });
  };

  // Golden URLs recorded from 7fbad5e: with no new box ticked, nothing changes.
  it.each([
    [false, false, "", "?format=text"],
    [true, false, "?transcripts=true", "?transcripts=true&format=text"],
    [false, true, "?notes=true", "?notes=true&format=text"],
    [true, true, "?transcripts=true&notes=true", "?transcripts=true&notes=true&format=text"],
  ])("keeps the three URLs byte for byte with no new option (transcripts %s, notes %s)", async (transcripts, notes, query, textQuery) => {
    const calls = serveSections();
    renderPanel();
    open();
    if (transcripts) fireEvent.click(box(/^Speaking transcripts$/));
    if (notes) fireEvent.click(box(/^Notes and drafts/));
    await run();
    expect(calls).toEqual([PREVIEW + query]);
    expect(hrefs()).toEqual([DOWNLOAD + query, DOWNLOAD + textQuery]);
  });

  it("offers the three options unticked, and asks for the questions with entries=true", async () => {
    const calls = serveSections();
    renderPanel();
    open();
    for (const b of [questions(), originals(), vocabulary()]) expect(b).not.toBeChecked();
    fireEvent.click(questions());
    await run();
    expect(calls).toEqual([`${PREVIEW}?entries=true`]);
    expect(hrefs()).toEqual([`${DOWNLOAD}?entries=true`, `${DOWNLOAD}?entries=true&format=text`]);
  });

  it("does not let the original text be chosen without the questions", async () => {
    const calls = serveSections();
    renderPanel();
    open();
    await run();
    expect(originals()).toHaveAttribute("aria-disabled", "true");
    expect(originals()).toHaveAccessibleDescription("Tick Everyday questions first.");
    // It must also look unavailable, not only say so to a screen reader.
    expect(originals().closest("label")).toHaveStyle({ opacity: "0.55", cursor: "not-allowed" });
    fireEvent.click(originals());
    expect(originals()).not.toBeChecked();
    expect(calls).toEqual([PREVIEW]);
    fireEvent.click(questions());
    expect(originals()).not.toHaveAttribute("aria-disabled", "true");
    expect(originals()).not.toBeChecked();
    expect(originals()).not.toHaveAccessibleDescription();
    expect(originals().closest("label")).not.toHaveStyle({ opacity: "0.55" });
  });

  it("adds entry_texts=true only on request, and clears it with the questions", async () => {
    const calls = serveSections();
    renderPanel();
    open();
    await run();
    fireEvent.click(questions());
    await waitFor(() => expect(region().querySelector('[data-text="entry_texts"]')).toHaveTextContent("omitted: 7 records have this text, not selected"));
    fireEvent.click(originals());
    expect(originals()).toBeChecked();
    await waitFor(() => expect(region().querySelector('[data-text="entry_texts"]')?.textContent).toBe("included"));
    expect(hrefs()).toEqual([`${DOWNLOAD}?entries=true&entry_texts=true`, `${DOWNLOAD}?entries=true&entry_texts=true&format=text`]);
    fireEvent.click(questions());
    expect(originals()).not.toBeChecked();
    await waitFor(() => expect(hrefs()).toEqual([DOWNLOAD, `${DOWNLOAD}?format=text`]));
    // Ticking the questions again does not bring the original text back.
    fireEvent.click(questions());
    expect(originals()).not.toBeChecked();
    await waitFor(() => expect(calls).toHaveLength(5));
    expect(calls).toEqual([PREVIEW, `${PREVIEW}?entries=true`, `${PREVIEW}?entries=true&entry_texts=true`, PREVIEW, `${PREVIEW}?entries=true`]);
  });

  it("never sends entry_texts without entries, whatever the options object says", () => {
    const odd = { transcripts: false, notes: false, entries: false, entryTexts: true };
    expect(api.historyExportUrl(odd)).toBe(DOWNLOAD);
    expect(api.historyExportUrl(odd, "text")).toBe(`${DOWNLOAD}?format=text`);
  });

  it("asks for saved vocabulary with vocabulary=true", async () => {
    const calls = serveSections();
    renderPanel();
    open();
    fireEvent.click(vocabulary());
    await run();
    expect(calls).toEqual([`${PREVIEW}?vocabulary=true`]);
    expect(hrefs()).toEqual([`${DOWNLOAD}?vocabulary=true`, `${DOWNLOAD}?vocabulary=true&format=text`]);
  });

  it("lists the two new kinds only when asked for", async () => {
    serveSections();
    renderPanel();
    open();
    await run();
    const kinds = () => [...region().querySelectorAll("[data-kind]")].map((e) => e.getAttribute("data-kind"));
    expect(kinds()).toEqual(["listening_material", "speaking_take", "writing_draft", "notebook_record"]);
    expect(region().querySelector('[data-text="entry_texts"]')).toBeNull();
    fireEvent.click(questions());
    fireEvent.click(vocabulary());
    await waitFor(() => expect(region().querySelector('[data-kind="vocabulary_term"]')).toHaveTextContent("Saved vocabulary terms: 4"));
    expect(region().querySelector('[data-kind="entry"]')).toHaveTextContent("Everyday questions: 7");
    // The notes line still counts only the notes' own texts.
    expect(region().querySelector('[data-text="notes"]')).toHaveTextContent("omitted: 3 records have this text, not selected");
  });

  it.each([
    ["en", "Exported: Listening lessons, Speaking takes, Writing drafts and Mistake Notebook records. Only when you tick them: your everyday questions (every learning entry, Mistake Notebook records included; their original text is a further box) and your saved vocabulary (each term with its Concept's identity). Not exported: analyses and the Concept catalogue.", ["Everyday questions", "Original text of those questions (what you typed and its context; includes your Mistake Notebook words, even when the notes box is unticked)", "Saved vocabulary"], "Tick Everyday questions first."],
    ["zh-CN", "导出内容：听力课、口语录音、写作稿和错题本记录。勾选后才导出：日常问题（即全部学习条目，含错题记录；问题原文另勾）和收藏的词汇（每个词带其 Concept 的身份信息）。不导出：分析和 Concept 目录。", ["日常问题", "问题原文（你输入的内容及其上下文；包括你的错题本文字，即使没勾“笔记和草稿”）", "收藏的词汇"], "请先勾选“日常问题”。"],
  ])("says what is exported on request and what never is (%s)", (locale, scope, labels, first) => {
    window.localStorage.setItem("flh.ui-locale.v1", locale);
    serveSections();
    renderPanel();
    open();
    expect(screen.getByText(scope)).toBeInTheDocument();
    for (const l of labels) expect(screen.getByRole("checkbox", { name: l })).not.toBeChecked();
    expect(screen.getByText(first)).toBeInTheDocument();
  });

  it("keeps the choices out of browser storage", async () => {
    serveSections();
    renderPanel();
    open();
    const write = vi.spyOn(Storage.prototype, "setItem");
    fireEvent.click(questions());
    fireEvent.click(originals());
    fireEvent.click(vocabulary());
    await run();
    expect(write).not.toHaveBeenCalled();
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });
});

// A slow earlier preview must not replace a later one: the download links
// follow the boxes, so the preview has to describe the same choices.
describe("History export: previews that answer out of order", () => {
  function held() {
    const waiting: { url: URL; answer: (r: Response) => void }[] = [];
    globalThis.fetch = vi.fn(
      (input: string | URL | Request) =>
        new Promise<Response>((answer) => waiting.push({ url: new URL(String(input), "http://localhost"), answer })),
    ) as unknown as typeof fetch;
    const reply = async (i: number, status = 200) => {
      const on = (k: string) => waiting[i].url.searchParams.get(k) === "true";
      const base = preview(on("transcripts"), on("notes"));
      const body = status === 200 ? { ...base, header: { ...base.header, included: { ...base.header.included, entries: on("entries"), entry_texts: on("entry_texts") } } } : { error: "late failure" };
      await act(async () => {
        waiting[i].answer(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
        await new Promise((r) => setTimeout(r, 0));
      });
    };
    return { waiting, reply };
  }
  const start = () => {
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Export or check your learning history…" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Everyday questions" }));
    fireEvent.click(screen.getByRole("button", { name: "Preview the export" }));
    // On, with the original text, before the first answer arrives.
    fireEvent.click(screen.getByRole("checkbox", { name: /^Original text of those questions/ }));
  };

  it.each([
    ["answer", 200],
    ["failure", 500],
  ])("keeps the latest choices' preview when an earlier %s arrives last", async (_name, status) => {
    const { waiting, reply } = held();
    start();
    expect(waiting.map((w) => w.url.search)).toEqual(["?entries=true", "?entries=true&entry_texts=true"]);
    await reply(1);
    await reply(0, status);
    expect(screen.queryByRole("alert")).toBeNull();
    const region = screen.getByRole("group", { name: "Export preview" });
    expect(region.querySelector('[data-text="entry_texts"]')?.textContent).toBe("included");
    expect(within(region).getByRole("link", { name: "Download .ndjson" })).toHaveAttribute("href", "/api/learning-history/export?entries=true&entry_texts=true");
  });
});
