import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The real workbench build (no VITE_FLH_PUBLIC_DEMO), checked on its output:
// what a first open on a phone downloads before the first screen can run.
//  - Every section App.tsx defers (deferredSection) is its own file, not part of
//    the entry script.
//  - The public demo (PublicDemoApp, which main.tsx imports but never renders in
//    a workbench build) is not in the entry script (vite.config.ts workbenchScope).
//  - There is one stylesheet, linked by index.html, and no section file carries
//    styles of its own: a section arriving later never reorders the cascade.
// It runs `vite build` in a child Node process (as DemoBuild.test.ts does) into
// a temporary directory removed after.

const web = process.cwd();
const VITE = resolve(web, "node_modules/vite/bin/vite.js");

type ManifestChunk = { file: string; isEntry?: boolean; isDynamicEntry?: boolean; imports?: string[]; dynamicImports?: string[]; css?: string[] };

let dir = "";
let manifest: Record<string, ManifestChunk> = {};
let html = "";
let entryJs = "";
let assets: string[] = [];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "flh-workbench-build-"));
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "production" };
  delete env.VITE_FLH_PUBLIC_DEMO;
  delete env.VITEST;
  delete env.VITEST_MODE;
  delete env.VITEST_POOL_ID;
  delete env.VITEST_WORKER_ID;
  const r = spawnSync(process.execPath, [VITE, "build", "--outDir", dir, "--emptyOutDir", "--manifest", "--logLevel", "warn"], {
    cwd: web,
    env,
    encoding: "utf8",
    timeout: 240_000,
  });
  expect(r.status, `${r.stdout ?? ""}${r.stderr ?? ""}`.slice(-2000)).toBe(0);
  manifest = JSON.parse(readFileSync(join(dir, ".vite", "manifest.json"), "utf8"));
  html = readFileSync(join(dir, "index.html"), "utf8");
  entryJs = readFileSync(join(dir, manifest["index.html"].file), "utf8");
  assets = readdirSync(join(dir, "assets"));
}, 240_000);

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

// The sections App.tsx defers, read from its source, so a new one is covered.
function deferredPages(): string[] {
  const app = readFileSync(resolve(web, "src/App.tsx"), "utf8");
  const pages = [...app.matchAll(/deferredSection\(\(\) => import\("\.\/(pages\/[A-Za-z]+)"\)/g)].map((m) => `src/${m[1]}.tsx`);
  if (pages.length === 0) throw new Error("no deferred sections found in App.tsx");
  return pages;
}

// Every chunk the entry loads statically, the entry included.
function staticClosure(key: string, seen = new Set<string>()): Set<string> {
  if (seen.has(key)) return seen;
  seen.add(key);
  for (const dep of manifest[key]?.imports ?? []) staticClosure(dep, seen);
  return seen;
}

describe("workbench build: the first open", () => {
  it("keeps every deferred section out of the entry script", () => {
    const pages = deferredPages();
    expect(pages.length).toBeGreaterThanOrEqual(10);
    const initial = staticClosure("index.html");
    for (const page of pages) {
      // A module is in exactly one chunk: its own key means its own file.
      expect(manifest[page], `${page} has no file of its own`).toBeDefined();
      expect(manifest[page].isDynamicEntry, page).toBe(true);
      expect(initial.has(page), `${page} is loaded with the entry script`).toBe(false);
    }
  });

  it("leaves the public demo out of the workbench's entry script", () => {
    expect(manifest["src/PublicDemoApp.tsx"]).toBeUndefined();
    // Class names only the demo's own components use.
    for (const demoOnly of ["demo-walk-start", "demo-example-open", "demo-no-match-help"]) {
      expect(entryJs.includes(demoOnly), demoOnly).toBe(false);
    }
  });

  it("ships one stylesheet, linked by index.html, and no section styles of its own", () => {
    const css = assets.filter((f) => f.endsWith(".css"));
    expect(css).toHaveLength(1);
    expect(html).toContain(`href="/assets/${css[0]}"`);
    for (const [key, chunk] of Object.entries(manifest)) {
      if (key === "index.html") continue;
      expect(chunk.css ?? [], key).toEqual([]);
    }
    const sheet = readFileSync(join(dir, "assets", css[0]), "utf8");
    // The demo's stylesheet (every rule scoped to .demo-app) is not in it.
    expect(sheet).not.toContain(".demo-app");
    // The deferred sections' styles keep their place in the cascade: first, in
    // the order App.tsx imports them, before the workbench's own styles.css.
    const at = ["accent-bar", "dictation-body", "word-lookup-panel"].map((c) => sheet.indexOf(`.${c}`));
    expect(at[0], sheet.slice(0, 200)).toBe(0);
    expect(at[1]).toBeGreaterThan(at[0]);
    expect(at[2]).toBeGreaterThan(at[1]);
    expect(sheet.indexOf(":root{")).toBeGreaterThan(at[2]);
  });
});
