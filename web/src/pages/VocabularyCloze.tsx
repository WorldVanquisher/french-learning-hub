import { useEffect, useRef, useState, type FormEvent } from "react";
import { useI18n } from "../i18n";
import { SayButton } from "../speech/SayButton";
import { describeAnswer, type ClozeAnswer, type ClozeRound } from "./cloze";

// One cloze round over saved example sentences (Vocabulary, private). Local
// state only: no request is made, nothing is written to browser storage, and
// the typed answers and the descriptions are gone when the round is left. The
// description compares with the saved sentence; it is not a grade.

export function VocabularyCloze({ round, onExit }: { round: ClozeRound; onExit: () => void }) {
  const { t, locale } = useI18n();
  const [index, setIndex] = useState(0);
  const [typed, setTyped] = useState("");
  // The description is fixed when Check is pressed; null until then.
  const [outcome, setOutcome] = useState<ClozeAnswer | null>(null);
  const checked = outcome !== null;
  const inputRef = useRef<HTMLInputElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const doneRef = useRef<HTMLHeadingElement>(null);
  const total = round.questions.length;
  const finished = index >= total;
  const q = round.questions[index];

  // Focus: the answer box for each new sentence, "Next" once the answer is revealed.
  useEffect(() => {
    if (finished) doneRef.current?.focus();
    else inputRef.current?.focus();
  }, [index, finished]);
  useEffect(() => {
    if (checked) nextRef.current?.focus();
  }, [checked]);

  const check = (e: FormEvent) => {
    e.preventDefault();
    if (!checked) setOutcome(describeAnswer(q.answer, typed));
  };
  const next = () => {
    setTyped("");
    setOutcome(null);
    setIndex((i) => i + 1);
  };
  const notes = (
    <>
      {round.skipped > 0 ? (
        <p className="hint" data-cloze="skipped">
          {t("vocabulary.cloze.skipped", { count: round.skipped })}
        </p>
      ) : null}
      {round.leftOut > 0 ? (
        <p className="hint" data-cloze="left-out">
          {t("vocabulary.cloze.leftOut", { count: round.leftOut })}
        </p>
      ) : null}
    </>
  );

  return (
    <section className="panel vocabulary-cloze" aria-label={t("vocabulary.cloze.region")}>
      <button type="button" className="ghost" onClick={onExit}>
        {t("vocabulary.cloze.exit")}
      </button>
      {finished ? (
        <>
          <h2 ref={doneRef} tabIndex={-1}>
            {t("vocabulary.cloze.done", { count: total })}
          </h2>
          <p className="hint">{t("vocabulary.cloze.doneHint")}</p>
          {notes}
        </>
      ) : (
        <>
          <h2>{t("vocabulary.cloze.heading")}</h2>
          <p className="hint" role="status">
            {t("vocabulary.cloze.progress", { n: index + 1, total })}
          </p>
          <p lang="fr" className="french cloze-sentence" data-cloze="sentence">
            {q.before}
            <span className="cloze-blank" data-cloze="blank">
              <span aria-hidden="true">＿＿＿＿</span>
              {/* The sentence is French; this note is not (the reader would say it in a French voice). */}
              <span className="visually-hidden" lang={locale === "zh-CN" ? "zh-Hans" : "en"}>
                {t("vocabulary.cloze.blank")}
              </span>
            </span>
            {q.after}
          </p>
          <form className="actions" onSubmit={check}>
            <label>
              {t("vocabulary.cloze.input")}{" "}
              <input
                ref={inputRef}
                type="text"
                lang="fr"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                value={typed}
                readOnly={checked}
                onChange={(e) => setTyped(e.target.value)}
              />
            </label>
            {checked ? null : <button type="submit">{t("vocabulary.cloze.check")}</button>}
          </form>
          {checked ? (
            <div data-cloze="result">
              <p role="status" data-result={outcome}>
                {t(`vocabulary.cloze.result.${outcome}`)}
              </p>
              <p>
                {t("vocabulary.cloze.original")}{" "}
                <span lang="fr" className="french" data-cloze="original">
                  {q.before}
                  <strong>{q.answer}</strong>
                  {q.after}
                </span>{" "}
                <SayButton text={`${q.before}${q.answer}${q.after}`} />
              </p>
              <p className="hint">{t("vocabulary.cloze.otherWordings")}</p>
              <button type="button" className="primary" ref={nextRef} onClick={next}>
                {index + 1 < total ? t("vocabulary.cloze.next") : t("vocabulary.cloze.finish")}
              </button>
            </div>
          ) : null}
          {notes}
        </>
      )}
    </section>
  );
}
