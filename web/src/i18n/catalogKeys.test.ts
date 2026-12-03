// Generated with the catalog split (R6-WB-032/033). The catalogs are one module per namespace
// and language (./en/<ns>.ts, ./zh-CN/<ns>.ts). A duplicate key in an object literal silently
// replaces the earlier message, and a key in the wrong file would escape the demo's namespace
// pruning, so read the sources and check: every key written once, in its namespace's file, and
// the same keys per namespace in both languages.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// A plain path: vite rewrites `new URL(`./${x}/`, import.meta.url)` into a glob lookup.
const here = dirname(fileURLToPath(import.meta.url));
const dir = (locale: string) => join(here, locale);
const files = (locale: string) => readdirSync(dir(locale)).filter((f) => f.endsWith(".ts")).sort();
const keys = (locale: string, file: string) =>
  readFileSync(join(dir(locale), file), "utf8")
    .split("\n")
    .map((line) => /^\s*"([^"]+)":/.exec(line)?.[1])
    .filter((k): k is string => k !== undefined);

describe("message catalogs", () => {
  for (const locale of ["en", "zh-CN"])
    it(`${locale} writes every key once, each in its namespace's file`, () => {
      const seen = new Set<string>();
      const twice: string[] = [];
      const misplaced: string[] = [];
      for (const file of files(locale))
        for (const k of keys(locale, file)) {
          if (seen.has(k)) twice.push(k);
          seen.add(k);
          if (`${k.slice(0, k.indexOf("."))}.ts` !== file) misplaced.push(`${file}: ${k}`);
        }
      expect(twice).toEqual([]);
      expect(misplaced).toEqual([]);
      expect(seen.size).toBeGreaterThan(1000);
    });

  it("has the same namespaces and, per namespace, the same keys in en and zh-CN", () => {
    expect(files("zh-CN")).toEqual(files("en"));
    for (const file of files("en")) expect([...keys("zh-CN", file)].sort(), file).toEqual([...keys("en", file)].sort());
  });
});
