// Whether the API currently answers this page. With sign-in on
// (FLH_AUTH_MODE=session) every request answers 401 once the session has ended:
// its lifetime is over, or the service restarted (sessions live in memory).
// request() reports each response here; SignedOutNotice shows the result. Only
// a 401 means "signed out" and only a success means "signed in": a 403, a 5xx
// or no response says nothing about the session.

export type Access = "ok" | "never-signed-in" | "session-ended";

let access: Access = "ok";
let answered = false; // this page has loaded or saved something, so it may hold drafts
const listeners = new Set<() => void>();

export function noteAccess(status: number): void {
  const ok = status >= 200 && status < 300;
  if (!ok && status !== 401) return;
  if (ok) answered = true;
  const next: Access = ok ? "ok" : answered ? "session-ended" : "never-signed-in";
  if (next === access) return;
  access = next;
  listeners.forEach((notify) => notify());
}

export const currentAccess = (): Access => access;

export function onAccessChange(notify: () => void): () => void {
  listeners.add(notify);
  return () => void listeners.delete(notify);
}
