import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// F37F-002 (docs/validation/A11Y.md): in the Endfield theme, text fields and
// selects are edged with --border-strong. At #8f8f8a that edge was 2.95:1
// against the page (--bg), under the 3:1 WCAG 1.4.11 asks of a control's
// boundary. jsdom does not compute the cascade, so this reads the theme's
// tokens and checks the ratios; scripts/validation/a11y/walk.mjs measures the
// rendered fields in a real browser.
const css = readFileSync(resolve(process.cwd(), "src/theme-endfield.css"), "utf8");

function token(name: string): string {
  const m = new RegExp(`${name}:\\s*(#[0-9a-f]{6})`, "i").exec(css);
  expect(m, `missing token ${name}`).not.toBeNull();
  return m![1];
}

function luminance(hex: string): number {
  const ch = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const lin = ch.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function ratio(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

describe("Endfield field edges", () => {
  it("edges fields with --border-strong", () => {
    const fields = css.slice(css.indexOf("/* Fields: square, ink-edged. */"));
    expect(fields.slice(0, fields.indexOf("}"))).toMatch(/border:\s*1px solid var\(--border-strong\)/);
  });

  it.each(["--bg", "--panel", "--chip"])("keeps --border-strong at least 3:1 against %s", (surface) => {
    expect(ratio(token("--border-strong"), token(surface))).toBeGreaterThanOrEqual(3);
  });
});
