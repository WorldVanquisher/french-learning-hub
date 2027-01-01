import { createContext, Fragment, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import * as api from "../../api/client";
import { ApiError } from "../../api/client";
import { StoredText } from "../../components/ExplanationText";
import { useI18n, type MessageKey } from "../../i18n";
import { SayButton } from "../../speech/SayButton";
import type { VocabularyItem, VocabularyList } from "../../types/vocabulary";
import type { ReadingAskedConcept } from "../../types/reading";
import { AskedCards, type AskedSpan } from "./AskedMarks";
import { findMarks, MAX_MARK_TERMS, normalizePhrase, type Mark, type MarkTerm } from "./vocabMarks";

// "Mark my saved words" in a Reading passage (private workbench only; the public
// demo has no Reading). Read-only: it reads GET /vocabulary each time the
// learner turns the switch on (never before), and stores nothing. Marks are
// computed from the saved list alone, never from an exercise, so they cannot
// hint at an answer; they appear in the passage only, never in questions,
// answers or evidence quotes (Reading.tsx renders those without them).

export type SavedWords =
  | { status: "off" }
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; items: Map<string, VocabularyItem>; terms: MarkTerm[]; saved: number; used: number };

// One shared value, so memoised children see an unchanged prop while the switch is off.
const OFF: SavedWords = { status: "off" };

const describe = (e: unknown) => (e instanceof ApiError ? `(${e.status}) ${e.message}` : e instanceof Error ? e.message : String(e));

export function termsOf(list: VocabularyList): { items: Map<string, VocabularyItem>; terms: MarkTerm[] } {
  const items = new Map<string, VocabularyItem>();
  const terms: MarkTerm[] = [];
  for (const it of list.items) {
    if (!it.saved) continue;
    const id = String(it.concept_id);
    items.set(id, it);
    const seen = new Set<string>();
    for (const term of [it.concept?.target, ...it.examples.filter((e) => e.status === "current").map((e) => e.term)]) {
      const s = term?.trim();
      if (s && !seen.has(s)) {
        seen.add(s);
        terms.push({ term: s, id });
      }
    }
  }
  return { items, terms };
}

// useSavedWords reads the list the first time `enabled` is true (and again on
// retry); turning it off keeps the answer but marks nothing.
export function useSavedWords(enabled: boolean, retry: number): SavedWords {
  const [state, setState] = useState<SavedWords>({ status: "off" });
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    setState({ status: "loading" });
    api.getVocabulary("").then(
      (list) => {
        if (!active) return;
        const { items, terms } = termsOf(list);
        setState({ status: "ready", items, terms, saved: list.saved, used: Math.min(terms.length, MAX_MARK_TERMS) });
      },
      (e: unknown) => active && setState({ status: "error", message: describe(e) }),
    );
    return () => {
      active = false;
    };
  }, [enabled, retry]);
  return enabled ? state : OFF;
}

// SavedWordsOpenScope makes one passage or transcript hold at most one open
// detail: each paragraph or line renders its own SavedWordText, so the open mark
// lives here, keyed by paragraph and offset. It closes when the marks go away
// (switch off, reload, error), so turning them back on never revives a detail.
// The open key lives in a small store, not in context state: a line subscribes
// only to "is the open mark mine?", so opening or closing a card redraws the
// (at most two) lines concerned, not every line of a long transcript.
type OpenScope = { get: () => string | null; set: (key: string | null) => void; subscribe: (l: () => void) => () => void };
const OpenContext = createContext<OpenScope | null>(null);

function createOpenScope(): OpenScope {
  let open: string | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => open,
    set: (key) => {
      if (key === open) return;
      open = key;
      listeners.forEach((l) => l());
    },
    subscribe: (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
  };
}
const NO_SCOPE: OpenScope = { get: () => null, set: () => {}, subscribe: () => () => {} };

