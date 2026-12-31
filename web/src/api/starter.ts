import { noteAccess } from "./access";
import { ApiError, NetworkError } from "./client";

// Starter course (flh_starter_course_v1): machine-written daily practice the
// server imports into Reading, Listening and Writing with no model call.

// STARTER_GENERATOR is the provenance of a starter reading or listening exercise.
export const STARTER_GENERATOR = "authored:flh_starter_course_v1";
// Prefix of every starter pack key (reading pack_passage_id, listening pack_script_id).
export const STARTER_PACK_PREFIX = "flh_starter_course_v1/";

export interface StarterDay {
  day: number;
  level: string;
  theme_en: string;
  theme_zh: string;
  // Derived by the server from saved rows (no score, no schedule): the learner's
  // latest action on each part, and whether they did anything on the day at all.
  // Absent from a server older than these fields.
  done?: boolean;
  reading: { title: string; lesson_id: number | null; last_activity_at?: string | null };
  listening: { title: string; material_id: number | null; last_activity_at?: string | null };
  writing: { title: string; task_id: number | null; last_activity_at?: string | null };
}

export interface StarterCourse {
  pack: string;
  source: { kind: string; notice_en: string; notice_zh: string };
  imported: number;
  total: number;
  days: StarterDay[];
}

export interface StarterImport extends StarterCourse {
  added: number;
  already_present: number;
}

export interface StarterRemoval extends StarterCourse {
  removed: string[];
  kept: string[];
}

const BASE = import.meta.env.VITE_FLH_API_BASE || "/api";

async function call<T>(method: string, path: string, fetchImpl: typeof fetch): Promise<T> {
  let res: Response;
  try {
    res = await fetchImpl(`${BASE}${path}`, { method, headers: {} });
  } catch {
    throw new NetworkError(method);
  }
  noteAccess(res.status);
  const text = await res.text();
  let parsed: unknown = undefined;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    parsed = text;
  }
  if (!res.ok) {
    const message =
      parsed && typeof parsed === "object" && "error" in parsed ? String((parsed as { error: unknown }).error) : `request failed with status ${res.status}`;
    throw new ApiError(res.status, message, parsed);
  }
  return parsed as T;
}

// getStarterCourse lists the days and what is imported. Read only.
export function getStarterCourse(fetchImpl: typeof fetch = fetch): Promise<StarterCourse> {
  return call<StarterCourse>("GET", "/starter-course", fetchImpl);
}

// importStarterCourse adds every missing starter record; a second call adds nothing.
export function importStarterCourse(fetchImpl: typeof fetch = fetch): Promise<StarterImport> {
  return call<StarterImport>("POST", "/starter-course/import", fetchImpl);
}

// removeStarterCourse deletes the starter records not worked on and lists the kept ones.
export function removeStarterCourse(fetchImpl: typeof fetch = fetch): Promise<StarterRemoval> {
  return call<StarterRemoval>("POST", "/starter-course/remove", fetchImpl);
}
