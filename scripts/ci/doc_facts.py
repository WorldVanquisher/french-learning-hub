#!/usr/bin/env python3
"""Facts in the living documents that the code decides: generate them, and fail on drift (standard library).

  python3 -B scripts/ci/doc_facts.py check      # read-only; exit 1 on any finding
  python3 -B scripts/ci/doc_facts.py generate   # rewrite only the managed blocks
  python3 -B scripts/ci/doc_facts.py check --root DIR

A managed block is the text between `<!-- doc-facts:begin NAME -->` and `<!-- doc-facts:end NAME -->`.
`generate` renders it from the sources named in BLOCKS; `check` fails when it differs. The other checks
compare hand-written prose with the code, in both directions: what the code has and a document lacks,
and what a document names (a route, a setting, a default, a count, a "not implemented") that the code
does not bear out. They match names, values, paths, numbers and a few fixed phrasings, not meaning:
a sentence that describes behaviour wrongly still passes. The fixed phrasings include which view
opens by default (also for an empty or unknown address) and "browser writes need JSON" without the
sign-in form exception.

A deliberate difference is declared in the document itself, next to the sentence:

  <!-- doc-facts:allow CHECK "KEY": reason -->

CHECK is one of ALLOWABLE, KEY is the finding's key (shell wildcards allowed). It applies to that
document only; a marker that no longer matches a finding is itself a finding.

Not scanned: the historical records docs/plans, docs/validation, docs/history, docs/blog and docs/releases,
content/workbooks/review, and any `fixtures` directory.

Findings in a file this lane may not edit (AGENTS.md, docs/contracts/) can be listed, with a reason, in
scripts/ci/doc_facts_pending.jsonl (one JSON object per line; blank lines and # lines are skipped). A listed finding is not a failure; a listed entry that no longer
matches any finding is one, so the list cannot outlive the fix.

Exit 0 ok, 1 finding, 2 usage or unreadable source.
"""
import argparse
import collections
import fnmatch
import functools
import glob
import itertools
import json
import os
import posixpath
import re
import sys

sys.dont_write_bytecode = True

REPO = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
PENDING = "scripts/ci/doc_facts_pending.jsonl"
# Only files this checker's owners may not edit directly can carry a pending entry.
PENDING_ALLOWED = ("AGENTS.md", "docs/contracts/")

Finding = collections.namedtuple("Finding", "check file line key message")
# `<!-- doc-facts:allow CHECK "KEY": reason -->`, see the module comment and apply_allows().
ALLOW = re.compile(r'<!--\s*doc-facts:allow\s+([\w-]+)\s+"([^"\n]+)"\s*:?(.*?)-->', re.S)


class SourceError(Exception):
    """A source of truth is missing or unreadable in a way no document edit can fix."""


# --------------------------------------------------------------------------- files

class Tree:
    def __init__(self, root):
        self.root = os.path.realpath(root)

    def path(self, rel):
        return os.path.join(self.root, *rel.split("/"))

    def exists(self, rel):
        return os.path.exists(self.path(rel))

    def read(self, rel, raw=False):
        """The file's text. Allow markers are blanked (line numbers kept) so they are not read as prose."""
        try:
            with open(self.path(rel), encoding="utf-8") as fh:
                text = fh.read()
        except (OSError, UnicodeError) as e:
            raise SourceError(f"cannot read {rel}: {e}")
        if raw or not rel.endswith((".md", ".example")):
            return text
        return ALLOW.sub(lambda m: "\n" * m.group(0).count("\n"), text)

    def glob(self, pattern):
        hits = glob.glob(os.path.join(glob.escape(self.root), *pattern.split("/")), recursive=True)
        return sorted(os.path.relpath(h, self.root).replace(os.sep, "/") for h in hits)

    def living_docs(self):
        found = []
        for pattern in ("README.md", "README.zh-CN.md", "AGENTS.md", "web/README.md", "docs/*.md",
                        "docs/contracts/*.md", "tools/**/*.md", "scripts/**/*.md", "deploy/**/*.md",
                        "examples/**/*.md", "content/workbooks/README.md"):
            found += self.glob(pattern)
        return sorted({f for f in found if not {"fixtures", "node_modules", ".terraform", ".venv", "venv"} & set(f.split("/"))})


def line_of(text, offset):
    return text.count("\n", 0, offset) + 1


@functools.lru_cache(maxsize=None)
def strip_fences(text):
    """The text with fenced code blocks blanked, line numbers preserved."""
    out, fence = [], None
    for line in text.split("\n"):
        m = re.match(r"^\s*(```+|~~~+)", line)
        if fence is None and m:
            fence = m.group(1)
            out.append("")
        elif fence is not None:
            if m and m.group(1).startswith(fence) and line.strip() == m.group(1):
                fence = None
            out.append("")
        else:
            out.append(line)
    return "\n".join(out)


@functools.lru_cache(maxsize=None)
def chunks(text, comment=False):
    """(first line, text) per paragraph, list item or table row; wrapped lines are joined."""
    result, current, start = [], [], 0
    for number, line in enumerate(text.split("\n"), 1):
        if comment:
            line = re.sub(r"^\s*#\s?", "", line)
        stripped = line.strip()
        new = not stripped or re.match(r"^\s*([-*+] |\d+\. |\||#{1,6} )", line)
        if new and current:
            result.append((start, " ".join(current)))
            current = []
        if stripped:
            if not current:
                start = number
            current.append(stripped)
            if stripped.startswith("|"):
                result.append((start, " ".join(current)))
                current = []
    if current:
        result.append((start, " ".join(current)))
    return tuple(result)


# --------------------------------------------------------------------------- sources

# Source tree rows for directories that are not Go packages. A cmd/ or internal/ package needs no
# entry here: its row is the first sentence of its package comment.
EXTRA_TREE_ROWS = (
    ("migrations", "embedded .sql migrations"),
    ("examples/captures", "example learning_capture_v1 documents"),
    ("web", "workbench (React + Vite + TypeScript); its views are listed in section 10.4"),
    ("scripts/demo/flh034", "synthetic Knowledge Library demo (isolated database, local stub extractor)"),
)
NOTE_WIDTH = 100


def package_note(tree, directory):
    """The first sentence of the package comment, shortened for one tree row; "" when there is none."""
    for f in tree.glob(f"{directory}/*.go"):
        if f.endswith("_test.go"):
            continue
        m = re.search(r"((?:^//[^\n]*\n)+)package \w+", tree.read(f), re.M)
        if not m:
            continue
        lines = [line[2:].strip() for line in m.group(1).split("\n") if line and not line.startswith("//go:")]
        paragraph = " ".join(itertools.takewhile(bool, lines))
        note = re.sub(r"^(?:Package|Command) \S+ (?:is |holds |provides |contains )?", "", paragraph)
        note = re.split(r"(?<=\.)\s+(?=[A-Z])", note)[0]
        note = re.sub(r"\s*\([^()]*\)", "", note).rstrip(".")
        if len(note) > NOTE_WIDTH:
            note = note.split(": ")[0]
        if len(note) > NOTE_WIDTH:
            note = note[:NOTE_WIDTH].rsplit(" ", 1)[0].rstrip(",;") + " …"
        if note:
            return note
    return ""


def command_dirs(tree):
    return sorted({posixpath.dirname(f).split("/", 1)[1] for f in tree.glob("cmd/*/*.go") if not f.endswith("_test.go")})


def internal_dirs(tree):
    return sorted({posixpath.dirname(f).split("/", 1)[1] for f in tree.glob("internal/**/*.go")
                   if not f.endswith("_test.go") and "/testdata/" not in f})


def workbench(tree):
    """(views in tab order, group of each view, English tab name of each view, default view)."""
    src = tree.read("web/src/workbenchViews.ts")
    m = re.search(r"export const VIEWS[^=]*=\s*\[(.*?)\]", src, re.S)
    if not m:
        raise SourceError("web/src/workbenchViews.ts: no VIEWS array")
    views = re.findall(r'"([a-z]+)"', m.group(1))
    groups = {}
    for key, members in re.findall(r'\{\s*key:\s*"(\w+)".*?views:\s*\[([^\]]*)\]', src):
        for v in re.findall(r'"([a-z]+)"', members):
            groups[v] = key
    keys = dict(re.findall(r'^\s*(\w+):\s*\{[^}]*tab:\s*"([\w.]+)"', src, re.M))
    names = {}
    for catalog in ("web/src/i18n/en/nav.ts",):
        names.update(re.findall(r'"([\w.]+)":\s*"((?:[^"\\]|\\.)*)"', tree.read(catalog)))
    default = re.search(r'DEFAULT_VIEW[^=]*=\s*"([a-z]+)"', tree.read("web/src/sectionAddress.ts"))
    missing = [v for v in views if v not in groups or keys.get(v) not in names]
    if not views or missing or not default:
        raise SourceError(f"workbench views: no group or tab name for {missing}, or no DEFAULT_VIEW")
    return views, groups, {v: names[keys[v]] for v in views}, default.group(1)


def migrations(tree):
    files = {}
    for f in tree.glob("migrations/*.sql"):
        name = posixpath.basename(f)
        m = re.match(r"^(\d{3})_[a-z0-9_]+\.sql$", name)
        if not m or m.group(1) in files:
            raise SourceError(f"{f}: a migration is NNN_name.sql with a unique number")
        files[m.group(1)] = name
    if not files:
        raise SourceError("migrations/: no .sql files")
    return files


# --------------------------------------------------------------------------- managed blocks

def package_dirs(tree):
    return [f"cmd/{d}" for d in command_dirs(tree)] + [f"internal/{d}" for d in internal_dirs(tree)]


def render_source_tree(tree):
    rows = [(d, package_note(tree, d) or "(no package comment)") for d in package_dirs(tree)]
    rows += [(p, note) for p, note in EXTRA_TREE_ROWS]
    width = max(len(p) for p, _ in rows) + 2
    return "\n".join(["```text"] + [f"{p.ljust(width)}{note}" for p, note in rows] + ["```"])


def render_views(tree):
    views, groups, names, default = workbench(tree)
    out = [f"{len(views)} views in tab order; the default view is `{default}`.", "",
           "| Tab | Address | Navigation group |", "| --- | --- | --- |"]
    out += [f"| {names[v]} | `#/{v}` | {groups[v]} |" for v in views]
    return "\n".join(out)


