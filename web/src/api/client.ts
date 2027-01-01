// The single place all backend requests are constructed. Keeping request logic
// here (not in components) makes it unit-testable and keeps the endpoint contract
// in one file. All calls go through the "/api" prefix, which Vite proxies to the Go
// backend in development (see vite.config.ts).

import { noteAccess, noteConnection } from "./access";
import type { DictionaryLookup, DictionaryStatus } from "../types/dictionary";
import type { PriorQuestions } from "../types/priorQuestions";
import type { ContentErrorReport, ContentErrorReportInput, ContentErrorReportList } from "../types/contentReport";
import type { VocabularyList, VocabularyRemoveResult, VocabularySaveResult } from "../types/vocabulary";
import type { SavedPhraseList, SavedPhraseRemoveResult, SavedPhraseSaveResult, SavedPhraseSourceKind } from "../types/savedPhrases";
import type { LearningWeek, RepeatedMistakes, ReviewToday } from "../types/reviewToday";
import type { HistoryExportOptions, HistoryExportPreview, HistoryImportPreview } from "../types/history";
import type { ExamForms, ExamSessionRow, ExamView } from "../types/exam";
import type {
  ListeningDaily,
  ListeningLesson,
  ListeningList,
  ListeningNotification,
  ListeningPreparationResult,
  ListeningPullRun,
  ListeningScriptRevisionView,
  ListeningRestorePreview,
  ListeningRestoreResult,
  ListeningRevisionComparison,
  ListeningRevisionHistory,
  ListeningScripts,
  ListeningScriptUpdatePreview,
  ListeningScriptUpdateResult,
} from "../types/listening";
import type {
  Concept,
  ConceptIdentity,
  ConceptView,
  EffectiveAnnotationItem,
  MarkInvalidResponse,
  MembershipEnvelope,
  RelationKind,
  ResolutionOutcome,
  ReviewableUnit,
  ReviewableUnitPage,
  UnitConceptLink,
  UnitDistinction,
  UnitInvalidEnvelope,
} from "../types/concept";
import type {
  AnnotationDatasetQualityReport,
  RetrievalComparisonReport,
} from "../types/experiment";
import type {
  Analysis,
  CaptureReceipt,
  CaptureResult,
  CurrentExtraction,
  EffectiveAnalysis,
  Entry,
  Extraction,
  Feedback,
  LearningRecordPage,
  LearningRecordsSummary,
  NewFeedback,
  LearningRecordState,
} from "../types/learning";
import type { SuggestionConfirmResult, SuggestionOverview, SuggestionRun } from "../types/suggestion";
import type { ReadingAskedMarks, ReadingExamples, ReadingList, ReadingLessonView, ReadingPreparationResult } from "../types/reading";
import type { WritingFeedbackResult, WritingPrompts, WritingTaskSummary, WritingTaskView } from "../types/writing";
import type { EntrySource, KindConcepts, KindView, NotebookItem, NotebookList, Skill } from "../types/notebook";
import type {
  NewSpeakingTake,
  SpeakingExerciseSummary,
  SpeakingExerciseView,
  SpeakingFeedbackResult,
  SpeakingPractice,
  SpeakingPrompts,
  SpeakingTakeSaved,
  SpeakingTranscriptionResult,
} from "../types/speaking";
import type { HybridSearch, LibraryConcept, LibraryQuery, LibrarySearch, LibrarySource, PublicDemoInfo, SemanticSearch } from "../types/library";

// ApiError carries the HTTP status so callers can react specifically — most
// importantly to 409 Conflict, after which the UI must refresh the unit's current
// membership because another operation may have changed authority.
export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, message: string, body: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
  get isConflict(): boolean {
    return this.status === 409;
  }
  get isNotFound(): boolean {
    return this.status === 404;
  }
}

// NetworkError means no HTTP response was received (connection refused, reset,
// or dropped). For a write request the outcome is therefore UNKNOWN: the server
// may or may not have stored it. Callers must say so instead of reporting a
// failure, and must never resubmit automatically.
// `timedOut` marks a read that was given up after READ_TIMEOUT_MS.
export class NetworkError extends Error {
  readonly method: string;
  readonly timedOut: boolean;
  constructor(method: string, timedOut = false) {
    super(timedOut ? "no response from the server in time (timed out)" : "no response from the server (network error)");
    this.name = "NetworkError";
    this.method = method;
    this.timedOut = timedOut;
  }
}

// A read (GET) that has not answered after this long is given up, so a phone
// on a bad connection says so instead of waiting without end. Writes have no
// timeout: a provider call may take long, and giving up would only make its
// outcome unknown.
export const READ_TIMEOUT_MS = 45_000;

// fetchOrNetworkError sends one request; no response (or a read past
// READ_TIMEOUT_MS) is a NetworkError, and the page's connection state follows.
export async function fetchOrNetworkError(fetchImpl: typeof fetch, url: string, init: RequestInit, method: string): Promise<Response> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  if (method === "GET" && typeof AbortController !== "undefined") {
    const abort = new AbortController();
    init = { ...init, signal: abort.signal };
    timer = setTimeout(() => {
      timedOut = true;
      abort.abort();
    }, READ_TIMEOUT_MS);
  }
  try {
    const res = await fetchImpl(url, init);
    noteConnection("ok");
    return res;
  } catch (e) {
    // A read the page itself gave up (a closed table) says nothing about the connection.
    if (timedOut || (e as { name?: string } | null)?.name !== "AbortError") noteConnection("lost");
    throw new NetworkError(method, timedOut);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

// RawJsonBody sends a JSON document exactly as the user supplied it, so the
// backend (not the browser) validates its content, unknown fields, and trailing
// data, exactly as for the capture CLI.
class RawJsonBody {
  constructor(readonly text: string) {}
}

// The base prefix: the proxied "/api" unless a build sets VITE_FLH_API_BASE (a
// same-origin path, checked by vite.config.ts).
const BASE = import.meta.env.VITE_FLH_API_BASE || "/api";

// request performs a fetch and decodes JSON, translating non-2xx responses into a
// typed ApiError whose message prefers the backend's {"error": "..."} field.
async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  fetchImpl: typeof fetch = fetch,
  operationId?: string,
): Promise<T> {
  const init: RequestInit = { method, headers: {} };
  if (operationId) (init.headers as Record<string, string>)["Idempotency-Key"] = operationId;
  if (body !== undefined) {
    (init.headers as Record<string, string>)["Content-Type"] = "application/json";
    init.body = body instanceof RawJsonBody ? body.text : JSON.stringify(body);
  }
  const res = await fetchOrNetworkError(fetchImpl, `${BASE}${path}`, init, method);
  noteAccess(res.status, method);

  // 204 or empty body: return undefined as T.
  const text = await res.text();
  let parsed: unknown = undefined;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!res.ok) {
    const message =
      parsed && typeof parsed === "object" && "error" in parsed
        ? String((parsed as { error: unknown }).error)
        : `request failed with status ${res.status}`;
    throw new ApiError(res.status, message, parsed);
  }
  return parsed as T;
}

// ---- read endpoints ----

// LearningRecordQuery selects one page of the read-only learning inventory. The
// state and effective-category filters and the cursor are passed through
// unchanged; the backend validates them, matches the category against the
// effective interpretation, and owns the page-size bounds.
export interface LearningRecordQuery {
  state?: LearningRecordState;
  category?: string;
  // Literal text over the learner's original input and context (FLH-090).
  q?: string;
  limit?: number;
  beforeEntryId?: number;
}

