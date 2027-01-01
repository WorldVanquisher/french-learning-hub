// The "Saved from texts" list: read, remove, practise. A fake of /saved-phrases only.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "../i18n";
import type { SavedPhrase } from "../types/savedPhrases";
import { SavedPhrases } from "./SavedPhrases";

const p = (id: number, phrase: string, sentence: string, extra: Partial<SavedPhrase> = {}): SavedPhrase => ({
  id, phrase, sentence, source_kind: "reading", source_id: 3, source_position: "p2", saved: true, saved_at: "t", changed_at: "t", ...extra,
});
let store: SavedPhrase[];
let calls: string[];
let listFails: boolean;
let lookup: (url: URL) => Response;
let dictStatus: () => Response;
const entry = (word: string, pos: string, meanings: string[]) => ({ word, pos, meanings });
const found = (word: string, entries: ReturnType<typeof entry>[], extra: Record<string, unknown> = {}) =>
  json({ schema_version: "dictionary_lookup_v1", word, normalized: word, found: true, match: "exact", entries, forms: [], ...extra });
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  calls = [];
  listFails = false;
  dictStatus = () => json({ schema_version: "dictionary_status_v1", format: "jsonl", state: "ready", entries: 3, message: "", source: "Test Wiktionary", licence: "CC BY-SA 4.0", licence_url: "https://example.org/licence" });
  lookup = (url) => found(url.searchParams.get("word") ?? "", [entry("rendez-vous", "noun", ["appointment", "meeting"])]);
  store = [p(2, "l’hiver", "Il aime l'hiver.", { source_kind: "listening", source_id: 9, source_position: "4" }), p(1, "rendez-vous", "On a pris un rendez-vous pour jeudi.")];
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push(`${method} ${url.pathname}`);
    if (url.pathname === "/api/dictionary/lookup") return lookup(url);
    if (url.pathname === "/api/dictionary/status") return dictStatus();
    if (method === "GET") return listFails ? json({ error: "down" }, 500) : json({ schema_version: "saved_phrases_v1", rule: "r", saved: store.length, items: store });
    const id = Number(url.pathname.split("/").pop());
    store = store.filter((x) => x.id !== id);
    return json({ id, saved: false, changed: true });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const renderList = () => render(<LocaleProvider><SavedPhrases /></LocaleProvider>);

