import { useEffect, useState } from "react";
import * as starterApi from "../api/starter";
import type { StarterCourse as Course, StarterDay } from "../api/starter";
import { useI18n } from "../i18n";
import type { ContinueItem } from "./ContinueLearning";

// Starter course on Home: machine-written daily practice for an empty
// instance, usable with every provider off. "Add" imports all days once (a
// second click adds nothing); "Start day 1" opens that day's reading lesson,
// and once the learner has worked on a day the button is "Continue with day N",
// N the first day not worked on yet (the server's derived `done`: a saved
// writing version, a saved mistake or a saved word on that day; never a score);
// days worked on are ticked; before that button, the latest day worked on that
// still has a part without any action says which parts (DF-003: the wording
// and order only; the parts come from the server's per-part last_activity_at,
// and a server without those fields shows no such sentence);
// "Remove" deletes the starter records not worked on and never the learner's
// own. Every day is labelled machine-written, not official exam material.

type Api = Pick<typeof starterApi, "getStarterCourse" | "importStarterCourse" | "removeStarterCourse">;

type Skill = "reading" | "listening" | "writing";
const SKILLS: Skill[] = ["reading", "listening", "writing"];

// One whole sentence per combination of parts left (no sentence assembled from fragments).
const LEFT_KEY = {
  reading: "home.starter.left.reading",
  listening: "home.starter.left.listening",
  writing: "home.starter.left.writing",
  "reading,listening": "home.starter.left.readingListening",
  "reading,writing": "home.starter.left.readingWriting",
  "listening,writing": "home.starter.left.listeningWriting",
} as const;

const partId = (d: StarterDay, skill: Skill) =>
  skill === "reading" ? d.reading.lesson_id : skill === "listening" ? d.listening.material_id : d.writing.task_id;

// partsLeft: the stored parts of a day that the server reports without any
// action (last_activity_at explicitly null; absent means an older server that
// does not say, so nothing is claimed).
function partsLeft(d: StarterDay): Skill[] {
  return SKILLS.filter((s) => partId(d, s) !== null && d[s].last_activity_at === null);
}

type Notice = { key: "home.starter.added"; count: number } | { key: "home.starter.removed"; removed: number; kept: number } | { key: "home.starter.failed" };

