import { useEffect, useRef, useState } from "react";
import { SayButton } from "../speech/SayButton";
import { STARTER_GENERATOR } from "../api/starter";
import * as api from "../api/client";
import { ApiError } from "../api/client";
import { StoredText } from "../components/ExplanationText";
import { codeWord } from "../i18n/codeWord";
import { useExplanationLanguage } from "../explanationLanguage";
import { useI18n, type MessageKey } from "../i18n";
import {
  sourceOpen,
  type KindView,
  type NotebookItem,
  type Skill,
  type SourceOpen,
} from "../types/notebook";
import { ankiFile, ankiFileName, ankiNotebookRows, saveTextFile } from "./anki";
import { ConceptKinds } from "./ConceptKinds";
import type { DictationCategory } from "./dictation/diagnose";
import { NotebookPractice } from "./NotebookPractice";
import { diffSide, retryDiff } from "./retryDiff";
import { VocabularyBook } from "./Vocabulary";

// Mistake Notebook v1 (private workbench only; never in the public demo).
//
// - Items are ordinary learning records saved from an exercise with a source
//   link. What an item shows (prompt, the learner's own words or included
//   answer, the reference) is read from that stored item, never from prose.
//   Records saved without a link are never linked by guessing.
// - "Mark for retry" is the learner's explicit, append-only decision. A retry
//   session follows Recall Practice: the reference stays hidden until Reveal,
//   and the self-check stays in this page: it is never sent, scored, scheduled
//   or turned into a Concept judgment. After Reveal a typed answer is compared
//   with the reference in this page (retryDiff.ts), as hints; the items marked
//   "Not yet" can be practised again on their own.
// - Grammar / Vocabulary list Concepts by the kinds of their current
//   supporting units (concept_kind_view_v1); anything else stays unclassified.

export type NotebookMode = "mistakes" | "retry" | "practice" | KindView;
type Mode = NotebookMode;
type Load<T> =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; data: T };

const describe = (e: unknown) =>
  e instanceof ApiError
    ? `(${e.status}) ${e.message}`
    : e instanceof Error
      ? e.message
      : String(e);
// Each keystroke after reveal re-runs the word diff; the cap keeps a huge paste
// from stalling it (the dictation box allows 1000).
const RETRY_ANSWER_MAX = 2000;
const SKILLS: Skill[] = ["listening", "reading", "writing", "speaking"];
const skillKey: Record<Skill, MessageKey> = {
  listening: "notebook.skill.listening",
  reading: "notebook.skill.reading",
  writing: "notebook.skill.writing",
  speaking: "notebook.skill.speaking",
};

function useNotebook(
  filter: { skill?: Skill; marked?: boolean },
  epoch: number,
): [Load<NotebookItem[]>, (it: NotebookItem) => void] {
  const [state, setState] = useState<Load<NotebookItem[]>>({
    status: "loading",
  });
  useEffect(() => {
    let active = true;
    setState({ status: "loading" });
    api.listNotebookItems(filter).then(
      (r) => active && setState({ status: "ready", data: r.items }),
      (e: unknown) =>
        active && setState({ status: "error", message: describe(e) }),
    );
    return () => {
      active = false;
    };
    // The filter's fields and the epoch identify the request.
  }, [filter.skill, filter.marked, epoch]);
  const replace = (it: NotebookItem) =>
    setState((s) =>
      s.status === "ready"
        ? {
            status: "ready",
            data: s.data.map((x) => (x.entry_id === it.entry_id ? it : x)),
          }
        : s,
    );
  return [state, replace];
}

