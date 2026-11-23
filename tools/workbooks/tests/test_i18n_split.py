"""Tests of the catalog split (R6-WB-032/033): run from tools/workbooks with
python3 -B -m unittest discover -s tests. They read web/src/i18n and tests/fixtures/i18n_monolith
and write only temporary dirs.

The generator's behaviour is tested twice: on a fixed single-file fixture (always; R6-FIN-007, so
the tests keep running after the split has been applied to web/src/i18n) and on the real catalogs
while they are still single files."""

import shutil
import tempfile
import unittest
from pathlib import Path

from flh_workbooks import i18n_split as s
from flh_workbooks import model

I18N = model.ROOT / "web" / "src" / "i18n"
# 129 keys in all 65 namespaces of the single-file catalogs, cut from integ/v1.1.0 (see its README.md).
FIXTURE = Path(__file__).resolve().parent / "fixtures" / "i18n_monolith"


def monolithic(d):
    """The catalogs as single files (as on main before the split)."""
    return (d / "en.ts").exists() and not (d / "en").is_dir()


class SplitTheFixedFixture(unittest.TestCase):
    """The generator on a fixed single-file catalog: runs whatever layout web/src/i18n has."""
    SOURCE = FIXTURE

    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp())
        cls.order, cls.written = s.split(cls.SOURCE, cls.tmp / "out")

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp)

    def test_every_key_and_value_kept_byte_for_byte(self):
        self.assertEqual(s.verify(self.SOURCE, self.tmp / "out"), [])

    def test_one_module_per_namespace_and_language_plus_entries(self):
        self.assertGreater(len(self.order), 40)
        for loc in s.LOCALES:
            names = sorted(p.stem for p in (self.tmp / "out" / loc).glob("*.ts"))
            self.assertEqual(names, sorted(self.order), loc)
        self.assertEqual(len(self.written), 2 * len(self.order) + 3)

    def test_per_namespace_parity(self):
        problems, maps = s.parity(self.tmp / "out")
        self.assertEqual(problems, [])
        self.assertEqual(set(maps["en"]), set(maps["zh-CN"]))

    def test_zh_modules_are_typed_to_the_english_keys(self):
        app = (self.tmp / "out" / "zh-CN" / "app.ts").read_text(encoding="utf-8")
        self.assertIn('import type { messages as en } from "../en/app";', app)
        self.assertIn("export const messages: Record<keyof typeof en, string> = {", app)
        entry = (self.tmp / "out" / "zh-CN.ts").read_text(encoding="utf-8")
        self.assertIn("export const zhCN: Record<MessageKey, string> = {", entry)
        self.assertIn('import type { MessageKey } from "./en";', entry)

    def test_entries_keep_their_exported_names(self):
        en = (self.tmp / "out" / "en.ts").read_text(encoding="utf-8")
        self.assertIn("export const en = {", en)
        self.assertIn("export type MessageKey = keyof typeof en;", en)
        self.assertEqual(en.count("import { messages as ns_"), len(self.order))

    def test_deterministic(self):
        again = self.tmp / "again"
        s.split(self.SOURCE, again)
        for p in (self.tmp / "out").rglob("*.ts"):
            self.assertEqual(p.read_bytes(), (again / p.relative_to(self.tmp / "out")).read_bytes(), p.name)

    def test_verify_finds_a_changed_value_and_a_moved_key(self):
        bad = self.tmp / "bad"
        shutil.copytree(self.tmp / "out", bad)
        f = bad / "en" / "app.ts"
        t = f.read_text(encoding="utf-8")
        f.write_text(t.replace("French Learning Hub", "French Learning Hu8", 1), encoding="utf-8")
        self.assertTrue(any("values differ" in p for p in s.verify(self.SOURCE, bad)))
        # A key moved into another namespace's file.
        shutil.rmtree(bad)
        shutil.copytree(self.tmp / "out", bad)
        app = (bad / "zh-CN" / "app.ts").read_text(encoding="utf-8").split("\n")
        line = next(i for i, l in enumerate(app) if l.startswith('  "app.'))
        moved = app.pop(line)
        (bad / "zh-CN" / "app.ts").write_text("\n".join(app), encoding="utf-8")
        nav = (bad / "zh-CN" / "nav.ts").read_text(encoding="utf-8").replace("= {\n", "= {\n" + moved + "\n", 1)
        (bad / "zh-CN" / "nav.ts").write_text(nav, encoding="utf-8")
        problems = s.verify(self.SOURCE, bad)
        self.assertTrue(any("belongs in app.ts" in p for p in problems), problems)

    def test_parity_finds_a_key_missing_in_one_language(self):
        bad = self.tmp / "parity"
        shutil.copytree(self.tmp / "out", bad)
        f = bad / "zh-CN" / "common.ts"
        lines = f.read_text(encoding="utf-8").split("\n")
        drop = next(i for i, l in enumerate(lines) if l.startswith('  "common.'))
        del lines[drop]
        f.write_text("\n".join(lines), encoding="utf-8")
        problems, _ = s.parity(bad)
        self.assertIn("namespace common: en and zh-CN keys differ", problems)


class FixtureIsASingleFileCatalog(unittest.TestCase):
    def test_fixture_layout(self):
        self.assertTrue(monolithic(FIXTURE))
        _h, entries, _t = s.parse_monolith((FIXTURE / "en.ts").read_text(encoding="utf-8"), "en")
        self.assertGreater(len(s.group(entries)), 40)


@unittest.skipUnless(monolithic(I18N), "web/src/i18n is already split")
class SplitTheRealCatalogs(SplitTheFixedFixture):
    """The same tests on the real catalogs, while they are still single files."""
    SOURCE = I18N


class ParserRefusesWhatItDoesNotUnderstand(unittest.TestCase):
    def parse(self, body):
        return s.parse_monolith("export const en = {\n" + body + "\n} satisfies Record<string, string>;\n", "en")

    def test_accepts_the_catalog_format(self):
        _h, entries, _t = self.parse('  // a comment\n  "demo.a": "x \\"q\\"",\n  "demo.b":\n    "wrapped"')
        self.assertEqual([(e[0], e[1]) for e in entries], [(("// a comment",), "demo.a"), ((), "demo.b")])

    def test_refusals(self):
        for body in ['  "demo.a": `x`,', '  "demo.a": "x" + "y",', '  "demo.a": "x",\n  "demo.a": "y",', '  "nodot": "x",',
                     '  "demo.a": "x",\n  // trailing', '  "demo.a": "line\nbreak",', '  "my-ns.a": "x",']:
            with self.assertRaises(s.CatalogError, msg=body):
                entries = self.parse(body)[1]
                s.group(entries)

    def test_split_refuses_namespaces_that_differ_between_languages(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            (d / "en.ts").write_text('export const en = {\n  "demo.a": "x",\n  "demo.b": "y",\n} satisfies Record<string, string>;\n', encoding="utf-8")
            (d / "zh-CN.ts").write_text('import type { MessageKey } from "./en";\nexport const zhCN: Record<MessageKey, string> = {\n  "demo.a": "x",\n};\n', encoding="utf-8")
            with self.assertRaises(s.CatalogError):
                s.split(d, d / "out")
            self.assertFalse((d / "out").exists())


if __name__ == "__main__":
    unittest.main()