def routes(tree):
    try:
        found = json.loads(tree.read(ROUTES))["routes"]
        if not found or any(not r["method"] or not r["path"] for r in found):
            raise ValueError("no routes")
    except (ValueError, KeyError, TypeError) as e:
        raise SourceError(f"{ROUTES}: {e}")
    return found


def render_migration_count(tree):
    files = sorted(migrations(tree))
    return f"`migrations/` holds {len(files)} migrations, `{files[0]}`–`{files[-1]}`."


def render_route_count(tree):
    found = routes(tree)
    writes = sum(bool(r.get("write")) for r in found)
    return (f"The server registers {len(found)} routes: {writes} that write and {len(found) - writes} that only read "
            f"([route inventory](validation/R6-ROUTES.json); some are registered only when their feature is configured).")


# block name -> (renderer, documents that must carry it)
BLOCKS = {
    "source-tree": (render_source_tree, ("docs/ARCHITECTURE.md",)),
    "workbench-views": (render_views, ("docs/ARCHITECTURE.md", "web/README.md")),
    "migration-count": (render_migration_count, ("docs/ARCHITECTURE.md",)),
    "route-count": (render_route_count, ("docs/ARCHITECTURE.md",)),
}
BEGIN = re.compile(r"^<!-- doc-facts:begin ([a-z-]+) -->$", re.M)


def marker(kind, name):
    return f"<!-- doc-facts:{kind} {name} -->"


def block_span(text, name):
    """(start, end) of the block body, or None unless there is exactly one well-formed block."""
    b, e = marker("begin", name), marker("end", name)
    if text.count(b) != 1 or text.count(e) != 1 or text.index(b) > text.index(e):
        return None
    return text.index(b) + len(b), text.index(e)


def check_blocks(tree):
    for name, (render, docs) in BLOCKS.items():
        body = "\n" + render(tree) + "\n"
        for doc in docs:
            text = tree.read(doc)
            span = block_span(text, name)
            if span is None:
                yield Finding("blocks", doc, 0, name, f"needs exactly one managed block `{marker('begin', name)}` … end")
            elif text[span[0]:span[1]] != body:
                yield Finding("blocks", doc, line_of(text, span[0]), name,
                              f"managed block {name} differs from its source; run `doc_facts.py generate`")
    for doc in tree.living_docs():
        text = strip_fences(tree.read(doc))
        for m in BEGIN.finditer(text):
            if m.group(1) not in BLOCKS or doc not in BLOCKS[m.group(1)][1]:
                yield Finding("blocks", doc, line_of(text, m.start()), m.group(1),
                              "managed block that doc_facts.py does not generate here")
    for d in package_dirs(tree):
        if not package_note(tree, d):
            yield Finding("blocks", d, 0, d, f"{d} has no package comment; the source tree row is generated from it")
    for path, _ in EXTRA_TREE_ROWS:
        if not tree.exists(path):
            yield Finding("blocks", "scripts/ci/doc_facts.py", 0, path, f"source tree row {path} does not exist")


def generate(tree):
    """Rewrite the managed blocks. Returns (changed files, problems)."""
    changed, problems = [], []
    texts = {}
    for name, (render, docs) in BLOCKS.items():
        body = "\n" + render(tree) + "\n"
        for doc in docs:
            texts.setdefault(doc, tree.read(doc, raw=True))
            span = block_span(texts[doc], name)
            if span is None:
                problems.append(f"{doc}: no single managed block {name}")
                continue
            texts[doc] = texts[doc][:span[0]] + body + texts[doc][span[1]:]
    for doc, text in texts.items():
        if text != tree.read(doc, raw=True):
            with open(tree.path(doc), "w", encoding="utf-8", newline="\n") as fh:
                fh.write(text)
            changed.append(doc)
    return changed, problems


# --------------------------------------------------------------------------- migrations

NUMS = r"`?(0\d\d)`?(?:\s*(?:–|-|to|and|至|、|,)\s*`?(0\d\d)`?)?"
RESERVED = (re.compile(NUMS + r"[^0-9().。;]{0,24}?(?:reserved\b|预留)", re.I),
            re.compile(r"(?:reserved\b|reserves\b|预留)\s*(?:migrations?\s*|迁移\s*)?" + NUMS, re.I))


MIGRATION_TABLE = ("docs/ARCHITECTURE.md", "## 11. Persistence, migrations and recovery")


def check_migration_table(tree):
    """The hand-written migration table has exactly one row per file (its descriptions stay by hand)."""
    doc, heading = MIGRATION_TABLE
    text = tree.read(doc)
    m = re.search(rf"^{re.escape(heading)}$(.*?)(?=^## )", text, re.S | re.M)
    if not m:
        raise SourceError(f"{doc}: no section '{heading}' followed by another section")
    rows = collections.Counter(re.findall(r"^\| `(\d{3}_[a-z0-9_]+)(?:\.sql)?` \|", m.group(1), re.M))
    files = {name[:-len(".sql")] for name in migrations(tree).values()}
    for name in sorted(files ^ set(rows)):
        what = "has no row in the migration table" if name in files else "has a row but no file"
        yield Finding("migration-table", doc, 0, name, f"migration {name} {what}")
    for name, n in sorted(rows.items()):
        if n > 1:
            yield Finding("migration-table", doc, 0, name, f"migration {name} has {n} rows")


def check_reserved_migrations(tree):
    existing = migrations(tree)
    for doc in tree.living_docs():
        for line, text in chunks(strip_fences(tree.read(doc))):
            claimed = set()
            for pattern in RESERVED:
                for m in pattern.finditer(text):
                    first, last = int(m.group(1)), int(m.group(2) or m.group(1))
                    claimed |= {f"{n:03d}" for n in range(first, max(first, last) + 1)}
            used = sorted(claimed & set(existing))
            if used:
                yield Finding("reserved-migration", doc, line, "-".join([used[0], used[-1]]),
                              f"calls migration {', '.join(used)} reserved, but the file(s) exist")


# --------------------------------------------------------------------------- the two READMEs

READMES = ("README.md", "README.zh-CN.md")


def readme_parts(text):
    """The facts both READMEs state, in a form that does not depend on the language."""
    fences = re.findall(r"^```(bash|sh)\n(.*?)^```", text, re.S | re.M)
    commands = [re.sub(r"\s+#.*$", "", line).strip() for _, body in fences for line in body.split("\n")
                if line.strip() and not line.lstrip().startswith("#")]
    settings = []
    for row in re.findall(r"^\|\s*`([A-Z][A-Z0-9_]+)`\s*\|([^|]*)\|(.*)\|\s*$", text, re.M):
        # Variable, the values its default cell quotes, the values its meaning cell quotes.
        settings.append((row[0], tuple(re.findall(r"`([^`]+)`", row[1])), tuple(sorted(set(re.findall(r"`([^`]+)`", row[2]))))))
    layout = []
    for body in re.findall(r"^```text\n(.*?)^```", text, re.S | re.M):
        if "cmd/server" in body:
            layout = [m.group(1) for m in re.finditer(r"^(\S.*?)(?:\s{2,}|$)", body, re.M)]
    links = collections.Counter(
        re.sub(r"\.zh-CN(?=\.md$)", "", target.split("#")[0]) if "LISTENING_WORKBOOK" in target else target.split("#")[0]
        for target in re.findall(r"\]\(([^)\s]+)\)", text) if not re.fullmatch(r"README(\.zh-CN)?\.md", target))
    capabilities = re.split(r"^## ", text, flags=re.M)
    bullets = len(re.findall(r"^- ", capabilities[3], re.M)) if len(capabilities) > 3 else 0
    return {"commands": commands, "settings": settings, "layout": layout, "links": sorted(links.items()),
            "sections": len(capabilities) - 1, "capabilities": bullets}


def check_readmes(tree):
    parts = {doc: readme_parts(tree.read(doc)) for doc in READMES}
    english, chinese = (parts[d] for d in READMES)
    for key in english:
        if english[key] != chinese[key]:
            yield Finding("readme-parity", READMES[1], 0, key, f"README.md and README.zh-CN.md differ in their {key}")
    packages = sorted({d.split("/")[0] for d in internal_dirs(tree)})
    for doc in READMES:
        block = next((b for b in re.findall(r"^```text\n(.*?)^```", tree.read(doc), re.S | re.M) if "cmd/server" in b), "")
        for d in command_dirs(tree):
            if not re.search(rf"\bcmd/{re.escape(d)}(?![\w-])", block):
                yield Finding("readme-layout", doc, 0, f"cmd/{d}", f"the repository layout does not list cmd/{d}")
        for d in packages:
            if not re.search(rf"(?<![\w-]){d}(?![\w-])", block):
                yield Finding("readme-layout", doc, 0, f"internal/{d}", f"the repository layout does not name internal/{d}")


# --------------------------------------------------------------------------- HTTP API appendix

ROUTES = "docs/validation/R6-ROUTES.json"
APPENDIX = "## Appendix A: HTTP API reference"
METHODS = "GET|POST|PUT|DELETE|PATCH"


def normal_path(path):
    path = path.split("?", 1)[0].rstrip(".,:;`)")
    path = re.sub(r"\{[^}/]*\}", "{}", path)
    path = re.sub(r"/(?:\d+|\$\{?\w+\}?|<[\w-]+>)(?=/|$)", "/{}", path)
    return path if path == "/" else path.rstrip("/")


def documented_routes(appendix):
    """(method, path) pairs the appendix writes out: `METHOD /path`, a curl line, or a GET-only table."""
    seen = set()
    for m in re.finditer(rf"\b({METHODS})\s+`?(/[\w\-./{{}}$<>]*)", appendix):
        seen.add((m.group(1), normal_path(m.group(2))))
    joined = re.sub(r"\\\n\s*", " ", appendix)
    for command in re.findall(r"\bcurl\b[^\n]*", joined):
        url = re.search(r"(?:https?://[^/\s'\"]+|\blocalhost:\d+)(/[^\s'\"]*)", command)
        if not url:
            continue
        explicit = re.search(rf"(?:-X|--request)\s*({METHODS})", command)
        method = explicit.group(1) if explicit else (
            "POST" if re.search(r"\s(-d|--data[\w-]*|--json|-F)\b", command) else "GET")
        seen.add((method, normal_path(url.group(1))))
    get_only = False
    for line in appendix.split("\n"):
        if not line.startswith("|"):
            get_only = False
        elif re.match(r"\|\s*Endpoint \(GET\b", line):
            get_only = True
        elif get_only:
            m = re.match(r"\|\s*`(/[^`\s]+)`", line)
            if m:
                seen.add(("GET", normal_path(m.group(1))))
    return seen