export function MistakeNotebook({
  onOpenSource,
  onOpenRecord,
  onOpenConcept,
  onOpenToday,
  modeRequest = null,
  onOpenVocabulary,
}: {
  onOpenSource?: (open: SourceOpen) => void;
  onOpenRecord?: (entryId: number) => void;
  onOpenConcept?: (conceptId: number) => void;
  onOpenToday?: () => void;
  // The learning home opens Grammar or Vocabulary directly. A request from the
  // navigation (fromNav) opens Mistakes but keeps a retry session or practice.
  modeRequest?: { mode: NotebookMode; nonce: number; fromNav?: boolean } | null;
  // When the shell has its own Vocabulary section (#/vocabulary), it passes this:
  // the notebook then has no Vocabulary tab of its own and forwards a request
  // for that mode, so VocabularyBook is mounted once. Without it, the notebook
  // keeps its Vocabulary mode (today's behaviour).
  onOpenVocabulary?: () => void;
} = {}) {
  const { t } = useI18n();
  const forward = (m?: NotebookMode) =>
    m === "vocabulary" && onOpenVocabulary !== undefined;
  const [mode, setMode] = useState<Mode>(
    modeRequest && !forward(modeRequest.mode) ? modeRequest.mode : "mistakes",
  );
  useEffect(() => {
    if (!modeRequest) return;
    if (forward(modeRequest.mode)) onOpenVocabulary!();
    else if (modeRequest.fromNav) setMode((m) => (m === "retry" || m === "practice" ? m : modeRequest.mode));
    else setMode(modeRequest.mode);
  }, [modeRequest]);
  const modes: [Mode, MessageKey][] = [
    ["mistakes", "notebook.mode.mistakes"],
    ["retry", "notebook.mode.retry"],
    ["practice", "notebook.mode.practice"],
    ["grammar", "notebook.mode.grammar"],
    ["vocabulary", "notebook.mode.vocabulary"],
    ["unclassified", "notebook.mode.unclassified"],
  ].filter(([m]) => !forward(m as NotebookMode)) as [Mode, MessageKey][];
  return (
    <main className="notebook">
      <div
        className="view-tabs review-modes"
        role="group"
        aria-label={t("notebook.mode.label")}
      >
        {modes.map(([m, key]) => (
          <button
            key={m}
            type="button"
            aria-pressed={mode === m}
            onClick={() => setMode(m)}
          >
            {t(key)}
          </button>
        ))}
      </div>
      {mode === "mistakes" ? (
        <MistakeList onOpenSource={onOpenSource} onOpenRecord={onOpenRecord} />
      ) : mode === "retry" ? (
        <RetrySession onOpenSource={onOpenSource} />
      ) : mode === "practice" ? (
        <NotebookPractice
          onOpenSource={onOpenSource}
          onOpenRecord={onOpenRecord}
          onOpenToday={onOpenToday}
        />
      ) : mode === "vocabulary" ? (
        <VocabularyBook onOpenConcept={onOpenConcept} />
      ) : (
        <ConceptKinds key={mode} kind={mode} onOpenConcept={onOpenConcept} />
      )}
    </main>
  );
}

// A listening item from a workbook script: its transcript version is the
// script's revision, named "Revision N" as in the Listening lesson.
export const isScriptItem = (item: NotebookItem) =>
  item.skill === "listening" && item.reference_origin === "authored";

// A reading or listening item from the starter course (flh_starter_course_v1): the course's own
// exercise, or the learner's own exercise on a starter lesson (starter_course, F37E-004).
const isStarterItem = (item: NotebookItem) =>
  (item.generator === STARTER_GENERATOR || item.starter_course === true) && (item.skill === "reading" || item.skill === "listening") && item.title !== "";

// SavedOn says the day the item was saved, in the interface language.
function SavedOn({ at }: { at: string }) {
  const { t, locale } = useI18n();
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return null;
  return <p className="hint notebook-saved">{t("notebook.item.saved", { date: new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(d) })}</p>;
}

// sourceLine names the exact stored item, from its link. It names no answer,
// so it is shown before reveal too (retry cards).
export function SourceLine({ item }: { item: NotebookItem }) {
  const { t } = useI18n();
  const l = item.link;
  const n = item.source.item;
  // A starter course item is named by its day ("Jour N · …"): its lesson IDs
  // run backwards (day 1 is imported last) and it is not a workbook script.
  const text = isStarterItem(item)
    ? t("notebook.source.starter", { title: item.title, n })
    : isScriptItem(item)
    ? t("notebook.source.script", {
        revision: l.listening_transcript_version ?? 0,
        n,
      })
    : item.skill === "listening"
      ? t("notebook.source.listening", {
          exercise: l.listening_exercise_id ?? 0,
          transcript: l.listening_transcript_version ?? 0,
          n,
        })
      : item.skill === "reading"
        ? t("notebook.source.reading", {
            lesson: l.reading_lesson_id ?? 0,
            version: l.reading_passage_version ?? 0,
            exercise: l.reading_exercise_id ?? 0,
            n,
          })
        : item.skill === "writing"
          ? t("notebook.source.writing", {
              task: l.writing_task_id ?? 0,
              version: l.writing_draft_version ?? 0,
              feedback: l.writing_feedback_id ?? 0,
              n,
            })
          : t("notebook.source.speaking", {
              exercise: l.speaking_exercise_id ?? 0,
              take: l.speaking_take_number ?? 0,
              version: l.speaking_transcript_version ?? 0,
              feedback: l.speaking_feedback_id ?? 0,
              n,
            });
  return <p className="hint">{text}</p>;
}

