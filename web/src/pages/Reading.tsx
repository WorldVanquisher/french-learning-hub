import { OperatorHint } from "../components/OperatorHint";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { STARTER_GENERATOR, STARTER_PACK_PREFIX } from "../api/starter";
import type { ContinueItem } from "./ContinueLearning";
import { StarterDayNext } from "./StarterCourse";
import * as api from "../api/client";
import { describeFailure } from "../signedOut";
import { AboutThisPage, useNarrowScreen } from "../components/AboutThisPage";
import { readKept, writeKept, dropKept } from "../keptText";
import { leaveOpenedItem, openedItem, recordOpenedItem, useOpenedItemKept, useOpenedItemPop } from "../sectionAddress";
import { ApiError, NetworkError } from "../api/client";
import { StoredText } from "../components/ExplanationText";
import { NotebookOrigin, notebookItemDomId, type NotebookTarget } from "../components/NotebookOrigin";
import { MAX_TEXT_FILE_BYTES, readFileText } from "../components/readFileText";
import { codeWord } from "../i18n/codeWord";
import { ContentReports } from "../components/ContentReports";
import { ReportIssue } from "../components/ReportIssue";
import { msg, useI18n, type MessageKey, type MessageRef } from "../i18n";
import type {
  ReadingAskedConcept,
  ReadingEvidence,
  ReadingExamples,
  ReadingExercise,
  ReadingFailureCode,
  ReadingItem,
  ReadingItemKind,
  ReadingLessonState,
  ReadingLessonView,
  ReadingList,
  ReadingPassage,
  ReadingPreparation,
} from "../types/reading";
import { randomOperationId } from "./annotationOperation";
import { alreadySaved, sourceRef, useCaptureBody, useFocusWhen } from "./notebookLink";
import { ARTICLE_LIMITS, checkArticle, convertArticle } from "./reading/articleFile";
import { AskedMarksSwitch, useAskedMarks, withoutEvidence } from "./reading/AskedMarks";
import { SavedWordsOpenScope, SavedWordsSwitch, SavedWordText, useSavedWords } from "./reading/SavedWordMarks";
import { SavePhraseScope } from "./reading/SavePhraseScope";
import { WordLookup } from "../components/WordLookup";

// Exam Reading v1 (private workbench only; never in the public demo).
//
// - A lesson is a French passage: the learner's own (title, text, optional
//   https link that is never fetched) or an authored, reviewed example from the
//   embedded pack, imported with no model call.
// - The passage stays visible while the learner answers. Reference answers,
//   explanations, wrong-answer reasons and evidence highlights stay hidden
//   until "Reveal answers and evidence"; then each cited excerpt can be shown
//   and highlighted in its paragraph. Answers are never sent or logged; typed
//   answers are kept on this device only (keptText.ts) so a reload keeps them.
//   Self-checks stay in component state. Practice, not an exam score.
// - Preparing an exercise for a learner passage is one explicit request under
//   a key, with the Listening recovery rules (look a lost response up first;
//   an unknown outcome needs an acknowledged retry; nothing retries itself).
// - A missed point becomes a learning record only through an explicit
//   "Save learning record" via the existing capture path (source "manual").
// - A .txt or .md file can fill the passage form (reading/articleFile.ts). It
//   is read in the browser; saving is the same explicit request.

type Load<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; data: T };


function useLoad<T>(key: string, load: () => Promise<T>, epoch: number): Load<T> {
  const { t } = useI18n();
  const [state, setState] = useState<{ key: string; epoch: number; load: Load<T> }>({ key, epoch, load: { status: "loading" } });
  useEffect(() => {
    let active = true;
    load().then(
      (data) => active && setState({ key, epoch, load: { status: "ready", data } }),
      (e: unknown) => active && setState({ key, epoch, load: { status: "error", message: describeFailure(t, e) } }),
    );
    return () => {
      active = false;
    };
    // `load` is recreated each render; `key` and `epoch` identify the request.
  }, [key, epoch]);
  return state.key === key && state.epoch === epoch ? state.load : { status: "loading" };
}

const kindKey: Record<ReadingItemKind, MessageKey> = {
  main_idea: "reading.kind.main_idea",
  detail: "reading.kind.detail",
  inference: "reading.kind.inference",
};
const stateKey: Record<ReadingLessonState, MessageKey> = {
  ready_to_prepare: "reading.state.ready",
  in_progress: "reading.state.inProgress",
  prepared: "reading.state.prepared",
  failed: "reading.state.failed",
  outcome_unknown: "reading.state.unknown",
};
const failureKey: Record<ReadingFailureCode, MessageKey> = {
  provider_timeout: "reading.failure.provider_timeout",
  provider_unavailable: "reading.failure.provider_unavailable",
  invalid_output: "reading.failure.invalid_output",
};

