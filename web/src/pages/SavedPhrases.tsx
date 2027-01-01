import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "../api/client";
import { ApiError } from "../api/client";
import { wordBefore } from "../components/wordAt";
import { useI18n } from "../i18n";
import { useFrenchVoices } from "../speech/frenchVoice";
import { SayButton } from "../speech/SayButton";
import type { DictionaryEntry, DictionaryLookup, DictionaryStatus } from "../types/dictionary";
import type { SavedPhrase } from "../types/savedPhrases";
import { savedPhrasesChanged, useSavedPhrasesFresh } from "./reading/savedPhrasesSync";
import { ankiFile, ankiFileName, saveTextFile } from "./anki";
import { buildDictationRound, buildRound, type ClozeRound, type DictationRound } from "./cloze";
import { ankiPhraseRows, phraseCandidates } from "./phraseDrills";
import { VocabularyCloze } from "./VocabularyCloze";
import { VocabularyDictation } from "./VocabularyDictation";

// "Saved from texts": the words and phrases saved straight from a Reading passage or a
// Listening transcript (GET/DELETE /saved-phrases). They are not Concepts and sit beside
// the Concept vocabulary, never merged with it. Practice reuses the cloze and dictation
// rounds and the Anki file builder: local state only, nothing saved or sent.
// The list is read again after a save or removal made anywhere in the tab and when the
// page is shown again (reading/savedPhrasesSync.ts): the pages stay mounted while hidden.
// Each word says the day it was first saved (saved_at) and, on request, its meaning from the
// local dictionary (GET /dictionary/lookup, the source of the Reading and Listening lookup panel):
// one lookup per press, nothing stored, nothing looked up before the learner asks.

type Load = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; items: SavedPhrase[] };
type Round = { kind: "cloze"; round: ClozeRound } | { kind: "dictation"; round: DictationRound } | null;

const describe = (e: unknown) => (e instanceof ApiError ? `(${e.status}) ${e.message}` : e instanceof Error ? e.message : String(e));

