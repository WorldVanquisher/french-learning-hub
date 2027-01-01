import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_MESSAGE_NAMESPACES } from "./catalogScope";
import { zhCN } from "../i18n/zh-CN";

// The real public demo build (VITE_FLH_PUBLIC_DEMO=1), checked on its output
// rather than on the sources. CatalogScope.test.ts proves what pruneCatalog
// keeps; this file proves that vite.config.ts applies it to the bundle that
// ships, and what else the shipped files must and must not carry:
//  - R6-DEM-007: no message of a private namespace, in either language, and
//    the two catalogs keep the same demo keys (language parity);
//  - R6-DEM-027: index.html names the build (<meta name="flh-build">) and the
//    API base, and an invalid build identity stops the build;
//  - R6-DEM-034: no private workspace shell rule or attribute (data-shell)
//    reaches the demo's code or styles;
//  - RST-003: no rule of the opt-in Endfield theme (data-theme="endfield"),
//    which only the workbench sets, is in the demo's styles.
// One build serves every check. It runs `vite build` in a child Node process
// (esbuild refuses jsdom's globals) into a temporary directory removed after.

const web = process.cwd();
const BUILD_ID = "r6-dem-test.1+demo";
const VITE = resolve(web, "node_modules/vite/bin/vite.js");

// The catalog's keys, read from the sources: the entry plus, since the split by
// namespace (R6-WB-032), every module in <locale>/. Finding none is an error, so a
// layout this reader does not know never turns into an empty check.
function catalogKeys(locale: string): string[] {
  const dir = resolve(web, "src/i18n", locale);
  const paths = [resolve(web, "src/i18n", `${locale}.ts`), ...(existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".ts")).sort().map((f) => join(dir, f)) : [])];
  const keys = paths.flatMap((p) => [...readFileSync(p, "utf8").matchAll(/^\s*"([^"]+)":/gm)].map((m) => m[1]));
  if (keys.length === 0) throw new Error(`no message keys found for ${locale}`);
  return keys;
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
const jsFiles = new Map<string, string>(); // path under the build directory → text
let css = "";
let html = "";

beforeAll(() => {
  const b = demoBuild(BUILD_ID);
  expect(b.status, b.output.slice(-2000)).toBe(0);
  for (const f of files(b.dir)) {
    const text = f.endsWith(".js") || f.endsWith(".css") || f.endsWith(".html") ? readFileSync(f, "utf8") : "";
    if (f.endsWith(".js")) {
      js += `\n/* ${f.slice(b.dir.length + 1)} */\n${text}`;
      jsFiles.set(f.slice(b.dir.length + 1), text);
    }
    else if (f.endsWith(".css")) css += text;
    else if (f.endsWith("index.html")) html = text;
  }
}, 300_000);

afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

describe("the public demo build's output", () => {
  const en = catalogKeys("en");
  const zh = catalogKeys("zh-CN");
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

  it("loads the Chinese catalog on demand: none of it in the entry script, all of the demo's in one chunk (R6-I18N-006)", () => {
    const entryName = /<script type="module"[^>]*src="\/?(assets\/[^"]+\.js)"/.exec(html)?.[1];
    expect(entryName).toBeDefined();
    const entry = jsFiles.get(entryName!)!;
    const zhChunks = [...jsFiles.keys()].filter((f) => /^assets\/zh-CN-[\w-]+\.js$/.test(f));
    expect(zhChunks).toHaveLength(1);
    const chunk = jsFiles.get(zhChunks[0])!;
    // The chunk holds every demo key once, with its Chinese text; the entry
    // holds the English catalog and no Chinese message (a code reference such
    // as `t ? "a.b" : "a.c"` also reads `"a.b":`, so the entry is checked by
    // text: every Chinese message of five or more characters is absent).
    const count = (text: string, k: string) => text.split(`"${k}":`).length - 1;
    expect(kept.filter((k) => count(chunk, k) !== 1)).toEqual([]);
    expect(kept.filter((k) => count(entry, k) < 1)).toEqual([]);
    const zhText = kept.map((k) => (zhCN as Record<string, string>)[k]).filter((v) => /[\u4e00-\u9fff]/.test(v) && [...v].length >= 5);
    expect(zhText.length).toBeGreaterThan(100);
    expect(zhText.filter((v) => !chunk.includes(JSON.stringify(v).slice(1, -1)) && !chunk.includes(v))).toEqual([]);
    expect(zhText.filter((v) => entry.includes(v) || entry.includes(JSON.stringify(v).slice(1, -1)))).toEqual([]);
    const chunkKeys = [...chunk.matchAll(/"([a-z][A-Za-z0-9]*\.[A-Za-z0-9_.-]+)":/g)].map((m) => m[1]);
    expect([...chunkKeys].sort()).toEqual([...kept].sort());
    // Requested only by a dynamic import, never preloaded or statically imported.
    expect(entry).toContain(zhChunks[0].slice("assets/".length));
    expect(entry).not.toMatch(/(?:^|[;\n])\s*import\s*[^(]*from\s*["'][^"']*zh-CN-/);
    expect(html).not.toContain("zh-CN-");
  });

  it("names the build and the API base in index.html (R6-DEM-027)", () => {
    expect(html).toContain(`<meta name="flh-build" content="${BUILD_ID}">`);
    expect(html).toContain('<meta name="flh-api-base" content="/api">');
    expect(html.match(/name="flh-build"/g)).toHaveLength(1);
  });

  it("contains none of the private workspace shell (R6-DEM-034)", () => {
    expect(css).not.toMatch(/data-shell/);
    expect(js).not.toMatch(/data-shell|dataset\.shell/);
    // The workspace stylesheets' own class names stay out too (RST-004 split them
    // into the shared look and the workbench-only rules; both stay out for now).
    const wsClasses = ["src/workspace-tokens.css", "src/workspace.css"].flatMap((f) =>
      [...readFileSync(resolve(web, f), "utf8").matchAll(/\.(ws-[a-z0-9-]+)/g)].map((m) => m[1]),
    );
    expect(wsClasses.length).toBeGreaterThan(5);
    expect([...new Set(wsClasses)].filter((c) => css.includes(`.${c}`))).toEqual([]);
  });

  it("contains none of the workbench's local read-aloud or dictation (FLH-157)", () => {
    // The check can see the code where it is (the source files).
    const source = ["src/speech/frenchVoice.ts", "src/pages/Dictation.tsx", "src/pages/dictation/diagnose.ts"]
      .map((f) => readFileSync(resolve(web, f), "utf8"))
      .join("\n");
    expect(source).toMatch(/speechSynthesis/);
    expect(source).toMatch(/compareDictation/);
    expect(js).not.toMatch(/speechSynthesis|SpeechSynthesisUtterance|localService|dictation/i);
    expect(css).not.toMatch(/dictation/);
  });

  it("contains none of the workbench's French accent bar", () => {
    const source = ["src/components/AccentBar.tsx", "src/i18n/en/accents.ts", "src/components/AccentBar.css"].map((f) => readFileSync(resolve(web, f), "utf8")).join("\n");
    expect(source).toMatch(/accents\./);
    expect(source).toMatch(/\.accent-bar/);
    expect(js).not.toMatch(/accents\.|accent-bar|French characters|法语字符/);
    expect(css).not.toMatch(/accent-bar/);
    expect(DEMO_MESSAGE_NAMESPACES).not.toContain("accents");
  });

  it("contains none of the workbench's earlier-question lookup (FLH-158)", () => {
    const source = ["src/api/client.ts", "src/components/PriorQuestions.tsx"].map((f) => readFileSync(resolve(web, f), "utf8")).join("\n");
    expect(source).toMatch(/\/prior-questions/);
    expect(source).toMatch(/intake\.prior\./);
    expect(js).not.toMatch(/prior-questions|prior_questions|intake\.prior|Have I asked this before|这个我问过吗/);
    expect(css).not.toMatch(/prior-question/);
  });

  it("contains none of Reading's asked-structure marks (F38A)", () => {
    const source = ["src/api/client.ts", "src/pages/reading/AskedMarks.tsx"].map((f) => readFileSync(resolve(web, f), "utf8")).join("\n");
    expect(source).toMatch(/\/asked-marks/);
    expect(source).toMatch(/reading\.asked\./);
    expect(js).not.toMatch(/asked-marks|reading_asked_marks|reading\.asked\.|Mark the structures I asked about|标出我问过的结构/);
  });

  // A waiting button keeps focus, so it says aria-disabled rather than
  // disabled. styles.css ships to the demo, where that attribute on a practice
  // choice means "answered" and must keep the choice's own look.
  it("styles an aria-disabled button as disabled, but not the demo's answered choices", () => {
    // Minified CSS may drop the quotes: [aria-disabled=true].
    const waiting = 'button\\[aria-disabled=(["\']?)true\\1\\]:not\\(\\.demo-practice-choice\\)';
    const rule = new RegExp(`${waiting},${waiting.replace("\\1", "\\2")}:hover:not\\(:disabled\\)\\{([^}]*)\\}`).exec(css)?.[3];
    expect(rule).toBeDefined();
    expect(rule).toMatch(/background:#f2f4f7/);
    expect(rule).toMatch(/border:1px dashed/);
    expect(rule).toMatch(/cursor:not-allowed/);
    // No rule for the bare attribute reaches the demo's choices.
    expect(css.match(/button(\.[a-z-]+)?\[aria-disabled=["']?true["']?\](?!:not\(\.demo-practice-choice\))/g)).toBeNull();
    // The check can see the demo's use of the attribute where it is.
    expect(readFileSync(resolve(web, "src/demo/CompareScreen.tsx"), "utf8")).toMatch(/demo-practice-choice[\s\S]{0,300}aria-disabled/);
  });

  // The Endfield rules are not in the demo, so they are read from the source.
  it("gives an aria-disabled button the disabled look in the Endfield theme too", () => {
    const theme = readFileSync(resolve(web, "src/theme-endfield.css"), "utf8");
    const at = theme.indexOf(':root[data-theme="endfield"] button:disabled,');
    expect(at).toBeGreaterThan(0);
    const block = theme.slice(at, theme.indexOf("}", at));
    expect(block).toContain(':root[data-theme="endfield"] button[aria-disabled="true"],');
    expect(block).toContain(':root[data-theme="endfield"] button[aria-disabled="true"]:hover:not(:disabled)');
    expect(block).toMatch(/cursor: not-allowed/);
    // After every plain and hover rule it has to win a tie against.
    expect(at).toBeGreaterThan(theme.indexOf(':root[data-theme="endfield"] button.ghost:hover'));
  });

  it("carries no rule of the workbench's Endfield theme (RST-003)", () => {
    // Minified CSS may drop the quotes: [data-theme=endfield].
    const endfield = /\[data-theme=(["']?)endfield\1\]/;
    // The pattern finds the theme's selector where it is (the source file).
    expect(readFileSync(resolve(web, "src/theme-endfield.css"), "utf8")).toMatch(endfield);
    // A rule for the standard look may exclude the theme (styles.css:
    // `:root:not([data-theme="endfield"]) nav.view-tabs …`): it applies in the
    // demo and is not a theme rule. Every other mention of the theme is one.
    const required = css.replace(/:not\(\[data-theme=(["']?)endfield\1\]\)/g, "");
    expect(required).not.toMatch(endfield);
    expect(required).not.toMatch(/endfield/i);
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
