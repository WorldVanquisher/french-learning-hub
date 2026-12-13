// Recall practice across Concepts (private workbench): pick Concepts in the
// results, choose questions from their current support, a fixed interleaved
// order, the Concept named only after the reveal, unreadable sources listed
// apart, and nothing written anywhere. Data: the authored fixture in
// test/recallPracticeFixture (Concept #21: units 201, 202; Concept #22: unit 205).
import { StrictMode } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import PublicDemoApp from "../PublicDemoApp";
import { LocaleProvider } from "../i18n";
import { KnowledgeLibrary } from "./KnowledgeLibrary";
import { interleave, MULTI_MAX_CONCEPTS, type MultiCard } from "./RecallPracticeMulti";
import {
  conceptEn,
  conceptY,
  conceptYDetail,
  fixtureResponses,
  questions,
  unitQuantity,
  conceptEnDetail,
} from "../test/recallPracticeFixture";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

type Call = { method: string; path: string; body: string };
type Reply = { status?: number; body: unknown };

function serve(overrides: Record<string, () => Reply> = {}, responses: Record<string, unknown> = fixtureResponses()) {
  const calls: Call[] = [];
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    calls.push({ method: (init?.method ?? "GET").toUpperCase(), path: url.pathname, body: String(init?.body ?? "") });
    let reply: Reply;
    if (overrides[url.pathname]) reply = overrides[url.pathname]();
    else if (url.pathname in responses) reply = { body: responses[url.pathname] };
    else reply = { body: { concepts: [] } };
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  return calls;
}

const region = () => screen.getByRole("region", { name: "Recall practice" });
const pickBox = (target: string) => screen.findByRole("checkbox", { name: `Practise this Concept: ${target}` });

async function openResults() {
  render(
    <StrictMode>
      <LocaleProvider>
        <KnowledgeLibrary />
      </LocaleProvider>
    </StrictMode>,
  );
  return { en: await pickBox(conceptEn.target), y: await pickBox(conceptY.target) };
}

async function startAcross() {
  const { en, y } = await openResults();
  fireEvent.click(en);
  fireEvent.click(y);
  fireEvent.click(screen.getByRole("button", { name: "Start recall practice across 2 Concepts" }));
  await screen.findByRole("heading", { name: "Recall practice · 2 Concepts" });
}

const card = (conceptId: number, unitId: number): MultiCard => ({
  conceptId, unitId, entryId: unitId, question: `q${unitId}`, statement: "", statements: undefined, example: null,
});

describe("interleave", () => {
  it("takes one card per Concept in turn, in selection order, the same way every time", () => {
    const cards = [card(1, 11), card(1, 12), card(1, 13), card(2, 21), card(3, 31), card(3, 32)];
    const order = interleave([1, 2, 3], cards).map((c) => c.unitId);
    expect(order).toEqual([11, 21, 31, 12, 32, 13]);
    expect(interleave([1, 2, 3], cards).map((c) => c.unitId)).toEqual(order);
    // The Concepts' order is the selection's, not the ids'.
    expect(interleave([3, 2, 1], cards).map((c) => c.unitId)).toEqual([31, 21, 11, 32, 12, 13]);
    expect(interleave([1, 2], [])).toEqual([]);
  });
});

