// DF-001 (FLHR42 day-walk #9): an empty Review Today says where saved words are
// (Vocabulary) and opens it. What Review Today lists does not change: saved
// words never enter its queue (docs/contracts/review-today.md).
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

describe("Review Today, empty: one line that says where saved words and mistakes are (DF-001, ST-008)", () => {
  const lines = {
    "nothing yet": "Nothing to review yet. Words you save go to Vocabulary and mistakes to the Mistake Notebook; a mistake comes here once you mark it for retry.",
    "all done": "Nothing needs reviewing right now. Your saved words are in Vocabulary and your saved mistakes in the Mistake Notebook; a mistake comes here once you mark it for retry.",
  } as const;
  it.each([["nothing yet", none], ["all done", some]] as const)("%s: one line, with Vocabulary and the Mistake Notebook as links (English)", async (name, history) => {
    const paths = serve(history);
    const props = renderPage();
    const box = await waitFor(() => {
      const el = document.querySelector(".today-empty");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    // One line of words, no second sentence under it, and never "All done" while mistakes wait unmarked.
    const paragraphs = box.querySelectorAll("p");
    expect(paragraphs).toHaveLength(1);
    expect(paragraphs[0].textContent).toBe(lines[name]);
    expect(box.textContent).not.toMatch(/All done/);
    fireEvent.click(within(paragraphs[0] as HTMLElement).getByRole("button", { name: "Vocabulary" }));
    expect(props.onOpenVocabulary).toHaveBeenCalledTimes(1);
    expect(props.onShow).not.toHaveBeenCalled();
    fireEvent.click(within(paragraphs[0] as HTMLElement).getByRole("button", { name: "Mistake Notebook" }));
    expect(props.onShow).toHaveBeenCalledWith("notebook");
    // Saved words are only named, never read into Review Today.
    expect(paths.some((p) => p.startsWith("/api/vocabulary"))).toBe(false);
  });

  it.each([["nothing yet", none], ["all done", some]])("%s: one line with both links (简体中文)", async (_name, history) => {
    await loadCatalog("zh-CN");
    serve(history);
    const props = renderPage("zh-CN");
    const vocab = await screen.findByRole("button", { name: "词汇" });
    const line = vocab.closest("p")!;
    expect(line.closest(".today-empty")!.querySelectorAll("p")).toHaveLength(1);
    expect(line.textContent).toMatch(/你保存的词在词汇里，错题在错题本里；错题标记为重练后会出现在这里。$/);
    expect(line.textContent).not.toMatch(/[{}]/);
    fireEvent.click(vocab);
    expect(props.onOpenVocabulary).toHaveBeenCalledTimes(1);
    fireEvent.click(within(line as HTMLElement).getByRole("button", { name: "错题本" }));
    expect(props.onShow).toHaveBeenCalledWith("notebook");
  });
});
