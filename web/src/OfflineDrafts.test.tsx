import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { listLearningRecords, NetworkError, READ_TIMEOUT_MS, saveWritingDraft } from "./api/client";
import { LocaleProvider } from "./i18n";
import { KEPT_DAYS, KEPT_PREFIX, dropKept, readKept, useKeptText, writeKept } from "./keptText";
import { describeFailure, RETURN_KEY, RETURN_MINUTES, rememberReturnAddress, restoreReturnAddress, SignedOutNotice } from "./signedOut";
import { en } from "./i18n/en";
import { zhCN } from "./i18n/zh-CN";

// W2D-001/002: no network, a timeout or a restart must not lose typed text,
// and must be said in words. Made-up text only.

const ok = (body: unknown = { records: [], next_before_entry_id: null }) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch;
const offline = vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))) as unknown as typeof fetch;
const read = (f: typeof fetch) => act(async () => void (await listLearningRecords({}, f).catch(() => undefined)));
const t = (key: keyof typeof en) => en[key];

afterEach(async () => {
  await read(ok()); // the connection state lives for the module: end every test answered
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("text kept on this device", () => {
  it("is read back, expires after the kept days, and is dropped on request", () => {
    writeKept("writing:1:1", "Bonjour Inès", 1_000);
    expect(window.localStorage.getItem(`${KEPT_PREFIX}writing:1:1`)).toContain("Bonjour Inès");
    expect(readKept("writing:1:1", 1_000 + 60_000)).toBe("Bonjour Inès");
    expect(readKept("writing:1:1", 1_000 + KEPT_DAYS * 86_400_000 + 1)).toBeNull();
    expect(window.localStorage.getItem(`${KEPT_PREFIX}writing:1:1`)).toBeNull();
    writeKept("writing:1:2", "Salut");
    dropKept("writing:1:2");
    expect(readKept("writing:1:2")).toBeNull();
  });

  it("ignores a value it cannot read instead of failing", () => {
    window.localStorage.setItem(`${KEPT_PREFIX}x`, "{not json");
    expect(readKept("x")).toBeNull();
  });

  function Field({ k, initial }: { k: string; initial: string }) {
    const { text, setText, restored, saved } = useKeptText(k, initial);
    return (
      <div>
        <textarea aria-label="field" value={text} onChange={(e) => setText(e.target.value)} />
        {restored ? <p>restored</p> : null}
        <button onClick={saved}>saved</button>
      </div>
    );
  }

  it("survives a remount, says it was restored, and is gone once saved", () => {
    render(<Field k="speaking:7:1" initial="" />);
    fireEvent.change(screen.getByLabelText("field"), { target: { value: "Je suis allée au marché" } });
    cleanup();
    render(<Field k="speaking:7:1" initial="" />);
    expect(screen.getByLabelText("field")).toHaveValue("Je suis allée au marché");
    expect(screen.getByText("restored")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "saved" }));
    expect(readKept("speaking:7:1")).toBeNull();
    cleanup();
    render(<Field k="speaking:7:1" initial="" />);
    expect(screen.getByLabelText("field")).toHaveValue("");
    expect(screen.queryByText("restored")).toBeNull();
  });

  it("keeps nothing while the text is the saved one", () => {
    render(<Field k="writing:3:2" initial="Texte enregistré" />);
    fireEvent.change(screen.getByLabelText("field"), { target: { value: "Texte enregistré!" } });
    expect(readKept("writing:3:2")).toBe("Texte enregistré!");
    fireEvent.change(screen.getByLabelText("field"), { target: { value: "Texte enregistré" } });
    expect(readKept("writing:3:2")).toBeNull();
  });
});