function Attempt({ item }: { item: NotebookItem }) {
  const { t } = useI18n();
  if (item.quote)
    return (
      <p>
        <span className="label">{t("notebook.item.yourWords")}</span>{" "}
        <span lang="fr" className="french">
          « {item.quote} »
        </span>
      </p>
    );
  if (item.source.attempt)
    return (
      <p>
        <span className="label">{t("notebook.item.yourAnswer")}</span>{" "}
        <span lang="fr" className="french">
          {item.source.attempt}
        </span>
      </p>
    );
  return <p className="hint">{t("notebook.item.noAttempt")}</p>;
}

export function Reference({ item }: { item: NotebookItem }) {
  const { t } = useI18n();
  return (
    <div
      className="notebook-reference"
      role="group"
      aria-label={t("notebook.item.referenceRegion")}
    >
      <p className="notebook-side">
        {item.reference_origin === "authored"
          ? t("sections.side.authored")
          : t("sections.side.generated", {
              generator: item.generator || t("sections.side.unknownGenerator"),
            })}
      </p>
      <p>
        <span className="label">
          {t(
            item.quote
              ? "notebook.item.suggestion"
              : item.reference_origin === "authored"
                ? "notebook.item.reference"
                : "notebook.item.suggestedAnswer",
          )}
        </span>{" "}
        <span lang="fr" className="french">
          {item.reference}
        </span>{" "}
        <SayButton text={item.reference} />
      </p>
      <p>
        <span className="label">{t("notebook.item.why")}</span>{" "}
        <StoredText
          primary={item.explanation_en}
          variants={{ en: item.explanation_en, zh: item.explanation_zh }}
          kind="explanation"
        />
      </p>
    </div>
  );
}

function RetryToggle({
  item,
  onChanged,
}: {
  item: NotebookItem;
  onChanged: (it: NotebookItem) => void;
}) {
  const { t } = useI18n();
  const [state, setState] = useState<
    { status: "idle" | "sending" } | { status: "error"; message: string }
  >({ status: "idle" });
  const toggle = async () => {
    setState({ status: "sending" });
    try {
      onChanged(
        (await api.setNotebookRetry(item.entry_id, !item.retry.marked)).item,
      );
      setState({ status: "idle" });
    } catch (e) {
      setState({ status: "error", message: describe(e) });
    }
  };
  return (
    <>
      <button
        type="button"
        className={item.retry.marked ? "ghost" : undefined}
        aria-pressed={item.retry.marked}
        disabled={state.status === "sending"}
        onClick={toggle}
      >
        {item.retry.marked
          ? t("notebook.retry.marked")
          : t("notebook.retry.mark")}
      </button>
      {state.status === "error" ? (
        <span className="banner error" role="alert">
          {t("notebook.retry.failed", { message: state.message })}
        </span>
      ) : null}
    </>
  );
}

