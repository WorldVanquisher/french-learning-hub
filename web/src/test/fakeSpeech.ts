// A fake browser speech engine for the workbench tests (jsdom has none). It
// records what was queued and cancelled; the tests drive voiceschanged, end and
// error themselves. Nothing here makes a sound.
import { vi } from "vitest";

export interface FakeVoice {
  name: string;
  lang: string;
  localService: boolean;
  default: boolean;
  voiceURI: string;
}

export const voice = (name: string, lang: string, localService: boolean, isDefault = false): FakeVoice => ({
  name,
  lang,
  localService,
  default: isDefault,
  voiceURI: name,
});

export class FakeUtterance {
  voice: FakeVoice | null = null;
  lang = "";
  rate = 1;
  onend: (() => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  constructor(public text: string) {}
}

export class FakeSynth {
  spoken: FakeUtterance[] = [];
  speakCalls = 0;
  cancelCalls = 0;
  private listeners = new Set<() => void>();
  constructor(public voices: FakeVoice[]) {}
  getVoices() {
    return this.voices;
  }
  speak(u: FakeUtterance) {
    this.speakCalls++;
    this.spoken.push(u);
  }
  cancel() {
    this.cancelCalls++;
    this.spoken = [];
  }
  addEventListener(type: string, fn: () => void) {
    if (type === "voiceschanged") this.listeners.add(fn);
  }
  removeEventListener(type: string, fn: () => void) {
    if (type === "voiceschanged") this.listeners.delete(fn);
  }
  // The browser delivering its voice list late.
  deliver(voices: FakeVoice[]) {
    this.voices = voices;
    this.listeners.forEach((fn) => fn());
  }
}

export function installSpeech(voices: FakeVoice[]): FakeSynth {
  const synth = new FakeSynth(voices);
  vi.stubGlobal("speechSynthesis", synth);
  vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
  return synth;
}
