// Subtitle files and a pasted YouTube transcript panel become the transcript
// lines the server already accepts: "[mm:ss] text" or "[h:mm:ss] text".
import { describe, expect, it } from "vitest";
import { checkTranscript, convertSubtitles, mergeTimedLines } from "./subtitleFile";

const lines = (...l: string[]) => l.join("\n");

function converted(raw: string) {
  const r = convertSubtitles(raw);
  if (!r.ok) throw new Error(`not converted: ${JSON.stringify(r.error)}`);
  return r;
}

describe("convertSubtitles", () => {
  const cases: [string, string, string, string][] = [
    [
      "SRT: index lines, multi-line cues, tags, ASS overrides and entities",
      lines("1", "00:00:01,000 --> 00:00:03,500", "<i>Bonjour à tous,</i>", "{\\an8}bienvenue.", "", "2", "00:01:02,345 --> 00:01:05,000", "<font color=\"#fff\">Pierre &amp; Marie</font>"),
      "srt",
      lines("[00:01] Bonjour à tous, bienvenue.", "[01:02] Pierre & Marie"),
    ],
    [
      "SRT with a BOM and CRLF",
      "﻿1\r\n00:00:00,000 --> 00:00:01,000\r\nSalut\r\n\r\n2\r\n00:00:02,000 --> 00:00:03,000\r\nÇa va ?\r\n",
      "srt",
      lines("[00:00] Salut", "[00:02] Ça va ?"),
    ],
    [
      "SRT without blank lines between cues does not swallow the next index",
      lines("1", "00:00:01,000 --> 00:00:02,000", "Un", "2", "00:00:03,000 --> 00:00:04,000", "Deux"),
      "srt",
      lines("[00:01] Un", "[00:03] Deux"),
    ],
    [
      "SRT with a blank line inside a cue keeps every word",
      lines("1", "00:00:01,000 --> 00:00:02,000", "Premier", "", "second", "", "2", "00:00:03,000 --> 00:00:04,000", "1984"),
      "srt",
      lines("[00:01] Premier second", "[00:03] 1984"),
    ],
    [
      "WebVTT: header, NOTE and STYLE blocks, identifiers, mm:ss.ttt, settings, voice, class and inline time tags",
      lines(
        "WEBVTT - exemple", "Kind: captions", "Language: fr", "",
        "NOTE ceci n'est pas dit", "ni ceci", "",
        "STYLE", "::cue { color: lime }", "",
        "REGION", "id:bas", "",
        "intro", "00:01.000 --> 00:04.000 align:start position:0%", "<v Camille Durand>Bonjour<00:00:02.000><c> à</c><c.colorE5E5E5> tous</c></v>", "",
        "00:00:05.000 --> 00:00:06.000", "<lang fr>l&#39;été</lang>&nbsp;! &lt;fin&gt;",
      ),
      "vtt",
      lines("[00:01] Bonjour à tous", "[00:05] l'été\u00a0! <fin>"),
    ],
    [
      "WebVTT rolling captions: a line repeated by the next touching cue appears once",
      lines(
        "WEBVTT", "",
        "00:00:00.000 --> 00:00:02.350", " ", "bonjour<00:00:00.500><c> à tous</c>", "",
        "00:00:02.350 --> 00:00:02.360", "bonjour à tous", " ", "",
        "00:00:02.360 --> 00:00:05.000", "bonjour à tous", "et bienvenue", "",
        "00:00:05.000 --> 00:00:05.010", "et bienvenue", " ",
      ),
      "vtt",
      lines("[00:00] bonjour à tous", "[00:02] et bienvenue"),
    ],
    [
      "the same words said again after a pause are kept",
      lines("1", "00:00:01,000 --> 00:00:02,000", "Non.", "", "2", "00:00:04,000 --> 00:00:05,000", "Non."),
      "srt",
      lines("[00:01] Non.", "[00:04] Non."),
    ],
    [
      "beyond 59:59 the hour is written",
      lines("1", "00:59:59,900 --> 01:00:00,000", "avant", "", "2", "01:00:00,000 --> 01:00:01,000", "une heure", "", "3", "11:02:03,000 --> 11:02:04,000", "tard"),
      "srt",
      lines("[59:59] avant", "[1:00:00] une heure", "[11:02:03] tard"),
    ],
    [
      "YouTube panel: time on its own line",
      lines("0:00", "bonjour à tous", "0:03", "aujourd'hui on parle", "du climat", "10:05", "voilà", "1:00:07", "merci"),
      "youtube",
      lines("[00:00] bonjour à tous", "[00:03] aujourd'hui on parle du climat", "[10:05] voilà", "[1:00:07] merci"),
    ],
    [
      "YouTube panel: time and text on one line, with blank lines and tabs",
      lines("0:01 bonjour", "", "0:04\taujourd'hui", "62:03 plus tard"),
      "youtube",
      lines("[00:01] bonjour", "[00:04] aujourd'hui", "[1:02:03] plus tard"),
    ],
    [
      "YouTube panel: in the own-line form a text line that starts with a time stays text",
      lines("0:10", "8:30 on commence", "0:12", "voilà"),
      "youtube",
      lines("[00:10] 8:30 on commence", "[00:12] voilà"),
    ],
    [
      "lines already in the transcript format stay as they are",
      lines("[00:01] un", "[1:00:02] deux"),
      "youtube",
      lines("[00:01] un", "[1:00:02] deux"),
    ],
  ];
  it.each(cases)("%s", (_name, raw, format, text) => {
    const r = converted(raw);
    expect(r.text).toBe(text);
    expect(r.format).toBe(format);
    expect(r.lines).toBe(text.split("\n").length);
  });

  it("counts the cues without text and the repeated lines it left out", () => {
    const r = converted(lines("WEBVTT", "", "00:01.000 --> 00:02.000", "<i></i>", "", "00:03.000 --> 00:04.000", "[Musique]", "", "00:04.000 --> 00:05.000", "[Musique]"));
    expect(r).toMatchObject({ text: "[00:03] [Musique]", emptyCues: 1, repeatedLines: 1 });
  });

  // Rolling captions are told apart from two people saying the same words: only
  // WebVTT repeats a whole cue, and a subtitle file repeats one only in a cue
  // that lasts a moment or that adds a line of its own.
  it("keeps identical single-line cues that touch in a subtitle file", () => {
    const r = converted(lines("1", "00:00:01,000 --> 00:00:02,000", "Non.", "", "2", "00:00:02,000 --> 00:00:03,000", "Non."));
    expect(r).toMatchObject({ format: "srt", text: lines("[00:01] Non.", "[00:02] Non."), repeatedLines: 0 });
  });

  it("still drops what a rolling subtitle file carries over: a cue of a moment, or a cue that adds a line", () => {
    const moment = converted(
      lines("1", "00:00:01,000 --> 00:00:03,000", "bonjour", "", "2", "00:00:03,000 --> 00:00:03,010", "bonjour", "", "3", "00:00:03,010 --> 00:00:05,000", "bonjour", "et bienvenue"),
    );
    expect(moment).toMatchObject({ text: lines("[00:01] bonjour", "[00:03] et bienvenue"), repeatedLines: 2 });
    const adds = converted(lines("1", "00:00:01,000 --> 00:00:02,000", "Non.", "", "2", "00:00:02,000 --> 00:00:03,000", "Non.", "Oui."));
    expect(adds).toMatchObject({ text: lines("[00:01] Non.", "[00:02] Oui."), repeatedLines: 1 });
  });

  // The edge of a "moment" is exactly half a second: a cue of 0.5 s still
  // counts as one (dropped), anything longer is somebody speaking (kept).
  it.each([
    ["exactly 0.5 s", "00:00:03,500", "[00:01] Non.", 1],
    ["just under 0.5 s", "00:00:03,499", "[00:01] Non.", 1],
    ["just over 0.5 s", "00:00:03,501", lines("[00:01] Non.", "[00:03] Non."), 0],
  ])("repeats a cue of %s only if it is a moment", (_name, end, text, repeatedLines) => {
    const r = converted(lines("1", "00:00:01,000 --> 00:00:03,000", "Non.", "", "2", `00:00:03,000 --> ${end}`, "Non."));
    expect(r).toMatchObject({ format: "srt", text, repeatedLines });
  });

  const refused: [string, string, object][] = [
    ["time going backwards", lines("1", "00:00:05,000 --> 00:00:06,000", "a", "", "2", "00:00:04,000 --> 00:00:05,000", "b"), { code: "backwards", line: 6 }],
    ["time going backwards in a paste", lines("0:05", "a", "0:04", "b"), { code: "backwards", line: 3 }],
    ["a broken timing line", lines("1", "00:00:05,000 --> 00:00:06,000", "a", "", "2", "00:00:99,000 --> 00:01:40,000", "b"), { code: "badTime", line: 6 }],
    ["text before the first time of a paste", lines("Transcription", "0:00", "a"), { code: "strayText", line: 1 }],
    ["text before the first cue", lines("un titre", "", "1", "00:00:01,000 --> 00:00:02,000", "a"), { code: "strayText", line: 1 }],
    ["no time at all", lines("Bonjour à tous.", "Au revoir."), { code: "noTimes" }],
    ["times without any text", lines("1", "00:00:01,000 --> 00:00:02,000", ""), { code: "noText" }],
    ["bytes that were not UTF-8", lines("1", "00:00:01,000 --> 00:00:02,000", "�t�"), { code: "notText" }],
    ["control characters", "0:01 a\u0000b", { code: "notText" }],
  ];
  it.each(refused)("refuses %s instead of guessing", (_name, raw, error) => {
    expect(convertSubtitles(raw)).toEqual({ ok: false, error });
  });
});

