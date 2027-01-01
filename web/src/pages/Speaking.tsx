import { OperatorHint } from "../components/OperatorHint";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import * as api from "../api/client";
import { ApiError, NetworkError } from "../api/client";
import { useKeptText, versionKeys } from "../keptText";
import { describeFailure, useBackOnline } from "../signedOut";
import { AboutThisPage, useNarrowScreen } from "../components/AboutThisPage";
import { leaveOpenedItem, openedItem, recordOpenedItem, useOpenedItemKept, useOpenedItemPop } from "../sectionAddress";
import { AccentBar } from "../components/AccentBar";
import { StoredText } from "../components/ExplanationText";
import { codeWord } from "../i18n/codeWord";
import { useI18n, type MessageKey } from "../i18n";
import type {
  SpeakingAttemptState,
  SpeakingExerciseSummary,
  SpeakingExerciseView,
  SpeakingFeedback,
  SpeakingImprovement,
  SpeakingPractice,
  SpeakingPrompts,
  SpeakingQueueItem,
  SpeakingRequest,
  SpeakingTake,
  SpeakingTranscript,
} from "../types/speaking";
import { randomOperationId } from "./annotationOperation";
import { alreadySaved, sourceRef } from "./notebookLink";
import { countWords, diffWords } from "./Writing";
import {
  base64Of,
  canonicalAudioType,
  classifyRecordingError,
  microphonePermission,
  SILENT_PEAK,
  type MicrophonePermission,
  formatBytes,
  formatDuration,
  measureDuration,
  recordingSupport,
  sha256Hex,
  startRecording,
  type ActiveRecording,
  type RecordingError,
} from "./speakingRecorder";

// Speaking v1 (private workbench only; never in the public demo).
//
// - A take is recorded and played back in this browser. Nothing is sent while
//   recording or playing back, and the audio is never stored anywhere: "Use
//   this take" saves only its type, size, digest and duration.
// - "Send audio for transcription" is the one request that sends a take's
//   audio, after a panel that says what is sent and to whom. The learner then
//   corrects and confirms the transcript, which becomes an immutable version.
// - Feedback is one explicit request for one confirmed version, about that
//   version only. It reads text, so it says nothing about pronunciation, and
//   there is no score. Hints first; the suggested wording on request.
// - A mistake becomes a learning record only through an explicit "Save
//   learning record" via the existing capture path (source "manual").

type Load<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; data: T };

function useLoad<T>(key: string, load: () => Promise<T>, epoch: number): Load<T> {
  const { t } = useI18n();
  const [state, setState] = useState<{ key: string; epoch: number; load: Load<T> }>({ key, epoch, load: { status: "loading" } });
  // OBA-005: a read that failed is read again, once, when the connection comes
  // back (useBackOnline); nothing is resent and a loaded part is left alone.
  // While a read is on its way, a second signal (its own answer bringing the
  // connection back) does not start another.
  const [again, setAgain] = useState(0);
  const inFlight = useRef(false);
  useBackOnline(() => {
    if (!inFlight.current) setAgain((n) => n + 1);
  }, state.load.status === "error");
  useEffect(() => {
    let active = true;
    inFlight.current = true;
    const settle = () => {
      if (active) inFlight.current = false;
    };
    load().then(
      (data) => {
        settle();
        if (active) setState({ key, epoch, load: { status: "ready", data } });
      },
      (e: unknown) => {
        settle();
        if (active) setState({ key, epoch, load: { status: "error", message: describeFailure(t, e) } });
      },
    );
    return () => {
      active = false;
    };
    // `load` is recreated each render; `key`, `epoch` and `again` identify the request.
  }, [key, epoch, again]);
  // A reload of the same key keeps showing the last data, so an open editor or
  // a take being played back is never unmounted by a refresh.
  if (state.key === key && (state.epoch === epoch || state.load.status === "ready")) return state.load;
  return { status: "loading" };
}

// LocalAudio is a take's audio, in this browser's memory only.
export interface LocalAudio {
  blob: Blob;
  url: string;
  mime: string;
  durationMs: number;
  sha256: string;
  source: "recording" | "file";
}

const occurrences = (text: string, quote: string) => (quote === "" ? 0 : text.split(quote).length - 1);

// shownAsGrounded is a display guard on the server's grounding: an improvement
// is shown against the transcript only when its quote really occurs in it.
export function shownAsGrounded(text: string, k: SpeakingImprovement): boolean {
  const n = occurrences(text, k.quote);
  return (k.grounding === "located" && n === 1) || (k.grounding === "ambiguous" && n > 1);
}

const ratingKey: Record<"met" | "partly_met" | "not_met", MessageKey> = {
  met: "writing.rating.met",
  partly_met: "writing.rating.partly_met",
  not_met: "writing.rating.not_met",
};
const failureKey: Record<"provider_timeout" | "provider_unavailable" | "invalid_output", MessageKey> = {
  provider_timeout: "speaking.failure.provider_timeout",
  provider_unavailable: "speaking.failure.provider_unavailable",
  invalid_output: "speaking.failure.invalid_output",
};
// A failure of the local transcription service (provenance "local:…") names
// what to check on that service: whether it runs, its timeout, the audio
// limits it enforces (R6-EXT-016). The stored failure code is the same.
const localFailureKey: Record<"provider_timeout" | "provider_unavailable" | "invalid_output", MessageKey> = {
  provider_timeout: "speaking.failure.local.provider_timeout",
  provider_unavailable: "speaking.failure.local.provider_unavailable",
  invalid_output: "speaking.failure.local.invalid_output",
};
function transcriptionFailureKey(transcriber: string, code: "provider_timeout" | "provider_unavailable" | "invalid_output" | null): MessageKey {
  return (transcriber.startsWith("local:") ? localFailureKey : failureKey)[code ?? "provider_unavailable"];
}
const originKey: Record<SpeakingTranscript["origin"], MessageKey> = {
  transcription: "speaking.origin.transcription",
  corrected: "speaking.origin.corrected",
  typed: "speaking.origin.typed",
};
const stateKey: Record<SpeakingAttemptState, MessageKey> = {
  awaiting_transcript: "speaking.state.awaiting_transcript",
  transcribing: "speaking.state.transcribing",
  transcription_failed: "speaking.state.transcription_failed",
  transcription_unknown: "speaking.state.transcription_unknown",
  transcript_to_confirm: "speaking.state.transcript_to_confirm",
  awaiting_feedback: "speaking.state.awaiting_feedback",
  feedback_in_progress: "speaking.state.feedback_in_progress",
  feedback_failed: "speaking.state.feedback_failed",
  feedback_unknown: "speaking.state.feedback_unknown",
  feedback_ready: "speaking.state.feedback_ready",
};
// What each attempt state asks of the learner next. The symbol beside a
// state's text is decoration (aria-hidden); the words carry the meaning.
const nextKey: Record<SpeakingAttemptState, MessageKey> = {
  awaiting_transcript: "speaking.next.awaiting_transcript",
  transcribing: "speaking.next.transcribing",
  transcription_failed: "speaking.next.transcription_failed",
  transcription_unknown: "speaking.next.transcription_unknown",
  transcript_to_confirm: "speaking.next.transcript_to_confirm",
  awaiting_feedback: "speaking.next.awaiting_feedback",
  feedback_in_progress: "speaking.next.feedback_in_progress",
  feedback_failed: "speaking.next.feedback_failed",
  feedback_unknown: "speaking.next.feedback_unknown",
  feedback_ready: "speaking.next.feedback_ready",
};
const stateMark: Record<SpeakingAttemptState, string> = {
  awaiting_transcript: "○",
  transcribing: "…",
  transcription_failed: "!",
  transcription_unknown: "?",
  transcript_to_confirm: "○",
  awaiting_feedback: "○",
  feedback_in_progress: "…",
  feedback_failed: "!",
  feedback_unknown: "?",
  feedback_ready: "✓",
};
const sourceKey: Record<SpeakingTake["audio_source"], MessageKey> = {
  recording: "speaking.history.source.recording",
  file: "speaking.history.source.file",
  none: "speaking.history.source.none",
};
const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
};

export function Speaking({
  onOpenRecord,
  openRequest,
}: {
  onOpenRecord?: (entryId: number) => void;
  openRequest?: { exerciseId: number; takeId?: number; transcriptVersion?: number; nonce: number } | null;
} = {}) {
  // An open exercise is one history entry (sectionAddress.ts, ST-003); a reload
  // opens the same exercise again.
  type Screen = { kind: "list" } | { kind: "exercise"; id: number; takeId?: number; version?: number; nonce?: number };
  const [screen, setScreen] = useState<Screen>(() => {
    const id = openedItem("speaking");
    return id === null ? { kind: "list" } : { kind: "exercise", id };
  });
  const [epoch, setEpoch] = useState(0);
  const open = (next: Extract<Screen, { kind: "exercise" }>) => {
    recordOpenedItem("speaking", next.id);
    setScreen(next);
  };
  const toList = () => {
    setEpoch((n) => n + 1);
    setScreen({ kind: "list" });
  };
  useOpenedItemKept("speaking", screen.kind === "list" ? null : screen.id);
  useOpenedItemPop("speaking", (id) => {
    if (id === null) {
      if (screen.kind !== "list") toList();
    } else setScreen((s) => (s.kind === "exercise" && s.id === id ? s : { kind: "exercise", id }));
  });
  // A Mistake Notebook link opens the exercise at the take and transcript version its improvement is about.
  useEffect(() => {
    if (openRequest)
      open({ kind: "exercise", id: openRequest.exerciseId, takeId: openRequest.takeId, version: openRequest.transcriptVersion, nonce: openRequest.nonce });
    // Only a new request opens; `open` is recreated each render.
  }, [openRequest]);
  // Takes' audio lives here, in memory, while Speaking is mounted. It is never
  // written to the server or to browser storage.
  const [audio, setAudio] = useState<Map<number, LocalAudio>>(() => new Map());
  // Keeping new audio for a take releases the object URL it replaces.
  const keep = (takeId: number, a: LocalAudio) =>
    setAudio((m) => {
      const old = m.get(takeId);
      if (old && old.url !== a.url) URL.revokeObjectURL(old.url);
      return new Map(m).set(takeId, a);
    });
  return (
    <main className="writing speaking">
      {screen.kind === "list" ? (
        <ExerciseList epoch={epoch} onOpen={(id, takeId) => open({ kind: "exercise", id, takeId, nonce: Date.now() })} />
      ) : (
        <ExerciseScreen
          key={`${screen.id}-${screen.nonce ?? 0}`}
          id={screen.id}
          initialTake={screen.takeId}
          initialVersion={screen.version}
          audio={audio}
          keep={keep}
          onBack={() => {
            if (leaveOpenedItem("speaking") === "replaced") toList();
          }}
          onOpenRecord={onOpenRecord}
        />
      )}
    </main>
  );
}