def same_path(documented, registered, prefix=False):
    """Segment by segment; a placeholder on either side matches one segment, `x*` matches a name prefix."""
    a, b = (normal_path(p).strip("/").split("/") for p in (documented, registered))
    if len(a) > len(b) or (len(a) < len(b) and not prefix):
        return False
    return all(x == y or "{}" in (x, y) or (x.endswith("*") and y.startswith(x[:-1])) for x, y in zip(a, b))


def appendix_text(text):
    if text.count("\n" + APPENDIX + "\n") != 1:
        raise SourceError(f"docs/ARCHITECTURE.md: expected one '{APPENDIX}' heading")
    return text[text.index("\n" + APPENDIX + "\n"):]


def check_appendix(tree):
    registered = routes(tree)
    doc = "docs/ARCHITECTURE.md"
    text = tree.read(doc)
    appendix = appendix_text(text)
    seen = documented_routes(appendix)
    for r in registered:
        if (r["method"], normal_path(r["path"])) not in seen:
            key = f"{r['method']} {r['path']}"
            yield Finding("appendix-routes", doc, 0, key, f"Appendix A does not document {key}")
    base = line_of(text, text.index("\n" + APPENDIX + "\n") + 1)
    # The reverse direction: the appendix is about this server only, so no exception applies.
    for method, path in sorted(seen):
        if not any(r["method"] == method and same_path(path, r["path"]) for r in registered):
            key = f"{method} {path}"
            yield Finding("appendix-extra", doc, 0, key, f"Appendix A documents {key}, which is not a registered route")
    last = 0
    for m in re.finditer(r"^### A\.(\d+)\b", appendix, re.M):
        n = int(m.group(1))
        if n != last + 1:
            yield Finding("appendix-order", doc, base + line_of(appendix, m.start()) - 2, f"A.{n}",
                          f"heading A.{n} follows A.{last}; appendix sections are numbered in order")
        last = n


# --------------------------------------------------------------------------- provider values

def provider_values(tree):
    """Setting name -> the values internal/config accepts for it, in source order."""
    sources = [tree.read(f) for f in tree.glob("internal/config/*.go") if not f.endswith("_test.go")]
    code = "\n".join(sources)
    constants = collections.defaultdict(collections.OrderedDict)
    for name, kind, value in re.findall(r'^\s*(\w+)\s+(\w+)\s*=\s*"([^"]*)"', code, re.M):
        constants[kind][name] = value
    values = {}
    for field, kind, setting in re.findall(r'(\w+):\s*(\w+(?:Provider|Mode|Kind))\([^\n]*?getenv\("([A-Z_]+)"', code):
        accepted = list(constants.get(kind, {}).values())
        # One type may serve two settings that accept different values: read that field's own switch.
        switch = re.search(rf"switch c\.{field} \{{(.*?)\n\t\}}", code, re.S)
        if switch:
            cases = [constants[kind][c] for group in re.findall(r"^\tcase ([\w, ]+):", switch.group(1), re.M)
                     for c in re.split(r",\s*", group) if c in constants.get(kind, {})]
            accepted = cases or accepted
        if accepted:
            values[setting] = accepted
    for required in sorted(set(re.findall(r'getenv\("([A-Z_]+_PROVIDER|SEMANTIC_SEARCH)"', code))) or ["AI_PROVIDER"]:
        if required not in values:
            raise SourceError(f"internal/config: cannot read the accepted values of {required}")
    return values


# Documents whose `SETTING` table rows list every accepted value.
REFERENCE_TABLES = ("README.md", "README.zh-CN.md", "docs/ARCHITECTURE.md")
CAPABILITY = {"SUGGESTION_PROVIDER": r"Suggestions?|建议", "READING_PROVIDER": r"Reading|阅读",
              "WRITING_PROVIDER": r"Writing|写作", "LISTENING_PROVIDER": r"Listening|听力",
              "SPEAKING_PROVIDER": r"Speaking|口语"}
OPENAI_ONLY = re.compile(r"(?:use|uses|take|takes)\s+OpenAI\s+only|only\s+(?:use\s+|uses\s+)?OpenAI\b|(?:只|仅)(?:使用|用|支持)\s*OpenAI", re.I)


def check_providers(tree):
    values = provider_values(tree)
    docs = tree.living_docs() + [".env.example"]
    table_rows = collections.defaultdict(set)
    for doc in docs:
        raw = tree.read(doc)
        env = doc == ".env.example"
        for setting, accepted in values.items():
            for m in re.finditer(rf"(?<![A-Z_]){setting}=([a-z][a-z0-9_-]*)", raw):
                if m.group(1) not in accepted:
                    yield Finding("provider-values", doc, line_of(raw, m.start()), f"{setting}={m.group(1)}",
                                  f"{setting} does not accept {m.group(1)!r} (accepted: {', '.join(accepted)})")
        for line, text in chunks(raw if env else strip_fences(raw), comment=env):
            first = re.match(r"\|\s*`([A-Z_]+)`\s*\|", text)
            if first and first.group(1) in values and doc in REFERENCE_TABLES:
                setting = first.group(1)
                table_rows[doc].add(setting)
                missing = [v for v in values[setting] if f"`{v}`" not in text]
                if missing:
                    yield Finding("provider-values", doc, line, f"{setting} row",
                                  f"the {setting} row omits {', '.join(missing)}")
                continue
            if "anthropic" in text.lower():
                continue
            for setting, accepted in values.items():
                if "anthropic" in accepted and re.search(rf"(?<![A-Z_]){setting}=openai\b", text):
                    yield Finding("provider-values", doc, line, f"{setting} anthropic",
                                  f"names {setting}=openai without saying it also accepts anthropic")
        for line, text in chunks(raw if env else strip_fences(raw), comment=env):
            for sentence in re.split(r"(?<=[.。;；])\s*", text):
                if not OPENAI_ONLY.search(sentence):
                    continue
                for setting, words in CAPABILITY.items():
                    if "anthropic" in values[setting] and re.search(words, sentence):
                        yield Finding("provider-values", doc, line, f"{setting} openai-only",
                                      f"says OpenAI only for a feature whose {setting} also accepts anthropic")
    for setting in values:
        if setting not in table_rows["docs/ARCHITECTURE.md"]:
            yield Finding("provider-values", "docs/ARCHITECTURE.md", 0, f"{setting} row",
                          f"the configuration table has no {setting} row")


# --------------------------------------------------------------------------- environment variables

# name -> why no document has to list it. An entry that is read nowhere, or documented anyway, is a finding.
ENV_EXCEPTIONS = {
    "PATH": "operating-system variable; the tools only pass it on to subprocesses",
    "TOKENIZERS_PARALLELISM": "Hugging Face library switch the encoder defaults for itself; not an operator setting",
    "FLH_SM_ROOT": "test-only override of the SageMaker /opt/ml root (extraction training entry point)",
    "SM_ROOT": "test-only override of the SageMaker /opt/ml root (speaking training entry point)",
}
ENV_DOCS_EXTRA = (".env.example", "scripts/daily/daily.env.example")


def env_reads(tree):
    """name -> first file that reads it: Go in cmd/ and internal/, the web build, Compose files, tools/ Python."""
    reads = {}

    def scan(files, *patterns):
        for f in files:
            parts = set(f.split("/"))
            if f.endswith("_test.go") or f.endswith((".test.ts", ".test.tsx")) or parts & {"tests", "testdata", "node_modules", "fixtures"} \
                    or posixpath.basename(f).startswith("test_"):
                continue
            text = tree.read(f)
            for p in patterns:
                for name in re.findall(p, text, re.M):
                    reads.setdefault(name, f)

    scan(tree.glob("cmd/**/*.go") + tree.glob("internal/**/*.go"),
         r'(?:Getenv|LookupEnv|getenv|getdur|getint|getbool|\.get|src\.get)\(\s*"([A-Z][A-Z0-9_]+)"',
         r'^\s*(?:const\s+)?(?:Env\w*|\w*Env)\s*=\s*"([A-Z][A-Z0-9_]+)"')
    scan(tree.glob("web/*.ts") + tree.glob("web/src/**/*.ts") + tree.glob("web/src/**/*.tsx"),
         r"(?:process\.env|import\.meta\.env)\.((?:VITE|FRENCH|FLH)_[A-Z0-9_]+)")
    scan(tree.glob("compose*.yaml"), r"\$\{([A-Z][A-Z0-9_]+)")
    scan(tree.glob("tools/**/*.py"),
         r"""(?:environ(?:\.get|\.setdefault)?\s*[\(\[]|getenv\()\s*["']([A-Z][A-Z0-9_]+)["']""")
    return reads


def check_env(tree):
    reads = env_reads(tree)
    if len(reads) < 20:
        raise SourceError("the environment scan found too few variables; a reader pattern changed")
    corpus = "\n".join(tree.read(f) for f in tree.living_docs() + [p for p in ENV_DOCS_EXTRA if tree.exists(p)])
    documented = set(re.findall(r"(?<![A-Z0-9_])[A-Z][A-Z0-9_]+(?![A-Z0-9_])", corpus))
    for name, where in sorted(reads.items()):
        if name not in documented and name not in ENV_EXCEPTIONS:
            yield Finding("env-vars", where, 0, name,
                          f"{name} is read here but no living document or .env.example names it")
    for name, reason in sorted(ENV_EXCEPTIONS.items()):
        if not reason.strip():
            yield Finding("env-vars", "scripts/ci/doc_facts.py", 0, name, "exception without a reason")
        elif name not in reads:
            yield Finding("env-vars", "scripts/ci/doc_facts.py", 0, name, "exception for a variable nothing reads")
        elif name in documented and name != "PATH":
            yield Finding("env-vars", "scripts/ci/doc_facts.py", 0, name, "exception for a documented variable")


COMPOSE_DOC = ("docs/RELEASE.md", "## Configuration")


def compose_settings(tree):
    """The names under the app service's `environment:` in compose.yaml."""
    m = re.search(r"^  app:\n(.*?)(?=^  [a-z][a-z0-9_-]*:\n|\Z)", tree.read("compose.yaml"), re.S | re.M)
    env = m and re.search(r"^    environment:\n((?:^      .*\n)+)", m.group(1), re.M)
    if not env:
        raise SourceError("compose.yaml: no app service with an environment block")
    return re.findall(r"^      ([A-Z][A-Z0-9_]+):", env.group(1), re.M)