// listLearningRecords reads one page of GET /learning-records (newest first). The
// returned cursor is passed back as beforeEntryId to read the next, older page.
export async function listLearningRecords(
  query: LearningRecordQuery = {},
  fetchImpl: typeof fetch = fetch,
): Promise<LearningRecordPage> {
  const params = new URLSearchParams();
  if (query.state) params.set("state", query.state);
  if (query.category) params.set("category", query.category);
  if (query.q) params.set("q", query.q);
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  if (query.beforeEntryId !== undefined) params.set("before_entry_id", String(query.beforeEntryId));
  const q = params.toString();
  const data = await request<LearningRecordPage>(
    "GET",
    `/learning-records${q ? `?${q}` : ""}`,
    undefined,
    fetchImpl,
  );
  return { records: data.records ?? [], next_before_entry_id: data.next_before_entry_id ?? null };
}

// getLearningRecordsSummary reads the totals over every entry (GET
// /learning-records/summary); the page's filters do not apply to it.
export function getLearningRecordsSummary(fetchImpl: typeof fetch = fetch): Promise<LearningRecordsSummary> {
  return request<LearningRecordsSummary>("GET", "/learning-records/summary", undefined, fetchImpl);
}

// The most records one GET /learning-records/export answers (the backend's bound).
export const RECORDS_EXPORT_LIMIT = 5000;

// learningRecordsExportUrl is the download link for the JSONL export of the
// records that match a list query's filters. Newest first, up to the bound; the
// cursor is not part of it.
export function learningRecordsExportUrl(query: Pick<LearningRecordQuery, "state" | "category" | "q"> = {}): string {
  const params = new URLSearchParams();
  if (query.state) params.set("state", query.state);
  if (query.category) params.set("category", query.category);
  if (query.q) params.set("q", query.q);
  params.set("limit", String(RECORDS_EXPORT_LIMIT));
  return `${BASE}/learning-records/export?${params}`;
}

// PRIOR_QUESTION_MAX is the longest text GET /prior-questions accepts, in
// characters (code points).
export const PRIOR_QUESTION_MAX = 500;

// findPriorQuestions reads the earlier records closest to a new question
// (FLH-158). Read-only; the text is not stored.
export function findPriorQuestions(text: string, fetchImpl: typeof fetch = fetch): Promise<PriorQuestions> {
  return request<PriorQuestions>("GET", `/prior-questions?${new URLSearchParams({ q: text })}`, undefined, fetchImpl);
}

// getEntry reads the learner-authored source record (original input and context).
export function getEntry(entryId: number, fetchImpl: typeof fetch = fetch): Promise<Entry> {
  return request<Entry>("GET", `/entries/${entryId}`, undefined, fetchImpl);
}

// listAnalyses reads every immutable analysis version for an entry, oldest first.
export async function listAnalyses(entryId: number, fetchImpl: typeof fetch = fetch): Promise<Analysis[]> {
  const data = await request<{ analyses: Analysis[] }>("GET", `/entries/${entryId}/analyses`, undefined, fetchImpl);
  return data.analyses ?? [];
}

// getEffectiveAnalysis reads the backend-resolved interpretation of one analysis
// (original values plus its latest feedback). The frontend never recomputes it.
export function getEffectiveAnalysis(analysisId: number, fetchImpl: typeof fetch = fetch): Promise<EffectiveAnalysis> {
  return request<EffectiveAnalysis>("GET", `/analyses/${analysisId}/effective`, undefined, fetchImpl);
}

// listReviewableUnits returns current-extraction units with no CURRENT SAME
// membership that are not effectively INVALID. Optionally scoped to one entry.
export async function listReviewableUnits(
  entryId?: number,
  fetchImpl: typeof fetch = fetch,
): Promise<ReviewableUnit[]> {
  const q = entryId ? `?entry_id=${entryId}` : "";
  const data = await request<{ reviewable_units: ReviewableUnit[] }>(
    "GET",
    `/reviewable-units${q}`,
    undefined,
    fetchImpl,
  );
  return data.reviewable_units ?? [];
}

// ReviewQueuePageQuery selects one bounded page of the review queue (FLH-090).
// after continues from an opaque cursor; fromUnitId starts at that unit's queue
// position (inclusive) even if it is no longer reviewable. They are exclusive.
export interface ReviewQueuePageQuery {
  entryId?: number;
  limit?: number;
  after?: string;
  fromUnitId?: number;
}

// listReviewableUnitsPage reads one page of GET /reviewable-units with the paged
// contract. Eligibility, order and page bounds are backend-owned.
export async function listReviewableUnitsPage(
  query: ReviewQueuePageQuery = {},
  fetchImpl: typeof fetch = fetch,
): Promise<ReviewableUnitPage> {
  const params = new URLSearchParams();
  if (query.entryId !== undefined) params.set("entry_id", String(query.entryId));
  params.set("limit", String(query.limit ?? 50));
  if (query.after !== undefined) params.set("after", query.after);
  if (query.fromUnitId !== undefined) params.set("from_unit_id", String(query.fromUnitId));
  const data = await request<ReviewableUnitPage>("GET", `/reviewable-units?${params.toString()}`, undefined, fetchImpl);
  return {
    reviewable_units: data.reviewable_units ?? [],
    next_cursor: data.next_cursor ?? null,
    limit: data.limit,
  };
}

// listConcepts reads the existing durable-concept catalog. The annotation UI uses
// it only for reviewer-visible discovery; this read creates no resolution evidence.
export async function listConcepts(fetchImpl: typeof fetch = fetch): Promise<Concept[]> {
  const data = await request<{ concepts: Concept[] }>("GET", "/concepts", undefined, fetchImpl);
  return data.concepts ?? [];
}

// ---- Knowledge Library (read-only; the backend owns matching, ordering, limits) ----

// searchLibrary searches (non-empty q) or browses (empty q) Concepts.
export function searchLibrary(query: LibraryQuery, fetchImpl: typeof fetch = fetch): Promise<LibrarySearch> {
  const params = new URLSearchParams();
  if (query.q.trim()) params.set("q", query.q.trim());
  if (query.state !== "all") params.set("state", query.state);
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  const qs = params.toString();
  return request<LibrarySearch>("GET", `/knowledge-library/concepts${qs ? `?${qs}` : ""}`, undefined, fetchImpl);
}

// semanticSearchLibrary runs the opt-in FLH-040 semantic search. It needs a
// non-empty query and never falls back to keyword search: a server without a
// semantic index answers with an explicit error.
export function semanticSearchLibrary(query: LibraryQuery, fetchImpl: typeof fetch = fetch): Promise<SemanticSearch> {
  const params = new URLSearchParams({ q: query.q.trim() });
  if (query.state !== "all") params.set("state", query.state);
  return request<SemanticSearch>("GET", `/knowledge-library/semantic-search?${params.toString()}`, undefined, fetchImpl);
}

// hybridSearchLibrary runs the explicit FLH-071 hybrid search. The server fuses
// keyword and semantic rankings; without semantic search it answers with an
// explicit error and never returns keyword results alone.
export function hybridSearchLibrary(query: LibraryQuery, fetchImpl: typeof fetch = fetch): Promise<HybridSearch> {
  const params = new URLSearchParams({ q: query.q.trim() });
  if (query.state !== "all") params.set("state", query.state);
  return request<HybridSearch>("GET", `/knowledge-library/hybrid-search?${params.toString()}`, undefined, fetchImpl);
}

// ---- FLH-073 read-only public demo ----

export function getPublicDemo(fetchImpl: typeof fetch = fetch): Promise<PublicDemoInfo> {
  return request<PublicDemoInfo>("GET", "/knowledge-library/demo", undefined, fetchImpl);
}

function presetParams(query: LibraryQuery): string {
  const params = new URLSearchParams({ preset: query.preset ?? "" });
  if (query.state !== "all") params.set("state", query.state);
  return params.toString();
}

