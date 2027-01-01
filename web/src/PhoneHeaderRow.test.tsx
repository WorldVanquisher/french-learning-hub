import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";

// LF-001: on a phone (640 px and below; 390, 360 and 320 px checked in a real
// browser by the coordinating session) the brand, the interface language and
// the Settings button share ONE row, and the top bar with the section row is at
// most 125 px tall (it was about 180 px: Settings wrapped to a second row).
// jsdom has no layout, so these tests check the rules that make it so: the DOM
// row, the phone stylesheet block, the screen-reader-only label, the button's
// accessible name and its 44 px floor, and the height budget from the CSS values.

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const serve = () =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ error: "not found" }), { status: 404, headers: { "Content-Type": "application/json" } })),
  );

const css = (file: string) => readFileSync(resolve(process.cwd(), "src", file), "utf8");

// The body of the media block that starts with `marker`.
function block(text: string, marker: string): string {
  const at = text.indexOf(marker);
  expect(at, `missing block ${marker}`).toBeGreaterThanOrEqual(0);
  return text.slice(at, text.indexOf("\n}\n", at));
}

// The declarations of the rule for `selector` inside a block.
function rule(text: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`(?:^|\\n)\\s*:root\\[data-shell="workspace"\\] ${esc} \\{([^}]*)\\}`).exec(text);
  expect(m, `missing rule ${selector}`).not.toBeNull();
  return m![1];
}

const px = (decls: string, prop: string): number[] => {
  const m = new RegExp(`(?:^|[;\\s])${prop}:\\s*([^;]+);`).exec(decls);
  expect(m, `missing ${prop}`).not.toBeNull();
  return m![1].trim().split(/\s+/).map((v) => Number.parseFloat(v));
};

const PHONE = "@media (max-width: 640px) {\n  /* LF-001";

