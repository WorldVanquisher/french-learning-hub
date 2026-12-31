// "Report an error" in Reading (F22D-001): one entry on the passage and one on every question;
// the copied report names the lesson, the place and the question as shown.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "../i18n";
import { Reading } from "./Reading";
import { authoredExercise, items, lessonView } from "../test/readingFixture";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("Reading: report an error", () => {
  it("puts an entry on the passage and every question, and copies the question's place and text", async () => {
    const view = lessonView({ exercises: [authoredExercise()] });
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), "http://localhost");
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
      const gen = { enabled: true, generator: "g" };
      if (url.pathname === "/api/reading/lessons") return json({ generation: gen, lessons: [{ lesson: view.lesson, passage_version: 1, paragraphs: view.passage.segments.length, state: view.state }] });
      if (url.pathname === "/api/reading/examples") return json({ pack: "p", notice: "n", examples: [] });
      if (url.pathname === "/api/reading/lessons/1") return json({ ...view, generation: gen });
      return json({});
    }) as unknown as typeof fetch;
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn(async (s: string) => void written.push(s)) } });
    render(
      <LocaleProvider>
        <Reading />
      </LocaleProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: /visite d'entretien/ }));
    await screen.findByRole("region", { name: "Passage" });
    const buttons = await screen.findAllByRole("button", { name: /^Report an error in/ });
    expect(buttons).toHaveLength(1 + items.length);
    fireEvent.click(screen.getByRole("button", { name: "Report an error in question 2" }));
    fireEvent.click(screen.getByRole("button", { name: /copy report/i }));
    await waitFor(() => expect(written).toHaveLength(1));
    expect(written[0]).toContain("kind: reading");
    expect(written[0]).toContain(`content_id: ${view.lesson.id}`);
    expect(written[0]).toContain("location: exercise 1 question 2");
    expect(written[0]).toContain(`excerpt: ${items[1].question}`);
  });
});