const stamp = (i: number) => `[${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}]`;
const timed = (n: number, text = (i: number) => `mot${i}`) => Array.from({ length: n }, (_, i) => `${stamp(i)} ${text(i)}`).join("\n");

describe("checkTranscript", () => {
  it("measures what the server measures: non-empty lines, UTF-8 bytes and characters per line", () => {
    expect(checkTranscript("")).toEqual({ lines: 0, bytes: 0, extraLines: 0, extraBytes: 0, longLines: [] });
    expect(checkTranscript("[00:01] é\n\n[00:02] a\n")).toMatchObject({ lines: 2, bytes: new TextEncoder().encode("[00:01] é\n\n[00:02] a\n").length });
    expect(checkTranscript(timed(200)).extraLines).toBe(0);
    expect(checkTranscript(timed(203)).extraLines).toBe(3);
    expect(checkTranscript("é".repeat(500)).longLines).toEqual([]);
    expect(checkTranscript(`[00:01] ${"é".repeat(500)}`).longLines).toEqual([]);
    expect(checkTranscript(`ok\n${"𝕒".repeat(501)}`).longLines).toEqual([{ line: 2, chars: 501 }]);
    const long = "a".repeat(12001);
    expect(checkTranscript(long).extraBytes).toBe(1);
  });
});