def check_compose_documented(tree):
    """Every setting compose.yaml forwards is named in the release guide's Configuration section."""
    doc, heading = COMPOSE_DOC
    m = re.search(rf"^{re.escape(heading)}$(.*?)(?=^## )", tree.read(doc), re.S | re.M)
    if not m:
        raise SourceError(f"{doc}: no section '{heading}' followed by another section")
    for name in compose_settings(tree):
        if not re.search(rf"(?<![A-Z0-9_]){name}(?![A-Z0-9_])", m.group(1)):
            yield Finding("compose-docs", doc, 0, name, f"compose.yaml forwards {name}; the Configuration section does not name it")


# --------------------------------------------------------------------------- links, anchors, paths

TOP = r"(?:cmd|internal|scripts|docs|web|tools|deploy|migrations|examples|content|\.github)"
def ignored_patterns(tree):
    """Path globs the repository ignores (build output, installed packages): a document may name them."""
    out = []
    for source in (".gitignore", "web/.gitignore"):
        if not tree.exists(source):
            continue
        prefix = posixpath.dirname(source)
        for line in tree.read(source).split("\n"):
            line = line.strip()
            if not line or line.startswith(("#", "!")):
                continue
            anchored = "/" in line.rstrip("/")
            pattern = line.strip("/")
            if anchored or prefix:
                out.append(posixpath.join(prefix, pattern))
            else:
                out += [pattern, f"*/{pattern}"]
    return out


def slugs(text):
    seen, out = collections.Counter(), set()
    plain = strip_fences(text)
    for heading in re.findall(r"^#{1,6}\s+(.*?)\s*#*\s*$", plain, re.M):
        heading = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", heading)
        slug = re.sub(r"[^\w\- ]", "", heading.strip().lower()).replace(" ", "-")
        out.add(f"{slug}-{seen[slug]}" if seen[slug] else slug)
        seen[slug] += 1
    out.update(re.findall(r"<a\s+(?:name|id)=\"([^\"]+)\"", plain))
    return out


def check_links(tree):
    anchors = {}
    ignored = ignored_patterns(tree)
    for doc in tree.living_docs():
        text = strip_fences(tree.read(doc))
        base = posixpath.dirname(doc)
        no_code = re.sub(r"`[^`\n]*`", lambda m: "`" + " " * (len(m.group(0)) - 2) + "`", text)
        targets = [(m.start(1), m.group(1)) for m in re.finditer(r"\]\(\s*<?([^)\s>]+)>?(?:\s+\"[^\"]*\")?\s*\)", no_code)]
        targets += [(m.start(1), m.group(1)) for m in re.finditer(r"^\[[^\]]+\]:\s+(\S+)", no_code, re.M)]
        for offset, target in targets:
            if re.match(r"[a-z][a-z0-9+.-]*:", target, re.I):
                continue
            path, _, anchor = target.partition("#")
            rel = posixpath.normpath(posixpath.join(base, path)) if path else doc
            line = line_of(no_code, offset)
            if rel.startswith("../") or not tree.exists(rel):
                yield Finding("links", doc, line, target, f"link target does not exist: {target}")
                continue
            if anchor and rel.endswith(".md"):
                if rel not in anchors:
                    anchors[rel] = slugs(tree.read(rel))
                if anchor not in anchors[rel]:
                    yield Finding("links", doc, line, target, f"no heading for the anchor: {target}")
        for m in re.finditer(r"`([^`\n]+)`", text):
            token = re.sub(r":\d+(?:-\d+)?$", "", m.group(1))
            if not re.fullmatch(rf"{TOP}/[\w.\-/]*", token):
                continue
            token = token.rstrip("/").rstrip(".")
            if any(fnmatch.fnmatch(token, p) or fnmatch.fnmatch(token, p + "/*") for p in ignored):
                continue
            # A path is relative to the repository or to the document's directory or one of its parents.
            bases = [""]
            parent = base
            while parent:
                bases.append(parent)
                parent = posixpath.dirname(parent)
            if not any(tree.exists(posixpath.join(b, token)) for b in bases):
                yield Finding("paths", doc, line_of(text, m.start()), token, f"referenced path does not exist: {token}")


# --------------------------------------------------------------------------- toolchains, Make, contracts

def toolchain(tree):
    go = re.search(r"^go (\d+\.\d+\.\d+)$", tree.read("go.mod"), re.M)
    node = tree.read(".nvmrc").strip()
    if not go or not re.fullmatch(r"\d+\.\d+\.\d+", node):
        raise SourceError("go.mod needs a full `go X.Y.Z` line and .nvmrc a full version")
    return go.group(1), node


def check_toolchain(tree):
    go, node = toolchain(tree)
    docker = tree.read("Dockerfile")
    for image, want, source in (("golang", go, "go.mod"), ("node", node, ".nvmrc")):
        found = re.findall(rf"^FROM {image}:(\d+\.\d+\.\d+)", docker, re.M)
        if found != [want]:
            yield Finding("toolchain", "Dockerfile", 0, image, f"{image} image {found} differs from {source} ({want})")
    try:
        engines = json.loads(tree.read("web/package.json"))["engines"]["node"]
    except (ValueError, KeyError) as e:
        raise SourceError(f"web/package.json: no engines.node: {e}")
    m = re.fullmatch(r">=(\d+)\.(\d+)\.(\d+) <(\d+)", engines)
    parts = tuple(int(x) for x in node.split("."))
    if not m or not (tuple(int(x) for x in m.groups()[:3]) <= parts and parts[0] == int(m.group(1))
                     and int(m.group(4)) == parts[0] + 1):
        yield Finding("toolchain", "web/package.json", 0, "engines", f"engines {engines!r} does not pin .nvmrc's {node} line")
    for doc in tree.living_docs():
        text = tree.read(doc)
        for pattern, want, label in ((r"\b(?:Go |GOTOOLCHAIN=go)(\d+\.\d+\.\d+)\b", go, "Go"),
                                     (r"\bNode(?:\.js)?\s+v?(\d+\.\d+\.\d+)\b", node, "Node")):
            for m in re.finditer(pattern, text):
                if m.group(1) != want:
                    yield Finding("toolchain", doc, line_of(text, m.start()), f"{label} {m.group(1)}",
                                  f"names {label} {m.group(1)}; the pinned version is {want}")


def check_make(tree):
    make = tree.read("Makefile")
    targets = set(re.findall(r"^([a-z][\w-]*):(?!=)", make, re.M))
    phony_line = re.search(r"^\.PHONY:(.*)$", make, re.M)
    phony = set(phony_line.group(1).split()) if phony_line else set()
    helped = set(re.findall(r'@echo "  ([a-z][\w-]*)\s+- ', make))
    for name in sorted(targets ^ phony):
        yield Finding("make", "Makefile", 0, name, f"target {name} and .PHONY disagree")
    for name in sorted((targets - {"help"}) ^ helped):
        yield Finding("make", "Makefile", 0, name, f"target {name} and `make help` disagree")
    verify = re.search(r"^verify:\n((?:\t.*\n)+)", make, re.M)
    built = set(re.findall(r"go build [^;\n]*\./cmd/([\w-]+)", verify.group(1))) if verify else set()
    for name in sorted(set(command_dirs(tree)) ^ built):
        yield Finding("make", "Makefile", 0, f"cmd/{name}", f"`make verify` builds and cmd/ disagree on {name}")
    for name in sorted(set(re.findall(r"\./cmd/([\w-]+)", make + tree.read("Dockerfile"))) - set(command_dirs(tree))):
        yield Finding("make", "Makefile", 0, f"cmd/{name}", f"Makefile or Dockerfile builds cmd/{name}, which does not exist")
    for doc in tree.living_docs():
        text = tree.read(doc)
        plain = strip_fences(text)
        fenced = "\n".join(a if a != b else "" for a, b in zip(text.split("\n"), plain.split("\n")))
        for source, pattern in ((plain, r"`make ([a-z][\w-]*)[^`\n]*`"), (fenced, r"^\s*(?:\$ )?make ([a-z][\w-]*)")):
            for m in re.finditer(pattern, source, re.M):
                if m.group(1) not in targets:
                    yield Finding("make", doc, line_of(source, m.start()), m.group(1), f"`make {m.group(1)}` is not a target")


def contract_tables(text):
    """Table rows as (line, first-cell contract file or None, the whole row)."""
    for number, line in enumerate(text.split("\n"), 1):
        if line.startswith("|") and not re.match(r"\|\s*(-+|Contract|Feature)\s*\|", line):
            first = line.split("|")[1]
            m = re.search(r"\]\((?:docs/contracts/)?([\w-]+\.md)\)", first)
            yield number, m.group(1) if m else None, line


def check_contracts(tree):
    files = {posixpath.basename(f) for f in tree.glob("docs/contracts/*.md")}
    for doc, expected in (("AGENTS.md", files), ("docs/contracts/README.md", files - {"README.md"})):
        rows = list(contract_tables(tree.read(doc)))
        listed = collections.Counter(name for _, name, _ in rows if name)
        for name in sorted(expected ^ set(listed)):
            what = "has no row" if name in expected else "is listed but does not exist"
            yield Finding("contracts", doc, 0, name, f"contract {name} {what} in the table")
        for name, n in sorted(listed.items()):
            if n > 1 and name != "README.md":
                yield Finding("contracts", doc, 0, name, f"contract {name} has {n} rows")
        # A route cannot both have a contract file and be listed as having none.
        with_contract, without = {}, {}
        for number, name, line in rows:
            cells = line.split("|")
            none = name == "README.md" if doc == "AGENTS.md" else name is None or not cells[1].strip().startswith("[")
            for route in re.findall(r"`(/[a-z][\w/{}*-]*)`", line):
                (without if none else with_contract).setdefault(route, number)
        if doc == "docs/contracts/README.md":
            for number, name, line in rows:
                cells = line.split("|")
                linked = re.search(r"\]\(([\w-]+\.md)\)", "|".join(cells[2:]))
                if name is None and len(cells) == 5 and linked:
                    feature = cells[1].strip()
                    yield Finding("contracts", doc, number, feature,
                                  f"'{feature}' is listed as having no contract file but its row links {linked.group(1)}")
        for route in sorted(set(with_contract) & set(without)):
            yield Finding("contracts", doc, without[route], route,
                          f"{route} is listed both under a contract file and as having none")


