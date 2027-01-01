// DF-002 (FLHR42 day-walk #10): the end of a starter course day's reading
// offers that same day's listening and writing, in both UI languages.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider, loadCatalog } from "../i18n";
import { lessonView } from "../test/readingFixture";
import type { StarterCourse } from "../api/starter";
import { Reading } from "./Reading";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.removeItem("flh.ui-locale.v1");
});

const starterLesson = (id: number, pack: string | null) => {
  const base = lessonView();
  return lessonView({ lesson: { ...base.lesson, id, pack_passage_id: pack } });
};

const course = (): StarterCourse => ({
  pack: "flh_starter_course_v1",
  source: { kind: "machine_authored", notice_en: "", notice_zh: "" },
  imported: 45,
  total: 45,
  days: Array.from({ length: 15 }, (_, i) => ({
    day: i + 1, level: "A2", theme_en: `Theme ${i + 1}`, theme_zh: `主题 ${i + 1}`, done: false,
    reading: { title: `Jour ${i + 1} · Lecture`, lesson_id: 40 + i, last_activity_at: null },
    listening: { title: `Jour ${i + 1} · Écoute`, material_id: 60 + i, last_activity_at: null },
    writing: { title: `Jour ${i + 1} · Écrire`, task_id: i === 2 ? null : 80 + i, last_activity_at: null },
  })),
});

function serve(lesson: ReturnType<typeof starterLesson>, starter: "ok" | "fail" = "ok") {
  const paths: string[] = [];
  globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
    const p = new URL(String(input), "http://localhost").pathname;
    paths.push(p);
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (p === `/api/reading/lessons/${lesson.lesson.id}`) return json(200, { ...lesson, generation: { enabled: false, generator: null } });
    if (p === "/api/starter-course") return starter === "ok" ? json(200, course()) : json(503, { error: "unavailable" });
    if (p === "/api/reading/lessons") return json(200, { generation: { enabled: false, generator: null }, lessons: [] });
    if (p === "/api/reading/examples") return json(200, { pack: "p", notice: "n", examples: [] });
    return json(404, { error: "not found" });
  }) as unknown as typeof fetch;
  return paths;
}

function open(lessonId: number, locale?: "zh-CN") {
  if (locale) localStorage.setItem("flh.ui-locale.v1", locale);
  const onOpenStarter = vi.fn();
  render(
    <LocaleProvider>
      <Reading openRequest={{ lessonId, nonce: 1 }} onOpenStarter={onOpenStarter} />
    </LocaleProvider>,
  );
  return onOpenStarter;
}

describe("Reading: the end of a starter day's reading leads to that day's listening and writing (DF-002)", () => {
  it("offers day 1's listening and writing after the lesson (English)", async () => {
    serve(starterLesson(40, "flh_starter_course_v1/d01-reading"));
    const onOpen = open(40);
    const next = await screen.findByRole("region", { name: "Next on day 1" });
    expect(within(next).getByText("That was the reading of day 1. The other parts of the same day:")).toBeInTheDocument();
    // At the end of the lesson: after the exercise.
    const exercise = screen.getByRole("region", { name: "Reading exercise" });
    expect(exercise.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(within(next).getByRole("button", { name: "Open the listening of day 1" }));
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ skill: "listening", id: 60, title: "Jour 1 · Écoute" }));
    fireEvent.click(within(next).getByRole("button", { name: "Open the writing task of day 1" }));
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ skill: "writing", id: 80, title: "Jour 1 · Écrire" }));
  });

  it("says it in Chinese too", async () => {
    await loadCatalog("zh-CN");
    serve(starterLesson(41, "flh_starter_course_v1/d02-reading"));
    open(41, "zh-CN");
    const next = await screen.findByRole("region", { name: "第 2 天接下来" });
    expect(within(next).getByText("这是第 2 天的阅读。同一天的其他部分：")).toBeInTheDocument();
    expect(within(next).getByRole("button", { name: "打开第 2 天的听力" })).toBeInTheDocument();
    expect(within(next).getByRole("button", { name: "打开第 2 天的写作任务" })).toBeInTheDocument();
  });

  it("offers only the parts that are still stored (day 3's writing was removed)", async () => {
    serve(starterLesson(42, "flh_starter_course_v1/d03-reading"));
    open(42);
    const next = await screen.findByRole("region", { name: "Next on day 3" });
    expect(within(next).getByRole("button", { name: "Open the listening of day 3" })).toBeInTheDocument();
    expect(within(next).queryByRole("button", { name: "Open the writing task of day 3" })).toBeNull();
  });

  it("shows nothing for a lesson that is not a starter reading, and asks nothing about the course", async () => {
    const paths = serve(starterLesson(7, "flh_reading_pack_v1/rd-email-chaudiere"));
    open(7);
    await screen.findByRole("region", { name: "Reading exercise" });
    expect(screen.queryByRole("region", { name: /Next on day/ })).toBeNull();
    expect(paths).not.toContain("/api/starter-course");
  });

  it("shows nothing when the course cannot be read (the lesson itself is unchanged)", async () => {
    const paths = serve(starterLesson(40, "flh_starter_course_v1/d01-reading"), "fail");
    open(40);
    await screen.findByRole("region", { name: "Reading exercise" });
    await waitFor(() => expect(paths).toContain("/api/starter-course"));
    expect(screen.queryByRole("region", { name: /Next on day/ })).toBeNull();
  });
});
