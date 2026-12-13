// "Listen / Stop" for one corrected French sentence, with the browser's local
// French voice (see frenchVoice.ts for what qualifies and what is never sent).
// Render it only where the sentence is already on screen: the button's name
// contains the sentence. Only one sentence is read at a time across the page;
// unmounting (switching card, collapsing, leaving the page) stops it.
import { useI18n } from "../i18n";
import { NORMAL_RATE, useFrenchVoices, useSpeaker } from "./frenchVoice";

// Keyed by the sentence: if the sentence changes while it is being read, the
// old reading stops (the button's name must always match what is read).
export function SayButton({ text }: { text: string }) {
  return <Say key={text} text={text} />;
}

function Say({ text }: { text: string }) {
  const { t } = useI18n();
  const { supported, voices } = useFrenchVoices();
  const speaker = useSpeaker();
  if (!text.trim()) return null;
  if (voices.length === 0) return <span className="hint">{t(supported ? "dictation.noVoice" : "dictation.unsupported")}</span>;
  const playing = speaker.playing !== null;
  return (
    <span className="say-sentence">
      <button
        type="button"
        className="ghost"
        aria-label={t(playing ? "dictation.say.stopLabel" : "dictation.say.listenLabel", { text })}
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
