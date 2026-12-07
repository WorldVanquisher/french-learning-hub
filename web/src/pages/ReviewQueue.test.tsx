import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Profiler, type ComponentProps } from "react";
import { ReviewQueue } from "./ReviewQueue";

afterEach(cleanup);

// routeFetch is a minimal router over the backend endpoints the queue touches on
// load, so we can render the component against realistic mocked data without a
// server. It matches the "/api"-prefixed paths the client builds.
function routeFetch(handlers: Record<string, unknown>) {
  return vi.fn(async (url: string | URL | Request) => {
    const path = new URL(String(url), "http://localhost").pathname;
    const body = handlers[path];
    const status = body === undefined ? 404 : 200;
    return new Response(body === undefined ? JSON.stringify({ error: "not found" }) : JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof fetch;
}

// methodRouteFetch is a method-aware router used by the interaction tests. Handlers
// are keyed "METHOD /api/path" and may be a static body or a function of the parsed
// request body. The returned fetch also records each call so tests can assert exactly
// which endpoint a button invoked. GET reads default to a body only when registered.
function methodRouteFetch(
  handlers: Record<string, unknown | ((body: unknown) => { status?: number; body: unknown })>,
) {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const impl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const path = new URL(String(url), "http://localhost").pathname;
    const reqBody = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body: reqBody });
    // DISTINCT and relation decisions first read the existing events (the baseline
    // for checking an unknown outcome). Unless a test registers them, none exist.
    const handler =
      handlers[`${method} ${path}`] ??
      (method === "GET" && /^\/api\/knowledge-units\/\d+\/concept-distinctions$/.test(path)
        ? { distinctions: [] }
        : method === "GET" && /^\/api\/concepts\/\d+$/.test(path)
          ? { concept: null, links: [] }
          : undefined);
    if (handler === undefined) {
      return new Response(JSON.stringify({ error: "not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }
    const resolved = typeof handler === "function" ? (handler as (b: unknown) => { status?: number; body: unknown })(reqBody) : { body: handler };
    return new Response(JSON.stringify(resolved.body), {
      status: resolved.status ?? 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

// grammarUnit builds a reviewable unit fixture.
function reviewableUnitFixture(unitId: number) {
  return {
    unit_id: unitId,
    kind: "grammar",
    canonical: "vouloir + infinitif",
    statement: "On emploie vouloir suivi d'un infinitif.",
    example: "Je veux partir.",
    confidence: 0.91,
    candidate_identity: {
      target: "vouloir + infinitive",
      pedagogical_intent: "grammar",
      scope: "",
      identity_features: {},
    },
    signature: "{...}",
  };
}

function conceptFixture(id: number, target: string) {
  return {
    id,
    identity_schema_version: "fr_l2_concept_identity_v1",
    target,
    pedagogical_intent: "grammar",
    scope: "",
    identity_features: {},
    signature: "{...}",
    preferred_unit_id: null,
    state: "orphaned",
    lifecycle_state: "normal",
    support_state: "orphaned",
    created_at: "t",
    updated_at: "t",
  };
}

describe("ReviewQueue rendering", () => {
  it("renders the first reviewable unit with its French text and candidate identity", async () => {
    const unit = {
      unit_id: 5,
      kind: "grammar",
      canonical: "vouloir + infinitif",
      statement: "On emploie vouloir suivi d'un infinitif.",
      example: "Je veux partir.",
      confidence: 0.91,
      candidate_identity: {
        target: "vouloir + infinitive",
        pedagogical_intent: "grammar",
        scope: "",
        identity_features: {},
      },
      signature: "{...}",
    };
    globalThis.fetch = routeFetch({
      "/api/reviewable-units": { reviewable_units: [unit] },
      "/api/concepts": { concepts: [] },
      "/api/knowledge-units/5/concept-membership": { unit_id: 5, current_membership: null },
      "/api/knowledge-units/5/concept-resolution": {
        unit_id: 5,
        candidate_identity: unit.candidate_identity,
        signature: unit.signature,
        decision: "no_match",
        matches: [],
      },
    });

    render(<ReviewQueue />);

    // The unit's French statement and example render.
    expect(await screen.findByText("On emploie vouloir suivi d'un infinitif.")).toBeInTheDocument();
    expect(screen.getByText("Je veux partir.")).toBeInTheDocument();

    // The current membership authority shows "no current SAME membership" for an
    // unresolved unit, and the seven actions are present.
    await waitFor(() => {
      expect(screen.getByText(/No current SAME membership/i)).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: /NEW CONCEPT/ })).toBeInTheDocument();
    expect(screen.getByText("BROADER")).toBeInTheDocument();
    expect(screen.getByText("INVALID")).toBeInTheDocument();

    // Position indicator shows we are on the first of one unit.
    expect(screen.getByText(/unit 1 of 1/)).toBeInTheDocument();
  });

  it("shows an empty state when nothing is awaiting review", async () => {
    globalThis.fetch = routeFetch({
      "/api/reviewable-units": { reviewable_units: [] },
      "/api/concepts": { concepts: [] },
    });
    render(<ReviewQueue />);
    expect(await screen.findByText(/No units are awaiting review/)).toBeInTheDocument();
  });
});

describe("ReviewQueue milestone 10.6 actions", () => {
  it("enables INVALID for a freshly unresolved unit and calls the unit-level endpoint, advancing the queue", async () => {
    const unit = reviewableUnitFixture(5);
    const { impl, calls } = methodRouteFetch({
      "GET /api/reviewable-units": { reviewable_units: [unit] },
      "GET /api/concepts": { concepts: [] },
      "GET /api/knowledge-units/5/concept-membership": { unit_id: 5, current_membership: null },
      "GET /api/knowledge-units/5/concept-resolution": {
        unit_id: 5,
        candidate_identity: unit.candidate_identity,
        signature: unit.signature,
        decision: "no_match",
        matches: [],
      },
      "POST /api/knowledge-units/5/invalid": {
        unit_id: 5,
        invalid: true,
        current_membership: null,
        judgment: { id: 1, unit_id: 5, judgment: "invalid", decision_source: "human", note: "", evidence: "{}", created_at: "t" },
      },
    });
    globalThis.fetch = impl;

    render(<ReviewQueue />);
    await screen.findByText("On emploie vouloir suivi d'un infinitif.");

    // INVALID is enabled even though the unresolved unit has no membership.
    const invalidBtn = screen.getByRole("button", { name: "INVALID" });
    expect(invalidBtn).toBeEnabled();

    fireEvent.click(invalidBtn);

    // It calls the dedicated unit-level endpoint (NOT the membership-level reject).
    await waitFor(() => {
      expect(calls.some((c) => c.method === "POST" && c.path === "/api/knowledge-units/5/invalid")).toBe(true);
    });
    expect(calls.some((c) => c.path === "/api/knowledge-units/5/concept-membership/reject")).toBe(false);

    // The queue advances: the only unit is removed and the empty state shows.
    expect(await screen.findByText(/No units are awaiting review/)).toBeInTheDocument();
  });

  it("keeps an unresolved unit in the queue after DISTINCT, then lets NEW CONCEPT resolve it", async () => {
    const unit = reviewableUnitFixture(5);
    const candidate = conceptFixture(42, "vouloir + infinitive");
    const { impl, calls } = methodRouteFetch({
      "GET /api/reviewable-units": { reviewable_units: [unit] },
      "GET /api/concepts": { concepts: [] },
      "GET /api/knowledge-units/5/concept-membership": { unit_id: 5, current_membership: null },
      // A single exact-signature match is returned and auto-selected, enabling DISTINCT.
      "GET /api/knowledge-units/5/concept-resolution": {
        unit_id: 5,
        candidate_identity: unit.candidate_identity,
        signature: unit.signature,
        decision: "matched",
        matches: [candidate],
      },
      "POST /api/knowledge-units/5/concept-distinctions": {
        id: 3,
        unit_id: 5,
        concept_id: 42,
        decision_source: "human",
        resolver_version: "concept_resolver_v1",
        evidence: "{}",
        created_at: "t",
      },
      // Creating a NEW concept seeds SAME for the (still unresolved) unit.
      "POST /api/concepts": { concept: conceptFixture(99, "vouloir + infinitive"), link: { id: 20, unit_id: 5, concept_id: 99, relation: "same", status: "accepted" } },
    });
    globalThis.fetch = impl;

    render(<ReviewQueue />);
    await screen.findByText("On emploie vouloir suivi d'un infinitif.");

    // The lone candidate is auto-selected, so DISTINCT is enabled.
    const distinctBtn = await screen.findByRole("button", { name: "DISTINCT" });
    await waitFor(() => expect(distinctBtn).toBeEnabled());

    fireEvent.click(distinctBtn);

    // DISTINCT is recorded against the selected concept.
    await waitFor(() => {
      const d = calls.find((c) => c.method === "POST" && c.path === "/api/knowledge-units/5/concept-distinctions");
      expect(d).toBeTruthy();
      expect(d?.body).toEqual({ concept_id: 42 });
    });

    // The unit is NOT removed from the queue: still on "unit 1 of 1".
    expect(screen.getByText(/unit 1 of 1/)).toBeInTheDocument();
    expect(screen.queryByText(/No units are awaiting review/)).not.toBeInTheDocument();

    // NEW CONCEPT after DISTINCT still works and resolves the unit (seeds SAME),
    // advancing the queue.
    const newBtn = screen.getByRole("button", { name: /NEW CONCEPT/ });
    fireEvent.click(newBtn);

    await waitFor(() => {
      const created = calls.find((c) => c.method === "POST" && c.path === "/api/concepts");
      expect(created).toBeTruthy();
      // Seeds SAME because the unit is unresolved.
      expect((created?.body as { link_seed_as_same: boolean }).link_seed_as_same).toBe(true);
    });
    expect(await screen.findByText(/No units are awaiting review/)).toBeInTheDocument();
  });
});

describe("ReviewQueue milestone 10.7 candidate discovery", () => {
  it("keeps exact matches separate, deduplicates them, and filters the searchable catalog", async () => {
    const unit = reviewableUnitFixture(5);
    const exact = conceptFixture(42, "vouloir + infinitive");
    const orphaned = {
      ...conceptFixture(43, "Être au Québec"),
      pedagogical_intent: "vocabulary",
      scope: "travel",
    };
    const retired = {
      ...conceptFixture(44, "Être Québec retired"),
      state: "retired",
      lifecycle_state: "retired",
    };
    const handlers: Record<string, unknown> = {
      "/api/reviewable-units": { reviewable_units: [unit] },
      "/api/concepts": { concepts: [exact, orphaned, retired] },
      "/api/knowledge-units/5/concept-membership": { unit_id: 5, current_membership: null },
    };
    let finishExactContext!: (response: Response) => void;
    const pendingExactContext = new Promise<Response>((resolve) => {
      finishExactContext = resolve;
    });
    globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
      const path = new URL(String(url), "http://localhost").pathname;
      if (path === "/api/knowledge-units/5/concept-resolution") {
        return pendingExactContext;
      }
      const body = handlers[path];
      const status = body === undefined ? 404 : 200;
      return new Response(body === undefined ? JSON.stringify({ error: "not found" }) : JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    render(<ReviewQueue />);

    expect(await screen.findByRole("heading", { name: "Exact identity matches" })).toBeInTheDocument();
    const discoveryPanel = screen
      .getByRole("heading", { name: "Search existing concepts" })
      .closest(".panel");
    expect(discoveryPanel).not.toBeNull();
    expect(screen.getByText(/Retrieval-only catalog search/i)).toBeInTheDocument();

    // The catalog is already available, but discovery stays gated until the exact
    // resolver context for this Unit is known. The catalog's exact Concept must not
    // flash as a generic result during this interval.
    expect(
      await within(discoveryPanel as HTMLElement).findByText(
        "Loading exact unit context before candidate discovery…",
      ),
    ).toBeInTheDocument();
    expect(
      within(discoveryPanel as HTMLElement).queryByText("vouloir + infinitive"),
    ).not.toBeInTheDocument();

    await act(async () => {
      finishExactContext(
        new Response(
          JSON.stringify({
            unit_id: 5,
            candidate_identity: unit.candidate_identity,
            signature: unit.signature,
            decision: "matched",
            matches: [exact],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    });

    // Once discovery is available, the overlapping Concept appears only in the
    // exact section and remains deduplicated from generic catalog results.
    const exactPanel = screen
      .getByRole("heading", { name: "Exact identity matches" })
      .closest(".panel");
    expect(exactPanel).not.toBeNull();
    expect(
      await within(exactPanel as HTMLElement).findByText("vouloir + infinitive"),
    ).toBeInTheDocument();
    expect(
      within(discoveryPanel as HTMLElement).queryByText("vouloir + infinitive"),
    ).not.toBeInTheDocument();

    const search = screen.getByRole("searchbox", { name: "Search existing concepts" });
    expect(search).toHaveValue("vouloir + infinitive");

    // The reviewer can replace the query. Accent-insensitive discovery exposes the
    // orphaned durable identity, while a retired matching concept stays hidden.
    fireEvent.change(search, { target: { value: "etre quebec" } });
    expect(await screen.findByText("Être au Québec")).toBeInTheDocument();
    expect(screen.queryByText("Être Québec retired")).not.toBeInTheDocument();

    // Exact and discovery cards share one logical selection: choosing the
    // discovery result deselects the auto-selected exact match, and vice versa.
    const discoverySelect = screen.getByRole("button", { name: "select this concept" });
    fireEvent.click(discoverySelect);
    expect(discoverySelect).toHaveAttribute("aria-pressed", "true");
    const exactSelect = screen.getByRole("button", { name: "select this concept" });
    fireEvent.click(exactSelect);
    expect(exactSelect).toHaveAttribute("aria-pressed", "true");
    expect(discoverySelect).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(screen.getByRole("button", { name: "clear" }));
    expect(search).toHaveValue("");
  });

  it.each([
    {
      actionName: "SAME → selected",
      path: "/api/knowledge-units/5/concept-links/same",
      body: { concept_id: 77 },
      response: { id: 10, unit_id: 5, concept_id: 77, relation: "same", status: "accepted" },
    },
    {
      actionName: "DISTINCT",
      path: "/api/knowledge-units/5/concept-distinctions",
      body: { concept_id: 77 },
      response: { id: 11, unit_id: 5, concept_id: 77 },
    },
    {
      actionName: "BROADER",
      path: "/api/knowledge-units/5/concept-links/relation",
      body: { concept_id: 77, relation: "broader" },
      response: { id: 12, unit_id: 5, concept_id: 77, relation: "broader", status: "accepted" },
    },
  ])("routes explicit $actionName from a discovery selection through the existing endpoint", async ({
    actionName,
    path,
    body,
    response,
  }) => {
    const unit = reviewableUnitFixture(5);
    const discovered = conceptFixture(77, "vouloir + infinitive usage");
    const { impl, calls } = methodRouteFetch({
      "GET /api/reviewable-units": { reviewable_units: [unit] },
      "GET /api/concepts": { concepts: [discovered] },
      "GET /api/knowledge-units/5/concept-membership": { unit_id: 5, current_membership: null },
      "GET /api/knowledge-units/5/concept-resolution": {
        unit_id: 5,
        candidate_identity: unit.candidate_identity,
        signature: unit.signature,
        decision: "no_match",
        matches: [],
      },
      [`POST ${path}`]: response,
    });
    globalThis.fetch = impl;

    render(<ReviewQueue />);

    const select = await screen.findByRole("button", { name: "select this concept" });
    expect(select).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "SAME → selected" })).toBeDisabled();
    expect(calls.every((call) => call.method === "GET")).toBe(true);

    // Displaying and selecting retrieval candidates creates no annotation authority.
    fireEvent.click(select);
    expect(select).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "SAME → selected" })).toBeEnabled();
    expect(calls.every((call) => call.method === "GET")).toBe(true);

    // The same selectedConceptId drives the pre-existing explicit action route.
    fireEvent.click(screen.getByRole("button", { name: actionName }));
    await waitFor(() => {
      const write = calls.find((call) => call.method === "POST" && call.path === path);
      expect(write?.body).toEqual(body);
    });
  });
});

// FLH-005 regression tests for the Concept Review state bugs reproduced in FLH-003.
describe("ReviewQueue unit-scoped editing state", () => {
  function unitWithIdentity(unitId: number, target: string, features: Record<string, string>) {
    const unit = reviewableUnitFixture(unitId);
    return { ...unit, candidate_identity: { ...unit.candidate_identity, target, identity_features: features } };
  }

  function unitContextHandlers(unitId: number, matches: unknown[] = []) {
    return {
      [`GET /api/knowledge-units/${unitId}/effective-annotation`]: {unit:{id:unitId}, snapshot:{}},
      [`GET /api/knowledge-units/${unitId}/concept-membership`]: { unit_id: unitId, current_membership: null },
      [`GET /api/knowledge-units/${unitId}/concept-resolution`]: {
        unit_id: unitId,
        decision: matches.length > 0 ? "matched" : "no_match",
        matches,
      },
    };
  }

  it("resets identity feature rows when switching to another unit", async () => {
    const first = unitWithIdentity(1, "alpha", { tense: "present" });
    const second = unitWithIdentity(2, "beta", {});
    const { impl, calls } = methodRouteFetch({
      "GET /api/reviewable-units": { reviewable_units: [first, second] },
      "GET /api/concepts": { concepts: [] },
      ...unitContextHandlers(1),
      ...unitContextHandlers(2),
      "POST /api/concepts": { concept: conceptFixture(50, "beta"), link: null },
    });
    globalThis.fetch = impl;

    render(<ReviewQueue />);
    await waitFor(() => expect(screen.getByLabelText("target")).toHaveValue("alpha"));
    expect(screen.getByLabelText("feature key 0")).toHaveValue("tense");

    fireEvent.click(screen.getByRole("button", { name: "skip →" }));
    await waitFor(() => expect(screen.getByLabelText("target")).toHaveValue("beta"));
    // Unit 2 has no identity features; unit 1's row must not leak into its editor.
    expect(screen.queryByLabelText("feature key 0")).not.toBeInTheDocument();

    // Adding a feature on unit 2 submits only unit 2's identity.
    fireEvent.click(screen.getByRole("button", { name: "+ add feature" }));
    fireEvent.change(screen.getByLabelText("feature key 0"), { target: { value: "register" } });
    fireEvent.change(screen.getByLabelText("feature value 0"), { target: { value: "formal" } });
    fireEvent.click(screen.getByRole("button", { name: "NEW CONCEPT" }));
    await waitFor(() => {
      const created = calls.find((c) => c.method === "POST" && c.path === "/api/concepts");
      expect((created?.body as { identity: unknown }).identity).toEqual({
        target: "beta",
        pedagogical_intent: "grammar",
        scope: "",
        identity_features: { register: "formal" },
      });
    });

    // Returning to unit 1 restores its backend candidate identity, not unit 2's edits.
    await waitFor(() => expect(screen.getByLabelText("target")).toHaveValue("alpha"));
    expect(screen.getByLabelText("feature key 0")).toHaveValue("tense");
    expect(screen.queryByLabelText("feature key 1")).not.toBeInTheDocument();
  });

  it("preserves identity edits and the search query after DISTINCT so NEW CONCEPT uses them", async () => {
    const unit = reviewableUnitFixture(5);
    const candidate = conceptFixture(42, "vouloir + infinitive");
    const { impl, calls } = methodRouteFetch({
      "GET /api/reviewable-units": { reviewable_units: [unit] },
      "GET /api/concepts": { concepts: [] },
      ...unitContextHandlers(5, [candidate]),
      "POST /api/knowledge-units/5/concept-distinctions": { id: 3, unit_id: 5, concept_id: 42 },
      "POST /api/concepts": { concept: conceptFixture(99, "vouloir + infinitif (désir)"), link: { id: 20 } },
    });
    globalThis.fetch = impl;

    render(<ReviewQueue />);
    const distinctBtn = await screen.findByRole("button", { name: "DISTINCT" });
    await waitFor(() => expect(distinctBtn).toBeEnabled());

    fireEvent.change(screen.getByLabelText("target"), { target: { value: "vouloir + infinitif (désir)" } });
    fireEvent.change(screen.getByLabelText("scope"), { target: { value: "desire" } });
    fireEvent.click(screen.getByRole("button", { name: "+ add feature" }));
    fireEvent.change(screen.getByLabelText("feature key 0"), { target: { value: "mood" } });
    fireEvent.change(screen.getByLabelText("feature value 0"), { target: { value: "indicative" } });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search existing concepts" }), {
      target: { value: "desir" },
    });

    fireEvent.click(distinctBtn);
    await screen.findByText(/Recorded DISTINCT/);

    // The same unit's authority is re-read after DISTINCT...
    await waitFor(() => {
      const reads = calls.filter((c) => c.path === "/api/knowledge-units/5/concept-resolution");
      expect(reads).toHaveLength(2);
    });
    // ...but the reviewer's in-progress edits for this unit survive.
    expect(screen.getByLabelText("target")).toHaveValue("vouloir + infinitif (désir)");
    expect(screen.getByLabelText("scope")).toHaveValue("desire");
    expect(screen.getByLabelText("feature key 0")).toHaveValue("mood");
    expect(screen.getByLabelText("feature value 0")).toHaveValue("indicative");
    expect(screen.getByRole("searchbox", { name: "Search existing concepts" })).toHaveValue("desir");
    // The just-distinguished concept is not re-preselected for a follow-up SAME.
    expect(screen.getByRole("button", { name: "SAME → selected" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "NEW CONCEPT" }));
    await waitFor(() => {
      const created = calls.find((c) => c.method === "POST" && c.path === "/api/concepts");
      expect((created?.body as { identity: unknown }).identity).toEqual({
        target: "vouloir + infinitif (désir)",
        pedagogical_intent: "grammar",
        scope: "desire",
        identity_features: { mood: "indicative" },
      });
    });
  });

  it.each([
    {
      actionName: "NEW CONCEPT",
      method: "POST",
      path: "/api/concepts",
      message: "concept resolution conflict: a concept with this identity already exists",
      matches: [],
    },
    {
      actionName: "SAME → selected",
      method: "POST",
      path: "/api/knowledge-units/5/concept-links/same",
      message: "concept resolution conflict: unit already has a current SAME membership",
      matches: [conceptFixture(42, "vouloir + infinitive")],
    },
  ])("shows the backend's 409 message for $actionName and re-reads current membership", async ({
    actionName,
    method,
    path,
    message,
    matches,
  }) => {
    const unit = reviewableUnitFixture(5);
    const { impl, calls } = methodRouteFetch({
      "GET /api/reviewable-units": { reviewable_units: [unit] },
      "GET /api/concepts": { concepts: [] },
      ...unitContextHandlers(5, matches),
      [`${method} ${path}`]: () => ({ status: 409, body: { error: message } }),
    });
    globalThis.fetch = impl;

    render(<ReviewQueue />);
    const button = await screen.findByRole("button", { name: actionName });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);

    // Wait for the settled state: membership re-read and the action finished.
    await waitFor(() => {
      const reads = calls.filter((c) => c.path === "/api/knowledge-units/5/concept-membership");
      expect(reads).toHaveLength(2);
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "NEW CONCEPT" })).toBeEnabled());
    // The outcome (the backend's message) and the re-read are reported separately.
    const banner = document.querySelector(".banner");
    expect(banner).toHaveClass("error");
    expect(banner?.textContent).toContain(message);
    expect(banner?.textContent).toMatch(/409/);
    expect(banner?.textContent).toMatch(/The server did not record/);
    expect(banner?.textContent).not.toMatch(/re-read/);
    expect(screen.getByText("Unit #5's current membership re-read from the server.")).toBeInTheDocument();
    // The unit stays in the queue; nothing was recorded.
    expect(screen.getByText(/unit 1 of 1/)).toBeInTheDocument();
  });
});

describe("ReviewQueue conflict refresh outcome", () => {
  it("keeps the backend's 409 message and does not claim a refresh when the membership re-read fails", async () => {
    const unit = reviewableUnitFixture(5);
    const message = "concept resolution conflict: a concept with this identity already exists";
    let membershipReads = 0;
    const { impl, calls } = methodRouteFetch({
      "GET /api/reviewable-units": { reviewable_units: [unit] },
      "GET /api/concepts": { concepts: [] },
      // The initial context read succeeds; the post-conflict re-read fails.
      "GET /api/knowledge-units/5/concept-membership": () => {
        membershipReads += 1;
        return membershipReads === 1
          ? { body: { unit_id: 5, current_membership: null } }
          : { status: 500, body: { error: "could not read membership" } };
      },
      "GET /api/knowledge-units/5/concept-resolution": { unit_id: 5, decision: "no_match", matches: [] },
      "POST /api/concepts": () => ({ status: 409, body: { error: message } }),
    });
    globalThis.fetch = impl;

    render(<ReviewQueue />);
    const button = await screen.findByRole("button", { name: "NEW CONCEPT" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);

    await waitFor(() => {
      const reads = calls.filter((c) => c.path === "/api/knowledge-units/5/concept-membership");
      expect(reads).toHaveLength(2);
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "NEW CONCEPT" })).toBeEnabled());
    const banner = document.querySelector(".banner");
    expect(banner).toHaveClass("error");
    expect(banner?.textContent).toContain(message);
    expect(banner?.textContent).toMatch(/409/);
    expect(banner?.textContent).not.toMatch(/re-read/);
    expect(
      screen.getByText(/Could not re-read unit #5's current membership from the server/),
    ).toHaveTextContent("What is shown may be out of date");
    expect(screen.queryByText(/current membership re-read from the server\./)).not.toBeInTheDocument();
    expect(screen.getByText(/unit 1 of 1/)).toBeInTheDocument();
  });
});

// FLH-089: a large catalog renders one page of discovery results at a time, with
// an explicit total, so every match stays reachable.
describe("ReviewQueue discovery with a large catalog", () => {
  it("renders 50 matches with the total, shows more on request, and restarts at one page for a new search", async () => {
    const unit = reviewableUnitFixture(5);
    const concepts = Array.from({ length: 120 }, (_, i) => conceptFixture(i + 1, `concept ${String(i + 1).padStart(3, "0")}`));
    globalThis.fetch = routeFetch({
      "/api/reviewable-units": { reviewable_units: [unit] },
      "/api/concepts": { concepts },
      "/api/knowledge-units/5/concept-membership": { unit_id: 5, current_membership: null },
      "/api/knowledge-units/5/concept-resolution": {
        unit_id: 5, candidate_identity: unit.candidate_identity, signature: unit.signature, decision: "no_match", matches: [],
      },
      "/api/knowledge-units/5/concept-distinctions": { distinctions: [] },
    });
    render(<ReviewQueue />);
    const search = await screen.findByRole("searchbox");
    fireEvent.change(search, { target: { value: "concept" } });
    const cards = () => document.querySelectorAll(".discovery-results > *").length;

    const hint = await screen.findByText("Showing 50 of 120 matching concepts. Narrow the search, or show more.");
    expect(cards()).toBe(50);
    // The button is looked up inside its own paragraph: a role query walks the whole
    // document's accessibility tree, which with 100+ rendered cards took several
    // seconds on a busy machine and made this test the one that hit the time limit.
    fireEvent.click(within(hint).getByRole("button", { name: "Show 50 more" }));
    expect(cards()).toBe(100);
    fireEvent.click(within(screen.getByText(/^Showing 100 of 120 matching concepts/)).getByRole("button", { name: "Show 20 more" }));
    expect(cards()).toBe(120);
    expect(screen.queryByText(/matching concepts\. Narrow/)).not.toBeInTheDocument();
    expect(screen.getByText("concept 120")).toBeInTheDocument();

    fireEvent.change(search, { target: { value: "concept 1" } });
    // Token "1" matches any padded number containing a 1: 001, 010–019, 021…091 and
    // 100–120, i.e. 1 + 10 + 8 + 21 = 40 matches, all on the first page.
    expect(cards()).toBe(40);
    fireEvent.change(search, { target: { value: "concept" } });
    expect(cards()).toBe(50);
  });
});

// FLH-090: deciding the last loaded unit reads the next page once and continues;
// a failed page read is reported and never resends the decision.
describe("ReviewQueue paged loading after a decision", () => {
  function pagedBackend(options: { failNext: boolean }) {
    const calls: Array<{ method: string; url: string }> = [];
    let nextFails = options.failNext;
    const unit = (id: number) => ({ ...reviewableUnitFixture(id), statement: `statement ${id}`, entry_id: 1 });
    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ method, url: url.pathname + url.search });
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
      const unitPath = url.pathname.match(/^\/api\/knowledge-units\/(\d+)\/(concept-membership|concept-resolution|concept-distinctions|invalid)$/);
      if (url.pathname === "/api/reviewable-units") {
        if (url.searchParams.get("after") === null) {
          return json({ reviewable_units: Array.from({ length: 50 }, (_, i) => unit(i + 1)), next_cursor: "1.49.50", limit: 50 });
        }
        if (nextFails) {
          nextFails = false;
          return json({ error: "temporarily unavailable" }, 503);
        }
        return json({ reviewable_units: [unit(51), unit(52)], next_cursor: null, limit: 50 });
      }
      if (url.pathname === "/api/concepts") return json({ concepts: [] });
      if (unitPath) {
        const id = Number(unitPath[1]);
        if (unitPath[2] === "concept-membership") return json({ unit_id: id, current_membership: null });
        if (unitPath[2] === "concept-resolution")
          return json({ unit_id: id, candidate_identity: unit(id).candidate_identity, signature: "{...}", decision: "no_match", matches: [] });
        if (unitPath[2] === "concept-distinctions") return json({ distinctions: [] });
        if (unitPath[2] === "invalid" && method === "POST")
          return json({ unit_id: id, invalid: true, current_membership: null, judgment: { id: 1, unit_id: id, judgment: "invalid", decision_source: "human", note: "", evidence: "{}", created_at: "t" } });
      }
      return json({ error: "not found" }, 404);
    }) as unknown as typeof fetch;
    return calls;
  }
  const toLastLoaded = async () => {
    render(<ReviewQueue />);
    await screen.findByText("statement 1");
    // One role lookup, then the same button is clicked: the document's accessibility
    // tree is walked per lookup, which 49 times over was the cost of this helper.
    const skip = screen.getByRole("button", { name: "skip →" });
    for (let i = 0; i < 49; i++) {
      expect(skip.isConnected).toBe(true);
      fireEvent.click(skip);
    }
    await screen.findByText("statement 50");
  };
  const posts = (calls: Array<{ method: string; url: string }>) => calls.filter((c) => c.method !== "GET");
  const pageReads = (calls: Array<{ method: string; url: string }>) => calls.filter((c) => c.url.startsWith("/api/reviewable-units"));

  it("continues with the first unit of the next page after deciding the last loaded unit", async () => {
    const calls = pagedBackend({ failNext: false });
    await toLastLoaded();
    fireEvent.click(screen.getByRole("button", { name: "INVALID" }));
    expect(await screen.findByText("statement 51")).toBeInTheDocument();
    expect(screen.getByText("unit 50 of 51")).toBeInTheDocument();
    expect(posts(calls).map((c) => c.url)).toEqual(["/api/knowledge-units/50/invalid"]);
    expect(pageReads(calls).map((c) => c.url)).toEqual([
      "/api/reviewable-units?limit=50",
      "/api/reviewable-units?limit=50&after=1.49.50",
    ]);
  });

  it("reports a failed next-page read, retries only on an explicit skip, and never resends the decision", async () => {
    const calls = pagedBackend({ failNext: true });
    await toLastLoaded();
    fireEvent.click(screen.getByRole("button", { name: "INVALID" }));
    await waitFor(() =>
      expect(
        screen.getAllByRole("alert").some((a) => /Could not load the next units in the review queue\..*\(503\) temporarily unavailable/.test(a.textContent ?? "")),
      ).toBe(true),
    );
    // The reviewer stays on the last loaded unit; more units are still announced.
    expect(screen.getByText("statement 49")).toBeInTheDocument();
    expect(screen.getByText("unit 49 of 49 loaded; more units follow in the queue")).toBeInTheDocument();
    expect(posts(calls)).toHaveLength(1);
    expect(pageReads(calls)).toHaveLength(2); // no automatic retry

    fireEvent.click(screen.getByRole("button", { name: "skip →" })); // explicit retry
    expect(await screen.findByText("statement 51")).toBeInTheDocument();
    expect(posts(calls).map((c) => c.url)).toEqual(["/api/knowledge-units/50/invalid"]);
    expect(pageReads(calls)).toHaveLength(3);
    expect(screen.queryByText(/Could not load the next units/)).not.toBeInTheDocument();
  });
});