// The demo's semantic and hybrid routes take a preset id, never free text.
export function demoSemanticSearch(query: LibraryQuery, fetchImpl: typeof fetch = fetch): Promise<SemanticSearch> {
  return request<SemanticSearch>("GET", `/knowledge-library/demo/semantic-search?${presetParams(query)}`, undefined, fetchImpl);
}

export function demoHybridSearch(query: LibraryQuery, fetchImpl: typeof fetch = fetch): Promise<HybridSearch> {
  return request<HybridSearch>("GET", `/knowledge-library/demo/hybrid-search?${presetParams(query)}`, undefined, fetchImpl);
}

export function getLibraryConcept(conceptId: number, fetchImpl: typeof fetch = fetch): Promise<LibraryConcept> {
  return request<LibraryConcept>("GET", `/knowledge-library/concepts/${conceptId}`, undefined, fetchImpl);
}

export function getLibraryUnitSource(unitId: number, fetchImpl: typeof fetch = fetch): Promise<LibrarySource> {
  return request<LibrarySource>("GET", `/knowledge-library/units/${unitId}/source`, undefined, fetchImpl);
}

// listEffectiveAnnotations reads every unit from the current extraction(s) with
// its backend-derived M11-A effective annotation. Filtering stays client-side.
export async function listEffectiveAnnotations(
  fetchImpl: typeof fetch = fetch,
): Promise<EffectiveAnnotationItem[]> {
  const data = await request<{ effective_annotations: EffectiveAnnotationItem[] }>(
    "GET",
    "/effective-annotations",
    undefined,
    fetchImpl,
  );
  return data.effective_annotations ?? [];
}

// getAnnotationDatasetQuality reads the backend-owned M11-D structural quality
// report. The frontend does not infer validity or rebuild any of its counts.
export function getAnnotationDatasetQuality(
  fetchImpl: typeof fetch = fetch,
): Promise<AnnotationDatasetQualityReport> {
  return request<AnnotationDatasetQualityReport>(
    "GET",
    "/annotation-dataset/v1/quality",
    undefined,
    fetchImpl,
  );
}

// getRetrievalComparison reads the compact M13-A0 report in its backend-provided
// row order. The frontend does not select retrievers or calculate metrics.
export function getRetrievalComparison(
  fetchImpl: typeof fetch = fetch,
): Promise<RetrievalComparisonReport> {
  return request<RetrievalComparisonReport>(
    "GET",
    "/retrieval-comparison/v1",
    undefined,
    fetchImpl,
  );
}

// getEffectiveAnnotation reads one unit and its effective annotation projection.
// It is exposed for focused inspection without creating annotation authority.
export function getEffectiveAnnotation(
  unitId: number,
  fetchImpl: typeof fetch = fetch,
): Promise<EffectiveAnnotationItem> {
  return request<EffectiveAnnotationItem>(
    "GET",
    `/knowledge-units/${unitId}/effective-annotation`,
    undefined,
    fetchImpl,
  );
}

// resolveUnit runs the deterministic resolver for a unit (records nothing) so the
// UI can show any exact-signature candidate concept.
export function resolveUnit(unitId: number, fetchImpl: typeof fetch = fetch): Promise<ResolutionOutcome> {
  return request<ResolutionOutcome>("GET", `/knowledge-units/${unitId}/concept-resolution`, undefined, fetchImpl);
}

// getCurrentMembership reads the CURRENT SAME membership from the projection. This
// is the ONLY authority for current membership; never infer it from history.
export function getCurrentMembership(unitId: number, fetchImpl: typeof fetch = fetch): Promise<MembershipEnvelope> {
  return request<MembershipEnvelope>("GET", `/knowledge-units/${unitId}/concept-membership`, undefined, fetchImpl);
}

// getConcept returns a concept with its full append-only event history.
export function getConcept(conceptId: number, fetchImpl: typeof fetch = fetch): Promise<ConceptView> {
  return request<ConceptView>("GET", `/concepts/${conceptId}`, undefined, fetchImpl);
}

// ---- capture, analysis, and extraction workflow ----

// importCapture posts one learning_capture_v1 document unchanged to POST /captures.
// HTTP 201 (new) and 200 (identical replay) both resolve; `created` tells them
// apart. 400/409/422 reject with an ApiError carrying the backend message.
export function importCapture(rawJson: string, fetchImpl: typeof fetch = fetch): Promise<CaptureResult> {
  return request<CaptureResult>("POST", "/captures", new RawJsonBody(rawJson), fetchImpl);
}

// getCaptureReceipt reads a stored capture receipt; 404 means it is not stored.
export function getCaptureReceipt(captureId: string, fetchImpl: typeof fetch = fetch): Promise<CaptureReceipt> {
  return request<CaptureReceipt>("GET", `/captures/${encodeURIComponent(captureId)}`, undefined, fetchImpl);
}

// createAnalysis explicitly asks the server's configured analyzer for a new,
// immutable analysis version. Not idempotent: every success appends a version.
export function createAnalysis(entryId: number, fetchImpl: typeof fetch = fetch): Promise<Analysis> {
  return request<Analysis>("POST", `/entries/${entryId}/analysis`, undefined, fetchImpl);
}

// createExtraction explicitly asks the configured (possibly billed) extractor for
// a new extraction version. Not idempotent; eligibility is decided by the backend.
export function createExtraction(entryId: number, fetchImpl: typeof fetch = fetch): Promise<Extraction> {
  return request<Extraction>("POST", `/entries/${entryId}/extractions`, undefined, fetchImpl);
}

// listExtractions reads every stored extraction version for an entry.
export async function listExtractions(entryId: number, fetchImpl: typeof fetch = fetch): Promise<Extraction[]> {
  const data = await request<{ extractions: Extraction[] }>("GET", `/entries/${entryId}/extractions`, undefined, fetchImpl);
  return data.extractions ?? [];
}

// getCurrentExtraction reads which extraction the backend treats as current.
export function getCurrentExtraction(entryId: number, fetchImpl: typeof fetch = fetch): Promise<CurrentExtraction> {
  return request<CurrentExtraction>("GET", `/entries/${entryId}/current-extraction`, undefined, fetchImpl);
}

// listFeedback reads every immutable feedback record for one analysis, in the
// backend's order (oldest first). 404 means the analysis does not exist.
export async function listFeedback(analysisId: number, fetchImpl: typeof fetch = fetch): Promise<Feedback[]> {
  const data = await request<{ feedback: Feedback[] }>("GET", `/analyses/${analysisId}/feedback`, undefined, fetchImpl);
  return data.feedback ?? [];
}

// createFeedback appends one human judgment to an analysis. It never changes the
// analysis or the entry; the latest feedback decides the effective interpretation.
export function createFeedback(
  analysisId: number,
  feedback: NewFeedback,
  fetchImpl: typeof fetch = fetch,
): Promise<Feedback> {
  return request<Feedback>("POST", `/analyses/${analysisId}/feedback`, feedback, fetchImpl);
}

// setCurrentExtraction explicitly pins one stored extraction version as the
// entry's current extraction (PUT /entries/{id}/current-extraction). The 200 body
// is built from the request (selection_mode "pinned"), not read back; callers
// must re-read with getCurrentExtraction before presenting the stored state. 422
// means the version does not exist or belongs to another entry.
export function setCurrentExtraction(
  entryId: number,
  extractionId: number,
  fetchImpl: typeof fetch = fetch,
): Promise<CurrentExtraction> {
  return request<CurrentExtraction>(
    "PUT",
    `/entries/${entryId}/current-extraction`,
    { extraction_id: extractionId },
    fetchImpl,
  );
}

