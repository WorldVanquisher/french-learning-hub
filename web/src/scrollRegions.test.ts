import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// A guard for scroll areas (FLHX-WEB-008, after R6-DEM-032). Every selector in
// the workbench stylesheets that lets an element scroll is registered here with
// how a keyboard reaches it. A new scrolling rule fails this test until its
// reach is decided and proved; a registry entry whose rule is gone fails too.
// This reads the stylesheet text only: it does not apply the cascade and cannot
// prove behaviour in a browser. The named tests prove the markup (in jsdom).

type Reach =
  // The scrolling element itself is in the tab order, named, and has a focus ring.
  | { by: "itself"; ring: string; proof: string }
  // Every state with content holds a focusable element.
  | { by: "content"; proof: string }
  // No component renders an element the selector matches.
  | { by: "unused"; why: string };

const REGISTRY: Record<string, Reach> = {
  "styles.css: .history-list": { by: "itself", ring: ".history-list", proof: "components/HistoryPanel.test.tsx" },
  "styles.css: .candidate-list.discovery-results": { by: "content", proof: "pages/ReviewQueue.test.tsx" },
  "styles.css: details.raw pre": { by: "unused", why: "the technical-details blocks (className raw) hold field rows, no pre" },
  "styles.css: .comparison-table-scroll": { by: "itself", ring: ".comparison-table-scroll", proof: "pages/ExperimentDashboard.test.tsx" },
  "styles.css: .suggestions .suggest-queue": { by: "itself", ring: ".suggestions .suggest-queue", proof: "ConceptSuggestions.test.tsx" },
  // Reading and Mock Exam both use the class; only Reading's layout makes it scroll.
  "styles.css: .reading-layout .reading-passage": { by: "itself", ring: ".reading-passage", proof: "pages/Reading.test.tsx" },
  "styles.css: .week-table-scroll": { by: "itself", ring: ".week-table-scroll", proof: "pages/LearningWeek.test.tsx" },
  'workspace.css: :root[data-shell="workspace"] .record-evidence': { by: "itself", ring: ".record-evidence", proof: "components/RecordDetail.test.tsx" },
  // The section navigation and the sidebar that holds it are lists of buttons.
  'workspace-tokens.css: :root[data-shell="workspace"] nav.ws-nav': { by: "content", proof: "workspace.test.tsx" },
  'workspace-tokens.css: :root[data-shell="workspace"] .ws-sidebar': { by: "content", proof: "workspace.test.tsx" },
};

const STYLESHEETS = ["styles.css", "workspace.css", "workspace-tokens.css", "theme-endfield.css"];

// splitSelectors splits a selector list at its top-level commas only.
function splitSelectors(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let part = "";
  for (const c of list) {
    if (c === "(" || c === "[") depth++;
    if (c === ")" || c === "]") depth--;
    if (c === "," && depth === 0) {
      parts.push(part);
      part = "";
    } else part += c;
  }
  parts.push(part);
  return parts.map((p) => p.replace(/\s+/g, " ").trim()).filter(Boolean);
}

// scrollingSelectors returns every selector, at any @-rule depth, whose block
// sets overflow, overflow-x or overflow-y to auto or scroll.
function scrollingSelectors(css: string): string[] {
  const found = new Set<string>();
  // A stack of open blocks: what preceded each "{" and the declarations inside.
  const open: Array<{ prelude: string; body: string }> = [];
  let text = "";
  // Comments are dropped; quoted strings are kept whole, braces and all.
  for (const [token] of css.matchAll(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[{};]|[^{};"'/]+|\//g)) {
    if (token.startsWith("/*")) continue;
    if (token === "{") {
      open.push({ prelude: text.trim(), body: "" });
      text = "";
    } else if (token === ";" || token === "}") {
      const block = open[open.length - 1];
      if (block) block.body += `${text};`;
      text = "";
      if (token === "}") {
        const done = open.pop();
        if (done && /(?:^|;)\s*overflow(?:-[xy])?\s*:[^;]*\b(?:auto|scroll)\b/i.test(done.body)) {
          for (const selector of splitSelectors(done.prelude)) found.add(selector);
        }
      }
    } else text += token;
  }
  return [...found];
}

function compare(sheets: Record<string, string>, registry: Record<string, unknown>) {
  const found = Object.entries(sheets).flatMap(([file, css]) => scrollingSelectors(css).map((s) => `${file}: ${s}`));
  return {
    unlisted: found.filter((key) => !(key in registry)),
    stale: Object.keys(registry).filter((key) => !found.includes(key)),
  };
}

const src = resolve(process.cwd(), "src");
const read = (file: string) => readFileSync(join(src, file), "utf8");

describe("scroll areas are keyboard reachable", () => {
  it("FLHX-WEB-008: every scrolling selector is registered, and no entry is stale", () => {
    const sheets = Object.fromEntries(STYLESHEETS.map((file) => [file, read(file)]));
    expect(compare(sheets, REGISTRY)).toEqual({ unlisted: [], stale: [] });
  });

  it("FLHX-WEB-008: each area reached by itself has a focus ring, and each entry's proof exists", () => {
    const rings = [...read("styles.css").replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{\s*outline:\s*3px solid var\(--text\);/g)]
      .flatMap((m) => splitSelectors(m[1]));
    for (const [key, reach] of Object.entries(REGISTRY)) {
      if (reach.by === "itself") expect(rings, key).toContain(`${reach.ring}:focus-visible`);
      if (reach.by !== "unused") expect(() => read(reach.proof), key).not.toThrow();
    }
  });

  it("FLHX-WEB-008: the unused raw-block rule is still unused", () => {
    const sources = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".tsx") && !f.endsWith(".test.tsx"));
    const raw = sources.filter((f) => /className="raw"/.test(read(f)));
    expect(raw.length).toBeGreaterThan(0);
    expect(raw.filter((f) => /<pre\b/.test(read(f)))).toEqual([]);
  });

  it("FLHX-WEB-008: negative control, synthetic CSS with an unlisted selector and a stale entry fails", () => {
    const css = `
      /* .commented { overflow: auto; } */
      .listed { overflow-x: auto }
      .new-list, .other:is(.a, .b) { color: red; overflow-y: scroll; }
      @media (min-width: 10px) { .nested { max-height: 1px; overflow: hidden auto !important; } }
      .quoted::after { content: "} { overflow: auto"; }
      .wraps { overflow-wrap: anywhere; overflow: hidden; }
      .shown { overflow: visible; scroll-behavior: auto; }
    `;
    expect(compare({ "x.css": css }, { "x.css: .listed": true, "x.css: .gone": true })).toEqual({
      unlisted: ["x.css: .new-list", "x.css: .other:is(.a, .b)", "x.css: .nested"],
      stale: ["x.css: .gone"],
    });
  });
});
