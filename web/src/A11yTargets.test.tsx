import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SavedWordsSwitch } from "./pages/reading/SavedWordMarks";

// F37F-002 (docs/validation/A11Y.md): the "Mark my saved words" switch was a
// 13x13 checkbox in a 20px-high label, with "Report an error in the passage"
// less than 12px away (WCAG 2.5.8 target size). Its label is now a target at
// least 24px high. jsdom does not lay out, so the size itself is measured by
// scripts/validation/a11y/walk.mjs in a real browser; this guards the rule and
// the control's name and role.
afterEach(cleanup);

const css = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
function rule(selector: string): string {
  const start = css.indexOf(selector + " {");
  expect(start, `missing selector ${selector}`).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf("}", start) + 1);
}

describe("saved-words switch target", () => {
  it("is a checkbox named by its label, inside the switch's label", () => {
    render(<SavedWordsSwitch on={false} onChange={() => {}} words={{ status: "off" }} passageEmpty={false} onRetry={() => {}} />);
    const box = screen.getByRole("checkbox", { name: "Mark my saved words in the passage" });
    expect(box.closest(".saved-marks-switch > label")).not.toBeNull();
  });

  it("gives the label a 24px-high box that lines the checkbox up with its text", () => {
    const body = rule(".saved-marks-switch > label");
    expect(body).toMatch(/display:\s*inline-flex/);
    expect(body).toMatch(/align-items:\s*center/);
    expect(body).toMatch(/min-height:\s*24px/);
    expect(body).toMatch(/gap:/);
  });

  it("is not shrunk again by a later rule in any stylesheet the workbench loads", () => {
    // A later rule for the switch (in styles.css or a theme) wins the cascade; the check above reads only the first.
    for (const file of ["src/styles.css", "src/theme-endfield.css", "src/workspace-tokens.css", "src/workspace.css"]) {
      const text = readFileSync(resolve(process.cwd(), file), "utf8");
      for (const m of text.matchAll(/([^{}]*saved-marks-switch[^{}]*)\{([^}]*)\}/g)) {
        for (const d of m[2].matchAll(/(?:^|;)\s*((?:min-|max-)?height)\s*:\s*([^;]+)/g)) {
          const px = /^(\d+(?:\.\d+)?)px\s*$/.exec(d[2].trim());
          const ok = d[1] === "min-height" ? px !== null && Number(px[1]) >= 24 : px === null || Number(px[1]) >= 24;
          expect(ok, `${file}: ${m[1].trim()} { ${d[1]}: ${d[2].trim()} }`).toBe(true);
        }
      }
    }
  });
});
