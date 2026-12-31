import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "../api/client";
import { ApiError } from "../api/client";
import { useI18n } from "../i18n";
import { useFrenchVoices } from "../speech/frenchVoice";
import { SayButton } from "../speech/SayButton";
import type { SavedPhrase } from "../types/savedPhrases";
import { ankiFile, ankiFileName, saveTextFile } from "./anki";
import { buildDictationRound, buildRound, type ClozeRound, type DictationRound } from "./cloze";
import { ankiPhraseRows, phraseCandidates } from "./phraseDrills";
import { VocabularyCloze } from "./VocabularyCloze";
import { VocabularyDictation } from "./VocabularyDictation";

// "Saved from texts": the words and phrases saved straight from a Reading passage or a
// Listening transcript (GET/DELETE /saved-phrases). They are not Concepts and sit beside
// the Concept vocabulary, never merged with it. Practice reuses the cloze and dictation
// rounds and the Anki file builder: local state only, nothing saved or sent.

type Load = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; items: SavedPhrase[] };
type Round = { kind: "cloze"; round: ClozeRound } | { kind: "dictation"; round: DictationRound } | null;

const describe = (e: unknown) => (e instanceof ApiError ? `(${e.status}) ${e.message}` : e instanceof Error ? e.message : String(e));

export function SavedPhrases({ hidden }: { hidden?: boolean }) {
  const { t } = useI18n();
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [round, setRound] = useState<Round>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { voices } = useFrenchVoices();
  const say = useRef(t); // the read must not start again when the catalog object changes
  say.current = t;

  const read = useCallback(async () => {
    try {
      const list = await api.getSavedPhrases();
      if (!Array.isArray(list?.items)) throw new Error(say.current("vocabulary.unexpected"));
      setLoad({ status: "ready", items: list.items });
    } catch (e) {
      setLoad({ status: "error", message: describe(e) });
    }
  }, []);
  useEffect(() => {
    void read();
  }, [read]);

  const label = (p: SavedPhrase) =>
    p.source_kind === "reading"
      ? t("vocabulary.phrase.sourceReading", { id: p.source_id, position: p.source_position })
      : t("vocabulary.phrase.sourceListening", { id: p.source_id, position: p.source_position });

  const remove = async (p: SavedPhrase) => {
    try {
      await api.removeSavedPhrase(p.id);
      setNotice(t("vocabulary.phrase.removed", { phrase: p.phrase }));
      await read();
    } catch (e) {
      setNotice(t("vocabulary.phrase.failed", { message: describe(e) }));
    }
  };

  if (round?.kind === "cloze") return <VocabularyCloze round={round.round} onExit={() => setRound(null)} />;
  if (round?.kind === "dictation") return <VocabularyDictation round={round.round} onExit={() => setRound(null)} />;

  const items = load.status === "ready" ? load.items : [];
  const startCloze = () => {
    const r = buildRound(phraseCandidates(items));
    if (r.questions.length === 0) setNotice(t("vocabulary.phrase.noneUsable", { count: r.skipped }));
    else {
      setNotice(null);
      setRound({ kind: "cloze", round: r });
    }
  };
  const startDictation = () => {
    setNotice(null);
    setRound({ kind: "dictation", round: buildDictationRound(phraseCandidates(items)) });
  };
  const downloadAnki = () => {
    const rows = ankiPhraseRows(items, t("vocabulary.phrase.ankiExample"), (p) => t("vocabulary.phrase.ankiSource", { source: label(p) }));
    const file = ankiFile({ deck: "French::Saved phrases", rows });
    if (file.count === 0) return;
    const name = ankiFileName("flh-saved-phrases", new Date());
    saveTextFile(name, file.text);
    setNotice(t("vocabulary.phrase.ankiDone", { file: name, count: file.count }));
  };

  return (
    <section className="panel saved-phrases" aria-label={t("vocabulary.phrase.listHeading", { count: items.length })} hidden={hidden}>
      <h2>{t("vocabulary.phrase.listHeading", { count: items.length })}</h2>
      <p className="hint">{t("vocabulary.phrase.listHint")}</p>
      {notice ? (
        <p className="hint" role="status">
          {notice}
        </p>
      ) : null}
      {load.status === "loading" ? (
        <p className="hint" role="status">
          {t("vocabulary.phrase.listLoading")}
        </p>
      ) : load.status === "error" ? (
        <div className="banner error" role="alert">
          {t("vocabulary.phrase.listFailed", { message: load.message })}{" "}
          <button type="button" className="ghost" onClick={() => void read()}>
            {t("common.retry")}
          </button>
        </div>
      ) : items.length === 0 ? (
        <p className="hint">{t("vocabulary.phrase.listEmpty")}</p>
      ) : (
        <>
          <ul>
            {items.map((p) => (
              <li key={p.id} data-saved-phrase={p.id}>
                <strong lang="fr" className="french">
                  {p.phrase}
                </strong>
                <span className="hint">{label(p)}</span>
                <button type="button" className="ghost" aria-label={t("vocabulary.phrase.removeLabel", { phrase: p.phrase })} onClick={() => void remove(p)}>
                  {t("vocabulary.phrase.remove")}
                </button>
                <span className="saved-phrase-sentence">
                  <span lang="fr" className="french">
                    {p.sentence}
                  </span>{" "}
                  <SayButton text={p.sentence} />
                </span>
              </li>
            ))}
          </ul>
          <p className="hint">{t("vocabulary.phrase.practice")}</p>
          <div className="actions">
            <button type="button" id="phrase-cloze-start" onClick={startCloze}>
              {t("vocabulary.phrase.cloze", { count: items.length })}
            </button>
            <button type="button" id="phrase-dictation-start" disabled={voices.length === 0} onClick={startDictation}>
              {t("vocabulary.phrase.dictation", { count: items.length })}
            </button>
            <button type="button" id="phrase-anki-download" onClick={downloadAnki}>
              {t("vocabulary.phrase.anki", { count: items.length })}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
