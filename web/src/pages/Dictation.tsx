import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import * as api from "../api/client";
import { ApiError, NetworkError } from "../api/client";
import { AccentBar } from "../components/AccentBar";
import { useI18n, type MessageKey } from "../i18n";
import { NORMAL_RATE, SLOW_RATE, useFrenchVoices, useSpeaker, voiceForLine, type FrenchVoices, type Speaker, type SpokenLine } from "../speech/frenchVoice";
import type { ListeningMaterial, ListeningTranscript, TranscriptSegment } from "../types/listening";
import { randomOperationId } from "./annotationOperation";
import { compareDictation, splitSentences, type DictationCategory, type WordDiff } from "./dictation/diagnose";
import "./Dictation.css";

// Local read-aloud and sentence dictation for a lesson with a transcript
// (private workbench only; never in the public demo).
//
// - The browser's local French voice reads (speech/frenchVoice.ts). It is a
//   machine-synthesised reading, not a recording.
// - Reading the whole transcript shows none of it. In dictation a sentence is
//   shown only after "Check".
// - Keys inside dictation check, move between sentences, stop playing and turn
//   the "only sentences that showed differences" list on or off. No shortcut starts
//   playback: that takes activating a play button (click, Enter or Space).
// - What the learner types stays in component state: never sent, logged or put
//   in browser storage, and there is no score. The lesson screen holds that
//   state and the two speakers (usePracticeMemory), so reading the lesson again
//   (which unmounts these panels) loses nothing; leaving the lesson does.
// - The only write is an explicit
//   "Save learning record" through the existing capture path (source "manual",
//   no source_ref: no source type names a transcript line).

interface Sentence {
  line: number; // the transcript segment number
  number: number; // 1-based within that line
  text: string;
  segment: TranscriptSegment;
  voice: number; // the segment's position, for the speaker's voice
}

export function LocalPractice({
  memory,
  material,
  transcript,
  sourceLine,
  onOpenRecord,
}: {
  memory: PracticeMemory;
  material: ListeningMaterial;
  transcript: ListeningTranscript;
  // Where a sentence comes from, as a saved record names it.
  sourceLine: (segment: TranscriptSegment) => string;
  onOpenRecord?: (entryId: number) => void;
}) {
  const voices = useFrenchVoices();
  const sentences = useMemo(
    () => transcript.segments.flatMap((segment, voice) => splitSentences(segment.text).map((text, k) => ({ line: segment.index, number: k + 1, text, segment, voice }))),
    [transcript],
  );
  const speakers = useMemo(() => transcript.segments.map((s) => s.speaker), [transcript]);
  if (sentences.length === 0) return null;
  const spoken = (s: Sentence): SpokenLine => ({ text: s.text, voice: voiceForLine(voices.voices, speakers, s.voice) });
  return (
    <>
      <ReadAloud voices={voices} speaker={memory.reader} lines={() => sentences.map(spoken)} />
      <DictationPanel
        speaker={memory.dictation}
        work={memory.work(transcript.id)}
        setWork={(change) => memory.setWork(transcript.id, change)}
        available={voices.voices.length > 0}
        material={material}
        transcript={transcript}
        sentences={sentences}
        spoken={spoken}
        sourceLine={sourceLine}
        onOpenRecord={onOpenRecord}
      />
    </>
  );
}

function PlaybackStatus({ speaker }: { speaker: Speaker }) {
  const { t } = useI18n();
  return (
    <>
      <p className="hint" role="status">
        {speaker.playing ? t("dictation.playing") : ""}
      </p>
      {speaker.error ? (
        <div className="banner error" role="alert">
          {t("dictation.playFailed", { code: speaker.error })}
        </div>
      ) : null}
    </>
  );
}

