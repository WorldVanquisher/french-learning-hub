import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConceptCatalog } from "./UnitCorrections";
import { UnitCorrections } from "./UnitCorrections";
import type { Inspection } from "./unitCorrection";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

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

const catalog: ConceptCatalog = {
  status: "ready",
  concepts: [concept(20, "conditionnel présent"), concept(21, "futur simple"), concept(22, "subjonctif")] as never,
};

const judgment = (id: number, kind: string) => ({
  id,
  unit_id: 1,
  judgment: kind,
  decision_source: "human",
  note: "",
  evidence: "{}",
  created_at: "2026-08-01T12:00:00Z",
});

function inspection(over: {
  status?: string;
  unitExtraction?: number;
  current?: number | null;
  conceptId?: number;
  linkId?: number;
  judgmentId?: number;
}): Inspection {
  const status = over.status ?? "resolved";
  return {
    item: {
      unit: {
        id: 1,
        extraction_id: over.unitExtraction ?? 10,
        ordinal: 1,
        kind: "grammar",
        canonical: "conditionnel",
        statement: "s",
        example: null,
        confidence: 0.9,
        created_at: "2026-08-01T12:00:00Z",
      },
      snapshot: {
        unit_id: 1,
        status,
        latest_unit_judgment: status === "invalid" ? judgment(over.judgmentId ?? 801, "invalid") : null,
        current_same:
          status === "resolved"
            ? {
                membership: { concept_id: over.conceptId ?? 20, link_id: over.linkId ?? 501, updated_at: "2026-08-01T12:00:00Z" },
                decision: {},
              }
            : null,
        distinctions: [],
        relations: [],
      },
    },
    current: { entry_id: 5, current_extraction_id: over.current === undefined ? 10 : over.current, selection_mode: "automatic" },
  } as never;
}

type Call = { method: string; path: string; body: unknown };

// A fetch that answers per "METHOD path" and records every call.
function fakeFetch(routes: Record<string, () => Response | Promise<Response>>) {
  const calls: Call[] = [];
  globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const path = new URL(String(url), "http://localhost").pathname.replace(/^\/api/, "");
    calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const route = routes[`${method} ${path}`];
    if (!route) return json({ error: "not found" }, 404);
    return route();
  }) as unknown as typeof fetch;
  return calls;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function mount(insp: Inspection, refresh: () => Promise<Inspection | null>, extra: Partial<{ catalog: ConceptCatalog; onPendingChange: (p: boolean) => void; onReloadCatalog: () => void }> = {}) {
  return render(
    <UnitCorrections
      inspection={insp}
      catalog={extra.catalog ?? catalog}
      onReloadCatalog={extra.onReloadCatalog ?? (() => {})}
      refresh={refresh}
      onPendingChange={extra.onPendingChange ?? (() => {})}
    />,
  );
}

function selectTarget(id: number) {
  const item = screen.getByRole("listitem", { name: `Concept #${id}` });
  fireEvent.click(within(item).getByRole("button", { name: "select this concept" }));
}

