import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LocaleProvider, loadCatalog } from "../i18n";
import type { StarterCourse as Course } from "../api/starter";
import { StarterCourse } from "./StarterCourse";

function course(imported: boolean): Course {
  const days = Array.from({ length: 15 }, (_, i) => ({
    day: i + 1,
    level: i < 6 ? "A2" : "B1",
    theme_en: `Theme ${i + 1}`,
    theme_zh: `主题 ${i + 1}`,
    reading: { title: `Jour ${i + 1} · Lecture`, lesson_id: imported ? 100 - i : null },
    listening: { title: `Jour ${i + 1} · Écoute`, material_id: imported ? 200 - i : null },
    writing: { title: `Jour ${i + 1} · Écrire`, task_id: imported ? 300 - i : null },
  }));
  return { pack: "flh_starter_course_v1", source: { kind: "machine_authored", notice_en: "", notice_zh: "" }, imported: imported ? 45 : 0, total: 45, days };
}

function setup(start: Course, locale?: "zh-CN") {
  if (locale) localStorage.setItem("flh.ui-locale.v1", locale);
  else localStorage.removeItem("flh.ui-locale.v1");
  const api = {
    getStarterCourse: vi.fn(async () => start),
    importStarterCourse: vi.fn(async () => ({ ...course(true), added: 45, already_present: 0 })),
    removeStarterCourse: vi.fn(async () => ({ ...course(false), removed: Array(44).fill("k"), kept: ["flh_starter_course_v1/d01-writing"] })),
  };
  const onOpen = vi.fn();
  render(
    <LocaleProvider>
      <StarterCourse onOpen={onOpen} api={api} />
    </LocaleProvider>,
  );
  return { api, onOpen };
}

describe("StarterCourse on Home", () => {
  it("offers the course on an empty instance and labels it machine-written", async () => {
    const { api } = setup(course(false));
    const add = await screen.findByRole("button", { name: "Add the 15-day starter course" });
    expect(screen.getByText(/not official exam material/)).toBeTruthy();
    fireEvent.click(add);
    await waitFor(() => expect(api.importStarterCourse).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Added 45 starter items.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Start day 1" })).toBeTruthy();
    expect(screen.getAllByText("(machine-written, not an official exam)")).toHaveLength(15);
  });

  it("starts day 1 in Reading and opens each part of a day", async () => {
    const { onOpen } = setup(course(true));
    fireEvent.click(await screen.findByRole("button", { name: "Start day 1" }));
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ skill: "reading", id: 100 }));
    fireEvent.click(screen.getByRole("button", { name: "Open the listening of day 3" }));
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ skill: "listening", id: 198 }));
    fireEvent.click(screen.getByRole("button", { name: "Open the writing task of day 14" }));
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ skill: "writing", id: 287 }));
  });

  it("removes only after confirmation and reports what it kept", async () => {
    const { api } = setup(course(true));
    fireEvent.click(await screen.findByRole("button", { name: "Remove the starter course" }));
    expect(api.removeStarterCourse).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(await screen.findByText("Removed 44 starter items; kept 1 that you have worked on.")).toBeTruthy();
  });

  // Removal keeps a day only when learner work is stored against it (a saved draft, a new
  // version, a saved word or mistake, a report). The confirmation must not promise more:
  // text typed in a starter writing task but not saved is lost with the task, and a day where
  // the learner only did a dictation or a practice is removed.
  it("the confirmation says what is not kept (unsaved text, dictation-only and practice-only days)", async () => {
    setup(course(true));
    fireEvent.click(await screen.findByRole("button", { name: "Remove the starter course" }));
    const text = screen.getByRole("button", { name: "Remove" }).parentElement!.textContent!;
    expect(text).toMatch(/not save/);
    expect(text).toMatch(/only (did )?a dictation/);
    expect(text).toMatch(/practi[cs]e/);
    expect(text).not.toMatch(/drafts .*are kept/);
  });
  it("the Chinese confirmation says the same", async () => {
    await loadCatalog("zh-CN");
    setup(course(true), "zh-CN");
    fireEvent.click(await screen.findByRole("button", { name: "移除入门课程" }));
    const text = screen.getByRole("button", { name: "移除" }).parentElement!.textContent!;
    expect(text).toMatch(/没保存/);
    expect(text).toMatch(/只做过听写/);
    expect(text).toMatch(/练习/);
  });

  it("shows the source notice and the day themes in Chinese", async () => {
    await loadCatalog("zh-CN");
    setup(course(true), "zh-CN");
    expect(await screen.findByText(/不是官方考试材料/)).toBeTruthy();
    expect(screen.getByText(/第 2 天：主题 2/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "开始第 1 天" })).toBeTruthy();
  });

  it("shows nothing when the server has no starter course", async () => {
    const api = {
      getStarterCourse: vi.fn(async () => {
        throw new Error("503");
      }),
      importStarterCourse: vi.fn(),
      removeStarterCourse: vi.fn(),
    };
    const { container } = render(
      <LocaleProvider>
        <StarterCourse onOpen={() => {}} api={api as never} />
      </LocaleProvider>,
    );
    await waitFor(() => expect(api.getStarterCourse).toHaveBeenCalled());
    expect(container.querySelector(".starter-course")).toBeNull();
  });
});