function ReadAloud({ voices, speaker, lines }: { voices: FrenchVoices; speaker: Speaker; lines: () => SpokenLine[] }) {
  const { t } = useI18n();
  return (
    <section className="panel dictation" aria-label={t("dictation.read.region")}>
      <h3>{t("dictation.read.heading")}</h3>
      {voices.voices.length === 0 ? (
        <p className="hint">{t(voices.supported ? "dictation.noVoice" : "dictation.unsupported")}</p>
      ) : (
        <>
          <p className="hint">{t("dictation.read.hint")}</p>
          <div className="actions">
            <button type="button" className="ghost" onClick={() => speaker.play("all", lines(), NORMAL_RATE)}>
              {t("dictation.read.all")}
            </button>
            <button type="button" className="ghost" onClick={() => speaker.play("all", lines(), SLOW_RATE)}>
              {t("dictation.read.slow")}
            </button>
            <button type="button" className="ghost" onClick={speaker.stop}>
              {t("dictation.read.stop")}
            </button>
          </div>
          <PlaybackStatus speaker={speaker} />
        </>
      )}
    </section>
  );
}

type SaveStatus =
  | { status: "editing" }
  | { status: "saving" }
  | { status: "saved"; entryId: number; created: boolean }
  | { status: "unknown" }
  | { status: "error"; message: string };

// One record being written about one sentence. Held by the panel, so it
// survives moving to another sentence or closing the panel: after a lost
// response the same capture ID and the same words must be resent.
interface Draft {
  captureId: string;
  note: string;
  includeTyped: boolean;
  state: SaveStatus;
}

interface Attempt {
  typed: string;
  checked: boolean;
}

const locked = (d: Draft | undefined) => d?.state.status === "saving" || d?.state.status === "unknown";

// The dictation of one transcript: kept per sentence, nowhere but in the page.
interface Work {
  open: boolean;
  index: number;
  attempts: Record<number, Attempt>;
  drafts: Record<number, Draft>;
  // The sentences whose last check showed a difference (kept through "Try this
  // sentence again", until a check matches), and whether only those are listed.
  differed: Record<number, boolean>;
  onlyDiffering: boolean;
}
const NO_WORK: Work = { open: false, index: 0, attempts: {}, drafts: {}, differed: {}, onlyDiffering: false };

// aria-keyshortcuts values; dictationKeys below handles exactly these.
const CHECK_KEYS = "Control+Enter Meta+Enter";
const ONLY_KEYS = "Control+Shift+Enter Meta+Shift+Enter";
const PREVIOUS_KEYS = "Alt+ArrowUp";
const NEXT_KEYS = "Alt+ArrowDown";
const STOP_KEYS = "Escape";

export interface PracticeMemory {
  reader: Speaker;
  dictation: Speaker;
  work: (transcriptId: number) => Work;
  setWork: (transcriptId: number, change: (w: Work) => Work) => void;
  // Typed words or a record not yet saved, which a new transcript takes off the page.
  unsaved: (transcriptId: number) => boolean;
}

// What a lesson screen keeps for LocalPractice while the learner stays in the
// lesson. `shown` is what the screen shows now: the transcript's id (null for
// none), or that it is reading the lesson or failed to. A reading goes on while
// the lesson is read again; it stops when the read fails (that page has no Stop
// button) or brings another transcript.
export function usePracticeMemory(shown: number | null | "loading" | "error"): PracticeMemory {
  const reader = useSpeaker();
  const dictation = useSpeaker();
  const [works, setWorks] = useState<Record<number, Work>>({});
  const last = useRef<number | null>(null);
  useEffect(() => {
    if (shown === "loading") return;
    if (shown === "error" || (last.current !== null && shown !== last.current)) {
      if (reader.playing) reader.stop();
      if (dictation.playing) dictation.stop();
    }
    if (shown !== "error") last.current = shown;
  }, [shown]);
  return {
    reader,
    dictation,
    work: (id) => works[id] ?? NO_WORK,
    setWork: (id, change) => setWorks((all) => ({ ...all, [id]: change(all[id] ?? NO_WORK) })),
    unsaved: (id) => {
      const w = works[id] ?? NO_WORK;
      return (
        Object.values(w.attempts).some((a) => a.typed.trim() !== "") ||
        Object.values(w.drafts).some((d) => locked(d) || (d.state.status !== "saved" && d.note.trim() !== ""))
      );
    },
  };
}