// clearCurrentExtraction removes an explicit selection (DELETE
// /entries/{id}/current-extraction) so the backend resumes automatic latest
// selection. It deletes no extraction, unit, or label and runs no extraction.
// Repeating it is harmless (200); callers still re-read to present stored state.
export function clearCurrentExtraction(entryId: number, fetchImpl: typeof fetch = fetch): Promise<CurrentExtraction> {
  return request<CurrentExtraction>("DELETE", `/entries/${entryId}/current-extraction`, undefined, fetchImpl);
}

// getLearningRecord re-reads one inventory row through the existing cursor: the
// inventory is ordered by entry_id descending and before_entry_id is exclusive,
// so the first row before entryId + 1 is that entry. Returns null if absent.
export async function getLearningRecord(entryId: number, fetchImpl: typeof fetch = fetch) {
  const page = await listLearningRecords({ limit: 1, beforeEntryId: entryId + 1 }, fetchImpl);
  const record = page.records[0];
  return record && record.entry_id === entryId ? record : null;
}

// ---- decision endpoints (the seven explicit human actions) ----

// resolveSame records an explicit human SAME for a unit that has NO current SAME
// membership. A 409 means it already has one — the caller should reassign instead.
export function resolveSame(unitId: number, conceptId: number, fetchImpl: typeof fetch = fetch): Promise<UnitConceptLink> {
  return request<UnitConceptLink>(
    "POST",
    `/knowledge-units/${unitId}/concept-links/same`,
    { concept_id: conceptId },
    fetchImpl,
  );
}

// reassignSame is the explicit human correction that MOVES an existing current SAME
// membership to a different concept. Used instead of create+seed whenever the unit
// already has a membership.
export function reassignSame(unitId: number, conceptId: number, fetchImpl: typeof fetch = fetch): Promise<UnitConceptLink> {
  return request<UnitConceptLink>(
    "PUT",
    `/knowledge-units/${unitId}/concept-membership`,
    { concept_id: conceptId },
    fetchImpl,
  );
}

// createConcept creates a new durable concept from a reviewed identity, atomically
// seeding SAME for an unresolved unit when seedUnitId is given with linkSeedAsSame.
// This ESTABLISHES membership only for an unresolved unit; it never reassigns.
export function createConcept(
  identity: ConceptIdentity,
  seedUnitId: number | null,
  linkSeedAsSame: boolean,
  fetchImpl: typeof fetch = fetch,
): Promise<{ concept: Concept; link: UnitConceptLink | null }> {
  return request<{ concept: Concept; link: UnitConceptLink | null }>(
    "POST",
    `/concepts`,
    { identity, seed_unit_id: seedUnitId, link_seed_as_same: linkSeedAsSame },
    fetchImpl,
  );
}

// recordRelation records a non-membership BROADER/NARROWER/RELATED decision. It does
// NOT make the unit a SAME member of the concept.
export function recordRelation(
  unitId: number,
  conceptId: number,
  relation: RelationKind,
  fetchImpl: typeof fetch = fetch,
  operationId?: string,
): Promise<UnitConceptLink> {
  return request<UnitConceptLink>(
    "POST",
    `/knowledge-units/${unitId}/concept-links/relation`,
    { concept_id: conceptId, relation },
    fetchImpl,
    operationId,
  );
}

// rejectSameMembership records a membership-LEVEL correction: it clears the unit's
// CURRENT SAME membership and preserves the rejection as immutable negative evidence.
// It is a no-op (null link) when the unit is already unresolved, so it cannot express
// "this candidate is invalid" for a never-resolved unit — that is markUnitInvalid.
// Kept available as an explicit membership-clear action, distinct from INVALID.
export function rejectSameMembership(
  unitId: number,
  fetchImpl: typeof fetch = fetch,
): Promise<{ unit_id: number; current_membership: null; link: UnitConceptLink | null }> {
  return request<{ unit_id: number; current_membership: null; link: UnitConceptLink | null }>(
    "POST",
    `/knowledge-units/${unitId}/concept-membership/reject`,
    undefined,
    fetchImpl,
  );
}

// markUnitInvalid records the unit-LEVEL INVALID judgment: the KnowledgeUnit itself is
// an invalid candidate for concept resolution. Unlike rejectSameMembership it works
// for a freshly extracted, never-resolved unit (no membership required), and it also
// atomically clears any current SAME membership so the unit is never both SAME and
// invalid. This is the primary INVALID action. Reversible via restoreUnit.
export function markUnitInvalid(unitId: number, fetchImpl: typeof fetch = fetch): Promise<MarkInvalidResponse> {
  return request<MarkInvalidResponse>("POST", `/knowledge-units/${unitId}/invalid`, undefined, fetchImpl);
}

// restoreUnit withdraws a prior INVALID judgment, returning the unit to the review
// queue. It never deletes the historical judgment and never recreates a cleared SAME
// membership. Idempotent (null judgment) when the unit is not currently invalid.
export function restoreUnit(unitId: number, fetchImpl: typeof fetch = fetch): Promise<MarkInvalidResponse> {
  return request<MarkInvalidResponse>("POST", `/knowledge-units/${unitId}/invalid/restore`, undefined, fetchImpl);
}

// getUnitInvalid reads the effective invalid state plus the full append-only judgment
// history for a unit.
export function getUnitInvalid(unitId: number, fetchImpl: typeof fetch = fetch): Promise<UnitInvalidEnvelope> {
  return request<UnitInvalidEnvelope>("GET", `/knowledge-units/${unitId}/invalid`, undefined, fetchImpl);
}

// listDistinctions reads every DISTINCT event recorded for a unit (append-only
// history, not the collapsed effective view), so a reviewer can check whether a
// specific DISTINCT write was stored.
export async function listDistinctions(unitId: number, fetchImpl: typeof fetch = fetch): Promise<UnitDistinction[]> {
  const data = await request<{ unit_id: number; distinctions: UnitDistinction[] }>(
    "GET",
    `/knowledge-units/${unitId}/concept-distinctions`,
    undefined,
    fetchImpl,
  );
  return data.distinctions ?? [];
}

// recordDistinction records an explicit DISTINCT negative pair: the unit is NOT the
// same learning identity as the concept. It creates no membership and no relation and
// never changes SAME membership, so the unit stays reviewable and the reviewer can
// then pick another concept, create a NEW one, or mark the unit INVALID.
export function recordDistinction(
  unitId: number,
  conceptId: number,
  fetchImpl: typeof fetch = fetch,
  operationId?: string,
): Promise<UnitDistinction> {
  return request<UnitDistinction>(
    "POST",
    `/knowledge-units/${unitId}/concept-distinctions`,
    { concept_id: conceptId },
    fetchImpl,
    operationId,
  );
}

export type AnnotationOperationReceipt = {
  schema_version: "annotation_operation_v1";
  id: string;
  state: "committed";
  request: { action: "distinct" | "relation"; unit_id: number; concept_id: number; relation?: RelationKind };
  status: 201;
  result: UnitConceptLink | UnitDistinction;
};
export function getAnnotationOperation(id: string, fetchImpl: typeof fetch = fetch): Promise<AnnotationOperationReceipt> {
  return request("GET", `/annotation-operations/${encodeURIComponent(id)}`, undefined, fetchImpl);
}

// ---- FLH-097 advisory Concept suggestions ----

// getSuggestionOverview reads whether suggestions are enabled, the fixed limits
// and recent runs. Read-only; no provider call.
export function getSuggestionOverview(fetchImpl: typeof fetch = fetch): Promise<SuggestionOverview> {
  return request<SuggestionOverview>("GET", "/concept-suggestion-runs", undefined, fetchImpl);
}

export function getSuggestionRun(runId: number, fetchImpl: typeof fetch = fetch): Promise<SuggestionRun> {
  return request<SuggestionRun>("GET", `/concept-suggestion-runs/${runId}`, undefined, fetchImpl);
}