export function StarterCourse({ onOpen, api = starterApi }: { onOpen: (item: ContinueItem) => void; api?: Api }) {
  const { t, locale } = useI18n();
  const [course, setCourse] = useState<Course | null | "failed">(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  useEffect(() => {
    let active = true;
    api.getStarterCourse().then(
      (c) => active && setCourse(c),
      () => active && setCourse("failed"),
    );
    return () => {
      active = false;
    };
  }, [api]);

  // A server without the course (503), a failed read or an unexpected body
  // shows nothing: Home keeps its sections and Continue learning.
  if (course === null || course === "failed" || !Array.isArray(course.days)) return null;

  const run = async (action: "import" | "remove") => {
    setBusy(true);
    setNotice(null);
    try {
      if (action === "import") {
        const r = await api.importStarterCourse();
        setCourse(r);
        setNotice({ key: "home.starter.added", count: r.added });
      } else {
        const r = await api.removeStarterCourse();
        setCourse(r);
        setNotice({ key: "home.starter.removed", removed: r.removed.length, kept: r.kept.length });
      }
    } catch {
      setNotice({ key: "home.starter.failed" });
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  const open = (d: StarterDay, skill: Skill) => {
    const id = partId(d, skill);
    const title = d[skill].title;
    if (id !== null) onOpen({ skill, id, title, createdAt: "", detail: null });
  };
  const theme = (d: StarterDay) => (locale === "zh-CN" ? d.theme_zh : d.theme_en);
  const first = course.days[0];
  const imported = course.imported > 0;
  const present = (d: StarterDay) => d.reading.lesson_id !== null || d.listening.material_id !== null || d.writing.task_id !== null;
  const anyDone = course.days.some((d) => d.done === true);
  // Every day worked on (not merely: no stored day left to continue with, which
  // is also the case after Remove kept only the days worked on).
  const allDone = course.days.length > 0 && course.days.every((d) => d.done === true);
  // The day to continue with: the first one still stored that was not worked on.
  const next = course.days.find((d) => present(d) && d.done !== true) ?? null;
  // The latest day worked on that still has a part left (3 parts at most, so a
  // combination is never all three: a day worked on has an action somewhere).
  const unfinished = [...course.days].reverse().find((d) => d.done === true && partsLeft(d).length > 0 && partsLeft(d).length < 3) ?? null;
  const left = unfinished ? partsLeft(unfinished) : [];
  const leftKey = unfinished ? LEFT_KEY[left.join(",") as keyof typeof LEFT_KEY] : undefined;
  const openDay = (d: StarterDay) =>
    open(d, d.reading.lesson_id !== null ? "reading" : d.listening.material_id !== null ? "listening" : "writing");

  return (
    <section className="panel starter-course" aria-labelledby="starter-heading">
      <h2 id="starter-heading">{t("home.starter.heading")}</h2>
      <p>{t("home.starter.intro", { days: course.days.length })}</p>
      <p className="hint starter-source">{t("home.starter.source")}</p>
      {!imported ? (
        <button type="button" disabled={busy} onClick={() => void run("import")}>
          {t("home.starter.add", { days: course.days.length })}
        </button>
      ) : (
        <>
          {unfinished && leftKey ? (
            <p className="starter-left">
              {t(leftKey, { day: unfinished.day })}{" "}
              {left.map((s) => (
                <span key={s}>
                  <button type="button" onClick={() => open(unfinished, s)}>
                    {t(`home.starter.${s}`)}
                  </button>{" "}
                </span>
              ))}
            </p>
          ) : null}
          {!anyDone && first && first.reading.lesson_id !== null ? (
            <button type="button" className="primary" onClick={() => open(first, "reading")}>
              {t("home.starter.start")}
            </button>
          ) : anyDone && next ? (
            <button type="button" className="primary" onClick={() => openDay(next)}>
              {t("home.starter.continue", { day: next.day })}
            </button>
          ) : allDone ? (
            <p>{t("home.starter.allDone", { days: course.days.length })}</p>
          ) : null}
          {course.imported < course.total ? (
            <button type="button" disabled={busy} onClick={() => void run("import")}>
              {t("home.starter.addMissing")}
            </button>
          ) : null}
          <ol className="starter-days">
            {course.days.map((d) => (
              <li key={d.day} className="starter-day">
                <span className="tag">{d.level}</span> {t("home.starter.day", { day: d.day, theme: theme(d) })}{" "}
                {d.done === true ? (
                  <>
                    <span className="tag starter-done">{t("home.starter.doneMark")}</span>{" "}
                  </>
                ) : null}
                <span className="hint">{t("home.starter.machineWritten")}</span>{" "}
                <button type="button" disabled={d.reading.lesson_id === null} onClick={() => open(d, "reading")} aria-label={t("home.starter.openReadingNamed", { day: d.day })}>
                  {t("home.starter.reading")}
                </button>{" "}
                <button type="button" disabled={d.listening.material_id === null} onClick={() => open(d, "listening")} aria-label={t("home.starter.openListeningNamed", { day: d.day })}>
                  {t("home.starter.listening")}
                </button>{" "}
                <button type="button" disabled={d.writing.task_id === null} onClick={() => open(d, "writing")} aria-label={t("home.starter.openWritingNamed", { day: d.day })}>
                  {t("home.starter.writing")}
                </button>
              </li>
            ))}
          </ol>
          <p className="hint">{t("home.starter.doneLegend")}</p>
          <p className="hint">{t("home.starter.listeningHint")}</p>
          {confirming ? (
            <p>
              {t("home.starter.removeConfirm")}{" "}
              <button type="button" disabled={busy} onClick={() => void run("remove")}>
                {t("home.starter.removeYes")}
              </button>{" "}
              <button type="button" onClick={() => setConfirming(false)}>
                {t("home.starter.removeNo")}
              </button>
            </p>
          ) : (
            <button type="button" disabled={busy} onClick={() => setConfirming(true)}>
              {t("home.starter.remove")}
            </button>
          )}
        </>
      )}
      {notice ? (
        <p className="hint" role="status">
          {notice.key === "home.starter.added"
            ? t(notice.key, { count: notice.count })
            : notice.key === "home.starter.removed"
              ? t(notice.key, { removed: notice.removed, kept: notice.kept })
              : t(notice.key)}
        </p>
      ) : null}
    </section>
  );
}

// StarterDayNext ends a starter course day's reading lesson (DF-002): it names
// the day and opens that day's listening and writing, exactly as the buttons on
// Home do. It reads the course once (GET /starter-course, read only); when that
// fails, or no stored day has this reading, it shows nothing.
export function StarterDayNext({
  lessonId,
  onOpen,
  api = starterApi,
}: {
  lessonId: number;
  onOpen: (item: ContinueItem) => void;
  api?: Pick<typeof starterApi, "getStarterCourse">;
}) {
  const { t } = useI18n();
  const [day, setDay] = useState<StarterDay | null>(null);
  useEffect(() => {
    let active = true;
    api.getStarterCourse().then(
      (c) => active && setDay((Array.isArray(c?.days) ? c.days.find((d) => d.reading?.lesson_id === lessonId) : undefined) ?? null),
      () => active && setDay(null),
    );
    return () => {
      active = false;
    };
  }, [api, lessonId]);
  if (!day) return null;
  const listening = day.listening.material_id;
  const writing = day.writing.task_id;
  if (listening === null && writing === null) return null;
  return (
    <section className="panel starter-next" aria-label={t("reading.starterNext.region", { day: day.day })}>
      <p>{t("reading.starterNext.body", { day: day.day })}</p>
      <div className="actions">
        {listening !== null ? (
          <button type="button" onClick={() => onOpen({ skill: "listening", id: listening, title: day.listening.title, createdAt: "", detail: null })}>
            {t("home.starter.openListeningNamed", { day: day.day })}
          </button>
        ) : null}
        {writing !== null ? (
          <button type="button" onClick={() => onOpen({ skill: "writing", id: writing, title: day.writing.title, createdAt: "", detail: null })}>
            {t("home.starter.openWritingNamed", { day: day.day })}
          </button>
        ) : null}
      </div>
    </section>
  );
}
