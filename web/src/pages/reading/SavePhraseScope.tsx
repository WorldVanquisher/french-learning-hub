import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import * as api from "../../api/client";
import { ApiError } from "../../api/client";
import { LookupSlotContext } from "../../components/lookupSlot";
import { useI18n } from "../../i18n";
import { describeFailure, isSignedOut, SignInLink } from "../../signedOut";
import type { SavedPhrase, SavedPhraseSourceKind } from "../../types/savedPhrases";
import { markRanges, MAX_PHRASE_WORDS, phraseKey, phraseProblem, pickRange, pickSelection, wordCount, type Picked } from "./phraseSelection";
import { highlightsAvailable, publishMarks, savedPhrasesChanged, useSavedPhrasesFresh } from "./savedPhrasesSync";

// Select a word or phrase in a Reading passage or a revealed Listening transcript and
// save it with one press (private workbench; the public demo has neither page). The
// scope wraps the text; every paragraph or line inside it is marked data-phrase-unit.
//
// - One request: POST /saved-phrases. No model, no other request. The list of saved
//   phrases is read when the text opens, after a save or removal made anywhere in the
//   tab, and when the page is shown again (savedPhrasesSync.ts), only to mark them in
//   the text and to say "already saved"; a failure of that read is silent (the marks
//   are decoration).
// - The selection is kept until saved or cancelled, so moving focus to the button
//   (Tab, or a tap on a phone, which can clear the selection) does not lose it.
// - Saved phrases are marked with the CSS Custom Highlight API where the browser has
//   it: the text and the saved-word marks are not touched. The highlight is the union of
//   the ranges of every mounted text (Reading and Listening are both kept mounted).
// - Inside the dictionary panel (components/WordLookup.tsx, lookupSlot.ts): at most one bar at the bottom of the screen.
//   While the panel shows an answer, this bar's content is drawn inside the panel, and the tapped word is offered for
//   saving there (no long press needed). Each new lookup drops the previous "Saved … Undo"; closing the panel drops it too.
// - A failure is put into words when shown (describeFailure); a 401 says "signed out" with the Sign in link beside it.

// tapped: picked from the word tapped for the dictionary, not from a selection.
type Pending = { kind: "picked"; picked: Picked; tapped?: boolean } | { kind: "several" } | null;
type Status = { kind: "saved"; item: SavedPhrase } | { kind: "removed"; phrase: string } | { kind: "error"; failure: unknown } | { kind: "gone" } | null;

// A selection belongs to the text it was made in: when the text changes (another passage,
// a newer transcript) without the scope being unmounted, the kept selection must not be
// saved against the new source. The key drops it.
export function SavePhraseScope(props: { kind: SavedPhraseSourceKind; sourceId: number; children: ReactNode }) {
  return <SavePhraseScopeFor key={`${props.kind}-${props.sourceId}`} {...props} />;
}

