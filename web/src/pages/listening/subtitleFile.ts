// A subtitle file (.srt, .vtt) or the text copied from YouTube's transcript
// panel becomes the transcript lines the server already accepts: "[mm:ss] text",
// or "[h:mm:ss] text" from one hour on. Pure functions, run in the browser: the
// result only fills the transcript box, and the server stays the authority.
// Nothing is guessed: text that cannot be placed and times that go backwards
// are refused with their line number, and nothing is ever cut short.

import { isUnreadableText } from "../../components/readFileText";

// The server's limits (internal/domain/listening.go).
export const TRANSCRIPT_LIMITS = { lines: 200, bytes: 12000, lineChars: 500 } as const;

export type SubtitleFormat = "srt" | "vtt" | "youtube";
export type SubtitleError =
  | { code: "notText" | "noTimes" | "noText" }
  | { code: "strayText" | "badTime" | "backwards"; line: number };
export type SubtitleResult =
  | { ok: true; format: SubtitleFormat; text: string; lines: number; emptyCues: number; repeatedLines: number }
  | { ok: false; error: SubtitleError };

type Source = { text: string; no: number };
// end is null where the source gives none (a pasted panel).
type Cue = { start: number; end: number | null; no: number; text: string[] };

class Refused {
  constructor(readonly error: SubtitleError) {}
}

// seconds reads h:mm:ss(.ttt) or mm:ss(.ttt). Without an hour the minutes may
// pass 59, as long videos are sometimes written that way.
function seconds(clock: string, no: number): number {
  const parts = clock.replace(",", ".").split(":");
  const s = Number(parts[parts.length - 1]);
  const m = Number(parts[parts.length - 2]);
  const h = parts.length === 3 ? Number(parts[0]) : 0;
  const total = h * 3600 + m * 60 + s;
  if (!(s < 60) || (parts.length === 3 && m >= 60) || total >= 100 * 3600) throw new Refused({ code: "badTime", line: no });
  return total;
}

export function stamp(totalSeconds: number): string {
  const whole = Math.floor(totalSeconds);
  const h = Math.floor(whole / 3600);
  const two = (n: number) => String(n).padStart(2, "0");
  const rest = `${two(Math.floor((whole % 3600) / 60))}:${two(whole % 60)}`;
  return h > 0 ? `[${h}:${rest}]` : `[${rest}]`;
}

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", lrm: "", rlm: "" };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] !== "#") {
      const key = name.toLowerCase();
      // Own entries only: "&constructor;" is not an entity.
      return Object.prototype.hasOwnProperty.call(entities, key) ? entities[key] : whole;
    }
    const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    if (code > 0x10ffff) return whole;
    const char = String.fromCodePoint(code);
    return isUnreadableText(char) || char === "\n" || char === "\r" ? whole : char;
  });
}

// Formatting only: known subtitle tags (with a WebVTT voice or class), inline
// WebVTT times and ASS override blocks. Other "<…>" stays as written.
const markup = /<\/?(?:i|b|u|s|c|v|lang|ruby|rt|font)(?:[.\s][^<>]*)?\/?>|<(?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3}>|\{\\[^{}]*\}/gi;

const cleanLine = (line: string) => decodeEntities(line.replace(markup, "")).replace(/[ \t]+/g, " ").trim();

const arrow = /^\s*\d[\d:.,]*\s*-->/;
const timing = /^\s*((?:\d+:)?\d{1,3}:\d{2}(?:[.,]\d{1,3})?)\s*-->\s*((?:\d+:)?\d{1,3}:\d{2}(?:[.,]\d{1,3})?)(?:\s.*)?$/;
const digits = /^\s*\d+\s*$/;

