import { useEffect, useState } from "react";
import * as api from "../api/client";
import { ScrollRegion } from "../components/ScrollRegion";
import { useI18n } from "../i18n";
import type { LearningWeek } from "../types/reviewToday";
import { dayLabel, describeError } from "./LearningWeekText";

// "Last 8 weeks" under This week: the totals of weeks_ago 0 to 7, side by side.
// Closed until asked for. The weeks are read one after another from the same
// GET /learning-week, in one learner zone; only the four counts are shown, no
// share and no score, and nothing is stored.

const WEEKS = 8;

type Row = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; data: LearningWeek };

const unread = (): Row[] => Array.from({ length: WEEKS }, () => ({ status: "loading" }));

export function LearningWeekRecent({ epoch = 0 }: { epoch?: number }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <div className="week-recent">
      <div className="actions">
        <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {t("week.recent.toggle")}
        </button>
      </div>
      {open ? <RecentWeeks epoch={epoch} /> : null}
    </div>
  );
}

function RecentWeeks({ epoch }: { epoch: number }) {
  const { t, tp, locale } = useI18n();
  // Each round of eight reads uses the zone of that moment (a device whose zone
  // changed reads the next round in the new one), the same for all eight.
  const [zone, setZone] = useState(() => api.learnerZone());
  const [rows, setRows] = useState(unread);
  useEffect(() => {
    // Closing the table, leaving the page or a newer read aborts this one; an
    // answer that still arrives is dropped and no further week is asked for.
    const controller = new AbortController();
    const { signal } = controller;
    const abortable: typeof fetch = (input, init) => fetch(input, { ...init, signal });
    const round = api.learnerZone();
    setZone(round);
    setRows(unread());
    void (async () => {
      for (let ago = 0; ago < WEEKS; ago++) {
        let row: Row;
        try {
          row = { status: "ready", data: await api.getLearningWeek(round, abortable, ago) };
        } catch (e) {
          row = { status: "error", message: describeError(e) };
        }
        if (signal.aborted) return;
        setRows((all) => all.map((r, i) => (i === ago ? row : r)));
      }
    })();
    return () => controller.abort();
  }, [epoch]);
  // A browser that cannot tell its zone sends none; the server then says which it used.
  const used = rows.flatMap((r) => (r.status === "ready" ? [r.data.zone] : []))[0];
  const caption = t("week.recent.caption", { zone: zone || used || "UTC" });
  return (
    <>
      <p className="hint">{t("week.recent.note")}</p>
      <ScrollRegion className="week-table-scroll" label={caption}>
        <table className="week-table">
          <caption className="visually-hidden">{caption}</caption>
          <thead>
            <tr>
              <th scope="col">{t("week.recent.col.week")}</th>
              <th scope="col">{t("week.col.production")}</th>
              <th scope="col">{t("week.col.reviewed")}</th>
              <th scope="col">{t("week.col.corrections")}</th>
              <th scope="col">{t("week.col.feedback")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, ago) => (
              <tr key={ago} data-weeks-ago={ago}>
                <th scope="row">
                  {row.status === "ready"
                    ? t("week.recent.range", { from: dayLabel(row.data.from, locale), to: dayLabel(row.data.to, locale) })
                    : ago === 0
                      ? t("week.recent.current")
                      : tp("week.recent.ago", ago)}
                </th>
                {row.status === "ready" ? (
                  <>
                    <td>{row.data.totals.production}</td>
                    <td>{row.data.totals.reviewed}</td>
                    <td>{row.data.totals.own_corrections}</td>
                    <td>{row.data.totals.provider_feedback}</td>
                  </>
                ) : (
                  <td colSpan={4}>{row.status === "loading" ? t("week.recent.loading") : t("week.recent.unavailable", { message: row.message })}</td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollRegion>
    </>
  );
}
