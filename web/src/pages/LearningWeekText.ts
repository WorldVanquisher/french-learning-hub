import { ApiError } from "../api/client";

export const describeError = (e: unknown) => (e instanceof ApiError ? `(${e.status}) ${e.message}` : e instanceof Error ? e.message : String(e));

// A stored day (YYYY-MM-DD in the learner's zone) shown as that calendar day.
export function dayLabel(day: string, locale: string) {
  const d = new Date(`${day}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? day : d.toLocaleDateString(locale, { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
}
