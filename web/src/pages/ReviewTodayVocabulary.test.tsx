// DF-001 (FLHR42 day-walk #9): an empty Review Today says where saved words are
// (Vocabulary) and opens it. What Review Today lists does not change: saved
// words never enter its queue (docs/contracts/review-today.md).
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider, loadCatalog } from "../i18n";
import type { ReviewToday as ReviewTodayData } from "../types/reviewToday";
import { ReviewToday } from "./ReviewToday";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.removeItem("flh.ui-locale.v1");
});

function serve(history: ReviewTodayData["history"]) {
  const paths: string[] = [];
  globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input), "http://localhost");
    paths.push(url.pathname);
    const body = url.pathname === "/api/review-today"
      ? { schema_version: "review_today_v1", generated_at: "t", items: [], history, sources: { speaking: true, notebook: true } }
      : { error: "not found" };
    return new Response(JSON.stringify(body), { status: url.pathname === "/api/review-today" ? 200 : 404, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  return paths;
}

function renderPage(locale?: "zh-CN") {
  if (locale) localStorage.setItem("flh.ui-locale.v1", locale);
  const props = { onOpenSpeaking: vi.fn(), onOpenSource: vi.fn(), onShow: vi.fn(), onOpenVocabulary: vi.fn() };
  render(
    <LocaleProvider>
      <ReviewToday {...props} />
    </LocaleProvider>,
  );
  return props;
}

const none = { notebook_items: 0, speaking_exercises: 0, speaking_takes: 0 };
const some = { notebook_items: 2, speaking_exercises: 1, speaking_takes: 3 };

describe("Review Today, empty: where saved words are (DF-001)", () => {
  it.each([["nothing yet", none], ["all done", some]])("%s: names Vocabulary and opens it (English)", async (_name, history) => {
    const paths = serve(history);
    const props = renderPage();
    expect(await screen.findByText("Words you save are kept in Vocabulary, and mistakes you save in the Mistake Notebook; a mistake comes here once you mark it for retry.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open Vocabulary" }));
    expect(props.onOpenVocabulary).toHaveBeenCalledTimes(1);
    expect(props.onShow).not.toHaveBeenCalled();
    // The same line also leads to the saved mistakes (one notebook button per state).
    fireEvent.click(screen.getByRole("button", { name: "Open the Mistake Notebook" }));
    expect(props.onShow).toHaveBeenCalledWith("notebook");
    // Saved words are only named, never read into Review Today.
    expect(paths.some((p) => p.startsWith("/api/vocabulary"))).toBe(false);
  });

  it.each([["nothing yet", none], ["all done", some]])("%s: names Vocabulary and opens it (简体中文)", async (_name, history) => {
    await loadCatalog("zh-CN");
    serve(history);
    const props = renderPage("zh-CN");
    expect(await screen.findByText("收藏的词在“词汇”里，存下的错题在错题本里；错题标记为要重练后才会出现在这里。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "打开词汇" }));
    expect(props.onOpenVocabulary).toHaveBeenCalledTimes(1);
  });
});