// getSuggestionRunByOperation looks a request up by its key. 404 means nothing is
// committed under it; it never means canceled.
export function getSuggestionRunByOperation(operationId: string, fetchImpl: typeof fetch = fetch): Promise<SuggestionRun> {
  return request<SuggestionRun>("GET", `/concept-suggestion-runs/operations/${encodeURIComponent(operationId)}`, undefined, fetchImpl);
}

// createSuggestionRun is the only call that may contact the provider. The key
// must be stored before sending; a failed provider call answers 502/504 with the
// stored failed run in the error body.
export function createSuggestionRun(unitIds: number[], operationId: string, fetchImpl: typeof fetch = fetch): Promise<SuggestionRun> {
  return request<SuggestionRun>("POST", "/concept-suggestion-runs", { unit_ids: unitIds }, fetchImpl, operationId);
}

// confirmSuggestion records the explicit human SAME for one suggested item. A
// repeated confirmation replays the original event.
export function confirmSuggestion(itemId: number, conceptId: number, fetchImpl: typeof fetch = fetch): Promise<SuggestionConfirmResult> {
  return request<SuggestionConfirmResult>("POST", `/concept-suggestion-items/${itemId}/confirm`, { concept_id: conceptId }, fetchImpl);
}

// ---- Exam Listening Lesson v1 (private workbench) ----

// listListening lists saved materials with their transcript and latest
// exercise status (no answers). It never calls a provider.
export function listListening(fetchImpl: typeof fetch = fetch): Promise<ListeningList> {
  return request<ListeningList>("GET", "/listening/materials", undefined, fetchImpl);
}

// getListening reads one lesson: material, latest transcript and every stored
// exercise attempt. It never calls a provider.
export function getListening(materialId: number, fetchImpl: typeof fetch = fetch): Promise<ListeningLesson> {
  return request<ListeningLesson>("GET", `/listening/materials/${materialId}`, undefined, fetchImpl);
}

// createListening saves a YouTube link, a title and an optional transcript.
// The server validates the link as text and never fetches it.
export function createListening(
  input: { source_url: string; title: string; transcript: string },
  fetchImpl: typeof fetch = fetch,
): Promise<ListeningLesson> {
  return request<ListeningLesson>("POST", "/listening/materials", input, fetchImpl);
}

// addListeningTranscript stores the next transcript version for a material.
export function addListeningTranscript(materialId: number, transcript: string, fetchImpl: typeof fetch = fetch): Promise<ListeningLesson> {
  return request<ListeningLesson>("POST", `/listening/materials/${materialId}/transcripts`, { transcript }, fetchImpl);
}

// prepareListeningExercise is the explicit Prepare button: one provider call
// under the caller's key. Resending the same key after a lost response returns
// the stored attempt instead of calling again. confirmUnknownRetry acknowledges
// that the previous attempt's outcome is unknown (it may have been billed).
// Failures (502/504) and refusals (409 with a code) carry the stored attempt.
export function prepareListeningExercise(
  materialId: number,
  operationId: string,
  confirmUnknownRetry = false,
  fetchImpl: typeof fetch = fetch,
): Promise<ListeningPreparationResult> {
  return request<ListeningPreparationResult>(
    "POST",
    `/listening/materials/${materialId}/exercises`,
    confirmUnknownRetry ? { confirm_unknown_retry: true } : undefined,
    fetchImpl,
    operationId,
  );
}

// getListeningPreparation looks an attempt up by its key. 404 means nothing is
// recorded under it yet; it never proves the request was not received.
export function getListeningPreparation(operationId: string, fetchImpl: typeof fetch = fetch): Promise<ListeningPreparationResult> {
  return request<ListeningPreparationResult>("GET", `/listening/preparations/${encodeURIComponent(operationId)}`, undefined, fetchImpl);
}

// listListeningScripts lists the embedded authored listening scripts (titles
// and counts only) and whether each is imported.
export function listListeningScripts(fetchImpl: typeof fetch = fetch): Promise<ListeningScripts> {
  return request<ListeningScripts>("GET", "/listening/scripts", undefined, fetchImpl);
}

// importListeningScript imports one authored script with its authored
// questions; no model call. Importing it again returns the same lesson (200).
export function importListeningScript(scriptId: string, fetchImpl: typeof fetch = fetch): Promise<ListeningLesson> {
  return request<ListeningLesson>("POST", `/listening/scripts/${encodeURIComponent(scriptId)}`, undefined, fetchImpl);
}

// getListeningScriptUpdate compares an imported script's current revision with
// the server's pack. It only reads.
export function getListeningScriptUpdate(materialId: number, fetchImpl: typeof fetch = fetch): Promise<ListeningScriptUpdatePreview> {
  return request<ListeningScriptUpdatePreview>("GET", `/listening/materials/${materialId}/script-update`, undefined, fetchImpl);
}

