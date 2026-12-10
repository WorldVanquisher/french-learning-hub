// The voice filter and the playback queue: only a French voice the browser
// reports as local is ever given text.
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installSpeech, voice } from "../test/fakeSpeech";
import { localFrenchVoices, useFrenchVoices, useSpeaker, voiceForLine } from "./frenchVoice";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const remoteFr = voice("Google français", "fr-FR", false, true);
const localEn = voice("Samantha", "en-US", true);
const localCa = voice("Amélie", "fr-CA", true);
const localFr = voice("Thomas", "fr_FR", true);
const as = (v: unknown[]) => v as unknown as SpeechSynthesisVoice[];

describe("localFrenchVoices", () => {
  it("keeps only local French voices (A1)", () => {
    expect(localFrenchVoices(as([remoteFr, localEn, localCa])).map((v) => v.name)).toEqual(["Amélie"]);
    expect(localFrenchVoices(as([remoteFr, localEn]))).toEqual([]);
  });
  it("puts fr-FR first and accepts the fr_FR spelling", () => {
    expect(localFrenchVoices(as([localCa, localFr])).map((v) => v.name)).toEqual(["Thomas", "Amélie"]);
    expect(localFrenchVoices(as([voice("a", "fr", true)]))).toHaveLength(1);
  });
  it("refuses other languages that merely start with the letters fr, and a voice that does not say it is local", () => {
    const unsaid = { name: "x", lang: "fr-FR" };
    expect(localFrenchVoices(as([voice("Frisian", "fry-NL", true), voice("n", "frr", true), unsaid]))).toEqual([]);
  });
});

describe("useFrenchVoices", () => {
  it("follows a voice list that arrives later", () => {
    const synth = installSpeech([]);
    const { result } = renderHook(() => useFrenchVoices());
    expect(result.current).toEqual({ supported: true, voices: [] });
    act(() => synth.deliver([remoteFr, localCa]));
    expect(result.current.voices.map((v) => v.name)).toEqual(["Amélie"]);
  });
  it("reports a browser without speech synthesis", () => {
    vi.stubGlobal("speechSynthesis", undefined);
    const { result } = renderHook(() => useFrenchVoices());
    expect(result.current).toEqual({ supported: false, voices: [] });
  });
});

describe("useSpeaker", () => {
  const line = (text: string, v: unknown) => ({ text, voice: v as SpeechSynthesisVoice });

  it("queues one utterance per line, in order, each naming its voice", () => {
    const synth = installSpeech([localCa]);
    const { result } = renderHook(() => useSpeaker());
    expect(synth.speakCalls).toBe(0);
    act(() => result.current.play("all", [line("Un.", localCa), line("Deux.", localCa)], 0.7));
    expect(synth.spoken.map((u) => [u.text, u.voice, u.lang, u.rate])).toEqual([
      ["Un.", localCa, "fr-CA", 0.7],
      ["Deux.", localCa, "fr-CA", 0.7],
    ]);
    expect(result.current.playing).toBe("all");
    act(() => synth.spoken[1].onend?.());
    expect(result.current.playing).toBeNull();
  });
  it("never speaks with a remote or foreign voice", () => {
    const synth = installSpeech([remoteFr, localEn]);
    const { result } = renderHook(() => useSpeaker());
    act(() => result.current.play("a", [line("Un.", remoteFr)], 1));
    act(() => result.current.play("b", [line("Un.", localEn)], 1));
    act(() => result.current.play("c", [line("Un.", localCa), line("Deux.", remoteFr)], 1));
    expect(synth.speakCalls).toBe(0);
  });
  it("cancels on stop and on unmount, and shows a playback error", () => {
    const synth = installSpeech([localCa]);
    const { result, unmount } = renderHook(() => useSpeaker());
    act(() => result.current.play("a", [line("Un.", localCa)], 1));
    let before = synth.cancelCalls;
    act(() => result.current.stop());
    expect(synth.cancelCalls).toBe(before + 1);
    expect(result.current.playing).toBeNull();
    act(() => result.current.play("a", [line("Un.", localCa), line("Deux.", localCa)], 1));
    before = synth.cancelCalls;
    act(() => synth.spoken[0].onerror?.({ error: "synthesis-failed" }));
    expect(result.current.error).toBe("synthesis-failed");
    expect(result.current.playing).toBeNull();
    expect(synth.cancelCalls).toBe(before + 1); // the rest of the queue is dropped
    act(() => result.current.play("a", [line("Un.", localCa)], 1));
    expect(result.current.error).toBeNull();
    before = synth.cancelCalls;
    unmount();
    expect(synth.cancelCalls).toBe(before + 1);
  });
  it("ignores the events of a queue it already dropped", () => {
    const synth = installSpeech([localCa]);
    const { result } = renderHook(() => useSpeaker());
    act(() => result.current.play("a", [line("Un.", localCa)], 1));
    const old = synth.spoken[0];
    act(() => result.current.play("b", [line("Deux.", localCa)], 1));
    act(() => old.onerror?.({ error: "interrupted" }));
    act(() => old.onend?.());
    expect(result.current.playing).toBe("b");
    expect(result.current.error).toBeNull();
  });
  it("one speaker taking over leaves the other idle, and the other's unmount does not stop it", () => {
    const synth = installSpeech([localCa]);
    const first = renderHook(() => useSpeaker());
    const second = renderHook(() => useSpeaker());
    act(() => first.result.current.play("a", [line("Un.", localCa)], 1));
    act(() => second.result.current.play("b", [line("Deux.", localCa)], 1));
    expect(first.result.current.playing).toBeNull();
    const before = synth.cancelCalls;
    first.unmount();
    expect(synth.cancelCalls).toBe(before);
    expect(second.result.current.playing).toBe("b");
  });
  it("cancels when the page is left", () => {
    const synth = installSpeech([localCa]);
    const { result } = renderHook(() => useSpeaker());
    act(() => result.current.play("a", [line("Un.", localCa)], 1));
    const before = synth.cancelCalls;
    act(() => void window.dispatchEvent(new Event("pagehide")));
    expect(synth.cancelCalls).toBe(before + 1);
  });
});

describe("voiceForLine", () => {
  const speakers = ["Mei", "Agent", "Mei", undefined];
  it("alternates two or more voices by speaker, and uses one voice otherwise", () => {
    const two = as([localFr, localCa]);
    expect(speakers.map((_, i) => voiceForLine(two, speakers, i).name)).toEqual(["Thomas", "Amélie", "Thomas", "Thomas"]);
    expect(speakers.map((_, i) => voiceForLine(as([localCa]), speakers, i).name)).toEqual(["Amélie", "Amélie", "Amélie", "Amélie"]);
  });
});