// `askedOn` is whether Reading's "structures I asked about" marks are shown: turning
// them on or off closes the open card too.
export function SavedWordsOpenScope({ words, askedOn = false, children }: { words: SavedWords; askedOn?: boolean; children: ReactNode }) {
  const scope = useRef<OpenScope | null>(null);
  if (scope.current === null) scope.current = createOpenScope();
  const ready = words.status === "ready";
  useEffect(() => {
    if (!ready) scope.current?.set(null);
  }, [ready, words]);
  useEffect(() => {
    scope.current?.set(null);
  }, [askedOn]);
  return <OpenContext.Provider value={scope.current}>{children}</OpenContext.Provider>;
}

const markDomId = (idPrefix: string, start: number) => `${idPrefix}-mark-${start}`;

export function SavedWordsSwitch({
  on,
  onChange,
  words,
  passageEmpty,
  onRetry,
  labels,
}: {
  on: boolean;
  onChange: (on: boolean) => void;
  words: SavedWords;
  passageEmpty: boolean;
  onRetry: () => void;
  // The wording that names the text (Reading says "passage"; Listening says
  // "transcript"); everything else is shared.
  labels?: { switch: MessageKey; empty: MessageKey; failed: MessageKey };
}) {
  const { t } = useI18n();
  const l = labels ?? { switch: "reading.marks.switch", empty: "reading.marks.emptyPassage", failed: "reading.marks.failed" };
  return (
    <div className="saved-marks-switch">
      <label>
        <input type="checkbox" data-saved-words-switch="" checked={on && !passageEmpty} disabled={passageEmpty} onChange={(e) => onChange(e.target.checked)} /> {t(l.switch)}
      </label>
      <p className="hint">{t("reading.marks.limits")}</p>
      {passageEmpty ? <p className="hint">{t(l.empty)}</p> : null}
      {on && !passageEmpty && words.status === "loading" ? <p className="hint" role="status">{t("reading.marks.loading")}</p> : null}
      {on && !passageEmpty && words.status === "error" ? (
        <div className="banner error" role="alert">
          {t(l.failed, { message: words.message })}{" "}
          <button type="button" className="ghost" onClick={onRetry}>
            {t("common.retry")}
          </button>
        </div>
      ) : null}
      {on && !passageEmpty && words.status === "ready" ? (
        words.terms.length === 0 ? (
          <p className="hint" role="status">{t("reading.marks.none")}</p>
        ) : (
          words.terms.length > MAX_MARK_TERMS ? (
            <p className="hint" role="status">{t("reading.marks.truncated", { used: MAX_MARK_TERMS, total: words.terms.length })}</p>
          ) : null
        )
      ) : null}
    </div>
  );
}

// A drawn mark: a saved-word mark, an asked-structure mark, or the union of
// overlapping ones of both kinds (one button, so neither hides the other).
type Drawn = { start: number; end: number; saved: Mark[]; asked: AskedSpan[] };

// drawnMarks merges the two kinds. Marks of one kind never overlap each other, so
// without asked spans every saved-word mark is drawn as it was.
function drawnMarks(saved: Mark[], asked: AskedSpan[]): Drawn[] {
  const items = [...saved.map((m) => ({ start: m.start, end: m.end, saved: m, asked: null })), ...asked.map((a) => ({ start: a.start, end: a.end, saved: null, asked: a }))].sort(
    (a, b) => a.start - b.start || b.end - a.end,
  );
  const out: Drawn[] = [];
  for (const it of items) {
    const last = out[out.length - 1];
    const d = last && it.start < last.end ? last : null;
    const target = d ?? { start: it.start, end: it.end, saved: [], asked: [] };
    target.end = Math.max(target.end, it.end);
    if (it.saved) target.saved.push(it.saved);
    if (it.asked) target.asked.push(it.asked);
    if (!d) out.push(target);
  }
  return out;
}

const markClass = (d: Drawn) => (d.asked.length === 0 ? "saved-mark" : d.saved.length === 0 ? "asked-mark" : "saved-mark asked-mark");
const markLabelKey = (d: Drawn): MessageKey => (d.asked.length === 0 ? "reading.marks.markLabel" : d.saved.length === 0 ? "reading.asked.markLabel" : "reading.asked.markLabelBoth");