# --------------------------------------------------------------------------- hand-written counts

EN_WORDS = ("one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen "
            "seventeen eighteen nineteen twenty").split()
ZH_DIGITS = {c: i for i, c in enumerate("零一二三四五六七八九")} | {"两": 2}
NUMBER = r"(?:\d+|(?:" + "|".join(sorted(EN_WORDS, key=len, reverse=True)) + r")\b)"
ANY_NUMBER = re.compile(r"\d|[一二两三四五六七八九十]|\b(?:" + "|".join(EN_WORDS) + r")\b", re.I)
# A dated paragraph, or a paragraph under a dated heading, records what was true then.
DATED = re.compile(r"(?<!\d)20\d\d(-?)(?:0[1-9]|1[0-2])\1(?:0[1-9]|[12]\d|3[01])(?!\d)")


def number_value(word):
    word = word.lower()
    if word.isdigit():
        return int(word)
    if word in EN_WORDS:
        return EN_WORDS.index(word) + 1
    if "十" in word:
        tens, _, ones = word.partition("十")
        return ZH_DIGITS.get(tens, 1) * 10 + ZH_DIGITS.get(ones, 0)
    return ZH_DIGITS.get(word)


def home_sections(tree):
    src = tree.read("web/src/pages/LearningHome.tsx")
    m = re.search(r"HOME_SECTIONS[^=]*=\s*\[(.*?)\n\];", src, re.S)
    if not m:
        raise SourceError("web/src/pages/LearningHome.tsx: no HOME_SECTIONS array")
    return len(re.findall(r"\btarget:", m.group(1)))


def suite_labels(tree):
    m = re.search(r"^SUITES = \{\n(.*?)^\}", tree.read("scripts/ci/python_suites.py"), re.S | re.M)
    if not m:
        raise SourceError("scripts/ci/python_suites.py: no SUITES table")
    return re.findall(r'^    "([\w-]+)":', m.group(1), re.M)


# (what, English noun after the number, Chinese noun after number + measure word, the true count, every document?)
# A count of None cannot be computed here: such a number must be dated, allowed or removed.
COUNTED = (
    ("migrations", r"(?:SQL |embedded |numbered |ordered )?migrations?(?: files?)?", r"(?:SQL ?|数据库)?迁移(?:文件)?",
     lambda t: len(migrations(t)), True),
    ("routes", r"(?:HTTP |API |registered |documented )?(?:routes|endpoints)", r"(?:HTTP ?|API ?)?(?:路由|接口|端点)",
     lambda t: len(routes(t)), False),
    ("commands", r"(?:Go (?:commands|programs|binaries|CLIs)|CLIs|commands (?:under|in) `cmd/?`)", r"(?:Go ?)?命令行(?:工具|程序)",
     lambda t: len(command_dirs(t)), False),
    ("views", r"(?:(?:workbench )?views|sections in)", r"(?:工作台)?视图", lambda t: len(workbench(t)[0]), False),
    ("learning sections", r"learning sections", r"学习(?:板块|分区)", home_sections, False),
    ("contract files", r"(?:feature )?contract files|feature contracts", r"(?:功能)?契约(?:文件)?",
     lambda t: len([f for f in t.glob("docs/contracts/*.md") if not f.endswith("/README.md")]), False),
    ("suites", r"(?:standard-library )?(?:Python )?(?:tool )?suites", r"(?:Python ?)?(?:测试)?套件",
     lambda t: len(suite_labels(t)), False),
    ("tests", r"(?:(?:web|Go|Python|unit|vitest|frontend|stdlib|offline) )?tests?(?: files?)?(?: passed)?(?!\s+cases?\b)",
     r"(?:web ?|Go ?|单元)?测试", None, True),
)


# ("demo allowlist": the public demo guide lists exactly the routes the server lets a visitor reach.)
DEMO_DOC = "docs/PUBLIC_DEMO.md"


def check_demo_allowlist(tree):
    text = tree.read(DEMO_DOC)
    m = re.search(r"^- \*\*Allowlist:\*\*(.*?)^- \*\*", text, re.S | re.M)
    if not m:
        raise SourceError(f"{DEMO_DOC}: no '- **Allowlist:**' bullet followed by another bullet")
    listed = {p for p in re.findall(r"`(/[\w\-/{}]+)`", m.group(1)) if p != "/api"} - {"/assets/"}
    allowed = {r["path"] for r in routes(tree) if r.get("public_demo_allowed")}
    for path in sorted(listed ^ allowed):
        what = "does not list" if path in allowed else "lists, but the server does not allow,"
        yield Finding("demo-allowlist", DEMO_DOC, line_of(text, m.start()), path, f"the demo allowlist {what} {path}")


def product_docs(tree):
    """The documents about the product as a whole (tool and script READMEs count their own local things)."""
    return [d for d in tree.living_docs() if not d.startswith(("tools/", "scripts/", "content/"))]


def dated_chunks(text):
    """chunks() with a flag: the paragraph, or a heading above it, carries a date."""
    stack = []
    for line, chunk in chunks(strip_fences(text)):
        m = re.match(r"(#{1,6}) ", chunk)
        if m:
            stack = [h for h in stack if h[0] < len(m.group(1))] + [(len(m.group(1)), bool(DATED.search(chunk)))]
        yield line, chunk, bool(DATED.search(chunk)) or any(dated for _, dated in stack)


def check_counts(tree):
    patterns = []
    for what, english, chinese, count, everywhere in COUNTED:
        expected = count(tree) if count else None
        patterns.append((what, expected, everywhere, (
            re.compile(rf"(?<![\w.§#/:,+~≤≥–-])({NUMBER})[ -](?:{english})(?![\w-])", re.I),
            re.compile(rf"(?<![\d.])(\d+|[一二两三四五六七八九十]+)\s*(?:个|条|项|张|套|份)\s*(?:{chinese})", re.I))))
    patterns.append(("tests", None, False, (re.compile(r"\bTests?\s+(\d+)\s+passed\b"),)))
    views, groups, _, _ = workbench(tree)
    patterns.append(("view groups", len(set(groups[v] for v in views)), False,
                     (re.compile(rf"\bsections in ({NUMBER}) groups\b", re.I),)))
    product = set(product_docs(tree))
    for doc in tree.living_docs():
        for line, text, dated in dated_chunks(tree.read(doc)):
            for m in re.finditer(r"\b[Mm]igration `?(\d{3})`? adds (" + NUMBER + r") (?:new )?tables?\b", text):
                name = migrations(tree).get(m.group(1))
                tables = len(re.findall(r"^\s*CREATE (?:VIRTUAL )?TABLE", tree.read(f"migrations/{name}"), re.M | re.I)) if name else 0
                if number_value(m.group(2)) != tables:
                    yield Finding("counts", doc, line, m.group(0),
                                  f"says migration {m.group(1)} adds {m.group(2)} tables; the file creates {tables}")
            if dated or not ANY_NUMBER.search(text):
                continue
            for what, expected, everywhere, forms in patterns:
                if not everywhere and doc not in product:
                    continue
                for pattern in forms:
                    for m in pattern.finditer(text):
                        value = number_value(m.group(1))
                        # "one migration" speaks of a single item, not of how many there are.
                        if value is None or value == 1 or value == expected:
                            continue
                        if expected is None:
                            message = (f"hand-written count “{m.group(0)}” cannot be checked; remove it, point at the "
                                       "generated suite counts, date the paragraph, or allow it with a reason")
                        else:
                            message = f"says “{m.group(0)}”; the code has {expected} {what}"
                        yield Finding("counts", doc, line, m.group(0), message)


# --------------------------------------------------------------------------- setting defaults

CONFIG_SOURCES = ("internal/config/*.go", "internal/transport/http/auth.go")
SECONDS = {"Second": 1, "Minute": 60, "Hour": 3600}


def server_defaults(tree):
    """name -> None (no default), ("text", value), ("seconds", n) or ("list", values), read from the Go code."""
    code = "\n".join(tree.read(f) for p in CONFIG_SOURCES for f in tree.glob(p) if not f.endswith("_test.go"))
    constants = {}
    for name, expr in re.findall(r"^\s*(?:const\s+)?(\w+)(?:\s+\w+)?\s*=\s*(\"[^\"]*\"|\d+(?:\s*\*\s*time\.\w+)?)\s*(?://.*)?$",
                                 code, re.M):
        constants[name] = expr

    def value(expr):
        expr = re.sub(r"^string\((\w+)\)$", r"\1", expr.strip())
        expr = constants.get(expr, expr)
        if re.fullmatch(r'"[^"]*"', expr):
            return ("text", expr[1:-1])
        m = re.fullmatch(r"(\d+)\s*\*\s*time\.(\w+)", expr)
        if m and m.group(2) in SECONDS:
            return ("seconds", int(m.group(1)) * SECONDS[m.group(2)])
        return ("text", expr) if expr.isdigit() else None

    found = {name: None for name in re.findall(r'(?:getenv|getdur|src\.get)\(\s*"([A-Z][A-Z0-9_]+)"', code)}
    found.update({name: None for name in re.findall(r'"(FLH_AUTH_[A-Z_]+)"', code)})
    for name, expr in re.findall(r'(?:getenv|getdur)\("([A-Z0-9_]+)",\s*(string\(\w+\)|"[^"]*"|\d+\s*\*\s*time\.\w+|\w+)\)', code):
        found[name] = value(expr)
    # `if v := get("NAME"); v != "" { … c.Field = n }` over a struct literal that sets Field to the default.
    for name, field in re.findall(r'(?:src\.get|getenv)\("([A-Z0-9_]+)"\)\)?; v != "" \{(?:(?!\n\t\}).)*?\bc(?:fg)?\.(\w+) = ',
                                  code, re.S):
        m = re.search(rf"\b{field}:\s+(default\w+)", code)
        if m:
            found[name] = value(m.group(1))
    for name, field in (("FLH_AUTH_MODE", "Mode"), ("FLH_AUTH_COOKIE_SECURE", "CookieSecure")):
        m = re.search(rf'AuthConfig\{{[^}}]*\b{field}:\s*("\w+"|Auth\w+)', code)
        if m:
            expr = m.group(1)
            if not expr.startswith('"'):
                named = re.search(rf'\b{expr}\s+AuthMode\s*=\s*("\w+")', code)
                expr = named.group(1) if named else expr
            found[name] = value(expr)
    m = re.search(r'\borigins = "([^"]+)"', code)
    if m:
        found["HTTP_TRUSTED_ORIGINS"] = ("list", tuple(m.group(1).split(",")))
    for required in ("PORT", "DB_PATH", "HTTP_READ_TIMEOUT", "AI_PROVIDER", "OPENAI_TIMEOUT", "SEMANTIC_BATCH_SIZE",
                     "FLH_AUTH_MODE", "FLH_AUTH_SESSION_TTL", "HTTP_TRUSTED_ORIGINS"):
        if not found.get(required):
            raise SourceError(f"the Go configuration: cannot read the default of {required}; a reader pattern changed")
    return found


