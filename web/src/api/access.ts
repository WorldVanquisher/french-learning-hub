// Whether the API currently answers this page. With sign-in on
// (FLH_AUTH_MODE=session) every request answers 401 once the session has ended:
// its lifetime is over, or the service restarted (sessions live in memory).
// request() reports each response here; SignedOutNotice shows the result. Only
// a 401 means "signed out" and only a success means "signed in": a 403, a 5xx
// or no response says nothing about the session.

export type Access = "ok" | "never-signed-in" | "session-ended";

let access: Access = "ok";
let answered = false; // this page has loaded something or tried to save, so it may hold drafts
const listeners = new Set<() => void>();

export function noteAccess(status: number, method = "GET"): void {
  const ok = status >= 200 && status < 300;
  if (!ok && status !== 401) return;
  if (ok || method !== "GET") answered = true; // a save that answered 401 leaves the typed text on the page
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

// Whether the last request got an answer at all. "lost" means no response
// arrived (offline, the server did not answer, or a read timed out); any
// response, whatever its status, means the connection is back. ConnectionNotice
// (signedOut.tsx) shows it; nothing is ever resent automatically.
export type Connection = "ok" | "lost";

let connection: Connection = "ok";
const connectionListeners = new Set<() => void>();

export function noteConnection(next: Connection): void {
  if (next === connection) return;
  connection = next;
  connectionListeners.forEach((notify) => notify());
}

export const currentConnection = (): Connection => connection;

export function onConnectionChange(notify: () => void): () => void {
  connectionListeners.add(notify);
  return () => void connectionListeners.delete(notify);
}