function SavePhraseScopeFor({ kind, sourceId, children }: { kind: SavedPhraseSourceKind; sourceId: number; children: ReactNode }) {
  const { t } = useI18n();
  const root = useRef<HTMLDivElement>(null);
  const [saved, setSaved] = useState<SavedPhrase[]>([]);
  const [pending, setPending] = useState<Pending>(null);
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);
  const undoRef = useRef<HTMLButtonElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const lookup = useContext(LookupSlotContext);
  const slot = lookup?.slot ?? null;

  // A new lookup, or Close (which counts as one, WordLookup.tsx): the old "Saved … Undo" goes, so none is left stuck over the
  // text or the next word, and a tapped word in this text becomes the one offered for saving (a word
  // tapped elsewhere, or typed in the box, drops an earlier tapped word; a selection made by hand stays).
  const lookSeq = lookup?.seq ?? 0;
  const lookRange = lookup?.range ?? null;
  useEffect(() => {
    if (lookSeq === 0) return;
    setStatus(null);
    const r = lookRange && root.current && root.current.contains(lookRange.startContainer) ? pickRange(root.current, lookRange) : null;
    if (r?.ok) setPending((p) => (p?.kind === "picked" && p.picked.phrase === r.picked.phrase && p.picked.sentence === r.picked.sentence ? p : { kind: "picked", picked: r.picked, tapped: true }));
    else setPending((p) => (p?.kind === "picked" && p.tapped ? null : p));
  }, [lookSeq, lookRange]);

  // Reads are numbered: only the newest answer is kept, and none after unmount.
  const readSeq = useRef(0);
  const read = useCallback(() => {
    const n = ++readSeq.current;
    api.getSavedPhrases().then(
      (list) => n === readSeq.current && setSaved(list.items ?? []),
      () => {},
    );
  }, []);
  useEffect(() => {
    read();
    return () => {
      readSeq.current++;
    };
  }, [read]);
  useSavedPhrasesFresh(read);

  // Follow the selection: a new one replaces the pending one; losing it keeps it.
  useEffect(() => {
    const onChange = () => {
      if (!root.current) return;
      const r = pickSelection(root.current, window.getSelection());
      if (r.ok) {
        setPending((p) => (p?.kind === "picked" && p.picked.phrase === r.picked.phrase && p.picked.sentence === r.picked.sentence ? p : { kind: "picked", picked: r.picked }));
        setStatus(null);
      } else if (r.reason === "several") {
        setPending({ kind: "several" });
        setStatus(null);
      }
    };
    document.addEventListener("selectionchange", onChange);
    return () => document.removeEventListener("selectionchange", onChange);
  }, []);

  // Mark the saved phrases in the text (this text's share of the page-wide highlight).
  const owner = useRef(Symbol("saved-phrase-marks"));
  useEffect(() => {
    if (!highlightsAvailable() || !root.current) return;
    const me = owner.current;
    publishMarks(me, markRanges(root.current, [...new Set(saved.map((p) => p.phrase))]));
    return () => publishMarks(me, []);
  }, [saved, children]);

  useEffect(() => {
    if (status?.kind === "saved") undoRef.current?.focus();
  }, [status]);

  const picked = pending?.kind === "picked" ? pending.picked : null;

  // The bar is stuck to the bottom edge only while it has something to show (CSS class "idle" otherwise): an idle bar stuck
  // there lay over the first lines of a text that starts at the fold of a phone. While the dictionary panel shows an answer
  // the bar's content is inside the panel instead (slot), so the two are never stuck one above the other.
  const barActive = Boolean(picked || pending?.kind === "several" || status);

  // The bar is sticky inside this scope, so when the text starts near the bottom of the screen the bar lies below the
  // fold and the Save button cannot be seen. A new selection brings it into view by the smallest scroll ("nearest").
  const pickedKey = picked ? `${picked.phrase}\u0000${picked.sentence}` : null;
  useEffect(() => {
    if (pickedKey === null || slot) return; // inside the open panel: already on the screen, and the in-place bar is static
    barRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [pickedKey, slot]);
  const problem = picked ? phraseProblem(picked.phrase) : null;
  const existing = picked ? saved.find((p) => phraseKey(p.phrase) === phraseKey(picked.phrase) && phraseKey(p.sentence) === phraseKey(picked.sentence)) : undefined;

  const cancel = useCallback(() => {
    setPending(null);
    setStatus(null);
    window.getSelection()?.removeAllRanges();
  }, []);

  const save = async () => {
    if (!picked || problem || busy) return;
    setBusy(true);
    try {
      const res = await api.saveSavedPhrase({ phrase: picked.phrase, sentence: picked.sentence, source_kind: kind, source_id: sourceId, position: picked.position });
      setSaved((list) => [res.item, ...list.filter((p) => p.id !== res.item.id)]);
      setStatus({ kind: "saved", item: res.item });
      setPending(null);
      window.getSelection()?.removeAllRanges();
      savedPhrasesChanged();
    } catch (e) {
      // 410: the passage or transcript was removed while this page stayed open (starter course).
      if (e instanceof ApiError && e.status === 410) {
        setStatus({ kind: "gone" });
        setPending(null);
        window.getSelection()?.removeAllRanges();
      } else setStatus({ kind: "error", failure: e });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (p: SavedPhrase) => {
    if (busy) return;
    setBusy(true);
    try {
      await api.removeSavedPhrase(p.id);
      setSaved((list) => list.filter((x) => x.id !== p.id));
      setStatus({ kind: "removed", phrase: p.phrase });
      savedPhrasesChanged();
    } catch (e) {
      setStatus({ kind: "error", failure: e });
    } finally {
      setBusy(false);
    }
  };

  const message =
    status?.kind === "saved"
      ? t("vocabulary.phrase.saved", { phrase: status.item.phrase })
      : status?.kind === "removed"
        ? t("vocabulary.phrase.removed", { phrase: status.phrase })
        : status?.kind === "error"
          ? isSignedOut(status.failure)
            ? t("vocabulary.phrase.signedOut")
            : t("vocabulary.phrase.failed", { message: describeFailure(t, status.failure) })
          : status?.kind === "gone"
            ? t("vocabulary.phrase.sourceGone")
            : pending?.kind === "several"
              ? t("vocabulary.phrase.several")
              : picked
                ? problem
                  ? t("vocabulary.phrase.tooLong", { max: MAX_PHRASE_WORDS, count: wordCount(picked.phrase) })
                  : existing
                    ? t("vocabulary.phrase.already", { phrase: picked.phrase })
                    : t("vocabulary.phrase.selected", { phrase: picked.phrase })
                : t("vocabulary.phrase.hint");
  const content = (
    <>
      <p className="hint" role="status" aria-live="polite" aria-atomic="true">
        {message}
        {status?.kind === "error" && isSignedOut(status.failure) ? (
          <>
            {" "}
            <SignInLink />
          </>
        ) : null}
      </p>
      <span className="actions">
        {picked && !problem && !existing ? (
          <button type="button" id="save-phrase-button" disabled={busy} onClick={() => void save()}>
            {t("vocabulary.phrase.save")}
          </button>
        ) : null}
        {picked && existing ? (
          <button type="button" className="ghost" disabled={busy} onClick={() => void remove(existing)}>
            {t("vocabulary.phrase.remove")}
          </button>
        ) : null}
        {status?.kind === "saved" ? (
          <button type="button" className="ghost" ref={undoRef} disabled={busy} onClick={() => void remove(status.item)}>
            {t("vocabulary.phrase.undo")}
          </button>
        ) : null}
        {picked || pending?.kind === "several" ? (
          <button type="button" className="ghost" onClick={cancel}>
            {t("vocabulary.phrase.cancel")}
          </button>
        ) : null}
      </span>
    </>
  );
  const onKeyDown = (e: { key: string }) => e.key === "Escape" && cancel();

  return (
    <div ref={root} className="save-phrase-scope">
      {children}
      {slot ? (
        <>
          {/* the panel is open: the bar stays in place only as the static hint, its content is inside the panel */}
          <div ref={barRef} className="save-phrase-bar idle">
            <p className="hint">{t("vocabulary.phrase.hint")}</p>
          </div>
          {barActive
            ? createPortal(
                <div className="save-phrase-inpanel" role="region" aria-label={t("vocabulary.phrase.region")} onKeyDown={onKeyDown}>
                  {content}
                </div>,
                slot,
              )
            : null}
        </>
      ) : (
        <div ref={barRef} className={barActive ? "save-phrase-bar" : "save-phrase-bar idle"} role="region" aria-label={t("vocabulary.phrase.region")} onKeyDown={onKeyDown}>
          {content}
        </div>
      )}
    </div>
  );
}
