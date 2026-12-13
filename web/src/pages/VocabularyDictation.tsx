import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useI18n } from "../i18n";
import { NORMAL_RATE, useFrenchVoices, useSpeaker } from "../speech/frenchVoice";
import { SayButton } from "../speech/SayButton";
import type { DictationRound, DictationSentence } from "./cloze";
import { Differences } from "./Dictation";
import { compareDictation } from "./dictation/diagnose";

// One dictation round over saved example sentences (Vocabulary, private). Local
// state only: no request is made, nothing is written to browser storage, and
// the typed text and the comparisons are gone when the round is left. Before a
// sentence is checked it is only heard: the page, the button names and the DOM
// do not hold it. After the check it shows the saved sentence and where the
// words differ (compareDictation); it is a comparison, never a grade.

export function VocabularyDictation({ round, onExit }: { round: DictationRound; onExit: () => void }) {
  const { t } = useI18n();
  const { supported, voices } = useFrenchVoices();
  const speaker = useSpeaker();
  // The sentences of this pass: the round's, or the ones that differed, again.
  const [queue, setQueue] = useState<DictationSentence[]>(round.sentences);
  const [index, setIndex] = useState(0);
  const [typed, setTyped] = useState("");
  const [checked, setChecked] = useState(false);
  // Sentences of this pass whose words differed: kept as the page's memory only.
  const [differed, setDiffered] = useState<DictationSentence[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const doneRef = useRef<HTMLHeadingElement>(null);
  const total = queue.length;
  const finished = index >= total;
  const current = queue[index];
  const differences = useMemo(() => (checked && current ? compareDictation(current.text, typed) : []), [checked, current, typed]);
  const differs = differences.some((d) => d.category !== null);

  useEffect(() => {
    if (finished) doneRef.current?.focus();
    else inputRef.current?.focus();
  }, [index, finished, queue]);
  useEffect(() => {
    if (checked) nextRef.current?.focus();
  }, [checked]);

  const check = (e: FormEvent) => {
    e.preventDefault();
    if (checked) return;
    speaker.stop();
    setChecked(true);
    if (compareDictation(current.text, typed).some((d) => d.category !== null)) setDiffered((d) => [...d, current]);
  };
  const next = () => {
    speaker.stop();
    setTyped("");
    setChecked(false);
    setIndex((i) => i + 1);
  };
  const again = () => {
    setQueue(differed);
    setDiffered([]);
    setIndex(0);
  };
  const exit = () => {
    speaker.stop();
    onExit();
  };
  const listening = speaker.playing !== null;
  const notes = (
    <>
      {round.skipped > 0 ? (
        <p className="hint" data-dictation="skipped">
          {t("vocabulary.dictation.skipped", { count: round.skipped })}
        </p>
      ) : null}
      {round.leftOut > 0 ? (
        <p className="hint" data-dictation="left-out">
          {t("vocabulary.dictation.leftOut", { count: round.leftOut })}
        </p>
      ) : null}
    </>
  );

  return (
    <section className="panel vocabulary-dictation" aria-label={t("vocabulary.dictation.region")}>
      <button type="button" className="ghost" onClick={exit}>
        {t("vocabulary.dictation.exit")}
      </button>
      {finished ? (
        <>
          <h2 ref={doneRef} tabIndex={-1}>
            {t("vocabulary.dictation.done", { count: total })}
          </h2>
          <p className="hint">{t("vocabulary.dictation.doneHint")}</p>
          {differed.length > 0 ? (
            <div data-dictation="differed">
              <h3>{t("vocabulary.dictation.differedHeading")}</h3>
              <ul>
                {differed.map((s) => (
                  <li key={s.key} lang="fr" className="french">
                    {s.text}
                  </li>
                ))}
              </ul>
              <button type="button" className="primary" onClick={again}>
                {t("vocabulary.dictation.again", { count: differed.length })}
              </button>
            </div>
          ) : (
            <p>{t("vocabulary.dictation.noneDiffered")}</p>
          )}
          {notes}
        </>
      ) : (
        <>
          <h2>{t("vocabulary.dictation.heading")}</h2>
          <p className="hint" role="status">
            {t("vocabulary.dictation.progress", { n: index + 1, total })}
          </p>
          <div className="actions">
            {voices.length === 0 ? (
              <span className="hint" data-say-unavailable="">
                {t(supported ? "dictation.noVoice" : "dictation.unsupported")}
              </span>
            ) : (
              <button
                type="button"
                className="ghost"
                data-dictation="listen"
                onClick={() => (listening ? speaker.stop() : speaker.play("dictation", [{ text: current.text, voice: voices[0] }], NORMAL_RATE))}
              >
                {t(listening ? "vocabulary.dictation.stop" : "vocabulary.dictation.listen")}
              </button>
            )}
            {speaker.error ? (
              <span role="alert" className="hint">
                {t("dictation.playFailed", { code: speaker.error })}
              </span>
            ) : null}
          </div>
          <form className="actions" onSubmit={check}>
            <label>
              {t("vocabulary.dictation.input")}{" "}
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
            {checked ? null : <button type="submit">{t("vocabulary.dictation.check")}</button>}
          </form>
          {checked ? (
            <div data-dictation="result">
              <h3>{t("vocabulary.dictation.result")}</h3>
              <p>
                {t("vocabulary.dictation.original")}{" "}
                <span lang="fr" className="french" data-dictation="original">
                  {current.text}
                </span>{" "}
                <SayButton text={current.text} />
              </p>
              {differs ? <Differences differences={differences} /> : <p role="status">{t("vocabulary.dictation.same")}</p>}
              <p className="hint">{t("vocabulary.dictation.otherWordings")}</p>
              <button type="button" className="primary" ref={nextRef} onClick={next}>
                {index + 1 < total ? t("vocabulary.dictation.next") : t("vocabulary.dictation.finish")}
              </button>
            </div>
          ) : null}
          {notes}
        </>
      )}
    </section>
  );
}
