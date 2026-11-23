import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_MESSAGE_NAMESPACES } from "./catalogScope";

// The real public demo build (VITE_FLH_PUBLIC_DEMO=1), checked on its output
// rather than on the sources. CatalogScope.test.ts proves what pruneCatalog
// keeps; this file proves that vite.config.ts applies it to the bundle that
// ships, and what else the shipped files must and must not carry:
//  - R6-DEM-007: no message of a private namespace, in either language, and
//    the two catalogs keep the same demo keys (language parity);
//  - R6-DEM-027: index.html names the build (<meta name="flh-build">) and the
//    API base, and an invalid build identity stops the build;
//  - R6-DEM-034: no private workspace shell rule or attribute (data-shell)
//    reaches the demo's code or styles.
// One build serves every check. It runs `vite build` in a child Node process
// (esbuild refuses jsdom's globals) into a temporary directory removed after.

const web = process.cwd();
const BUILD_ID = "r6-dem-test.1+demo";
const VITE = resolve(web, "node_modules/vite/bin/vite.js");

function catalogKeys(file: string): string[] {
  return [...readFileSync(resolve(web, file), "utf8").matchAll(/^\s*"([^"]+)":/gm)].map((m) => m[1]);
}
const ns = (k: string) => k.slice(0, k.indexOf("."));

const temps: string[] = [];
function demoBuild(buildId: string): { status: number | null; output: string; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "flh-demo-build-"));
  temps.push(dir);
  const env: NodeJS.ProcessEnv = { ...process.env, VITE_FLH_PUBLIC_DEMO: "1", VITE_FLH_BUILD_ID: buildId, NODE_ENV: "production" };
  delete env.VITEST;
  delete env.VITEST_MODE;
  delete env.VITEST_POOL_ID;
  delete env.VITEST_WORKER_ID;
  const r = spawnSync(process.execPath, [VITE, "build", "--outDir", dir, "--emptyOutDir", "--logLevel", "warn"], {
    cwd: web,
    env,
    encoding: "utf8",
    timeout: 240_000,
  });
  return { status: r.status, output: `${r.stdout ?? ""}${r.stderr ?? ""}`, dir };
}

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
}

let js = "";
let css = "";
let html = "";

beforeAll(() => {
  const b = demoBuild(BUILD_ID);
  expect(b.status, b.output.slice(-2000)).toBe(0);
  for (const f of files(b.dir)) {
    const text = f.endsWith(".js") || f.endsWith(".css") || f.endsWith(".html") ? readFileSync(f, "utf8") : "";
    if (f.endsWith(".js")) js += `\n/* ${f.slice(b.dir.length + 1)} */\n${text}`;
    else if (f.endsWith(".css")) css += text;
    else if (f.endsWith("index.html")) html = text;
  }
}, 300_000);

afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

describe("the public demo build's output", () => {
  const en = catalogKeys("src/i18n/en.ts");
  const zh = catalogKeys("src/i18n/zh-CN.ts");
  const kept = en.filter((k) => DEMO_MESSAGE_NAMESPACES.includes(ns(k)));
  const dropped = en.filter((k) => !DEMO_MESSAGE_NAMESPACES.includes(ns(k)));

  it("was produced (a page, code and styles)", () => {
    expect(html).toMatch(/<div id="root">/);
    expect(js.length).toBeGreaterThan(100_000);
    expect(css.length).toBeGreaterThan(1_000);
  });

  it("carries no message of a private namespace (R6-DEM-007)", () => {
    expect(new Set(en)).toEqual(new Set(zh));
    expect(dropped.length).toBeGreaterThan(kept.length);
    const leaked = dropped.filter((k) => js.includes(`"${k}":`));
    expect(leaked).toEqual([]);
    // The check can see a catalog entry when one is there.
    expect(js).toContain('"demo.title":');
  });

  it("keeps every demo message in both languages (R6-DEM-007 parity)", () => {
    const count = (k: string) => js.split(`"${k}":`).length - 1;
    const missing = kept.filter((k) => count(k) < 2);
    expect(missing).toEqual([]);
    const shipped = new Set([...js.matchAll(/"([a-z][A-Za-z0-9]*\.[A-Za-z0-9_.-]+)":/g)].map((m) => m[1]).filter((k) => en.includes(k)));
    expect([...shipped].sort()).toEqual([...kept].sort());
  });

  it("names the build and the API base in index.html (R6-DEM-027)", () => {
    expect(html).toContain(`<meta name="flh-build" content="${BUILD_ID}">`);
    expect(html).toContain('<meta name="flh-api-base" content="/api">');
    expect(html.match(/name="flh-build"/g)).toHaveLength(1);
  });

  it("contains none of the private workspace shell (R6-DEM-034)", () => {
    expect(css).not.toMatch(/data-shell/);
    expect(js).not.toMatch(/data-shell|dataset\.shell/);
    // The workspace stylesheet's own class names stay out too.
    const wsClasses = [...readFileSync(resolve(web, "src/workspace.css"), "utf8").matchAll(/\.(ws-[a-z0-9-]+)/g)].map((m) => m[1]);
    expect(wsClasses.length).toBeGreaterThan(5);
    expect([...new Set(wsClasses)].filter((c) => css.includes(`.${c}`))).toEqual([]);
  });
});

describe("the build identity", () => {
  it("stops the build when it is not a plain identifier (R6-DEM-027)", () => {
    for (const bad of ['x" onload="1', "a".repeat(81)]) {
      const b = demoBuild(bad);
      expect(b.status).not.toBe(0);
      expect(b.output).toMatch(/VITE_FLH_BUILD_ID must be/);
      expect(files(b.dir)).toEqual([]);
    }
  }, 120_000);
});
