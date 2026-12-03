import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { UnitConceptLink } from "../types/concept";
import { HistoryPanel } from "./HistoryPanel";

afterEach(cleanup);

const link = (id: number): UnitConceptLink => ({
  id,
  unit_id: 5,
  concept_id: 7,
  relation: "same",
  status: "accepted",
  resolver_version: "human_v1",
  supersedes_link_id: null,
  created_at: "2026-11-01T00:00:00Z",
} as UnitConceptLink);

const TITLE = "Events for concept #7 (current membership shown separately above).";

describe("HistoryPanel", () => {
  it("FLHX-WEB-002: the scrolling history list is in the tab order, named by the panel's title, and stays a list", () => {
    render(<HistoryPanel title={TITLE} links={[link(1), link(2)]} unitId={5} />);
    fireEvent.click(screen.getByRole("button", { name: "show" }));
    const list = screen.getByRole("list", { name: TITLE });
    expect(list.tagName).toBe("UL");
    expect(list).toHaveClass("history-list");
    expect(list).toHaveAttribute("tabindex", "0");
    expect(list).not.toHaveAttribute("role");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    list.focus();
    expect(list).toHaveFocus();
  });

  it("FLHX-WEB-002: two panels name their own lists, and the list shows the focus ring", () => {
    render(
      <>
        <HistoryPanel title="first panel" links={[link(1)]} />
        <HistoryPanel title="second panel" links={[link(2)]} />
      </>,
    );
    for (const button of screen.getAllByRole("button", { name: "show" })) fireEvent.click(button);
    expect(screen.getByRole("list", { name: "first panel" })).toHaveTextContent("link #1");
    expect(screen.getByRole("list", { name: "second panel" })).toHaveTextContent("link #2");
    const css = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
    expect(css).toMatch(/\.history-list:focus-visible[^{}]*\{\s*outline:\s*3px solid var\(--text\);/);
  });
});
