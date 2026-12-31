import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from "react";
import * as api from "../api/client";
import { ApiError } from "../api/client";
import { useI18n } from "../i18n";
import type { DictionaryLookup, DictionaryStatus } from "../types/dictionary";
import { wordAt } from "./wordAt";
import "./WordLookup.css";

// Click-a-word lookup in the learner's own local dictionary file (private
// workbench; docs/DICTIONARY.md). It wraps French text that is already on the
// page: only text inside lang="fr" within it can be clicked, and a click on a
// button, link or field is left alone. Read-only: the lookup asks this server,
// which reads memory; nothing is stored and nothing leaves the machine. With no
// usable dictionary the panel says so and clicking does nothing.

const MAX_QUERY = 100;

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

  // The panel sticks to the bottom of the screen, and so does a select-to-save bar inside
  // the text: on a phone the panel would cover the bar's Save button. The panel's height
  // is published as --word-lookup-h and the bar sits above it (styles.css).
  useLayoutEffect(() => {
    const el = box.current;
    const p = panel.current;
    if (!el) return;
    const publish = () => el.style.setProperty("--word-lookup-h", `${p ? p.offsetHeight : 0}px`);
    publish();
    if (!p || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(publish);
    ro.observe(p);
    return () => ro.disconnect();
  });

  const ready = status.kind === "ok" && status.status.state === "ready";

  const look = (raw: string) => {
    const word = raw.trim();
    if (!ready || word === "" || [...word].length > MAX_QUERY) return;
    const mine = ++seq.current;
    setTyped(word);
    setNote(null);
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
      <section className="word-lookup-panel" ref={panel} aria-label={t("lookup.region")}>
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
              <label htmlFor="word-lookup-input" className="visually-hidden">
                {t("lookup.input")}
              </label>
              <input
                id="word-lookup-input"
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
  return (
    <div className="word-lookup-card" role="group" aria-label={t("lookup.result", { word: shown.word })}>
      {r.found ? (
        <>
          {r.match === "accent_folded" ? <p className="hint">{t("lookup.folded", { entry: r.entries[0].word })}</p> : null}
          {r.match === "after_elision" ? <p className="hint">{t("lookup.elision", { entry: r.entries[0].word, word: shown.word })}</p> : null}
          {r.entries.map((e, i) => (
            <div key={i} className="word-lookup-entry">
              <strong lang="fr" className="french">
                {e.word}
              </strong>
              {e.pos ? <span className="tag">{e.pos}</span> : null}
              <ol>
                {e.meanings.map((m, j) => (
                  <li key={j}>{m}</li>
                ))}
              </ol>
            </div>
          ))}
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