// updateListeningScript confirms the preview the learner read: it appends the
// next revision. Sending the same confirmation again (after a lost response,
// or from a second tab) never adds a second revision: the server replays.
// 409 stale_preview carries a fresh preview in the error body.
export function updateListeningScript(
  materialId: number,
  fromRevision: number,
  packFingerprint: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ListeningScriptUpdateResult> {
  return request<ListeningScriptUpdateResult>(
    "POST",
    `/listening/materials/${materialId}/script-update`,
    { from_revision: fromRevision, pack_fingerprint: packFingerprint },
    fetchImpl,
  );
}

// getListeningScriptRevision reads one revision of an imported script.
export function getListeningScriptRevision(materialId: number, revision: number, fetchImpl: typeof fetch = fetch): Promise<ListeningScriptRevisionView> {
  return request<ListeningScriptRevisionView>("GET", `/listening/materials/${materialId}/revisions/${revision}`, undefined, fetchImpl);
}

// ---- Portable learning history (private workbench) ----

const historyQuery = (o: HistoryExportOptions, format?: "text") => {
  const q = new URLSearchParams();
  if (o.transcripts) q.set("transcripts", "true");
  if (o.notes) q.set("notes", "true");
  if (o.entries) q.set("entries", "true");
  // The server refuses entry_texts without entries (400).
  if (o.entries && o.entryTexts) q.set("entry_texts", "true");
  if (o.vocabulary) q.set("vocabulary", "true");
  if (format) q.set("format", format);
  const s = q.toString();
  return s ? `?${s}` : "";
};

// getHistoryExportPreview says what an export with these options holds (read-only).
export function getHistoryExportPreview(o: HistoryExportOptions, fetchImpl: typeof fetch = fetch): Promise<HistoryExportPreview> {
  return request<HistoryExportPreview>("GET", `/learning-history/export-preview${historyQuery(o)}`, undefined, fetchImpl);
}

// historyExportUrl is the download link for the NDJSON export or its readable text copy.
export const historyExportUrl = (o: HistoryExportOptions, format?: "text") => `${BASE}/learning-history/export${historyQuery(o, format)}`;

// previewHistoryImport compares an export file with the stored records. It never writes.
export function previewHistoryImport(fileText: string, fetchImpl: typeof fetch = fetch): Promise<HistoryImportPreview> {
  return request<HistoryImportPreview>("POST", "/learning-history/import-preview", new RawJsonBody(fileText), fetchImpl);
}

// ---- Revision studio (private workbench) ----

// getListeningRevisions lists every stored revision of an imported script.
export function getListeningRevisions(materialId: number, fetchImpl: typeof fetch = fetch): Promise<ListeningRevisionHistory> {
  return request<ListeningRevisionHistory>("GET", `/listening/materials/${materialId}/revisions`, undefined, fetchImpl);
}

// compareListeningRevisions compares two stored revisions block by block. It only reads.
export function compareListeningRevisions(materialId: number, from: number, to: number, fetchImpl: typeof fetch = fetch): Promise<ListeningRevisionComparison> {
  return request<ListeningRevisionComparison>("GET", `/listening/materials/${materialId}/revision-compare?from=${from}&to=${to}`, undefined, fetchImpl);
}

// getListeningRestorePreview reads what restoring a revision would change. It only reads.
export function getListeningRestorePreview(materialId: number, revision: number, fetchImpl: typeof fetch = fetch): Promise<ListeningRestorePreview> {
  return request<ListeningRestorePreview>("GET", `/listening/materials/${materialId}/restore?revision=${revision}`, undefined, fetchImpl);
}

// restoreListeningRevision confirms a restore preview: the target's content is
// appended as the next revision. A resend replays; 409 stale_preview carries a
// fresh preview in the error body.
export function restoreListeningRevision(
  materialId: number,
  fromRevision: number,
  revision: number,
  fingerprint: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ListeningRestoreResult> {
  return request<ListeningRestoreResult>("POST", `/listening/materials/${materialId}/restore`, { from_revision: fromRevision, revision, fingerprint }, fetchImpl);
}

// ---- Daily Listening (pull, prepare, notify) ----

// getListeningDaily reads the settings, today's use of the daily cap and the
// last pull. It calls no outside service.
export function getListeningDaily(fetchImpl: typeof fetch = fetch): Promise<ListeningDaily> {
  return request<ListeningDaily>("GET", "/listening/daily", undefined, fetchImpl);
}

// pullListening is "Pull now": the same pull the operator command runs. 409
// (code busy) means another pull is running and nothing was started.
export function pullListening(operationId: string, fetchImpl: typeof fetch = fetch): Promise<ListeningPullRun> {
  return request<ListeningPullRun>("POST", "/listening/pull", undefined, fetchImpl, operationId);
}

// getListeningPullRun looks a pull up by its key (404: nothing recorded yet).
export function getListeningPullRun(operationId: string, fetchImpl: typeof fetch = fetch): Promise<ListeningPullRun> {
  return request<ListeningPullRun>("GET", `/listening/pull-runs/${encodeURIComponent(operationId)}`, undefined, fetchImpl);
}

// retryListeningNotification explicitly sends a failed or unknown notification
// again. confirmUnknownRetry is required after an unknown outcome.
export function retryListeningNotification(
  exerciseId: number,
  operationId: string,
  confirmUnknownRetry = false,
  fetchImpl: typeof fetch = fetch,
): Promise<ListeningNotification> {
  return request<ListeningNotification>(
    "POST",
    `/listening/exercises/${exerciseId}/notifications`,
    confirmUnknownRetry ? { confirm_unknown_retry: true } : undefined,
    fetchImpl,
    operationId,
  );
}

// getListeningNotification looks a send attempt up by its key.
export function getListeningNotification(operationId: string, fetchImpl: typeof fetch = fetch): Promise<ListeningNotification> {
  return request<ListeningNotification>("GET", `/listening/notifications/${encodeURIComponent(operationId)}`, undefined, fetchImpl);
}

// ---- Exam Reading v1 (private workbench) ----

// listReading lists saved reading lessons with their derived state.
export function listReading(fetchImpl: typeof fetch = fetch): Promise<ReadingList> {
  return request<ReadingList>("GET", "/reading/lessons", undefined, fetchImpl);
}

// getReading reads one lesson: the latest passage version, every exercise and attempt.
export function getReading(lessonId: number, fetchImpl: typeof fetch = fetch): Promise<ReadingLessonView> {
  return request<ReadingLessonView>("GET", `/reading/lessons/${lessonId}`, undefined, fetchImpl);
}

// getReadingAskedMarks reads the structures the learner asked about, marked in the
// lesson's latest passage. Read-only; requested only once the learner turns the
// switch on.
export function getReadingAskedMarks(lessonId: number, fetchImpl: typeof fetch = fetch): Promise<ReadingAskedMarks> {
  return request<ReadingAskedMarks>("GET", `/reading/lessons/${lessonId}/asked-marks`, undefined, fetchImpl);
}

// createReading saves a title, a French passage and an optional https link (never fetched).
export function createReading(
  input: { title: string; text: string; source_url: string },
  fetchImpl: typeof fetch = fetch,
): Promise<ReadingLessonView> {
  return request<ReadingLessonView>("POST", "/reading/lessons", input, fetchImpl);
}

// listReadingExamples lists the embedded authored pack (titles only).
export function listReadingExamples(fetchImpl: typeof fetch = fetch): Promise<ReadingExamples> {
  return request<ReadingExamples>("GET", "/reading/examples", undefined, fetchImpl);
}

// importReadingExample imports one authored passage with its reviewed exercise;
// no model call. Importing it again returns the existing lesson.
export function importReadingExample(passageId: string, fetchImpl: typeof fetch = fetch): Promise<ReadingLessonView> {
  return request<ReadingLessonView>("POST", `/reading/examples/${encodeURIComponent(passageId)}`, undefined, fetchImpl);
}

// prepareReadingExercise is the one explicit provider call, under the caller's
// key (the Listening contract): resending the same key replays the attempt.
export function prepareReadingExercise(
  lessonId: number,
  operationId: string,
  confirmUnknownRetry = false,
  fetchImpl: typeof fetch = fetch,
): Promise<ReadingPreparationResult> {
  return request<ReadingPreparationResult>(
    "POST",
    `/reading/lessons/${lessonId}/exercises`,
    confirmUnknownRetry ? { confirm_unknown_retry: true } : undefined,
    fetchImpl,
    operationId,
  );
}

// getReadingPreparation looks an attempt up by its key (404: nothing recorded yet).
export function getReadingPreparation(operationId: string, fetchImpl: typeof fetch = fetch): Promise<ReadingPreparationResult> {
  return request<ReadingPreparationResult>("GET", `/reading/preparations/${encodeURIComponent(operationId)}`, undefined, fetchImpl);
}

// ---- Exam Writing v1 (private workbench) ----

// listWritingPrompts lists the authored practice tasks.
export function listWritingPrompts(fetchImpl: typeof fetch = fetch): Promise<WritingPrompts> {
  return request<WritingPrompts>("GET", "/writing/prompts", undefined, fetchImpl);
}

// startWritingPrompt starts (or reopens) the task for an authored prompt.
export function startWritingPrompt(promptId: string, fetchImpl: typeof fetch = fetch): Promise<WritingTaskView> {
  return request<WritingTaskView>("POST", `/writing/prompts/${encodeURIComponent(promptId)}`, undefined, fetchImpl);
}

// listWritingTasks lists saved tasks.
export function listWritingTasks(fetchImpl: typeof fetch = fetch): Promise<{ tasks: WritingTaskSummary[] }> {
  return request<{ tasks: WritingTaskSummary[] }>("GET", "/writing/tasks", undefined, fetchImpl);
}

// createWritingTask saves the learner's own task.
export function createWritingTask(
  input: { title: string; prompt: string; requirements: string[]; word_min?: number; word_max?: number },
  fetchImpl: typeof fetch = fetch,
): Promise<WritingTaskView> {
  return request<WritingTaskView>("POST", "/writing/tasks", input, fetchImpl);
}

// getWritingTask reads a task with every version, report and request.
export function getWritingTask(taskId: number, fetchImpl: typeof fetch = fetch): Promise<WritingTaskView> {
  return request<WritingTaskView>("GET", `/writing/tasks/${taskId}`, undefined, fetchImpl);
}

// saveWritingDraft saves the next immutable version. No provider call.
export function saveWritingDraft(taskId: number, text: string, fetchImpl: typeof fetch = fetch): Promise<WritingTaskView> {
  return request<WritingTaskView>("POST", `/writing/tasks/${taskId}/drafts`, { text }, fetchImpl);
}

// requestWritingFeedback is the one explicit provider call, for one version,
// under the caller's key (resending the same key replays it).
export function requestWritingFeedback(
  draftId: number,
  operationId: string,
  confirmUnknownRetry = false,
  fetchImpl: typeof fetch = fetch,
): Promise<WritingFeedbackResult> {
  return request<WritingFeedbackResult>(
    "POST",
    `/writing/drafts/${draftId}/feedback`,
    confirmUnknownRetry ? { confirm_unknown_retry: true } : undefined,
    fetchImpl,
    operationId,
  );
}

// getWritingFeedbackRequest looks a request up by its key (404: nothing recorded yet).
export function getWritingFeedbackRequest(operationId: string, fetchImpl: typeof fetch = fetch): Promise<WritingFeedbackResult> {
  return request<WritingFeedbackResult>("GET", `/writing/feedback-requests/${encodeURIComponent(operationId)}`, undefined, fetchImpl);
}

// ---- Speaking v1 (private workbench) ----

// listSpeakingPrompts lists the authored practice prompts, providers and limits.
export function listSpeakingPrompts(fetchImpl: typeof fetch = fetch): Promise<SpeakingPrompts> {
  return request<SpeakingPrompts>("GET", "/speaking/prompts", undefined, fetchImpl);
}

// startSpeakingPrompt starts (or reopens) the exercise for an authored prompt.
export function startSpeakingPrompt(promptId: string, fetchImpl: typeof fetch = fetch): Promise<SpeakingExerciseView> {
  return request<SpeakingExerciseView>("POST", `/speaking/prompts/${encodeURIComponent(promptId)}`, undefined, fetchImpl);
}

// listSpeakingExercises lists started exercises.
export function listSpeakingExercises(fetchImpl: typeof fetch = fetch): Promise<{ exercises: SpeakingExerciseSummary[] }> {
  return request<{ exercises: SpeakingExerciseSummary[] }>("GET", "/speaking/exercises", undefined, fetchImpl);
}

// getSpeakingExercise reads an exercise with every take, transcript and report.
export function getSpeakingExercise(exerciseId: number, fetchImpl: typeof fetch = fetch): Promise<SpeakingExerciseView> {
  return request<SpeakingExerciseView>("GET", `/speaking/exercises/${exerciseId}`, undefined, fetchImpl);
}

// addSpeakingTake stores a take's metadata only (never its audio). No provider call.
// The same audio sent again names the existing take (replayed), so a resent
// save never makes a second take.
export function addSpeakingTake(exerciseId: number, take: NewSpeakingTake, fetchImpl: typeof fetch = fetch): Promise<SpeakingTakeSaved> {
  return request<SpeakingTakeSaved>("POST", `/speaking/exercises/${exerciseId}/takes`, take, fetchImpl);
}

// getSpeakingPractice reads the practice overview: summary, queue and progress.
export function getSpeakingPractice(fetchImpl: typeof fetch = fetch): Promise<SpeakingPractice> {
  return request<SpeakingPractice>("GET", "/speaking/practice", undefined, fetchImpl);
}

// speakingExportUrl downloads every attempt as NDJSON (metadata, transcripts
// and feedback; never audio).
export const speakingExportUrl = `${BASE}/speaking/export`;

// transcribeSpeakingTake is the one explicit transcription call: it sends this
// take's audio (base64 in JSON) once, under the caller's key.
export function transcribeSpeakingTake(
  takeId: number,
  audio: { audio_base64: string; audio_mime: string },
  operationId: string,
  confirmUnknownRetry = false,
  fetchImpl: typeof fetch = fetch,
): Promise<SpeakingTranscriptionResult> {
  return request<SpeakingTranscriptionResult>(
    "POST",
    `/speaking/takes/${takeId}/transcriptions`,
    { ...audio, confirm_unknown_retry: confirmUnknownRetry },
    fetchImpl,
    operationId,
  );
}

// getSpeakingTranscriptionRequest looks a transcription request up by its key.
export function getSpeakingTranscriptionRequest(operationId: string, fetchImpl: typeof fetch = fetch): Promise<SpeakingTranscriptionResult> {
  return request<SpeakingTranscriptionResult>("GET", `/speaking/transcription-requests/${encodeURIComponent(operationId)}`, undefined, fetchImpl);
}

// confirmSpeakingTranscript saves the learner's confirmed transcript as the
// take's next version. No provider call.
export function confirmSpeakingTranscript(
  takeId: number,
  text: string,
  transcriptionId: number | null,
  fetchImpl: typeof fetch = fetch,
): Promise<SpeakingExerciseView> {
  return request<SpeakingExerciseView>("POST", `/speaking/takes/${takeId}/transcripts`, { text, transcription_id: transcriptionId }, fetchImpl);
}

// requestSpeakingFeedback is the one explicit feedback call, for one confirmed
// transcript version, under the caller's key.
export function requestSpeakingFeedback(
  transcriptId: number,
  operationId: string,
  confirmUnknownRetry = false,
  fetchImpl: typeof fetch = fetch,
): Promise<SpeakingFeedbackResult> {
  return request<SpeakingFeedbackResult>(
    "POST",
    `/speaking/transcripts/${transcriptId}/feedback`,
    confirmUnknownRetry ? { confirm_unknown_retry: true } : undefined,
    fetchImpl,
    operationId,
  );
}

// getSpeakingFeedbackRequest looks a feedback request up by its key.
export function getSpeakingFeedbackRequest(operationId: string, fetchImpl: typeof fetch = fetch): Promise<SpeakingFeedbackResult> {
  return request<SpeakingFeedbackResult>("GET", `/speaking/feedback-requests/${encodeURIComponent(operationId)}`, undefined, fetchImpl);
}

// ---- Mistake Notebook v1 (private workbench) ----

// listNotebookItems lists records saved with a source link (newest first).
export function listNotebookItems(filter: { skill?: Skill; marked?: boolean } = {}, fetchImpl: typeof fetch = fetch): Promise<NotebookList> {
  const q = new URLSearchParams();
  if (filter.skill) q.set("skill", filter.skill);
  if (filter.marked) q.set("marked", "true");
  const qs = q.toString();
  return request<NotebookList>("GET", `/mistake-notebook/items${qs ? `?${qs}` : ""}`, undefined, fetchImpl);
}

// getReviewToday reads the private Review Today queue (read-only).
export function getReviewToday(zone = learnerZone(), fetchImpl: typeof fetch = fetch): Promise<ReviewToday> {
  return request<ReviewToday>("GET", `/review-today${zone ? `?zone=${encodeURIComponent(zone)}` : ""}`, undefined, fetchImpl);
}

// getLearningWeek reads the seven-day summary in the learner's zone (read-only):
// the week ending today, or weeksAgo (up to 52) weeks earlier.
export function getLearningWeek(zone = learnerZone(), fetchImpl: typeof fetch = fetch, weeksAgo = 0): Promise<LearningWeek> {
  const query = [zone ? `zone=${encodeURIComponent(zone)}` : "", weeksAgo > 0 ? `weeks_ago=${weeksAgo}` : ""].filter(Boolean).join("&");
  return request<LearningWeek>("GET", `/learning-week${query ? `?${query}` : ""}`, undefined, fetchImpl);
}

// getRepeatedMistakes reads the correction categories that came back in the
// week ending weeksAgo weeks before today and the weeks before it (read-only).
export function getRepeatedMistakes(zone = learnerZone(), fetchImpl: typeof fetch = fetch, weeksAgo = 0): Promise<RepeatedMistakes> {
  const query = [zone ? `zone=${encodeURIComponent(zone)}` : "", weeksAgo > 0 ? `weeks_ago=${weeksAgo}` : ""].filter(Boolean).join("&");
  return request<RepeatedMistakes>("GET", `/learning-week/repeated-mistakes${query ? `?${query}` : ""}`, undefined, fetchImpl);
}

// learnerZone is the browser's IANA zone, used for Review Today and the
// learning week alike; "" (the server then uses UTC and says so) when the
// browser cannot tell.
export function learnerZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
  } catch {
    return "";
  }
}

