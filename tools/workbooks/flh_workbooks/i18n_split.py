"""Split the web message catalogs by namespace (R6-WB-031..033; design: docs/plans/R6-WB-I18N-SPLIT.md).

    python3 -B -m flh_workbooks.i18n_split split  --i18n WEB/src/i18n --out DIR   (a new tree in DIR)
    python3 -B -m flh_workbooks.i18n_split split  --i18n WEB/src/i18n --in-place  (integration step)
    python3 -B -m flh_workbooks.i18n_split verify --original DIR --split DIR
    python3 -B -m flh_workbooks.i18n_split parity --i18n DIR

`web/src/i18n/en.ts` and `zh-CN.ts` are one object each (3,000+ keys, every lane appends to them).
`split` writes one module per namespace (the key up to its first dot) and per language:

    en/<ns>.ts      export const messages = { "<ns>.…": "…", … } satisfies Record<string, string>;
    zh-CN/<ns>.ts   import type { messages as en } from "../en/<ns>";
                    export const messages: Record<keyof typeof en, string> = { … };

and replaces the two entry files by aggregators that keep the exported names (`en`, `MessageKey`,
`zhCN`), so no importer changes. Within a namespace, entries keep their order, exact source text and
the comment lines written above them. The zh-CN type makes each namespace's key set exactly the
English one (the typecheck fails otherwise), and the generated `catalogKeys.test.ts` checks the
same at test time.

`verify` proves a split tree equals the monoliths it came from: the same keys, every value's
source text byte for byte, each key in its namespace's file, en and zh-CN with the same keys per
namespace, and each entry file importing each namespace exactly once. `parity` checks a split tree
alone. Standard library only; nothing outside the given directories is read or written.
"""

import argparse
import json
import re
import sys
from pathlib import Path

LOCALES = ("en", "zh-CN")
ENTRY_NAMES = {"en": "en", "zh-CN": "zhCN"}
IDENT = re.compile(r"^[A-Za-z][A-Za-z0-9]*$")


class CatalogError(ValueError):
    pass


def parse_object(source, start):
    """Parse the `{ "k": "v", … }` object whose `{` is at `start`.

    Returns (entries, end): entries are (comments, key, raw_key, raw_value) with comments the `//`
    lines directly above the entry (stripped of indentation); end is the index of the closing `}`.
    Strings must be double-quoted, JSON-compatible and on one line (the catalogs' format)."""
    if source[start] != "{":
        raise CatalogError(f"expected '{{' at {start}")
    pos = start + 1
    entries, pending, seen = [], [], set()

    def fail(what):
        raise CatalogError(f"catalog not understood at offset {pos}: {what} near {source[pos:pos + 40]!r}")

    def skip():
        nonlocal pos
        while True:
            while pos < len(source) and source[pos].isspace():
                pos += 1
            if source.startswith("//", pos):
                end = source.find("\n", pos)
                end = len(source) if end < 0 else end
                pending.append(source[pos:end].rstrip())
                pos = end + 1
            else:
                return

    def string():
        nonlocal pos
        if pos >= len(source) or source[pos] != '"':
            fail("expected a double-quoted string")
        frm = pos
        pos += 1
        while pos < len(source) and source[pos] != '"':
            if source[pos] == "\n":
                fail("line break inside a string")
            pos += 2 if source[pos] == "\\" else 1
        if pos >= len(source):
            fail("unterminated string")
        pos += 1
        return source[frm:pos]

    while True:
        skip()
        if pos < len(source) and source[pos] == "}":
            if pending:
                fail("comment after the last entry")
            return entries, pos
        raw_key = string()
        skip()
        if source[pos] != ":":
            fail("expected ':'")
        pos += 1
        skip()
        raw_value = string()
        skip()
        if source[pos] == ",":
            pos += 1
        elif source[pos] != "}":
            fail("expected ',' or '}'")
        try:
            key, value = json.loads(raw_key), json.loads(raw_value)
        except ValueError:
            fail("a string that is not JSON-compatible")
        if not isinstance(key, str) or not isinstance(value, str):
            fail("key and value must be strings")
        if "." not in key:
            fail(f"key {key!r} has no namespace")
        if key in seen:
            fail(f"duplicate key {key!r}")
        seen.add(key)
        entries.append((tuple(pending), key, raw_key, raw_value))
        pending = []