describe("recall practice across Concepts", () => {
  it("offers the choice in the results: nothing ticked, two needed, retired Concepts and the demo excluded", async () => {
    const responses = fixtureResponses();
    const list = responses["/api/knowledge-library/concepts"] as { results: unknown[] };
    list.results.push({ concept: { ...conceptY, id: 23, target: "retired one", state: "retired" }, match_tier: "browse", matched_fields: [], current_member_count: 0, supporting_unit_count: 0 });
    serve({}, responses);
    const { en, y } = await openResults();
    expect(en).not.toBeChecked();
    expect(y).not.toBeChecked();
    expect(screen.queryByRole("checkbox", { name: /retired one/ })).toBeNull();
    expect(screen.getByText(/Retired: recall practice is not offered/)).toBeInTheDocument();
    const start = () => screen.getByRole("button", { name: /Choose at least two Concepts|Start recall practice across/ });
    expect(start()).toBeDisabled();
    fireEvent.click(en);
    expect(start()).toBeDisabled();
    fireEvent.click(y);
    expect(start()).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Clear the choice" }));
    expect(en).not.toBeChecked();
  });

  it("limits the choice to the most Concepts one session can start from", async () => {
    const responses = fixtureResponses();
    const list = responses["/api/knowledge-library/concepts"] as { results: unknown[] };
    for (let id = 30; id < 30 + MULTI_MAX_CONCEPTS; id++)
      list.results.push({ concept: { ...conceptY, id, target: `extra ${id}` }, match_tier: "browse", matched_fields: [], current_member_count: 1, supporting_unit_count: 1 });
    serve({}, responses);
    await openResults();
    const boxes = screen.getAllByRole("checkbox", { name: /^Practise this Concept/ });
    boxes.slice(0, MULTI_MAX_CONCEPTS).forEach((b) => fireEvent.click(b));
    expect(boxes.slice(MULTI_MAX_CONCEPTS).every((b) => (b as HTMLInputElement).disabled)).toBe(true);
    expect(screen.getByText(/You have chosen 5 Concepts/)).toBeInTheDocument();
  });

  it("lists each Concept's current support, none ticked, and mixes the questions in a fixed order", async () => {
    const calls = serve();
    await startAcross();
    const boxes = await within(region()).findAllByRole("checkbox");
    expect(boxes).toHaveLength(3);
    boxes.forEach((b) => expect(b).not.toBeChecked());
    expect(within(region()).getByRole("button", { name: "Choose at least one question" })).toBeDisabled();
    // Units that do not support the Concepts are never read.
    for (const id of [204, 206]) expect(calls.map((c) => c.path)).not.toContain(`/api/knowledge-library/units/${id}/source`);
    // Neither titles nor answers while choosing.
    expect(within(region()).queryByText(conceptEn.target, { exact: false })).toBeNull();
    expect(within(region()).queryByText(unitQuantity.statement)).toBeNull();

    // Tick in a different order than the cards will come: the order is the Concepts', then backend, never the clicks'.
    fireEvent.click(within(region()).getByRole("checkbox", { name: /Record #34/ }));
    fireEvent.click(within(region()).getByRole("checkbox", { name: /Record #32/ }));
    fireEvent.click(within(region()).getByRole("checkbox", { name: /Record #31/ }));
    fireEvent.click(within(region()).getByRole("button", { name: "Start practice with 3 questions" }));
    const seen: string[] = [];
    for (const [n, q] of [[1, questions[31].input], [2, questions[34].input], [3, questions[32].input]] as const) {
      expect(await screen.findByRole("heading", { name: `Question ${n} of 3` })).toBeInTheDocument();
      expect(within(region()).getByText(q)).toBeInTheDocument();
      seen.push(q);
      fireEvent.click(within(region()).getByRole("button", { name: "Skip" }));
    }
    expect(seen).toEqual([questions[31].input, questions[34].input, questions[32].input]);
    expect(await screen.findByRole("heading", { name: "First pass finished" })).toBeInTheDocument();
    expect(within(region()).getByText("Record #34 (Concept #22): Skipped")).toBeInTheDocument();
  });

  it("hides title, statement, example and context until the reveal, then names the Concept the card came from", async () => {
    serve();
    await startAcross();
    fireEvent.click(await within(region()).findByRole("checkbox", { name: /Record #34/ }));
    fireEvent.click(within(region()).getByRole("button", { name: "Start practice with 1 question" }));
    await screen.findByRole("heading", { name: "Question 1 of 1" });
    expect(within(region()).getByText(questions[34].input)).toBeInTheDocument();
    for (const text of [conceptY.target, "REASSIGNED statement", "Tu vas à Paris", questions[34].context, "Concept #22"])
      expect(within(region()).queryByText(text, { exact: false })).toBeNull();
    fireEvent.click(within(region()).getByRole("button", { name: "Reveal stored explanation" }));
    const reveal = within(region()).getByRole("region", { name: "Stored reference explanation" });
    expect(within(reveal).getByText(`From Concept #22: ${conceptY.target}`)).toBeInTheDocument();
    expect(within(reveal).getByText(/REASSIGNED statement/)).toBeInTheDocument();
  });

  it("lists a source that cannot be read apart and still practises the other cards", async () => {
    serve({ "/api/knowledge-library/units/205/source": () => ({ status: 500, body: { error: "boom" } }) });
    await startAcross();
    await within(region()).findByText(/Could not load the question for unit #205/);
    const notOffered = within(region()).getByRole("region", { name: "Not offered" });
    expect(within(notOffered).getByText(/Could not load the question for unit #205/)).toBeInTheDocument();
    expect(within(region()).getAllByRole("checkbox")).toHaveLength(2);
    fireEvent.click(within(region()).getByRole("checkbox", { name: /Record #31/ }));
    fireEvent.click(within(region()).getByRole("button", { name: "Start practice with 1 question" }));
    expect(await screen.findByRole("heading", { name: "Question 1 of 1" })).toBeInTheDocument();
  });

  it("states a Concept that cannot be read or is retired, and still offers the other Concept", async () => {
    const responses = fixtureResponses();
    responses[`/api/knowledge-library/concepts/${conceptY.id}`] = { ...conceptYDetail, concept: { ...conceptY, state: "retired" } };
    const calls = serve({}, responses);
    await startAcross();
    await within(region()).findAllByRole("checkbox");
    const notOffered = within(region()).getByRole("region", { name: "Not offered" });
    expect(within(notOffered).getByText("Concept #22 is retired, so it is not offered.")).toBeInTheDocument();
    expect(within(region()).getAllByRole("checkbox")).toHaveLength(2);
    expect(calls.map((c) => c.path)).not.toContain("/api/knowledge-library/units/205/source");
  });

  it("offers a unit that two Concepts both list only once", async () => {
    const responses = fixtureResponses();
    responses[`/api/knowledge-library/concepts/${conceptY.id}`] = { ...conceptYDetail, supporting_units: [unitQuantity, ...conceptYDetail.supporting_units] };
    const calls = serve({}, responses);
    await startAcross();
    await within(region()).findAllByRole("checkbox");
    expect(within(region()).getAllByRole("checkbox", { name: /Record #31/ })).toHaveLength(1);
    expect(within(region()).getAllByRole("checkbox")).toHaveLength(3);
    // The unit's own source decides which Concept it belongs to: the other Concept says nothing about it.
    expect(within(region()).queryByText(/Unit #201 is no longer filed/)).toBeNull();
    expect(calls.filter((c) => c.path === "/api/knowledge-library/units/201/source").length).toBeGreaterThan(0);
  });

  it("offers a shared unit under the Concept its source says it belongs to, whatever the order chosen", async () => {
    const responses = fixtureResponses();
    responses[`/api/knowledge-library/concepts/${conceptY.id}`] = { ...conceptYDetail, supporting_units: [unitQuantity, ...conceptYDetail.supporting_units] };
    serve({}, responses);
    const { en, y } = await openResults();
    fireEvent.click(y); // chosen first, but unit #201 is filed under the other Concept
    fireEvent.click(en);
    fireEvent.click(screen.getByRole("button", { name: "Start recall practice across 2 Concepts" }));
    await screen.findByRole("heading", { name: "Recall practice · 2 Concepts" });
    await within(region()).findAllByRole("checkbox");
    expect(within(region()).getAllByRole("checkbox", { name: /Record #31/ })).toHaveLength(1);
    expect(within(region()).queryByText(/no longer filed/)).toBeNull();
  });

  it("does not let a retired Concept hide a unit it lists together with a Concept still offered", async () => {
    const responses = fixtureResponses();
    responses[`/api/knowledge-library/concepts/${conceptY.id}`] = { ...conceptYDetail, concept: { ...conceptY, state: "retired" }, supporting_units: [unitQuantity] };
    serve({ "/api/knowledge-library/units/201/source": () => ({ status: 500, body: { error: "boom" } }) }, responses);
    const { en, y } = await openResults();
    fireEvent.click(y); // the retired-by-now Concept is chosen first
    fireEvent.click(en);
    fireEvent.click(screen.getByRole("button", { name: "Start recall practice across 2 Concepts" }));
    await screen.findByRole("heading", { name: "Recall practice · 2 Concepts" });
    const notOffered = await within(region()).findByRole("region", { name: "Not offered" });
    expect(await within(notOffered).findByText(/Could not load the question for unit #201/)).toBeInTheDocument();
  });

  it("keeps attempts and self-checks in the page: only GETs, nothing written to browser storage or logs", async () => {
    const calls = serve();
    const stored = vi.spyOn(Storage.prototype, "setItem");
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m));
    const SECRET = "mon-essai-secret-multi";
    await startAcross();
    fireEvent.click(await within(region()).findByRole("checkbox", { name: /Record #31/ }));
    fireEvent.click(within(region()).getByRole("checkbox", { name: /Record #34/ }));
    fireEvent.click(within(region()).getByRole("button", { name: "Start practice with 2 questions" }));
    await screen.findByRole("heading", { name: "Question 1 of 2" });
    stored.mockClear();
    fireEvent.change(within(region()).getByLabelText("Your attempt (optional)"), { target: { value: SECRET } });
    fireEvent.click(within(region()).getByRole("button", { name: "Reveal stored explanation" }));
    fireEvent.click(within(region()).getByRole("button", { name: "Try again" }));
    await screen.findByRole("heading", { name: "Question 2 of 2" });
    expect(within(region()).getByLabelText("Your attempt (optional)")).toHaveValue("");
    fireEvent.click(within(region()).getByRole("button", { name: "Skip" }));
    await screen.findByRole("heading", { name: "First pass finished" });
    fireEvent.click(within(region()).getByRole("button", { name: "Second pass over the 1 question marked Try again" }));
    await screen.findByRole("heading", { name: "Second pass: question 1 of 1" });

    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.method === "GET" && c.body === "")).toBe(true);
    expect(calls.every((c) => c.path.startsWith("/api/knowledge-library/") )).toBe(true);
    expect(stored).not.toHaveBeenCalled();
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    for (const spy of logs) expect(JSON.stringify(spy.mock.calls)).not.toContain(SECRET);
  });

  it("opens a revealed card's source and comes back to the same practice", async () => {
    serve();
    await startAcross();
    fireEvent.click(await within(region()).findByRole("checkbox", { name: /Record #34/ }));
    fireEvent.click(within(region()).getByRole("button", { name: "Start practice with 1 question" }));
    await screen.findByRole("heading", { name: "Question 1 of 1" });
    fireEvent.click(within(region()).getByRole("button", { name: "Reveal stored explanation" }));
    fireEvent.click(within(region()).getByRole("button", { name: "Open the original source (record #34)" }));
    expect(await screen.findByRole("heading", { name: "Where unit #205 came from: learning record #34" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Recall practice" })).toBeNull(); // kept, but hidden
    fireEvent.click(screen.getByRole("button", { name: "← Back to practice" }));
    expect(await screen.findByRole("heading", { name: "Question 1 of 1" })).toBeInTheDocument();
    expect(within(region()).getByRole("region", { name: "Stored reference explanation" })).toBeInTheDocument();
  });

  it("puts focus back on the Start control when the session is ended", async () => {
    serve();
    await startAcross();
    fireEvent.click(within(region()).getByRole("button", { name: /End practice/ }));
    const start = await screen.findByRole("button", { name: "Start recall practice across 2 Concepts" });
    expect(start).toHaveFocus();
  });

  it("offers a unit once even when one Concept lists it twice", async () => {
    const responses = fixtureResponses();
    responses[`/api/knowledge-library/concepts/${conceptEn.id}`] = { ...conceptEnDetail, supporting_units: [unitQuantity, unitQuantity] };
    const err = vi.spyOn(console, "error");
    serve({}, responses);
    await startAcross();
    await within(region()).findAllByRole("checkbox");
    expect(within(region()).getAllByRole("checkbox", { name: /Record #31/ })).toHaveLength(1);
    expect(JSON.stringify(err.mock.calls)).not.toContain("same key");
  });

  it("is not offered in the public demo", async () => {
    const info = {
      schema_version: "knowledge_library_public_demo_v1", read_only: true, data: "synthetic",
      artifact: { version: "v", manifest_sha256: "m", vector_source: "mechanical-test", real_model: false, vector_generator: "g", model_id: "x",
        dimensions: 4, document_representation: "d", query_representation: "q", release_status: "blocked", notice: "n", domain_fingerprint_sha256: "f" },
      query_policy: "presets only", presets: [], counters: { preset_vector_lookups: 0, refused_vector_lookups: 0 },
    };
    serve({ "/api/knowledge-library/demo": () => ({ body: info }) });
    render(
      <StrictMode>
        <PublicDemoApp />
      </StrictMode>,
    );
    await screen.findByRole("button", { name: conceptEn.target });
    expect(screen.queryByRole("checkbox", { name: /Practise this Concept/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Start recall practice across/ })).toBeNull();
  });
});