describe("UnitCorrections eligibility", () => {
  it("offers no correction for a historical unit and sends nothing", () => {
    const calls = fakeFetch({});
    mount(inspection({ unitExtraction: 9, current: 10 }), async () => null);
    expect(screen.getByText(/Historical units are read-only here/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Reassign|INVALID|Restore/ })).toBeNull();
    expect(calls).toEqual([]);
  });

  it("offers no correction when the record has no current extraction", () => {
    mount(inspection({ current: null }), async () => null);
    expect(screen.getByText(/Historical units are read-only here/)).toBeInTheDocument();
  });

  it("points an unresolved unit to Concept Review", () => {
    mount(inspection({ status: "unresolved" }), async () => null);
    expect(screen.getByText(/review it in Concept Review/)).toBeInTheDocument();
  });

  it("states the resolved membership with the concept name and keeps reassign disabled until a target is chosen", () => {
    mount(inspection({}), async () => null);
    expect(screen.getByText(/CURRENT SAME membership is concept #20 \("conditionnel présent"\), in force by SAME event #501/)).toBeInTheDocument();
    const reassign = screen.getByRole("button", { name: "Reassign SAME…" });
    expect(reassign).toBeDisabled();
    expect(screen.getByText("Select the concept the unit should belong to instead.")).toBeInTheDocument();
    // The current concept is never offered as its own target.
    expect(screen.queryByRole("listitem", { name: "Concept #20" })).toBeNull();
    expect(screen.getByRole("listitem", { name: "Concept #21" })).toBeInTheDocument();
  });

  it("narrows the targets by the search text and says when nothing matches", () => {
    mount(inspection({}), async () => null);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search reassignment targets" }), { target: { value: "futur" } });
    expect(screen.getByRole("listitem", { name: "Concept #21" })).toBeInTheDocument();
    expect(screen.queryByRole("listitem", { name: "Concept #22" })).toBeNull();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search reassignment targets" }), { target: { value: "zzzz" } });
    expect(screen.getByText("No other non-retired concept matches this search.")).toBeInTheDocument();
  });

  it("reports a failed catalog and offers a reload instead of targets", () => {
    const onReloadCatalog = vi.fn();
    mount(inspection({}), async () => null, { catalog: { status: "error", message: "boom" }, onReloadCatalog });
    expect(screen.getByRole("alert")).toHaveTextContent("Could not load the concept catalog (boom)");
    fireEvent.click(screen.getByRole("button", { name: "Reload concepts" }));
    expect(onReloadCatalog).toHaveBeenCalledTimes(1);
  });
});

describe("UnitCorrections writes", () => {
  it("sends nothing until the confirm button, then PUTs the chosen concept once and re-reads", async () => {
    const calls = fakeFetch({
      "PUT /knowledge-units/1/concept-membership": () => json({ id: 900, unit_id: 1, concept_id: 21 }),
      "GET /concepts/21": () => json({ error: "x" }, 404),
    });
    const refresh = vi.fn(async () => inspection({}));
    const pending: boolean[] = [];
    mount(inspection({}), refresh, { onPendingChange: (p) => pending.push(p) });

    selectTarget(21);
    fireEvent.click(screen.getByRole("button", { name: "Reassign SAME to concept #21…" }));
    expect(calls.filter((c) => c.method === "PUT")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Confirm reassignment to concept #21" }));

    await screen.findByText(/Moved unit #1's CURRENT SAME membership from concept #20 to concept #21 \(SAME event #900\)/);
    expect(calls.filter((c) => c.method === "PUT")).toEqual([
      { method: "PUT", path: "/knowledge-units/1/concept-membership", body: { concept_id: 21 } },
    ]);
    // once before sending (basis check) and once after (re-read)
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(await screen.findByText(/re-read from the server/)).toBeInTheDocument();
    expect(pending).toEqual([true, false]);
  });

  it("sends nothing when the unit changed on the server between display and confirmation", async () => {
    const calls = fakeFetch({ "PUT /knowledge-units/1/concept-membership": () => json({}) });
    // The fresh read shows another link as current.
    const refresh = vi.fn(async () => inspection({ linkId: 777 }));
    mount(inspection({}), refresh);
    selectTarget(21);
    fireEvent.click(screen.getByRole("button", { name: "Reassign SAME to concept #21…" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm reassignment to concept #21" }));
    await screen.findByText(/Nothing was sent: unit #1 changed on the server since it was shown/);
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("sends nothing when the INVALID judgment changed between display and confirmation", async () => {
    const calls = fakeFetch({
      "POST /knowledge-units/1/invalid/restore": () => json({ judgment: judgment(803, "restored") }),
    });
    // Still INVALID, but by a newer judgment than the one shown (restored and marked again elsewhere).
    const refresh = vi.fn(async () => inspection({ status: "invalid", judgmentId: 805 }));
    mount(inspection({ status: "invalid" }), refresh);
    fireEvent.click(screen.getByRole("button", { name: "Restore unit #1…" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm RESTORE for unit #1" }));
    await screen.findByText(/Nothing was sent: unit #1 changed on the server since it was shown/);
    expect(calls).toEqual([]);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("sends nothing when only the unit's status changed between display and confirmation", async () => {
    const calls = fakeFetch({
      "POST /knowledge-units/1/invalid/restore": () => json({ judgment: judgment(803, "restored") }),
    });
    // Same judgment, same (absent) SAME link and same extractions: only the status differs.
    const fresh = inspection({ status: "invalid" });
    (fresh.item.snapshot as { status: string }).status = "unresolved";
    const refresh = vi.fn(async () => fresh);
    mount(inspection({ status: "invalid" }), refresh);
    fireEvent.click(screen.getByRole("button", { name: "Restore unit #1…" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm RESTORE for unit #1" }));
    await screen.findByText(/Nothing was sent: unit #1 changed on the server since it was shown/);
    expect(calls).toEqual([]);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("sends one write when two confirms land before a re-render, and keeps the actions disabled while it hangs", async () => {
    let release: (r: Response) => void = () => undefined;
    const hang = () => new Promise<Response>((resolve) => (release = resolve));
    const calls = fakeFetch({
      "PUT /knowledge-units/1/concept-membership": hang,
      "POST /knowledge-units/1/invalid": hang,
      "GET /concepts/21": () => json({ error: "x" }, 404),
    });
    const refresh = vi.fn(async () => inspection({}));
    mount(inspection({}), refresh);
    selectTarget(21);
    fireEvent.click(screen.getByRole("button", { name: "Reassign SAME to concept #21…" }));
    fireEvent.click(screen.getByRole("button", { name: "Mark unit #1 INVALID…" }));
    const confirmReassign = screen.getByRole("button", { name: "Confirm reassignment to concept #21" });
    const confirmInvalid = screen.getByRole("button", { name: "Confirm INVALID for unit #1" });
    // Both confirms are handled in one batch, before React re-renders with the
    // pending state that would disable the other action.
    act(() => {
      confirmReassign.click();
      confirmInvalid.click();
    });
    await waitFor(() => expect(calls.filter((c) => c.method !== "GET")).not.toEqual([]));
    // Give a second write every chance to be sent while the first one hangs.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(calls.filter((c) => c.method !== "GET")).toEqual([
      { method: "PUT", path: "/knowledge-units/1/concept-membership", body: { concept_id: 21 } },
    ]);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Sending .* for unit #1… Other corrections and leaving this view wait/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reassign SAME to concept #21 — waiting for the server…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Mark unit #1 INVALID — waiting for the server…" })).toBeDisabled();

    await act(async () => release(json({ id: 900, unit_id: 1, concept_id: 21 })));
    await screen.findByText(/Moved unit #1's CURRENT SAME membership from concept #20 to concept #21 \(SAME event #900\)/);
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    expect(calls.filter((c) => c.method !== "GET")).toHaveLength(1);
    // Once the write has settled the waiting state is gone and the other action is available again.
    await waitFor(() => expect(screen.getByRole("button", { name: "Mark unit #1 INVALID…" })).toBeEnabled());
    expect(screen.queryByText(/Sending .* for unit #1…/)).toBeNull();
  });

  it("sends nothing when the first re-read fails, and says so", async () => {
    const calls = fakeFetch({});
    const refresh = vi.fn(async () => {
      throw new Error("offline");
    });
    mount(inspection({}), refresh);
    fireEvent.click(screen.getByRole("button", { name: "Mark unit #1 INVALID…" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm INVALID for unit #1" }));
    await screen.findByText(/Nothing was sent: the unit's current state could not be re-read first offline/);
    expect(calls).toEqual([]);
  });

  it("sends nothing when a newer read superseded the confirmed state", async () => {
    const calls = fakeFetch({});
    mount(inspection({}), async () => null);
    fireEvent.click(screen.getByRole("button", { name: "Mark unit #1 INVALID…" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm INVALID for unit #1" }));
    await screen.findByText(/Nothing was sent: a newer read of the unit replaced the state you confirmed/);
    expect(calls).toEqual([]);
  });

  it("marks INVALID with POST invalid and reports the judgment", async () => {
    const calls = fakeFetch({
      "POST /knowledge-units/1/invalid": () => json({ judgment: judgment(802, "invalid") }),
    });
    mount(inspection({}), async () => inspection({}));
    fireEvent.click(screen.getByRole("button", { name: "Mark unit #1 INVALID…" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm INVALID for unit #1" }));
    await screen.findByText(/Marked unit #1 INVALID \(judgment #802\); its SAME membership to concept #20 was cleared/);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });

  it("offers RESTORE for an invalid unit and POSTs invalid/restore with the judgment it withdraws", async () => {
    const calls = fakeFetch({
      "POST /knowledge-units/1/invalid/restore": () => json({ judgment: judgment(803, "restored") }),
    });
    mount(inspection({ status: "invalid" }), async () => inspection({ status: "invalid" }));
    expect(screen.getByText(/by judgment #801. It has no CURRENT SAME membership/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Reassign/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Restore unit #1…" }));
    expect(screen.getByText(/withdraws INVALID judgment #801/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirm RESTORE for unit #1" }));
    await screen.findByText(/Restored unit #1 \(judgment #803\)/);
    expect(calls.filter((c) => c.method === "POST").map((c) => c.path)).toEqual(["/knowledge-units/1/invalid/restore"]);
  });

  it("reports a server rejection as not recorded, and re-reads after a conflict", async () => {
    fakeFetch({ "POST /knowledge-units/1/invalid": () => json({ error: "state moved" }, 409) });
    const refresh = vi.fn(async () => inspection({}));
    mount(inspection({}), refresh);
    fireEvent.click(screen.getByRole("button", { name: "Mark unit #1 INVALID…" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm INVALID for unit #1" }));
    await screen.findByText(/The server did not record INVALID.*409.*state moved/);
    // pre-send basis check + re-read after the conflict
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/Unknown correction outcome/)).toBeNull();
  });

  it("does not re-read after a plain rejection that is neither conflict nor not-found", async () => {
    fakeFetch({ "POST /knowledge-units/1/invalid": () => json({ error: "bad" }, 400) });
    const refresh = vi.fn(async () => inspection({}));
    mount(inspection({}), refresh);
    fireEvent.click(screen.getByRole("button", { name: "Mark unit #1 INVALID…" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm INVALID for unit #1" }));
    await screen.findByText(/The server did not record/);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

describe("UnitCorrections unknown outcome", () => {
  // Every POST gets no response; the read-only check GET answers with checkBody.
  function noResponseThenCheck(checkBody: () => Response) {
    const calls = fakeFetch({ "GET /knowledge-units/1/invalid": checkBody });
    const answer = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if ((init?.method ?? "GET").toUpperCase() === "POST") {
        const path = new URL(String(url), "http://localhost").pathname.replace(/^\/api/, "");
        calls.push({ method: "POST", path, body: undefined });
        throw new TypeError("network down");
      }
      return answer(url, init);
    }) as unknown as typeof fetch;
    return { calls };
  }

  it("blocks further corrections until the check finds the write, never resends, and lets the reviewer allow another", async () => {
    const { calls } = noResponseThenCheck(() => json({ unit_id: 1, invalid: false, history: [] }));
    const refresh = vi.fn(async () => inspection({}));
    mount(inspection({}), refresh);
    fireEvent.click(screen.getByRole("button", { name: "Mark unit #1 INVALID…" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm INVALID for unit #1" }));

    await screen.findByText(/No response was received for INVALID on unit #1/);
    const region = await screen.findByRole("region", { name: "Unknown correction outcome" });
    expect(within(region).getByText(/The unit is not INVALID/)).toBeInTheDocument();
    expect(within(region).getByText(/It was not sent again/)).toBeInTheDocument();
    // exactly one POST was ever made
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
    // other corrections stay unavailable with the reason
    expect(screen.getByRole("button", { name: "Mark unit #1 INVALID…" })).toBeDisabled();
    expect(screen.getAllByText(/Wait until the earlier correction is found on the server/).length).toBeGreaterThan(0);

    // Explicitly allowing another correction unblocks the actions, still sending nothing.
    fireEvent.click(within(region).getByRole("button", { name: "Allow another correction for unit #1…" }));
    fireEvent.click(within(region).getByRole("button", { name: "Allow another correction" }));
    await screen.findByText(/You allowed another correction for unit #1/);
    expect(screen.getByRole("button", { name: "Mark unit #1 INVALID…" })).toBeEnabled();
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });

  it("reports a found write, re-reads the unit and unblocks", async () => {
    const { calls } = noResponseThenCheck(() => json({ unit_id: 1, invalid: true, history: [judgment(850, "invalid")] }));
    const refresh = vi.fn(async () => inspection({}));
    mount(inspection({}), refresh);
    fireEvent.click(screen.getByRole("button", { name: "Mark unit #1 INVALID…" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm INVALID for unit #1" }));
    await screen.findByText(/Found on the server: The unit is INVALID \(judgment #850\)/);
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Mark unit #1 INVALID…" })).toBeEnabled();
  });

  it("shows a failed check as an alert and keeps the corrections blocked", async () => {
    noResponseThenCheck(() => json({ error: "db down" }, 500));
    mount(inspection({}), async () => inspection({}));
    fireEvent.click(screen.getByRole("button", { name: "Mark unit #1 INVALID…" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm INVALID for unit #1" }));
    const region = await screen.findByRole("region", { name: "Unknown correction outcome" });
    expect(await within(region).findByRole("alert")).toHaveTextContent("Could not check the server for INVALID");
    expect(screen.getByRole("button", { name: "Mark unit #1 INVALID…" })).toBeDisabled();
  });
});
