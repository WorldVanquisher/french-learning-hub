import { describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { LocaleProvider, loadCatalog } from "../i18n";
import type { StarterCourse as Course } from "../api/starter";
import { StarterCourse } from "./StarterCourse";

function course(imported: boolean, done: number[] = []): Course {
  const at = (day: number) => (done.includes(day) ? `2026-12-${String(10 + day).padStart(2, "0")}T09:00:00Z` : null);
  const days = Array.from({ length: 15 }, (_, i) => ({
    day: i + 1,
    level: i < 6 ? "A2" : "B1",
    theme_en: `Theme ${i + 1}`,
    theme_zh: `主题 ${i + 1}`,
    done: done.includes(i + 1),
    reading: { title: `Jour ${i + 1} · Lecture`, lesson_id: imported ? 100 - i : null, last_activity_at: null },
    listening: { title: `Jour ${i + 1} · Écoute`, material_id: imported ? 200 - i : null, last_activity_at: null },
    writing: { title: `Jour ${i + 1} · Écrire`, task_id: imported ? 300 - i : null, last_activity_at: at(i + 1) },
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
    // W2A-003: the hint names the Listening button by its label.
    expect(screen.getByText(/use “Read the whole text aloud” under Local voice/)).toBeTruthy();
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

  // D4: Home remembers the day. N is the first day the learner has not worked on yet
  // (derived by the server from saved rows: a writing version, a saved mistake, a saved word).
  it("continues with the first day not worked on yet and ticks the days worked on", async () => {
    const { onOpen } = setup(course(true, [1, 2, 4]));
    const go = await screen.findByRole("button", { name: "Continue with day 3" });
    expect(screen.queryByRole("button", { name: "Start day 1" })).toBeNull();
    fireEvent.click(go);
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ skill: "reading", id: 98 }));
    const days = screen.getAllByRole("listitem");
    const ticked = days.filter((li) => li.querySelector(".starter-done")).map((li) => li.textContent?.match(/Day (\d+)/)?.[1]);
    expect(ticked).toEqual(["1", "2", "4"]);
    expect(days[0]).toHaveTextContent("✓ worked on");
    // W2A-003: "on that day" read as a calendar day; the tick is per lesson day.
    expect(screen.getByText(/✓ = in that day's reading, listening or writing you saved a word, a mistake or a writing version/)).toBeTruthy();
  });

  it("before any work says Start day 1 and ticks nothing", async () => {
    setup(course(true));
    expect(await screen.findByRole("button", { name: "Start day 1" })).toBeTruthy();
    expect(document.querySelector(".starter-done")).toBeNull();
  });

  it("skips a day whose records were removed, and says when every day was worked on", async () => {
    const removed = course(true, [1]);
    removed.days[1] = { ...removed.days[1], reading: { ...removed.days[1].reading, lesson_id: null }, listening: { ...removed.days[1].listening, material_id: null }, writing: { ...removed.days[1].writing, task_id: null } };
    const { onOpen } = setup(removed);
    fireEvent.click(await screen.findByRole("button", { name: "Continue with day 3" }));
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ skill: "reading", id: 98 }));
    cleanup();
    setup(course(true, Array.from({ length: 15 }, (_, i) => i + 1)));
    expect(await screen.findByText("You have worked on all 15 days. Open any day below to go back to it.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Continue with day/ })).toBeNull();
  });

  it("after Remove kept only the days worked on, it does not say every day was worked on", async () => {
    // Remove keeps a record the learner worked on and deletes the rest: here only
    // day 3's writing is left, so no stored day remains to continue with.
    const kept = course(true, [3]);
    kept.imported = 1;
    kept.days = kept.days.map((d) => ({
      ...d,
      reading: { ...d.reading, lesson_id: null },
      listening: { ...d.listening, material_id: null },
      writing: { ...d.writing, task_id: d.day === 3 ? d.writing.task_id : null },
    }));
    setup(kept);
    expect(await screen.findByRole("button", { name: "Add the missing starter items" })).toBeTruthy();
    expect(screen.queryByText(/You have worked on all/)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Continue with day/ })).toBeNull();
    expect(document.querySelectorAll(".starter-done")).toHaveLength(1);
  });

  it("says the same in Chinese", async () => {
    await loadCatalog("zh-CN");
    setup(course(true, [1, 2]), "zh-CN");
    expect(await screen.findByRole("button", { name: "继续第 3 天" })).toBeTruthy();
    expect(screen.getByText(/✓ = 在这一天的阅读、听力或写作里，你收藏过词、存过错题或保存过写作版本/)).toBeTruthy();
    expect(screen.getAllByText("✓ 做过")).toHaveLength(2);
    // The hint names the Listening section and button by their Chinese labels.
    expect(screen.getByText(/请用“本机语音”下的“朗读全文”/)).toBeTruthy();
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

// DF-003 (FLHR42 day-walk #11): before "Continue with day N+1", Home says what is
// still to do on a day worked on. What counts as worked on does not change: the
// server's `done` and each part's `last_activity_at`.
describe("StarterCourse: what is left on a day worked on (DF-003)", () => {
  // Day 1: only the reading has an action (a saved word); listening and writing have none.
  const readingOnly = (): Course => {
    const c = course(true, [1]);
    c.days[0] = { ...c.days[0], reading: { ...c.days[0].reading, last_activity_at: "2026-12-11T09:00:00Z" }, writing: { ...c.days[0].writing, last_activity_at: null } };
    return c;
  };

  it("says day 1 still has the listening and the writing, before offering day 2 (English)", async () => {
    const { onOpen } = setup(readingOnly());
    const left = await screen.findByText("Day 1 still has the listening and the writing to do.");
    const next = screen.getByRole("button", { name: "Continue with day 2" });
    // The sentence comes first, then the next day.
    expect(left.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const group = within(left.closest("p")!);
    fireEvent.click(group.getByRole("button", { name: "Listening" }));
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ skill: "listening", id: 200 }));
    fireEvent.click(group.getByRole("button", { name: "Writing" }));
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ skill: "writing", id: 300 }));
    expect(group.queryByRole("button", { name: "Reading" })).toBeNull();
  });

  it("says it in Chinese too", async () => {
    await loadCatalog("zh-CN");
    setup(readingOnly(), "zh-CN");
    const left = await screen.findByText("第 1 天还有听力和写作没做。");
    expect(within(left.closest("p")!).getByRole("button", { name: "听力" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "继续第 2 天" })).toBeTruthy();
  });

  it("names the part left when one is, and nothing when every part of the day has an action", async () => {
    setup(course(true, [1])); // day 1: only the writing has an action
    expect(await screen.findByText("Day 1 still has the reading and the listening to do.")).toBeTruthy();
    cleanup();
    const c = course(true, [1]);
    c.days[0] = { ...c.days[0], reading: { ...c.days[0].reading, last_activity_at: "2026-12-11T09:00:00Z" }, listening: { ...c.days[0].listening, last_activity_at: "2026-12-11T09:05:00Z" } };
    setup(c);
    expect(await screen.findByRole("button", { name: "Continue with day 2" })).toBeTruthy();
    expect(screen.queryByText(/still has/)).toBeNull();
  });

  it("the done rule is the server's: a day not marked done gets no sentence, and an older server (no last_activity_at) gets none", async () => {
    const c = course(true, []);
    setup(c);
    expect(await screen.findByRole("button", { name: "Start day 1" })).toBeTruthy();
    expect(screen.queryByText(/still has/)).toBeNull();
    cleanup();
    const old = course(true, [1]);
    old.days = old.days.map((d) => ({ ...d, reading: { title: d.reading.title, lesson_id: d.reading.lesson_id }, listening: { title: d.listening.title, material_id: d.listening.material_id }, writing: { ...d.writing } })); // only the writing says when it had an action
    setup(old);
    expect(await screen.findByRole("button", { name: "Continue with day 2" })).toBeTruthy();
    expect(screen.queryByText(/still has/)).toBeNull();
  });
});
