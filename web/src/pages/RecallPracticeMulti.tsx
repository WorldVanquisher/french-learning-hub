import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import * as api from "../api/client";
import { ApiError } from "../api/client";
import { useI18n } from "../i18n";
import type { LibraryConcept, LibrarySource } from "../types/library";
import {
  CandidateRow,
  PRACTICE_MAX,
  Reveal,
  classify,
  describe,
  resultKey,
  type Candidate,
  type PracticeCard,
  type Read,
  type SelfCheck,
} from "./RecallPractice";

// Recall practice across several Concepts: the same private, session-only
// practice as RecallPractice, started from a handful of Concepts chosen in the
// Knowledge Library's results. It uses only the two existing Knowledge Library
// GETs (a Concept, and a unit's source), writes nothing (no attempt, self-check
// or score reaches a request, a log or browser storage), calls no provider and
// is never rendered in the public demo.
//
// Each Concept's candidates are its backend `supporting_units`, re-checked
// against the unit's source exactly as in the single-Concept practice. The
// learner chooses; nothing is preselected. At most PRACTICE_MAX cards in all.

// Concepts one session can start from, and the supporting units read per
// Concept (in backend order). 5 x 5 = 25 source reads at most, for a session
// that holds 5 cards.
export const MULTI_MAX_CONCEPTS = 5;
export const MULTI_CANDIDATES = 5;

export type MultiCard = PracticeCard & { conceptId: number };

export interface ConceptGroup {
  conceptId: number;
  state: "loading" | "unavailable" | "error" | "retired" | "ready";
  message?: string;
  // The Concept, once it was read (its target is shown only after a reveal).
  concept?: LibraryConcept["concept"];
  // Units assigned to this Concept, in backend order.
  rows: Candidate[];
}

// assemble classifies every listed unit against the Concept that lists it. A
// unit that two selected Concepts both list appears once: under the first
// Concept (selection order) it is a ready candidate for, else under the first
// Concept that lists it.
export function assemble(
  conceptIds: number[],
  concepts: Record<number, Read<LibraryConcept> | undefined>,
  sources: Record<number, Read<LibrarySource> | undefined>,
): ConceptGroup[] {
  const listed = (id: number): number[] => {
    const c = concepts[id];
    return c?.status === "ready" && c.data.concept.state !== "retired"
      ? [...new Set(c.data.supporting_units.slice(0, MULTI_CANDIDATES).map((u) => u.unit_id))]
      : [];
  };
  const owner = new Map<number, number>();
  for (const unitId of new Set(conceptIds.flatMap(listed))) {
    const lists = conceptIds.filter((id) => listed(id).includes(unitId));
    owner.set(unitId, lists.find((id) => classify(id, unitId, sources[unitId]).status === "ready") ?? lists[0]);
  }
  return conceptIds.map((conceptId): ConceptGroup => {
    const c = concepts[conceptId];
    if (!c || c.status === "loading") return { conceptId, state: "loading", rows: [] };
    if (c.status === "unavailable") return { conceptId, state: "unavailable", rows: [] };
    if (c.status === "error") return { conceptId, state: "error", message: c.message, rows: [] };
    if (c.data.concept.state === "retired") return { conceptId, state: "retired", concept: c.data.concept, rows: [] };
    const rows = listed(conceptId)
      .filter((unitId) => owner.get(unitId) === conceptId)
      .map((unitId) => classify(conceptId, unitId, sources[unitId]));
    return { conceptId, state: "ready", concept: c.data.concept, rows };
  });
}

// interleave orders cards so that neighbouring cards come from different
// Concepts where possible: one card per Concept in turn (Concepts in selection
// order, cards in backend order). No randomness: the same selection always
// gives the same order.
export function interleave(conceptIds: number[], cards: MultiCard[]): MultiCard[] {
  const lanes = conceptIds.map((id) => cards.filter((c) => c.conceptId === id));
  const out: MultiCard[] = [];
  for (let i = 0; out.length < cards.length; i++) {
    const before = out.length;
    for (const lane of lanes) if (i < lane.length) out.push(lane[i]);
    if (out.length === before) break;
  }
  return out;
}

type Phase =
  | { kind: "setup" }
  | { kind: "card"; pass: 1 | 2; queue: MultiCard[]; index: number; revealed: boolean }
  | { kind: "summary"; pass: 1 | 2; queue: MultiCard[] };