export function Reading({
  onOpenRecord,
  openRequest,
  onOpenStarter,
}: {
  onOpenRecord?: (entryId: number) => void;
  openRequest?: { lessonId: number; nonce: number; target?: NotebookTarget } | null;
  // Opens another part of a starter course day (the end of a starter reading, DF-002).
  onOpenStarter?: (item: ContinueItem) => void;
} = {}) {
  // An open lesson is one history entry (sectionAddress.ts, ST-003), and a
  // reload opens the same lesson again (ST-002).
  const [screen, setScreen] = useState<{ kind: "list" } | { kind: "lesson"; id: number }>(() => {
    const id = openedItem("reading");
    return id === null ? { kind: "list" } : { kind: "lesson", id };
  });
  const [epoch, setEpoch] = useState(0);
  const open = (id: number) => {
    recordOpenedItem("reading", id);
    setScreen({ kind: "lesson", id });
  };
  const toList = () => {
    setEpoch((n) => n + 1);
    setScreen({ kind: "list" });
  };
  useOpenedItemKept("reading", screen.kind === "list" ? null : screen.id);
  useOpenedItemPop("reading", (id) => {
    if (id === null) {
      if (screen.kind !== "list") toList();
    } else setScreen((s) => (s.kind === "lesson" && s.id === id ? s : { kind: "lesson", id }));
  });
  // A Mistake Notebook link opens the lesson its item came from.
  useEffect(() => {
    if (openRequest) open(openRequest.lessonId);
    // Only a new request opens; `open` is recreated each render.
  }, [openRequest]);
  return (
    <main className="reading">
      {screen.kind === "list" ? (
        <LessonList epoch={epoch} onOpen={open} />
      ) : (
        <LessonScreen
          key={screen.id}
          id={screen.id}
          onBack={() => {
            if (leaveOpenedItem("reading") === "replaced") toList();
          }}
          onOpenRecord={onOpenRecord}
          onOpenStarter={onOpenStarter}
          target={openRequest && openRequest.lessonId === screen.id ? openRequest.target ?? null : null}
        />
      )}
    </main>
  );
}

