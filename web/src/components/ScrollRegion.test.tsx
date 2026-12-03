import { cleanup, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ScrollRegion } from "./ScrollRegion";

afterEach(cleanup);

describe("ScrollRegion", () => {
  it("FLHX-WEB-001: is a named region in the tab order and passes its class name through", () => {
    render(
      <ScrollRegion label="Wide table" className="comparison-table-scroll">
        <span>content</span>
      </ScrollRegion>,
    );
    const region = screen.getByRole("region", { name: "Wide table" });
    expect(region.tagName).toBe("DIV");
    expect(region).toHaveAttribute("tabindex", "0");
    expect(region).toHaveClass("comparison-table-scroll", { exact: true });
    expect(region).toHaveTextContent("content");
    region.focus();
    expect(region).toHaveFocus();
  });

  it("FLHX-WEB-001: the comparison scroll area shows the app's focus ring", () => {
    const css = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
    expect(css).toMatch(/\.comparison-table-scroll:focus-visible[^{}]*\{\s*outline:\s*3px solid var\(--text\);/);
  });
});
