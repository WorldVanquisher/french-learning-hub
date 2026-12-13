import { useEffect, useState } from "react";
import * as api from "../api/client";
import { useI18n } from "../i18n";
import type { SourceOpen } from "../types/notebook";
import type { RepeatedMistakeItem, RepeatedMistakeRow, RepeatedMistakes as Data } from "../types/reviewToday";
import { dayLabel, describeError } from "./LearningWeekText";

// "Repeated mistakes" under This week (repeated_mistakes_v1, private
// workbench): the correction categories that came back this week and in the
// weeks counted with it, each row opening to the stored items (the exact
// words, the day, the draft or take) with a link back to where they were
// written. Closed until asked for. Counts only: no share, level or score.
// Sources that cannot be read are said apart, and a category that has none
// (Listening and Reading notebook items) is counted but never guessed.

type Load = { weeksAgo: number } & ({ status: "loading" } | { status: "error"; message: string } | { status: "ready"; data: Data });

export function RepeatedMistakes({ weeksAgo, onOpenSource, epoch = 0 }: { weeksAgo: number; onOpenSource: (open: SourceOpen) => void; epoch?: number }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <div className="week-mistakes">
      <div className="actions">
        <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {t("week.mistakes.toggle")}
        </button>
      </div>
      {open ? <Body weeksAgo={weeksAgo} onOpenSource={onOpenSource} epoch={epoch} /> : null}
    </div>
  );
}

const sourceOf = (it: RepeatedMistakeItem): SourceOpen | null =>
  it.skill === "speaking" && it.exercise_id && it.take_id
    ? { skill: "speaking", exerciseId: it.exercise_id, takeId: it.take_id, transcriptVersion: it.version }
    : it.skill === "writing" && it.task_id
      ? { skill: "writing", taskId: it.task_id, draftVersion: it.version }
      : null;

function Body({ weeksAgo, onOpenSource, epoch }: { weeksAgo: number; onOpenSource: (open: SourceOpen) => void; epoch: number }) {
  const { t, tp, locale } = useI18n();
  const [stored, setLoad] = useState<Load>({ weeksAgo, status: "loading" });
  useEffect(() => {
    let live = true;
    api.getRepeatedMistakes(undefined, undefined, weeksAgo).then(
      (data) => live && setLoad({ weeksAgo, status: "ready", data }),
      (e) => live && setLoad({ weeksAgo, status: "error", message: describeError(e) }),
    );
    return () => {
      live = false;
    };
  }, [epoch, weeksAgo]);
  // An answer for another week is never shown as this one.
  const load: Load = stored.weeksAgo === weeksAgo ? stored : { weeksAgo, status: "loading" };
  if (load.status === "loading") return <p className="hint" role="status">{t("week.mistakes.loading")}</p>;
  if (load.status === "error") return <p className="hint" role="status">{t("week.mistakes.unavailable", { message: load.message })}</p>;
  const d = load.data;
  const label = (cat: string) => ((CATEGORIES as readonly string[]).includes(cat) ? t(`week.mistakes.cat.${cat as (typeof CATEGORIES)[number]}`) : cat);
  return (
    <div data-mistakes="body">
      <p className="hint">{t("week.mistakes.note", { weeks: d.weeks, min: d.min_times })}</p>
      {(["speaking", "writing", "notebook"] as const).map((s) => (d.sources[s] ? null : <p className="hint" key={s}>{t(`week.mistakes.missing.${s}`)}</p>))}
      {d.too_few ? <p className="hint" role="status">{t("week.mistakes.tooFew", { weeks: d.weeks, count: d.categorised, min: d.min_for_pattern })}</p> : null}
      {d.rows.length === 0 ? (
        <p className="hint">{t("week.mistakes.none")}</p>
      ) : (
        <ul className="listening-steps" aria-label={t("week.mistakes.toggle")}>
          {d.rows.map((row) => (
            <Row key={row.category} row={row} data={d} category={label(row.category)} onOpenSource={onOpenSource} dayText={(day) => dayLabel(day, locale)} />
          ))}
        </ul>
      )}
      {d.unlisted_categories > 0 ? <p className="hint">{tp("week.mistakes.unlisted", d.unlisted_categories)}</p> : null}
      {d.uncategorised > 0 ? <p className="hint">{tp("week.mistakes.uncategorised", d.uncategorised)}</p> : null}
      {d.unreadable > 0 ? <p className="hint">{tp("week.mistakes.unreadable", d.unreadable)}</p> : null}
    </div>
  );
}

// The categories the server can name; any other name is shown as it came.
const CATEGORIES = ["grammar", "vocabulary", "spelling", "register", "punctuation", "organisation"] as const;

function Row({ row, data, category, onOpenSource, dayText }: { row: RepeatedMistakeRow; data: Data; category: string; onOpenSource: (open: SourceOpen) => void; dayText: (day: string) => string }) {
  const { t, tp } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <li data-category={row.category}>
      <button type="button" className="link-button" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {t("week.mistakes.row", { category, total: row.total, weeks: data.weeks, thisWeek: row.this_week, confirmed: row.confirmed, modelOnly: row.model_only })}
      </button>
      <p className="hint">{t("week.mistakes.perWeek", { counts: row.per_week.join(" · ") })}</p>
      {open ? (
        <ul aria-label={category}>
          {row.items.map((it) => {
            const target = sourceOf(it);
            return (
              <li key={`${it.skill}-${it.feedback_id}-${it.item}`} data-feedback={it.feedback_id} data-confirmed={it.confirmed}>
                <span>{t("week.mistakes.item", { skill: t(`week.mistakes.skill.${it.skill}`), title: it.title, day: dayText(it.day) })}</span>
                {": "}
                <q lang="fr">{it.quote}</q>{" "}
                <span className="hint">{it.confirmed ? t("week.mistakes.confirmed") : t("week.mistakes.modelOnly")}</span>
                {it.suggestion ? <div className="hint">{t("week.mistakes.suggestion", { text: it.suggestion })}</div> : null}
                {target ? (
                  <button type="button" className="link-button" onClick={() => onOpenSource(target)}>
                    {it.skill === "speaking" ? t("week.corrections.openTake", { take: it.take_number ?? 0, version: it.version }) : t("week.corrections.openDraft", { version: it.version })}
                  </button>
                ) : null}
              </li>
            );
          })}
          {row.more > 0 ? <li className="hint">{tp("week.mistakes.more", row.more)}</li> : null}
        </ul>
      ) : null}
    </li>
  );
}