// subtitleCues reads SRT and WebVTT. Lines that belong to no timed block (a
// blank line inside a cue) join the cue before them, so no words are dropped.
function subtitleCues(source: Source[], vtt: boolean): Cue[] {
  const blocks: Source[][] = [[]];
  for (const line of source) {
    // In WebVTT only an empty line ends a block; a line of spaces is cue text.
    if (vtt ? line.text === "" : line.text.trim() === "") blocks.push([]);
    else blocks[blocks.length - 1].push(line);
  }
  const filled = blocks.filter((b) => b.length > 0);
  const cues: Cue[] = [];
  const join = (lines: Source[]) => {
    if (lines.length === 0) return;
    if (cues.length === 0) throw new Refused({ code: "strayText", line: lines[0].no });
    cues[cues.length - 1].text.push(...lines.map((l) => l.text));
  };
  filled.forEach((block, i) => {
    const header = vtt && i === 0;
    const timings = block.flatMap((l, at) => (arrow.test(l.text) ? [at] : []));
    if (vtt && !header && timings[0] !== 0 && /^(NOTE|STYLE|REGION)(\s|$)/.test(block[0].text)) return;
    if (timings.length === 0) {
      if (header) return;
      // An index number separated from its timing line by a blank line.
      if (block.length === 1 && digits.test(block[0].text) && arrow.test(filled[i + 1]?.[0].text ?? "")) return;
      join(block);
      return;
    }
    if (!header) {
      const before = block.slice(0, timings[0]);
      // The line right above a timing line is the cue's index or identifier.
      if (before.length > 0 && (vtt || digits.test(before[before.length - 1].text))) before.pop();
      join(before);
    }
    timings.forEach((at, n) => {
      const match = timing.exec(block[at].text);
      if (!match) throw new Refused({ code: "badTime", line: block[at].no });
      const next = timings[n + 1];
      const text = block.slice(at + 1, next ?? block.length);
      if (next !== undefined && text.length > 0 && digits.test(text[text.length - 1].text)) text.pop();
      cues.push({ start: seconds(match[1], block[at].no), end: seconds(match[2], block[at].no), no: block[at].no, text: text.map((l) => l.text) });
    });
  });
  return cues;
}

const ownLine = /^\[?((?:\d{1,2}:)?\d{1,3}:\d{2})\]?$/;
const inLine = /^\[?((?:\d{1,2}:)?\d{1,3}:\d{2})\]?\s+(.*)$/;

// panelCues reads a pasted transcript panel: either each time on its own line
// with the words under it, or time and words on one line. The first time shows
// which; lines without a time continue the entry above.
function panelCues(source: Source[]): Cue[] {
  const lines = source.map((l) => ({ text: l.text.trim(), no: l.no })).filter((l) => l.text !== "");
  const first = lines.find((l) => ownLine.test(l.text) || inLine.test(l.text));
  if (!first) throw new Refused({ code: "noTimes" });
  const inline = !ownLine.test(first.text);
  const cues: Cue[] = [];
  for (const line of lines) {
    const match = ownLine.exec(line.text) ?? (inline ? inLine.exec(line.text) : null);
    if (match) cues.push({ start: seconds(match[1], line.no), end: null, no: line.no, text: match[2] ? [match[2]] : [] });
    else if (cues.length === 0) throw new Refused({ code: "strayText", line: line.no });
    else cues[cues.length - 1].text.push(line.text);
  }
  return cues;
}

// repeated counts the leading lines of `next` that repeat the closing lines of
// `previous`: how rolling captions carry a line over.
function repeated(previous: string[], next: string[]): number {
  for (let k = Math.min(previous.length, next.length); k > 0; k--) {
    if (next.slice(0, k).every((line, i) => line === previous[previous.length - k + i])) return k;
  }
  return 0;
}

// A cue this short only repeats what is on screen: rolling captions use them.
const MOMENT = 0.5;

export function convertSubtitles(raw: string): SubtitleResult {
  const normal = raw.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
  if (isUnreadableText(normal)) return { ok: false, error: { code: "notText" } };
  const source = normal.split("\n").map((text, i) => ({ text, no: i + 1 }));
  const vtt = /^\s*WEBVTT(\s|$)/.test(normal);
  const timed = vtt || source.some((l) => arrow.test(l.text));
  try {
    const cues = timed ? subtitleCues(source, vtt) : panelCues(source);
    if (cues.length === 0) return { ok: false, error: { code: "noTimes" } };
    const out: string[] = [];
    let emptyCues = 0;
    let repeatedLines = 0;
    let previous: { end: number | null; text: string[] } | null = null;
    let last = 0;
    for (const cue of cues) {
      const start = Math.floor(cue.start);
      if (start < last) return { ok: false, error: { code: "backwards", line: cue.no } };
      last = start;
      const text = cue.text.map(cleanLine).filter((line) => line !== "");
      // Only a caption that touches or overlaps the one before can be rolling;
      // the same words said again after a pause stay. A whole cue repeated in
      // a subtitle file is two people saying the same thing unless it lasts
      // a moment; WebVTT is where rolling captions repeat whole cues.
      let carried: number = previous?.end != null && cue.start <= previous.end ? repeated(previous.text, text) : 0;
      if (carried === text.length && !vtt && cue.end !== null && cue.end - cue.start > MOMENT) carried = 0;
      previous = { end: cue.end, text };
      repeatedLines += carried;
      if (text.length === 0) emptyCues++;
      else if (carried < text.length) out.push(`${stamp(start)} ${text.slice(carried).join(" ")}`);
    }
    if (out.length === 0) return { ok: false, error: { code: "noText" } };
    return { ok: true, format: vtt ? "vtt" : timed ? "srt" : "youtube", text: out.join("\n"), lines: out.length, emptyCues, repeatedLines };
  } catch (e) {
    if (e instanceof Refused) return { ok: false, error: e.error };
    throw e;
  }
}

