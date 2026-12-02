import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import * as api from "../api/client";
import { ApiError, NetworkError } from "../api/client";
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
// - What the learner types stays in component state: never sent, logged or put
//   in browser storage, and there is no score. The only write is an explicit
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
  material,
  transcript,
  sourceLine,
  onOpenRecord,
}: {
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
      <ReadAloud voices={voices} lines={() => sentences.map(spoken)} />
      <DictationPanel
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

function ReadAloud({ voices, lines }: { voices: FrenchVoices; lines: () => SpokenLine[] }) {
  const { t } = useI18n();
  const speaker = useSpeaker();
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

function DictationPanel({
  available,
  material,
  transcript,
  sentences,
  spoken,
  sourceLine,
  onOpenRecord,
}: {
  available: boolean;
  material: ListeningMaterial;
  transcript: ListeningTranscript;
  sentences: Sentence[];
  spoken: (s: Sentence) => SpokenLine;
  sourceLine: (segment: TranscriptSegment) => string;
  onOpenRecord?: (entryId: number) => void;
}) {
  const { t } = useI18n();
  const speaker = useSpeaker();
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const [attempts, setAttempts] = useState<Record<number, Attempt>>({});
  const [drafts, setDrafts] = useState<Record<number, Draft>>({});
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

  const setAttempt = (next: Attempt) => setAttempts((all) => ({ ...all, [index]: next }));
  const setDraft = (at: number, change: (d: Draft) => Draft) => setDrafts((all) => (all[at] ? { ...all, [at]: change(all[at]) } : all));
  const tryAgain = () => {
    setAttempt({ typed: "", checked: false });
    setDrafts(({ [index]: _dropped, ...rest }) => rest);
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
                setOpen(!open);
              }}
            >
              {t(open ? "dictation.close" : "dictation.open")}
            </button>
          </div>
        </>
      )}
      {available && open ? (
        <div className="dictation-body">
          <p className="hint">{t("dictation.hint")}</p>
          <label htmlFor={`dictation-sentence-${transcript.id}`}>{t("dictation.sentence")}</label>
          <select
            id={`dictation-sentence-${transcript.id}`}
            value={index}
            onChange={(e) => {
              if (speaker.playing) speaker.stop();
              setIndex(Number(e.target.value));
            }}
          >
            {sentences.map((s, i) => (
              <option key={i} value={i}>
                {t("dictation.sentenceOption", { n: i + 1, total: sentences.length, line: s.line })}
              </option>
            ))}
          </select>
          <div className="actions">
            <button type="button" className="ghost" onClick={() => play(NORMAL_RATE)}>
              {t("dictation.play")}
            </button>
            <button type="button" className="ghost" onClick={() => play(SLOW_RATE)}>
              {t("dictation.playSlow")}
            </button>
            <button type="button" className="ghost" onClick={speaker.stop}>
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
            onChange={(e) => setAttempt({ typed: e.target.value, checked: false })}
          />
          <div className="actions">
            {attempt.checked ? (
              <button type="button" className="ghost" onClick={tryAgain} disabled={locked(draft)}>
                {t("dictation.again")}
              </button>
            ) : (
              <button
                type="button"
                className="primary"
                onClick={() => {
                  setAttempt({ typed: attempt.typed, checked: true });
                  move("result");
                }}
              >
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
                    onClick={() =>
                      setDrafts((all) => ({
                        ...all,
                        [index]: {
                          captureId: `dictation-${material.id}-${transcript.id}-${sentence.line}-${sentence.number}-${randomOperationId()}`,
                          note: "",
                          includeTyped: false,
                          state: { status: "editing" },
                        },
                      }))
                    }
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
                  onCancel={() => setDrafts(({ [index]: _dropped, ...rest }) => rest)}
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

function Differences({ differences }: { differences: WordDiff[] }) {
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