// PracticeOverview shows the backend's practice overview: what was actually
// completed, what is waiting, and one next step per exercise with its reason.
// queueReasonKey picks the message for one queue step: the reason comes from
// the take's state; the request and whether it can be sent now decide what the
// learner is told they can do.
function queueReasonKey(q: SpeakingQueueItem): MessageKey | null {
  const on = q.request_enabled;
  const viaTranscription = q.request === "transcription";
  switch (q.reason) {
    case "check_unknown_outcome":
      return viaTranscription
        ? on
          ? "speaking.queue.reason.check_unknown_outcome.transcription"
          : "speaking.queue.reason.check_unknown_outcome.transcriptionOff"
        : on
          ? "speaking.queue.reason.check_unknown_outcome.feedback"
          : "speaking.queue.reason.check_unknown_outcome.feedbackOff";
    case "request_failed":
      return viaTranscription
        ? on
          ? "speaking.queue.reason.request_failed.transcription"
          : "speaking.queue.reason.request_failed.transcriptionOff"
        : on
          ? "speaking.queue.reason.request_failed.feedback"
          : "speaking.queue.reason.request_failed.feedbackOff";
    case "add_transcript":
      return !viaTranscription
        ? "speaking.queue.reason.add_transcript.typed"
        : on
          ? "speaking.queue.reason.add_transcript.transcription"
          : "speaking.queue.reason.add_transcript.transcriptionOff";
    case "request_in_progress":
      return viaTranscription ? "speaking.queue.reason.request_in_progress.transcription" : "speaking.queue.reason.request_in_progress.feedback";
    case "confirm_transcript":
    case "request_feedback":
    case "review_without_feedback":
    case "start_first_take":
    case "not_started":
      return `speaking.queue.reason.${q.reason}`;
    default:
      return null;
  }
}

export function QueueReason({ q }: { q: SpeakingQueueItem }) {
  const { t, tp } = useI18n();
  const n = q.take_number ?? 0;
  const key = queueReasonKey(q);
  return (
    <>
      <p>{q.reason === "answer_again" ? tp("speaking.queue.reason.answer_again", q.improvements, { n }) : key ? t(key, { n }) : q.reason}</p>
      {q.pack_status === "changed" || q.pack_status === "removed" ? (
        <p className="hint">{t(q.pack_status === "changed" ? "speaking.queue.packChanged" : "speaking.queue.packRemoved")}</p>
      ) : null}
    </>
  );
}

function PracticeOverview({ load, onRetry, onOpen, onStart, busy }: {
  load: Load<SpeakingPractice>;
  onRetry: () => void;
  onOpen: (id: number, takeId?: number) => void;
  onStart: (promptId: string) => void;
  busy: boolean;
}) {
  const { t } = useI18n();
  if (load.status !== "ready")
    return (
      <section className="panel" aria-label={t("speaking.practice.region")}>
        <h2>{t("speaking.practice.heading")}</h2>
        {load.status === "error" ? (
          <div className="banner error" role="alert">
            {t("speaking.practice.failed", { message: load.message })}{" "}
            <button type="button" className="ghost" onClick={onRetry}>
              {t("common.retry")}
            </button>
          </div>
        ) : (
          <p className="hint" role="status">{t("speaking.loading")}</p>
        )}
      </section>
    );
  const p = load.data;
  const s = p.summary;
  return (
    <section className="panel" aria-label={t("speaking.practice.region")}>
      <h2>{t("speaking.practice.heading")}</h2>
      <ul className="speaking-summary">
        <li>{t("speaking.practice.started", { started: s.started, prompts: s.prompts })}</li>
        <li>{t("speaking.practice.completed", { completed: s.completed, takes: s.takes })}</li>
        <li>
          {t("speaking.practice.pending", {
            transcript: s.awaiting_transcript,
            feedback: s.awaiting_feedback,
            progress: s.in_progress,
            failed: s.failed,
            unknown: s.unknown,
          })}
        </li>
        {s.last_completed_at ? <li>{t("speaking.practice.lastCompleted", { date: when(s.last_completed_at) })}</li> : null}
      </ul>
      <p className="hint">{t("speaking.practice.countsNote")}</p>
      {p.resume && p.resume.exercise_id !== null ? (
        <div className="banner info speaking-resume" role="group" aria-label={t("speaking.resume.heading")}>
          <h3>{t("speaking.resume.heading")}</h3>
          <span className="reading-example-title">{p.resume.title}</span>
          <QueueReason q={p.resume} />
          <button type="button" className="primary" onClick={() => onOpen(p.resume!.exercise_id!, p.resume!.take_id ?? undefined)}>
            {t("speaking.resume.button")}
          </button>
        </div>
      ) : null}
      <h3>{t("speaking.queue.heading")}</h3>
      <p className="hint">{t("speaking.queue.hint")}</p>
      {p.queue.length === 0 ? (
        <p className="empty">{t("speaking.queue.empty")}</p>
      ) : (
        <ol className="listening-list speaking-queue">
          {p.queue.map((q) => (
            <li key={`${q.prompt_id}-${q.exercise_id ?? 0}`} data-reason={q.reason}>
              <span className="reading-example-title">{q.title}</span>
              <QueueReason q={q} />
              {q.exercise_id !== null ? (
                <button type="button" className="ghost" onClick={() => onOpen(q.exercise_id!, q.take_id ?? undefined)}>
                  {t("speaking.queue.open")}
                </button>
              ) : (
                <button type="button" disabled={busy} onClick={() => onStart(q.prompt_id)}>
                  {t("speaking.queue.start")}
                </button>
              )}
            </li>
          ))}
        </ol>
      )}
      {s.takes > 0 ? (
        <p className="hint">
          <a href={api.speakingExportUrl} download>
            {t("speaking.export.link")}
          </a>{" "}
          {t("speaking.export.hint")}
        </p>
      ) : null}
    </section>
  );
}