// The server's own pattern for a line that starts with a source time.
const stored = /^\[?(?:(\d{1,2}):)?([0-5]?\d):([0-5]\d)\]?\s+(.*)$/;

const segments = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

const chars = (text: string) => [...text].length;

export type TranscriptCheck = {
  lines: number;
  bytes: number;
  extraLines: number;
  extraBytes: number;
  // Segments longer than the per-line limit, numbered as the server numbers them.
  longLines: { line: number; chars: number }[];
};

// checkTranscript says how far over the server's limits the box is. It only
// reports; it never changes the text.
export function checkTranscript(text: string): TranscriptCheck {
  const lines = segments(text);
  const bytes = new TextEncoder().encode(text).length;
  return {
    lines: lines.length,
    bytes,
    extraLines: Math.max(0, lines.length - TRANSCRIPT_LIMITS.lines),
    extraBytes: Math.max(0, bytes - TRANSCRIPT_LIMITS.bytes),
    longLines: lines.flatMap((line, i) => {
      const n = chars((stored.exec(line)?.[4] ?? line).trim());
      return n > TRANSCRIPT_LIMITS.lineChars ? [{ line: i + 1, chars: n }] : [];
    }),
  };
}

export type MergeResult =
  | { ok: true; text: string }
  | { ok: false; reason: "untimed" | "tooLong" }
  // line is numbered as the server numbers segments.
  | { ok: false; reason: "backwards"; line: number };

type Entry = { start: number; text: string; chars: number };

// pack joins neighbours in order, at most `size` per line and never past the
// per-line limit.
function pack(entries: Entry[], size: number): Entry[] {
  const out: Entry[] = [];
  let count = 0;
  for (const entry of entries) {
    const open = out[out.length - 1];
    if (open && count < size && open.chars + 1 + entry.chars <= TRANSCRIPT_LIMITS.lineChars) {
      open.text += ` ${entry.text}`;
      open.chars += 1 + entry.chars;
      count++;
    } else {
      out.push({ ...entry });
      count = 1;
    }
  }
  return out;
}

// mergeTimedLines joins neighbouring timed lines until at most 200 remain, with
// as few per line as that needs. Every word is kept; a merged line keeps the
// time of its first part.
export function mergeTimedLines(text: string): MergeResult {
  const lines = segments(text);
  if (lines.length <= TRANSCRIPT_LIMITS.lines) return { ok: true, text };
  const entries: Entry[] = [];
  for (const line of lines) {
    const match = stored.exec(line);
    const words = match?.[4].trim();
    if (!match || !words) return { ok: false, reason: "untimed" };
    const start = Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]);
    // Merging drops the later times, so it must not hide one that goes backwards.
    if (start < (entries[entries.length - 1]?.start ?? 0)) return { ok: false, reason: "backwards", line: entries.length + 1 };
    entries.push({ start, text: words, chars: chars(words) });
  }
  if (pack(entries, entries.length).length > TRANSCRIPT_LIMITS.lines) return { ok: false, reason: "tooLong" };
  let low = Math.ceil(entries.length / TRANSCRIPT_LIMITS.lines);
  let high = entries.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (pack(entries, middle).length <= TRANSCRIPT_LIMITS.lines) high = middle;
    else low = middle + 1;
  }
  return { ok: true, text: pack(entries, low).map((e) => `${stamp(e.start)} ${e.text}`).join("\n") };
}