describe("ReviewQueue search text on a unit change (FLHX-WEB-006)", () => {
  const unit = (id: number) => ({
    ...reviewableUnitFixture(id),
    canonical: `canonical ${id}`,
    candidate_identity: { target: `target ${id}`, pedagogical_intent: "grammar", scope: "", identity_features: {} },
  });

  // Renders the queue and records what every commit put on screen: the unit card
  // beside the search box. Profiler's callback runs inside the commit, after the
  // DOM changes and before any passive effect, so a state that only lasts one
  // frame is seen too.
  function renderObserved(ids: number[], props: ComponentProps<typeof ReviewQueue> = {}) {
    const handlers: Record<string, unknown> = {
      "GET /api/reviewable-units": { reviewable_units: ids.map(unit) },
      "GET /api/concepts": { concepts: [] },
    };
    for (const id of ids) {
      handlers[`GET /api/knowledge-units/${id}/concept-membership`] = { unit_id: id, current_membership: null };
      handlers[`GET /api/knowledge-units/${id}/concept-resolution`] = {
        unit_id: id,
        candidate_identity: unit(id).candidate_identity,
        signature: "{...}",
        decision: "no_match",
        matches: [],
      };
    }
    globalThis.fetch = methodRouteFetch(handlers).impl;
    const commits: string[] = [];
    const record = () => {
      const card = document.querySelector(".concept-target.french");
      const box = document.querySelector<HTMLInputElement>("#concept-discovery-search");
      if (card && box) commits.push(`${card.textContent} | ${box.value}`);
    };
    render(
      <Profiler id="queue" onRender={record}>
        <ReviewQueue {...props} />
      </Profiler>,
    );
    const distinct = () => commits.filter((c, i) => c !== commits[i - 1]);
    return { commits, distinct };
  }
  const box = () => screen.getByRole("searchbox");
  const type = (value: string) => fireEvent.change(box(), { target: { value } });
  const press = async (name: string) => {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name }));
    });
  };
  const settled = () => screen.findByText("No current SAME membership", { exact: false });

  it("FLHX-WEB-006: no committed render shows a unit with another unit's search text, forwards or back", async () => {
    const onResumeChange = vi.fn();
    const seen = renderObserved([13, 14], { onResumeChange });
    await settled();
    type("typed for 13");
    expect(box()).toHaveValue("typed for 13");
    seen.commits.length = 0;
    await press("skip →");
    expect(seen.distinct()).toEqual(["canonical 14 | target 14"]);
    type("typed for 14");
    seen.commits.length = 0;
    await press("← previous");
    // A unit visited again starts from its own candidate target, as before.
    expect(seen.distinct()).toEqual(["canonical 13 | target 13"]);
    // The position reported to the app never pairs a unit with another's text.
    for (const [report] of onResumeChange.mock.calls) {
      if (report.searchQuery.includes("13")) expect(report.unitId).toBe(13);
      if (report.searchQuery.includes("14")) expect(report.unitId).toBe(14);
    }
  });

  it("FLHX-WEB-006: a restored search wins for the restored unit, and typing over it is kept", async () => {
    const seen = renderObserved([13, 14], { resume: { unitId: 13, index: 0, searchQuery: "restored text" } });
    await settled();
    expect(seen.distinct()).toEqual(["canonical 13 | restored text"]);
    seen.commits.length = 0;
    type("typed after restore");
    await act(async () => {});
    type("");
    await act(async () => {});
    expect(seen.distinct()).toEqual(["canonical 13 | typed after restore", "canonical 13 | "]);
    seen.commits.length = 0;
    await press("skip →");
    await press("← previous");
    // Once another unit has loaded, the restored text is gone.
    expect(seen.distinct()).toEqual(["canonical 14 | target 14", "canonical 13 | target 13"]);
  });

  it("FLHX-WEB-006: when the restored unit left the queue, the next unit never shows its text", async () => {
    const seen = renderObserved([14, 15], { resume: { unitId: 13, index: 0, searchQuery: "typed for 13" } });
    await settled();
    expect(seen.distinct()).toEqual(["canonical 14 | target 14"]);
  });
});

