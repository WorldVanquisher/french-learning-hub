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

  const blank = question.trim() === "";
  const waiting = lookup?.status === "loading" && lookup.asked === question;

  async function ask() {
    const run = ++latest.current;
    const asked = question;
    // By code points, so a character is never cut in half.
    const characters = Array.from(asked.trim());
    const cut = characters.length > PRIOR_QUESTION_MAX;
    setLookup({ status: "loading", asked });
    try {
      const answer = await api.findPriorQuestions(characters.slice(0, PRIOR_QUESTION_MAX).join(""));
      if (latest.current === run) setLookup({ status: "ready", asked, cut, answer });
    } catch (error) {
      if (latest.current === run) {
        setLookup({ status: "failed", asked, error: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  return (
    <div className="prior-questions">
      <div className="actions">
        <button type="button" className="ghost" disabled={blank || waiting} onClick={() => void ask()}>
          {waiting ? t("intake.prior.asking") : t("intake.prior.ask")}
        </button>
      </div>
      <p className="hint">{t("intake.prior.hint")}</p>
      <div aria-live="polite">
        {lookup && lookup.status !== "loading" && lookup.asked !== question ? (
          <p className="hint">{t("intake.prior.stale")}</p>
        ) : null}
        {lookup?.status === "failed" ? <div className="banner error">{t("intake.prior.failed", { error: lookup.error })}</div> : null}
        {lookup?.status === "ready" ? (
          <>
            {lookup.cut ? <p className="hint">{t("intake.prior.cut", { max: PRIOR_QUESTION_MAX })}</p> : null}
            {lookup.answer.terms_truncated ? (
              <p className="hint">{t("intake.prior.termsCut", { count: lookup.answer.terms.length })}</p>
            ) : null}
            {lookup.answer.results.length === 0 ? (
              <p>{lookup.answer.terms.length === 0 ? t("intake.prior.noTerms") : t("intake.prior.none")}</p>
            ) : (
              <>
                <h3>{t("intake.prior.title")}</h3>
                {lookup.answer.truncated ? (
                  <p className="hint">
                    {t("intake.prior.more", { shown: lookup.answer.results.length, total: lookup.answer.total_matches })}
                  </p>
                ) : null}
                {lookup.answer.results.map((record) => (
                  <Earlier key={record.entry_id} record={record} locale={locale} onOpenRecord={onOpenRecord} />
                ))}
              </>
            )}
          </>
        ) : null}
      </div>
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