function MistakeList({
  onOpenSource,
  onOpenRecord,
}: {
  onOpenSource?: (o: SourceOpen) => void;
  onOpenRecord?: (entryId: number) => void;
}) {
  const { t, tp } = useI18n();
  const { mode: explanationMode } = useExplanationLanguage();
  const [ankiNote, setAnkiNote] = useState<string | null>(null);
  const [skill, setSkill] = useState<Skill | undefined>(undefined);
  const [marked, setMarked] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const [items, replace] = useNotebook({ skill, marked }, epoch);
  useEffect(() => setAnkiNote(null), [skill, marked, epoch]);
  // Anki file (A2): the items on screen that have a reference sentence.
  const downloadAnki = (shown: NotebookItem[]) => {
    const made = ankiNotebookRows(shown, explanationMode, {
      why: t("notebook.item.why"),
      source: (id) => t("vocabulary.anki.source", { id }),
      origin: (it) =>
        it.reference_origin === "authored"
          ? t("sections.side.authored")
          : t("sections.side.generated", { generator: it.generator || t("sections.side.unknownGenerator") }),
    });
    const file = ankiFile({ deck: "French::Corrected sentences", rows: made.rows });
    if (file.count === 0) {
      setAnkiNote(t("notebook.anki.nothing", { noReference: made.noReference }));
      return;
    }
    const name = ankiFileName("flh-corrected-sentences", new Date());
    saveTextFile(name, file.text);
    const noOwn = made.noOwnSentence + file.emptyFront;
    setAnkiNote(
      tp("notebook.anki.done", file.count, { file: name }) +
        (made.noReference + noOwn + file.repeated > 0
          ? " " + t("notebook.anki.left", { noReference: made.noReference, noOwn, repeated: file.repeated })
          : ""),
    );
  };
  return (
    <section className="panel" aria-label={t("notebook.list.region")}>
      <h2>{t("notebook.list.heading")}</h2>
      <p className="hint">{t("notebook.list.hint")}</p>
      <div
        className="view-tabs"
        role="group"
        aria-label={t("notebook.filter.skill")}
      >
        <button
          type="button"
          aria-pressed={skill === undefined}
          onClick={() => setSkill(undefined)}
        >
          {t("notebook.filter.all")}
        </button>
        {SKILLS.map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={skill === s}
            onClick={() => setSkill(s)}
          >
            {t(skillKey[s])}
          </button>
        ))}
      </div>
      <label className="notebook-filter">
        <input
          type="checkbox"
          checked={marked}
          onChange={(e) => setMarked(e.target.checked)}
        />{" "}
        {t("notebook.filter.marked")}
      </label>
      {items.status === "loading" ? (
        <p className="hint" role="status">
          {t("notebook.loading")}
        </p>
      ) : items.status === "error" ? (
        <div className="banner error" role="alert">
          {t("notebook.list.failed", { message: items.message })}{" "}
          <button
            type="button"
            className="ghost"
            onClick={() => setEpoch((n) => n + 1)}
          >
            {t("common.retry")}
          </button>
        </div>
      ) : items.data.length === 0 ? (
        <p className="empty">{t("notebook.list.empty")}</p>
      ) : (
        <>
          <p className="hint" role="status">
            {tp("notebook.list.count", items.data.length)}
          </p>
          <p className="hint">{t("notebook.anki.hint")}</p>
          <button type="button" onClick={() => downloadAnki(items.data)}>
            {t("notebook.anki.button")}
          </button>
          {ankiNote ? (
            <p className="hint" role="status">
              {ankiNote}
            </p>
          ) : null}
          <ol className="listening-items">
            {items.data.map((it) => (
              <NotebookEntry
                key={it.entry_id}
                item={it}
                onChanged={replace}
                onOpenSource={onOpenSource}
                onOpenRecord={onOpenRecord}
              />
            ))}
          </ol>
        </>
      )}
      <p className="hint">{t("notebook.unlinked")}</p>
    </section>
  );
}

