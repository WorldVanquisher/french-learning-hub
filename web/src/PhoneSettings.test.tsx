import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";

// OBA-003: on a phone (≤640 px) the explanation language and the theme sit
// behind one small "Display settings" button in the first row, so the header is
// short on every page. Nothing is removed: the button is a real button
// (aria-expanded, aria-controls), the two selectors are the same ones, and a
// choice is still stored. Wide screens keep the settings shown, without the button.

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.removeItem("flh.explanation-language.v1");
});

const serve = () =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ error: "not found" }), { status: 404, headers: { "Content-Type": "application/json" } })),
  );

describe("the display settings on a phone", () => {
  it("one button in the first row opens and closes the settings group", () => {
    serve();
    render(<App />);
    const toggle = screen.getByRole("button", { name: "Display settings" });
    expect(toggle.closest(".ws-top")).not.toBeNull();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    const group = screen.getByRole("group", { name: "Display settings" });
    expect(toggle).toHaveAttribute("aria-controls", group.id);
    expect(group).not.toHaveAttribute("data-open");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(group).toHaveAttribute("data-open");
    // The same two selectors, still stored.
    const explanation = within(group).getByLabelText("Explanation language") as HTMLSelectElement;
    expect(within(group).getByLabelText("Theme")).toBeInTheDocument();
    const other = Array.from(explanation.options).find((o) => o.value !== explanation.value)!;
    fireEvent.change(explanation, { target: { value: other.value } });
    expect(explanation.value).toBe(other.value);
    expect(window.localStorage.getItem("flh.explanation-language.v1")).toBe(other.value);
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(group).not.toHaveAttribute("data-open");
  });

  it("Escape in the open group closes it and returns focus to the button", () => {
    serve();
    render(<App />);
    const toggle = screen.getByRole("button", { name: "Display settings" });
    fireEvent.click(toggle);
    const group = screen.getByRole("group", { name: "Display settings" });
    const theme = within(group).getByLabelText("Theme");
    theme.focus();
    fireEvent.keyDown(theme, { key: "Escape" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement).toBe(toggle);
  });

  it("the stylesheet hides the closed group and shows the button only at 640 px and below", () => {
    const css = readFileSync(resolve(process.cwd(), "src/workspace.css"), "utf8");
    // Outside any media query the button is not shown (wide screens keep the settings in view).
    expect(css).toMatch(/:root\[data-shell="workspace"\] \.ws-settings-toggle \{\s*display: none;/);
    const at = css.indexOf("@media (max-width: 640px) {\n  /* OBA-003");
    expect(at, "missing the phone block").toBeGreaterThanOrEqual(0);
    const block = css.slice(at, css.indexOf("\n}\n", at));
    expect(block).toMatch(/\.ws-settings-toggle \{\s*display: inline-flex;/);
    expect(block).toMatch(/\.ws-settings:not\(\[data-open\]\) \{\s*display: none;/);
  });
});