describe("Saved from texts", () => {
  it("lists each phrase with its sentence and where it came from, and counts them", async () => {
    renderList();
    expect(await screen.findByRole("heading", { name: "Saved from texts (2)" })).toBeTruthy();
    const row = document.querySelector('[data-saved-phrase="2"]') as HTMLElement;
    expect(within(row).getByText("l’hiver")).toBeTruthy();
    expect(within(row).getByText("Il aime l'hiver.")).toBeTruthy();
    expect(within(row).getByText("Listening #9, line 4")).toBeTruthy();
    expect(within(document.querySelector('[data-saved-phrase="1"]') as HTMLElement).getByText("Reading #3, p2")).toBeTruthy();
  });

  // My reports names a lesson by its lesson (Reading) or material (Listening) number. The saved
  // list named the passage or transcript row instead, so one lesson showed two numbers.
  it("names the source by the same lesson number as My reports", async () => {
    store = [p(5, "hiver", "Il aime l'hiver.", { source_id: 31, source_lesson_id: 12 }), p(6, "jeudi", "Pour jeudi.", { source_kind: "listening", source_id: 40, source_lesson_id: 7, source_position: "2" })];
    renderList();
    expect(await screen.findByText("Reading #12, p2")).toBeTruthy();
    expect(screen.getByText("Listening #7, line 2")).toBeTruthy();
  });
  it("does not show a passage id as a lesson number when the text is gone (source_lesson_id null)", async () => {
    store = [p(5, "hiver", "Il aime l'hiver.", { source_id: 31, source_lesson_id: null })];
    renderList();
    expect(await screen.findByText("Reading #?, p2")).toBeTruthy();
    expect(screen.queryByText(/#31/)).toBeNull();
  });

  it("says what to do when nothing is saved", async () => {
    store = [];
    renderList();
    expect(await screen.findByText(/Nothing saved from a text yet/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Cloze round/ })).toBeNull();
  });
  it("removes one phrase with one press and reads the list again", async () => {
    renderList();
    fireEvent.click(await screen.findByRole("button", { name: "Remove rendez-vous from my list" }));
    await waitFor(() => expect(screen.getByRole("heading", { name: "Saved from texts (1)" })).toBeTruthy());
    expect(calls).toContain("DELETE /api/saved-phrases/1");
    expect(document.querySelector('[data-saved-phrase="1"]')).toBeNull();
  });
  it("shows a failed read with a retry that works", async () => {
    listFails = true;
    renderList();
    expect((await screen.findByRole("alert")).textContent).toContain("Could not read your saved words");
    listFails = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("heading", { name: "Saved from texts (2)" })).toBeTruthy();
  });
  it("starts a cloze round over the saved sentences and sends nothing", async () => {
    renderList();
    fireEvent.click(await screen.findByRole("button", { name: "Cloze round (2)" }));
    expect(await screen.findByRole("region", { name: "Cloze round" })).toBeTruthy();
    expect(calls.filter((c) => !c.startsWith("GET"))).toEqual([]);
  });

  // SW-001: each saved word says the day it was saved (saved_at, the first save), in the interface language.
  it("shows the day each word was saved, and nothing for a date it cannot read", async () => {
    store = [p(1, "rendez-vous", "On a pris un rendez-vous.", { saved_at: "2027-01-04T15:00:00Z", changed_at: "2027-01-09T15:00:00Z" }), p(2, "hiver", "Il aime l'hiver.", { saved_at: "not a date" })];
    renderList();
    const row = (await screen.findByText("rendez-vous")).closest("li") as HTMLElement;
    expect(within(row).getByText("Saved Jan 4, 2027")).toBeTruthy();
    const other = document.querySelector('[data-saved-phrase="2"]') as HTMLElement;
    expect(within(other).queryByText(/^Saved /)).toBeNull();
  });

  // SW-001: the meaning comes from the local dictionary (GET /dictionary/lookup, the Reading lookup's source),
  // read only when asked for, and shown under the word.
  it("looks the word up in the local dictionary only when asked, and shows its meanings", async () => {
    renderList();
    const row = (await screen.findByText("rendez-vous")).closest("li") as HTMLElement;
    expect(calls.filter((c) => c.includes("/dictionary/"))).toEqual([]);
    fireEvent.click(within(row).getByRole("button", { name: "Meaning of rendez-vous" }));
    const card = await within(row).findByRole("group", { name: "Meaning of rendez-vous" });
    expect(within(card).getByText("appointment")).toBeTruthy();
    expect(within(card).getByText("meeting")).toBeTruthy();
    expect(within(card).getByText("noun")).toBeTruthy();
    expect(calls.filter((c) => c.includes("/dictionary/")).sort()).toEqual(["GET /api/dictionary/lookup", "GET /api/dictionary/status"]);
    // A second press hides it again without another request.
    fireEvent.click(within(row).getByRole("button", { name: "Hide the meaning of rendez-vous" }));
    expect(within(row).queryByRole("group", { name: "Meaning of rendez-vous" })).toBeNull();
    expect(calls.filter((c) => c.includes("/dictionary/"))).toHaveLength(2);
  });
  it("sends the word in front of it in its sentence, as the Reading lookup does", async () => {
    let asked: URL | null = null;
    lookup = (url) => {
      asked = url;
      return found("tire", [entry("tire", "noun", ["pull"])]);
    };
    store = [p(1, "tire", "Elle prend la tire.")];
    renderList();
    fireEvent.click(await screen.findByRole("button", { name: "Meaning of tire" }));
    await screen.findByText("pull");
    expect(asked!.searchParams.get("word")).toBe("tire");
    expect(asked!.searchParams.get("before")).toBe("la");
  });
  it("takes the word in front of the phrase where it stands on its own, not inside an earlier word", async () => {
    let asked: URL | null = null;
    lookup = (url) => {
      asked = url;
      return found("tire", [entry("tire", "noun", ["pull"])]);
    };
    store = [p(1, "tire", "Il retire la tire.")];
    renderList();
    fireEvent.click(await screen.findByRole("button", { name: "Meaning of tire" }));
    await screen.findByText("pull");
    expect(asked!.searchParams.get("before")).toBe("la");
  });
  it("shows the base word the spelling rules lead to for an inflected form", async () => {
    lookup = () => found("fermée", [], { match: "inflected", forms: [{ lemma: "fermer", of: "fermée", rules: ["verb_er"], entries: [entry("fermer", "verb", ["to close"])] }] });
    store = [p(1, "fermée", "La station sera fermée.")];
    renderList();
    fireEvent.click(await screen.findByRole("button", { name: "Meaning of fermée" }));
    expect(await screen.findByText("A form of “fermer”")).toBeTruthy();
    expect(screen.getByText("to close")).toBeTruthy();
  });
  it("says so when the dictionary has no entry, and does not invent one", async () => {
    lookup = () => json({ schema_version: "dictionary_lookup_v1", word: "pouvez", normalized: "pouvez", found: false, match: "", entries: [], forms: [] });
    store = [p(1, "pouvez", "Vous pouvez venir.")];
    renderList();
    fireEvent.click(await screen.findByRole("button", { name: "Meaning of pouvez" }));
    expect(await screen.findByText("“pouvez” is not in your local dictionary.")).toBeTruthy();
  });
  it("says why when the lookup fails (no dictionary file), and keeps the list", async () => {
    lookup = () => json({ error: "there is no usable dictionary file", state: "disabled" }, 503);
    renderList();
    fireEvent.click(await screen.findByRole("button", { name: "Meaning of rendez-vous" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Could not look up the meaning: (503) there is no usable dictionary file");
    expect(screen.getByRole("heading", { name: "Saved from texts (2)" })).toBeTruthy();
  });

  // docs/DICTIONARY.md: the lookup names the dictionary's source and licence; the status is read once per list.
  it("names the dictionary's source and licence under the meaning, reading the status once for the list", async () => {
    renderList();
    fireEvent.click(await screen.findByRole("button", { name: "Meaning of rendez-vous" }));
    const card = await screen.findByRole("group", { name: "Meaning of rendez-vous" });
    expect(within(card).getByText("Dictionary: Test Wiktionary.")).toBeTruthy();
    expect(within(card).getByRole("link", { name: "Licence: CC BY-SA 4.0" }).getAttribute("href")).toBe("https://example.org/licence");
    fireEvent.click(screen.getByRole("button", { name: "Meaning of l’hiver" }));
    await screen.findByRole("group", { name: "Meaning of l’hiver" });
    expect(calls.filter((c) => c === "GET /api/dictionary/status")).toHaveLength(1);
  });
  it("still shows the meaning when the dictionary status cannot be read", async () => {
    dictStatus = () => json({ error: "down" }, 500);
    renderList();
    fireEvent.click(await screen.findByRole("button", { name: "Meaning of rendez-vous" }));
    const card = await screen.findByRole("group", { name: "Meaning of rendez-vous" });
    expect(within(card).getByText("appointment")).toBeTruthy();
    expect(within(card).getByText(/its source and licence are in the file's LICENCE.txt/)).toBeTruthy();
  });
});