// MarkedText renders text[from, to) with the marks inside it as buttons. A mark
// that is not wholly inside the range is left plain. `open` is the shown mark.
function MarkedRange({
  text,
  from,
  to,
  marks,
  open,
  onToggle,
  onClose,
  idPrefix,
}: {
  text: string;
  from: number;
  to: number;
  marks: Drawn[];
  open: number | null;
  onToggle: (start: number) => void;
  onClose: () => void;
  idPrefix: string;
}) {
  const { t } = useI18n();
  const out: ReactNode[] = [];
  let at = from;
  for (const m of marks) {
    if (m.start < from || m.end > to) continue;
    if (m.start > at) out.push(text.slice(at, m.start));
    out.push(
      <button
        key={m.start}
        id={markDomId(idPrefix, m.start)}
        type="button"
        className={markClass(m)}
        aria-expanded={open === m.start}
        aria-controls={`${idPrefix}-detail`}
        aria-label={t(markLabelKey(m), { word: text.slice(m.start, m.end) })}
        onClick={() => onToggle(m.start)}
        onKeyDown={(e) => e.key === "Escape" && open === m.start && onClose()}
      >
        {text.slice(m.start, m.end)}
      </button>,
    );
    at = m.end;
  }
  if (at < to) out.push(text.slice(at, to));
  return <>{out}</>;
}

// SavedWordText is one paragraph's French text. `cut` (an evidence highlight,
// only ever set after reveal) is shown as one plain mark; saved-word marks
// overlapping it stay plain (MarkedRange leaves a mark not wholly inside its
// range as text) so the highlight is not diluted. `asked` (Reading only) are the
// paragraph's asked-structure spans, already without hidden evidence; a span
// whose offsets do not fit the text is dropped.
export function SavedWordText({
  idPrefix,
  text,
  words,
  cut,
  asked,
  onOpenRecord,
}: {
  idPrefix: string;
  text: string;
  words: SavedWords;
  cut?: { start: number; end: number } | null;
  asked?: { spans: AskedSpan[]; concepts: Map<number, ReadingAskedConcept> } | null;
  onOpenRecord?: (entryId: number) => void;
}) {
  const scope = useContext(OpenContext);
  const [own, setOwn] = useState<string | null>(null); // used when no scope wraps the text
  const prefix = `${idPrefix}:`;
  const shared = scope ?? NO_SCOPE;
  // Only this line's own key (or null) is the snapshot, so other lines are not redrawn.
  const sharedKey = useSyncExternalStore(
    shared.subscribe,
    () => {
      const k = shared.get();
      return k !== null && k.startsWith(prefix) ? k : null;
    },
    () => null,
  );
  const openKey = scope ? sharedKey : own;
  const setOpenKey = scope ? scope.set : setOwn;
  const open = openKey !== null && openKey.startsWith(prefix) ? Number(openKey.slice(prefix.length)) : null;
  const setOpen = (fn: (o: number | null) => number | null) => {
    const next = fn(open);
    setOpenKey(next === null ? null : `${prefix}${next}`);
  };
  // Closing from inside the detail would drop the focus on body: it goes back to
  // the mark that opened it, or to the switch when that mark is gone.
  const closeFromDetail = () => {
    const mark = open === null ? null : document.getElementById(markDomId(idPrefix, open));
    (mark ?? document.querySelector<HTMLElement>("[data-saved-words-switch]"))?.focus();
    setOpenKey(null);
  };
  const askedSpans = asked?.spans;
  const marks = useMemo(() => {
    const saved = words.status === "ready" ? findMarks(text, words.terms) : [];
    const spans = (askedSpans ?? []).filter((a) => a.start >= 0 && a.start < a.end && a.end <= text.length);
    return drawnMarks(saved, spans);
  }, [text, words, askedSpans]);
  const range = (from: number, to: number) => (
    <MarkedRange text={text} from={from} to={to} marks={marks} open={open} idPrefix={idPrefix} onToggle={(s) => setOpen((o) => (o === s ? null : s))} onClose={() => setOpen(() => null)} />
  );
  const shown = marks.find((m) => m.start === open);
  return (
    <>
      {cut ? (
        <>
          {range(0, cut.start)}
          <mark>{text.slice(cut.start, cut.end)}</mark>
          {range(cut.end, text.length)}
        </>
      ) : marks.length > 0 ? (
        range(0, text.length)
      ) : (
        text
      )}
      {shown ? (
        <SavedWordDetail
          id={`${idPrefix}-detail`}
          word={text.slice(shown.start, shown.end)}
          saved={words.status === "ready" ? shown.saved.map((m) => ({ word: text.slice(m.start, m.end), ids: m.ids })) : []}
          words={words}
          asked={asked && shown.asked.length > 0 ? { ids: [...new Set(shown.asked.flatMap((a) => a.ids))], concepts: asked.concepts } : null}
          onClose={closeFromDetail}
          onOpenRecord={onOpenRecord}
        />
      ) : null}
    </>
  );
}

