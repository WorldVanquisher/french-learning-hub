// With no local French voice the explanation is shown once per page. A section
// the workbench keeps mounted but hides (Kept) must not hold it: the page the
// learner is looking at has to show it. Synthetic data only.
import { cleanup, configure, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { installSpeech, voice } from "./test/fakeSpeech";

configure({ asyncUtilTimeout: 4000 });
vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

const item = {
  concept_id: 1, saved: true, saved_at: "2026-11-21T08:00:00Z", first_saved_at: "2026-11-21T08:00:00Z",
  concept: { id: 1, target: "apporter", pedagogical_intent: "vocabulary", scope: "", identity_features: {}, state: "active" },
  review_units: 1,
  examples: [{
    unit_id: 11, entry_id: 11, extraction_id: 11, extraction_version: 1, saved_at: "2026-11-21T08:00:00Z", status: "current",
    newer_extraction: false, term: "apporter", kind: "vocabulary", meaning: "m", meanings: { en: "m", zh: null },
    sentence: "Il va apporter du pain.", extractor: "stub", source: null,
  }],
};

function serve() {
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const path = new URL(String(input), "http://localhost").pathname;
      if (path === "/api/vocabulary") return json({ schema_version: "vocabulary_v1", rule: "r", query: "", tokens: [], saved: 1, items: [item] });
      if (path === "/api/mistake-notebook/concepts")
        return json({ rule: "concept_kind_view_v1", kind: "vocabulary", query: "", tokens: [], classified: 0, truncated: false, concepts: [] });
      if (path === "/api/learning-records") return json({ records: [], next_before_entry_id: null });
      return json({ concepts: [], reviewable_units: [], items: [], materials: [] });
    }) as unknown as typeof fetch;
}

async function openVocabulary() {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Mistake Notebook" }));
    fireEvent.click(await screen.findByRole("button", { name: "Vocabulary" }));
    await screen.findByRole("list", { name: "Saved terms" });
}

describe("a hidden kept section", () => {
  it("never leaves the no-voice explanation inside it", async () => {
    installSpeech([voice("Google français", "fr-FR", false, true)]);
    serve();
    await openVocabulary();
    expect(document.querySelectorAll("[data-say-unavailable]")).toHaveLength(1);
    // Leave the notebook (it stays mounted, hidden): its notice must not stay behind.
    fireEvent.click(screen.getByRole("button", { name: "Learning Records" }));
    await within(document.body).findByRole("heading", { name: "Learning Records" });
    for (const n of document.querySelectorAll("[data-say-unavailable]")) expect(n.closest("[hidden]")).toBeNull();
  });
});

describe("a hidden kept section, with a local voice", () => {
  it("stops reading when another section is shown", async () => {
    const synth = installSpeech([voice("Thomas", "fr-FR", true)]);
    serve();
    await openVocabulary();
    fireEvent.click(screen.getByRole("button", { name: "Listen to this word: apporter" }));
    expect(synth.spoken).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Learning Records" }));
    await screen.findByRole("heading", { name: "Learning Records" });
    expect(synth.spoken).toEqual([]);
  });
});
