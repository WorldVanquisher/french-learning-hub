import { Fragment, useEffect, useState } from "react";
import * as api from "../../api/client";
import { ApiError } from "../../api/client";
import { useI18n } from "../../i18n";
import type { ReadingAskedConcept, ReadingEvidence } from "../../types/reading";

// "Mark the structures I asked about" in a Reading passage (private workbench; the
// public demo has no Reading). Off by default: GET /reading/lessons/{id}/asked-marks
// is read only once the learner turns the switch on, and nothing is stored. The
// server derives the marks from the learner's own questions (active Concepts with a
// supporting record), never from an exercise, so a mark never depends on a question
// or its answer. Until the answers are revealed, a mark that overlaps an evidence
// excerpt of the shown exercise is not drawn (withoutEvidence), so the marks do not
// point at where an answer is. Marks appear in the passage only (SavedWordText),
// never in questions, answers or evidence quotes.

export type AskedSpan = { start: number; end: number; ids: number[] };

export type AskedMarks =
  | { status: "off" }
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; bySegment: Map<string, AskedSpan[]>; concepts: Map<number, ReadingAskedConcept>; used: number; total: number; count: number };

const OFF: AskedMarks = { status: "off" };

const describe = (e: unknown) => (e instanceof ApiError ? `(${e.status}) ${e.message}` : e instanceof Error ? e.message : String(e));

// useAskedMarks reads the marks each time `enabled` turns true for this passage (and
// on retry). An answer for another passage version (a version added meanwhile) marks
// nothing.
export function useAskedMarks(lessonId: number, passageId: number, enabled: boolean, retry: number): AskedMarks {
  const [state, setState] = useState<AskedMarks>(OFF);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    setState({ status: "loading" });
    api.getReadingAskedMarks(lessonId).then(
      (r) => {
        if (!active) return;
        const bySegment = new Map<string, AskedSpan[]>();
        const marks = r.passage_id === passageId ? r.marks : [];
        for (const m of marks) {
          const list = bySegment.get(m.segment) ?? [];
          list.push({ start: m.start, end: m.end, ids: m.concept_ids });
          bySegment.set(m.segment, list);
        }
        setState({ status: "ready", bySegment, concepts: new Map(r.concepts.map((c) => [c.concept_id, c])), used: r.terms_used, total: r.terms_total, count: marks.length });
      },
      (e: unknown) => active && setState({ status: "error", message: describe(e) }),
    );
    return () => {
      active = false;
    };
  }, [lessonId, passageId, enabled, retry]);
  return enabled ? state : OFF;
}

// withoutEvidence drops the spans of one paragraph that overlap an excerpt of
// `hidden` (the shown exercise's evidence while its answers are not revealed).
export function withoutEvidence(spans: AskedSpan[], text: string, segment: string, hidden: readonly ReadingEvidence[]): AskedSpan[] {
  const cuts: [number, number][] = [];
  for (const e of hidden) {
    if (e.segment !== segment || !e.excerpt) continue;
    const at = text.indexOf(e.excerpt);
    if (at >= 0) cuts.push([at, at + e.excerpt.length]);
  }
  if (cuts.length === 0) return spans;
  return spans.filter((s) => !cuts.some(([a, b]) => s.start < b && a < s.end));
}

export function AskedMarksSwitch({
  on,
  onChange,
  asked,
  passageEmpty,
  evidenceHidden,
  onRetry,
}: {
  on: boolean;
  onChange: (on: boolean) => void;
  asked: AskedMarks;
  passageEmpty: boolean;
  evidenceHidden: boolean;
  onRetry: () => void;
}) {
  const { t } = useI18n();
  const shown = on && !passageEmpty;
  return (
    <div className="saved-marks-switch asked-marks-switch">
      <label>
        <input type="checkbox" data-asked-marks-switch="" checked={shown} disabled={passageEmpty} onChange={(e) => onChange(e.target.checked)} /> {t("reading.asked.switch")}
      </label>
      <p className="hint">{t("reading.asked.limits")}</p>
      {shown && evidenceHidden ? <p className="hint">{t("reading.asked.evidenceHidden")}</p> : null}
      {shown && asked.status === "loading" ? <p className="hint" role="status">{t("reading.asked.loading")}</p> : null}
      {shown && asked.status === "error" ? (
        <div className="banner error" role="alert">
          {t("reading.asked.failed", { message: asked.message })}{" "}
          <button type="button" className="ghost" onClick={onRetry}>
            {t("common.retry")}
          </button>
        </div>
      ) : null}
      {shown && asked.status === "ready" && asked.count === 0 ? <p className="hint" role="status">{t("reading.asked.none")}</p> : null}
      {shown && asked.status === "ready" && asked.total > asked.used ? (
        <p className="hint" role="status">{t("reading.asked.truncated", { used: asked.used, total: asked.total })}</p>
      ) : null}
    </div>
  );
}

// localDay is the learner's own calendar day of a timestamp (YYYY-MM-DD), as Prior
// questions shows it; the UTC day would be the next one for an evening question.
const localDay = (at: string) => {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return at.slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// AskedCards is the part of an open mark's card about the learner's questions: each
// Concept with the records it came from, each linked to its record.
export function AskedCards({ ids, concepts, onOpenRecord }: { ids: number[]; concepts: Map<number, ReadingAskedConcept>; onOpenRecord?: (entryId: number) => void }) {
  const { t } = useI18n();
  return (
    <>
      {ids.map((id) => {
        const c = concepts.get(id);
        if (!c) return null;
        return (
          <span key={id} className="saved-mark-card asked-mark-card">
            <strong lang="fr" className="french">{c.target}</strong>
            {c.questions.map((q) => (
              <Fragment key={q.entry_id}>
                <span className="hint saved-mark-source">
                  {t("reading.asked.youAsked", { date: localDay(q.created_at) })} <span className="asked-mark-question">{q.original_input}</span>
                  {onOpenRecord ? (
                    <>
                      {" "}
                      <button type="button" className="ghost" onClick={() => onOpenRecord(q.entry_id)}>
                        {t("reading.marks.openRecord", { id: q.entry_id })}
                      </button>
                    </>
                  ) : null}
                </span>
              </Fragment>
            ))}
            {c.question_count > c.questions.length ? <span className="hint saved-mark-source">{t("reading.asked.more", { count: c.question_count - c.questions.length })}</span> : null}
          </span>
        );
      })}
    </>
  );
}
