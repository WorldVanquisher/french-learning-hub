import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// A static guard for the button state rules in styles.css. jsdom does not apply
// the cascade or compute contrast, so this cannot prove readability; that is
// verified by measuring rendered styles in a real browser. It only fails if a
// later edit removes or weakens one of these rules.
// Vitest runs from web/; under jsdom import.meta.url is not a file: URL.
const css = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");

function rule(selector: string): string {
  const start = css.indexOf(selector);
  expect(start, `missing selector ${selector}`).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf("}", start) + 1);
}

describe("button state styles", () => {
  it.each([
    "button.primary:hover:not(:disabled)",
    '.view-tabs button[aria-pressed="true"]:hover:not(:disabled)',
    "button.same:hover:not(:disabled)",
    "button.invalid:hover:not(:disabled)",
  ])("keeps a colored background on hover for %s", (selector) => {
    const body = rule(selector);
    expect(body).toMatch(/background:\s*#[0-9a-f]{6}/i);
    expect(body).not.toMatch(/#f2f4f7/i);
  });

  it("keeps disabled buttons legible and distinct, including colored variants", () => {
    const body = rule("button.invalid:disabled");
    expect(body).not.toMatch(/opacity/);
    expect(body).toMatch(/border:\s*1px dashed/);
    expect(body).toMatch(/cursor:\s*not-allowed/);
    for (const variant of ["button.primary:disabled", "button.same:disabled"]) {
      expect(css).toContain(variant);
    }
  });

  it("shows an explicit keyboard focus ring", () => {
    expect(rule("button:focus-visible")).toMatch(/outline:\s*3px solid/);
  });
});

// ST-006/ST-007 (measured in Chromium at 390 px: 19–41 px targets, 13–15 px
// fields that make iOS zoom). jsdom does not apply media queries, so this
// guards the phone block's rules: it is the last rule in styles.css, holds every
// control kind, and wins over any later or more specific rule (!important).
describe("phone targets and fields (ST-006, ST-007)", () => {
  const start = css.indexOf("/* ST-006/ST-007");
  const block = start >= 0 ? css.slice(start) : "";
  const rules = (decl: RegExp) =>
    [...block.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => decl.test(m[2])).flatMap((m) => m[1].split(",").map((s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@media[^{]*/, "").trim()));

  it("is one ≤640 px block at the very end of styles.css, so wide screens are unchanged", () => {
    expect(start, "missing the ST-006/ST-007 block").toBeGreaterThan(0);
    expect(block).toMatch(/^\/\*[\s\S]*?\*\/\s*@media \(max-width: 640px\) \{/);
    const after = block.slice(block.indexOf("@media"));
    let depth = 0;
    let end = -1;
    for (let i = 0; i < after.length; i++) {
      if (after[i] === "{") depth++;
      if (after[i] === "}" && --depth === 0) {
        end = i;
        break;
      }
    }
    expect(after.slice(end + 1).trim()).toBe("");
  });

  it("gives every control kind a 44 px target", () => {
    const tall = rules(/min-height:\s*44px\s*!important/);
    for (const sel of ["button", "select", "summary", 'input[type="text"]', 'input[type="search"]', 'input[type="url"]', 'input[type="file"]', "label:has(> input[type=\"checkbox\"])", "label:has(> input[type=\"radio\"])", ".hint a"]) {
      expect(tall, sel).toContain(sel);
    }
    expect(rules(/min-width:\s*44px\s*!important/)).toContain("button");
    // A link-like button is inline inside a sentence; it needs a box for min-height to apply.
    expect(rules(/display:\s*inline-flex/)).toEqual(expect.arrayContaining(["button.link-button", ".hint a"]));
  });

  it("sets every field to at least 16 px", () => {
    expect(rules(/font-size:\s*16px\s*!important/)).toEqual(expect.arrayContaining(["input", "textarea", "select"]));
  });

  it("is not undone by an !important rule in another stylesheet the workbench loads", () => {
    for (const file of ["src/theme-endfield.css", "src/workspace-tokens.css", "src/workspace.css", "src/components/AccentBar.css", "src/components/WordLookup.css", "src/pages/Dictation.css"]) {
      const text = readFileSync(resolve(process.cwd(), file), "utf8");
      expect(text, file).not.toMatch(/(min-height|min-width|font-size)[^;{}]*!important/);
    }
  });
});