describe("the phone header: one row (LF-001)", () => {
  it("the brand, the language and the Settings button are the only children of the top row", () => {
    serve();
    render(<App />);
    const top = document.querySelector(".ws-top") as HTMLElement;
    expect(top).not.toBeNull();
    const kids = Array.from(top.children);
    expect(kids).toHaveLength(3);
    expect(kids[0]).toHaveClass("ws-brand");
    expect(kids[1]).toHaveClass("language-select");
    expect(within(kids[1] as HTMLElement).getByRole("combobox", { name: "Language" })).toBeInTheDocument();
    expect(kids[2]).toBe(screen.getByRole("button", { name: "Display settings" }));
  });

  it("the Settings button is a compact icon button with an accessible name", () => {
    serve();
    render(<App />);
    const toggle = screen.getByRole("button", { name: "Display settings" });
    const icon = toggle.querySelector("svg");
    expect(icon).not.toBeNull();
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(icon).toHaveAttribute("focusable", "false");
    // No visible word beside the icon: the name comes from aria-label.
    expect(toggle.textContent?.trim()).toBe("");
    expect(toggle).toHaveAttribute("title", "Settings");
  });

  it("the word Language is in its own element, which the phone block hides for the eye only", () => {
    serve();
    render(<App />);
    const select = screen.getByRole("combobox", { name: "Language" });
    const word = select.closest("label")!.querySelector(".language-label");
    expect(word).not.toBeNull();
    expect(word).toHaveTextContent("Language");
    const phone = block(css("workspace.css"), PHONE);
    const hidden = rule(phone, ".ws-top .language-label");
    // Visually hidden, still read (not display:none or visibility:hidden).
    expect(hidden).toMatch(/position: absolute;/);
    expect(hidden).toMatch(/width: 1px;/);
    expect(hidden).toMatch(/height: 1px;/);
    expect(hidden).toMatch(/overflow: hidden;/);
    expect(hidden).toMatch(/clip: rect\(0 0 0 0\);/);
    expect(hidden).toMatch(/white-space: nowrap;/);
    expect(hidden).not.toMatch(/display: none|visibility: hidden/);
  });

  it("the phone block keeps the top row on one line, the brand shrinking first", () => {
    const phone = block(css("workspace.css"), PHONE);
    expect(rule(phone, ".ws-top")).toMatch(/flex-wrap: nowrap;/);
    const brand = rule(phone, ".ws-brand");
    expect(brand).toMatch(/flex: 1 1 auto;/);
    expect(brand).toMatch(/min-width: 0;/);
    expect(rule(phone, ".ws-top .language-select")).toMatch(/flex: none;/);
    expect(rule(phone, ".ws-settings-toggle")).toMatch(/flex: none;/);
    // The brand's words never wrap the row: they end in an ellipsis instead.
    const words = rule(phone, ".ws-brand-text > *");
    expect(words).toMatch(/white-space: nowrap;/);
    expect(words).toMatch(/text-overflow: ellipsis;/);
    // The narrowest phones keep the FLH mark; the name is still read.
    const narrow = block(css("workspace.css"), "@media (max-width: 359px) {\n  /* LF-001");
    const name = rule(narrow, ".ws-brand-text");
    expect(name).toMatch(/position: absolute;/);
    expect(name).toMatch(/clip: rect\(0 0 0 0\);/);
    expect(name).not.toMatch(/display: none/);
  });

  it("the Settings button and the language keep the 44 px floor on a phone", () => {
    const phone = block(css("workspace.css"), PHONE);
    const toggle = rule(phone, ".ws-settings-toggle");
    expect(px(toggle, "width")[0]).toBeGreaterThanOrEqual(44);
    expect(px(toggle, "height")[0]).toBeGreaterThanOrEqual(44);
    expect(phone).not.toMatch(/min-(height|width):\s*([0-9]|[1-3][0-9]|4[0-3])px/);
    // styles.css's phone floor (the file's last rule) still covers buttons and selects.
    const styles = css("styles.css");
    const floor = styles.slice(styles.lastIndexOf("@media (max-width: 640px) {"));
    expect(floor).toMatch(/\n  button,\n  select,/);
    expect(floor).toMatch(/min-height: 44px !important;/);
    expect(floor).toMatch(/button \{ min-width: 44px !important; \}/);
  });

  it("a language line (loading, or could not be loaded) gets a row of its own instead of widening the one row", () => {
    // LanguageSelect puts the line in .language-select, beside the select. In the
    // no-wrap row that box would grow up to 260 px wide and push Settings past a
    // 320 px screen, so only while the line shows the row may wrap, the language
    // and its line taking the whole second row (the brand no longer claims width).
    const phone = block(css("workspace.css"), PHONE);
    expect(rule(phone, ".ws-top:has(> .language-select > .hint)")).toMatch(/flex-wrap: wrap;/);
    expect(rule(phone, ".ws-top:has(> .language-select > .hint) .ws-brand")).toMatch(/flex-basis: 0;/);
    const line = rule(phone, ".ws-top .language-select:has(> .hint)");
    expect(line).toMatch(/flex: 1 1 100%;/);
    expect(line).toMatch(/order: 1;/);
    // Without a line the row still never wraps.
    expect(rule(phone, ".ws-top")).toMatch(/flex-wrap: nowrap;/);
  });

  it("the top bar and the section row fit in 125 px by the phone block's own numbers", () => {
    const phone = block(css("workspace.css"), PHONE);
    const bar = rule(phone, ".ws-sidebar");
    const [padTop, , padBottom = padTop] = px(bar, "padding");
    const gap = px(bar, "gap")[0];
    const nav = rule(phone, "nav.ws-nav");
    const [navTop, , navBottom = navTop] = px(nav, "padding");
    const ROW = 44; // the tallest control in each row: the 44 px floor
    const BORDER = 1; // .ws-sidebar's border-bottom (workspace-tokens.css)
    const total = padTop + ROW + gap + navTop + ROW + navBottom + padBottom + BORDER;
    expect(total).toBeLessThanOrEqual(125);
  });
});