def parse_monolith(text, locale):
    """(header, entries) of a monolithic catalog file."""
    name = ENTRY_NAMES[locale]
    m = re.search(r"^export const " + re.escape(name) + r"\b[^=]*= \{", text, re.M)
    if not m:
        raise CatalogError(f"no `export const {name} … = {{` object")
    entries, end = parse_object(text, m.end() - 1)
    return text[: m.start()], entries, text[end:]


def namespace(key):
    return key.split(".", 1)[0]


def group(entries):
    """Namespaces in order of first appearance, each with its entries in order."""
    out = {}
    for e in entries:
        ns = namespace(e[1])
        if not IDENT.match(ns):
            raise CatalogError(f"namespace {ns!r} is not a plain identifier")
        out.setdefault(ns, []).append(e)
    return out


def render_entries(entries):
    lines = []
    for comments, _key, raw_key, raw_value in entries:
        lines += [f"  {c}" for c in comments]
        lines.append(f"  {raw_key}: {raw_value},")
    return "\n".join(lines)


def ns_file(locale, ns, entries):
    head = (f"// Namespace \"{ns}\" ({locale}): every key starts with \"{ns}.\". Split from the single catalog by\n"
            f"// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.\n")
    if locale == "en":
        return head + "export const messages = {\n" + render_entries(entries) + "\n} satisfies Record<string, string>;\n"
    return (head + f'import type {{ messages as en }} from "../en/{ns}";\n\n'
            "export const messages: Record<keyof typeof en, string> = {\n" + render_entries(entries) + "\n};\n")


def entry_file(locale, header, namespaces):
    imports = "".join(f'import {{ messages as ns_{ns} }} from "./{locale}/{ns}";\n' for ns in namespaces)
    spreads = "".join(f"  ...ns_{ns},\n" for ns in namespaces)
    note = ("// The messages live in one module per namespace under ./" + locale + "/ (R6-WB-032); this file only\n"
            "// gathers them. A public-demo build keeps only the demo's namespaces (src/demo/catalogScope.ts).\n")
    if locale == "en":
        body = "export const en = {\n" + spreads + "} satisfies Record<string, string>;\n\nexport type MessageKey = keyof typeof en;\n"
    else:
        body = "export const zhCN: Record<MessageKey, string> = {\n" + spreads + "};\n"
    return header.rstrip("\n") + "\n" + note + imports + "\n" + body


CATALOG_KEYS_TEST = '''// Generated with the catalog split (R6-WB-032/033). The catalogs are one module per namespace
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
    .split("\\n")
    .map((line) => /^\\s*"([^"]+)":/.exec(line)?.[1])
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
'''


def split(i18n_dir, out_dir):
    """Write the split tree for the monoliths in i18n_dir into out_dir (which may be i18n_dir)."""
    i18n_dir, out_dir = Path(i18n_dir), Path(out_dir)
    parsed = {}
    for loc in LOCALES:
        text = (i18n_dir / f"{loc}.ts").read_text(encoding="utf-8")
        header, entries, _trailer = parse_monolith(text, loc)
        parsed[loc] = (header, group(entries))
    en_ns, zh_ns = parsed["en"][1], parsed["zh-CN"][1]
    for ns in en_ns.keys() | zh_ns.keys():
        a = {e[1] for e in en_ns.get(ns, [])}
        b = {e[1] for e in zh_ns.get(ns, [])}
        if a != b:
            raise CatalogError(f"namespace {ns}: en and zh-CN keys differ (only en: {sorted(a - b)[:5]}, only zh-CN: {sorted(b - a)[:5]})")
    order = list(en_ns)
    written = []
    for loc in LOCALES:
        header, groups = parsed[loc]
        d = out_dir / loc
        d.mkdir(parents=True, exist_ok=True)
        stale = {p.name for p in d.glob("*.ts")} - {f"{ns}.ts" for ns in order}
        if stale:
            raise CatalogError(f"{d} holds files that are not namespaces of this catalog: {sorted(stale)}")
        for ns in order:
            (d / f"{ns}.ts").write_text(ns_file(loc, ns, groups[ns]), encoding="utf-8")
            written.append(d / f"{ns}.ts")
        (out_dir / f"{loc}.ts").write_text(entry_file(loc, header, order), encoding="utf-8")
        written.append(out_dir / f"{loc}.ts")
    (out_dir / "catalogKeys.test.ts").write_text(CATALOG_KEYS_TEST, encoding="utf-8")
    written.append(out_dir / "catalogKeys.test.ts")
    return order, written


