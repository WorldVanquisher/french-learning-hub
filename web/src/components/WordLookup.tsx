import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from "react";
import { LookupSlotContext, type LookupSlot } from "./lookupSlot";
import * as api from "../api/client";
import { useI18n, type MessageKey } from "../i18n";
import { describeFailure, isSignedOut, SignInLink, useAccess } from "../signedOut";
import type { DictionaryEntry, DictionaryForm, DictionaryFormRule, DictionaryLookup, DictionaryStatus } from "../types/dictionary";
import { wordBefore, wordSpanAt } from "./wordAt";
import "./WordLookup.css";

// Click-a-word lookup in the learner's own local dictionary file (private
// workbench; docs/DICTIONARY.md). It wraps French text that is already on the
// page: only text inside lang="fr" within it can be clicked, and a click on a
// button, link or field is left alone. Read-only: the lookup asks this server,
// which reads memory; nothing is stored and nothing leaves the machine. With no
// usable dictionary the panel says so and clicking does nothing.

const MAX_QUERY = 100;
// A query with no letter or digit (a double-clicked comma, «, …) is not a word: it is not sent.
const HAS_WORD = /[\p{L}\p{N}]/u;
const SETTLE_MS = 600;
// How far below the tap point the tapped line may reach (about one line of text and a gap): the panel must not lie over it.
const LINE_PX = 28;

type Shown =
  | { kind: "idle" }
  | { kind: "loading"; word: string }
  | { kind: "done"; word: string; result: DictionaryLookup }
  | { kind: "error"; failure: unknown };

// A failure is kept as it came and put into words when shown (describeFailure, signedOut.tsx), so a language switch
// re-renders it and a 401 is said in words with the way to sign in, never as "(401) …".
type StatusState = { kind: "loading" } | { kind: "failed"; failure: unknown } | { kind: "ok"; status: DictionaryStatus };

type CaretDoc = Document & {
  caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
};

function selectedText(box: HTMLElement, capped = true): string | null {
  const sel = window.getSelection?.();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  if (!sel.anchorNode || !sel.focusNode || !box.contains(sel.anchorNode) || !box.contains(sel.focusNode)) return null;
  const text = sel.toString().replace(/\s+/g, " ").trim();
  return text !== "" && (!capped || [...text].length <= MAX_QUERY) ? text : null;
}

type Picked = { word: string; before: string | null; range: Range | null };
type Tap = { clientY: number; winY: number; boxY: number; scroller: HTMLElement | null; at: number };