function DictationPanel({
  speaker,
  work,
  setWork,
  available,
  material,
  transcript,
  sentences,
  spoken,
  sourceLine,
  onOpenRecord,
}: {
  speaker: Speaker;
  work: Work;
  setWork: (change: (w: Work) => Work) => void;
  available: boolean;
  material: ListeningMaterial;
  transcript: ListeningTranscript;
  sentences: Sentence[];
  spoken: (s: Sentence) => SpokenLine;
  sourceLine: (segment: TranscriptSegment) => string;
  onOpenRecord?: (entryId: number) => void;
}) {
  const { t } = useI18n();
  const { open, index, attempts, drafts, differed, onlyDiffering } = work;
  const sentence = sentences[index];
  const attempt = attempts[index] ?? { typed: "", checked: false };
  const draft = drafts[index];
  const differences = useMemo(() => (attempt.checked ? compareDictation(sentence.text, attempt.typed) : []), [sentence, attempt.checked, attempt.typed]);
  const differs = differences.some((d) => d.category !== null);
  const play = (rate: number) => speaker.play(`sentence-${index}`, [spoken(sentence)], rate);

  const resultRef = useRef<HTMLHeadingElement>(null);
  const answerRef = useRef<HTMLTextAreaElement>(null);
  // Focus follows the button that disappears: to the result after Check, back
  // to the answer after Try again.
  const [moved, setMoved] = useState<{ to: "result" | "answer"; n: number } | null>(null);
  useEffect(() => {
    if (moved) (moved.to === "result" ? resultRef : answerRef).current?.focus();
  }, [moved]);
  const move = (to: "result" | "answer") => setMoved((m) => ({ to, n: (m?.n ?? 0) + 1 }));

  const choose = (to: number) => {
    if (speaker.playing) speaker.stop();
    setWork((w) => ({ ...w, index: to }));
  };
  // With the short list on, the others are skipped; the sentence on screen
  // stays listed until it is left.
  const reachable = (i: number) => !onlyDiffering || !!differed[i];
  const nextAt = sentences.findIndex((_, i) => i > index && reachable(i));
  const previousAt = sentences.reduce((found, _, i) => (i < index && reachable(i) ? i : found), -1);
  const anyDiffered = Object.values(differed).some(Boolean);
  const step = (to: number) => {
    if (to < 0) return;
    choose(to);
    move("answer");
  };
  const toggleOnly = () => {
    if (!onlyDiffering && !anyDiffered) return;
    if (!onlyDiffering && !differed[index]) choose(sentences.findIndex((_, i) => differed[i]));
    setWork((w) => ({ ...w, onlyDiffering: !w.onlyDiffering }));
  };
  const check = () => {
    const differs = compareDictation(sentence.text, attempt.typed).some((d) => d.category !== null);
    setWork((w) => ({ ...w, attempts: { ...w.attempts, [index]: { typed: attempt.typed, checked: true } }, differed: { ...w.differed, [index]: differs } }));
    move("result");
  };

  const composing = useRef(false);
  const dictationKeys = (event: KeyboardEvent) => {
    // An input method's keys are its own (229: how some browsers report them).
    if (event.nativeEvent.isComposing || event.keyCode === 229 || composing.current || event.repeat) return;
    const target = event.target as HTMLElement;
    // The sentence list and the record being written keep their own keys.
    if (target.tagName === "SELECT" || target.closest(".listening-save")) return;
    const command = event.ctrlKey || event.metaKey;
    const { key, altKey, shiftKey } = event;
    let act: (() => void) | null = null;
    if (key === "Enter" && command && !altKey) {
      if (shiftKey)
        act = () => {
          toggleOnly();
          move("answer");
        };
      else if (target === answerRef.current) act = attempt.checked ? () => {} : check;
    } else if (altKey && !command && !shiftKey && (key === "ArrowUp" || key === "ArrowDown")) act = () => step(key === "ArrowUp" ? previousAt : nextAt);
    else if (key === "Escape" && !altKey && !command && !shiftKey && speaker.playing) act = speaker.stop;
    if (!act) return;
    event.preventDefault();
    act();
  };

  const setAttempt = (next: Attempt) => setWork((w) => ({ ...w, attempts: { ...w.attempts, [index]: next } }));
  const setDraft = (at: number, change: (d: Draft) => Draft) =>
    setWork((w) => (w.drafts[at] ? { ...w, drafts: { ...w.drafts, [at]: change(w.drafts[at]) } } : w));
  const dropDraft = () =>
    setWork((w) => {
      const { [index]: _dropped, ...rest } = w.drafts;
      return { ...w, drafts: rest };
    });
  const tryAgain = () => {
    setAttempt({ typed: "", checked: false });
    dropDraft();
    move("answer");
  };

  const context = (includeTyped: boolean) =>
    [
      `Listening dictation: ${material.title}`,
      sourceLine(sentence.segment),
      `Transcript version ${transcript.version}, line ${sentence.line}, sentence ${sentence.number}`,
      `Sentence: « ${sentence.text} »`,
      ...(includeTyped && attempt.typed.trim() ? [`Typed: « ${attempt.typed.trim()} »`] : []),
    ].join("\n");

  const send = async (event: FormEvent) => {
    event.preventDefault();
    const at = index;
    const current = drafts[at];
    if (!current || !current.note.trim()) return;
    const body = JSON.stringify({
      schema_version: "learning_capture_v1",
      capture_id: current.captureId,
      source: "manual",
      original_input: current.note,
      original_context: context(current.includeTyped),
    });
    setDraft(at, (d) => ({ ...d, state: { status: "saving" } }));
    try {
      const result = await api.importCapture(body);
      setDraft(at, (d) => ({ ...d, state: { status: "saved", entryId: result.entry_id, created: result.created } }));
    } catch (e) {
      const message = e instanceof ApiError ? `(${e.status}) ${e.message}` : e instanceof Error ? e.message : String(e);
      setDraft(at, (d) => ({ ...d, state: e instanceof NetworkError ? { status: "unknown" } : { status: "error", message } }));
    }
  };

  return (
    <section className="panel dictation" aria-label={t("dictation.region")}>
      <h3>{t("dictation.heading")}</h3>
      {!available ? (
        <p className="hint">{t("dictation.needsVoice")}</p>
      ) : (
        <>
          <p className="hint">{t("dictation.warning")}</p>
          <div className="actions">
            <button
              type="button"
              className="ghost"
              aria-expanded={open}
              onClick={() => {
                if (speaker.playing) speaker.stop(); // not the whole-text reading
                setWork((w) => ({ ...w, open: !w.open }));
              }}
            >
              {t(open ? "dictation.close" : "dictation.open")}
            </button>
          </div>
        </>
      )}
      {available && open ? (
        <div className="dictation-body" onKeyDown={dictationKeys}>
          <p className="hint">{t("dictation.hint")}</p>
          <p className="hint">{t("dictation.keys")}</p>
          <label className="dictation-only">
            <input type="checkbox" checked={onlyDiffering} disabled={!onlyDiffering && !anyDiffered} aria-keyshortcuts={ONLY_KEYS} onChange={toggleOnly} />{" "}
            {t("dictation.only")}
          </label>
          <p className="hint" role="status">
            {onlyDiffering && !anyDiffered ? t("dictation.only.none") : ""}
          </p>
          <label htmlFor={`dictation-sentence-${transcript.id}`}>{t("dictation.sentence")}</label>
          <select
            id={`dictation-sentence-${transcript.id}`}
            value={index}
            onChange={(e) => choose(Number(e.target.value))}
          >
            {sentences.map((s, i) =>
              reachable(i) || i === index ? (
                <option key={i} value={i}>
                  {t("dictation.sentenceOption", { n: i + 1, total: sentences.length, line: s.line })}
                </option>
              ) : null,
            )}
          </select>
          <div className="actions">
            <button type="button" className="ghost" disabled={previousAt < 0} aria-keyshortcuts={PREVIOUS_KEYS} onClick={() => step(previousAt)}>
              {t("dictation.previous")}
            </button>
            <button type="button" className="ghost" disabled={nextAt < 0} aria-keyshortcuts={NEXT_KEYS} onClick={() => step(nextAt)}>
              {t("dictation.next")}
            </button>
          </div>
          <div className="actions">
            <button type="button" className="ghost" onClick={() => play(NORMAL_RATE)}>
              {t("dictation.play")}
            </button>
            <button type="button" className="ghost" onClick={() => play(SLOW_RATE)}>
              {t("dictation.playSlow")}
            </button>
            <button type="button" className="ghost" aria-keyshortcuts={STOP_KEYS} onClick={speaker.stop}>
              {t("dictation.stop")}
            </button>
          </div>
          <PlaybackStatus speaker={speaker} />
          <label htmlFor={`dictation-answer-${transcript.id}`}>{t("dictation.answer")}</label>
          {/* No spelling help: it would answer the exercise, and a browser's
              enhanced spell check may send the text away. */}
          <textarea
            id={`dictation-answer-${transcript.id}`}
            ref={answerRef}
            lang="fr"
            rows={3}
            maxLength={1000}
            spellCheck={false}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            value={attempt.typed}
            readOnly={attempt.checked}
            aria-keyshortcuts={`${CHECK_KEYS} ${ONLY_KEYS} ${PREVIOUS_KEYS} ${NEXT_KEYS} ${STOP_KEYS}`}
            onCompositionStart={() => void (composing.current = true)}
            onCompositionEnd={() => void (composing.current = false)}
            onChange={(e) => setAttempt({ typed: e.target.value, checked: false })}
          />
          <AccentBar fieldRef={answerRef} value={attempt.typed} disabled={attempt.checked} onChange={(typed) => setAttempt({ typed, checked: false })} />
          <div className="actions">
            {attempt.checked ? (
              <button type="button" className="ghost" onClick={tryAgain} disabled={locked(draft)}>
                {t("dictation.again")}
              </button>
            ) : (
              <button type="button" className="primary" aria-keyshortcuts={CHECK_KEYS} onClick={check}>
                {t("dictation.check")}
              </button>
            )}
          </div>
          {attempt.checked ? (
            <section className="dictation-result" aria-label={t("dictation.result.region")}>
              <h4 ref={resultRef} tabIndex={-1}>
                {t("dictation.result.heading")}
              </h4>
              <p>
                <span className="label">{t("dictation.result.original")}</span>{" "}
                <span lang="fr" className="french">
                  {sentence.text}
                </span>
              </p>
              {differs ? <Differences differences={differences} /> : <p>{t("dictation.result.same")}</p>}
              {differs && !draft ? (
                <div className="actions">
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => {
                      const created: Draft = {
                        captureId: `dictation-${material.id}-${transcript.id}-${sentence.line}-${sentence.number}-${randomOperationId()}`,
                        note: "",
                        includeTyped: false,
                        state: { status: "editing" },
                      };
                      setWork((w) => ({ ...w, drafts: { ...w.drafts, [index]: created } }));
                    }}
                  >
                    {t("dictation.save.open")}
                  </button>
                </div>
              ) : null}
              {draft ? (
                <SaveSentence
                  key={index}
                  id={`dictation-note-${transcript.id}`}
                  draft={draft}
                  typed={attempt.typed.trim()}
                  context={context(draft.includeTyped)}
                  onChange={(change) => setDraft(index, (d) => ({ ...d, ...change }))}
                  onSubmit={send}
                  onCancel={dropDraft}
                  onOpenRecord={onOpenRecord}
                />
              ) : null}
            </section>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

const categoryKey: Record<DictationCategory, MessageKey> = {
  number: "dictation.category.number",
  homophone: "dictation.category.homophone",
  joining: "dictation.category.joining",
  accent: "dictation.category.accent",
  shortForm: "dictation.category.shortForm",
  eEnding: "dictation.category.eEnding",
  silentEnding: "dictation.category.silentEnding",
  spelling: "dictation.category.spelling",
  otherWord: "dictation.category.otherWord",
  missing: "dictation.category.missing",
  extra: "dictation.category.extra",
};

function French({ label, text }: { label: MessageKey; text: string }) {
  const { t } = useI18n();
  if (!text) return null;
  return (
    <>
      {" "}
      <span className="label">{t(label)}</span>{" "}
      <span lang="fr" className="french">
        {text}
      </span>
    </>
  );
}

export function Differences({ differences }: { differences: WordDiff[] }) {
  const { t } = useI18n();
  return (
    <>
      <p className="hint">{t("dictation.result.hint")}</p>
      <ul className="dictation-differences">
        {differences.map((d, i) =>
          d.category === null ? null : (
            <li key={i}>
              {t(categoryKey[d.category])}
              <French label="dictation.result.written" text={d.expected} />
              <French label="dictation.result.typed" text={d.typed} />
            </li>
          ),
        )}
      </ul>
    </>
  );
}

function SaveSentence({
  id,
  draft,
  typed,
  context,
  onChange,
  onSubmit,
  onCancel,
  onOpenRecord,
}: {
  id: string;
  draft: Draft;
  typed: string;
  context: string;
  onChange: (change: Partial<Draft>) => void;
  onSubmit: (event: FormEvent) => void;
  onCancel: () => void;
  onOpenRecord?: (entryId: number) => void;
}) {
  const { t } = useI18n();
  const state = draft.state;
  if (state.status === "saved")
    return (
      <div className="banner success" role="status">
        {t(state.created ? "listening.save.saved" : "listening.save.replayed", { id: state.entryId })}{" "}
        {onOpenRecord ? (
          <button type="button" className="ghost" onClick={() => onOpenRecord(state.entryId)}>
            {t("listening.save.openRecord", { id: state.entryId })}
          </button>
        ) : null}
      </div>
    );
  return (
    <form className="listening-save" aria-label={t("dictation.save.region")} onSubmit={onSubmit}>
      <p className="hint">{t("dictation.save.where")}</p>
      <label htmlFor={id}>{t("listening.save.label")}</label>
      <textarea id={id} rows={3} value={draft.note} required disabled={locked(draft)} onChange={(e) => onChange({ note: e.target.value })} />
      {typed ? (
        <label className="notebook-attempt">
          <input type="checkbox" checked={draft.includeTyped} disabled={locked(draft)} onChange={(e) => onChange({ includeTyped: e.target.checked })} />{" "}
          {t("dictation.save.includeTyped", { typed })}
        </label>
      ) : null}
      <p className="label">{t("listening.save.attached")}</p>
      <pre className="listening-context" lang="fr">
        {context}
      </pre>
      <p className="hint">{t("listening.save.hint")}</p>
      {state.status === "unknown" ? (
        <div className="banner info" role="alert">
          {t("listening.save.unknown")}
        </div>
      ) : state.status === "error" ? (
        <div className="banner error" role="alert">
          {t("listening.save.failed", { message: state.message })}
        </div>
      ) : null}
      <div className="actions">
        <button type="submit" className="primary" disabled={state.status === "saving" || !draft.note.trim()}>
          {t(state.status === "unknown" ? "listening.save.retrySame" : "listening.save.confirm")}
        </button>
        <button type="button" className="ghost" onClick={onCancel} disabled={locked(draft)}>
          {t("listening.save.cancel")}
        </button>
      </div>
    </form>
  );
}
