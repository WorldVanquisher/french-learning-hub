import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from "react";
import { ensureStickyRoom } from "./stickyRoom";
import * as api from "../api/client";
import { ApiError } from "../api/client";
import { useI18n, type MessageKey } from "../i18n";
import type { DictionaryEntry, DictionaryForm, DictionaryFormRule, DictionaryLookup, DictionaryStatus } from "../types/dictionary";
import { wordAt } from "./wordAt";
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

const describe = (e: unknown) => (e instanceof ApiError ? `(${e.status}) ${e.message}` : e instanceof Error ? e.message : String(e));

type Shown =
  | { kind: "idle" }
  | { kind: "loading"; word: string }
  | { kind: "done"; word: string; result: DictionaryLookup }
  | { kind: "error"; message: string };

type StatusState = { kind: "loading" } | { kind: "failed"; message: string } | { kind: "ok"; status: DictionaryStatus };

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

function wordFromPoint(box: HTMLElement, x: number, y: number): string | null {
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
  return wordAt((node as Text).data, offset);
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
  const seq = useRef(0);

  useEffect(() => {
    let active = true;
    api.getDictionaryStatus().then(
      (s) => active && setStatus({ kind: "ok", status: s }),
      (e: unknown) => active && setStatus({ kind: "failed", message: describe(e) }),
    );
    return () => {
      active = false;
    };
  }, []);

  // One phone layout with the save bar (SavePhraseScope, styles.css): both stick to the bottom edge, the panel last and the
  // save bar just above it, so the Save word button and the answer are both on the screen. The panel publishes its height as
  // --word-lookup-h for the bar's `bottom`. The panel sticks only once it has an answer to show (CSS class "idle"
  // otherwise, published as 0): an idle panel stuck there lay over the first lines of a text that starts at the fold of a
  // phone, and the bar floated above an empty strip. An answer wholly below the screen is brought into view by the smallest
  // scroll.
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
    if (!idle) ensureStickyRoom(box.current); // a selection may already have the save bar up: both must fit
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

  const ready = status.kind === "ok" && status.status.state === "ready";

  const look = (raw: string) => {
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
    api.lookupWord(word).then(
      (result) => mine === seq.current && setShown({ kind: "done", word, result }),
      (e: unknown) => mine === seq.current && setShown({ kind: "error", message: describe(e) }),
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
    const word = picked ?? wordFromPoint(box.current, e.clientX, e.clientY);
    if (word) look(word);
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    look(typed);
  };

  const fromSelection = () => {
    const word = box.current ? selectedText(box.current) : null;
    if (word) look(word);
    else setNote(t("lookup.noSelection"));
  };

  const close = () => {
    seq.current++;
    setShown({ kind: "idle" });
    setNote(null);
  };

  return (
    <div className="word-lookup" ref={box} onClick={onClick}>
      {children}
      <section ref={panel} className={idle ? "word-lookup-panel idle" : settling ? "word-lookup-panel settling" : "word-lookup-panel"} aria-label={t("lookup.region")}>
        {status.kind === "failed" ? (
          <p className="hint">{t("lookup.statusFailed", { message: status.message })}</p>
        ) : status.kind === "ok" && status.status.state === "disabled" ? (
          <p className="hint">{t("lookup.disabled")}</p>
        ) : status.kind === "ok" && status.status.state === "error" ? (
          <p className="hint">{t("lookup.unusable", { message: status.status.message })}</p>
        ) : ready ? (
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
            {note ? <p className="hint">{note}</p> : null}
            <div className="word-lookup-result" aria-live="polite">
              <Result shown={shown} onClose={close} />
            </div>
          </>
        ) : null}
      </section>
    </div>
  );
}

function Result({ shown, onClose }: { shown: Shown; onClose: () => void }) {
  const { t } = useI18n();
  if (shown.kind === "idle") return null;
  if (shown.kind === "loading") return <p className="hint" role="status">{t("lookup.searching", { word: shown.word })}</p>;
  if (shown.kind === "error") return <p className="banner error" role="alert">{t("lookup.failed", { message: shown.message })}</p>;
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