export function SavedPhrases({ hidden }: { hidden?: boolean }) {
  const { t, locale } = useI18n();
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [round, setRound] = useState<Round>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { voices } = useFrenchVoices();
  const say = useRef(t); // the read must not start again when the catalog object changes
  say.current = t;

  // Reads are numbered: only the newest answer is kept, and none after unmount.
  const readSeq = useRef(0);
  const read = useCallback(async () => {
    const n = ++readSeq.current;
    try {
      const list = await api.getSavedPhrases();
      if (!Array.isArray(list?.items)) throw new Error(say.current("vocabulary.unexpected"));
      if (n === readSeq.current) setLoad({ status: "ready", items: list.items });
    } catch (e) {
      if (n === readSeq.current) setLoad({ status: "error", message: describe(e) });
    }
  }, []);
  useEffect(() => {
    void read();
    return () => {
      readSeq.current++;
    };
  }, [read]);
  useSavedPhrasesFresh(() => void read());
  // The dictionary's source and licence (GET /dictionary/status): read once for the list, on the first
  // "Meaning" press; a failed read is null and the meaning is still shown.
  const dictStatus = useRef<Promise<DictionaryStatus | null> | null>(null);
  const readStatus = useCallback(() => (dictStatus.current ??= api.getDictionaryStatus().catch(() => null)), []);

  // The lesson (Reading) or material (Listening) number, as My reports shows it; the passage or
  // transcript row id only when the server does not say (older server, text gone).
  // An explicit null means the text is gone: the passage id is not a lesson number, so show "?".
  const label = (p: SavedPhrase) => {
    const id = p.source_lesson_id === undefined ? p.source_id : (p.source_lesson_id ?? "?");
    return p.source_kind === "reading"
      ? t("vocabulary.phrase.sourceReading", { id, position: p.source_position })
      : t("vocabulary.phrase.sourceListening", { id, position: p.source_position });
  };

  const savedOn = (iso: string) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? null : t("vocabulary.phrase.savedOn", { date: new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(d) });
  };

  const remove = async (p: SavedPhrase) => {
    try {
      await api.removeSavedPhrase(p.id);
      setNotice(t("vocabulary.phrase.removed", { phrase: p.phrase }));
      savedPhrasesChanged(); // reads this list again too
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
                {savedOn(p.saved_at) ? <span className="hint saved-phrase-day">{savedOn(p.saved_at)}</span> : null}
                <button type="button" className="ghost" aria-label={t("vocabulary.phrase.removeLabel", { phrase: p.phrase })} onClick={() => void remove(p)}>
                  {t("vocabulary.phrase.remove")}
                </button>
                <span className="saved-phrase-sentence">
                  <span lang="fr" className="french">
                    {p.sentence}
                  </span>{" "}
                  <SayButton text={p.sentence} />
                </span>
                <PhraseMeaning phrase={p.phrase} sentence={p.sentence} readStatus={readStatus} />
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

// phraseAt: where the phrase stands in its sentence as a word of its own (tire in "Il retire la tire" is the
// second one, not the end of retire), so the word sent in front of it is the right one; -1 when it is not there.
const WORD_CHAR = /[\p{L}\p{M}\p{N}]/u;
function phraseAt(sentence: string, phrase: string): number {
  for (let at = sentence.indexOf(phrase); at >= 0; at = sentence.indexOf(phrase, at + 1)) {
    if (at === 0 || !WORD_CHAR.test(sentence[at - 1])) return at;
  }
  return -1;
}

type Meaning = { kind: "closed" } | { kind: "loading" } | { kind: "error"; message: string } | { kind: "done"; result: DictionaryLookup; status: DictionaryStatus | null };

// PhraseMeaning: a press looks the saved word up in the local dictionary, with the word in front of it in
// its sentence (la in "la tire"), as the Reading lookup sends it; a second press hides the answer.
function PhraseMeaning({ phrase, sentence, readStatus }: { phrase: string; sentence: string; readStatus: () => Promise<DictionaryStatus | null> }) {
  const { t } = useI18n();
  const [meaning, setMeaning] = useState<Meaning>({ kind: "closed" });
  const seq = useRef(0);
  useEffect(
    () => () => {
      seq.current++;
    },
    [],
  );
  const open = meaning.kind !== "closed";
  const toggle = async () => {
    const n = ++seq.current;
    if (open) {
      setMeaning({ kind: "closed" });
      return;
    }
    setMeaning({ kind: "loading" });
    const at = phraseAt(sentence, phrase);
    try {
      const [result, status] = await Promise.all([api.lookupWord(phrase, undefined, (at >= 0 ? wordBefore(sentence, at) : null) ?? undefined), readStatus()]);
      if (n === seq.current) setMeaning({ kind: "done", result, status });
    } catch (e) {
      if (n === seq.current) setMeaning({ kind: "error", message: describe(e) });
    }
  };
  return (
    <span className="saved-phrase-meaning">
      <button type="button" className="ghost" aria-expanded={open} aria-label={t(open ? "vocabulary.phrase.meaningHideLabel" : "vocabulary.phrase.meaningLabel", { phrase })} onClick={() => void toggle()}>
        {t(open ? "vocabulary.phrase.meaningHide" : "vocabulary.phrase.meaning")}
      </button>
      {meaning.kind === "loading" ? (
        <span className="hint" role="status">
          {t("vocabulary.phrase.meaningLoading", { phrase })}
        </span>
      ) : meaning.kind === "error" ? (
        <span className="banner error" role="alert">
          {t("vocabulary.phrase.meaningFailed", { message: meaning.message })}
        </span>
      ) : meaning.kind === "done" ? (
        <MeaningCard phrase={phrase} result={meaning.result} status={meaning.status} />
      ) : null}
    </span>
  );
}

function MeaningCard({ phrase, result, status }: { phrase: string; result: DictionaryLookup; status: DictionaryStatus | null }) {
  const { t } = useI18n();
  const entries = Array.isArray(result.entries) ? result.entries : [];
  const forms = Array.isArray(result.forms) ? result.forms : [];
  const inflected = result.match === "inflected";
  const none = !result.found || (inflected ? forms.every((f) => f.entries.length === 0) : entries.length === 0);
  return (
    <div className="word-lookup-card" role="group" aria-label={t("vocabulary.phrase.meaningLabel", { phrase })}>
      {none ? (
        <p>{t("vocabulary.phrase.meaningNone", { phrase })}</p>
      ) : inflected ? (
        forms.map((f, i) => (
          <div key={i} className="word-lookup-base">
            <p>
              <strong>{t("vocabulary.phrase.meaningFormOf", { lemma: f.lemma })}</strong>
            </p>
            {f.entries.map((e, j) => (
              <MeaningEntry key={j} entry={e} />
            ))}
          </div>
        ))
      ) : (
        entries.map((e, i) => <MeaningEntry key={i} entry={e} />)
      )}
      <DictionarySource status={status} />
    </div>
  );
}

function MeaningEntry({ entry }: { entry: DictionaryEntry }) {
  return (
    <div className="word-lookup-entry">
      <strong lang="fr" className="french">
        {entry.word}
      </strong>
      {entry.pos ? <span className="tag">{entry.pos}</span> : null}
      <ol>
        {entry.meanings.map((m, j) => (
          <li key={j}>{m}</li>
        ))}
      </ol>
    </div>
  );
}

// The same source-and-licence line as the Reading lookup panel (docs/DICTIONARY.md); a link only for https.
function DictionarySource({ status }: { status: DictionaryStatus | null }) {
  const { t } = useI18n();
  if (!status?.source && !status?.licence) return <p className="hint word-lookup-licence">{t("lookup.sourceUnknown")}</p>;
  const url = status.licence_url && status.licence_url.startsWith("https://") ? status.licence_url : "";
  return (
    <p className="hint word-lookup-licence">
      {status.source ? <span>{t("lookup.source", { source: status.source })}</span> : null}{" "}
      {status.licence ? (
        url ? (
          <a href={url} target="_blank" rel="noopener noreferrer">
            {t("lookup.licence", { licence: status.licence })}
          </a>
        ) : (
          <span>{t("lookup.licence", { licence: status.licence })}</span>
        )
      ) : null}
    </p>
  );
}