function LessonList({ epoch, onOpen }: { epoch: number; onOpen: (id: number) => void }) {
  const { t } = useI18n();
  const [retry, setRetry] = useState(0);
  const list = useLoad<ReadingList>("list", () => api.listReading(), epoch * 100 + retry);
  const examples = useLoad<ReadingExamples>("examples", () => api.listReadingExamples(), epoch * 100 + retry);
  return (
    <>
      <ExamplesPanel examples={examples} onOpen={onOpen} />
      <AddPassageForm onSaved={onOpen} />
      <section className="panel" aria-label={t("reading.list.region")}>
        <h2>{t("reading.list.heading")}</h2>
        {list.status === "loading" ? (
          <p className="hint" role="status">{t("reading.list.loading")}</p>
        ) : list.status === "error" ? (
          <div className="banner error" role="alert">
            {t("reading.list.failed", { message: list.message })}{" "}
            <button type="button" className="ghost" onClick={() => setRetry((n) => n + 1)}>
              {t("common.retry")}
            </button>
          </div>
        ) : list.data.lessons.length === 0 ? (
          <p className="empty">{t("reading.list.empty")}</p>
        ) : (
          <ul className="listening-list">
            {list.data.lessons.map((row) => (
              <li key={row.lesson.id}>
                <button type="button" className="link-button" onClick={() => onOpen(row.lesson.id)}>
                  {row.lesson.title}
                </button>{" "}
                <span className="tag">{t(stateKey[row.state])}</span>
                {row.lesson.origin === "authored" ? (
                  <>
                    {" "}
                    <span className="tag">{t("reading.origin.authored")}</span>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
      <ContentReports />
    </>
  );
}

function ExamplesPanel({ examples, onOpen }: { examples: Load<ReadingExamples>; onOpen: (id: number) => void }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const use = async (passageId: string) => {
    setBusy(passageId);
    setError(null);
    try {
      const v = await api.importReadingExample(passageId);
      onOpen(v.lesson.id);
    } catch (e) {
      setError(e instanceof NetworkError ? t("reading.examples.unknown") : t("reading.examples.failed", { message: describeFailure(t, e) }));
      setBusy(null);
    }
  };
  return (
    <section className="panel" aria-label={t("reading.examples.region")}>
      <h2>{t("reading.examples.heading")}</h2>
      <p className="hint">{t("reading.examples.hint")}</p>
      {examples.status === "loading" ? (
        <p className="hint" role="status">{t("reading.list.loading")}</p>
      ) : examples.status === "error" ? (
        <p className="hint" role="status">{t("reading.examples.failed", { message: examples.message })}</p>
      ) : (
        <ul className="listening-list">
          {examples.data.examples.map((e) => (
            <li key={e.id}>
              <span className="reading-example-title">{e.title}</span>{" "}
              <span className="hint">{t("reading.examples.meta", { format: codeWord(t, "reading.format", e.format), level: e.style_level, questions: e.questions })}</span>{" "}
              {e.imported_lesson_id !== null ? (
                <button type="button" className="ghost" onClick={() => onOpen(e.imported_lesson_id!)}>
                  {t("reading.examples.open")}
                </button>
              ) : (
                <button type="button" disabled={busy !== null} onClick={() => use(e.id)}>
                  {t("reading.examples.use")}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {error ? (
        <div className="banner error" role="alert">
          {error}
        </div>
      ) : null}
    </section>
  );
}

type PassageDraft = { title: string; text: string };

const grouped = (n: number) => n.toLocaleString("en-US");

// ArticleImport fills the passage form from a .txt or .md file, read in this
// browser: nothing is requested, uploaded or stored, and only the form's own
// button saves. A title the learner typed is kept. What the form held before
// the last file can be put back.
function ArticleImport({ draft, onChange }: { draft: PassageDraft; onChange: (next: PassageDraft) => void }) {
  const { t, render } = useI18n();
  const [notes, setNotes] = useState<MessageRef[]>([]);
  const [error, setError] = useState<MessageRef | null>(null);
  const [previous, setPrevious] = useState<{ draft: PassageDraft; filled: string | null } | null>(null);
  // The limits are stated once a file has been loaded, and follow the form.
  const [used, setUsed] = useState(false);
  const latest = useRef(draft);
  latest.current = draft;
  // The title the last file filled in, which the next file may replace.
  const filled = useRef<string | null>(null);
  const newest = useRef(0);

  const refuse = (reason: MessageRef) => {
    setNotes([]);
    setError(msg("reading.import.unchanged", { reason }));
  };
  const load = async (input: HTMLInputElement) => {
    const file = input.files?.[0];
    if (!file) return;
    input.value = ""; // the same file can be chosen again
    const request = ++newest.current;
    if (file.size > MAX_TEXT_FILE_BYTES) {
      refuse(msg("reading.import.tooBig", { file: file.name }));
      return;
    }
    let raw: string;
    try {
      raw = await readFileText(file);
    } catch (e) {
      if (request === newest.current) refuse(msg("reading.import.readFailed", { file: file.name, message: describeFailure(t, e) }));
      return;
    }
    if (request !== newest.current) return;
    const result = convertArticle(raw, file.name);
    if (!result.ok) {
      refuse(msg(`reading.import.error.${result.error}`));
      return;
    }
    const before = latest.current;
    const wasFilled = filled.current;
    const ours = before.title.trim() === "" || before.title === filled.current;
    const title = ours ? (result.title ?? "") : before.title;
    filled.current = ours ? result.title : null;
    const said = [msg("reading.import.done", { file: file.name })];
    if (ours && result.title !== null) said.push(msg("reading.import.titleFilled"));
    // Loading the same file again keeps the earlier form at hand.
    if (before.text !== result.text || before.title !== title) setPrevious(before.text.trim() !== "" ? { draft: before, filled: wasFilled } : null);
    setUsed(true);
    setError(null);
    setNotes(said);
    onChange({ title, text: result.text });
  };
  const over = used ? checkArticle(draft.text) : null;
  const titleChars = used ? [...draft.title.trim()].length : 0;
  const exceeded =
    over !== null && (over.extraChars > 0 || over.extraParagraphs > 0 || over.longParagraphs.length > 0 || titleChars > ARTICLE_LIMITS.titleChars);
  return (
    <div className="reading-import">
      <div className="actions">
        <label className="file-input">
          {t("reading.import.file")}
          <input type="file" accept=".txt,.md,.markdown,text/plain,text/markdown" onChange={(e) => void load(e.target)} />
        </label>
        {previous !== null ? (
          <button
            type="button"
            className="ghost"
            onClick={() => {
              // A swap, so edits made since are not lost either.
              const now = { draft: latest.current, filled: filled.current };
              filled.current = previous.filled;
              onChange(previous.draft);
              setPrevious(now.draft.text.trim() !== "" ? now : null);
              setNotes([]);
              setError(null);
            }}
          >
            {t("reading.import.restore")}
          </button>
        ) : null}
      </div>
      <p className="hint">{t("reading.import.hint")}</p>
      {error ? (
        <div className="banner error" role="alert">
          {render(error)}
        </div>
      ) : null}
      <div role="status">
        {notes.map((note) => (
          <p className="hint" key={note.msgKey}>
            {render(note)}
          </p>
        ))}
      </div>
      {over && exceeded ? (
        <div className="banner info" role="note">
          {titleChars > ARTICLE_LIMITS.titleChars ? (
            <p>{t("reading.import.longTitle", { chars: grouped(titleChars), limit: ARTICLE_LIMITS.titleChars })}</p>
          ) : null}
          {over.extraChars > 0 ? (
            <p>{t("reading.import.tooManyChars", { chars: grouped(over.chars), over: grouped(over.extraChars), limit: grouped(ARTICLE_LIMITS.chars) })}</p>
          ) : null}
          {over.extraParagraphs > 0 ? (
            <p>{t("reading.import.tooManyParagraphs", { count: over.paragraphs, over: over.extraParagraphs, limit: ARTICLE_LIMITS.paragraphs })}</p>
          ) : null}
          {over.longParagraphs.slice(0, 3).map((long) => (
            <p key={long.id}>{t("reading.import.longParagraph", { id: long.id, chars: grouped(long.chars), limit: grouped(ARTICLE_LIMITS.paragraphChars) })}</p>
          ))}
          {over.longParagraphs.length > 3 ? <p>{t("reading.import.moreLongParagraphs", { count: over.longParagraphs.length - 3 })}</p> : null}
          <p>{t("reading.import.shorten")}</p>
        </div>
      ) : null}
    </div>
  );
}

function AddPassageForm({ onSaved }: { onSaved: (id: number) => void }) {
  const { t } = useI18n();
  const [title, setTitle] = useState("");
  const [link, setLink] = useState("");
  const [text, setText] = useState("");
  const [state, setState] = useState<{ status: "idle" | "saving" } | { status: "error"; message: string }>({ status: "idle" });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setState({ status: "saving" });
    try {
      const v = await api.createReading({ title, text, source_url: link });
      onSaved(v.lesson.id);
    } catch (e) {
      setState({ status: "error", message: e instanceof NetworkError ? t("reading.add.unknown") : t("reading.add.failed", { message: describeFailure(t, e) }) });
    }
  };
  return (
    <form className="panel listening-add" aria-label={t("reading.add.region")} onSubmit={submit}>
      <h2>{t("reading.add.heading")}</h2>
      <p className="hint">{t("reading.add.hint")}</p>
      <ArticleImport
        draft={{ title, text }}
        onChange={(next) => {
          setTitle(next.title);
          setText(next.text);
        }}
      />
      <label htmlFor="reading-title">{t("reading.add.title")}</label>
      <input id="reading-title" type="text" value={title} required maxLength={200} onChange={(e) => setTitle(e.target.value)} />
      <label htmlFor="reading-link">{t("reading.add.link")}</label>
      <input id="reading-link" type="url" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://…" />
      <label htmlFor="reading-text">{t("reading.add.text")}</label>
      <textarea id="reading-text" lang="fr" rows={10} value={text} required onChange={(e) => setText(e.target.value)} />
      <p className="hint">{t("reading.add.format")}</p>
      {state.status === "error" ? (
        <div className="banner error" role="alert">
          {state.message}
        </div>
      ) : null}
      <div className="actions">
        <button type="submit" className="primary" disabled={state.status === "saving"}>
          {t("reading.add.save")}
        </button>
      </div>
    </form>
  );
}

type Highlight = { segment: string; excerpt: string } | null;

function LessonScreen({
  id,
  onBack,
  onOpenRecord,
  onOpenStarter,
  target = null,
}: {
  id: number;
  onBack: () => void;
  onOpenRecord?: (entryId: number) => void;
  onOpenStarter?: (item: ContinueItem) => void;
  target?: NotebookTarget | null;
}) {
  const { t } = useI18n();
  const [epoch, setEpoch] = useState(0);
  const lesson = useLoad<ReadingLessonView>(String(id), () => api.getReading(id), epoch);
  const [highlight, setHighlight] = useState<Highlight>(null);
  // "Mark my saved words": off by default; the saved list is read only once it is on.
  const [marksOn, setMarksOn] = useState(false);
  const [marksRetry, setMarksRetry] = useState(0);
  const passageEmpty = lesson.status === "ready" && lesson.data.passage.segments.every((s) => !s.text.trim());
  const words = useSavedWords(marksOn && !passageEmpty, marksRetry);
  // "Mark the structures I asked about": off by default, read only once it is on.
  // Until the shown exercise's answers are revealed, its evidence stays unmarked.
  const [askedOn, setAskedOn] = useState(false);
  const [askedRetry, setAskedRetry] = useState(0);
  const [revealedId, setRevealedId] = useState<number | null>(null);
  const passageId = lesson.status === "ready" ? lesson.data.passage.id : 0;
  const asked = useAskedMarks(id, passageId, askedOn && lesson.status === "ready" && !passageEmpty, askedRetry);
  const shownExercise = lesson.status === "ready" ? (lesson.data.exercises.find((e) => e.passage_id === lesson.data.passage.id && e.status === "completed") ?? null) : null;
  const hiddenEvidence = useMemo(
    () => (shownExercise && revealedId !== shownExercise.id ? (shownExercise.content?.items.flatMap((i) => i.evidence) ?? []) : []),
    [shownExercise, revealedId],
  );
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), [lesson.status]);
  const back = (
    <button type="button" className="ghost" onClick={onBack}>
      {t("reading.back")}
    </button>
  );
  if (lesson.status !== "ready")
    return (
      <section className="panel" aria-label={t("reading.lesson.region")}>
        <h2 ref={headingRef} tabIndex={-1}>
          {t("reading.lesson.heading", { id })}
        </h2>
        {back}
        {lesson.status === "loading" ? (
          <p className="hint" role="status">{t("reading.lesson.loading")}</p>
        ) : (
          <div className="banner error" role="alert">
            {t("reading.lesson.failed", { message: lesson.message })}{" "}
            <button type="button" className="ghost" onClick={() => setEpoch((n) => n + 1)}>
              {t("common.retry")}
            </button>
          </div>
        )}
      </section>
    );
  const v = lesson.data;
  const current = v.exercises.find((e) => e.passage_id === v.passage.id && e.status === "completed") ?? null;
  const latestPrep = v.preparations[0] ?? null;
  const latestForPassage = v.exercises.find((e) => e.passage_id === v.passage.id) ?? null;
  const settled = !latestPrep || (latestPrep.state !== "unknown" && latestPrep.state !== "in_progress");
  const lastFailed = settled && latestForPassage && latestForPassage.status === "failed" ? latestForPassage : null;
  const showIn = (e: ReadingEvidence) => {
    setHighlight(e);
    document.getElementById(segmentDomId(v.lesson.id, e.segment))?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  };
  return (
    <div>
      <section className="panel" aria-label={t("reading.lesson.region")}>
        <h2 ref={headingRef} tabIndex={-1} className="library-title">
          {v.lesson.title}
        </h2>
        <div className="actions">
          {back}
          {v.lesson.source_url ? (
            <a href={v.lesson.source_url} target="_blank" rel="noopener noreferrer">
              {t("reading.source.open")}
            </a>
          ) : null}
        </div>
        <AboutThisPage>
          <p className="hint">
            {v.lesson.pack_passage_id?.startsWith(STARTER_PACK_PREFIX)
              ? t("reading.lesson.starter")
              : v.lesson.origin === "authored"
              ? t("reading.lesson.authored")
              : t("reading.lesson.version", { version: v.passage.version, count: v.passage.segments.length })}
          </p>
          <p className="hint">{t("reading.practiceNotice")}</p>
        </AboutThisPage>
      </section>
      {target ? <NotebookOrigin skill="reading" target={target} shownExerciseId={current?.id ?? null} currentVersion={v.passage.version} /> : null}
      <div className="reading-layout">
        <PassageView
          lessonId={v.lesson.id}
          title={v.lesson.title}
          passage={v.passage}
          highlight={highlight}
          marks={{ on: marksOn, set: setMarksOn, words, empty: passageEmpty, retry: () => setMarksRetry((n) => n + 1), onOpenRecord }}
          asked={{ on: askedOn, set: setAskedOn, state: asked, hidden: hiddenEvidence, retry: () => setAskedRetry((n) => n + 1) }}
        />
        <div>
          {lastFailed && !current ? (
            <div className="banner error" role="status">
              {t("reading.prepare.lastFailed", { reason: t(failureKey[lastFailed.failure_code ?? "provider_unavailable"]) })}
            </div>
          ) : null}
          {current ? (
            <ExerciseView
              key={current.id}
              view={v}
              exercise={current}
              onShow={showIn}
              onHide={() => setHighlight(null)}
              onReveal={() => setRevealedId(current.id)}
              onOpenRecord={onOpenRecord}
              targetItem={target && target.exerciseId === current.id ? target.item : null}
            />
          ) : (
            <PrepareSection
              id={id}
              enabled={v.generation.enabled}
              generator={v.generation.generator}
              latest={latestPrep}
              onDone={() => setEpoch((n) => n + 1)}
            />
          )}
        </div>
      </div>
      {onOpenStarter && v.lesson.pack_passage_id?.startsWith(STARTER_PACK_PREFIX) ? <StarterDayNext lessonId={v.lesson.id} onOpen={onOpenStarter} /> : null}
    </div>
  );
}

const segmentDomId = (lessonId: number, segment: string) => `reading-${lessonId}-${segment}`;

// PassageView always shows the passage. A highlight exists only after reveal,
// when the learner asks to see a cited excerpt; the excerpt occurs exactly once
// in its paragraph (validated by the backend), so it is marked where it is.
function PassageView({
  lessonId,
  title,
  passage,
  highlight,
  marks,
  asked,
}: {
  lessonId: number;
  title: string;
  passage: ReadingPassage;
  highlight: Highlight;
  marks: { on: boolean; set: (on: boolean) => void; words: ReturnType<typeof useSavedWords>; empty: boolean; retry: () => void; onOpenRecord?: (entryId: number) => void };
  asked: { on: boolean; set: (on: boolean) => void; state: ReturnType<typeof useAskedMarks>; hidden: ReadingEvidence[]; retry: () => void };
}) {
  const { t } = useI18n();
  const narrow = useNarrowScreen();
  // Each paragraph's asked spans, without the evidence still hidden; stable while
  // nothing changes, so the paragraphs' marks are not recomputed on every render.
  const askedBySegment = useMemo(() => {
    const out = new Map<string, { spans: ReturnType<typeof withoutEvidence>; concepts: Map<number, ReadingAskedConcept> }>();
    if (asked.state.status !== "ready") return out;
    for (const s of passage.segments) {
      out.set(s.id, { spans: withoutEvidence(asked.state.bySegment.get(s.id) ?? [], s.text, s.id, asked.hidden), concepts: asked.state.concepts });
    }
    return out;
  }, [asked.state, asked.hidden, passage]);
  // On a phone the passage comes first and its tools follow it (ST-004).
  const tools = (
    <>
      <ReportIssue
        target={{ kind: "reading", contentId: String(lessonId), title, location: `passage v${passage.version}`, excerpt: passage.segments[0]?.text }}
        where={t("report.where.passage")}
      />
      <SavedWordsSwitch on={marks.on} onChange={marks.set} words={marks.words} passageEmpty={marks.empty} onRetry={marks.retry} />
      <AskedMarksSwitch on={asked.on} onChange={asked.set} asked={asked.state} passageEmpty={marks.empty} evidenceHidden={asked.hidden.length > 0} onRetry={asked.retry} />
    </>
  );
  // At wide widths the passage scrolls by itself and holds nothing focusable.
  return (
    <section className="panel reading-passage" aria-label={t("reading.passage.region")} tabIndex={0}>
      <h3>{t("reading.passage.heading")}</h3>
      {narrow ? null : tools}
      <WordLookup>
      <SavePhraseScope kind="reading" sourceId={passage.id}>
      <SavedWordsOpenScope words={marks.words} askedOn={asked.state.status === "ready"}>
      {passage.segments.map((s) => {
        const hit = highlight && highlight.segment === s.id ? s.text.indexOf(highlight.excerpt) : -1;
        return (
          <p key={s.id} id={segmentDomId(lessonId, s.id)} className={hit >= 0 ? "reading-paragraph cited" : "reading-paragraph"}>
            <span className="hint reading-pid">{s.id}</span>{" "}
            <span lang="fr" className="french" data-phrase-unit="" data-phrase-position={s.id}>
              <SavedWordText
                idPrefix={segmentDomId(lessonId, s.id)}
                text={s.text}
                words={marks.words}
                cut={hit >= 0 && highlight ? { start: hit, end: hit + highlight.excerpt.length } : null}
                asked={askedBySegment.get(s.id) ?? null}
                onOpenRecord={marks.onOpenRecord}
              />
            </span>
          </p>
        );
      })}
      </SavedWordsOpenScope>
      </SavePhraseScope>
      </WordLookup>
      {narrow ? tools : null}
    </section>
  );
}

type PrepareState =
  | { status: "idle" }
  | { status: "sending" }
  | { status: "unknown"; key: string; confirm: boolean }
  | { status: "error"; message: string };

function PrepareSection({
  id,
  enabled,
  generator,
  latest,
  onDone,
}: {
  id: number;
  enabled: boolean;
  generator: string | null;
  latest: ReadingPreparation | null;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const [state, setState] = useState<PrepareState>({ status: "idle" });
  const check = async (key: string, confirm: boolean) => {
    try {
      await api.getReadingPreparation(key);
      onDone();
    } catch {
      setState({ status: "unknown", key, confirm });
    }
  };
  const send = async (key: string, confirm: boolean) => {
    setState({ status: "sending" });
    try {
      await api.prepareReadingExercise(id, key, confirm);
      onDone();
    } catch (e) {
      if (e instanceof ApiError && (e.status === 502 || e.status === 504 || e.status === 409)) {
        onDone();
        return;
      }
      if (e instanceof NetworkError || (e instanceof ApiError && e.status >= 500 && e.status !== 503)) {
        await check(key, confirm);
        return;
      }
      setState({ status: "error", message: t("reading.prepare.failed", { message: describeFailure(t, e) }) });
    }
  };
  const inProgress = latest?.state === "in_progress";
  const unknown = latest?.state === "unknown";
  return (
    <section className="panel" aria-label={t("reading.prepare.region")}>
      <h3>{t("reading.prepare.heading")}</h3>
      {!enabled ? (
        <>
          <p className="hint">{t("reading.prepare.disabled")}</p>
          <OperatorHint setting="READING_PROVIDER=disabled" />
        </>
      ) : inProgress ? (
        <div className="banner info" role="status">
          {t("reading.prepare.inProgress")}{" "}
          <button type="button" className="ghost" onClick={onDone}>
            {t("reading.checkAgain")}
          </button>
        </div>
      ) : (
        <>
          <p className="hint">{t("reading.prepare.hint", { generator: generator ?? "" })}</p>
          {unknown ? (
            <div className="banner info" role="status">
              {t("reading.prepare.outcomeUnknown")}
            </div>
          ) : null}
          <button
            type="button"
            className={unknown ? "ghost" : "primary"}
            disabled={state.status === "sending"}
            onClick={() => send(randomOperationId(), unknown)}
          >
            {state.status === "sending" ? t("reading.prepare.sending") : unknown ? t("reading.prepare.retryUnknown") : t("reading.prepare.button")}
          </button>
        </>
      )}
      {state.status === "unknown" ? (
        <div className="banner info" role="alert">
          {t("reading.prepare.lost")}{" "}
          <button type="button" className="ghost" onClick={() => check(state.key, state.confirm)}>
            {t("reading.checkAgain")}
          </button>
          <button type="button" className="ghost" onClick={() => send(state.key, state.confirm)}>
            {t("reading.sendSame")}
          </button>
        </div>
      ) : state.status === "error" ? (
        <div className="banner error" role="alert">
          {state.message}
        </div>
      ) : null}
    </section>
  );
}

type SelfCheck = "got" | "missed";

function ExerciseView({
  view,
  exercise,
  onShow,
  onHide,
  onReveal,
  onOpenRecord,
  targetItem = null,
}: {
  view: ReadingLessonView;
  exercise: ReadingExercise;
  onShow: (e: ReadingEvidence) => void;
  onHide: () => void;
  onReveal?: () => void;
  onOpenRecord?: (entryId: number) => void;
  targetItem?: number | null;
}) {
  const { t, tn } = useI18n();
  const content = exercise.content!;
  // Typed answers are kept on this device (keptText.ts, ST-002) so a reload does
  // not lose them; they are never sent, and they expire like any kept text.
  const keptKey = `reading:${view.lesson.id}:${exercise.id}`;
  const [kept] = useState(() => {
    const k = readKept<string[]>(keptKey);
    return Array.isArray(k) && k.length === content.items.length && k.every((a) => typeof a === "string") && k.some((a) => a !== "") ? k : null;
  });
  const [answers, setAnswers] = useState<string[]>(() => kept ?? content.items.map(() => ""));
  const restored = kept !== null && answers.some((a) => a !== "");
  useEffect(() => {
    if (answers.some((a) => a !== "")) writeKept(keptKey, answers);
    else dropKept(keptKey);
  }, [keptKey, answers]);
  const [revealed, setRevealed] = useState(false);
  const [checks, setChecks] = useState<Record<number, SelfCheck>>({});
  return (
    <section className="panel listening-exercise" aria-label={t("reading.exercise.region")}>
      <h3>{t("reading.exercise.heading")}</h3>
      <p className="hint">{t(revealed ? "reading.exercise.revealedHint" : "reading.exercise.hint")}</p>
      {restored ? <p className="hint kept-restored">{t("app.kept.restored")}</p> : null}
      <ol className="listening-items">
        {content.items.map((item, i) => (
          <li
            key={i}
            id={notebookItemDomId("reading", exercise.id, i + 1)}
            className={targetItem === i + 1 ? "listening-item notebook-target" : "listening-item"}
          >
            <p className="label">{t(kindKey[item.kind])}</p>
            <p lang="fr" className="french">
              {item.question}
            </p>
            <ReportIssue
              target={{ kind: "reading", contentId: String(view.lesson.id), title: view.lesson.title, location: `exercise ${exercise.id} question ${i + 1}`, excerpt: item.question }}
              where={t("report.where.question", { n: i + 1 })}
            />
            <label htmlFor={`reading-answer-${exercise.id}-${i}`}>{t("reading.answer.label", { n: i + 1 })}</label>
            <textarea
              id={`reading-answer-${exercise.id}-${i}`}
              rows={2}
              autoComplete="off"
              value={answers[i]}
              onChange={(e) => setAnswers((prev) => prev.map((a, j) => (j === i ? e.target.value : a)))}
            />
            {revealed ? (
              <Revealed
                view={view}
                exercise={exercise}
                item={item}
                index={i}
                answer={answers[i]}
                check={checks[i]}
                onCheck={(c) => setChecks((prev) => ({ ...prev, [i]: c }))}
                onShow={onShow}
                onOpenRecord={onOpenRecord}
              />
            ) : null}
          </li>
        ))}
      </ol>
      {!revealed ? (
        <div className="actions">
          <button
            type="button"
            className="primary"
            onClick={() => {
              setRevealed(true);
              onReveal?.();
            }}
          >
            {t("reading.reveal")}
          </button>
        </div>
      ) : (
        <>
          {content.no_inference_reason ? (
            <p className="hint">{t("reading.noInference", { reason: content.no_inference_reason })}</p>
          ) : null}
          <div className="actions">
            <button type="button" className="ghost" onClick={onHide}>
              {t("reading.evidence.clear")}
            </button>
          </div>
          <p className="hint">
            {tn(
              exercise.generator === STARTER_GENERATOR
                ? "reading.exercise.provenanceStarter"
                : exercise.generator.startsWith("authored:")
                  ? "reading.exercise.provenanceAuthored"
                  : "reading.exercise.provenance",
              {
              generator: <code>{exercise.generator}</code>,
            })}
          </p>
        </>
      )}
    </section>
  );
}

function Revealed({
  view,
  exercise,
  item,
  index,
  answer,
  check,
  onCheck,
  onShow,
  onOpenRecord,
}: {
  view: ReadingLessonView;
  exercise: ReadingExercise;
  item: ReadingItem;
  index: number;
  answer: string;
  check: SelfCheck | undefined;
  onCheck: (c: SelfCheck) => void;
  onShow: (e: ReadingEvidence) => void;
  onOpenRecord?: (entryId: number) => void;
}) {
  const { t } = useI18n();
  const [saving, setSaving] = useState(false);
  const [quickSaved, setQuickSaved] = useState(false);
  return (
    <div className="listening-reveal" role="group" aria-label={t("reading.reveal.region", { n: index + 1 })}>
      <p>
        <span className="label">{t("reading.reveal.expected")}</span>{" "}
        <span lang="fr" className="french">
          {item.reference_answer}
        </span>
      </p>
      {item.accepted_alternatives.length > 0 ? (
        <p>
          <span className="label">{t("reading.reveal.alternatives")}</span>{" "}
          <span lang="fr" className="french">
            {item.accepted_alternatives.join(" / ")}
          </span>
        </p>
      ) : null}
      <p>
        <span className="label">{t("reading.reveal.why")}</span>{" "}
        <StoredText primary={item.explanation_en} variants={{ en: item.explanation_en, zh: item.explanation_zh }} kind="explanation" />
      </p>
      <p className="label">{t("reading.reveal.evidence")}</p>
      <ul className="listening-steps">
        {item.evidence.map((e, k) => (
          <li key={k}>
            <span className="hint">{e.segment}</span>{" "}
            <span lang="fr" className="french">
              « {e.excerpt} »
            </span>{" "}
            <button type="button" className="ghost" onClick={() => onShow(e)}>
              {t("reading.evidence.show", { segment: e.segment })}
            </button>
          </li>
        ))}
      </ul>
      {item.wrong_answers.length > 0 ? (
        <>
          <p className="label">{t("reading.reveal.wrong")}</p>
          <ul className="listening-steps">
            {item.wrong_answers.map((w, k) => (
              <li key={k}>
                <span lang="fr" className="french">
                  {w.answer}
                </span>{" "}
                — <StoredText primary={w.why_wrong_en} variants={{ en: w.why_wrong_en, zh: w.why_wrong_zh }} kind="explanation" />
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <div className="actions" role="group" aria-label={t("reading.check.label", { n: index + 1 })}>
        <button type="button" aria-pressed={check === "got"} onClick={() => onCheck("got")}>
          {t("reading.check.got")}
        </button>
        <button type="button" aria-pressed={check === "missed"} onClick={() => onCheck("missed")}>
          {t("reading.check.missed")}
        </button>
        {!saving && !quickSaved ? (
          <button type="button" className="ghost" onClick={() => setSaving(true)}>
            {t("reading.save.open")}
          </button>
        ) : null}
      </div>
      {(check === "missed" || quickSaved) && !saving ? (
        <QuickSaveMissed view={view} exercise={exercise} item={item} index={index} answer={answer} onSaved={() => setQuickSaved(true)} onOpenRecord={onOpenRecord} />
      ) : null}
      {saving ? (
        <SaveMissedPoint view={view} exercise={exercise} item={item} index={index} answer={answer} onCancel={() => setSaving(false)} onOpenRecord={onOpenRecord} />
      ) : null}
    </div>
  );
}

// missedPointContext is the source evidence attached to the learner's record:
// the lesson, its origin and passage version, the source link when there is
// one, the question and the cited excerpts, exactly as stored.
export function missedPointContext(view: ReadingLessonView, exercise: ReadingExercise, item: ReadingItem): string {
  const lines = [
    `Reading lesson #${view.lesson.id}: ${view.lesson.title}`,
    `Passage version ${view.passage.version}${view.lesson.pack_passage_id ? ` (authored example ${view.lesson.pack_passage_id})` : ""}`,
  ];
  if (view.lesson.source_url) lines.push(`Source: ${view.lesson.source_url}`);
  lines.push(`Question (${item.kind}): ${item.question}`);
  for (const e of item.evidence) lines.push(`Excerpt (${e.segment}): « ${e.excerpt} »`);
  lines.push(`Reference answer: ${item.reference_answer}`);
  lines.push(`Exercise #${exercise.id} (${exercise.generator}); practice material, not an official exam item.`);
  return lines.join("\n");
}

// QuickSaveMissed is the one-step save offered after "I missed it". The
// self-check itself stores nothing; this button is the explicit confirmation.
// The record's original input is the question as stored, the context and
// source_ref are the same as the full form's; the typed answer goes with it
// only when the learner ticks "Include my answer" (unticked at first).
function QuickSaveMissed({
  view,
  exercise,
  item,
  index,
  answer,
  onSaved,
  onOpenRecord,
}: {
  view: ReadingLessonView;
  exercise: ReadingExercise;
  item: ReadingItem;
  index: number;
  answer: string;
  onSaved: () => void;
  onOpenRecord?: (entryId: number) => void;
}) {
  const { t } = useI18n();
  const captureBody = useCaptureBody(() => `reading-${view.lesson.id}-${exercise.id}-${index + 1}-${randomOperationId()}`);
  const [state, setState] = useState<SaveState>({ status: "editing" });
  const savedRef = useFocusWhen<HTMLDivElement>(state.status === "saved");
  const [includeAnswer, setIncludeAnswer] = useState(false);
  const send = async () => {
    setState({ status: "saving" });
    try {
      const result = await api.importCapture(
        captureBody({
          source: "manual",
          original_input: item.question,
          original_context: missedPointContext(view, exercise, item),
          source_ref: sourceRef("reading_item", exercise.id, index, includeAnswer ? answer : ""),
        }),
      );
      setState({ status: "saved", entryId: result.entry_id, created: result.created });
      onSaved();
    } catch (e) {
      const dup = alreadySaved(e);
      if (dup !== null) {
        setState({ status: "saved", entryId: dup, created: false, duplicate: true });
        onSaved();
      } else setState(e instanceof NetworkError ? { status: "unknown" } : { status: "error", message: describeFailure(t, e) });
    }
  };
  if (state.status === "saved")
    return (
      <div className="banner success" role="status" ref={savedRef} tabIndex={-1}>
        {t(state.duplicate ? "notebook.save.duplicate" : "reading.quick.saved", { id: state.entryId })}{" "}
        {onOpenRecord ? (
          <button type="button" className="ghost" onClick={() => onOpenRecord(state.entryId)}>
            {t("reading.save.openRecord", { id: state.entryId })}
          </button>
        ) : null}
      </div>
    );
  return (
    <div className="banner info" role="group" aria-label={t("reading.quick.region", { n: index + 1 })}>
      <p className="hint">{t("reading.quick.hint")}</p>
      {answer.trim() ? (
        <label className="notebook-attempt">
          <input
            type="checkbox"
            checked={includeAnswer}
            onChange={(e) => setIncludeAnswer(e.target.checked)}
            disabled={state.status === "saving" || state.status === "unknown"}
          />{" "}
          {t("notebook.save.includeAnswer", { answer: answer.trim() })}
        </label>
      ) : null}
      {state.status === "unknown" ? <p role="alert">{t("reading.save.unknown")}</p> : null}
      {state.status === "error" ? <p role="alert">{t("reading.save.failed", { message: state.message })}</p> : null}
      <div className="actions">
        <button type="button" className="primary" onClick={() => void send()} disabled={state.status === "saving"}>
          {t("reading.quick.save")}
        </button>
      </div>
    </div>
  );
}

type SaveState =
  | { status: "editing" }
  | { status: "saving" }
  | { status: "saved"; entryId: number; created: boolean; duplicate?: boolean }
  | { status: "unknown" }
  | { status: "error"; message: string };

function SaveMissedPoint({
  view,
  exercise,
  item,
  index,
  answer,
  onCancel,
  onOpenRecord,
}: {
  view: ReadingLessonView;
  exercise: ReadingExercise;
  item: ReadingItem;
  index: number;
  answer: string;
  onCancel: () => void;
  onOpenRecord?: (entryId: number) => void;
}) {
  const { t } = useI18n();
  const [text, setText] = useState("");
  // One capture ID per form: resending after a lost response replays it.
  const captureBody = useCaptureBody(() => `reading-${view.lesson.id}-${exercise.id}-${index + 1}-${randomOperationId()}`);
  const [state, setState] = useState<SaveState>({ status: "editing" });
  const savedRef = useFocusWhen<HTMLDivElement>(state.status === "saved");
  const [includeAnswer, setIncludeAnswer] = useState(false);
  const context = missedPointContext(view, exercise, item);
  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!text.trim()) return;
    setState({ status: "saving" });
    try {
      const result = await api.importCapture(
        captureBody({
          source: "manual",
          original_input: text,
          original_context: context,
          source_ref: sourceRef("reading_item", exercise.id, index, includeAnswer ? answer : ""),
        }),
      );
      setState({ status: "saved", entryId: result.entry_id, created: result.created });
    } catch (e) {
      const dup = alreadySaved(e);
      if (dup !== null) setState({ status: "saved", entryId: dup, created: false, duplicate: true });
      else setState(e instanceof NetworkError ? { status: "unknown" } : { status: "error", message: describeFailure(t, e) });
    }
  };
  const fieldId = `reading-missed-${exercise.id}-${index}`;
  if (state.status === "saved")
    return (
      <div className="banner success" role="status" ref={savedRef} tabIndex={-1}>
        {t(state.duplicate ? "notebook.save.duplicate" : state.created ? "reading.save.saved" : "reading.save.replayed", { id: state.entryId })}{" "}
        {onOpenRecord ? (
          <button type="button" className="ghost" onClick={() => onOpenRecord(state.entryId)}>
            {t("reading.save.openRecord", { id: state.entryId })}
          </button>
        ) : null}
      </div>
    );
  return (
    <form className="listening-save" aria-label={t("reading.save.region", { n: index + 1 })} onSubmit={send}>
      <label htmlFor={fieldId}>{t("reading.save.label")}</label>
      <textarea id={fieldId} rows={3} value={text} required onChange={(e) => setText(e.target.value)} disabled={state.status === "saving"} />
      {answer.trim() ? (
        <label className="notebook-attempt">
          <input type="checkbox" checked={includeAnswer} onChange={(e) => setIncludeAnswer(e.target.checked)} disabled={state.status === "saving"} />{" "}
          {t("notebook.save.includeAnswer", { answer: answer.trim() })}
        </label>
      ) : null}
      <p className="label">{t("reading.save.attached")}</p>
      <pre className="listening-context" lang="fr">
        {context}
      </pre>
      <p className="hint">{t("reading.save.hint")}</p>
      <p className="hint">{t("notebook.save.linked")}</p>
      {state.status === "unknown" ? (
        <div className="banner info" role="alert">
          {t("reading.save.unknown")}
        </div>
      ) : state.status === "error" ? (
        <div className="banner error" role="alert">
          {t("reading.save.failed", { message: state.message })}
        </div>
      ) : null}
      <div className="actions">
        <button type="submit" className="primary" disabled={state.status === "saving" || !text.trim()}>
          {state.status === "unknown" ? t("reading.save.retrySame") : t("reading.save.confirm")}
        </button>
        <button type="button" className="ghost" onClick={onCancel} disabled={state.status === "saving"}>
          {t("reading.save.cancel")}
        </button>
      </div>
    </form>
  );
}
