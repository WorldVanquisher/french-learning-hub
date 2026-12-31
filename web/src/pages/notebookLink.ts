import { useEffect, useRef } from "react";
import { ApiError } from "../api/client";
import type { SourceRef, SourceType } from "../types/notebook";

// sourceRef is the optional source_ref a save path sends with its capture
// (Mistake Notebook v1): the exact stored item, by the record's id and the
// item's 1-based position. attempt is included only when the learner chose to.
export function sourceRef(type: SourceType, recordId: number, index: number, attempt = ""): SourceRef {
  const ref: SourceRef = { type, record_id: recordId, item: index + 1 };
  if (attempt.trim()) ref.attempt = attempt.trim();
  return ref;
}

// alreadySaved returns the record an item was already saved as (the server's
// 409 source_already_saved), or null.
export function alreadySaved(e: unknown): number | null {
  if (!(e instanceof ApiError) || e.status !== 409) return null;
  const body = e.body as { code?: string; entry_id?: number } | undefined;
  return body?.code === "source_already_saved" && typeof body.entry_id === "number" ? body.entry_id : null;
}

// useCaptureBody builds the learning_capture_v1 body of one save form under one
// capture ID, so a resend after a lost response replays the same capture (200,
// the record named). The ID is replaced only when what would be sent under it
// changed (the typed answer was edited, or "Include my answer" changed while the
// outcome was unknown): the server refuses the old ID with changed content (409,
// "Not saved", though the record may be stored), and answers a new ID for the
// same item with 409 source_already_saved and the record, shown as saved.
export function useCaptureBody(makeId: () => string): (fields: Record<string, unknown>) => string {
  const id = useRef<string | null>(null);
  const sent = useRef<string | null>(null);
  return (fields) => {
    const words = JSON.stringify(fields);
    if (id.current === null || (sent.current !== null && sent.current !== words)) id.current = makeId();
    sent.current = words;
    return JSON.stringify({ schema_version: "learning_capture_v1", capture_id: id.current, ...fields });
  };
}

// useFocusWhen moves keyboard focus to the element once `when` becomes true: the
// saved message that replaces a Save button, so focus never drops to the page body.
// The element needs tabIndex={-1}.
//
// Only when the learner is still where the save left them: on the pressed button,
// which went with the form it was in (so focus is on the page body, or on the
// removed button), or on the body itself. A learner who went on to another field
// while the response was on its way keeps their focus there.
// The move never scrolls (preventScroll): a learner who scrolled on to the next question
// while the response was on its way stays there; one who did not move sees the message
// anyway, because it stands where the button was.
export function useFocusWhen<T extends HTMLElement>(when: boolean) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!when) return;
    const active = document.activeElement;
    if (active === null || active === document.body || !active.isConnected) ref.current?.focus({ preventScroll: true });
  }, [when]);
  return ref;
}
