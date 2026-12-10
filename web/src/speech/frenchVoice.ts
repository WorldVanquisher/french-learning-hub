// Reading French text aloud with the browser's own speech synthesis.
//
// Only a voice that is French AND that the browser reports as local
// (`localService === true`) is ever given text: a remote voice sends the text to
// the browser vendor's service. There is no fallback to the default voice; with
// no qualifying voice, `speak` is not called at all. `localService` is the
// browser's own claim and cannot be checked from the page.
//
// Playback starts only from a caller's explicit action, one utterance per
// sentence, and is cancelled when the speaker stops, unmounts, is hidden with
// its section, or the page is left. No audio is recorded, produced as a file,
// stored or uploaded.
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

// False while the workbench keeps the section mounted but shows another one.
export const SectionShownContext = createContext(true);

export const NORMAL_RATE = 1;
export const SLOW_RATE = 0.7;

function speechEngine(): SpeechSynthesis | null {
  if (typeof window === "undefined" || !window.speechSynthesis || typeof window.SpeechSynthesisUtterance !== "function") return null;
  return window.speechSynthesis;
}

const tag = (v: SpeechSynthesisVoice) => v.lang.replace(/_/g, "-").toLowerCase();

function isLocalFrench(v: SpeechSynthesisVoice): boolean {
  return v.localService === true && /^fr(-|$)/.test(tag(v));
}

// The qualifying voices, fr-FR first, otherwise in the browser's order.
export function localFrenchVoices(voices: readonly SpeechSynthesisVoice[]): SpeechSynthesisVoice[] {
  const rank = (v: SpeechSynthesisVoice) => (/^fr-fr(-|$)/.test(tag(v)) ? 0 : 1);
  return voices.filter(isLocalFrench).sort((a, b) => rank(a) - rank(b));
}

// With two or more voices, the named speakers of a script take turns in order
// of appearance; a line without a speaker, or a single voice, uses the first.
export function voiceForLine(voices: SpeechSynthesisVoice[], speakers: ReadonlyArray<string | undefined>, line: number): SpeechSynthesisVoice {
  const name = speakers[line];
  if (voices.length < 2 || !name) return voices[0];
  const names = [...new Set(speakers.filter((s): s is string => !!s))];
  return voices[names.indexOf(name) % voices.length];
}

export interface FrenchVoices {
  // False: the browser has no speech synthesis at all.
  supported: boolean;
  voices: SpeechSynthesisVoice[];
}

const readVoices = (): FrenchVoices => {
  const engine = speechEngine();
  return { supported: engine !== null, voices: engine ? localFrenchVoices(engine.getVoices()) : [] };
};

// Browsers deliver the voice list late (`voiceschanged`).
export function useFrenchVoices(): FrenchVoices {
  const [state, setState] = useState(readVoices);
  useEffect(() => {
    const engine = speechEngine();
    if (!engine) return;
    const update = () => setState(readVoices());
    update();
    engine.addEventListener?.("voiceschanged", update);
    return () => engine.removeEventListener?.("voiceschanged", update);
  }, []);
  return state;
}

export interface SpokenLine {
  text: string;
  voice: SpeechSynthesisVoice;
}

export interface Speaker {
  // The key of what this speaker is playing, or null.
  playing: string | null;
  // The browser's error code of the last failed playback, or null.
  error: string | null;
  play: (key: string, lines: SpokenLine[], rate: number) => void;
  stop: () => void;
}

// The browser has one queue per page, so one speaker owns it at a time. Taking
// it over marks the previous owner idle.
let releaseOwner: (() => void) | null = null;

export function useSpeaker(): Speaker {
  const [playing, setPlaying] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The utterances of this speaker's own queue, while it plays. Keeping them
  // referenced also keeps their end events alive in browsers that would
  // otherwise collect them.
  const queue = useRef<SpeechSynthesisUtterance[] | null>(null);
  const release = useCallback(() => {
    queue.current = null;
    setPlaying(null);
  }, []);

  const stop = useCallback(() => {
    releaseOwner?.();
    releaseOwner = null;
    release();
    speechEngine()?.cancel();
  }, [release]);

  // Cancels only a queue this speaker still owns.
  const abandon = useCallback(() => {
    if (queue.current) stop();
  }, [stop]);

  const play = useCallback(
    (key: string, lines: SpokenLine[], rate: number) => {
      const engine = speechEngine();
      if (!engine || lines.length === 0 || !lines.every((l) => isLocalFrench(l.voice))) return;
      stop();
      setError(null);
      const mine: SpeechSynthesisUtterance[] = [];
      const fail = (code: string) => {
        stop();
        setError(code);
      };
      queue.current = mine;
      releaseOwner = release;
      setPlaying(key);
      try {
        lines.forEach((line, i) => {
          const u = new window.SpeechSynthesisUtterance(line.text);
          u.voice = line.voice;
          u.lang = line.voice.lang;
          u.rate = rate;
          // A dropped queue still reports; only the current one counts.
          u.onerror = (e) => {
            if (queue.current !== mine) return;
            if (e.error === "canceled" || e.error === "interrupted") release();
            else fail(e.error);
          };
          if (i === lines.length - 1)
            u.onend = () => {
              if (queue.current === mine) release();
            };
          mine.push(u);
          engine.speak(u);
        });
      } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
      }
    },
    [release, stop],
  );

  const shown = useContext(SectionShownContext);
  useEffect(() => {
    if (!shown) abandon();
  }, [shown, abandon]);
  useEffect(() => {
    window.addEventListener("pagehide", abandon);
    return () => {
      window.removeEventListener("pagehide", abandon);
      abandon();
    };
  }, [abandon]);

  return { playing, error, play, stop };
}