// The nearest ancestor that scrolls the text itself (Reading's passage on a wide screen scrolls in its own box, where a
// window scroll leaves the tapped line under the sticky panel); null when the window scrolls it.
function scrollBox(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const oy = window.getComputedStyle(p).overflowY;
    if ((oy === "auto" || oy === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

// The word the selection starts on is in a text node: the word in front of it, when only spaces part them.
function beforeSelection(box: HTMLElement): string | null {
  const sel = window.getSelection?.();
  if (!sel || sel.rangeCount === 0) return null;
  const r = sel.getRangeAt(0);
  if (r.startContainer.nodeType !== Node.TEXT_NODE || !box.contains(r.startContainer)) return null;
  return wordBefore((r.startContainer as Text).data, r.startOffset);
}

function wordFromPoint(box: HTMLElement, x: number, y: number): Picked | null {
  const doc = document as CaretDoc;
  let node: Node | null = null;
  let offset = 0;
  const pos = doc.caretPositionFromPoint?.(x, y);
  if (pos) {
    node = pos.offsetNode;
    offset = pos.offset;
  } else {
    const range = doc.caretRangeFromPoint?.(x, y);
    if (range) {
      node = range.startContainer;
      offset = range.startOffset;
    }
  }
  if (!node || node.nodeType !== Node.TEXT_NODE || !box.contains(node)) {
    const sel = window.getSelection?.();
    if (!sel || !sel.anchorNode || sel.anchorNode.nodeType !== Node.TEXT_NODE || !box.contains(sel.anchorNode)) return null;
    node = sel.anchorNode;
    offset = sel.anchorOffset;
  }
  const text = (node as Text).data;
  const span = wordSpanAt(text, offset);
  if (!span) return null;
  const range = document.createRange();
  range.setStart(node, span[0]);
  range.setEnd(node, span[1]);
  return { word: text.slice(span[0], span[1]), before: wordBefore(text, span[0]), range };
}

export function WordLookup({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  const inputId = `word-lookup-input${useId()}`; // one per panel: Reading and Listening are both kept mounted
  const panel = useRef<HTMLElement>(null);
  const [status, setStatus] = useState<StatusState>({ kind: "loading" });
  const [shown, setShown] = useState<Shown>({ kind: "idle" });
  const [typed, setTyped] = useState("");
  const [note, setNote] = useState<string | null>(null);
  // The help, the box and the two buttons: shown while there is no answer, folded away behind one toggle once there is
  // (on a phone the meanings must be the first thing in the panel). null = that automatic choice; a press or a word typed in
  // the box makes it explicit until the panel is closed.
  const [toolsOpen, setToolsOpen] = useState<boolean | null>(null);
  const seq = useRef(0);
  // Where the looked-up word was tapped (viewport y and the scroll offsets then, so a scroll in between does not matter),
  // when, and the box that scrolls the text (null: the window).
  const tap = useRef<Tap | null>(null);
  // For the save scope inside (lookupSlot.ts): the save row's place in the open panel, and the last lookup.
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const [looked, setLooked] = useState<{ seq: number; range: Range | null }>({ seq: 0, range: null });
  const slotValue = useMemo<LookupSlot>(() => ({ slot, ...looked }), [slot, looked]);

  // The dictionary status is read again once the page is signed in again (another tab; signedOut.tsx asks when this tab
  // is shown again) if the first read failed: a 401 there must not leave the panel dead until a reload.
  const access = useAccess();
  const [statusRead, setStatusRead] = useState(0);
  const failedRef = useRef(false);
  failedRef.current = status.kind === "failed";
  useEffect(() => {
    if (access === "ok" && failedRef.current) setStatusRead((n) => n + 1);
  }, [access]);
  useEffect(() => {
    let active = true;
    api.getDictionaryStatus().then(
      (s) => active && setStatus({ kind: "ok", status: s }),
      (e: unknown) => active && setStatus({ kind: "failed", failure: e }),
    );
    return () => {
      active = false;
    };
  }, [statusRead]);

  // At most one bar at the bottom edge (FLHR44 SP-001): while the panel shows an answer, the save bar's content is drawn
  // inside it (the .word-lookup-save slot, lookupSlot.ts) and the bar in the text stays static; the panel is the one thing
  // stuck there. (Before, the bar was stuck just above the panel and covered the tapped line in 6 of 7 saves on a phone.)
  // The panel still publishes its height as --word-lookup-h (styles.css keeps a bar's `bottom` clear of it). The panel sticks
  // only once it has an answer to show (CSS class "idle" otherwise, published as 0): an idle panel stuck there lay over the
  // first lines of a text that starts at the fold of a phone. An answer wholly below the screen is brought into view by the
  // smallest scroll.
  const idle = shown.kind === "idle";
  useLayoutEffect(() => {
    const el = box.current;
    const p = panel.current;
    if (!el) return;
    const publish = () => el.style.setProperty("--word-lookup-h", idle || !p ? "0px" : `${p.offsetHeight}px`);
    publish();
    if (!p || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(publish);
    ro.observe(p);
    return () => ro.disconnect();
  }, [idle]);
  useEffect(() => {
    // Only when it is wholly below the screen: moving the page for an answer already in view breaks a double-click.
    const top = panel.current?.getBoundingClientRect().top;
    if (!idle && top !== undefined && top >= window.innerHeight) panel.current?.scrollIntoView?.({ block: "nearest" });
  }, [idle, shown]);

  // A double-click on a word near the bottom edge: the first click opens the answer, the panel is stuck over that very line,
  // and the second click would land on the panel (the word never got selected). For a moment after it appears the panel lets
  // clicks through to the text. It is set in the same update that shows the panel (in look()), not in an effect after it: the
  // second click can follow the first within a millisecond, before an effect would have run.
  const [settling, setSettling] = useState(false);
  useEffect(() => {
    if (idle) {
      setSettling(false);
      return;
    }
    const id = window.setTimeout(() => setSettling(false), SETTLE_MS);
    return () => window.clearTimeout(id);
  }, [idle]);

  // What is stuck to the bottom edge lies over the line that was just tapped when the line is near the bottom edge (phone and
  // desktop alike): once the double-click moment is over (moving the page earlier would send its second click elsewhere), the
  // page moves just enough for the tapped line to end above the top of everything shown there. That is the panel's top:
  // while it shows an answer the save bar's content is inside it (lookupSlot.ts), so nothing else is stuck above it. That top
  // moves when the panel grows (the meanings or the save row arrive, a selection's row joins): it is measured again then,
  // until the next lookup or Close. A line already off the screen is left alone. A word typed in the box was not
  // tapped: nothing moves.
  useEffect(() => {
    const t0 = tap.current;
    if (shown.kind !== "done" || !t0) return;
    const fit = () => {
      const p = panel.current;
      if (!p || tap.current !== t0) return;
      const top = p.getBoundingClientRect().top;
      if (top >= window.innerHeight) return;
      const moved = window.scrollY - t0.winY + (t0.scroller ? t0.scroller.scrollTop - t0.boxY : 0);
      const lineBottom = t0.clientY - moved + LINE_PX;
      if (lineBottom <= top || lineBottom - LINE_PX >= window.innerHeight) return;
      if (t0.scroller) t0.scroller.scrollBy?.({ top: lineBottom - top });
      else window.scrollBy?.({ top: lineBottom - top });
    };
    let ro: ResizeObserver | null = null;
    const id = window.setTimeout(() => {
      fit();
      if (typeof ResizeObserver === "undefined" || !panel.current) return;
      ro = new ResizeObserver(fit);
      ro.observe(panel.current);
    }, Math.max(0, t0.at + SETTLE_MS - Date.now()));
    return () => {
      window.clearTimeout(id);
      ro?.disconnect();
    };
  }, [shown]);

  const ready = status.kind === "ok" && status.status.state === "ready";

  const look = (raw: string, before: string | null = null, range: Range | null = null) => {
    const word = raw.trim();
    if (!ready || word === "" || [...word].length > MAX_QUERY) return;
    if (!HAS_WORD.test(word)) {
      setNote(t("lookup.punctuation", { word }));
      return;
    }
    const mine = ++seq.current;
    setTyped(word);
    setNote(null);
    if (idle) setSettling(true);
    setShown({ kind: "loading", word });
    setLooked({ seq: mine, range });
    api.lookupWord(word, fetch, before ?? undefined).then(
      (result) => mine === seq.current && setShown({ kind: "done", word, result }),
      (e: unknown) => mine === seq.current && setShown({ kind: "error", failure: e }),
    );
  };

  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    if (!ready || !box.current) return;
    const target = e.target as HTMLElement;
    if (target.closest("button, a, input, textarea, select, summary, [role='button'], .word-lookup-panel")) return;
    if (!target.closest("[lang='fr']")) return;
    // A drag over several words is a phrase being chosen (to save it, where the page
    // offers that): it is not a lookup. The button below still looks a phrase up.
    // (Not capped: a drag too long to look up must not fall through to the word under it.)
    const picked = selectedText(box.current, false);
    if (picked !== null && /\s/.test(picked)) return;
    const sel = window.getSelection?.();
    const found: Picked | null =
      picked !== null
        ? { word: picked, before: beforeSelection(box.current), range: sel && sel.rangeCount > 0 ? sel.getRangeAt(0).cloneRange() : null }
        : wordFromPoint(box.current, e.clientX, e.clientY);
    if (!found) return;
    const scroller = scrollBox(box.current);
    tap.current = { clientY: e.clientY, winY: window.scrollY, boxY: scroller?.scrollTop ?? 0, scroller, at: Date.now() };
    look(found.word, found.before, found.range);
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    tap.current = null;
    setToolsOpen(true);
    look(typed);
  };

  const fromSelection = () => {
    const word = box.current ? selectedText(box.current) : null;
    tap.current = null;
    if (word) look(word, box.current ? beforeSelection(box.current) : null);
    else setNote(t("lookup.noSelection"));
  };

  const close = () => {
    seq.current++;
    setLooked({ seq: seq.current, range: null });
    tap.current = null;
    setShown({ kind: "idle" });
    setToolsOpen(null);
    setNote(null);
  };

  // Signed in again (another tab): the panel's "signed out" goes with the page's notice.
  const signedOutShown = shown.kind === "error" && isSignedOut(shown.failure);
  useEffect(() => {
    if (access === "ok" && signedOutShown) close();
    // close only reads refs and setters
  }, [access, signedOutShown]);

  const showTools = toolsOpen ?? idle;
  const st = status.kind === "ok" ? status.status : null;

  return (
    <div className="word-lookup" ref={box} onClick={onClick}>
      <LookupSlotContext.Provider value={slotValue}>{children}</LookupSlotContext.Provider>
      <section ref={panel} className={idle ? "word-lookup-panel idle" : settling ? "word-lookup-panel settling" : "word-lookup-panel"} aria-label={t("lookup.region")}>
        {status.kind === "failed" ? (
          isSignedOut(status.failure) ? (
            <p className="hint">
              {t("lookup.statusSignedOut")} <SignInLink />
            </p>
          ) : (
            <p className="hint">{t("lookup.statusFailed", { message: describeFailure(t, status.failure) })}</p>
          )
        ) : status.kind === "ok" && status.status.state === "disabled" ? (
          <p className="hint">{t("lookup.disabled")}</p>
        ) : status.kind === "ok" && status.status.state === "error" ? (
          <p className="hint">{t("lookup.unusable", { message: status.status.message })}</p>
        ) : ready ? (
          <>
            {!idle ? (
              <div className="word-lookup-result" aria-live="polite">
                {/* the save row (SavePhraseScope draws into it): Save word next to the meaning, not in a bar above the panel */}
                <div ref={setSlot} className="word-lookup-save" />
                <Result shown={shown} onClose={close} />
              </div>
            ) : null}
            {note ? <p className="hint">{note}</p> : null}
            {!idle ? (
              <button type="button" className="ghost word-lookup-toggle" aria-expanded={showTools} onClick={() => setToolsOpen(!showTools)}>
                {t("lookup.tools")}
              </button>
            ) : null}
            {showTools ? (
              <>
                <p className="hint">{t("lookup.hint", { entries: status.status.entries })}</p>
                <form className="word-lookup-form" onSubmit={onSubmit} onKeyDown={(e) => e.key === "Escape" && close()}>
                  <label htmlFor={inputId} className="visually-hidden">
                    {t("lookup.input")}
                  </label>
                  <input
                    id={inputId}
                    lang="fr"
                    type="text"
                    value={typed}
                    maxLength={MAX_QUERY}
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    onChange={(e) => setTyped(e.target.value)}
                  />
                  <button type="submit" disabled={typed.trim() === ""}>
                    {t("lookup.button")}
                  </button>
                  <button type="button" className="ghost" onClick={fromSelection}>
                    {t("lookup.selection")}
                  </button>
                </form>
              </>
            ) : null}
            <Licence status={st} />
          </>
        ) : null}
      </section>
    </div>
  );
}

// One line: where the meanings come from and under which licence (read by the server from the LICENCE.txt next to the
// dictionary file). The link is offered only for an https address.
function Licence({ status }: { status: DictionaryStatus | null }) {
  const { t } = useI18n();
  if (!status?.source && !status?.licence) return <p className="hint word-lookup-licence">{t("lookup.sourceUnknown")}</p>;
  const url = status.licence_url && status.licence_url.startsWith("https://") ? status.licence_url : "";
  return (
    <p className="hint word-lookup-licence">
      {status.source ? <span>{t("lookup.source", { source: status.source })}</span> : null}{" "}
      {status.licence ? (
        url ? (
          <a href={url} target="_blank" rel="noopener noreferrer">
            {t("lookup.licence", { licence: status.licence })}
          </a>
        ) : (
          <span>{t("lookup.licence", { licence: status.licence })}</span>
        )
      ) : null}
    </p>
  );
}

function Result({ shown, onClose }: { shown: Shown; onClose: () => void }) {
  const { t } = useI18n();
  if (shown.kind === "idle") return null;
  if (shown.kind === "loading") return <p className="hint" role="status">{t("lookup.searching", { word: shown.word })}</p>;
  if (shown.kind === "error")
    return isSignedOut(shown.failure) ? (
      <p className="banner error" role="alert">
        {t("lookup.signedOut")} <SignInLink />
      </p>
    ) : (
      <p className="banner error" role="alert">
        {t("lookup.failed", { message: describeFailure(t, shown.failure) })}
      </p>
    );
  const r = shown.result;
  const forms = r.forms ?? [];
  return (
    <div className="word-lookup-card" role="group" aria-label={t("lookup.result", { word: shown.word })}>
      {r.found ? (
        <>
          {r.match === "accent_folded" ? <p className="hint">{t("lookup.folded", { entry: r.entries[0].word })}</p> : null}
          {r.match === "after_elision" ? <p className="hint">{t("lookup.elision", { entry: r.entries[0].word, word: shown.word })}</p> : null}
          {r.match === "inflected" ? (
            <>
              <p className="hint">{forms.length > 1 ? t("lookup.inflectedSeveral", { word: shown.word, count: forms.length }) : t("lookup.inflected", { word: shown.word })}</p>
              {forms.map((f, i) => (
                <FormBlock key={i} form={f} />
              ))}
            </>
          ) : (
            <>
              {r.entries.map((e, i) => (
                <EntryBlock key={i} entry={e} />
              ))}
              {forms.length > 0 ? (
                <>
                  <p className="hint">{t("lookup.alsoForm", { word: shown.word })}</p>
                  {forms.map((f, i) => (
                    <FormBlock key={i} form={f} />
                  ))}
                </>
              ) : null}
            </>
          )}
        </>
      ) : (
        <p>{t("lookup.notFound", { word: shown.word })}</p>
      )}
      <button type="button" className="ghost" onClick={onClose}>
        {t("lookup.close")}
      </button>
    </div>
  );
}

function EntryBlock({ entry }: { entry: DictionaryEntry }) {
  return (
    <div className="word-lookup-entry">
      <strong lang="fr" className="french">
        {entry.word}
      </strong>
      {entry.pos ? <span className="tag">{entry.pos}</span> : null}
      <ol>
        {entry.meanings.map((m, j) => (
          <li key={j}>{m}</li>
        ))}
      </ol>
    </div>
  );
}

const RULE_LABEL: Record<DictionaryFormRule, MessageKey> = {
  plural: "lookup.rule.plural",
  feminine: "lookup.rule.feminine",
  feminine_plural: "lookup.rule.feminine_plural",
  verb_er: "lookup.rule.verb_er",
  verb_ir: "lookup.rule.verb_ir",
  verb_re: "lookup.rule.verb_re",
  irregular_verb: "lookup.rule.irregular_verb",
  irregular_adjective: "lookup.rule.irregular_adjective",
  elision: "lookup.rule.elision",
  hyphen: "lookup.rule.hyphen",
};

// One base word the word-form rules found, the rules that lead to it, and its entries.
function FormBlock({ form }: { form: DictionaryForm }) {
  const { t } = useI18n();
  return (
    <div className="word-lookup-base">
      <p>
        <strong>{t("lookup.formOf", { lemma: form.lemma })}</strong>
      </p>
      <p className="hint">
        <span>{t("lookup.formRules")}</span>{" "}
        {form.rules.map((rule) => (
          <span key={rule} className="tag">
            {rule in RULE_LABEL ? t(RULE_LABEL[rule]) : rule}
          </span>
        ))}
      </p>
      {form.entries.map((e, i) => (
        <EntryBlock key={i} entry={e} />
      ))}
    </div>
  );
}
