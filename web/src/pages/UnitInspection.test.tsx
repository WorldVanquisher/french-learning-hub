import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UnitTarget } from "../navigation";
import { UnitInspection } from "./UnitInspection";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function concept(id: number, target: string) {
  return {
    id,
    identity_schema_version: "fr_l2_concept_identity_v1",
    target,
    pedagogical_intent: "intent",
    scope: "",
    identity_features: {},
    signature: `signature-${id}`,
    preferred_unit_id: null,
    state: "active",
    lifecycle_state: "normal",
    support_state: "supported",
    created_at: "2026-08-01T12:00:00Z",
    updated_at: "2026-08-01T12:00:00Z",
  };
}

function annotation(opts: { status: string; extraction?: number; conceptId?: number }) {
  return {
    unit: {
      id: 7,
      extraction_id: opts.extraction ?? 10,
      ordinal: 1,
      kind: "grammar",
      canonical: "conditionnel présent",
      statement: "Statement",
      example: null,
      confidence: 0.9,
      created_at: "2026-08-01T12:00:00Z",
    },
    snapshot: {
      unit_id: 7,
      status: opts.status,
      latest_unit_judgment: null,
      current_same:
        opts.status === "resolved"
          ? {
              membership: { concept_id: opts.conceptId ?? 20, link_id: 501, updated_at: "2026-08-01T12:00:00Z" },
              decision: {
                id: 501, unit_id: 7, concept_id: opts.conceptId ?? 20, relation: "same", status: "accepted",
                decision_source: "human", resolver_version: "", score: null, evidence: "{}",
                supersedes_link_id: null, created_at: "2026-08-01T12:00:00Z",
              },
            }
          : null,
      distinctions: [],
      relations: [],
    },
  };
}

type Setup = {
  annotation?: () => Response | Promise<Response>;
  current?: () => Response | Promise<Response>;
  concepts?: () => Response | Promise<Response>;
};

function serve(setup: Setup) {
  const calls: Array<{ method: string; path: string }> = [];
  globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const path = new URL(String(url), "http://localhost").pathname.replace(/^\/api/, "");
    calls.push({ method, path });
    if (path === "/knowledge-units/7/effective-annotation") return (setup.annotation ?? (() => json({ error: "nf" }, 404)))();
    if (path === "/entries/3/current-extraction") return (setup.current ?? (() => json({ error: "nf" }, 404)))();
    if (path === "/concepts") return (setup.concepts ?? (() => json({ concepts: [concept(20, "conditionnel présent")] })))();
    return json({ error: "not found" }, 404);
  }) as unknown as typeof fetch;
  return calls;
}

const focus: UnitTarget = { kind: "inspect", unitId: 7, entryId: 3, extractionId: 10, extractionVersion: 1 };
const current = (id: number | null, mode = "automatic", entryId = 3) =>
  json({ entry_id: entryId, current_extraction_id: id, selection_mode: mode });

function mount(props: Partial<{ onBack: () => void; onReview: () => void; onOpenConcept: (id: number) => void }> = {}) {
  return render(
    <UnitInspection
      focus={focus}
      onBack={props.onBack ?? (() => {})}
      onReview={props.onReview ?? (() => {})}
      onOpenConcept={props.onOpenConcept}
    />,
  );
}

