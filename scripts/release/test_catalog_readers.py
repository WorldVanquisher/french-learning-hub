"""The browser walkthroughs' catalog reader works on both catalog layouts (R6 review finding 3).

scripts/validation/learning_day/walkthrough.mjs reads the UI catalogs mounted at /i18n to know
the copy it must find on the page. Before the R6-WB-032 split the catalogs were one file per
locale; after it, <locale>.ts only imports web/src/i18n/<locale>/<ns>.ts. The reader block between
`catalog-reader:begin` and `catalog-reader:end` is run here with Node on a single-file fixture, a
split fixture and this tree's own catalogs; a layout with no keys must throw, never yield an
empty catalog. Skipped when `node` is not on PATH.
"""
import json
import os
import shutil
import subprocess
import tempfile
import unittest

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
WALK = os.path.join(REPO, "scripts", "validation", "learning_day", "walkthrough.mjs")
I18N = os.path.join(REPO, "web", "src", "i18n")
NODE = shutil.which("node")

# Run the reader block alone: same text as the walkthrough, fs and process passed in.
HARNESS = r"""
const fs = require("node:fs");
const src = fs.readFileSync(process.argv[1], "utf8");
const a = src.indexOf("// catalog-reader:begin"), b = src.indexOf("// catalog-reader:end");
if (a < 0 || b < a) throw new Error("reader markers not found");
const make = new Function("fs", "process", src.slice(a, b) + "\nreturn { catalog, catalogText };");
const { catalog } = make(fs, process);
const out = {};
for (const locale of ["en", "zh-CN"]) {
  try {
    const T = catalog(locale);
    const probe = JSON.parse(process.argv[2]);
    out[locale] = { ok: true, values: Object.fromEntries(probe.map(([k, v]) => {
      try { return [k, T(k, v)]; } catch (e) { return [k, "ERROR " + e.message]; }
    })) };
  } catch (e) {
    out[locale] = { ok: false, error: e.message };
  }
}
process.stdout.write(JSON.stringify(out));
"""

EN = {"a.one": "One {n}", "a.two": "Two", "b.long": "A long message that the formatter wrapped"}
ZH = {"a.one": "一 {n}", "a.two": "二", "b.long": "被换行的长消息"}


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(text)


def entries(msgs):
    # b.long is written the way prettier wraps a long message: "key":\n    "text",
    return "".join(f'  "{k}":\n    {json.dumps(v, ensure_ascii=False)},\n' if k == "b.long"
                   else f'  "{k}": {json.dumps(v, ensure_ascii=False)},\n' for k, v in msgs.items())


def single(d):
    write(os.path.join(d, "en.ts"), "export const en = {\n" + entries(EN) + "} satisfies Record<string, string>;\n")
    write(os.path.join(d, "zh-CN.ts"), 'import type { MessageKey } from "./en";\n'
          "export const zhCN: Record<MessageKey, string> = {\n" + entries(ZH) + "};\n")


def split(d, with_modules=True):
    for loc, msgs in (("en", EN), ("zh-CN", ZH)):
        spaces = sorted({k.split(".")[0] for k in msgs})
        write(os.path.join(d, f"{loc}.ts"), "".join(f'import {{ messages as ns_{n} }} from "./{loc}/{n}";\n' for n in spaces)
              + "export const messages = {\n" + "".join(f"  ...ns_{n},\n" for n in spaces) + "};\n")
        if with_modules:
            for n in spaces:
                write(os.path.join(d, loc, f"{n}.ts"), "export const messages = {\n"
                      + entries({k: v for k, v in msgs.items() if k.startswith(n + ".")}) + "} satisfies Record<string, string>;\n")
            # a generated test module beside the namespaces is not a catalog
            write(os.path.join(d, loc, "catalogKeys.test.ts"), '  "z.fake": "not a message",\n')


@unittest.skipUnless(NODE, "node is not on PATH")
class LearningDayCatalogReader(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="catalog-readers-")

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def read(self, i18n_dir, probe):
        env = dict(os.environ, I18N_DIR=i18n_dir)
        p = subprocess.run([NODE, "-e", HARNESS, WALK, json.dumps(probe)], env=env,
                           capture_output=True, text=True, timeout=60)
        self.assertEqual(p.returncode, 0, p.stderr)
        return json.loads(p.stdout)

    def expect_fixture(self, d):
        got = self.read(d, [["a.one", {"n": 3}], ["b.long", {}], ["z.fake", {}]])
        self.assertEqual(got["en"]["values"]["a.one"], "One 3")
        self.assertEqual(got["zh-CN"]["values"]["a.one"], "一 3")
        self.assertEqual(got["en"]["values"]["b.long"], EN["b.long"])
        self.assertEqual(got["zh-CN"]["values"]["b.long"], ZH["b.long"])
        self.assertEqual(got["en"]["values"]["z.fake"], "ERROR missing z.fake")

    def test_single_file_layout(self):
        d = os.path.join(self.tmp, "single")
        single(d)
        self.expect_fixture(d)

    def test_split_layout(self):
        d = os.path.join(self.tmp, "split")
        split(d)
        self.expect_fixture(d)

    def test_no_keys_is_an_error(self):
        d = os.path.join(self.tmp, "index-only")
        split(d, with_modules=False)
        got = self.read(d, [])
        for loc in ("en", "zh-CN"):
            self.assertFalse(got[loc]["ok"])
            self.assertIn(f"no message keys found for {loc}", got[loc]["error"])

    def test_this_trees_catalogs(self):
        # Whatever layout the tree has now: same keys in both locales, real values, placeholders kept.
        got = self.read(I18N, [["nav.review", {}], ["action.open", {"label": "X"}]])
        for loc in ("en", "zh-CN"):
            self.assertTrue(got[loc]["ok"], got[loc])
            for k, v in got[loc]["values"].items():
                self.assertFalse(v.startswith("ERROR"), f"{loc} {k}: {v}")
        self.assertEqual(got["en"]["values"]["action.open"], "X…")


if __name__ == "__main__":
    unittest.main()
