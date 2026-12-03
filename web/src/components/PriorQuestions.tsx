import { useRef, useState } from "react";
import * as api from "../api/client";
import { PRIOR_QUESTION_MAX } from "../api/client";
import { useI18n } from "../i18n";
import type { PriorQuestion, PriorQuestions as Answer } from "../types/priorQuestions";
import { EffectiveText } from "./ExplanationText";

// One lookup: the question as it was typed at the time, and what came back.
type Lookup =
  | { status: "loading"; asked: string }
  | { status: "failed"; asked: string; error: string }
  | { status: "ready"; asked: string; cut: boolean; answer: Answer };

// PriorQuestions is "Have I asked this before?" (FLH-158): on an explicit click,
// one GET for the earlier records that share words with the question. Nothing is
// looked up while typing, and nothing is stored on either side.
export function PriorQuestions({ question, onOpenRecord }: { question: string; onOpenRecord: (entryId: number) => void }) {
  const { t, locale } = useI18n();
  const [lookup, setLookup] = useState<Lookup | null>(null);
  // Only the latest lookup's answer is shown.
  const latest = useRef(0);
  // The text of the lookup that is still out; a ref, so that two presses before
  // the next render send one request.
  const out = useRef<string | null>(null);

  const blank = question.trim() === "";
  const waiting = lookup?.status === "loading" && lookup.asked === question;

  async function ask() {
    const asked = question;
    if (out.current === asked) return;
    out.current = asked;
    const run = ++latest.current;
    // By code points, so a character is never cut in half.
    const characters = Array.from(asked.trim());
    const cut = characters.length > PRIOR_QUESTION_MAX;
    setLookup({ status: "loading", asked });
    try {
      const answer = await api.findPriorQuestions(characters.slice(0, PRIOR_QUESTION_MAX).join(""));
      if (latest.current !== run) return;
      out.current = null;
      setLookup({ status: "ready", asked, cut, answer });
    } catch (error) {
      if (latest.current !== run) return;
      out.current = null;
      setLookup({ status: "failed", asked, error: error instanceof Error ? error.message : String(error) });
    }
  }

  const answer = lookup?.status === "ready" ? lookup.answer : null;

  return (
    <div className="prior-questions">
      <div className="actions">
        {/* While waiting the button is not disabled: that would drop the keyboard focus. */}
        <button type="button" className="ghost" disabled={blank} aria-disabled={waiting || undefined} onClick={() => void ask()}>
          {waiting ? t("intake.prior.asking") : t("intake.prior.ask")}
        </button>
      </div>
      <p className="hint">{t("intake.prior.hint")}</p>
      {lookup && lookup.status !== "loading" && lookup.asked !== question ? (
        <p className="hint">{t("intake.prior.stale")}</p>
      ) : null}
      {/* One line is announced: what came of the lookup. The records are not read out. */}
      <div aria-live="polite">
        {lookup?.status === "failed" ? <div className="banner error">{t("intake.prior.failed", { error: lookup.error })}</div> : null}
        {answer ? (
          <p>
            {answer.results.length === 0
              ? t(answer.terms.length === 0 ? "intake.prior.noTerms" : "intake.prior.none")
              : answer.truncated
                ? t("intake.prior.more", { shown: answer.results.length, total: answer.total_matches })
                : t("intake.prior.found", { count: answer.results.length })}
          </p>
        ) : null}
      </div>
      {lookup?.status === "ready" ? (
        <>
          {lookup.cut ? <p className="hint">{t("intake.prior.cut", { max: PRIOR_QUESTION_MAX })}</p> : null}
          {lookup.answer.terms_truncated ? (
            <p className="hint">{t("intake.prior.termsCut", { count: lookup.answer.terms.length })}</p>
          ) : null}
          {lookup.answer.results.length > 0 ? (
            <>
              <h3>{t("intake.prior.title")}</h3>
              {lookup.answer.results.map((record) => (
                <Earlier key={record.entry_id} record={record} locale={locale} onOpenRecord={onOpenRecord} />
              ))}
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

// Earlier shows one record: the learner's words unchanged, the source, the
// explanation in force (and what a person did with it) and the Concepts.
function Earlier({ record, locale, onOpenRecord }: { record: PriorQuestion; locale: string; onOpenRecord: (entryId: number) => void }) {
  const { t, status } = useI18n();
  const heading = `prior-question-${record.entry_id}`;
  const when = new Date(record.created_at).toLocaleString(locale);
  return (
    <article className="panel prior-question" aria-labelledby={heading}>
      <h4 id={heading}>{t("intake.prior.record", { id: record.entry_id, when })}</h4>
      <p className="pre-wrap">{record.original_input}</p>
      {record.original_context ? (
        <p className="pre-wrap">
          <span className="hint">{t("intake.prior.context")}: </span>
          <span>{record.original_context}</span>
        </p>
      ) : null}
      <p className="hint">{t("intake.prior.matched", { terms: record.matched_terms.join(", ") })}</p>
      <Explanation record={record} />
      {record.concepts.length === 0 ? (
        <p className="hint">{t("intake.prior.noConcepts")}</p>
      ) : (
        <>
          <p>{t("intake.prior.concepts")}</p>
          <ul>
            {record.concepts.map((concept) => (
              <li key={concept.concept_id}>
                {concept.target} <span className="hint">#{concept.concept_id} · {status(concept.state)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      <button type="button" className="ghost" onClick={() => onOpenRecord(record.entry_id)}>
        {t("intake.open", { id: record.entry_id })}
      </button>
    </article>
  );
}

function Explanation({ record }: { record: PriorQuestion }) {
  const { t } = useI18n();
  if (!record.interpretation) return <p className="hint">{t("intake.prior.unanalyzed")}</p>;
  const eff = record.interpretation.effective;
  if (!eff.effective) return <p>{t("intake.prior.rejected")}</p>;
  const explanationCorrected =
    eff.effective.explanation !== eff.original.explanation ||
    eff.effective_explanations?.en.basis === "corrected" ||
    eff.effective_explanations?.zh.basis === "corrected";
  const review =
    eff.resolution === "corrected"
      ? explanationCorrected
        ? "intake.prior.corrected"
        : "intake.prior.correctedCategory"
      : eff.resolution === "accepted"
        ? "intake.prior.accepted"
        : "intake.prior.unreviewed";
  return (
    <>
      <p>
        <strong>{t(review)}</strong>
      </p>
      <p>
        <EffectiveText
          fallback={eff.effective.explanation}
          original={eff.original.explanation}
          originalVariants={eff.original_explanations}
          effective={eff.effective_explanations}
        />
      </p>
    </>
  );
}