// setNotebookRetry records one explicit "mark for retry" / "remove" decision.
export function setNotebookRetry(entryId: number, marked: boolean, fetchImpl: typeof fetch = fetch): Promise<{ item: NotebookItem; changed: boolean }> {
  return request<{ item: NotebookItem; changed: boolean }>("PUT", `/mistake-notebook/items/${entryId}/retry`, { marked }, fetchImpl);
}

// getKindConcepts reads one Grammar / Vocabulary / Unclassified view.
export function getKindConcepts(kind: KindView, query = "", fetchImpl: typeof fetch = fetch): Promise<KindConcepts> {
  const q = new URLSearchParams({ kind });
  if (query.trim()) q.set("q", query.trim());
  return request<KindConcepts>("GET", `/mistake-notebook/concepts?${q.toString()}`, undefined, fetchImpl);
}

// ---- Vocabulary (Workbooks; private, never on the public demo) ----

// getVocabulary reads the saved terms, optionally searched (q).
export function getVocabulary(query = "", fetchImpl: typeof fetch = fetch): Promise<VocabularyList> {
  const q = query.trim() ? `?${new URLSearchParams({ q: query.trim() }).toString()}` : "";
  return request<VocabularyList>("GET", `/vocabulary${q}`, undefined, fetchImpl);
}