// The discovery results scroll (max-height in styles.css). Every card carries its
// own buttons, which no state disables, so the list needs no tab stop of its own.
describe("ReviewQueue discovery results keyboard access (FLHX-WEB-007)", () => {
  it("FLHX-WEB-007: every state of the results with content holds a focusable element", async () => {
    const unit = reviewableUnitFixture(5);
    const concepts = Array.from({ length: 60 }, (_, i) => conceptFixture(i + 1, `concept ${i + 1}`));
    const { impl } = methodRouteFetch({
      "GET /api/reviewable-units": { reviewable_units: [unit] },
      "GET /api/concepts": { concepts },
      "GET /api/knowledge-units/5/concept-membership": { unit_id: 5, current_membership: null },
      "GET /api/knowledge-units/5/concept-resolution": {
        unit_id: 5, candidate_identity: unit.candidate_identity, signature: unit.signature, decision: "no_match", matches: [],
      },
      // The decision never answers: the write stays pending.
    });
    globalThis.fetch = vi.fn((url: string | URL | Request, init?: RequestInit) =>
      init?.method === "POST" ? new Promise<Response>(() => undefined) : impl(url, init),
    ) as unknown as typeof fetch;
    render(<ReviewQueue />);
    const search = await screen.findByRole("searchbox");
    // Looked up before 50 result cards exist: a role query over them is slow.
    const same = screen.getByRole("button", { name: /^SAME/ });
    const check = () => {
      const results = document.querySelector(".candidate-list.discovery-results")!;
      expect(results.children.length).toBeGreaterThan(0);
      expect(results.querySelectorAll("button:not(:disabled), summary").length).toBeGreaterThan(0);
      // Each card, so any scroll position has a focus target.
      for (const card of results.children) expect(card.querySelector("button:not(:disabled)")).not.toBeNull();
    };
    fireEvent.change(search, { target: { value: "concept" } });
    const hint = await screen.findByText(/Showing 50 of 60/);
    check();
    // The first card's buttons: a role query over every card is the slow part.
    const firstCard = () => within(document.querySelector<HTMLElement>(".candidate-list.discovery-results")!.children[0] as HTMLElement);
    fireEvent.click(firstCard().getByRole("button", { name: "select this concept" }));
    check();
    fireEvent.click(firstCard().getByRole("button", { name: /Show what concept/ }));
    check();
    fireEvent.click(within(hint).getByRole("button", { name: "Show 10 more" }));
    check();
    await act(async () => {
      expect(same.isConnected).toBe(true);
      fireEvent.click(same);
    });
    check();
    // Without matches there is no results list to scroll.
    fireEvent.change(search, { target: { value: "zzz" } });
    expect(document.querySelector(".candidate-list.discovery-results")).toBeNull();
  });
});
