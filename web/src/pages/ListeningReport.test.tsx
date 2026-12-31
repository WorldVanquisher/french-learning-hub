// "Report an error" in Listening (F22D-001): an entry on every question and, once the learner has
// opened the full transcript, on the transcript; the copied report names the material and the place.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "../i18n";
import { completed, lesson, segments } from "../test/listeningFixture";
import { Listening } from "./Listening";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("Listening: report an error", () => {
  it("is on each question and on the opened transcript, and copies where it was", async () => {
    const l = lesson({ exercises: [completed()], state: "prepared" });
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), "http://localhost");
      const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
      if (url.pathname === "/api/listening/materials")
        return json(200, { generation: l.generation, materials: [{ material: l.material, transcript_version: 1, segment_count: segments.length, latest_exercise: null, state: l.state, in_playlist: false }] });
      if (url.pathname === `/api/listening/materials/${l.material.id}`) return json(200, { ...l, notification: { enabled: false, channel: null } });
      if (url.pathname === "/api/listening/daily") return json(404, { error: "off" });
      if (url.pathname === "/api/listening/scripts") return json(200, { pack: "p", scripts: [] });
      return json(200, {});
    }) as unknown as typeof fetch;
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn(async (s: string) => void written.push(s)) } });
    render(
      <LocaleProvider>
        <Listening />
      </LocaleProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: l.material.title }));
    await screen.findByRole("region", { name: "Listening exercise" });
    const perQuestion = screen.getAllByRole("button", { name: /^Report an error in question \d+$/ });
    expect(perQuestion.length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Report an error in the passage" })).toBeNull(); // no transcript before the reveal
    fireEvent.click(screen.getByRole("button", { name: "Reveal answers and evidence" }));
    fireEvent.click(screen.getByRole("button", { name: "Show the full transcript" }));
    fireEvent.click(screen.getByRole("button", { name: "Report an error in the passage" }));
    fireEvent.click(screen.getByRole("button", { name: /copy report/i }));
    await waitFor(() => expect(written).toHaveLength(1));
    expect(written[0]).toContain("kind: listening");
    expect(written[0]).toContain(`content_id: ${l.material.id}`);
    expect(written[0]).toContain("location: transcript v1");
  });
});