describe("no answer from the server", () => {
  const notice = () =>
    render(
      <LocaleProvider>
        <SignedOutNotice />
      </LocaleProvider>,
    );

  it("shows one notice in words, with a check that resends nothing, and goes away with the next answer", async () => {
    notice();
    expect(screen.queryByRole("alert")).toBeNull();
    await read(offline);
    expect(screen.getByRole("alert")).toHaveTextContent(t("app.connection.lost"));
    expect(screen.getByRole("alert")).not.toHaveTextContent("network error");
    const ready = vi.fn(async () => Promise.reject(new TypeError("Failed to fetch")));
    vi.stubGlobal("fetch", ready);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: t("app.connection.check") })));
    expect(ready).toHaveBeenCalledWith("/api/readyz", expect.objectContaining({ method: "GET" }));
    expect(await screen.findByText(t("app.connection.stillLost"))).toBeInTheDocument();
    await read(ok());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a save with no answer marks the connection lost too", async () => {
    notice();
    await act(async () => void (await saveWritingDraft(1, "Bonjour", offline).catch(() => undefined)));
    expect(screen.getByRole("alert")).toHaveTextContent(t("app.connection.lost"));
  });

  it("gives up a read that does not answer in time, and says so", async () => {
    vi.useFakeTimers();
    const hang = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))),
    ) as unknown as typeof fetch;
    const pending = listLearningRecords({}, hang).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS + 1);
    const e = await pending;
    expect(e).toBeInstanceOf(NetworkError);
    expect((e as NetworkError).timedOut).toBe(true);
    expect(describeFailure(t, e)).toBe(t("app.failure.timedOut"));
  });

  // OS-007: closing "Last 8 weeks" while it loads aborts its reads. That is the
  // page giving up, not the connection: no "No connection" notice may stay. A
  // read given up because it did not answer in time still says so.
  it("a read the page gave up itself is not a lost connection; a read that timed out is", async () => {
    notice();
    const hang = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))),
    ) as unknown as typeof fetch;
    const page = new AbortController();
    const abortable = ((input: string, init?: RequestInit) => hang(input, { ...init, signal: page.signal })) as unknown as typeof fetch;
    const pending = listLearningRecords({}, abortable).catch((e: unknown) => e);
    page.abort();
    await act(async () => void (await pending));
    expect(await pending).toBeInstanceOf(NetworkError);
    expect(screen.queryByRole("alert")).toBeNull();
    vi.useFakeTimers();
    const late = listLearningRecords({}, hang).catch((e: unknown) => e);
    await act(async () => void (await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS + 1)));
    expect(((await late) as NetworkError).timedOut).toBe(true);
    expect(screen.getByRole("alert")).toHaveTextContent(t("app.connection.lost"));
  });

  it("never gives up a write: its outcome would only become unknown", async () => {
    const seen: RequestInit[] = [];
    const record = vi.fn(async (_u: string, init: RequestInit) => {
      seen.push(init);
      return new Response("{}", { status: 201 });
    }) as unknown as typeof fetch;
    await saveWritingDraft(1, "Bonjour", record);
    expect(seen[0].signal).toBeUndefined();
  });

  it("describes no answer and a session that ended in words, in both languages", async () => {
    const lost = await listLearningRecords({}, offline).catch((e: unknown) => e);
    expect(describeFailure(t, lost)).toBe(en["app.failure.noResponse"]);
    const signedOut = vi.fn(async () => new Response(JSON.stringify({ error: "authentication required" }), { status: 401 })) as unknown as typeof fetch;
    const ended = await listLearningRecords({}, signedOut).catch((e: unknown) => e);
    expect(describeFailure(t, ended)).toBe(en["app.failure.signedOut"]);
    expect(describeFailure((k) => zhCN[k], ended)).toBe(zhCN["app.failure.signedOut"]);
    await read(ok());
  });
});

describe("back to the same page after signing in", () => {
  it("remembers the page when the sign-in link is followed, and opens it once on the next load", () => {
    window.history.replaceState(null, "", "/#/writing");
    rememberReturnAddress(1_000);
    window.history.replaceState(null, "", "/");
    expect(restoreReturnAddress(1_000 + 60_000)).toBe(true);
    expect(window.location.hash).toBe("#/writing");
    window.history.replaceState(null, "", "/");
    expect(restoreReturnAddress(1_000 + 60_000)).toBe(false);
    expect(window.location.hash).toBe("");
  });

  it("ignores a page remembered too long ago, an address that is not a section, and a load with its own address", () => {
    window.history.replaceState(null, "", "/#/speaking");
    rememberReturnAddress(0);
    window.history.replaceState(null, "", "/");
    expect(restoreReturnAddress(RETURN_MINUTES * 60_000 + 1)).toBe(false);
    window.localStorage.setItem(RETURN_KEY, JSON.stringify({ hash: "javascript:alert(1)", at: 0 }));
    expect(restoreReturnAddress(1)).toBe(false);
    window.history.replaceState(null, "", "/#/speaking");
    rememberReturnAddress(0);
    window.history.replaceState(null, "", "/#/reading");
    expect(restoreReturnAddress(1)).toBe(false);
    expect(window.location.hash).toBe("#/reading");
  });

  it("the sign-in link remembers the page it was followed from", async () => {
    window.history.replaceState(null, "", "/#/review-today");
    render(
      <LocaleProvider>
        <SignedOutNotice />
      </LocaleProvider>,
    );
    const signedOut = vi.fn(async () => new Response(JSON.stringify({ error: "authentication required" }), { status: 401 })) as unknown as typeof fetch;
    await act(async () => void (await saveWritingDraft(1, "Bonjour", signedOut).catch(() => undefined)));
    const link = screen.getByRole("link", { name: "Sign in" });
    expect(screen.getByRole("alert")).toHaveTextContent(t("app.signedOut.returns"));
    link.addEventListener("click", (e) => e.preventDefault());
    fireEvent.click(link);
    expect(JSON.parse(window.localStorage.getItem(RETURN_KEY) ?? "{}")).toMatchObject({ hash: "#/review-today" });
  });
});

// Review of W2D-001 (flh-offlineDrev): only the Writing editor, the Speaking
// transcript and Make practice keep unsaved text on this device (keptText.ts).
// The notice is shown on every page, and a failure text in any section, so
// neither may promise that every typed text is kept: a learner on another page
// who reloads on that promise would lose what they typed.
describe("what the no-connection words promise", () => {
  it("names the places that keep text and says other text is only in the page", () => {
    expect(en["app.connection.lost"]).toMatch(/Writing/);
    expect(en["app.connection.lost"]).toMatch(/Speaking/);
    expect(en["app.connection.lost"]).toMatch(/Make practice/);
    expect(en["app.connection.lost"]).toMatch(/only in this page/);
    expect(zhCN["app.connection.lost"]).toMatch(/写作/);
    expect(zhCN["app.connection.lost"]).toMatch(/口语/);
    expect(zhCN["app.connection.lost"]).toMatch(/制作练习/);
    expect(zhCN["app.connection.lost"]).toMatch(/只在这个页面/);
  });
  it("a section's failure text promises nothing about typed text", () => {
    for (const key of ["app.failure.noResponse", "app.failure.timedOut"] as const) {
      expect(en[key]).not.toMatch(/kept/);
      expect(zhCN[key]).not.toMatch(/留在/);
    }
  });
});