// saveVocabulary saves a Concept with one approved example unit; a repeat changes nothing.
export function saveVocabulary(conceptId: number, unitId: number, fetchImpl: typeof fetch = fetch): Promise<VocabularySaveResult> {
  return request<VocabularySaveResult>("PUT", `/vocabulary/${conceptId}`, { unit_id: unitId }, fetchImpl);
}

// removeVocabulary removes a saved Concept from the list (history kept); a repeat is safe.
export function removeVocabulary(conceptId: number, fetchImpl: typeof fetch = fetch): Promise<VocabularyRemoveResult> {
  return request<VocabularyRemoveResult>("DELETE", `/vocabulary/${conceptId}`, undefined, fetchImpl);
}

// ---- Saved phrases (private; saved straight from a text, not Concepts) ----

export function getSavedPhrases(fetchImpl: typeof fetch = fetch): Promise<SavedPhraseList> {
  return request<SavedPhraseList>("GET", "/saved-phrases", undefined, fetchImpl);
}

// saveSavedPhrase saves one selection with its sentence and source; a repeat changes nothing.
export function saveSavedPhrase(
  body: { phrase: string; sentence: string; source_kind: SavedPhraseSourceKind; source_id: number; position: string },
  fetchImpl: typeof fetch = fetch,
): Promise<SavedPhraseSaveResult> {
  return request<SavedPhraseSaveResult>("POST", "/saved-phrases", body, fetchImpl);
}

// removeSavedPhrase removes it from the list (history kept); a repeat is safe.
export function removeSavedPhrase(id: number, fetchImpl: typeof fetch = fetch): Promise<SavedPhraseRemoveResult> {
  return request<SavedPhraseRemoveResult>("DELETE", `/saved-phrases/${id}`, undefined, fetchImpl);
}

// getEntrySource reads a record's structured source, or linked:false.
export function getEntrySource(entryId: number, fetchImpl: typeof fetch = fetch): Promise<EntrySource> {
  return request<EntrySource>("GET", `/entries/${entryId}/source`, undefined, fetchImpl);
}

// ---- Mock Exam v1 (private workbench) ----

export function listExamForms(fetchImpl: typeof fetch = fetch): Promise<ExamForms> {
  return request<ExamForms>("GET", "/exam/forms", undefined, fetchImpl);
}

export function listExamSessions(fetchImpl: typeof fetch = fetch): Promise<{ server_now: string; sessions: ExamSessionRow[] }> {
  return request("GET", "/exam/sessions", undefined, fetchImpl);
}

// startExam starts a session under an Idempotency-Key: resending the same key
// after a lost response returns the same session.
export function startExam(formId: string, operationId: string, fetchImpl: typeof fetch = fetch): Promise<ExamView> {
  return request<ExamView>("POST", "/exam/sessions", { form_id: formId }, fetchImpl, operationId);
}

export function getExam(id: number, fetchImpl: typeof fetch = fetch): Promise<ExamView> {
  return request<ExamView>("GET", `/exam/sessions/${id}`, undefined, fetchImpl);
}

export function saveExamAnswer(
  id: number,
  position: number,
  choice: number | null,
  fetchImpl: typeof fetch = fetch,
): Promise<{ position: number; choice: number | null; saved_at: string; server_now: string; remaining_seconds: number }> {
  return request("PUT", `/exam/sessions/${id}/answers/${position}`, { choice }, fetchImpl);
}

// submitExam closes a session; repeating it with the same answers replays the result.
export function submitExam(id: number, answers: Record<string, number | null>, fetchImpl: typeof fetch = fetch): Promise<ExamView> {
  return request<ExamView>("POST", `/exam/sessions/${id}/submit`, { answers }, fetchImpl);
}

export function startExamRetry(id: number, position: number, operationId: string, fetchImpl: typeof fetch = fetch): Promise<ExamView> {
  return request<ExamView>("POST", `/exam/sessions/${id}/retries`, { position }, fetchImpl, operationId);
}

// ---- Content error reports (private, never on the public demo) ----

// saveContentErrorReport stores a report; the same report_id again returns the stored one.
export function saveContentErrorReport(body: ContentErrorReportInput, fetchImpl: typeof fetch = fetch): Promise<{ report: ContentErrorReport; created: boolean }> {
  return request<{ report: ContentErrorReport; created: boolean }>("POST", "/content-error-reports", body, fetchImpl);
}

// listContentErrorReports reads the learner's reports, newest first.
export function listContentErrorReports(fetchImpl: typeof fetch = fetch): Promise<ContentErrorReportList> {
  return request<ContentErrorReportList>("GET", "/content-error-reports", undefined, fetchImpl);
}

// contentErrorReportsExportUrl is the JSON download of the same list.
export const contentErrorReportsExportUrl = (): string => `${BASE}/content-error-reports/export`;

// ---- Local dictionary (private; read-only; docs/DICTIONARY.md) ----

export function getDictionaryStatus(fetchImpl: typeof fetch = fetch): Promise<DictionaryStatus> {
  return request<DictionaryStatus>("GET", "/dictionary/status", undefined, fetchImpl);
}

// before: the word right in front of it on the page (la for "la tire"), sent only when there is one.
export function lookupWord(word: string, fetchImpl: typeof fetch = fetch, before?: string): Promise<DictionaryLookup> {
  const query = new URLSearchParams({ word });
  if (before) query.set("before", before);
  return request<DictionaryLookup>("GET", `/dictionary/lookup?${query.toString()}`, undefined, fetchImpl);
}

// checkConnection asks GET /readyz (anonymous, so it says nothing about the
// session and is not reported to access.ts) whether the server answers at all.
export async function checkConnection(fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    await fetchOrNetworkError(fetchImpl, `${BASE}/readyz`, { method: "GET", headers: {}, cache: "no-store" }, "GET");
    return true;
  } catch {
    return false;
  }
}
