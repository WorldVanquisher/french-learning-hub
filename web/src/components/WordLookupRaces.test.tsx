// Click-a-word lookup, review fixes (flh-dictrev): a slow answer must not replace a
// newer one or come back after Escape, and a phrase over the limit is never sent.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "../i18n";
import { WordLookup } from "./WordLookup";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

type Resolve = (r: Response) => void;
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const answer = (word: string, meaning: string) => json({ schema_version: "dictionary_lookup_v1", word, normalized: word, found: true, match: "exact", entries: [{ word, pos: "", meanings: [meaning] }] });

function serveSlow() {
  const pending: { word: string; resolve: Resolve }[] = [];
  globalThis.fetch = vi.fn((input: string | URL | Request) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/dictionary/status") return Promise.resolve(json({ schema_version: "dictionary_lookup_v1", format: "dictionary_v1", state: "ready", entries: 2, message: "" }));
    return new Promise<Response>((resolve) => pending.push({ word: url.searchParams.get("word") ?? "", resolve }));
  }) as unknown as typeof fetch;
  return pending;
}

function page() {
  render(
    <LocaleProvider>
      <WordLookup>
        <p lang="fr">texte</p>
      </WordLookup>
    </LocaleProvider>,
  );
}

const lookUp = async (word: string) => {
  const box = (await screen.findByRole("textbox")) as HTMLInputElement;
  fireEvent.change(box, { target: { value: word } });
  fireEvent.submit(box.closest("form")!);
};

describe("WordLookup races", () => {
  it("shows the newest word even when an older answer arrives last", async () => {
    const pending = serveSlow();
    page();
    await lookUp("vieux");
    await waitFor(() => expect(pending).toHaveLength(1));
    await lookUp("neuf");
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => pending[1].resolve(answer("neuf", "new")));
    await act(async () => pending[0].resolve(answer("vieux", "old")));
    expect(await screen.findByText("new")).toBeTruthy();
    expect(screen.queryByText("old")).toBeNull();
  });

  it("does not bring an answer back after Escape closed the panel", async () => {
    const pending = serveSlow();
    page();
    await lookUp("vieux");
    await waitFor(() => expect(pending).toHaveLength(1));
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    await act(async () => pending[0].resolve(answer("vieux", "old")));
    expect(screen.queryByText("old")).toBeNull();
  });
});