describe("UnitInspection", () => {
  it("shows the heading and a loading state, focuses the heading, and issues only GETs", async () => {
    const calls = serve({ annotation: () => json(annotation({ status: "unresolved" })), current: () => current(10) });
    mount();
    const heading = screen.getByRole("heading", { name: "Unit #7 from record #3" });
    expect(heading).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent("Loading the unit's annotation…");
    await screen.findByText(/This unit belongs to the record's current extraction \(automatic selection\)/);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    expect(calls.map((c) => c.path).sort()).toEqual([
      "/concepts",
      "/entries/3/current-extraction",
      "/knowledge-units/7/effective-annotation",
    ]);
  });

  it("calls onBack from the back button", async () => {
    serve({ annotation: () => json(annotation({ status: "unresolved" })), current: () => current(10) });
    const onBack = vi.fn();
    mount({ onBack });
    fireEvent.click(screen.getByRole("button", { name: "← Back to record #3" }));
    expect(onBack).toHaveBeenCalledTimes(1);
    await screen.findByText(/current extraction/);
  });

  it("offers Concept Review for a current unit that is still unresolved", async () => {
    serve({ annotation: () => json(annotation({ status: "unresolved" })), current: () => current(10) });
    const onReview = vi.fn();
    mount({ onReview });
    expect(await screen.findByText(/It has no current SAME membership and is not INVALID/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open unit #7 in Concept Review" }));
    expect(onReview).toHaveBeenCalledTimes(1);
    // nothing to correct for an unresolved unit
    expect(screen.getByText(/review it in Concept Review/)).toBeInTheDocument();
  });

  it("shows a reviewed current unit with its concept link and corrections", async () => {
    serve({ annotation: () => json(annotation({ status: "resolved" })), current: () => current(10) });
    const onOpenConcept = vi.fn();
    mount({ onOpenConcept });
    expect(await screen.findByText(/It is resolved, so it is not awaiting review/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open Concept #20 in Knowledge Library" }));
    expect(onOpenConcept).toHaveBeenCalledWith(20);
    expect(screen.getByRole("region", { name: "Correct unit #7" })).toBeInTheDocument();
    // the catalog resolves, so the concept is named in the correction state
    await screen.findByText(/concept #20 \("conditionnel présent"\)/);
  });

  it("omits the Knowledge Library link when no opener is given", async () => {
    serve({ annotation: () => json(annotation({ status: "resolved" })), current: () => current(10) });
    mount();
    await screen.findByText(/not awaiting review/);
    expect(screen.queryByRole("button", { name: /Open Concept #20/ })).toBeNull();
  });

  it("flags the current extraction as changed since the record was shown", async () => {
    serve({ annotation: () => json(annotation({ status: "unresolved", extraction: 11 })), current: () => current(11) });
    mount();
    expect(await screen.findByText(/The current extraction changed since the record was shown/)).toBeInTheDocument();
  });

  it("marks a unit of a non-current extraction historical and read-only, without a review button", async () => {
    serve({ annotation: () => json(annotation({ status: "resolved", extraction: 9 })), current: () => current(10, "pinned") });
    mount();
    expect(await screen.findByText("Historical unit.")).toBeInTheDocument();
    expect(screen.getByText(/extraction #9, which is not the record's current extraction \(#10, pinned selection\)/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Concept Review|Open Concept/ })).toBeNull();
    expect(screen.getByText(/Historical units are read-only here/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Reassign|INVALID/ })).toBeNull();
  });

  it("says so when the record has no current extraction", async () => {
    serve({ annotation: () => json(annotation({ status: "unresolved" })), current: () => current(null) });
    mount();
    expect(await screen.findByText(/The record has no current extraction \(automatic selection\)/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Concept Review/ })).toBeNull();
  });

  it("reports a missing unit as not found without a retry button", async () => {
    serve({ annotation: () => json({ error: "gone" }, 404), current: () => current(10) });
    mount();
    expect(await screen.findByRole("alert")).toHaveTextContent("Unit #7 was not found on the server.");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("reports another failure with its status and retries on request", async () => {
    let failing = true;
    const calls = serve({
      annotation: () => (failing ? json({ error: "db down" }, 500) : json(annotation({ status: "unresolved" }))),
      current: () => current(10),
    });
    mount();
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load unit #7: (500) db down");
    failing = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText(/This unit belongs to the record's current extraction/);
    expect(calls.filter((c) => c.path === "/knowledge-units/7/effective-annotation")).toHaveLength(2);
  });

  it("keeps the unit readable and offers no reassignment target when the concept catalog fails", async () => {
    serve({
      annotation: () => json(annotation({ status: "resolved" })),
      current: () => current(10),
      concepts: () => json({ error: "catalog down" }, 500),
    });
    mount();
    expect(await screen.findByText(/It is resolved/)).toBeInTheDocument();
    expect(await screen.findByText(/Could not load the concept catalog \(\(500\) catalog down\)/)).toBeInTheDocument();
    // the reference stays visible by ID
    expect(screen.getByText(/concept #20/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reassign SAME…" })).toBeDisabled();
  });

  it("reloads the catalog on request", async () => {
    let failing = true;
    const calls = serve({
      annotation: () => json(annotation({ status: "resolved" })),
      current: () => current(10),
      concepts: () => (failing ? json({ error: "x" }, 500) : json({ concepts: [concept(20, "a"), concept(21, "futur simple")] })),
    });
    mount();
    await screen.findByText(/Could not load the concept catalog/);
    failing = false;
    fireEvent.click(screen.getByRole("button", { name: "Reload concepts" }));
    expect(await screen.findByRole("listitem", { name: "Concept #21" })).toBeInTheDocument();
    expect(calls.filter((c) => c.path === "/concepts")).toHaveLength(2);
  });

  it("keeps Back and Open Concept unavailable while a correction is being sent", async () => {
    const calls = serve({ annotation: () => json(annotation({ status: "resolved" })), current: () => current(10) });
    // The write gets no answer until the test releases it; reads answer at once.
    let release: (r: Response) => void = () => undefined;
    const answer = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if ((init?.method ?? "GET").toUpperCase() !== "POST") return answer(url, init);
      calls.push({ method: "POST", path: new URL(String(url), "http://localhost").pathname.replace(/^\/api/, "") });
      return new Promise<Response>((resolve) => (release = resolve));
    }) as unknown as typeof fetch;
    const onBack = vi.fn();
    const onOpenConcept = vi.fn();
    mount({ onBack, onOpenConcept });
    const back = screen.getByRole("button", { name: "← Back to record #3" });
    expect(await screen.findByRole("button", { name: "Open Concept #20 in Knowledge Library" })).toBeEnabled();
    expect(back).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "Mark unit #7 INVALID…" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm INVALID for unit #7" }));
    await waitFor(() => expect(calls.filter((c) => c.method === "POST")).toHaveLength(1));
    expect(back).toBeDisabled();
    fireEvent.click(back);
    expect(onBack).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /Open Concept #20/ })).toBeNull();

    await act(async () =>
      release(
        json({
          judgment: { id: 802, unit_id: 7, judgment: "invalid", decision_source: "human", note: "", evidence: "{}", created_at: "2026-08-01T12:00:00Z" },
        }),
      ),
    );
    await screen.findByText(/Marked unit #7 INVALID \(judgment #802\)/);
    // Once the write has settled both are available again (the fake re-read still shows the unit resolved).
    await waitFor(() => expect(back).toBeEnabled());
    fireEvent.click(await screen.findByRole("button", { name: "Open Concept #20 in Knowledge Library" }));
    expect(onOpenConcept).toHaveBeenCalledWith(20);
  });

  // The first read of the unit hangs until the test answers it with `late`; the
  // focus then moves to record #4, whose read answers at once and is shown first.
  async function lateFirstRead(late: Response) {
    let answerFirst: (r: Response) => void = () => undefined;
    let reads = 0;
    serve({
      annotation: () =>
        ++reads === 1
          ? new Promise<Response>((resolve) => (answerFirst = resolve))
          : json(annotation({ status: "resolved" })),
      current: () => current(10),
    });
    const answer = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) =>
      String(url).includes("/entries/4/current-extraction") ? current(10, "automatic", 4) : answer(url, init),
    ) as unknown as typeof fetch;
    const props = { onBack: () => {}, onReview: () => {} };
    const view = render(<UnitInspection focus={focus} {...props} />);
    view.rerender(<UnitInspection focus={{ ...focus, entryId: 4 }} {...props} />);
    expect(await screen.findByText(/It is resolved, so it is not awaiting review/)).toBeInTheDocument();
    await act(async () => {
      answerFirst(late);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(reads).toBe(2);
    expect(screen.getByText(/It is resolved, so it is not awaiting review/)).toBeInTheDocument();
  }

  it("never lets an earlier read that answers late replace the newer one", async () => {
    await lateFirstRead(json(annotation({ status: "unresolved" })));
    expect(screen.queryByText(/It has no current SAME membership/)).toBeNull();
  });

  it("never lets an earlier read that fails late replace the newer one with an error", async () => {
    await lateFirstRead(json({ error: "db down" }, 500));
    expect(screen.queryByText(/Could not load unit #7/)).toBeNull();
  });
});
