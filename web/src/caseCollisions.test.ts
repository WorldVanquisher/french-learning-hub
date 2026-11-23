import { readdirSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// R6-DEM-002: the web suite's own guard against file names that differ only by
// letter case. On a case-insensitive file system (Windows, default macOS)
// `import "./RecordStage"` can resolve to `recordStage.ts`, so such a pair
// breaks typecheck, build and tests there while Linux stays green. The rule is
// the CI checker's (scripts/ci/case_collisions.py, R6-REL-011), so a developer
// running only `npm test` sees the same failure:
//  - JS/TS modules are compared without their extension; the same spelling
//    with two extensions (workspace.css + workspace.tsx) is not a collision;
//  - any other two files collide when their full paths differ only by case.
// No allowlist: R6-DEM-001 renamed the last two pairs.

const MODULE_EXT = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"]);
const SKIP_DIRS = new Set(["node_modules", "dist", ".git", "__pycache__"]);

function stem(path: string): string {
  const ext = extname(path); // "" for ".nvmrc", like Python's splitext
  return ext ? path.slice(0, -ext.length) : path;
}

function spelling(path: string): string {
  return MODULE_EXT.has(extname(path).toLowerCase()) ? stem(path) : path;
}

function caseGroups(paths: string[]): Record<string, string[]> {
  const by = new Map<string, Set<string>>();
  for (const p of paths) {
    const k = spelling(p).toLowerCase();
    if (!by.has(k)) by.set(k, new Set());
    by.get(k)!.add(p);
  }
  const out: Record<string, string[]> = {};
  for (const [k, v] of [...by.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (new Set([...v].map(spelling)).size > 1) out[k] = [...v].sort();
  }
  return out;
}

function walk(root: string, dir = root, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(root, join(dir, e.name), out);
    } else {
      out.push(relative(root, join(dir, e.name)).split("\\").join("/"));
    }
  }
  return out;
}

describe("case-only file names (R6-DEM-002)", () => {
  it("groups modules by their extension-less spelling, like scripts/ci/case_collisions.py", () => {
    expect(caseGroups(["x/RecordStage.tsx", "x/recordStage.ts", "x/other.ts"])).toEqual({
      "x/recordstage": ["x/RecordStage.tsx", "x/recordStage.ts"],
    });
    expect(caseGroups(["p/TutorSessions.tsx", "p/tutorSessions.ts"])).toEqual({
      "p/tutorsessions": ["p/TutorSessions.tsx", "p/tutorSessions.ts"],
    });
    // The same spelling with two extensions is not a collision.
    expect(caseGroups(["src/workspace.css", "src/workspace.tsx"])).toEqual({});
    // A module and its renamed data file no longer collide.
    expect(caseGroups(["x/RecordStage.tsx", "x/recordStageModel.ts"])).toEqual({});
    // Non-module files collide on their full path only.
    expect(caseGroups(["a/README.md", "a/readme.md"])).toEqual({ "a/readme.md": ["a/README.md", "a/readme.md"] });
    expect(caseGroups(["a/REPORT.md", "a/report.json"])).toEqual({});
    // A folder's spelling is part of the path.
    expect(caseGroups(["Demo/a.ts", "demo/b.ts", "demo/A.ts"])).toEqual({ "demo/a": ["Demo/a.ts", "demo/A.ts"] });
  });

  it("finds no case-only pair in the web tree (src, public, config files)", () => {
    const web = resolve(process.cwd());
    const paths = walk(web);
    expect(paths.some((p) => p.startsWith("src/"))).toBe(true);
    expect(caseGroups(paths)).toEqual({});
  });
});
