import type { ExplanationMode } from "../explanationLanguage";
import { shownLanguages } from "../explanationLanguage";
import type { NotebookItem } from "../types/notebook";
import type { ExplanationLanguage } from "../types/learning";
import type { VocabularyItem } from "../types/vocabulary";

// Anki text export (private workbench). Everything here is a pure function of data
// the page has already read: it makes a text file Anki can import ("Import File")
// and nothing more. Nothing is sent anywhere, stored, or read back from Anki.
//
// Format: UTF-8, LF, tab-separated, header directives first (#separator:tab,
// #html:true, #columns, #notetype:Basic, #deck). #html is true because a note
// that spans several lines needs <br>: a raw newline would end the row. So a
// newline in a field becomes <br>, a tab becomes a space, and the learner's own
// characters & < > are written as entities, so text such as "<b>" stays text.
// A field that starts with = or # or contains a quote is wrapped in quotes
// (inner quotes doubled), so a row can never read as a comment or a formula.

export interface AnkiRow {
  front: string;
  back: string[]; // one line each; joined with <br>
}

export interface AnkiFile {
  text: string;
  count: number; // notes written
  emptyFront: number; // rows with no front text, left out
  repeated: number; // rows whose front an earlier row already had, left out
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const BREAK = new RegExp("\\r\\n|[\\r\\n\\u0085\\u2028\\u2029]");
const CONTROL = new RegExp("[\\u0000-\\u001f\\u007f]", "g");

// The text of one field: lines in, import-safe text out. Line breaks inside a
// line start a new line; tabs and other control characters become spaces.
function body(lines: string | string[]): string {
  return (Array.isArray(lines) ? lines : [lines])
    .flatMap((l) => l.split(BREAK))
    .map((l) => esc(l.replace(CONTROL, " ").trim()))
    .filter((l) => l !== "")
    .join("<br>");
}

function quoted(f: string): string {
  return /^[=#]/.test(f) || f.includes('"') ? `"${f.replace(/"/g, '""')}"` : f;
}

// Characters that show nothing: a front made only of them is empty.
const INVISIBLE = new RegExp("[\\u00ad\\u200b-\\u200f\\u2060\\ufeff]", "g");
// Two fronts are the same word when they differ only in case, spacing, Unicode form or
// which apostrophe was typed (' or the curly one).
const sameKey = (s: string) =>
  s.normalize("NFC").replace(/[\u2018\u2019\u02bc]/g, "'").replace(/\s+/g, " ").trim().toLowerCase();

export function ankiFile(opts: { deck: string; rows: AnkiRow[] }): AnkiFile {
  const out = [
    "#separator:tab",
    "#html:true",
    "#columns:Front\tBack",
    "#notetype:Basic",
    `#deck:${opts.deck.replace(CONTROL, " ").trim()}`,
  ];
  const seen = new Set<string>();
  let emptyFront = 0;
  let repeated = 0;
  let count = 0;
  for (const r of opts.rows) {
    const front = body(r.front);
    if (front.replace(INVISIBLE, "") === "") {
      emptyFront++;
      continue;
    }
    const key = sameKey(front);
    if (seen.has(key)) {
      repeated++;
      continue;
    }
    seen.add(key);
    out.push(`${quoted(front)}\t${quoted(body(r.back))}`);
    count++;
  }
  return { text: `${out.join("\n")}\n`, count, emptyFront, repeated };
}

const two = (n: number) => String(n).padStart(2, "0");
export function ankiFileName(prefix: string, now: Date): string {
  return `${prefix}-${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}.txt`;
}

// Hands the file to the browser as a download. Nothing leaves the page.
export function saveTextFile(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export interface VocabularyLabels {
  meaning: (extractor: string) => string;
  example: string;
  source: (entryId: number) => string;
}

// A1: one row per saved word: the word in front; the generated meaning (marked as
// generated, in the shown explanation languages), the saved example sentences and
// the record numbers behind.
export function ankiVocabularyRows(
  items: VocabularyItem[],
  langs: ExplanationLanguage[],
  labels: VocabularyLabels,
): { rows: AnkiRow[]; unreadable: number } {
  const rows: AnkiRow[] = [];
  let unreadable = 0;
  for (const it of items) {
    const term = it.concept?.target.trim() ?? "";
    if (term === "") {
      unreadable++;
      continue;
    }
    const meanings = new Set<string>();
    const examples = new Set<string>();
    const sources = new Set<number>();
    for (const ex of it.examples) {
      const recordedTexts = langs.map((l) => ex.meanings[l]).filter((m): m is string => !!m && m.trim() !== "");
      const anyRecorded = ex.meanings.en !== null || ex.meanings.zh !== null;
      const texts = anyRecorded ? recordedTexts : ex.meaning && ex.meaning.trim() !== "" ? [ex.meaning] : [];
      if (texts.length > 0) meanings.add(`${labels.meaning(ex.extractor ?? "?")}: ${texts.join(" / ")}`);
      if (ex.sentence && ex.sentence.trim() !== "") examples.add(`${labels.example}: ${ex.sentence}`);
      sources.add(ex.entry_id);
    }
    rows.push({ front: term, back: [...meanings, ...examples, ...[...sources].map((n) => labels.source(n))] });
  }
  return { rows, unreadable };
}

export interface NotebookLabels {
  why: string;
  source: (entryId: number) => string;
  origin: (item: NotebookItem) => string;
}

// A2: only items with a reference sentence. Front: the learner's own sentence and
// its category; back: the reference, the explanation, who wrote it and the record.
export function ankiNotebookRows(
  items: NotebookItem[],
  mode: ExplanationMode,
  labels: NotebookLabels,
): { rows: AnkiRow[]; noReference: number; noOwnSentence: number } {
  const rows: AnkiRow[] = [];
  let noReference = 0;
  let noOwnSentence = 0;
  for (const it of items) {
    if (it.reference.trim() === "") {
      noReference++;
      continue;
    }
    const own = [it.quote, it.source.attempt, it.record.original_input].find((s) => s != null && s.trim() !== "");
    if (own == null) {
      noOwnSentence++;
      continue;
    }
    const category = it.category.trim();
    const why = shownLanguages(mode)
      .map((l) => (l === "en" ? it.explanation_en : it.explanation_zh))
      .filter((s) => s.trim() !== "")
      .join(" / ");
    rows.push({
      front: category ? `${own.trim()} (${category})` : own.trim(),
      back: [it.reference, ...(why ? [`${labels.why}: ${why}`] : []), labels.origin(it), labels.source(it.entry_id)],
    });
  }
  return { rows, noReference, noOwnSentence };
}