def compose_defaults(tree):
    """name -> the non-empty `${NAME:-value}` default in compose.yaml."""
    return {n: v for n, v in re.findall(r"\$\{([A-Z][A-Z0-9_]+):-([^}]+)\}", tree.read("compose.yaml"))}


def same_value(default, written):
    kind, value = default
    written = written.strip().strip('"')
    if kind == "seconds":
        m = re.fullmatch(r"(\d+)\s*(s|seconds?|秒|m|min|h|hours?)?", written)
        return bool(m) and int(m.group(1)) * {"m": 60, "min": 60, "h": 3600, "hour": 3600, "hours": 3600}.get(m.group(2), 1) == value
    if kind == "list":
        return tuple(x.strip() for x in written.split(",")) == value
    return written.removeprefix("./") == value.removeprefix("./")


def shown(default):
    kind, value = default
    return f"{value} seconds" if kind == "seconds" else ",".join(value) if kind == "list" else value


def default_tables(text):
    """(line, setting, default cell) for every table that has a Default column."""
    column = None
    for number, line in enumerate(strip_fences(text).split("\n"), 1):
        if not line.startswith("|"):
            column = None
            continue
        cells = [c.strip() for c in re.split(r"(?<!\\)\|", line)[1:-1]]
        heads = [i for i, c in enumerate(cells) if c in ("Default", "默认", "默认值")]
        if heads and not cells[0].startswith("`"):
            column = heads[0]
            continue
        m = cells and re.match(r"`([A-Z][A-Z0-9_]+)`$", cells[0])
        if m and column is not None and column < len(cells):
            yield number, m.group(1), cells[column]


VALUE = r"(`[^`\n]+`|\d+(?:\s?(?:s|h)\b)?)"
SAYS = r"(?:(?:the )?default(?:s to| is)?|默认(?:值)?(?:为|是)?)[:：]?\s*"


def prose_defaults(name, text, row, forwarded):
    """The values a paragraph states as this setting's default, in the phrasings the documents use."""
    n = rf"`{name}(?:=[^`]*)?`"
    forms = [
        # `NAME` (default `v`), (optional, default `v`), (1–200, default 50)
        n + rf"[^()（）|.。;；`]{{0,12}}[(（]\s*(?:[^()（）]{{0,40}}?[,;，；]\s*)?{SAYS}{VALUE}",
        # `NAME`, default 32  /  `NAME` defaults to `v`
        n + rf"\s*[,:：]?\s*(?:empty/unset )?(?:defaults? to |default(?: is)? |默认(?:值)?(?:为|是)?\s*){VALUE}",
        # `NAME` (`v`, the default …)  /  `NAME` … (`v` default, …)
        n + r"[^()（）|.;。；`]{0,20}[(（]\s*(`[^`]+`),?\s*(?:\(default\)|(?:is )?(?:the )?default\b|（默认）)",
        # `NAME=v` is the default  /  `NAME=v`（默认）
        rf"`{name}=([^`]+)`\s*(?:is the default|[(（]\s*(?:the default|default|默认)\s*[)）,，;；]|, the default)",
        # default `NAME=v`
        rf"(?<![-\w])(?:[Dd]efault|默认)(?:的)?\s*`{name}=([^`]+)`",
    ]
    if forwarded:
        forms.append(n + r"\s*\((`[^`]+`)\)")
    if row:
        forms += [rf"(?:\bdefault|默认)(?: is)?\s*{VALUE}", r"^\|[^|]*\|\s*(`[^`]+`)\s*(?:\(default\)|（默认）)"]
    for form in forms:
        for m in re.finditer(form, text):
            yield m.group(1).strip("`")


def check_defaults(tree):
    server = server_defaults(tree)
    compose = compose_defaults(tree)
    port = server["PORT"][1]

    def accepted(name):
        out = [server[name]] if server.get(name) else []
        if name in compose and (not out or name == "QDRANT_URL"):
            out.append(("text", compose[name]))
        return out

    names = set(server) | set(compose)
    tabled = collections.defaultdict(set)
    for doc in tree.living_docs():
        text = tree.read(doc)
        for line, name, cell in default_tables(text):
            if name not in names:
                continue
            tabled[doc].add(name)
            ticks = re.findall(r"`([^`]+)`", cell)
            expected = server[name] if name in server else ("text", compose[name])
            if expected is None:
                if ticks and not re.search(r"none|empty|空|无", cell, re.I):
                    yield Finding("defaults", doc, line, name, f"{name} has no default in the code; the cell says {cell}")
            elif expected[0] == "list":
                allowed = {p for v in expected[1] for p in re.findall(r":(\d+)$", v)}
                if set(re.findall(r"\b\d{4,5}\b", cell)) - allowed or (ticks and not any(same_value(expected, t) for t in ticks)):
                    yield Finding("defaults", doc, line, name, f"the {name} default is {shown(expected)}; the cell says {cell}")
            elif not any(same_value(expected, t) for t in ticks):
                yield Finding("defaults", doc, line, name, f"the {name} default is `{shown(expected)}`; the cell says {cell}")
        release = doc == COMPOSE_DOC[0]
        section = ""
        for line, chunk in chunks(strip_fences(text)):
            if chunk.startswith("## "):
                section = chunk
            for name in sorted(names):
                if name not in chunk or not accepted(name):
                    continue
                row = chunk.startswith(f"| `{name}` |")
                for written in prose_defaults(name, chunk, row, release and section == COMPOSE_DOC[1]):
                    if not any(same_value(d, written) for d in accepted(name)):
                        yield Finding("defaults", doc, line, f"{name}={written}",
                                      f"states {written!r} as the default of {name}; it is {shown(accepted(name)[0])!r}")
    # The reference table cannot silently lose a setting it is meant to give a default for.
    for doc in ("docs/ARCHITECTURE.md",) + READMES:
        if "PORT" not in tabled[doc]:
            yield Finding("defaults", doc, 0, "PORT", "no table with a Default column has a PORT row")

    if tree.exists(".env.example"):
        text = tree.read(".env.example")
        for m in re.finditer(r"^(# ?)?([A-Z][A-Z0-9_]+)=([^\s#]+)", text, re.M):
            comment, name, written = m.groups()
            default = server.get(name)
            if not default or default[0] == "list" or same_value(default, written):
                continue
            # A commented line may show another choice when the file also says which value is the default.
            if comment and re.search(rf"{re.escape(str(default[1]))} \(default\)", text):
                continue
            yield Finding("defaults", ".env.example", line_of(text, m.start()), name,
                          f"{name}={written}; the default is {shown(default)}")

    docker = tree.read("Dockerfile")
    env = dict(re.findall(r"(?<![\w$])([A-Z][A-Z0-9_]+)=(\S+)", "\n".join(re.findall(r"^ENV .*$", docker, re.M))))
    compose_text = tree.read("compose.yaml")
    for name, value in re.findall(r"^      ([A-Z][A-Z0-9_]+):\s*(.*?)\s*$", compose_text, re.M):
        default = server.get(name)
        if not default or default[0] == "list":
            continue
        m = re.fullmatch(r"\$\{" + name + r":-([^}]*)\}", value)
        written = m.group(1) if m else value.strip('"')
        if written.startswith("${") or (m and not written):
            continue
        if not same_value(default, written) and (m or env.get(name) != written):
            yield Finding("defaults", "compose.yaml", 0, name, f"compose.yaml gives {name} {written!r}; the server default is {shown(default)}")
    for label, found in (("Dockerfile ENV PORT", [env.get("PORT")]),
                         ("Dockerfile EXPOSE", re.findall(r"^EXPOSE (\d+)", docker, re.M)),
                         ("compose.yaml published port", [p for pair in re.findall(
                             r"\$\{FLH_HOST_PORT:-(\d+)\}:(\d+)", compose_text) for p in pair] or [None])):
        if any(p != port for p in found):
            yield Finding("defaults", label.split()[0], 0, label, f"{label} is {found}; the server's PORT default is {port}")
    known = {port} | {v for n, v in compose.items() if n.endswith("PORT")} \
        | {p for v in server["HTTP_TRUSTED_ORIGINS"][1] for p in re.findall(r":(\d+)$", v)}
    for doc in READMES + ("docs/QUICKSTART.md", "docs/ARCHITECTURE.md", "web/README.md"):
        text = tree.read(doc)
        own = set(re.findall(r"\b(?:PORT|FLH_\w*PORT)=(\d+)", text)) | set(re.findall(r"--port[ =](\d+)", text)) \
            | set(re.findall(r"\b\w+_URL=\S*?:(\d+)", text))
        for m in re.finditer(r"\b(?:localhost|127\.0\.0\.1):(\d{2,5})\b", text):
            if m.group(1) not in known | own:
                yield Finding("defaults", doc, line_of(text, m.start()), m.group(0),
                              f"{m.group(0)} uses a port that is no default and that this document does not set")


# --------------------------------------------------------------------------- reverse: what a document names

# Documents about this server: a path under one of its prefixes must be one of its routes.
APP_DOCS = ("README.md", "README.zh-CN.md", "AGENTS.md", "web/README.md", "docs/")


def other_service_paths(tree):
    """Path literals in the repository's tools and clients: the routes of the other services documents name."""
    out = set()
    for pattern in ("tools/**/*.py", "scripts/**/*.py", "internal/**/*.go", "cmd/**/*.go"):
        for f in tree.glob(pattern):
            if f.startswith("internal/transport/") or is_test_file(f) or posixpath.basename(f).startswith("doc_facts"):
                continue
            out.update(normal_path(p) for p in re.findall(r"""["'](/[\w\-./{}]*)["'?]""", tree.read(f)))
    return out


