// A .txt or .md file becomes text for the "French passage" box. Pure functions,
// run in the browser: the result only fills the form, and the server stays the
// authority. From Markdown, leading YAML front matter and [[wikilink]] brackets
// are removed; everything else stays as written, and nothing is cut short.

import { isUnreadableText } from "../../components/readFileText";

// The server's limits (internal/domain/reading.go).
export const ARTICLE_LIMITS = { chars: 6000, paragraphs: 30, paragraphChars: 1500, titleChars: 200 } as const;

export type ArticleResult =
  | { ok: true; text: string; title: string | null }
  | { ok: false; error: "wrongType" | "notText" | "empty" };

// [[page|words]] shows its words and [[page]] its page name; "![[…]]" embeds a
// file and is left alone. In a table the bar is written "\|".
const wikilinks = (text: string) =>
  text.replace(/(?<!!)\[\[([^[\]\n]+)\]\]/g, (_whole, inner: string) => {
    const bar = /\\?\|/.exec(inner);
    if (!bar) return inner;
    return inner.slice(bar.index + bar[0].length) || inner.slice(0, bar.index);
  });

// A line YAML front matter can hold: a key (no space before its colon, unlike
// French prose), a list item, an indented continuation, a comment or nothing.
const yamlKey = /^[^\s:#-](?:[^:]*[^\s:])?:(\s|$)/;
const yamlOther = /^(\s*$|\s+\S|-(\s|$)|#)/;

function splitFrontMatter(text: string): { front: string[]; body: string } {
  const lines = text.split("\n");
  const none = { front: [], body: text };
  if (!/^---[ \t]*$/.test(lines[0])) return none;
  const end = lines.findIndex((line, i) => i > 0 && /^(---|\.\.\.)[ \t]*$/.test(line));
  if (end < 0) return none;
  const front = lines.slice(1, end);
  const first = front.find((line) => line.trim() !== "" && !line.startsWith("#"));
  if (first !== undefined && !yamlKey.test(first)) return none;
  if (!front.every((line) => yamlKey.test(line) || yamlOther.test(line))) return none;
  return { front, body: lines.slice(end + 1).join("\n") };
}

function frontTitle(front: string[]): string | null {
  for (const line of front) {
    const value = /^title:\s+(.*)$/.exec(line)?.[1].trim();
    if (value === undefined) continue;
    if (/^"(?:[^"\\]|\\.)*"$/.test(value)) return value.slice(1, -1).replace(/\\(["\\])/g, "$1").trim() || null;
    if (/^'(?:[^']|'')*'$/.test(value)) return value.slice(1, -1).replace(/''/g, "'").trim() || null;
    // A block, list or map is not a one-line title.
    return /^[|>[{]/.test(value) ? null : value || null;
  }
  return null;
}

// withoutCode drops fenced code blocks (``` or ~~~, closed by a fence of the
// same mark at least as long, or by the end of the text), only so that a "# …"
// comment inside one is not taken for a heading. The text itself is untouched.
function withoutCode(text: string): string {
  let open: { mark: string; size: number } | null = null;
  const kept: string[] = [];
  for (const line of text.split("\n")) {
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (open) {
      if (fence && fence[1][0] === open.mark && fence[1].length >= open.size && fence[2].trim() === "") open = null;
    } else if (fence && !(fence[1][0] === "`" && fence[2].includes("`"))) {
      open = { mark: fence[1][0], size: fence[1].length };
    } else {
      kept.push(line);
    }
  }
  return kept.join("\n");
}

export function convertArticle(raw: string, fileName: string): ArticleResult {
  const kind = /\.(txt|md|markdown)$/i.exec(fileName)?.[1].toLowerCase();
  if (!kind) return { ok: false, error: "wrongType" };
  const normal = raw.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
  if (isUnreadableText(normal)) return { ok: false, error: "notText" };
  let body = normal;
  let title: string | null = null;
  if (kind !== "txt") {
    const split = splitFrontMatter(normal);
    body = wikilinks(split.body);
    const named = frontTitle(split.front) ?? /^# +(.*\S)/m.exec(withoutCode(body))?.[1].trim();
    title = named ? wikilinks(named).replace(/\t/g, " ") : null;
  }
  // Blank lines around the whole text only; the first line keeps its indent.
  const text = body.replace(/^(?:[ \t]*\n)+/, "").trimEnd();
  return text === "" ? { ok: false, error: "empty" } : { ok: true, text, title };
}

export type ArticleCheck = {
  chars: number;
  paragraphs: number;
  extraChars: number;
  extraParagraphs: number;
  // Paragraphs longer than the limit, under the IDs the server would give them.
  longParagraphs: { id: string; chars: number }[];
};

const count = (text: string) => [...text].length;

// checkArticle says which of the server's limits the box exceeds, splitting
// paragraphs on blank lines as ParseReadingText does. It never changes the text.
export function checkArticle(text: string): ArticleCheck {
  const paragraphs = text
    .replace(/\r\n/g, "\n")
    .split(/\n[ \t]*\n/)
    .map((block) => block.trim())
    .filter((block) => block !== "");
  const chars = count(text);
  return {
    chars,
    paragraphs: paragraphs.length,
    extraChars: Math.max(0, chars - ARTICLE_LIMITS.chars),
    extraParagraphs: Math.max(0, paragraphs.length - ARTICLE_LIMITS.paragraphs),
    longParagraphs: paragraphs.flatMap((block, i) => {
      const n = count(block);
      return n > ARTICLE_LIMITS.paragraphChars ? [{ id: `p${i + 1}`, chars: n }] : [];
    }),
  };
}