// SavedWordDetail is an open mark's card: the saved words it holds (each with the
// text of its own mark), then the structures asked about.
function SavedWordDetail({
  id,
  word,
  saved,
  words,
  asked,
  onClose,
  onOpenRecord,
}: {
  id: string;
  word: string;
  saved: { word: string; ids: string[] }[];
  words: SavedWords;
  asked: { ids: number[]; concepts: Map<number, ReadingAskedConcept> } | null;
  onClose: () => void;
  onOpenRecord?: (entryId: number) => void;
}) {
  const { t } = useI18n();
  const items = words.status === "ready" ? words.items : new Map<string, VocabularyItem>();
  return (
    <span id={id} className="saved-mark-detail" role="group" aria-label={t(saved.length > 0 ? "reading.marks.detail" : "reading.asked.detail", { word })} onKeyDown={(e) => e.key === "Escape" && onClose()}>
      {saved.flatMap(({ word, ids }) => ids.map((cid) => ({ word, cid }))).map(({ word, cid }) => {
        const item = items.get(cid);
        if (!item) return null;
        // The example whose own term was marked; the Concept target falls back to the first current one.
        const key = normalizePhrase(word);
        const current = item.examples.filter((e) => e.status === "current");
        const ex = current.find((e) => normalizePhrase(e.term ?? "") === key) ?? current[0] ?? item.examples[0] ?? null;
        return (
          <Fragment key={`${word}\u0000${cid}`}>
            <span className="saved-mark-card">
              <strong lang="fr" className="french">{item.concept?.target ?? ex?.term ?? word}</strong>
              {ex?.meaning ? (
                <>
                  {" — "}
                  <StoredText primary={ex.meaning} variants={ex.meanings} kind="statement" />
                </>
              ) : null}
              {ex?.sentence ? (
                <span className="saved-mark-sentence">
                  <span lang="fr" className="french">{ex.sentence}</span> <SayButton text={ex.sentence} />
                </span>
              ) : null}
              {ex?.source ? (
                <span className="hint saved-mark-source">
                  {t("reading.marks.yourWords")} <span lang="fr" className="french">{ex.source.original_input}</span>
                  {onOpenRecord ? (
                    <>
                      {" "}
                      <button type="button" className="ghost" onClick={() => onOpenRecord(ex.entry_id)}>
                        {t("reading.marks.openRecord", { id: ex.entry_id })}
                      </button>
                    </>
                  ) : null}
                </span>
              ) : (
                <span className="hint saved-mark-source">{t("reading.marks.noSource")}</span>
              )}
            </span>
          </Fragment>
        );
      })}
      {asked ? <AskedCards ids={asked.ids} concepts={asked.concepts} onOpenRecord={onOpenRecord} /> : null}
      <button type="button" className="ghost" onClick={onClose}>
        {t("reading.marks.close")}
      </button>
    </span>
  );
}
