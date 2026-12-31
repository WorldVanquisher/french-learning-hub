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
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  calls = [];
  listFails = false;
  store = [p(2, "l’hiver", "Il aime l'hiver.", { source_kind: "listening", source_id: 9, source_position: "4" }), p(1, "rendez-vous", "On a pris un rendez-vous pour jeudi.")];
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push(`${method} ${url.pathname}`);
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
});