def route_mentions(text):
    """(offset, method or "", path) for each `METHOD /path`, curl line and back-quoted path."""
    for m in re.finditer(rf"\b({METHODS})\s+`?(/[\w\-./{{}}$<>*]*)", text):
        yield m.start(), m.group(1), m.group(2)
    for m in re.finditer(r"\bcurl\b(?:[^\n]|\\\n)*", text):
        if re.search(r"https?://(?!localhost\b|127\.0\.0\.1\b|\[|\$)[\w-]+\.", m.group(0)):
            continue  # a request to somebody else's host
        for method, path in documented_routes(m.group(0)):
            yield m.start(), method, path
    for m in re.finditer(r"`(/[a-z][\w\-{}/.*<>]*)(?:\?[^`\n]*)?`", text):
        yield m.start(), "", m.group(1)


def check_route_refs(tree):
    registered = routes(tree)
    prefixes = {r["path"].split("/")[1] for r in registered}
    elsewhere = other_service_paths(tree)
    for doc in tree.living_docs() + [p for p in ENV_DOCS_EXTRA if tree.exists(p)]:
        text = tree.read(doc)
        seen = set()
        for offset, method, written in route_mentions(text):
            if written.count(">") > written.count("<"):
                written = written.rstrip(">")
            path = re.sub(r"^/api(?=/)", "", normal_path(written))
            path = re.sub(r"/\**$", "", path) or "/"
            first = path.split("/")[1]
            if path == "/" or first in ("api", "assets"):
                continue
            ours = first in prefixes
            if not method and not ours:
                continue
            if any((not method or r["method"] == method) and same_path(path, r["path"], prefix=not method) for r in registered):
                continue
            if not (ours and doc.startswith(APP_DOCS)) and path in elsewhere:
                continue
            key = f"{method} {written}".strip()
            if key not in seen:
                seen.add(key)
                yield Finding("route-refs", doc, line_of(text, offset), key, f"names {key}, which no route or service here provides")


def is_test_file(f):
    parts = set(f.split("/"))
    return f.endswith(("_test.go", ".test.ts", ".test.tsx")) or bool(parts & {"tests", "testdata", "fixtures"}) \
        or posixpath.basename(f).startswith("test_")


SOURCE_SKIP = {".git", "node_modules", "dist", "docs", "__pycache__", ".terraform", ".venv", "venv"}
ENV_NAME = r"[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+"
# Only files of these kinds are opened, so a local .env, database or key file in the checkout is never read.
SOURCE_SUFFIXES = (".go", ".ts", ".tsx", ".js", ".mjs", ".py", ".sh", ".ps1", ".psm1", ".yaml", ".yml", ".tf",
                   ".service", ".timer", ".conf", ".tpl", ".tftpl", ".lock")
SOURCE_NAMES = ("Makefile", "Dockerfile")


def source_names(tree):
    """(names the non-test sources use as a literal or variable, the same including tests)."""
    code, tests = set(), set()
    for root, dirs, files in os.walk(tree.root):
        dirs[:] = [d for d in dirs if d not in SOURCE_SKIP]
        for name in files:
            f = os.path.relpath(os.path.join(root, name), tree.root).replace(os.sep, "/")
            kind = name.endswith(SOURCE_SUFFIXES) or name.startswith(SOURCE_NAMES)
            if not kind or name.startswith((".env", "doc_facts", "test_doc_facts")):
                continue
            try:
                text = tree.read(f)
            except SourceError:
                continue
            found = set(re.findall(rf"""["']({ENV_NAME})(?:=[^"'\n]*)?["']""", text))
            found.update(re.findall(r"(?:process\.env|import\.meta\.env)\.([A-Z][A-Z0-9_]+)", text))
            if not name.endswith((".go", ".ts", ".tsx")):
                found.update(re.findall(rf"\$\{{?[!#]?({ENV_NAME})", text))
                found.update(re.findall(rf"(?<![A-Za-z0-9_])({ENV_NAME})(?:=|: )", text))
            (tests if is_test_file(f) else code).update(found)
    return code, code | tests


def check_env_refs(tree):
    code, anywhere = source_names(tree)
    families = {n.split("_")[0] for n in env_reads(tree) if "_" in n}
    for doc in tree.living_docs() + [p for p in ENV_DOCS_EXTRA if tree.exists(p)]:
        text = tree.read(doc)
        local = set(re.findall(rf"\$\{{?({ENV_NAME})", text))
        template = doc.endswith(".example")
        mentions = []
        # A settings table row or a template line offers an operator setting: product code must use the name.
        strict = r"^#?\s*(" + ENV_NAME + r")=" if template else r"^\|\s*`(" + ENV_NAME + r")(?:=[^`]*)?`\s*\|"
        for m in re.finditer(strict, text, re.M):
            if m.group(1).split("_")[0] in families:
                mentions.append((m.start(1), m.group(1), code))
        for m in re.finditer(rf"(?<![A-Za-z0-9_$.-])({ENV_NAME})=", text):
            if m.group(1) not in local:
                mentions.append((m.start(1), m.group(1), anywhere))
        for m in re.finditer(rf"`({ENV_NAME})(?:=[^`\n]*)?`", text):
            if m.group(1).split("_")[0] in families and m.group(1) not in local:
                mentions.append((m.start(1), m.group(1), code if doc in READMES else anywhere))
        if template:
            # A template's comments explain its settings: a setting named there without `=`, or a file
            # it points to, must exist too (F31A-004: a retired FLH_DICTIONARY_DIR and compose file).
            for c in re.finditer(r"^#.*$", text, re.M):
                for n in re.finditer(rf"(?<![A-Za-z0-9_$.-])({ENV_NAME})(?![A-Za-z0-9_=])", c.group(0)):
                    if n.group(1).split("_")[0] in families and n.group(1) not in local:
                        mentions.append((c.start() + n.start(1), n.group(1), anywhere))
                for f in re.finditer(r"(?<![\w./:-])((?:[\w-]+/)*[\w.-]+\.(?:ya?ml|md|sh|py|json|toml))(?![\w/])", c.group(0)):
                    if not any(tree.exists(posixpath.join(b, f.group(1))) for b in ("", posixpath.dirname(doc))):
                        yield Finding("env-refs", doc, line_of(text, c.start() + f.start(1)), f.group(1),
                                      f"points to {f.group(1)}, which does not exist")
        seen = set()
        for offset, name, known in mentions:
            if name not in known and name not in seen:
                seen.add(name)
                yield Finding("env-refs", doc, line_of(text, offset), name, f"names the setting {name}, which nothing here reads")


# --------------------------------------------------------------------------- status sentences

NO_AUTH = re.compile(r"\b(?:(?:has|have|with|offers|there is) no|without(?: any)?) (?:authentication|sign-in|login)\b"
                     r"|\bunauthenticated\b|\bno authentication\b"
                     r"|(?:没有|不提供|不支持)(?:任何)?(?:认证|登录|身份验证|鉴权)|无(?:认证|鉴权|身份验证)", re.I)
# What makes "no sign-in" true: it names the switch, a condition, or something that really has none.
AUTH_QUALIFIER = re.compile(r"FLH_AUTH|\boff\b|\bunless\b|\bdefault\b|\boptional|\bwhen\b|\bif\b|demo|默认|关闭|未开启|可选|除非|演示", re.I)
NOT_DONE = (r"(?:(?:is|are|remains?|has been|have been)\s+)?(?:still\s+)?(?:not\s+(?:yet\s+)?(?:been\s+)?"
            r"(?:implemented|built|available|supported)|unimplemented|planned\b|coming soon|not yet\b(?! (?:run|applied|enabled)))")
ZH_NOT_DONE = r"(?:尚未|还没有?|暂未|未)(?:实现|支持|提供|上线|开放)"
# Every claim below contains one of these; other sentences are not matched against the feature names.
STATUS_WORDS = re.compile(r"deferred|not\b|no\b|unimplemented|planned|coming soon|without|unauthenticated|未|尚|没有|无|不", re.I)


def feature_names(tree):
    """Names of features that exist: workbench tabs (both languages), route prefixes and the two search modes."""
    views, _, names, _ = workbench(tree)
    chinese = dict(re.findall(r'"([\w.]+)":\s*"((?:[^"\\]|\\.)*)"', tree.read("web/src/i18n/zh-CN/nav.ts")))
    keys = dict(re.findall(r'^\s*(\w+):\s*\{[^}]*tab:\s*"([\w.]+)"', tree.read("web/src/workbenchViews.ts"), re.M))
    found = {names[v] for v in views} | {chinese[keys[v]] for v in views if keys.get(v) in chinese}
    for r in routes(tree):
        segments = r["path"].strip("/").split("/")
        found.add(segments[0].replace("-", " "))
        found.update(s.replace("-", " ") for s in segments[1:] if s.endswith("-search"))
    found.update(n[:-len(" search")] for n in list(found) if n == "hybrid search")
    if "auth" in found:
        found.update(("sign-in", "登录"))
    return sorted(found - {"home", "Home", "主页", "首页", "auth"}, key=len, reverse=True)


DEFAULT_CLAIM = re.compile(r"\bdefault view is\s+(?:still\s+)?`?([A-Z][a-z]+(?: [A-Z][a-z]+)*|[a-z]+)`?")


def default_view_claims(tree):
    """(patterns that name the view that opens by default, the written names of the real default)."""
    views, _, names, default = workbench(tree)
    chinese = dict(re.findall(r'"([\w.]+)":\s*"((?:[^"\\]|\\.)*)"', tree.read("web/src/i18n/zh-CN/nav.ts")))
    keys = dict(re.findall(r'^\s*(\w+):\s*\{[^}]*tab:\s*"([\w.]+)"', tree.read("web/src/workbenchViews.ts"), re.M))
    zh = {v: chinese[keys[v]] for v in views if keys.get(v) in chinese}
    written = sorted(set(names.values()) | set(zh.values()), key=len, reverse=True)
    # A view id counts only in backticks: "review" and "records" are ordinary words.
    name = (r"(?:the )?(?:\*\*)?(?P<name>`(?:" + "|".join(views) + r")`|(?:"
            + "|".join(re.escape(n) for n in written) + r")(?![A-Za-z]))")
    patterns = (
        rf"\b(?:[Uu]nknown|[Uu]nrecogni[sz]ed|[Ee]mpty|[Ii]nvalid)(?:\s+(?:or|and)\s+(?:unknown|empty|invalid))?"
        rf"\s+(?:fragment|address|hash|URL|one)\b[^.;。]{{0,40}}?\b(?:opens|shows|goes to|lands on|falls back to)\s+{name}",
        rf"(?<![A-Za-z]){name}(?:\*\*)?\s+(?:is|remains|stays)\s+(?:still\s+)?the default view\b",
        rf"\b(?:opens|starts)\s+(?:on\s+|in\s+)?{name}(?:\*\*)?\s+by default\b",
        rf"默认(?:显示|打开|进入)\s*[:：]?\s*{name}",
        rf"默认视图(?:仍然|仍)?(?:是|为)\s*{name}",
        rf"(?:未知|无法识别|空)的?(?:片段|地址)[^。；;]{{0,20}}?(?:打开|进入|回到|显示)\s*{name}",
    )
    right = {default, f"`{default}`", names[default], zh.get(default)}
    return [re.compile(p) for p in patterns], right, names[default], default