function NotebookEntry({
  item,
  onChanged,
  onOpenSource,
  onOpenRecord,
}: {
  item: NotebookItem;
  onChanged: (it: NotebookItem) => void;
  onOpenSource?: (o: SourceOpen) => void;
  onOpenRecord?: (entryId: number) => void;
}) {
  const { t } = useI18n();
  const [shown, setShown] = useState(false);
  const open = sourceOpen(item);
  if (item.source_status !== "resolved")
    return (
      <li
        className="listening-item notebook-item"
        role="group"
        aria-label={t("notebook.item.region", { id: item.entry_id })}
      >
        <p>
          <span className="tag">{t(skillKey[item.skill])}</span>{" "}
          {item.retry.marked ? (
            <span className="tag">{t("notebook.retry.tag")}</span>
          ) : null}
        </p>
        <div className="banner error" role="status">
          {t(
            item.source_status === "missing"
              ? "sections.source.missing"
              : "sections.source.unusable",
            {
              type: codeWord(t, "today.sourceType", item.source.type),
              record: item.source.record_id,
              n: item.source.item,
            },
          )}
        </div>
        <p>
          <span className="label">{t("notebook.item.record")}</span>{" "}
          <span lang="fr">{item.record.original_input}</span>
        </p>
        <div className="actions">
          {onOpenRecord ? (
            <button
              type="button"
              className="ghost"
              onClick={() => onOpenRecord(item.entry_id)}
            >
              {t("notebook.item.openRecord", { id: item.entry_id })}
            </button>
          ) : null}
          <RetryToggle item={item} onChanged={onChanged} />
        </div>
      </li>
    );
  return (
    <li
      className="listening-item notebook-item"
      role="group"
      aria-label={t("notebook.item.region", { id: item.entry_id })}
    >
      <p>
        <span className="tag">{t(skillKey[item.skill])}</span>{" "}
        <strong>{item.title}</strong>{" "}
        {item.retry.marked ? (
          <span className="tag">{t("notebook.retry.tag")}</span>
        ) : null}
      </p>
      <p>
        <span className="label">{t("notebook.item.prompt")}</span>{" "}
        <span lang="fr" className="french">
          {item.prompt}
        </span>
      </p>
      <div
        className="notebook-mine"
        role="group"
        aria-label={t("sections.side.mine")}
      >
        <p className="notebook-side">{t("sections.side.mine")}</p>
        <Attempt item={item} />
        <p>
          <span className="label">{t("notebook.item.record")}</span>{" "}
          <span lang="fr">{item.record.original_input}</span>
        </p>
      </div>
      {shown ? <Reference item={item} /> : null}
      <SourceLine item={item} />
      <SavedOn at={item.saved_at} />
      {item.latest_version ? (
        <p className="hint">
          {t(
            isScriptItem(item)
              ? "sections.source.newerRevision"
              : "sections.source.newer",
            { version: item.latest_version },
          )}
        </p>
      ) : null}
      <div className="actions">
        {!shown ? (
          <button type="button" onClick={() => setShown(true)}>
            {t("notebook.item.show")}
          </button>
        ) : null}
        {open && onOpenSource ? (
          <button
            type="button"
            className="ghost"
            onClick={() => onOpenSource(open)}
          >
            {t("notebook.item.openSource")}
          </button>
        ) : null}
        {onOpenRecord ? (
          <button
            type="button"
            className="ghost"
            onClick={() => onOpenRecord(item.entry_id)}
          >
            {t("notebook.item.openRecord", { id: item.entry_id })}
          </button>
        ) : null}
        <RetryToggle item={item} onChanged={onChanged} />
      </div>
    </li>
  );
}

type SelfCheck = "got" | "notyet";

// The dictation comparison's hints, which are worded for any two French texts;
// only a missing word is worded for a retry.
const diffCategoryKey: Record<DictationCategory, MessageKey> = {
  number: "dictation.category.number",
  homophone: "dictation.category.homophone",
  joining: "dictation.category.joining",
  accent: "dictation.category.accent",
  shortForm: "dictation.category.shortForm",
  eEnding: "dictation.category.eEnding",
  silentEnding: "dictation.category.silentEnding",
  spelling: "dictation.category.spelling",
  otherWord: "dictation.category.otherWord",
  missing: "notebook.diff.missing",
  extra: "dictation.category.extra",
};