export function RecallPracticeMulti({
  conceptIds,
  visible,
  onExit,
  onOpenSource,
}: {
  conceptIds: number[];
  // False while the learner looks at a source opened from practice; the session
  // stays mounted (and its state kept) meanwhile.
  visible: boolean;
  onExit: () => void;
  onOpenSource: (unitId: number, conceptId: number) => void;
}) {
  const { t, tp } = useI18n();
  const [concepts, setConcepts] = useState<Record<number, Read<LibraryConcept>>>({});
  const [sources, setSources] = useState<Record<number, Read<LibrarySource>>>({});
  const conceptTokens = useRef<Record<number, number>>({});
  const sourceTokens = useRef<Record<number, number>>({});
  const sequence = useRef(0);
  const [selected, setSelected] = useState<number[]>([]);
  const [phase, setPhase] = useState<Phase>({ kind: "setup" });
  const [results, setResults] = useState<{ 1: Record<number, SelfCheck>; 2: Record<number, SelfCheck> }>({ 1: {}, 2: {} });
  const [attempt, setAttempt] = useState("");
  const [round, setRound] = useState(0);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // One read per unit, whichever Concept lists it; a later read supersedes an
  // earlier one, whose answer is discarded.
  const readSource = useCallback((unitId: number) => {
    const token = ++sequence.current;
    sourceTokens.current[unitId] = token;
    setSources((prev) => ({ ...prev, [unitId]: { status: "loading" } }));
    api.getLibraryUnitSource(unitId).then(
      (data) => {
        if (sourceTokens.current[unitId] !== token) return;
        const ok = data?.unit?.unit_id === unitId && !!data.entry && !!data.annotation && typeof data.entry.original_input === "string";
        setSources((prev) => ({
          ...prev,
          [unitId]: ok ? { status: "ready", data } : { status: "error", message: "unexpected response from the server" },
        }));
      },
      (e: unknown) => {
        if (sourceTokens.current[unitId] !== token) return;
        const read: Read<LibrarySource> = e instanceof ApiError && e.status === 404 ? { status: "unavailable" } : { status: "error", message: describe(e) };
        setSources((prev) => ({ ...prev, [unitId]: read }));
      },
    );
  }, []);

  const readConcept = useCallback(
    (conceptId: number) => {
      const token = ++sequence.current;
      conceptTokens.current[conceptId] = token;
      setConcepts((prev) => ({ ...prev, [conceptId]: { status: "loading" } }));
      api.getLibraryConcept(conceptId).then(
        (data) => {
          if (conceptTokens.current[conceptId] !== token) return;
          if (!data?.concept || !Array.isArray(data.supporting_units)) {
            setConcepts((prev) => ({ ...prev, [conceptId]: { status: "error", message: "unexpected response from the server" } }));
            return;
          }
          setConcepts((prev) => ({ ...prev, [conceptId]: { status: "ready", data } }));
          if (data.concept.state !== "retired") data.supporting_units.slice(0, MULTI_CANDIDATES).forEach((u) => readSource(u.unit_id));
        },
        (e: unknown) => {
          if (conceptTokens.current[conceptId] !== token) return;
          setConcepts((prev) => ({
            ...prev,
            [conceptId]: e instanceof ApiError && e.status === 404 ? { status: "unavailable" } : { status: "error", message: describe(e) },
          }));
        },
      );
    },
    [readSource],
  );

  const key = conceptIds.join(",");
  useEffect(() => {
    conceptIds.forEach(readConcept);
    return () => {
      // Discard any answer that arrives after this read was replaced.
      conceptTokens.current = {};
      sourceTokens.current = {};
    };
    // `key` stands for the list of ids; `round` restarts the reads for a new selection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, round, readConcept]);

  const focusKey = phase.kind === "card" ? `card-${phase.pass}-${phase.index}` : `${phase.kind}-${"pass" in phase ? phase.pass : 0}`;
  useEffect(() => {
    if (visible) headingRef.current?.focus();
  }, [focusKey, visible]);

  const shell = (heading: string, body: ReactNode) => (
    <section className="panel practice" aria-label={t("practice.region")}>
      <h2 ref={headingRef} tabIndex={-1} className="library-title">
        {heading}
      </h2>
      <div className="actions">
        <button type="button" className="ghost" onClick={onExit}>
          {t("practice.multi.exit")}
        </button>
      </div>
      {body}
    </section>
  );
  const title = t("practice.multi.heading", { count: conceptIds.length });

  const groups = assemble(conceptIds, concepts, sources);
  const targetOf = (conceptId: number) => groups.find((g) => g.conceptId === conceptId)?.concept?.target ?? "";

  if (phase.kind === "setup") {
    const readyRows = groups.map((g) => ({
      group: g,
      cards: g.rows.flatMap((c) => (c.status === "ready" ? [{ ...c.card, conceptId: g.conceptId }] : [])),
    }));
    const notOffered = groups.flatMap((g) => g.rows.filter((c) => c.status !== "ready").map((c) => ({ conceptId: g.conceptId, candidate: c })));
    const allCards = readyRows.flatMap((r) => r.cards);
    const chosen = interleave(
      conceptIds,
      allCards.filter((c) => selected.includes(c.unitId)),
    );
    const settled = groups.every((g) => g.state !== "loading" && g.rows.every((c) => c.status !== "loading"));
    const toggle = (unitId: number) =>
      setSelected((prev) => (prev.includes(unitId) ? prev.filter((id) => id !== unitId) : prev.length >= PRACTICE_MAX ? prev : [...prev, unitId]));
    const start = () => {
      if (chosen.length === 0) return;
      setResults({ 1: {}, 2: {} });
      setAttempt("");
      setPhase({ kind: "card", pass: 1, queue: chosen, index: 0, revealed: false });
    };
    return shell(
      title,
      <>
        <p className="hint">{t("practice.multi.intro", { max: PRACTICE_MAX, per: MULTI_CANDIDATES })}</p>
        {readyRows.map(({ group, cards }) => (
          <fieldset key={group.conceptId} className="practice-candidates">
            <legend>{t("practice.multi.group", { id: group.conceptId })}</legend>
            {group.state === "loading" ? (
              <p className="hint" role="status">
                {t("practice.loading", { id: group.conceptId })}
              </p>
            ) : cards.length === 0 ? (
              <p className="hint">{t("practice.multi.groupEmpty")}</p>
            ) : (
              <ul>
                {cards.map((card) => (
                  <li key={card.unitId}>
                    <CandidateRow
                      candidate={{ unitId: card.unitId, status: "ready", card }}
                      checked={selected.includes(card.unitId)}
                      full={selected.length >= PRACTICE_MAX}
                      onToggle={() => toggle(card.unitId)}
                      onRetry={() => readSource(card.unitId)}
                    />
                  </li>
                ))}
              </ul>
            )}
          </fieldset>
        ))}
        {selected.length >= PRACTICE_MAX ? (
          <p className="hint" role="status">
            {t("practice.setup.limit", { max: PRACTICE_MAX })}
          </p>
        ) : null}
        {settled && allCards.length === 0 ? (
          <p className="hint" role="status">
            {t("practice.multi.none")}
          </p>
        ) : null}
        <section aria-label={t("practice.multi.notOffered")} className="practice-not-offered">
          {groups.some((g) => g.state !== "ready" && g.state !== "loading") || notOffered.length > 0 ? <h3>{t("practice.multi.notOffered")}</h3> : null}
          <ul>
            {groups.map((g) =>
              g.state === "unavailable" ? (
                <li key={`c${g.conceptId}`} className="hint">
                  {t("practice.unavailable", { id: g.conceptId })}
                </li>
              ) : g.state === "retired" ? (
                <li key={`c${g.conceptId}`} className="hint">
                  {t("practice.multi.retired", { id: g.conceptId })}
                </li>
              ) : g.state === "error" ? (
                <li key={`c${g.conceptId}`}>
                  <div className="banner error" role="alert">
                    {t("practice.failed", { id: g.conceptId, message: g.message ?? "" })}{" "}
                    <button type="button" className="ghost" onClick={() => readConcept(g.conceptId)}>
                      {t("common.retry")}
                    </button>
                  </div>
                </li>
              ) : null,
            )}
            {notOffered.map(({ conceptId, candidate }) => (
              <li key={`u${candidate.unitId}`}>
                <span className="label">{t("practice.multi.group", { id: conceptId })}</span>{" "}
                <CandidateRow candidate={candidate} checked={false} full={false} onToggle={() => undefined} onRetry={() => readSource(candidate.unitId)} />
              </li>
            ))}
          </ul>
        </section>
        <div className="actions">
          <button type="button" className="primary" disabled={chosen.length === 0} onClick={start}>
            {chosen.length === 0 ? t("practice.setup.chooseFirst") : tp("practice.setup.start", chosen.length)}
          </button>
        </div>
      </>,
    );
  }

  if (phase.kind === "card") {
    const card = phase.queue[phase.index];
    const check = (result: SelfCheck) => {
      setResults((prev) => ({ ...prev, [phase.pass]: { ...prev[phase.pass], [card.unitId]: result } }));
      setAttempt("");
      if (phase.index + 1 < phase.queue.length) setPhase({ ...phase, index: phase.index + 1, revealed: false });
      else setPhase({ kind: "summary", pass: phase.pass, queue: phase.queue });
    };
    const heading = t(phase.pass === 1 ? "practice.card.heading" : "practice.card.headingSecond", { n: phase.index + 1, total: phase.queue.length });
    const attemptId = `practice-attempt-${card.unitId}`;
    return shell(
      heading,
      <>
        <p className="label">{t("practice.card.fromRecord", { record: card.entryId })}</p>
        <p className="french pre-wrap practice-question">{card.question}</p>
        <div className="practice-attempt">
          <label htmlFor={attemptId}>{t("practice.card.attempt")}</label>
          <textarea id={attemptId} value={attempt} autoComplete="off" rows={3} onChange={(e) => setAttempt(e.target.value)} />
          <p className="hint">{t("practice.card.attemptHint")}</p>
        </div>
        {!phase.revealed ? (
          <div className="actions">
            <button type="button" className="primary" onClick={() => setPhase({ ...phase, revealed: true })}>
              {t("practice.card.reveal")}
            </button>
            <button type="button" className="ghost" onClick={() => check("skipped")}>
              {t("practice.check.skip")}
            </button>
          </div>
        ) : (
          <>
            <Reveal
              card={card}
              concept={{ id: card.conceptId, target: targetOf(card.conceptId) }}
              onOpenSource={() => onOpenSource(card.unitId, card.conceptId)}
            />
            <div className="actions" role="group" aria-label={t("practice.check.label")}>
              <button type="button" className="primary" onClick={() => check("recalled")}>
                {t("practice.check.recalled")}
              </button>
              <button type="button" onClick={() => check("again")}>
                {t("practice.check.again")}
              </button>
              <button type="button" className="ghost" onClick={() => check("skipped")}>
                {t("practice.check.skip")}
              </button>
            </div>
            <p className="hint">{t("practice.check.hint")}</p>
          </>
        )}
      </>,
    );
  }

  const passResults = results[phase.pass];
  const count = (r: SelfCheck) => phase.queue.filter((card) => passResults[card.unitId] === r).length;
  const again = phase.queue.filter((card) => passResults[card.unitId] === "again");
  return shell(
    t(phase.pass === 1 ? "practice.summary.heading" : "practice.summary.headingSecond"),
    <>
      <p role="status">{t("practice.summary.counts", { recalled: count("recalled"), again: count("again"), skipped: count("skipped") })}</p>
      <ul className="practice-summary">
        {phase.queue.map((card) => (
          <li key={card.unitId}>
            {t("practice.multi.summary.item", {
              record: card.entryId,
              concept: card.conceptId,
              result: t(resultKey[passResults[card.unitId] ?? "skipped"]),
            })}
          </li>
        ))}
      </ul>
      <p className="hint">{t("practice.summary.nothingSaved")}</p>
      <div className="actions">
        {phase.pass === 1 && again.length > 0 ? (
          <button
            type="button"
            className="primary"
            onClick={() => {
              setAttempt("");
              setPhase({ kind: "card", pass: 2, queue: again, index: 0, revealed: false });
            }}
          >
            {tp("practice.summary.second", again.length)}
          </button>
        ) : null}
        <button
          type="button"
          className="ghost"
          onClick={() => {
            // A new selection starts from a fresh read of current support.
            setSelected([]);
            setSources({});
            setConcepts({});
            setResults({ 1: {}, 2: {} });
            setPhase({ kind: "setup" });
            setRound((n) => n + 1);
          }}
        >
          {t("practice.summary.newSelection")}
        </button>
      </div>
      {phase.pass === 2 ? <p className="hint">{t("practice.summary.lastPass")}</p> : null}
    </>,
  );
}
