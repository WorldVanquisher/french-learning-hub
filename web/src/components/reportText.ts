// The text of a content error report (F22D-001). Plain text the learner pastes into their own notes:
// the content's id, its source and place, the category, the learner's own words and an excerpt of the
// text they were looking at. Nothing here is sent anywhere.

export const REPORT_CATEGORIES = ["wrong_answer", "ambiguous", "not_in_text", "typo", "bad_explanation", "other"] as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)[number];

export const MAX_NOTE = 1000;
const MAX_EXCERPT = 300;

export type ReportKind = "reading" | "listening";

export interface ReportTarget {
  kind: ReportKind;
  /** The id of the stored lesson or material. */
  contentId: string;
  /** The lesson title, as shown. */
  title: string;
  /** The place inside it, e.g. "question 4"; free text, as shown to the learner. */
  location: string;
  /** What the learner was looking at (a question or paragraph), cut when long. */
  excerpt?: string;
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

export function buildReportText(target: ReportTarget, category: ReportCategory, note: string): string {
  const lines = [
    "FLH content error report",
    `kind: ${target.kind}`,
    `content_id: ${target.contentId}`,
    `source: ${oneLine(target.title)}`,
    `location: ${oneLine(target.location)}`,
    `category: ${category}`,
    `note: ${Array.from(oneLine(note)).slice(0, MAX_NOTE).join("")}`,
  ];
  if (target.excerpt?.trim()) lines.push(`excerpt: ${Array.from(oneLine(target.excerpt)).slice(0, MAX_EXCERPT).join("")}`);
  return lines.join("\n");
}