// Rendered only for a revealed card: it shows words of the reference. Each side
// is named in words, so the meaning does not rest on colour or line style.
export function RetryDifferences({
  item,
  typed,
}: {
  item: NotebookItem;
  typed: string;
}) {
  const { t } = useI18n();
  const diff = retryDiff(item.reference, typed);
  if (diff.status === "none") return null;
  const side = diffSide(item.reference_origin);
  const heading = t(
    side === "authored" ? "notebook.diff.authored" : "notebook.diff.suggestion",
  );
  return (
    <div className="writing-diff" role="group" aria-label={heading}>
      <p className="notebook-side">{heading}</p>
      {diff.status === "same" ? (
        <p>{t("notebook.diff.same")}</p>
      ) : (
        <>
          <p className="hint">{t("notebook.diff.hint")}</p>
          <ul className="listening-steps">
            {diff.differences.map((d, i) => (
              <li key={i}>
                {t(diffCategoryKey[d.category!])}
                {d.typed ? (
                  <>
                    {" "}
                    <span className="label">
                      {t("notebook.diff.typed")}
                    </span>{" "}
                    <del lang="fr" className="french">
                      {d.typed}
                    </del>
                  </>
                ) : null}
                {d.expected ? (
                  <>
                    {" "}
                    <span className="label">
                      {t(
                        side === "authored"
                          ? "notebook.diff.inReference"
                          : "notebook.diff.inSuggestion",
                      )}
                    </span>{" "}
                    <ins lang="fr" className="french">
                      {d.expected}
                    </ins>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

// RetrySession is Recall Practice over marked items from every skill. Typed
// answers and self-checks live in this component only: nothing is sent except
// an explicit "Remove from the retry list".
function RetrySession({
  onOpenSource,
}: {
  onOpenSource?: (o: SourceOpen) => void;
}) {
  const { t, tp } = useI18n();
  const [epoch, setEpoch] = useState(0);
  const [allItems, replace] = useNotebook({ marked: true }, epoch);
  // An item whose source can no longer be read has nothing to practise; it is
  // left out and counted, never shown with a guessed prompt.
  const items: Load<NotebookItem[]> =
    allItems.status === "ready"
      ? {
          status: "ready",
          data: allItems.data.filter((it) => it.source_status === "resolved"),
        }
      : allItems;
  const leftOut =
    allItems.status === "ready"
      ? allItems.data.length -
        (items.status === "ready" ? items.data.length : 0)
      : 0;
  const [started, setStarted] = useState<NotebookItem[] | null>(null);
  const [pos, setPos] = useState(0);
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [revealed, setRevealed] = useState<Record<number, boolean>>({});
  // The pressed Start / Next / Finish / Reveal button is replaced by what follows it, which would leave
  // keyboard focus on <body>: the item heading takes focus when the item changes, the revealed
  // reference when it is shown.
  const headingRef = useRef<HTMLHeadingElement>(null);
  const revealRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (started) headingRef.current?.focus();
  }, [started, pos]);
  const revealedNow = started && pos < started.length ? revealed[started[pos].entry_id] === true : false;
  useEffect(() => {
    if (revealedNow) revealRef.current?.focus();
  }, [revealedNow, pos]);
  const [checks, setChecks] = useState<Record<number, SelfCheck>>({});
  // Items had in earlier "practise only" rounds, still removable at the end.
  const [earlier, setEarlier] = useState<NotebookItem[]>([]);
  const restart = (next: NotebookItem[] | null) => {
    setStarted(next);
    setPos(0);
    setAnswers({});
    setRevealed({});
    setChecks({});
  };
  if (items.status === "loading")
    return (
      <p className="hint" role="status">
        {t("notebook.loading")}
      </p>
    );
  if (items.status === "error")
    return (
      <div className="banner error" role="alert">
        {t("notebook.list.failed", { message: items.message })}{" "}
        <button
          type="button"
          className="ghost"
          onClick={() => setEpoch((n) => n + 1)}
        >
          {t("common.retry")}
        </button>
      </div>
    );
  if (!started) {
    const skills = SKILLS.filter((s) =>
      items.data.some((it) => it.skill === s),
    );
    return (
      <section className="panel" aria-label={t("notebook.retry.region")}>
        <h2>{t("notebook.retry.heading")}</h2>
        <p className="hint">{t("notebook.retry.hint")}</p>
        {leftOut > 0 ? (
          <p className="hint">{tp("sections.retry.leftOut", leftOut)}</p>
        ) : null}
        {items.data.length === 0 ? (
          <p className="empty">{t("notebook.retry.none")}</p>
        ) : (
          <>
            <p role="status">
              {tp("notebook.retry.ready", items.data.length)}{" "}
              {t("notebook.retry.skills", {
                skills: skills.map((s) => t(skillKey[s])).join(", "),
              })}
            </p>
            <div className="actions">
              <button
                type="button"
                className="primary"
                onClick={() => setStarted(items.data)}
              >
                {t("notebook.retry.start")}
              </button>
            </div>
          </>
        )}
      </section>
    );
  }
  if (pos >= started.length) {
    const got = started.filter((it) => checks[it.entry_id] === "got");
    const notYet = started.filter((it) => checks[it.entry_id] === "notyet");
    const unchecked = started.length - got.length - notYet.length;
    const removable = [...earlier, ...got];
    return (
      <section className="panel" aria-label={t("notebook.retry.region")}>
        <h2 ref={headingRef} tabIndex={-1}>
          {t("notebook.retry.done")}
        </h2>
        <p role="status">
          {t("notebook.retry.summary", {
            total: started.length,
            got: got.length,
            notyet: started.length - got.length,
          })}
        </p>
        {unchecked > 0 ? (
          <p className="hint">
            {t("notebook.retry.unchecked", { count: unchecked })}
          </p>
        ) : null}
        {/* Only point below when something is listed there (F32B-004). One whole message per case, so each
            language joins its own sentences (no space between Chinese sentences). */}
        <p className="hint">{t(removable.length > 0 ? "notebook.retry.notSavedRemoveBelow" : "notebook.retry.notSaved")}</p>
        {removable.length > 0 ? (
          <ul className="listening-steps">
            {removable.map((it) => {
              const current =
                items.data.find((x) => x.entry_id === it.entry_id) ?? it;
              return (
                <li key={it.entry_id}>
                  {t(skillKey[it.skill])} · {it.title} —{" "}
                  {current.retry.marked ? (
                    <RetryToggle item={current} onChanged={replace} />
                  ) : (
                    t("notebook.retry.removed")
                  )}
                </li>
              );
            })}
          </ul>
        ) : null}
        <div className="actions">
          {notYet.length > 0 ? (
            <button
              type="button"
              className="primary"
              onClick={() => {
                setEarlier(removable);
                restart(notYet);
              }}
            >
              {tp("notebook.retry.onlyNotYet", notYet.length)}
            </button>
          ) : null}
          <button
            type="button"
            className="ghost"
            onClick={() => {
              setEarlier([]);
              restart(null);
              setEpoch((n) => n + 1);
            }}
          >
            {t("notebook.retry.again")}
          </button>
        </div>
      </section>
    );
  }
  const it = started[pos];
  const open = sourceOpen(it);
  const id = it.entry_id;
  return (
    <section className="panel" aria-label={t("notebook.retry.region")}>
      <h2 ref={headingRef} tabIndex={-1}>
        {t("notebook.retry.itemHeading", { n: pos + 1, total: started.length })}
      </h2>
      <div
        className="listening-item"
        role="group"
        aria-label={t("notebook.retry.card", { n: pos + 1 })}
      >
        <p>
          <span className="tag">{t(skillKey[it.skill])}</span>{" "}
          <strong>{it.title}</strong>
        </p>
        {/* Which saved item (and, for a script, which revision) this card is: two
            cards for the same question from two revisions differ here before reveal. */}
        <SourceLine item={it} />
        <p>
          <span className="label">{t("notebook.item.prompt")}</span>{" "}
          <span lang="fr" className="french">
            {it.prompt}
          </span>
        </p>
        <Attempt item={it} />
        {it.hint_en ? (
          <p>
            <span className="label">{t("notebook.item.hint")}</span>{" "}
            <StoredText
              primary={it.hint_en}
              variants={{ en: it.hint_en, zh: it.hint_zh }}
              kind="explanation"
            />
          </p>
        ) : null}
        <label htmlFor={`notebook-retry-${id}`}>
          {t("notebook.retry.try")}
        </label>
        <textarea
          id={`notebook-retry-${id}`}
          lang="fr"
          rows={2}
          maxLength={RETRY_ANSWER_MAX}
          value={answers[id] ?? ""}
          onChange={(e) => setAnswers((a) => ({ ...a, [id]: e.target.value }))}
        />
        {revealed[id] ? (
          <>
            <div ref={revealRef} tabIndex={-1}>
              <Reference item={it} />
              <RetryDifferences item={it} typed={answers[id] ?? ""} />
            </div>
            <div
              className="actions"
              role="group"
              aria-label={t("notebook.retry.checkLabel")}
            >
              <button
                type="button"
                aria-pressed={checks[id] === "got"}
                onClick={() => setChecks((c) => ({ ...c, [id]: "got" }))}
              >
                {t("notebook.retry.got")}
              </button>
              <button
                type="button"
                aria-pressed={checks[id] === "notyet"}
                onClick={() => setChecks((c) => ({ ...c, [id]: "notyet" }))}
              >
                {t("notebook.retry.notyet")}
              </button>
            </div>
            <p className="hint">{t("notebook.retry.checkHint")}</p>
          </>
        ) : null}
        <div className="actions">
          {!revealed[id] ? (
            <button
              type="button"
              className="primary"
              onClick={() => setRevealed((r) => ({ ...r, [id]: true }))}
            >
              {t("notebook.retry.reveal")}
            </button>
          ) : (
            <button
              type="button"
              className="primary"
              onClick={() => setPos((p) => p + 1)}
            >
              {pos + 1 < started.length
                ? t("notebook.retry.next")
                : t("notebook.retry.finish")}
            </button>
          )}
          {open && onOpenSource ? (
            <button
              type="button"
              className="ghost"
              onClick={() => onOpenSource(open)}
            >
              {t("notebook.item.openSource")}
            </button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
