// First use (FLHR22, lane flh-firstuse): on a new database the Grammar / Vocabulary / Unclassified views hold no
// Concept, and "No Concept in this view." says nothing about why or what to do. An empty view with no search typed
// explains where Concepts come from; an empty search result keeps the short message.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "../i18n";
import { ConceptKinds } from "./ConceptKinds";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

function serveEmpty() {
  vi.spyOn(globalThis, "fetch").mockImplementation(
    async () => new Response(JSON.stringify({ kind: "vocabulary", concepts: [], classified: 0, truncated: false }), { status: 200, headers: { "Content-Type": "application/json" } }),
  );
}

describe("an empty Concept view", () => {
  it("says where Concepts come from when nothing was searched for", async () => {
    serveEmpty();
    render(
      <LocaleProvider>
        <ConceptKinds kind="vocabulary" />
      </LocaleProvider>,
    );
    const note = await screen.findByText(/Concept Review/);
    expect(note.textContent).toMatch(/no .* yet|new database/i);
    expect(screen.queryByText("No Concept in this view.")).toBeNull();
  });

  it("keeps the short message for a search with no match", async () => {
    serveEmpty();
    render(
      <LocaleProvider>
        <ConceptKinds kind="vocabulary" />
      </LocaleProvider>,
    );
    await screen.findByText(/Concept Review/);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "zzz" } });
    fireEvent.click(screen.getByRole("button", { name: /^Search$/ }));
    await waitFor(() => expect(screen.getByText("No Concept in this view.")).toBeTruthy());
  });
});
