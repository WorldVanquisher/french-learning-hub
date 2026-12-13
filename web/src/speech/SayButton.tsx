// "Listen / Stop" for one corrected French sentence, with the browser's local
// French voice (see frenchVoice.ts for what qualifies and what is never sent).
// Render it only where the sentence is already on screen: the button's name
// contains the sentence. Only one sentence is read at a time across the page;
// unmounting (switching card, collapsing, leaving the page) stops it.
import { useContext, useEffect, useId, useSyncExternalStore } from "react";
import { useI18n } from "../i18n";
import { NORMAL_RATE, SectionShownContext, useFrenchVoices, useSpeaker } from "./frenchVoice";

// With no local French voice every button would repeat the same paragraph, so
// the explanation is shown once per page: by the first unavailable button that
// is on screen (in a section the workbench keeps mounted but hides, none
// counts). The others render nothing; when that one leaves, the next takes over.
let notified: string[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const snapshot = () => notified[0] ?? null;
function useExplainsOnce(wanted: boolean): boolean {
  const id = useId();
  const shown = useContext(SectionShownContext);
  useEffect(() => {
    if (!wanted || !shown) return;
    notified = [...notified, id];
    emit();
    return () => {
      notified = notified.filter((x) => x !== id);
      emit();
    };
  }, [id, wanted, shown]);
  return useSyncExternalStore(subscribe, snapshot, snapshot) === id;
}

// Keyed by the sentence: if the sentence changes while it is being read, the
// old reading stops (the button's name must always match what is read).
// `kind="word"` names the button as a word, not a sentence.
export function SayButton({ text, kind = "sentence" }: { text: string; kind?: "sentence" | "word" }) {
  return <Say key={text} text={text} kind={kind} />;
}

function Say({ text, kind }: { text: string; kind: "sentence" | "word" }) {
  const { t } = useI18n();
  const { supported, voices } = useFrenchVoices();
  const speaker = useSpeaker();
  const blank = !text.trim();
  const unavailable = !blank && voices.length === 0;
  const explains = useExplainsOnce(unavailable);
  if (blank) return null;
  if (unavailable) return explains ? <span className="hint" data-say-unavailable="">{t(supported ? "dictation.noVoice" : "dictation.unsupported")}</span> : null;
  const label = kind === "word" ? "Word" : "";
  const playing = speaker.playing !== null;
  return (
    <span className="say-sentence">
      <button
        type="button"
        className="ghost"
        aria-label={t(playing ? `dictation.say.stop${label}Label` : `dictation.say.listen${label}Label`, { text })}
        onClick={() => (playing ? speaker.stop() : speaker.play("say", [{ text, voice: voices[0] }], NORMAL_RATE))}
      >
        {t(playing ? "dictation.say.stop" : "dictation.say.listen")}
      </button>
      {speaker.error ? (
        <span role="alert" className="hint">
          {t("dictation.playFailed", { code: speaker.error })}
        </span>
      ) : null}
    </span>
  );
}