def check_default_view(tree):
    patterns, right, label, default = default_view_claims(tree)
    for doc in tree.living_docs():
        for line, text, dated in dated_chunks(tree.read(doc)):
            if dated:
                continue
            claimed = [m.group(1) for m in DEFAULT_CLAIM.finditer(text) if m.group(1) not in (default, label)]
            claimed += [m.group("name").strip("`") for p in patterns for m in p.finditer(text) if m.group("name") not in right]
            for name in dict.fromkeys(claimed):
                yield Finding("default-view", doc, line, name,
                              f"says the view that opens by default is {name}; sectionAddress.ts says {default}")


def check_history_export(tree):
    """Every history-export flag is in the daily guide's export section, and every query parameter of the
    two export routes is in their Appendix A rows."""
    flags = re.findall(r'fs\.\w+\("([\w-]+)"', tree.read("cmd/history-export/main.go"))
    params = re.findall(r'"(\w+)":\s*&opts\.\w+', tree.read("internal/transport/http/history_export.go"))
    if not flags or not params:
        raise SourceError("history export: no flags or no query parameters found in the code")
    guide = "docs/DAILY_USE.md"
    sections = [s for s in re.split(r"^(?=## )", tree.read(guide), flags=re.M) if "./cmd/history-export" in s]
    for flag in flags:
        if not any(re.search(rf"(?<![\w-])-{re.escape(flag)}(?![\w-])", s) for s in sections):
            yield Finding("history-export", guide, 0, f"-{flag}",
                          f"the export section does not name the history-export flag -{flag}")
    doc = "docs/ARCHITECTURE.md"
    appendix = appendix_text(tree.read(doc))
    for route in ("export-preview", "export"):
        rows = re.findall(rf"^\|\s*`GET /learning-history/{route}\?([^`]*)`", appendix, re.M)
        for param in params:
            if not any(re.search(rf"(?:^|&){param}=", row) for row in rows):
                yield Finding("history-export", doc, 0, f"{route} {param}",
                              f"the Appendix A row of GET /learning-history/{route} does not list {param}=")


NEEDS_JSON = re.compile(r"browser[^.;。]{0,30}?(?:mutation|write)[^.;。]{0,60}?\bJSON\b|"
                        r"\bJSON\b[^.;。]{0,40}?browser[^.;。]{0,10}?(?:mutation|write)|浏览器[^。；]{0,12}?写[^。；]{0,30}?JSON", re.I)
SIGN_IN_FORM = re.compile(r"sign-?in|form-encoded|urlencoded|登录|表单", re.I)


def check_browser_json(tree):
    """While the boundary admits the sign-in page's form, "browser writes need JSON" must say so."""
    if "func signInForm(" not in tree.read("internal/transport/http/browser_boundary.go"):
        return
    for doc in tree.living_docs():
        for line, text, dated in dated_chunks(tree.read(doc)):
            m = NEEDS_JSON.search(text)
            if m and not dated and not SIGN_IN_FORM.search(text):
                yield Finding("browser-json", doc, line, m.group(0),
                              "says browser writes need JSON without naming the sign-in page's form, the one exception")


def check_status(tree):
    names = feature_names(tree)
    signs_in = any(r["path"].startswith("/auth/") for r in routes(tree))
    any_name = "(" + "|".join(re.escape(n) for n in names) + ")"
    start, end = r"(?<![A-Za-z0-9/_.-])", r"(?:\s+(?:v1|mode|section|page|support))?[`*）)]*"
    claims = (
        re.compile(rf"{start}{any_name}(?![A-Za-z]){end}\s+{NOT_DONE}", re.I),
        re.compile(rf"(?:not (?:yet )?implemented|no support for)[:：]?\s+{start}{any_name}(?![A-Za-z])", re.I),
        re.compile(rf"{any_name}[`*）) ]*[^。，,；;（(]{{0,6}}?{ZH_NOT_DONE}", re.I),
        re.compile(rf"{ZH_NOT_DONE}[:：]?\s*{any_name}", re.I),
    )
    deferred = re.compile(rf"{start}{any_name}(?![A-Za-z])[^().;:。；]{{0,60}}?\bdeferred\b", re.I)
    product = set(product_docs(tree))
    for doc in tree.living_docs():
        for line, text, dated in dated_chunks(tree.read(doc)):
            if not STATUS_WORDS.search(text):
                continue
            for sentence in re.split(r"(?<=[.;])\s+|(?<=[。；])", text):
                if not STATUS_WORDS.search(sentence):
                    continue
                for m in deferred.finditer(sentence):
                    yield Finding("deferred", doc, line, m.group(1).lower(),
                                  f"calls {m.group(1)} deferred, but it has registered routes")
                if doc not in product or dated:
                    continue
                for pattern in claims:
                    for m in pattern.finditer(sentence):
                        yield Finding("status", doc, line, m.group(1).lower(),
                                      f"says “{m.group(0)}”, but the feature has registered routes")
                m = signs_in and NO_AUTH.search(sentence)
                if m and not AUTH_QUALIFIER.search(sentence):
                    yield Finding("status", doc, line, m.group(0).lower(),
                                  f"says “{m.group(0)}” without saying that sign-in is optional (FLH_AUTH_MODE)")


# --------------------------------------------------------------------------- run

CHECKS = (check_blocks, check_counts, check_migration_table, check_reserved_migrations, check_readmes, check_appendix,
          check_providers, check_defaults, check_env, check_env_refs, check_route_refs, check_status, check_default_view,
          check_history_export, check_browser_json,
          check_compose_documented, check_demo_allowlist, check_links, check_toolchain, check_make, check_contracts)

# Checks a document may suppress for itself, next to the sentence, with a reason. Generated blocks,
# tables, parity and completeness checks cannot be allowed away.
ALLOWABLE = ("counts", "defaults", "deferred", "status", "route-refs", "env-refs", "paths", "toolchain", "provider-values")


def apply_allows(tree, findings):
    """Drop the findings a marker in the same document allows; report markers that allow nothing."""
    out, markers = [], []
    for doc in tree.living_docs() + [p for p in ENV_DOCS_EXTRA if tree.exists(p)]:
        raw = tree.read(doc, raw=True)
        text = raw if doc.endswith(".example") else re.sub(r"`[^`\n]*`", "", strip_fences(raw))
        for m in ALLOW.finditer(text):
            markers.append([doc, line_of(text, m.start()), m.group(1), m.group(2), m.group(3).strip(), False])
    for f in findings:
        hit = [x for x in markers if x[0] == f.file and x[2] == f.check and x[2] in ALLOWABLE and x[4]
               and fnmatch.fnmatchcase(f.key, x[3])]
        for x in hit:
            x[5] = True
        if not hit:
            out.append(f)
    for doc, line, check, key, reason, used in markers:
        if check not in ALLOWABLE:
            out.append(Finding("allow", doc, line, key, f"the {check!r} check cannot be allowed away"))
        elif not reason:
            out.append(Finding("allow", doc, line, key, "an allow marker needs a reason"))
        elif not used:
            out.append(Finding("allow", doc, line, key, f"stale marker: {check} no longer finds {key!r} here; remove it"))
    return out


def load_pending(tree):
    if not tree.exists(PENDING):
        return []
    try:
        entries = [json.loads(line) for line in tree.read(PENDING).split("\n")
                   if line.strip() and not line.lstrip().startswith("#")]
        for e in entries:
            if not all(isinstance(e.get(k), str) and e[k].strip() for k in ("check", "file", "key", "reason", "proposal")):
                raise ValueError(f"every entry needs check, file, key, reason and proposal: {e}")
    except (ValueError, KeyError, TypeError, AttributeError) as e:
        raise SourceError(f"{PENDING}: {e}")
    return entries


def run(tree):
    """(findings that fail, findings held by a pending entry)."""
    findings = apply_allows(tree, [f for check in CHECKS for f in check(tree)])
    entries = load_pending(tree)
    failing, held, used = [], [], set()
    for f in findings:
        match = next((i for i, e in enumerate(entries)
                      if (e["check"], e["file"], e["key"]) == (f.check, f.file, f.key)
                      and f.file.startswith(PENDING_ALLOWED)), None)
        if match is None:
            failing.append(f)
        else:
            used.add(match)
            held.append(f)
    for i, e in enumerate(entries):
        if not e["file"].startswith(PENDING_ALLOWED):
            failing.append(Finding("pending", PENDING, 0, e["key"],
                                   f"{e['file']} can be edited here; fix it instead of listing it"))
        elif i not in used:
            failing.append(Finding("pending", PENDING, 0, e["key"],
                                   f"stale entry: {e['check']} no longer finds {e['key']!r} in {e['file']}; remove it"))
    return failing, held


def show(f):
    where = f"{f.file}:{f.line}" if f.line else f.file
    return f"{where}: [{f.check}] {f.message}"


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("command", choices=("check", "generate"))
    ap.add_argument("--root", default=REPO, help="repository to read (default: this one)")
    a = ap.parse_args(argv)
    tree = Tree(a.root)
    try:
        if a.command == "generate":
            changed, problems = generate(tree)
            for doc in changed:
                print(f"updated {doc}")
            for p in problems:
                print(f"FINDING {p}")
            print(f"{len(changed)} file(s) updated")
            return 1 if problems else 0
        failing, held = run(tree)
    except SourceError as e:
        print(f"doc_facts: {e}", file=sys.stderr)
        return 2
    for f in held:
        print(f"PENDING {show(f)}")
    for f in failing:
        print(f"FINDING {show(f)}")
    print(f"doc_facts: {'OK' if not failing else f'{len(failing)} finding(s)'}"
          + (f" ({len(held)} pending an owner decision)" if held else ""))
    return 1 if failing else 0


if __name__ == "__main__":
    sys.exit(main())