describe("mergeTimedLines", () => {
  const words = (text: string) => text.replace(/^\[[\d:]+\] /gm, "").split(/\s+/);

  it("joins neighbouring lines down to 200 or fewer, keeping every word, in order, and each group's first time", () => {
    const before = timed(450);
    const r = mergeTimedLines(before);
    if (!r.ok) throw new Error(r.reason);
    const out = r.text.split("\n");
    expect(out.length).toBeLessThanOrEqual(200);
    expect(out[0]).toBe("[00:00] mot0 mot1 mot2");
    expect(out[1]).toBe("[00:03] mot3 mot4 mot5");
    expect(words(r.text)).toEqual(words(before));
  });

  it("never makes a line longer than the per-line limit, and says so when 200 lines cannot hold the text", () => {
    const uneven = timed(300, (i) => (i < 10 ? "x".repeat(450) : "y"));
    const r = mergeTimedLines(uneven);
    if (!r.ok) throw new Error(r.reason);
    expect(checkTranscript(r.text)).toMatchObject({ extraLines: 0, longLines: [] });
    expect(words(r.text)).toEqual(words(uneven));
    expect(mergeTimedLines(timed(201, () => "z".repeat(300)))).toEqual({ ok: false, reason: "tooLong" });
  });

  it("refuses to merge times that go backwards instead of hiding them", () => {
    const lines = Array.from({ length: 201 }, (_, i) => {
      const at = i === 101 ? 5 : i;
      return `[${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}] mot${i}`;
    }).join("\n");
    expect(mergeTimedLines(lines)).toEqual({ ok: false, reason: "backwards", line: 102 });
  });

  it("only merges lines that all carry a time", () => {
    expect(mergeTimedLines(`${timed(201)}\nsans heure`)).toEqual({ ok: false, reason: "untimed" });
  });

  it("leaves a short enough transcript alone", () => {
    expect(mergeTimedLines(timed(3))).toEqual({ ok: true, text: timed(3) });
  });
});