function ExerciseList({ epoch, onOpen }: { epoch: number; onOpen: (id: number, takeId?: number) => void }) {
  const { t, tp } = useI18n();
  const [retry, setRetry] = useState(0);
  const practice = useLoad<SpeakingPractice>("practice", () => api.getSpeakingPractice(), epoch * 100 + retry);
  const prompts = useLoad<SpeakingPrompts>("prompts", () => api.listSpeakingPrompts(), epoch * 100 + retry);
  const exercises = useLoad<{ exercises: SpeakingExerciseSummary[] }>("exercises", () => api.listSpeakingExercises(), epoch * 100 + retry);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = async (promptId: string) => {
    setBusy(true);
    setError(null);
    try {
      onOpen((await api.startSpeakingPrompt(promptId)).exercise.id);
    } catch (e) {
      setError(e instanceof NetworkError ? t("speaking.prompts.unknown") : t("speaking.prompts.failed", { message: describeFailure(t, e) }));
      setBusy(false);
    }
  };
  return (
    <>
      <PracticeOverview load={practice} onRetry={() => setRetry((n) => n + 1)} onOpen={onOpen} onStart={start} busy={busy} />
      <section className="panel" aria-label={t("speaking.prompts.region")}>
        <h2>{t("speaking.prompts.heading")}</h2>
        <p className="hint">{t("speaking.prompts.hint")}</p>
        {prompts.status === "ready" ? (
          <ul className="listening-list">
            {prompts.data.prompts.map((p) => (
              <li key={p.id}>
                <span className="reading-example-title">{p.title}</span>{" "}
                <span className="hint">{t("speaking.prompts.meta", { format: codeWord(t, "speaking.format", p.format), min: p.seconds_min, max: p.seconds_max })}</span>{" "}
                <span className="hint">{t("speaking.prompts.level", { level: p.style_level })}</span>{" "}
                <PromptOrigin authorship={p.authorship} briefEn={p.brief_en} briefZh={p.brief_zh} />
                {p.started_exercise_id !== null ? (
                  <>
                    <button type="button" className="ghost" onClick={() => onOpen(p.started_exercise_id!)}>
                      {t("speaking.prompts.open")}
                    </button>
                    {p.started_pack_status === "changed" ? <p className="hint">{t("speaking.prompts.changed")}</p> : null}
                  </>
                ) : (
                  <button type="button" disabled={busy} onClick={() => start(p.id)}>
                    {t("speaking.prompts.start")}
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : prompts.status === "error" ? (
          <div className="banner error" role="alert">
            {t("speaking.prompts.failed", { message: prompts.message })}{" "}
            <button type="button" className="ghost" onClick={() => setRetry((n) => n + 1)}>
              {t("common.retry")}
            </button>
          </div>
        ) : (
          <p className="hint" role="status">{t("speaking.loading")}</p>
        )}
        {error ? (
          <div className="banner error" role="alert">
            {error}
          </div>
        ) : null}
      </section>
      <section className="panel" aria-label={t("speaking.list.region")}>
        <h2>{t("speaking.list.heading")}</h2>
        {exercises.status === "ready" ? (
          exercises.data.exercises.length === 0 ? (
            <p className="empty">{t("speaking.list.empty")}</p>
          ) : (
            <ul className="listening-list">
              {exercises.data.exercises.map((row) => (
                <li key={row.exercise.id}>
                  <button type="button" className="link-button" onClick={() => onOpen(row.exercise.id)}>
                    {row.exercise.title}
                  </button>{" "}
                  <span className="tag">{tp("speaking.list.takes", row.takes)}</span>
                </li>
              ))}
            </ul>
          )
        ) : exercises.status === "error" ? (
          <div className="banner error" role="alert">
            {t("speaking.list.failed", { message: exercises.message })}
          </div>
        ) : (
          <p className="hint" role="status">{t("speaking.loading")}</p>
        )}
      </section>
    </>
  );
}

// PromptOrigin says that a prompt is machine-written and unreviewed (like the
// starter course) and gives its English or Chinese brief in the page language.
// An authored prompt, or a view without these fields, shows nothing.
export function PromptOrigin({ authorship, briefEn, briefZh }: { authorship?: string | null; briefEn?: string | null; briefZh?: string | null }) {
  const { t, locale } = useI18n();
  const brief = locale === "zh-CN" ? briefZh : briefEn;
  if (authorship !== "machine_unreviewed" && !brief) return null;
  return (
    <p className="hint speaking-prompt-origin">
      {authorship === "machine_unreviewed" ? <strong>{t("speaking.prompts.machineWritten")}</strong> : null}
      {authorship === "machine_unreviewed" && brief ? " " : null}
      {brief ? <span>{brief}</span> : null}
    </p>
  );
}

function ExerciseScreen({
  id,
  initialTake,
  initialVersion,
  audio,
  keep,
  onBack,
  onOpenRecord,
}: {
  id: number;
  initialTake?: number;
  initialVersion?: number;
  audio: Map<number, LocalAudio>;
  keep: (takeId: number, a: LocalAudio) => void;
  onBack: () => void;
  onOpenRecord?: (entryId: number) => void;
}) {
  const { t } = useI18n();
  const narrow = useNarrowScreen();
  const [epoch, setEpoch] = useState(0);
  const view = useLoad<SpeakingExerciseView>(String(id), () => api.getSpeakingExercise(id), epoch);
  const [selectedTake, setSelectedTake] = useState<number | null>(initialTake ?? null);
  const [retry, setRetry] = useState<(RetryPoints & { nonce: number }) | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Opened at a take (Continue, Next steps, a notebook link): that take's
  // section takes focus instead, so a phone lands on it, not on the prompt.
  const atTake = view.status === "ready" && initialTake !== undefined && view.data.takes.some((k) => k.id === initialTake);
  useEffect(() => {
    if (!atTake) headingRef.current?.focus();
  }, [view.status, atTake]);
  const back = (
    <button type="button" className="ghost" onClick={onBack}>
      {t("speaking.back")}
    </button>
  );
  if (view.status !== "ready")
    return (
      <section className="panel" aria-label={t("speaking.exercise.region")}>
        <h2 ref={headingRef} tabIndex={-1}>
          {t("speaking.exercise.heading", { id })}
        </h2>
        {back}
        {view.status === "loading" ? (
          <p className="hint" role="status">{t("speaking.loading")}</p>
        ) : (
          <div className="banner error" role="alert">
            {t("speaking.exercise.failed", { message: view.message })}{" "}
            <button type="button" className="ghost" onClick={() => setEpoch((n) => n + 1)}>
              {t("common.retry")}
            </button>
          </div>
        )}
      </section>
    );
  const v = view.data;
  const reload = () => setEpoch((n) => n + 1);
  const take = v.takes.find((k) => k.id === selectedTake) ?? v.takes[v.takes.length - 1] ?? null;
  return (
    <div>
      <section className="panel" aria-label={t("speaking.exercise.region")}>
        <h2 ref={headingRef} tabIndex={-1} className="library-title">
          {v.exercise.title}
        </h2>
        <div className="actions">{back}</div>
        {v.exercise.pack_status !== "current" ? (
          <p className="hint">{t("speaking.pack.answered", { revision: revisionOf(v.exercise.content_fingerprint) })}</p>
        ) : null}
        <PromptOrigin authorship={v.authorship} briefEn={v.brief_en} briefZh={v.brief_zh} />
        <p lang="fr" className="french">
          {v.exercise.situation}
        </p>
        <ul className="listening-steps">
          {v.exercise.requirements.map((r, i) => (
            <li key={i} lang="fr" className="french">
              {r}
            </li>
          ))}
        </ul>
        <AboutThisPage>
          <p className="hint">{t("speaking.exercise.range", { min: v.exercise.seconds_min, max: v.exercise.seconds_max })}</p>
          {narrow ? <p className="hint">{t("speaking.practiceNotice")}</p> : null}
        </AboutThisPage>
        {v.exercise.pack_status !== "current" ? (
          <div className="banner info" role="note">
            {t(v.exercise.pack_status === "removed" ? "speaking.pack.removed" : "speaking.pack.changed")}
            {v.current_prompt ? <PromptCorrection view={v} /> : null}
          </div>
        ) : null}
        {narrow ? null : <p className="hint">{t("speaking.practiceNotice")}</p>}
      </section>
      <RecordPanel
        view={v}
        retry={retry}
        onHideRetry={() => setRetry(null)}
        onSaved={(takeId, local) => {
          if (local) keep(takeId, local);
          setSelectedTake(takeId);
          setRetry(null);
          reload();
        }}
      />
      {take ? (
        <>
          <TakesPanel view={v} take={take} onSelect={setSelectedTake} />
          <TakeDetail
            key={take.id}
            view={v}
            take={take}
            initialVersion={take.id === initialTake ? initialVersion : undefined}
            focusOnMount={take.id === initialTake}
            local={audio.get(take.id) ?? null}
            onReattach={(a) => keep(take.id, a)}
            onChanged={reload}
            onOpenRecord={onOpenRecord}
            onRetry={(points) => setRetry((prev) => ({ ...points, nonce: (prev?.nonce ?? 0) + 1 }))}
          />
          <ComparePanel view={v} />
        </>
      ) : null}
    </div>
  );
}

// revisionOf names a prompt wording by the start of its content fingerprint.
export function revisionOf(fingerprint: string): string {
  return fingerprint.slice(0, 8);
}

// PromptCorrection shows the set's corrected wording beside the one the
// learner answered (above it), read-only: the exercise keeps its wording.
function PromptCorrection({ view }: { view: SpeakingExerciseView }) {
  const { t } = useI18n();
  const c = view.current_prompt!;
  const e = view.exercise;
  const changed: MessageKey[] = [];
  if (c.title !== e.title) changed.push("speaking.pack.field.title");
  if (c.situation !== e.situation) changed.push("speaking.pack.field.situation");
  if (JSON.stringify(c.requirements) !== JSON.stringify(e.requirements)) changed.push("speaking.pack.field.requirements");
  if (c.seconds_min !== e.seconds_min || c.seconds_max !== e.seconds_max) changed.push("speaking.pack.field.range");
  return (
    <details className="speaking-correction">
      <summary>{t("speaking.pack.showCurrent", { revision: revisionOf(c.content_fingerprint) })}</summary>
      {changed.length > 0 ? <p className="hint">{t("speaking.pack.changedFields", { fields: changed.map((k) => t(k)).join(", ") })}</p> : null}
      {c.title !== e.title ? (
        <p lang="fr" className="french">
          <strong>{c.title}</strong>
        </p>
      ) : null}
      <p lang="fr" className="french">
        {c.situation}
      </p>
      <ul className="listening-steps">
        {c.requirements.map((r, i) => (
          <li key={i} lang="fr" className="french">
            {r}
          </li>
        ))}
      </ul>
      <p className="hint">{t("speaking.exercise.range", { min: c.seconds_min, max: c.seconds_max })}</p>
      <p className="hint">{t("speaking.pack.notPractisable")}</p>
    </details>
  );
}

// The points of one feedback report the learner chose to keep in mind for the
// next take ("Record take N with these points in mind"); cleared once a take is
// saved or the learner hides them. Page state only.
export interface RetryPoints {
  take: number;
  version: number;
  points: { quote: string; category: string }[];
}

type RecordState =
  | { status: "idle" }
  | { status: "asking" }
  // `heard`: some sound has reached the microphone during this recording, so a
  // pause between words does not read as "no sound yet".
  | { status: "recording"; elapsed: number; level: number | null; heard: boolean }
  | { status: "recorded"; local: LocalAudio; silent: boolean }
  | { status: "saving"; local: LocalAudio | null }
  | { status: "refused"; kind: RecordingError }
  // A failed save keeps the recording (`local`); `unknown` means no answer
  // arrived, so the take may or may not exist until it is checked.
  | { status: "error"; message: string; local?: LocalAudio | null; unknown?: boolean; checking?: boolean };

const refusedKey: Record<RecordingError, MessageKey> = {
  denied: "speaking.record.denied",
  no_device: "speaking.record.noDevice",
  busy: "speaking.record.busy",
  failed: "speaking.record.failed",
};

const permissionKey: Record<Exclude<MicrophonePermission, "unknown">, MessageKey> = {
  granted: "speaking.record.permission.granted",
  prompt: "speaking.record.permission.prompt",
  denied: "speaking.record.permission.denied",
};

function RecordPanel({
  view,
  onSaved,
  retry = null,
  onHideRetry,
}: {
  view: SpeakingExerciseView;
  onSaved: (takeId: number, local: LocalAudio | null) => void;
  // Points from a feedback report to keep in mind for this take.
  retry?: (RetryPoints & { nonce: number }) | null;
  onHideRetry?: () => void;
}) {
  const { t } = useI18n();
  const panelRef = useRef<HTMLElement>(null);
  const support = useMemo(() => recordingSupport(), []);
  const [state, setState] = useState<RecordState>({ status: "idle" });
  // Discrete announcements for assistive technology (started, stopped, saved…);
  // the running timer and level meter are visual only, so nothing chatters.
  const [announcement, setAnnouncement] = useState("");
  const [permission, setPermission] = useState<MicrophonePermission>("unknown");
  const active = useRef<ActiveRecording | null>(null);
  const limits = view.limits;
  const next = view.takes.length + 1;
  useEffect(
    () => () => {
      active.current?.stop();
    },
    [],
  );
  // "Record take N with these points in mind": bring the recorder into view
  // and put focus on its first action, with the points listed above it.
  const retryNonce = retry?.nonce ?? null;
  useEffect(() => {
    if (retryNonce === null) return;
    const panel = panelRef.current;
    panel?.scrollIntoView({ block: "start" });
    panel?.querySelector<HTMLElement>(".speaking-retry")?.focus();
  }, [retryNonce]);
  useEffect(() => {
    if (support !== "supported") return;
    let live = true;
    void microphonePermission((p) => live && setPermission(p)).then((p) => live && setPermission(p));
    return () => {
      live = false;
    };
  }, [support]);
  const record = async () => {
    setState({ status: "asking" });
    let rec: ActiveRecording;
    let heard = false;
    try {
      rec = await startRecording(limits.max_duration_ms, (elapsed, level) => {
        if (level !== null && level >= SILENT_PEAK) heard = true;
        setState({ status: "recording", elapsed, level, heard });
      });
    } catch (e) {
      setState({ status: "refused", kind: classifyRecordingError(e) });
      void microphonePermission().then(setPermission);
      return;
    }
    active.current = rec;
    setState({ status: "recording", elapsed: 0, level: null, heard: false });
    setAnnouncement(t("speaking.record.started", { max: formatDuration(limits.max_duration_ms) }));
    void microphonePermission().then(setPermission);
    try {
      const r = await rec.done;
      active.current = null;
      const silent = r.peakLevel !== null && r.peakLevel < SILENT_PEAK;
      setState({
        status: "recorded",
        local: { blob: r.blob, url: URL.createObjectURL(r.blob), mime: r.mime, durationMs: r.durationMs, sha256: await sha256Hex(r.blob), source: "recording" },
        silent,
      });
      setAnnouncement(t(silent ? "speaking.record.stoppedSilent" : "speaking.record.stopped", { duration: formatDuration(r.durationMs) }));
    } catch (e) {
      active.current = null;
      setState({ status: "error", message: describeFailure(t, e) });
    }
  };
  const pickFile = async (file: File | undefined) => {
    if (!file) return;
    const type = canonicalAudioType(file.type);
    if (!type) {
      setState({ status: "error", message: t("speaking.record.fileType", { types: limits.accepted_types.join(", ") }) });
      return;
    }
    if (file.size > limits.max_audio_bytes) {
      setState({ status: "error", message: t("speaking.record.fileTooLarge", { max: formatBytes(limits.max_audio_bytes) }) });
      return;
    }
    const ms = await measureDuration(file);
    if (ms === null || ms > limits.max_duration_ms) {
      setState({ status: "error", message: ms === null ? t("speaking.record.fileNoDuration") : t("speaking.record.fileTooLong", { max: formatDuration(limits.max_duration_ms) }) });
      return;
    }
    setState({ status: "recorded", local: { blob: file, url: URL.createObjectURL(file), mime: file.type, durationMs: ms, sha256: await sha256Hex(file), source: "file" }, silent: false });
  };
  const save = async (local: LocalAudio | null) => {
    setState({ status: "saving", local });
    setAnnouncement(t("speaking.record.saving", { n: next }));
    try {
      const accepted = local ? canonicalAudioType(local.mime) : null;
      const body =
        local && accepted
          ? { audio_source: local.source, audio_mime: local.mime, audio_bytes: local.blob.size, audio_sha256: local.sha256, duration_ms: local.durationMs }
          : { audio_source: "none" as const };
      // take_id names the take saved: a resent save names the existing take.
      const res = await api.addSpeakingTake(view.exercise.id, body);
      const saved = res.takes.find((k) => k.id === res.take_id) ?? res.takes[res.takes.length - 1];
      setAnnouncement(t("speaking.record.saved", { n: saved.number }));
      onSaved(res.take_id, local);
      setState({ status: "idle" });
    } catch (e) {
      // The recording stays: a failed save never costs the learner the take.
      setState(
        e instanceof NetworkError
          ? { status: "error", message: t("speaking.record.saveUnknown"), local, unknown: true }
          : { status: "error", message: t("speaking.record.saveFailed", { message: describeFailure(t, e) }), local },
      );
    }
  };
  // After a save whose answer was lost: read the exercise again and look for a
  // take with this recording's digest (or, for a typed take, a typed take)
  // that was not there before.
  const checkSaved = async (local: LocalAudio | null) => {
    setState({ status: "error", message: t("speaking.record.saveUnknown"), local, unknown: true, checking: true });
    const known = new Set(view.takes.map((k) => k.id));
    try {
      const fresh = await api.getSpeakingExercise(view.exercise.id);
      const found = fresh.takes.find((k) => !known.has(k.id) && (local ? k.audio_sha256 === local.sha256 : k.audio_source === "none"));
      if (found) {
        setAnnouncement(t("speaking.record.saved", { n: found.number }));
        onSaved(found.id, local);
        setState({ status: "idle" });
      } else {
        setState({ status: "error", message: t(local ? "speaking.record.notSavedAfterCheck" : "speaking.record.typedNotSavedAfterCheck", { n: fresh.takes.length + 1 }), local });
      }
    } catch (e) {
      setState({ status: "error", message: t("speaking.record.checkFailed", { message: describeFailure(t, e) }), local, unknown: true });
    }
  };
  const discard = (local: LocalAudio | null | undefined) => {
    if (local) URL.revokeObjectURL(local.url);
    setState({ status: "idle" });
  };
  const local = state.status === "recorded" || state.status === "saving" ? state.local : state.status === "error" ? (state.local ?? null) : null;
  const busy = state.status === "saving" || (state.status === "error" && state.checking === true);
  return (
    <section className="panel" aria-label={t("speaking.record.region")} ref={panelRef}>
      <h3>{t("speaking.record.heading", { n: next })}</h3>
      {retry ? (
        <div className="banner info speaking-retry" tabIndex={-1} role="group" aria-label={t("speaking.retry.region")}>
          <p>{t("speaking.retry.heading", { n: retry.take, version: retry.version })}</p>
          {retry.points.length > 0 ? (
            <ul className="speaking-retry-points">
              {retry.points.map((p, i) => (
                <li key={i}>
                  <span lang="fr" className="french">
                    « {p.quote} »
                  </span>{" "}
                  <span className="tag">{t(`writing.category.${p.category}` as MessageKey)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="hint">{t("speaking.retry.none")}</p>
          )}
          <button type="button" className="ghost" onClick={onHideRetry}>
            {t("speaking.retry.hide")}
          </button>
        </div>
      ) : null}
      <AboutThisPage label="app.about.recording">
        <p className="hint">{t("speaking.record.privacy")}</p>
      </AboutThisPage>
      <p className="visually-hidden speaking-announce" aria-live="polite" aria-atomic="true">
        {announcement}
      </p>
      {support === "unsupported" ? (
        <div className="banner info" role="status">
          {t("speaking.record.unsupported")}
        </div>
      ) : permission !== "unknown" && state.status !== "recording" ? (
        <p className={`hint speaking-permission speaking-permission-${permission}`}>{t(permissionKey[permission])}</p>
      ) : null}
      {state.status === "refused" ? (
        <div className="banner error" role="alert">
          {t(refusedKey[state.kind])}
        </div>
      ) : state.status === "error" ? (
        <div className="banner error" role="alert">
          {state.message}
          {state.local ? ` ${t("speaking.record.keptAfterError")}` : ""}
          {state.unknown && !state.local ? (
            <>
              {" "}
              <button type="button" className="ghost" disabled={busy} onClick={() => void checkSaved(null)}>
                {state.checking ? t("speaking.record.checking") : t("speaking.record.checkSaved")}
              </button>
            </>
          ) : null}
        </div>
      ) : null}
      {state.status === "recording" ? (
        <div className="speaking-recording">
          <div className="actions">
            <span className="tag speaking-timer">
              {t("speaking.record.recording", { elapsed: formatDuration(state.elapsed), max: formatDuration(limits.max_duration_ms) })}
            </span>
            <button type="button" className="primary" onClick={() => active.current?.stop()}>
              {t("speaking.record.stop")}
            </button>
          </div>
          {state.level !== null ? (
            <div className="speaking-level">
              <meter min={0} max={0.3} low={SILENT_PEAK} value={Math.min(0.3, state.level)} aria-label={t("speaking.record.level")} />{" "}
              <span className="hint">{t(state.heard ? "speaking.record.hearing" : "speaking.record.quiet")}</span>
            </div>
          ) : null}
        </div>
      ) : local ? (
        <div className="speaking-local" role="group" aria-label={t(state.status === "saving" ? "speaking.record.savingRegion" : "speaking.record.previewRegion")}>
          <p>
            <span className="tag warn speaking-unsaved">{t(state.status === "saving" ? "speaking.record.savingTag" : "speaking.record.unsavedTag")}</span>
          </p>
          <audio controls src={local.url} aria-label={t("speaking.record.playback")} />
          <p className="hint">
            {t("speaking.record.previewMeta", { duration: formatDuration(local.durationMs), size: formatBytes(local.blob.size), type: local.mime || "?" })}
          </p>
          {state.status === "recorded" && state.silent ? (
            <div className="banner info" role="note">
              {t("speaking.record.silent")}
            </div>
          ) : null}
          {!canonicalAudioType(local.mime) ? <p className="hint">{t("speaking.record.notTranscribable")}</p> : null}
          {state.status === "saving" ? (
            <p className="hint speaking-saving">{t("speaking.record.saving", { n: next })}</p>
          ) : state.status === "recorded" ? (
            <p className="hint">{t("speaking.record.notSent")}</p>
          ) : null}
          <p className="hint">{t("speaking.record.retention")}</p>
          <div className="actions">
            {state.status === "error" && state.unknown ? (
              <button type="button" className="primary" disabled={busy} onClick={() => checkSaved(local)}>
                {state.checking ? t("speaking.record.checking") : t("speaking.record.checkSaved")}
              </button>
            ) : (
              <button type="button" className="primary" disabled={busy} onClick={() => save(local)}>
                {t("speaking.record.use", { n: next })}
              </button>
            )}
            <button type="button" className="ghost" disabled={busy} onClick={() => discard(local)}>
              {t("speaking.record.discard")}
            </button>
          </div>
        </div>
      ) : (
        <div className="actions">
          {support === "supported" ? (
            <button type="button" className="primary" disabled={state.status === "asking" || busy} onClick={record}>
              {state.status === "asking" ? t("speaking.record.asking") : t("speaking.record.start")}
            </button>
          ) : null}
          <label className="ghost speaking-file">
            {t("speaking.record.file")}{" "}
            <input type="file" accept={limits.accepted_types.join(",")} disabled={busy} onChange={(e) => pickFile(e.target.files?.[0])} />
          </label>
          <button type="button" className="ghost" disabled={busy} onClick={() => save(null)}>
            {t("speaking.record.typeInstead")}
          </button>
          {state.status === "saving" ? <span className="hint speaking-saving">{t("speaking.record.saving", { n: next })}</span> : null}
        </div>
      )}
      <p className="hint">{t("speaking.record.limits", { max: formatDuration(limits.max_duration_ms), size: formatBytes(limits.max_audio_bytes) })}</p>
    </section>
  );
}

// attemptReport is the report that counts for a take: the newest completed
// one on its latest confirmed version (the backend's feedback_ready rule).
export function attemptReport(view: SpeakingExerciseView, take: SpeakingTake): SpeakingFeedback | null {
  const versions = view.transcripts.filter((s) => s.take_id === take.id);
  const latest = versions[versions.length - 1];
  if (!latest) return null;
  return view.feedback.find((f) => f.transcript_id === latest.id && f.status === "completed" && f.content) ?? null;
}

function TakesPanel({ view, take, onSelect }: { view: SpeakingExerciseView; take: SpeakingTake; onSelect: (id: number) => void }) {
  const { t, tp } = useI18n();
  return (
    <section className="panel" aria-label={t("speaking.takes.region")}>
      <h3>{t("speaking.takes.heading")}</h3>
      <div className="view-tabs" role="group" aria-label={t("speaking.takes.choose")}>
        {view.takes.map((k) => (
          <button key={k.id} type="button" aria-pressed={k.id === take.id} onClick={() => onSelect(k.id)}>
            {t("speaking.takes.item", { n: k.number })}
          </button>
        ))}
      </div>
      {view.takes.length > 1 ? (
        <>
          <h4>{t("speaking.history.heading")}</h4>
          <p className="hint">{t("speaking.history.hint")}</p>
          {view.exercise.pack_status !== "current" ? (
            <p className="hint">{t("speaking.history.revision", { revision: revisionOf(view.exercise.content_fingerprint) })}</p>
          ) : null}
          <ol className="listening-list speaking-history" aria-label={t("speaking.history.heading")}>
            {view.takes.map((k) => {
              const versions = view.transcripts.filter((s) => s.take_id === k.id);
              const latest = versions[versions.length - 1];
              const report = attemptReport(view, k);
              const rating = report?.content?.task_fulfilment.rating;
              return (
                <li key={k.id} aria-current={k.id === take.id ? "true" : undefined}>
                  <button type="button" className="link-button" onClick={() => onSelect(k.id)}>
                    {t("speaking.history.takeN", { n: k.number })}
                  </button>{" "}
                  {k.state ? (
                    <span className="tag" data-state={k.state}>
                      <span aria-hidden="true">{stateMark[k.state]} </span>
                      {t(stateKey[k.state])}
                    </span>
                  ) : null}
                  {k.state ? <p className="hint">{t(nextKey[k.state])}</p> : null}
                  <p className="hint">
                    {t("speaking.history.line", {
                      saved: when(k.created_at),
                      audio: t(sourceKey[k.audio_source]),
                      transcript: latest ? t("speaking.history.version", { version: latest.version, origin: t(originKey[latest.origin]) }) : t("speaking.history.none"),
                      feedback:
                        report && rating
                          ? tp("speaking.history.feedbackReady", report.content!.improvements.length, { rating: t(ratingKey[rating]) })
                          : t("speaking.history.none"),
                    })}
                  </p>
                </li>
              );
            })}
          </ol>
        </>
      ) : null}
    </section>
  );
}

// Reattach lets the learner give the page a take's audio again after a reload
// or a restore: only a file with the take's exact SHA-256 is kept, in memory.
function Reattach({ take, onReattach }: { take: SpeakingTake; onReattach: (a: LocalAudio) => void }) {
  const { t } = useI18n();
  const [error, setError] = useState<string | null>(null);
  const choose = async (file: File | undefined) => {
    setError(null);
    if (!file) return;
    try {
      const digest = await sha256Hex(file);
      if (digest !== take.audio_sha256) {
        setError(t("speaking.reattach.mismatch", { n: take.number }));
        return;
      }
      onReattach({
        blob: file,
        url: URL.createObjectURL(file),
        mime: take.audio_mime ?? file.type,
        durationMs: take.duration_ms ?? 0,
        sha256: digest,
        source: take.audio_source === "recording" ? "recording" : "file",
      });
    } catch (e) {
      setError(t("speaking.reattach.failed", { message: describeFailure(t, e) }));
    }
  };
  const id = `speaking-reattach-${take.id}`;
  return (
    <div className="speaking-reattach">
      <label htmlFor={id}>{t("speaking.reattach.label")}</label>{" "}
      <input id={id} type="file" accept={take.audio_mime ?? "audio/*"} onChange={(e) => void choose(e.target.files?.[0])} />
      <p className="hint">{t("speaking.reattach.hint")}</p>
      {error ? (
        <div className="banner error" role="alert">
          {error}
        </div>
      ) : null}
    </div>
  );
}

type RequestState =
  | { status: "idle" }
  | { status: "confirming" }
  | { status: "sending" }
  | { status: "unknown"; key: string; confirm: boolean }
  | { status: "error"; message: string };

function TakeDetail({
  view,
  take,
  initialVersion,
  focusOnMount = false,
  local,
  onReattach,
  onChanged,
  onOpenRecord,
  onRetry,
}: {
  view: SpeakingExerciseView;
  take: SpeakingTake;
  initialVersion?: number;
  focusOnMount?: boolean;
  local: LocalAudio | null;
  onReattach: (a: LocalAudio) => void;
  onChanged: () => void;
  onOpenRecord?: (entryId: number) => void;
  onRetry?: (points: RetryPoints) => void;
}) {
  const { t } = useI18n();
  const versions = view.transcripts.filter((s) => s.take_id === take.id);
  const latest = versions[versions.length - 1] ?? null;
  const [selected, setSelected] = useState<number | null>(initialVersion ?? null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const shown = versions.find((s) => s.version === selected) ?? latest;
  const machine = view.transcriptions.find((x) => x.take_id === take.id && x.status === "completed") ?? null;
  const hit = highlight && shown ? shown.text.indexOf(highlight) : -1;
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusOnMount) headingRef.current?.focus();
    // Only when the take is first shown; later selections keep focus where it is.
  }, []);
  return (
    <section className="panel" aria-label={t("speaking.take.region", { n: take.number })}>
      <h3 ref={headingRef} tabIndex={-1}>
        {t("speaking.take.heading", { n: take.number })}
      </h3>
      {view.exercise.pack_status !== "current" ? (
        <p className="hint">{t("speaking.take.answeredRevision", { n: take.number, revision: revisionOf(view.exercise.content_fingerprint) })}</p>
      ) : null}
      <ul className="speaking-take-status" aria-label={t("speaking.status.region", { n: take.number })}>
        <li data-status="audio">
          {t(
            take.audio_source === "none" ? "speaking.status.audioNone" : local ? "speaking.status.audioHere" : "speaking.status.audioNotHere",
          )}
        </li>
        <li data-status="transcript">
          {latest
            ? t("speaking.status.transcript", { version: latest.version, origin: t(originKey[latest.origin]) })
            : machine
              ? t("speaking.status.transcriptToConfirm")
              : t("speaking.status.transcriptNone")}
        </li>
      </ul>
      {take.audio_source === "none" ? (
        <p className="hint">{t("speaking.take.typed")}</p>
      ) : (
        <>
          <p className="hint">
            {t(take.audio_source === "file" ? "speaking.take.metaFile" : "speaking.take.metaRecording", {
              duration: formatDuration(take.duration_ms ?? 0),
              size: formatBytes(take.audio_bytes ?? 0),
              type: take.audio_mime ?? "",
            })}
          </p>
          {local ? (
            <audio controls src={local.url} aria-label={t("speaking.take.playback", { n: take.number })} />
          ) : (
            <>
              <p className="hint">{t("speaking.take.audioGone")}</p>
              <Reattach take={take} onReattach={onReattach} />
            </>
          )}
        </>
      )}
      {take.audio_source !== "none" ? <TranscriptionSection view={view} take={take} local={local} confirmed={versions.length > 0} onChanged={onChanged} /> : null}
      {shown ? (
        <>
          <h4>{t("speaking.versions.heading")}</h4>
          <div className="view-tabs" role="group" aria-label={t("speaking.versions.choose", { n: take.number })}>
            {versions.map((s) => (
              <button key={s.id} type="button" aria-pressed={s.id === shown.id} onClick={() => { setSelected(s.version); setHighlight(null); }}>
                {t("speaking.versions.item", { version: s.version, origin: t(originKey[s.origin]) })}
              </button>
            ))}
          </div>
          <pre className="writing-draft" lang="fr" aria-label={t("speaking.versions.text", { n: take.number, version: shown.version })}>
            {hit >= 0 && highlight ? (
              <>
                {shown.text.slice(0, hit)}
                <mark>{highlight}</mark>
                {shown.text.slice(hit + highlight.length)}
              </>
            ) : (
              shown.text
            )}
          </pre>
          <p className="hint">{t("speaking.versions.words", { words: shown.word_count })}</p>
          <p className="hint" data-attribution={shown.origin}>
            {shown.origin === "transcription"
              ? t("speaking.attribution.transcription", { version: shown.version, transcriber: machine?.transcriber ?? t("speaking.attribution.unknownTranscriber") })
              : shown.origin === "corrected"
                ? t("speaking.attribution.corrected", { version: shown.version })
                : t("speaking.attribution.typed", { version: shown.version })}
          </p>
          {shown.origin === "corrected" && machine?.text ? <EditedSpans machine={machine.text} mine={shown.text} version={shown.version} /> : null}
          <FeedbackSection view={view} take={take} transcript={shown} onChanged={onChanged} onHighlight={setHighlight} onOpenRecord={onOpenRecord} onRetry={onRetry} />
        </>
      ) : null}
      <TranscriptEditor key={`${take.id}-${latest?.id ?? 0}-${machine?.id ?? 0}`} view={view} take={take} latest={latest} machine={machine} onSaved={(n) => { setSelected(n); setHighlight(null); onChanged(); }} />
    </section>
  );
}

function TranscriptionSection({
  view,
  take,
  local,
  confirmed,
  onChanged,
}: {
  view: SpeakingExerciseView;
  take: SpeakingTake;
  local: LocalAudio | null;
  confirmed: boolean;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const [state, setState] = useState<RequestState>({ status: "idle" });
  const latestRequest: SpeakingRequest | undefined = view.transcription_requests.find((r) => r.take_id === take.id);
  const anyInProgress = view.transcription_requests.some((r) => r.state === "in_progress");
  const unknown = latestRequest?.state === "unknown";
  const results = view.transcriptions.filter((x) => x.take_id === take.id);
  const lastFailed = results[0]?.status === "failed" && !unknown ? results[0] : null;
  const machine = results.find((x) => x.status === "completed") ?? null;
  const provider = view.providers.transcription;
  const check = async (key: string, confirm: boolean) => {
    try {
      await api.getSpeakingTranscriptionRequest(key);
      setState({ status: "idle" });
      onChanged();
    } catch {
      setState({ status: "unknown", key, confirm });
    }
  };
  const send = async (key: string, confirm: boolean) => {
    if (!local) return;
    setState({ status: "sending" });
    try {
      await api.transcribeSpeakingTake(take.id, { audio_base64: await base64Of(local.blob), audio_mime: local.mime }, key, confirm);
      setState({ status: "idle" });
      onChanged();
    } catch (e) {
      if (e instanceof ApiError && (e.status === 502 || e.status === 504 || e.status === 409)) {
        setState({ status: "idle" });
        onChanged();
        return;
      }
      if (e instanceof NetworkError || (e instanceof ApiError && e.status >= 500 && e.status !== 503)) {
        await check(key, confirm);
        return;
      }
      // 503: transcription was turned off after this page loaded.
      setState({ status: "error", message: e instanceof ApiError && e.status === 503 ? t("speaking.transcribe.disabled") : t("speaking.transcribe.failed", { message: describeFailure(t, e) }) });
    }
  };
  // Transcription off, or its service not answering (for the local service:
  // the computer it runs on is off): say that it cannot be done now, what
  // happens to the recording, and when it can (W2D-003). Audio is never kept
  // beyond this tab (docs/contracts/speaking.md).
  if (!provider.enabled)
    return (
      <div className="speaking-transcribe" role="group" aria-label={t("speaking.transcribe.region", { n: take.number })}>
        <p className="hint">{t("speaking.transcribe.disabled")}</p>
        <OperatorHint setting="SPEAKING_TRANSCRIPTION_PROVIDER=disabled" />
        <p className="hint">{t(local ? "speaking.transcribe.keptInTab" : "speaking.transcribe.goneFromTab")}</p>
      </div>
    );
  const unreachable = !!lastFailed && lastFailed.failure_code !== "invalid_output" && !machine && !confirmed;
  return (
    <div className="speaking-transcribe" role="group" aria-label={t("speaking.transcribe.region", { n: take.number })}>
      {machine && !confirmed ? <p className="hint">{t("speaking.transcribe.have", { transcriber: machine.transcriber })}</p> : null}
      {lastFailed ? (
        <div className="banner error" role="status">
          {t("speaking.transcribe.lastFailed", { reason: t(transcriptionFailureKey(lastFailed.transcriber, lastFailed.failure_code)) })}
        </div>
      ) : null}
      {unreachable ? (
        <div className="banner info transcribe-unavailable" role="status">
          <p>{t(lastFailed.transcriber.startsWith("local:") ? "speaking.transcribe.unavailableLocal" : "speaking.transcribe.unavailable")}</p>
          <p>{t(local ? "speaking.transcribe.keptInTab" : "speaking.transcribe.goneFromTab")}</p>
          <p>{t("speaking.transcribe.typeMeanwhile")}</p>
        </div>
      ) : null}
      {unknown ? (
        <div className="banner info" role="status">
          {t("speaking.transcribe.outcomeUnknown")}
        </div>
      ) : null}
      {anyInProgress ? (
        <div className="banner info" role="status">
          {t("speaking.transcribe.inProgress")}{" "}
          <button type="button" className="ghost" onClick={onChanged}>
            {t("speaking.checkAgain")}
          </button>
        </div>
      ) : !local ? (
        // After a reload or a restore the audio is gone: say how to send it
        // again, unless a transcript is already there to check or confirmed.
        confirmed || machine ? null : <p className="hint">{t("speaking.transcribe.needsAudio")}</p>
      ) : state.status === "confirming" ? (
        <div className="banner info" role="alertdialog" aria-label={t("speaking.transcribe.confirmRegion")}>
          <p>
            {t("speaking.transcribe.confirmText", {
              n: take.number,
              duration: formatDuration(take.duration_ms ?? local.durationMs),
              size: formatBytes(local.blob.size),
              type: take.audio_mime ?? local.mime,
              provider: provider.name ?? "",
            })}
          </p>
          <p className="hint">{t("speaking.transcribe.confirmPrivacy")}</p>
          <div className="actions">
            <button type="button" className="primary" onClick={() => send(randomOperationId(), unknown)}>
              {unknown ? t("speaking.transcribe.sendAgain") : t("speaking.transcribe.send")}
            </button>
            <button type="button" className="ghost" onClick={() => setState({ status: "idle" })}>
              {t("speaking.transcribe.cancel")}
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className={machine ? "ghost" : "primary"} disabled={state.status === "sending"} onClick={() => setState({ status: "confirming" })}>
          {state.status === "sending" ? t("speaking.transcribe.sending") : unknown ? t("speaking.transcribe.retryUnknown") : t("speaking.transcribe.open", { n: take.number })}
        </button>
      )}
      {state.status === "unknown" ? (
        <div className="banner info" role="alert">
          {t("speaking.transcribe.lost")} {t("speaking.transcribe.keptInTab")}{" "}
          <button type="button" className="ghost" onClick={() => check(state.key, state.confirm)}>
            {t("speaking.checkAgain")}
          </button>
          <button type="button" className="ghost" onClick={() => send(state.key, state.confirm)}>
            {t("speaking.sendSame")}
          </button>
        </div>
      ) : state.status === "error" ? (
        <div className="banner error" role="alert">
          {state.message}
        </div>
      ) : null}
    </div>
  );
}

function TranscriptEditor({
  view,
  take,
  latest,
  machine,
  onSaved,
}: {
  view: SpeakingExerciseView;
  take: SpeakingTake;
  latest: SpeakingTranscript | null;
  machine: { id: number; text: string | null } | null;
  onSaved: (version: number) => void;
}) {
  const { t, tp } = useI18n();
  const fromMachine = !latest && machine?.text ? machine : null;
  const next = (latest?.version ?? 0) + 1;
  // The unconfirmed text of version `next` is kept on this device (keptText.ts).
  const kept = versionKeys(`speaking:${take.id}`, next);
  const { text, setText, restored, saved } = useKeptText(kept.key, latest?.text ?? fromMachine?.text ?? "", {
    earlier: kept.earlier,
    saved: view.transcripts.filter((s) => s.take_id === take.id).map((s) => s.text),
  });
  // `unknown`: no answer arrived, so this version may or may not be saved
  // until it is checked.
  const [state, setState] = useState<{ status: "idle" | "saving" | "checking" } | { status: "error"; message: string; unknown?: boolean }>({ status: "idle" });
  // savedVersion reads the take again: the server keeps the text trimmed, with
  // CRLF as LF. A version at least `next` holding exactly this text means an
  // earlier confirmation was saved even though its answer never arrived.
  const savedVersion = async (): Promise<number | null> => {
    const fresh = await api.getSpeakingExercise(view.exercise.id);
    const mine = fresh.transcripts.filter((s) => s.take_id === take.id);
    const top = mine[mine.length - 1];
    return top && top.version >= next && top.text === text.replace(/\r\n/g, "\n").trim() ? top.version : null;
  };
  const check = async () => {
    setState({ status: "checking" });
    try {
      const found = await savedVersion();
      if (found !== null) {
        saved();
        onSaved(found);
      } else setState({ status: "error", message: t("speaking.editor.notSaved", { version: next }) });
    } catch (e) {
      setState({ status: "error", message: t("speaking.editor.checkFailed", { message: describeFailure(t, e) }), unknown: true });
    }
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setState({ status: "saving" });
    try {
      await api.confirmSpeakingTranscript(take.id, text, fromMachine ? fromMachine.id : null);
      saved();
      onSaved(next);
    } catch (e) {
      const unchanged = e instanceof ApiError && (e.body as { code?: string } | undefined)?.code === "unchanged";
      if (unchanged) {
        // Confirming again after a lost answer: the page may be behind a save
        // that did happen. Show that version instead of "nothing was saved".
        const found = await savedVersion().catch(() => null);
        if (found !== null) {
          saved();
          onSaved(found);
          return;
        }
      }
      setState(
        unchanged
          ? { status: "error", message: t("speaking.editor.unchanged") }
          : e instanceof NetworkError
            ? { status: "error", message: t("speaking.editor.unknown"), unknown: true }
            : { status: "error", message: t("speaking.editor.failed", { message: describeFailure(t, e) }) },
      );
    }
  };
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const fieldId = `speaking-editor-${take.id}`;
  return (
    <form className="listening-add" aria-label={t("speaking.editor.region", { n: take.number })} onSubmit={submit}>
      <h4>{latest ? t("speaking.editor.correctHeading", { version: next }) : t("speaking.editor.firstHeading")}</h4>
      <p className="hint">
        {latest ? t("speaking.editor.correctHint", { version: latest.version }) : fromMachine ? t("speaking.editor.machineHint") : t("speaking.editor.typedHint")}
      </p>
      {!latest && !fromMachine && view.example_transcript ? (
        <div className="actions">
          <button type="button" className="ghost" onClick={() => setText(view.example_transcript ?? "")}>
            {t("speaking.editor.useExample")}
          </button>
        </div>
      ) : null}
      <label htmlFor={fieldId}>{t("speaking.editor.label", { n: take.number, version: next })}</label>
      <textarea ref={fieldRef} id={fieldId} lang="fr" rows={6} value={text} required maxLength={view.limits.max_transcript_chars} onChange={(e) => setText(e.target.value)} />
      <AccentBar fieldRef={fieldRef} value={text} onChange={setText} />
      {restored ? <p className="hint kept-restored">{t("app.kept.restored")}</p> : null}
      <p className="hint" role="status">
        {tp("speaking.editor.count", countWords(text))}
      </p>
      {state.status === "error" ? (
        <div className="banner error" role="alert">
          {state.message}
          {state.unknown ? (
            <>
              {" "}
              <button type="button" className="ghost" onClick={() => void check()}>
                {t("speaking.editor.check")}
              </button>
            </>
          ) : null}
        </div>
      ) : null}
      <div className="actions">
        <button type="submit" className="primary" disabled={state.status === "saving" || state.status === "checking" || !text.trim()}>
          {state.status === "checking" ? t("speaking.editor.checking") : t("speaking.editor.confirm", { version: next })}
        </button>
      </div>
    </form>
  );
}

function FeedbackSection({
  view,
  take,
  transcript,
  onChanged,
  onHighlight,
  onOpenRecord,
  onRetry,
}: {
  view: SpeakingExerciseView;
  take: SpeakingTake;
  transcript: SpeakingTranscript;
  onChanged: () => void;
  onHighlight: (quote: string | null) => void;
  onOpenRecord?: (entryId: number) => void;
  onRetry?: (points: RetryPoints) => void;
}) {
  const { t } = useI18n();
  const [state, setState] = useState<RequestState>({ status: "idle" });
  const reports = view.feedback.filter((f) => f.transcript_id === transcript.id);
  const sameTake = view.transcripts.filter((s) => s.take_id === take.id && s.id !== transcript.id).map((s) => s.id);
  const elsewhere = [...new Set(view.feedback.filter((f) => sameTake.includes(f.transcript_id) && f.status === "completed").map((f) => view.transcripts.find((s) => s.id === f.transcript_id)?.version))]
    .filter((n): n is number => n !== undefined)
    .sort((a, b) => a - b);
  const latestRequest = view.feedback_requests.find((r) => r.transcript_id === transcript.id);
  const anyInProgress = view.feedback_requests.some((r) => r.state === "in_progress");
  const unknown = latestRequest?.state === "unknown";
  const check = async (key: string, confirm: boolean) => {
    try {
      await api.getSpeakingFeedbackRequest(key);
      setState({ status: "idle" });
      onChanged();
    } catch {
      setState({ status: "unknown", key, confirm });
    }
  };
  const send = async (key: string, confirm: boolean) => {
    setState({ status: "sending" });
    try {
      await api.requestSpeakingFeedback(transcript.id, key, confirm);
      setState({ status: "idle" });
      onChanged();
    } catch (e) {
      if (e instanceof ApiError && (e.status === 502 || e.status === 504 || e.status === 409)) {
        setState({ status: "idle" });
        onChanged();
        return;
      }
      if (e instanceof NetworkError || (e instanceof ApiError && e.status >= 500 && e.status !== 503)) {
        await check(key, confirm);
        return;
      }
      setState({ status: "error", message: t("speaking.feedback.failed", { message: describeFailure(t, e) }) });
    }
  };
  const lastFailed = reports[0]?.status === "failed" && !unknown ? reports[0] : null;
  const completed = reports.find((f) => f.status === "completed") ?? null;
  return (
    <section className="library-section" aria-label={t("speaking.feedback.region", { n: take.number, version: transcript.version })}>
      <h4>{t("speaking.feedback.heading", { n: take.number, version: transcript.version })}</h4>
      {elsewhere.length > 0 ? <p className="hint">{t("speaking.feedback.elsewhere", { versions: elsewhere.map((n) => `v${n}`).join(", ") })}</p> : null}
      {!view.providers.feedback.enabled ? (
        <>
          <p className="hint">{t("speaking.feedback.disabled")}</p>
          <OperatorHint setting="SPEAKING_PROVIDER=disabled" />
          {completed ? null : <SelfReview key={transcript.id} view={view} take={take} transcript={transcript} />}
        </>
      ) : anyInProgress ? (
        <div className="banner info" role="status">
          {t("speaking.feedback.inProgress")}{" "}
          <button type="button" className="ghost" onClick={onChanged}>
            {t("speaking.checkAgain")}
          </button>
        </div>
      ) : (
        <>
          <p className="hint">{t("speaking.feedback.hint", { version: transcript.version, generator: view.providers.feedback.name ?? "" })}</p>
          {unknown ? (
            <div className="banner info" role="status">
              {t("speaking.feedback.outcomeUnknown")}
            </div>
          ) : null}
          {lastFailed ? (
            <div className="banner error" role="status">
              {t("speaking.feedback.lastFailed", { reason: t(failureKey[lastFailed.failure_code ?? "provider_unavailable"]) })}
            </div>
          ) : null}
          <button type="button" className={unknown ? "ghost" : "primary"} disabled={state.status === "sending"} onClick={() => send(randomOperationId(), unknown)}>
            {state.status === "sending"
              ? t("speaking.feedback.sending")
              : unknown
                ? t("speaking.feedback.retryUnknown")
                : t("speaking.feedback.button", { version: transcript.version })}
          </button>
        </>
      )}
      {state.status === "unknown" ? (
        <div className="banner info" role="alert">
          {t("speaking.feedback.lost")}{" "}
          <button type="button" className="ghost" onClick={() => check(state.key, state.confirm)}>
            {t("speaking.checkAgain")}
          </button>
          <button type="button" className="ghost" onClick={() => send(state.key, state.confirm)}>
            {t("speaking.sendSame")}
          </button>
        </div>
      ) : state.status === "error" ? (
        <div className="banner error" role="alert">
          {state.message}
        </div>
      ) : null}
      {completed ? <Report view={view} take={take} transcript={transcript} report={completed} onHighlight={onHighlight} onOpenRecord={onOpenRecord} onRetry={onRetry} /> : null}
    </section>
  );
}

// SelfReview is the next step when feedback is off: the prompt's requirements
// (the wording this exercise keeps) as a checklist next to the transcript, and
// the take's length against the target. The ticks stay in this component: they
// are never saved, sent or scored.
function SelfReview({ view, take, transcript }: { view: SpeakingExerciseView; take: SpeakingTake; transcript: SpeakingTranscript }) {
  const { t } = useI18n();
  const reqs = view.exercise.requirements;
  const [ticked, setTicked] = useState<boolean[]>(() => reqs.map(() => false));
  return (
    <div className="speaking-self-review" role="group" aria-label={t("speaking.selfReview.region", { n: take.number, version: transcript.version })}>
      <p>{t("speaking.selfReview.heading", { n: take.number, version: transcript.version })}</p>
      <p className="hint">{t("speaking.selfReview.hint")}</p>
      <ul className="speaking-self-review-list">
        {reqs.map((r, i) => (
          <li key={i}>
            <label>
              <input type="checkbox" checked={ticked[i] ?? false} onChange={(e) => setTicked((x) => x.map((v, j) => (j === i ? e.target.checked : v)))} />{" "}
              <span lang="fr" className="french">
                {r}
              </span>
            </label>
          </li>
        ))}
      </ul>
      {take.duration_ms ? (
        <p className="hint">
          {t("speaking.selfReview.length", { duration: formatDuration(take.duration_ms), min: view.exercise.seconds_min, max: view.exercise.seconds_max })}
        </p>
      ) : null}
      <p className="hint">{t("speaking.selfReview.next", { n: view.takes.length + 1 })}</p>
    </div>
  );
}

function Report({
  view,
  take,
  transcript,
  report,
  onHighlight,
  onOpenRecord,
  onRetry,
}: {
  view: SpeakingExerciseView;
  take: SpeakingTake;
  transcript: SpeakingTranscript;
  report: SpeakingFeedback;
  onHighlight: (quote: string | null) => void;
  onOpenRecord?: (entryId: number) => void;
  onRetry?: (points: RetryPoints) => void;
}) {
  const { t, tn } = useI18n();
  const c = report.content!;
  const all = c.improvements.map((k, i) => ({ k, i }));
  const grounded = all.filter(({ k }) => shownAsGrounded(transcript.text, k));
  const missing = all.filter(({ k }) => !shownAsGrounded(transcript.text, k));
  return (
    <div className="writing-report" role="group" aria-label={t("speaking.report.region", { n: take.number, version: transcript.version })}>
      <p className="hint">
        {tn("speaking.report.about", { n: <strong>{take.number}</strong>, version: <strong>{transcript.version}</strong>, generator: <code>{report.generator}</code> })}
      </p>
      <p className="hint">{t("speaking.report.textOnly")}</p>
      <p>
        <span className="label">{t("speaking.report.task")}</span> <span className="tag">{t(ratingKey[c.task_fulfilment.rating])}</span>{" "}
        <StoredText primary={c.task_fulfilment.comment_en} variants={{ en: c.task_fulfilment.comment_en, zh: c.task_fulfilment.comment_zh }} kind="explanation" />
      </p>
      <p>
        <span className="label">{t("speaking.report.clarity")}</span>{" "}
        <StoredText primary={c.clarity.comment_en} variants={{ en: c.clarity.comment_en, zh: c.clarity.comment_zh }} kind="explanation" />
      </p>
      {c.improvements.length === 0 ? <p className="hint">{t("speaking.report.none")}</p> : null}
      <ol className="listening-items">
        {grounded.map(({ k, i }) => (
          <ImprovementItem key={i} view={view} take={take} transcript={transcript} report={report} k={k} index={i} onHighlight={onHighlight} onOpenRecord={onOpenRecord} />
        ))}
      </ol>
      {missing.length > 0 ? (
        <section className="library-section" aria-label={t("speaking.report.missingRegion")}>
          <h4>{t("speaking.report.missingHeading")}</h4>
          <p className="hint">{t("speaking.report.missingHint")}</p>
          <ul className="listening-steps">
            {missing.map(({ k, i }) => (
              <li key={i}>
                <span lang="fr" className="french">
                  « {k.quote} »
                </span>{" "}
                — <StoredText primary={k.reason_en} variants={{ en: k.reason_en, zh: k.reason_zh }} kind="explanation" />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {onRetry && view.takes.length < view.limits.max_takes ? (
        <div className="actions">
          <button
            type="button"
            onClick={() => onRetry({ take: take.number, version: transcript.version, points: grounded.map(({ k }) => ({ quote: k.quote, category: k.category })) })}
          >
            {t("speaking.retry.button", { n: view.takes.length + 1 })}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function ImprovementItem({
  view,
  take,
  transcript,
  report,
  k,
  index,
  onHighlight,
  onOpenRecord,
}: {
  view: SpeakingExerciseView;
  take: SpeakingTake;
  transcript: SpeakingTranscript;
  report: SpeakingFeedback;
  k: SpeakingImprovement;
  index: number;
  onHighlight: (quote: string | null) => void;
  onOpenRecord?: (entryId: number) => void;
}) {
  const { t } = useI18n();
  const [showSuggestion, setShowSuggestion] = useState(false);
  const [saving, setSaving] = useState(false);
  return (
    <li className="listening-item" value={index + 1} role="group" aria-label={t("speaking.improvement.region", { n: index + 1 })}>
      <p>
        <span lang="fr" className="french">
          « {k.quote} »
        </span>{" "}
        <span className="tag">{t(`writing.category.${k.category}` as MessageKey)}</span>{" "}
        {k.grounding === "located" ? (
          <button type="button" className="ghost" onClick={() => onHighlight(k.quote)}>
            {t("speaking.improvement.show", { version: transcript.version })}
          </button>
        ) : (
          <span className="hint">{t("speaking.improvement.ambiguous")}</span>
        )}
      </p>
      <p>
        <span className="label">{t("speaking.improvement.hint")}</span>{" "}
        <StoredText primary={k.hint_en} variants={{ en: k.hint_en, zh: k.hint_zh }} kind="explanation" />
      </p>
      {showSuggestion ? (
        <>
          <p>
            <span className="label">{t("speaking.improvement.suggestion")}</span>{" "}
            <span lang="fr" className="french">
              {k.suggestion}
            </span>
          </p>
          <p>
            <span className="label">{t("speaking.improvement.reason")}</span>{" "}
            <StoredText primary={k.reason_en} variants={{ en: k.reason_en, zh: k.reason_zh }} kind="explanation" />
          </p>
        </>
      ) : null}
      <div className="actions">
        {!showSuggestion ? (
          <button type="button" onClick={() => setShowSuggestion(true)}>
            {t("speaking.improvement.reveal")}
          </button>
        ) : null}
        {!saving ? (
          <button type="button" className="ghost" onClick={() => setSaving(true)}>
            {t("speaking.capture.open")}
          </button>
        ) : null}
      </div>
      {saving ? (
        <CaptureMistake view={view} take={take} transcript={transcript} report={report} k={k} index={index} onCancel={() => setSaving(false)} onOpenRecord={onOpenRecord} />
      ) : null}
    </li>
  );
}

// mistakeContext links the record back to the exercise, the take and the exact
// transcript version the feedback was about.
export function mistakeContext(view: SpeakingExerciseView, take: SpeakingTake, transcript: SpeakingTranscript, report: SpeakingFeedback, k: SpeakingImprovement): string {
  return [
    `Speaking exercise #${view.exercise.id}: ${view.exercise.title} (authored prompt ${view.exercise.prompt_id})`,
    `Take ${take.number}, transcript version ${transcript.version} (${transcript.origin}), feedback #${report.id} (${report.generator})`,
    `Category: ${k.category}`,
    `Hint: ${k.hint_en}`,
    `Suggested wording: ${k.suggestion}`,
    "Practice feedback on a confirmed transcript: not an exam score and not a pronunciation judgment.",
  ].join("\n");
}

// mistakeInput is the record itself: what the learner said, how they would
// say it now, and the stored explanation (both languages, as stored).
export function mistakeInput(k: SpeakingImprovement, better: string): string {
  return [`« ${k.quote} » → « ${better.trim()} »`, k.reason_en, k.reason_zh].join("\n");
}

type CaptureState = { status: "editing" | "saving" } | { status: "saved"; entryId: number; created: boolean; duplicate?: boolean } | { status: "unknown" } | { status: "error"; message: string };

function CaptureMistake({
  view,
  take,
  transcript,
  report,
  k,
  index,
  onCancel,
  onOpenRecord,
}: {
  view: SpeakingExerciseView;
  take: SpeakingTake;
  transcript: SpeakingTranscript;
  report: SpeakingFeedback;
  k: SpeakingImprovement;
  index: number;
  onCancel: () => void;
  onOpenRecord?: (entryId: number) => void;
}) {
  const { t } = useI18n();
  const [better, setBetter] = useState("");
  const fieldRef = useRef<HTMLInputElement>(null); // before the early return below
  const [captureId] = useState(() => `speaking-${view.exercise.id}-${transcript.id}-${report.id}-${index + 1}-${randomOperationId()}`);
  const [state, setState] = useState<CaptureState>({ status: "editing" });
  const context = mistakeContext(view, take, transcript, report, k);
  const input = mistakeInput(k, better);
  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!better.trim()) return;
    setState({ status: "saving" });
    try {
      const r = await api.importCapture(
        JSON.stringify({ schema_version: "learning_capture_v1", capture_id: captureId, source: "manual", original_input: input, original_context: context, source_ref: sourceRef("speaking_improvement", report.id, index) }),
      );
      setState({ status: "saved", entryId: r.entry_id, created: r.created });
    } catch (e) {
      const dup = alreadySaved(e);
      if (dup !== null) setState({ status: "saved", entryId: dup, created: false, duplicate: true });
      else setState(e instanceof NetworkError ? { status: "unknown" } : { status: "error", message: describeFailure(t, e) });
    }
  };
  if (state.status === "saved")
    return (
      <div className="banner success" role="status">
        {t(state.duplicate ? "notebook.save.duplicate" : state.created ? "speaking.capture.saved" : "speaking.capture.replayed", { id: state.entryId })}{" "}
        {onOpenRecord ? (
          <button type="button" className="ghost" onClick={() => onOpenRecord(state.entryId)}>
            {t("speaking.capture.openRecord", { id: state.entryId })}
          </button>
        ) : null}
      </div>
    );
  const fieldId = `speaking-capture-${report.id}-${index}`;
  return (
    <form className="listening-save" aria-label={t("speaking.capture.region", { n: index + 1 })} onSubmit={send}>
      <p>
        <span className="label">{t("speaking.capture.original")}</span>{" "}
        <span lang="fr" className="french">
          « {k.quote} »
        </span>
      </p>
      <label htmlFor={fieldId}>{t("speaking.capture.better")}</label>
      <input ref={fieldRef} id={fieldId} type="text" lang="fr" value={better} required onChange={(e) => setBetter(e.target.value)} disabled={state.status === "saving"} />
      <AccentBar fieldRef={fieldRef} value={better} onChange={setBetter} disabled={state.status === "saving"} />
      <p className="label">{t("speaking.capture.attached")}</p>
      <pre className="listening-context" lang="fr">
        {context}
      </pre>
      <p className="hint">{t("speaking.capture.hint")}</p>
      <p className="hint">{t("notebook.save.linked")}</p>
      {state.status === "unknown" ? (
        <div className="banner info" role="alert">
          {t("speaking.capture.unknown")}
        </div>
      ) : state.status === "error" ? (
        <div className="banner error" role="alert">
          {t("speaking.capture.failed", { message: state.message })}
        </div>
      ) : null}
      <div className="actions">
        <button type="submit" className="primary" disabled={state.status === "saving" || !better.trim()}>
          {state.status === "unknown" ? t("speaking.capture.retrySame") : t("speaking.capture.confirm")}
        </button>
        <button type="button" className="ghost" onClick={onCancel} disabled={state.status === "saving"}>
          {t("speaking.capture.cancel")}
        </button>
      </div>
    </form>
  );
}

// CompareEvidence sets the two transcripts side by side on what is recorded
// about them: the take's recorded length (measured by the browser), the word
// count, and the latest completed feedback on that exact version (its task
// rating and how many points it raised). Nothing is computed into a score.
function CompareEvidence({
  view,
  older,
  newer,
  label,
}: {
  view: SpeakingExerciseView;
  older: SpeakingTranscript;
  newer: SpeakingTranscript;
  label: (s: SpeakingTranscript) => string;
}) {
  const { t, tp } = useI18n();
  if (older.id === newer.id) return null;
  const row = (s: SpeakingTranscript) => {
    const take = view.takes.find((k) => k.id === s.take_id);
    const fb = view.feedback.find((f) => f.transcript_id === s.id && f.status === "completed" && f.content);
    return {
      length: take?.duration_ms ? formatDuration(take.duration_ms) : t("speaking.compare.noAudio"),
      words: tp("speaking.compare.words", s.word_count),
      rating: fb?.content ? t(ratingKey[fb.content.task_fulfilment.rating]) : t("speaking.compare.noFeedback"),
      points: fb?.content ? tp("speaking.compare.points", fb.content.improvements.length) : "—",
    };
  };
  const [a, b] = [row(older), row(newer)];
  return (
    <table className="speaking-compare-evidence">
      <caption className="hint">{t("speaking.compare.evidenceCaption")}</caption>
      <thead>
        <tr>
          <th scope="col">{t("speaking.compare.evidenceWhat")}</th>
          <th scope="col">{label(older)}</th>
          <th scope="col">{label(newer)}</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <th scope="row">{t("speaking.compare.length")}</th>
          <td>{a.length}</td>
          <td>{b.length}</td>
        </tr>
        <tr>
          <th scope="row">{t("speaking.compare.wordCount")}</th>
          <td>{a.words}</td>
          <td>{b.words}</td>
        </tr>
        <tr>
          <th scope="row">{t("speaking.report.task")}</th>
          <td>{a.rating}</td>
          <td>{b.rating}</td>
        </tr>
        <tr>
          <th scope="row">{t("speaking.compare.pointsRaised")}</th>
          <td>{a.points}</td>
          <td>{b.points}</td>
        </tr>
      </tbody>
    </table>
  );
}

// followThrough looks each point of the earlier version's feedback up in the
// later transcript: the suggested wording appears ("used"), the quoted words
// are still there ("still"), or neither ("gone"). A text check only, with
// apostrophes and spacing normalised; it never judges correctness.
export function followThrough(points: SpeakingImprovement[], later: string): ("used" | "still" | "gone")[] {
  const norm = (x: string) => x.replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
  const text = norm(later);
  return points.map((k) => (k.suggestion && text.includes(norm(k.suggestion)) ? "used" : text.includes(norm(k.quote)) ? "still" : "gone"));
}

function FeedbackFollowThrough({
  view,
  older,
  newer,
  label,
}: {
  view: SpeakingExerciseView;
  older: SpeakingTranscript;
  newer: SpeakingTranscript;
  label: (s: SpeakingTranscript) => string;
}) {
  const { t } = useI18n();
  if (older.id === newer.id) return null;
  // The report that counts for the earlier version: its newest completed one.
  const report = view.feedback.find((f) => f.transcript_id === older.id && f.status === "completed" && f.content);
  const a = label(older);
  const b = label(newer);
  if (!report?.content) return <p className="hint">{t("speaking.compare.followNone", { a })}</p>;
  const points = report.content.improvements;
  const found = followThrough(points, newer.text);
  return (
    <section className="speaking-follow" aria-label={t("speaking.compare.followHeading", { a, b })}>
      <h4>{t("speaking.compare.followHeading", { a, b })}</h4>
      <p className="hint">{t("speaking.compare.followHint", { b })}</p>
      {points.length === 0 ? (
        <p className="hint">{t("speaking.compare.followEmpty")}</p>
      ) : (
        <ul className="listening-list">
          {points.map((k, i) => (
            <li key={i} data-follow={found[i]}>
              <span lang="fr" className="french">
                « {k.quote} »
              </span>
              {k.suggestion ? (
                <>
                  {" → "}
                  <span lang="fr" className="french">
                    « {k.suggestion} »
                  </span>
                </>
              ) : null}{" "}
              <span className="tag">{t(`writing.category.${k.category}` as MessageKey)}</span>
              <p>{t(found[i] === "used" ? "speaking.compare.follow.used" : found[i] === "still" ? "speaking.compare.follow.still" : "speaking.compare.follow.gone")}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// EditedSpans shows what the learner changed in the machine transcript. It is
// a text comparison only: a difference may come from the transcriber, so it
// is never presented as a pronunciation judgment or a score.
function EditedSpans({ machine, mine, version }: { machine: string; mine: string; version: number }) {
  const { t } = useI18n();
  const parts = useMemo(() => diffWords(machine, mine), [machine, mine]);
  const edits = parts.filter((p) => p.op !== "same").length;
  return (
    <div className="speaking-edits" role="group" aria-label={t("speaking.edits.region", { version })}>
      <p className="hint">{edits === 0 ? t("speaking.edits.none", { version }) : t("speaking.edits.hint", { version })}</p>
      {edits > 0 ? (
        <pre className="writing-draft writing-diff" lang="fr" aria-label={t("speaking.edits.diff", { version })}>
          {parts.map((p, i) =>
            p.op === "same" ? (
              <span key={i}>{p.text}</span>
            ) : p.op === "del" ? (
              <del key={i}>
                <span className="visually-hidden">{t("speaking.edits.machine")} </span>
                {p.text}
              </del>
            ) : (
              <ins key={i}>
                <span className="visually-hidden">{t("speaking.edits.yours")} </span>
                {p.text}
              </ins>
            ),
          )}
        </pre>
      ) : null}
    </div>
  );
}

function ComparePanel({ view }: { view: SpeakingExerciseView }) {
  const { t } = useI18n();
  const number = (s: SpeakingTranscript) => view.takes.find((k) => k.id === s.take_id)?.number ?? 0;
  const all = view.transcripts;
  const latestOf = (takeId: number) => [...all].reverse().find((s) => s.take_id === takeId);
  const firstTake = view.takes[0];
  const lastTake = view.takes[view.takes.length - 1];
  const defaultA = (firstTake && latestOf(firstTake.id)) ?? all[0];
  const defaultB = (lastTake && latestOf(lastTake.id) !== defaultA ? latestOf(lastTake.id) : all[all.length - 1]) ?? all[all.length - 1];
  const [a, setA] = useState<number | null>(null);
  const [b, setB] = useState<number | null>(null);
  const first = all.find((s) => s.id === a) ?? defaultA;
  const second = all.find((s) => s.id === b) ?? defaultB;
  // Always from the earlier transcript (take, then version) to the later one.
  const order = (s: SpeakingTranscript) => number(s) * 1000 + s.version;
  const [older, newer] = first && second && order(first) > order(second) ? [second, first] : [first, second];
  const parts = useMemo(() => (older && newer ? diffWords(older.text, newer.text) : []), [older, newer]);
  if (all.length < 2 || !older || !newer) return null;
  const label = (s: SpeakingTranscript) => t("speaking.compare.option", { n: number(s), version: s.version });
  return (
    <section className="panel" aria-label={t("speaking.compare.region")}>
      <h3>{t("speaking.compare.heading", { a: label(older), b: label(newer) })}</h3>
      <p className="hint">{t("speaking.compare.hint")}</p>
      <p className="hint" data-compare="same-prompt">
        {t("speaking.compare.samePrompt", { revision: revisionOf(view.exercise.content_fingerprint), count: view.exercise.requirements.length })}
      </p>
      <label htmlFor="speaking-compare-a">{t("speaking.compare.first")}</label>{" "}
      <select id="speaking-compare-a" value={first?.id} onChange={(e) => setA(Number(e.target.value))}>
        {all.map((s) => (
          <option key={s.id} value={s.id}>
            {label(s)}
          </option>
        ))}
      </select>{" "}
      <label htmlFor="speaking-compare-b">{t("speaking.compare.second")}</label>{" "}
      <select id="speaking-compare-b" value={second?.id} onChange={(e) => setB(Number(e.target.value))}>
        {all.map((s) => (
          <option key={s.id} value={s.id}>
            {label(s)}
          </option>
        ))}
      </select>
      <CompareEvidence view={view} older={older} newer={newer} label={label} />
      <FeedbackFollowThrough view={view} older={older} newer={newer} label={label} />
      <p className="hint">{t("speaking.compare.legend")}</p>
      {older.id === newer.id ? (
        <p className="hint">{t("speaking.compare.same")}</p>
      ) : (
        <pre className="writing-draft writing-diff" lang="fr" aria-label={t("speaking.compare.diff")}>
          {parts.map((p, i) => (p.op === "same" ? <span key={i}>{p.text}</span> : p.op === "del" ? <del key={i}>{p.text}</del> : <ins key={i}>{p.text}</ins>))}
        </pre>
      )}
    </section>
  );
}
