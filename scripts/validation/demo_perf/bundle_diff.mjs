// Where did the public demo's entry script grow? (R6-DEM-013)
//
//   node bundle_diff.mjs OLD.js OLD.js.map NEW.js NEW.js.map OUT_PREFIX
//
// Attributes every byte of each built script to its source file through the
// script's source map (VLQ mappings decoded here; no dependency), then compares
// the two builds per source file and per area. Build both with
//   VITE_FLH_PUBLIC_DEMO=1 npx vite build --sourcemap --outDir DIR
// (the sourceMappingURL comment adds about 43 bytes to each script). Writes
// OUT_PREFIX.json (every source) and OUT_PREFIX.md (largest changes and areas).
// gz is the gzip size of each file's share compressed alone: a rough guide only,
// since the whole script compresses better than its parts.
import { readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const [oldJs, oldMap, newJs, newMap, out] = process.argv.slice(2);
if (!out) {
  console.error("usage: node bundle_diff.mjs OLD.js OLD.js.map NEW.js NEW.js.map OUT_PREFIX");
  process.exit(2);
}
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function attribute(jsPath, mapPath) {
  const map = JSON.parse(readFileSync(mapPath, "utf8"));
  const code = readFileSync(jsPath, "utf8");
  const lines = code.split("\n");
  const share = new Map();
  let src = 0;
  map.mappings.split(";").forEach((line, li) => {
    const segs = [];
    let col = 0;
    for (const seg of line.split(",")) {
      if (!seg) continue;
      const vals = [];
      let v = 0, shift = 0;
      for (const ch of seg) {
        const d = B64.indexOf(ch);
        v += (d & 31) << shift;
        if (d & 32) shift += 5;
        else { vals.push(v & 1 ? -(v >>> 1) : v >>> 1); v = 0; shift = 0; }
      }
      col += vals[0];
      if (vals.length > 1) src += vals[1];
      segs.push([col, vals.length > 1 ? src : -1]);
    }
    const text = lines[li] ?? "";
    segs.forEach(([c, s], i) => {
      const end = i + 1 < segs.length ? segs[i + 1][0] : text.length;
      const name = s >= 0 ? map.sources[s] : "(unmapped)";
      share.set(name, (share.get(name) ?? "") + text.slice(c, end));
    });
  });
  const rows = new Map();
  for (const [name, s] of share) {
    const n = name.replace(/^.*node_modules\//, "npm:").replace(/^(\.\.\/)+/, "").replace(/^.*?\/src\//, "src/");
    const x = rows.get(n) ?? { raw: 0, text: "" };
    x.raw += Buffer.byteLength(s);
    x.text += s;
    rows.set(n, x);
  }
  const total = Buffer.byteLength(code);
  return { total, rows: new Map([...rows].map(([n, x]) => [n, { raw: x.raw, gz: gzipSync(x.text).length }])) };
}

const area = (n) =>
  n.startsWith("npm:") ? "npm:" + n.slice(4).split("/")[0]
  : /^src\/i18n\//.test(n) ? "src/i18n (message catalogs)"
  : /^src\/demo\//.test(n) ? "src/demo"
  : /^src\/pages\//.test(n) ? "src/pages"
  : /^src\/components\//.test(n) ? "src/components"
  : n.startsWith("src/") ? "src (other)"
  : n;

const A = attribute(oldJs, oldMap);
const B = attribute(newJs, newMap);
const names = new Set([...A.rows.keys(), ...B.rows.keys()]);
const rows = [...names].map((n) => {
  const a = A.rows.get(n) ?? { raw: 0, gz: 0 };
  const b = B.rows.get(n) ?? { raw: 0, gz: 0 };
  return { source: n, area: area(n), old: a.raw, new: b.raw, delta: b.raw - a.raw, old_gz: a.gz, new_gz: b.gz, status: a.raw === 0 ? "added" : b.raw === 0 ? "removed" : a.raw === b.raw ? "same" : "changed" };
}).sort((x, y) => y.delta - x.delta || x.source.localeCompare(y.source));
const areas = new Map();
for (const r of rows) {
  const x = areas.get(r.area) ?? { old: 0, new: 0, delta: 0, files_added: 0 };
  x.old += r.old; x.new += r.new; x.delta += r.delta; if (r.status === "added") x.files_added += 1;
  areas.set(r.area, x);
}
const areaRows = [...areas].map(([a, x]) => ({ area: a, ...x })).sort((x, y) => y.delta - x.delta);
writeFileSync(`${out}.json`, JSON.stringify({ schema: "flh_demo_bundle_diff_v1", old_total: A.total, new_total: B.total, delta: B.total - A.total, areas: areaRows, sources: rows }, null, 1) + "\n");
const pct = (d) => `${((d / (B.total - A.total)) * 100).toFixed(1)}%`;
const md = [
  `Entry script: ${A.total.toLocaleString("en")} → ${B.total.toLocaleString("en")} bytes (${B.total - A.total >= 0 ? "+" : ""}${(B.total - A.total).toLocaleString("en")}, ${(((B.total - A.total) / A.total) * 100).toFixed(1)}%).`,
  "",
  "| area | old (B) | new (B) | change (B) | share of growth | sources added |",
  "|---|---|---|---|---|---|",
  ...areaRows.filter((r) => r.delta !== 0).map((r) => `| ${r.area} | ${r.old.toLocaleString("en")} | ${r.new.toLocaleString("en")} | ${r.delta >= 0 ? "+" : ""}${r.delta.toLocaleString("en")} | ${pct(r.delta)} | ${r.files_added} |`),
  "",
  "| source | status | old (B) | new (B) | change (B) | new, gzip alone (B) |",
  "|---|---|---|---|---|---|",
  ...rows.filter((r) => r.delta !== 0).slice(0, 25).map((r) => `| ${r.source} | ${r.status} | ${r.old.toLocaleString("en")} | ${r.new.toLocaleString("en")} | ${r.delta >= 0 ? "+" : ""}${r.delta.toLocaleString("en")} | ${r.new_gz.toLocaleString("en")} |`),
];
writeFileSync(`${out}.md`, md.join("\n") + "\n");
console.log(md.join("\n"));