def load_split(split_dir, locale):
    """{key: (namespace_file, raw_value)} of a split tree, and the entry file's imported namespaces."""
    split_dir = Path(split_dir)
    out = {}
    for f in sorted((split_dir / locale).glob("*.ts")):
        text = f.read_text(encoding="utf-8")
        m = re.search(r"^export const messages\b[^=]*= \{", text, re.M)
        if not m:
            raise CatalogError(f"{f}: no `export const messages … = {{` object")
        entries, _ = parse_object(text, m.end() - 1)
        for _c, key, _rk, raw in entries:
            if key in out:
                raise CatalogError(f"{key} is written in {out[key][0]} and {f.name}")
            out[key] = (f.name, raw)
    entry = (split_dir / f"{locale}.ts").read_text(encoding="utf-8")
    imported = re.findall(r'^import \{ messages as ns_(\w+) \} from "\./' + re.escape(locale) + r'/(\w+)";$', entry, re.M)
    spread = re.findall(r"^  \.\.\.ns_(\w+),$", entry, re.M)
    return out, imported, spread


def parity(split_dir):
    problems = []
    maps = {}
    for loc in LOCALES:
        mapping, imported, spread = load_split(split_dir, loc)
        maps[loc] = mapping
        files = sorted({f[: -len(".ts")] for f, _ in mapping.values()})
        names = [a for a, _b in imported]
        if any(a != b for a, b in imported):
            problems.append(f"{loc}.ts: an import alias does not match its file")
        if sorted(names) != files or len(set(names)) != len(names):
            problems.append(f"{loc}.ts imports {len(names)} namespaces; {len(files)} files exist")
        if names != spread:
            problems.append(f"{loc}.ts: imports and spreads differ")
        for key, (f, _raw) in mapping.items():
            if f != namespace(key) + ".ts":
                problems.append(f"{loc}/{f}: {key} belongs in {namespace(key)}.ts")
    for ns in sorted({namespace(k) for k in maps["en"]} | {namespace(k) for k in maps["zh-CN"]}):
        a = {k for k in maps["en"] if namespace(k) == ns}
        b = {k for k in maps["zh-CN"] if namespace(k) == ns}
        if a != b:
            problems.append(f"namespace {ns}: en and zh-CN keys differ")
    return problems, maps


def verify(original_dir, split_dir):
    """Problems (empty when the split equals the monoliths)."""
    problems, maps = parity(split_dir)
    for loc in LOCALES:
        _h, entries, _t = parse_monolith((Path(original_dir) / f"{loc}.ts").read_text(encoding="utf-8"), loc)
        orig = {k: raw for _c, k, _rk, raw in entries}
        got = {k: raw for k, (_f, raw) in maps[loc].items()}
        if orig.keys() != got.keys():
            problems.append(f"{loc}: keys differ (missing {sorted(orig.keys() - got.keys())[:5]}, extra {sorted(got.keys() - orig.keys())[:5]})")
        changed = [k for k in orig.keys() & got.keys() if orig[k] != got[k]]
        if changed:
            problems.append(f"{loc}: {len(changed)} values differ, e.g. {sorted(changed)[:5]}")
    return problems


def main(argv=None):
    p = argparse.ArgumentParser(prog="python3 -m flh_workbooks.i18n_split", description=__doc__.splitlines()[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("split")
    s.add_argument("--i18n", required=True)
    g = s.add_mutually_exclusive_group(required=True)
    g.add_argument("--out")
    g.add_argument("--in-place", action="store_true")
    v = sub.add_parser("verify")
    v.add_argument("--original", required=True)
    v.add_argument("--split", required=True)
    q = sub.add_parser("parity")
    q.add_argument("--i18n", required=True)
    a = p.parse_args(argv)
    try:
        if a.cmd == "split":
            out = a.i18n if a.in_place else a.out
            if not a.in_place and Path(out).exists() and any(Path(out).iterdir()):
                print(f"refused: {out} is not empty", file=sys.stderr)
                return 2
            order, written = split(a.i18n, out)
            print(f"split {len(order)} namespaces into {out}: {len(written)} files")
            return 0
        if a.cmd == "verify":
            problems = verify(a.original, a.split)
        else:
            problems, maps = parity(a.i18n)
            print(f"{len(maps['en'])} keys in {len({namespace(k) for k in maps['en']})} namespaces")
    except (CatalogError, OSError) as e:
        print(f"i18n_split: {e}", file=sys.stderr)
        return 2
    for pr in problems:
        print("PROBLEM", pr)
    print("OK" if not problems else f"{len(problems)} problem(s)")
    return 0 if not problems else 1


if __name__ == "__main__":
    sys.exit(main())
