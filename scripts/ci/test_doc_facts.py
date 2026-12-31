"""doc_facts.py: each kind of drift fails `check`, and `check` writes nothing (standard library).

Every case copies the repository to a temporary directory, breaks one thing there, and asserts the
finding that appears because of it. Cases compare with the copy's findings before the change, so they
test the checker; whether the committed documents are clean is the `doc_facts.py check` CI step.
"""
import contextlib
import hashlib
import io
import json
import os
import shutil
import sys
import tempfile
import unittest

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import doc_facts  # noqa: E402

REPO = doc_facts.REPO
SKIP = shutil.ignore_patterns(".git", "node_modules", "dist", "bin", "data", "__pycache__", ".terraform", ".venv", ".env")


def setUpModule():
    global _TMP, TEMPLATE
    _TMP = tempfile.TemporaryDirectory(prefix="doc-facts-")
    TEMPLATE = os.path.join(_TMP.name, "template")
    shutil.copytree(REPO, TEMPLATE, ignore=SKIP, symlinks=True)


UNCHANGED = {}


def tearDownModule():
    _TMP.cleanup()


def digest(root):
    out = {}
    for base, _, files in os.walk(root):
        for f in files:
            path = os.path.join(base, f)
            with open(path, "rb") as fh:
                out[os.path.relpath(path, root)] = (hashlib.sha256(fh.read()).hexdigest(), os.stat(path).st_mtime_ns)
    return out


class Case(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(dir=_TMP.name)
        os.rmdir(self.root)
        shutil.copytree(TEMPLATE, self.root, symlinks=True)
        self.addCleanup(shutil.rmtree, self.root, True)
        self.tree = doc_facts.Tree(self.root)
        self.dirty = False

    def write(self, rel, text):
        self.dirty = True
        path = self.tree.path(rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(text)

    def edit(self, rel, old, new, count=1):
        text = self.tree.read(rel, raw=True)
        self.assertIn(old, text, f"{rel} no longer contains the text this case changes")
        self.write(rel, text.replace(old, new, count))

    def append(self, rel, text):
        self.write(rel, self.tree.read(rel, raw=True) + text)

    def findings(self, check):
        return {(f.file, f.key) for f in check(self.tree)}

    def added(self, check, change):
        if self.dirty:
            before = self.findings(check)
        else:
            before = UNCHANGED.get(check)
            if before is None:
                before = UNCHANGED[check] = self.findings(check)
        self.dirty = True  # `change` may delete or rewrite without write()
        change()
        return self.findings(check) - before


class Blocks(Case):
    def test_a_hand_edit_inside_a_block_fails_and_generate_restores_it(self):
        doc = "docs/ARCHITECTURE.md"
        doc_facts.generate(self.tree)
        good = self.tree.read(doc)
        self.assertNotIn((doc, "workbench-views"), self.findings(doc_facts.check_blocks))
        self.edit(doc, "| Mock Exam | `#/exam` |", "| Exam | `#/exam` |")
        self.assertIn((doc, "workbench-views"), self.findings(doc_facts.check_blocks))
        changed, problems = doc_facts.generate(self.tree)
        self.assertEqual((changed, problems), ([doc], []))
        self.assertEqual(self.tree.read(doc), good)

    def test_a_removed_marker_fails(self):
        doc = "web/README.md"
        new = self.added(doc_facts.check_blocks,
                         lambda: self.edit(doc, "<!-- doc-facts:end workbench-views -->", ""))
        self.assertIn((doc, "workbench-views"), new)

    def test_deleting_a_command_fails(self):
        new = self.added(doc_facts.check_blocks, lambda: shutil.rmtree(self.tree.path("cmd/history-export")))
        self.assertIn(("docs/ARCHITECTURE.md", "source-tree"), new)

    def test_a_new_package_with_a_comment_needs_only_generate(self):
        self.write("internal/zzz/zzz.go", "// Package zzz holds the zebra index. More text.\npackage zzz\n")
        new = self.findings(doc_facts.check_blocks)
        self.assertIn(("docs/ARCHITECTURE.md", "source-tree"), new)
        self.assertNotIn(("internal/zzz", "internal/zzz"), new)
        doc_facts.generate(self.tree)
        self.assertEqual(self.findings(doc_facts.check_blocks), set())
        self.assertRegex(self.tree.read("docs/ARCHITECTURE.md"), r"(?m)^internal/zzz +the zebra index$")

    def test_a_package_without_a_comment_fails(self):
        new = self.added(doc_facts.check_blocks, lambda: self.write("internal/zzz/zzz.go", "package zzz\n"))
        self.assertIn(("internal/zzz", "internal/zzz"), new)

    def test_a_new_migration_or_route_changes_the_generated_counts(self):
        def change():
            self.write("migrations/099_extra.sql", "-- x\n")
            doc = json.loads(self.tree.read(doc_facts.ROUTES))
            doc["routes"].append({"method": "POST", "path": "/brand-new", "write": True})
            self.write(doc_facts.ROUTES, json.dumps(doc))
        new = self.added(doc_facts.check_blocks, change)
        self.assertIn(("docs/ARCHITECTURE.md", "migration-count"), new)
        self.assertIn(("docs/ARCHITECTURE.md", "route-count"), new)

    def test_removing_a_view_fails_both_lists(self):
        new = self.added(doc_facts.check_blocks, lambda: self.edit(
            "web/src/workbenchViews.ts", '"notebook", "exam", "review", "inspector", "experiments"];',
            '"notebook", "review", "inspector", "experiments"];'))
        self.assertIn(("web/README.md", "workbench-views"), new)
        self.assertIn(("docs/ARCHITECTURE.md", "workbench-views"), new)


class Counts(Case):
    def injected(self, text, doc="docs/DEMO.md"):
        return self.added(doc_facts.check_counts, lambda: self.append(doc, f"\n## Zzz\n\n{text}\n"))

    def test_a_wrong_section_count_fails(self):
        new = self.added(doc_facts.check_counts,
                         lambda: self.edit("docs/QUICKSTART.md", "thirteen sections in", "twelve sections in"))
        self.assertEqual(new, {("docs/QUICKSTART.md", "twelve sections in")})

    def test_wrong_hand_written_numbers_fail(self):
        for text, key in (("The binary embeds 7 migrations.", "7 migrations"),
                          ("It serves 12 routes.", "12 routes"),
                          ("It serves twelve HTTP endpoints.", "twelve HTTP endpoints"),
                          ("The workbench has eight views.", "eight views"),
                          ("There are 3 Go commands.", "3 Go commands"),
                          ("There are 4 feature contracts.", "4 feature contracts"),
                          ("CI runs 2 Python tool suites.", "2 Python tool suites"),
                          ("**Home** names the nine learning sections.", "nine learning sections"),
                          ("The workbench has thirteen sections in five groups.", "sections in five groups"),
                          ("Migration `005` adds nine tables.", "Migration `005` adds nine tables"),
                          ("启动时检查 7 个迁移。", "7 个迁移"),
                          ("服务提供 12 条路由。", "12 条路由"),
                          ("主页列出九个学习板块。", "九个学习板块")):
            with self.subTest(text=text):
                before = self.tree.read("docs/DEMO.md")
                self.assertIn(("docs/DEMO.md", key), self.injected(text))
                self.write("docs/DEMO.md", before)

    def test_a_test_count_cannot_be_hand_written(self):
        for text, key in (("The web suite has 12 tests.", "12 tests"), ("Vitest: Tests 12 passed.", "Tests 12 passed"),
                          ("web 目录有 12 个测试。", "12 个测试")):
            with self.subTest(text=text):
                before = self.tree.read("web/README.md")
                self.assertIn(("web/README.md", key), self.injected(text, "web/README.md"))
                self.write("web/README.md", before)

    def test_true_numbers_and_single_items_pass(self):
        files = len(doc_facts.migrations(self.tree))
        count = len(doc_facts.routes(self.tree))
        self.assertEqual(self.injected(f"It has {files} migrations and {count} routes; add one migration."), set())

    def test_a_dated_record_passes(self):
        for text in ("On 2026-11-18 the run saw 7 migrations.", "## Run 20261118\n\nIt saw 7 migrations and 3 tests."):
            with self.subTest(text=text):
                self.assertEqual(self.injected(text), set())

    def test_the_staging_plan_migration_count_is_covered(self):
        doc = "deploy/aws/private-staging/AWS_STAGING_PLAN.md"
        now = f"{len(doc_facts.migrations(self.tree))} migrations checked at start"
        committed = self.tree.read(doc, raw=True)
        new = self.added(doc_facts.check_counts, lambda: self.edit(doc, now, "21 migrations checked at start"))
        self.assertEqual(new, {(doc, "21 migrations")})
        self.write(doc, committed)
        new = self.added(doc_facts.check_counts, lambda: self.write("migrations/099_extra.sql", "-- x\n"))
        self.assertIn(doc, {f for f, _ in new})


class Migrations(Case):
    def test_adding_a_migration_fails(self):
        new = self.added(doc_facts.check_migration_table,
                         lambda: self.write("migrations/099_extra.sql", "-- x\n"))
        self.assertEqual(new, {("docs/ARCHITECTURE.md", "099_extra")})

    def test_removing_a_migration_fails(self):
        new = self.added(doc_facts.check_migration_table,
                         lambda: os.remove(self.tree.path("migrations/022_vocabulary.sql")))
        self.assertEqual(new, {("docs/ARCHITECTURE.md", "022_vocabulary")})

    def test_removing_a_table_row_fails(self):
        row = next(l for l in self.tree.read("docs/ARCHITECTURE.md").split("\n") if l.startswith("| `021_"))
        new = self.added(doc_facts.check_migration_table, lambda: self.edit("docs/ARCHITECTURE.md", row + "\n", ""))
        self.assertEqual(new, {("docs/ARCHITECTURE.md", "021_listening_authored_scripts")})

    def test_calling_an_existing_migration_reserved_fails_in_both_languages(self):
        for text, key in (("\nMigrations `018`–`020` are reserved for later.\n", "018-020"),
                          ("\n迁移 021 预留给以后。\n", "021-021")):
            with self.subTest(text=text):
                new = self.added(doc_facts.check_reserved_migrations,
                                 lambda: self.append("docs/DEMO.md", text))
                self.assertEqual(new, {("docs/DEMO.md", key)})
                self.write("docs/DEMO.md", self.tree.read("docs/DEMO.md").replace(text, ""))

    def test_reserving_a_number_without_a_file_passes(self):
        new = self.added(doc_facts.check_reserved_migrations,
                         lambda: self.append("docs/DEMO.md", "\n`098` is reserved for practice storage.\n"))
        self.assertEqual(new, set())


class Readmes(Case):
    def changed(self, old, new, doc="README.zh-CN.md"):
        return self.added(doc_facts.check_readmes, lambda: self.edit(doc, old, new))

    def test_a_default_changed_in_one_language_fails(self):
        self.assertIn(("README.zh-CN.md", "settings"), self.changed("| `PORT` | `8080` |", "| `PORT` | `9090` |"))

    def test_a_command_changed_in_one_language_fails(self):
        self.assertIn(("README.zh-CN.md", "commands"), self.changed("make verify         #", "make check          #"))

    def test_a_link_or_capability_dropped_in_one_language_fails(self):
        self.assertIn(("README.zh-CN.md", "links"), self.changed("(LICENSE)", "(.env.example)"))
        self.assertIn(("README.zh-CN.md", "capabilities"), self.changed("- 保存学习 **Entry**", "保存学习 **Entry**"))

    def test_a_package_missing_from_either_layout_fails(self):
        new = self.added(doc_facts.check_readmes, lambda: self.write("internal/zzzpkg/z.go", "package zzzpkg\n"))
        self.assertEqual(new, {("README.md", "internal/zzzpkg"), ("README.zh-CN.md", "internal/zzzpkg")})

    def test_a_command_missing_from_a_layout_fails(self):
        new = self.changed("cmd/flh-migrate            ", "cmd/other                  ", "README.md")
        self.assertIn(("README.md", "cmd/flh-migrate"), new)


class Appendix(Case):
    def test_removing_a_documented_route_fails(self):
        route = ("docs/ARCHITECTURE.md", "GET /reading/preparations/{operation_id}")
        before = self.findings(doc_facts.check_appendix)
        self.assertNotIn(route, before, "the appendix must document this route for the case to mean anything")
        self.edit("docs/ARCHITECTURE.md", "`GET /reading/preparations/{key}`", "(removed)")
        self.assertIn(route, self.findings(doc_facts.check_appendix))

    def test_the_method_matters(self):
        self.assertIn(("POST", "/reading/lessons"), doc_facts.documented_routes("| `POST /reading/lessons` |"))
        self.assertNotIn(("GET", "/reading/lessons"), doc_facts.documented_routes("| `POST /reading/lessons` |"))

    def test_the_forms_the_appendix_uses_are_read(self):
        text = ("curl localhost:8080/healthz\n"
                "curl -X POST localhost:8080/entries/1/analysis \\\n  -d '{}'\n"
                "curl localhost:8080/captures \\\n  --data-binary @f.json\n"
                "| Endpoint (GET, also under `/api`) | Returns |\n| --- | --- |\n| `/x/concepts?q=` | y |\n")
        self.assertEqual(doc_facts.documented_routes(text), {
            ("GET", "/healthz"), ("POST", "/entries/{}/analysis"), ("POST", "/captures"), ("GET", "/x/concepts")})

    def test_a_new_route_in_the_inventory_fails(self):
        def change():
            doc = json.loads(self.tree.read(doc_facts.ROUTES))
            doc["routes"].append({"method": "GET", "path": "/brand-new/{id}"})
            self.write(doc_facts.ROUTES, json.dumps(doc))
        self.assertEqual(self.added(doc_facts.check_appendix, change),
                         {("docs/ARCHITECTURE.md", "GET /brand-new/{id}")})

    def test_headings_out_of_order_fail(self):
        new = self.added(doc_facts.check_appendix,
                         lambda: self.edit("docs/ARCHITECTURE.md", "### A.17 ", "### A.30 "))
        self.assertIn(("docs/ARCHITECTURE.md", "A.30"), new)


class Providers(Case):
    def test_values_come_from_the_config_package(self):
        values = doc_facts.provider_values(self.tree)
        self.assertEqual(values["READING_PROVIDER"], ["disabled", "openai", "anthropic"])
        self.assertEqual(values["SPEAKING_PROVIDER"], ["disabled", "openai", "anthropic"])
        self.assertEqual(values["SPEAKING_TRANSCRIPTION_PROVIDER"], ["disabled", "openai", "local"])

    def test_a_new_accepted_value_fails_every_reference_row(self):
        def change():
            self.edit("internal/config/reading.go", 'ReadingAnthropic ReadingProvider = "anthropic"',
                      'ReadingAnthropic ReadingProvider = "anthropic"\n\tReadingOther ReadingProvider = "other"')
            self.edit("internal/config/reading.go", "case ReadingDisabled:", "case ReadingOther:\n\tcase ReadingDisabled:")
        new = self.added(doc_facts.check_providers, change)
        self.assertIn(("docs/ARCHITECTURE.md", "READING_PROVIDER row"), new)

    def test_a_value_the_server_refuses_fails(self):
        for setting in ("READING_PROVIDER", "WRITING_PROVIDER", "SUGGESTION_PROVIDER"):
            with self.subTest(setting=setting):
                new = self.added(doc_facts.check_providers,
                                 lambda: self.append("docs/DEMO.md", f"\nSet `{setting}=gemini`.\n"))
                self.assertIn(("docs/DEMO.md", f"{setting}=gemini"), new)

    def test_naming_openai_without_anthropic_fails(self):
        for setting in ("READING_PROVIDER", "WRITING_PROVIDER", "SUGGESTION_PROVIDER"):
            with self.subTest(setting=setting):
                new = self.added(doc_facts.check_providers,
                                 lambda: self.append("docs/DEMO.md", f"\nOnly when `{setting}=openai` is set.\n"))
                self.assertIn(("docs/DEMO.md", f"{setting} anthropic"), new)

    def test_openai_only_prose_fails(self):
        new = self.added(doc_facts.check_providers, lambda: self.append(
            "docs/DEMO.md", "\nReading and Speaking features, which use OpenAI only.\n"))
        self.assertIn(("docs/DEMO.md", "READING_PROVIDER openai-only"), new)

    def test_both_readmes_are_checked(self):
        for doc in ("README.md", "README.zh-CN.md"):
            with self.subTest(doc=doc):
                new = self.added(doc_facts.check_providers, lambda: self.edit(
                    doc, next(l for l in self.tree.read(doc).split("\n") if l.startswith("| `SUGGESTION_PROVIDER`")),
                    "| `SUGGESTION_PROVIDER` | `disabled` | `openai` |"))
                self.assertIn((doc, "SUGGESTION_PROVIDER row"), new)


class Environment(Case):
    def test_an_undocumented_go_variable_fails(self):
        new = self.added(doc_facts.check_env, lambda: self.write(
            "internal/zzz/zzz.go", 'package zzz\nimport "os"\nvar V = os.Getenv("FLH_NOT_WRITTEN_DOWN")\n'))
        self.assertEqual(new, {("internal/zzz/zzz.go", "FLH_NOT_WRITTEN_DOWN")})

    def test_web_compose_and_tool_reads_are_seen(self):
        for rel, text in (("web/src/zzz.ts", "export const x = import.meta.env.VITE_FLH_ZZZ_ONE;\n"),
                          ("compose.zzz.yaml", "x: ${FLH_ZZZ_ONE}\n"),
                          ("tools/speaking/zzz.py", 'import os\nos.environ.get("FLH_ZZZ_ONE")\n')):
            with self.subTest(rel=rel):
                new = self.added(doc_facts.check_env, lambda: self.write(rel, text))
                self.assertEqual({k for _, k in new}, {"VITE_FLH_ZZZ_ONE" if "VITE" in text else "FLH_ZZZ_ONE"})
                os.remove(self.tree.path(rel))

    def test_a_line_in_env_example_records_it(self):
        self.write("internal/zzz/zzz.go", 'package zzz\nimport "os"\nvar V = os.Getenv("FLH_NOT_WRITTEN_DOWN")\n')
        self.append(".env.example", "\n# FLH_NOT_WRITTEN_DOWN=1\n")
        self.assertNotIn("FLH_NOT_WRITTEN_DOWN", {k for _, k in self.findings(doc_facts.check_env)})

    def test_every_exception_has_a_reason_and_is_needed(self):
        self.assertTrue(all(r.strip() for r in doc_facts.ENV_EXCEPTIONS.values()))
        self.addCleanup(doc_facts.ENV_EXCEPTIONS.pop, "FLH_NEVER_READ", None)
        doc_facts.ENV_EXCEPTIONS["FLH_NEVER_READ"] = "x"
        self.assertIn(("scripts/ci/doc_facts.py", "FLH_NEVER_READ"), self.findings(doc_facts.check_env))


class ComposeDocumented(Case):
    def test_a_forwarded_setting_the_release_guide_omits_fails(self):
        new = self.added(doc_facts.check_compose_documented, lambda: self.edit(
            "compose.yaml", "      SEMANTIC_SEARCH:", "      FLH_FORWARDED_ZZZ: x\n      SEMANTIC_SEARCH:"))
        self.assertEqual(new, {("docs/RELEASE.md", "FLH_FORWARDED_ZZZ")})


class Links(Case):
    def test_broken_link_anchor_and_path_fail(self):
        new = self.added(doc_facts.check_links, lambda: self.append(
            "docs/DEMO.md", "\n[a](NOPE.md) [b](RELEASE.md#no-such-heading) [c](#nope) `scripts/nope.py`\n"))
        self.assertEqual({k for _, k in new}, {"NOPE.md", "RELEASE.md#no-such-heading", "#nope", "scripts/nope.py"})

    def test_good_forms_pass(self):
        new = self.added(doc_facts.check_links, lambda: self.append(
            "docs/DEMO.md", "\n## Zzz `code`, (x) 中文\n\n[a](#zzz-code-x-中文) [b](https://example.org/x) "
                            "`scripts/ci/doc_facts.py:3` `scripts/ci/*.py`\n\n```text\n[no](NOPE.md)\n```\n"))
        self.assertEqual(new, set())

    def test_history_directories_are_not_scanned(self):
        def change():
            for d in ("plans", "validation", "history", "blog"):
                self.write(f"docs/{d}/zzz.md", "[a](NOPE.md)\n")
        self.assertEqual(self.added(doc_facts.check_links, change), set())


class ToolchainMakeContracts(Case):
    def test_go_mod_change_fails(self):
        new = self.added(doc_facts.check_toolchain, lambda: self.edit("go.mod", "\ngo 1.", "\ngo 9."))
        self.assertIn(("Dockerfile", "golang"), new)
        self.assertTrue(any(f == "README.md" for f, _ in new))

    def test_nvmrc_change_fails(self):
        new = self.added(doc_facts.check_toolchain, lambda: self.write(".nvmrc", "24.1.0\n"))
        self.assertIn(("Dockerfile", "node"), new)
        self.assertIn(("web/package.json", "engines"), new)

    def test_dockerfile_change_fails(self):
        new = self.added(doc_facts.check_toolchain,
                         lambda: self.edit("Dockerfile", "FROM golang:1.", "FROM golang:2."))
        self.assertEqual(new, {("Dockerfile", "golang")})

    def test_makefile_changes_fail(self):
        new = self.added(doc_facts.check_make, lambda: self.edit("Makefile", "\nvet:\n", "\nvett:\n"))
        self.assertIn(("Makefile", "vet"), new)
        self.assertTrue(any(f == "README.md" for f, _ in new))

    def test_a_command_verify_does_not_build_fails(self):
        new = self.added(doc_facts.check_make,
                         lambda: self.write("cmd/zzz/main.go", "package main\nfunc main() {}\n"))
        self.assertEqual(new, {("Makefile", "cmd/zzz")})

    def test_a_contract_file_without_a_row_fails_in_both_tables(self):
        new = self.added(doc_facts.check_contracts, lambda: self.write("docs/contracts/zzz.md", "# z\n"))
        self.assertEqual(new, {("AGENTS.md", "zzz.md"), ("docs/contracts/README.md", "zzz.md")})

    def test_a_contract_row_without_a_file_fails(self):
        new = self.added(doc_facts.check_contracts, lambda: os.remove(self.tree.path("docs/contracts/reading.md")))
        self.assertIn(("AGENTS.md", "reading.md"), new)

    def test_a_removed_agents_row_fails(self):
        row = next(l for l in self.tree.read("AGENTS.md").split("\n") if l.startswith("| [`reading.md`]"))
        new = self.added(doc_facts.check_contracts, lambda: self.edit("AGENTS.md", row + "\n", ""))
        self.assertEqual(new, {("AGENTS.md", "reading.md")})

    def test_a_feature_row_without_a_contract_file_that_links_one_fails(self):
        row = "| Zzz shell | `web/src/zzz.*` | [`workbench-ui.md`](workbench-ui.md) |"
        new = self.added(doc_facts.check_contracts,
                         lambda: self.append("docs/contracts/README.md", "\n" + row + "\n"))
        self.assertEqual(new, {("docs/contracts/README.md", "Zzz shell")})


class Status(Case):
    def injected(self, text, doc="README.md"):
        return self.added(doc_facts.check_status, lambda: self.append(doc, f"\n## Zzz\n\n{text}\n"))

    def test_calling_an_implemented_feature_deferred_fails(self):
        self.assertEqual(self.injected("Training and hybrid ranking remain deferred.", "docs/DEMO.md"),
                         {("docs/DEMO.md", "hybrid")})

    def test_calling_an_implemented_feature_missing_fails(self):
        for doc, text in (("README.md", "Mock Exam is not implemented."), ("README.md", "Speaking is not yet implemented."),
                          ("README.md", "Not yet implemented: Vocabulary."), ("README.zh-CN.md", "Mock Exam 未实现。"),
                          ("README.zh-CN.md", "模拟考试尚未实现。"), ("README.zh-CN.md", "尚未支持：写作。")):
            with self.subTest(text=text):
                before = self.tree.read(doc, raw=True)
                self.assertEqual({f for f, _ in self.injected(text, doc)}, {doc})
                self.write(doc, before)

    def test_saying_there_is_no_sign_in_fails(self):
        for doc, text in (("README.md", "The service has no authentication."), ("docs/DEMO.md", "The API is unauthenticated."),
                          ("README.zh-CN.md", "服务没有认证。"), ("README.zh-CN.md", "本服务不支持登录。")):
            with self.subTest(text=text):
                before = self.tree.read(doc, raw=True)
                self.assertEqual({f for f, _ in self.injected(text, doc)}, {doc})
                self.write(doc, before)

    def test_a_qualified_sentence_and_an_unbuilt_feature_pass(self):
        self.assertEqual(self.injected("With `FLH_AUTH_MODE=off` the service is unauthenticated. "
                                       "Review scheduling is not implemented. Prompt revisions are not implemented."), set())

    def test_without_sign_in_routes_the_claim_is_true(self):
        doc = json.loads(self.tree.read(doc_facts.ROUTES))
        doc["routes"] = [r for r in doc["routes"] if not r["path"].startswith("/auth/")]
        self.write(doc_facts.ROUTES, json.dumps(doc))
        self.assertEqual(self.injected("The service has no authentication."), set())


class DefaultViewAndDemo(Case):
    def test_a_wrong_default_view_fails(self):
        new = self.added(doc_facts.check_default_view,
                         lambda: self.append("docs/DEMO.md", "\nThe default view is still Concept Review.\n"))
        self.assertEqual(new, {("docs/DEMO.md", "Concept Review")})

    def test_the_right_default_view_passes_and_a_code_change_fails(self):
        self.assertEqual(self.added(doc_facts.check_default_view,
                                    lambda: self.append("docs/DEMO.md", "\nThe default view is Home.\n")), set())
        new = self.added(doc_facts.check_default_view, lambda: self.edit(
            "web/src/sectionAddress.ts", 'DEFAULT_VIEW: View = "home"', 'DEFAULT_VIEW: View = "today"'))
        self.assertIn(("docs/DEMO.md", "Home"), new)

    def test_other_wordings_of_a_wrong_default_view_fail(self):
        # The first two stood in living documents on 2026-11-30 while the check said OK.
        for doc, text, key in (
                ("docs/ARCHITECTURE.md", "- An unknown fragment opens Concept Review and is corrected in place.", "Concept Review"),
                ("docs/LOCAL_LEARNING_WORKFLOW.zh-CN.md", "- 打开工作台时默认显示 **概念审阅**（Concept Review），不是主页。", "概念审阅"),
                ("docs/DEMO.md", "An empty or unknown address opens the Knowledge Library.", "Knowledge Library"),
                ("docs/DEMO.md", "An unrecognised hash falls back to `review`.", "review"),
                ("docs/DEMO.md", "Concept Review is the default view.", "Concept Review"),
                ("docs/DEMO.md", "The workbench opens on Learning Records by default.", "Learning Records"),
                ("README.zh-CN.md", "未知的地址会打开概念审阅。", "概念审阅"),
                ("README.zh-CN.md", "默认视图是 `review`。", "review")):
            with self.subTest(text=text):
                before = self.tree.read(doc, raw=True)
                new = self.added(doc_facts.check_default_view, lambda: self.append(doc, f"\n{text}\n"))
                self.assertEqual(new, {(doc, key)})
                self.write(doc, before)

    def test_true_wordings_and_other_defaults_pass(self):
        text = ("\nAn empty fragment opens Home; an unknown one opens Home and is corrected in place. "
                "Concept Review is opened from the Curation group. Home is the default view. "
                "An unknown address opens `home`.\n\n打开工作台时默认显示 **主页**（Home）；概念审阅的地址是 `#/review`。\n\n"
                "**概念审阅** → **AI 建议**默认显示“此服务器未启用 AI 建议”。\n")
        self.assertEqual(self.added(doc_facts.check_default_view, lambda: self.append("docs/DEMO.md", text)), set())

    def test_the_demo_allowlist_matches_the_inventory_both_ways(self):
        doc = "docs/PUBLIC_DEMO.md"
        new = self.added(doc_facts.check_demo_allowlist,
                         lambda: self.edit(doc, "`/knowledge-library/demo`, ", ""))
        self.assertEqual(new, {(doc, "/knowledge-library/demo")})
        new = self.added(doc_facts.check_demo_allowlist,
                         lambda: self.edit(doc, "on `/healthz`, `/readyz`,", "on `/healthz`, `/readyz`, `/entries`,"))
        self.assertIn((doc, "/entries"), new)


class HistoryExportAndBrowserBoundary(Case):
    def test_every_command_flag_is_in_the_daily_guide(self):
        new = self.added(doc_facts.check_history_export,
                         lambda: self.edit("docs/DAILY_USE.md", "`-entry-texts`", "that flag", count=9))
        self.assertEqual(new, {("docs/DAILY_USE.md", "-entry-texts")})

    def test_a_new_flag_or_query_parameter_must_be_documented(self):
        self.assertEqual(self.added(doc_facts.check_history_export, lambda: (
            self.edit("cmd/history-export/main.go", 'fs.Bool("notes",', 'fs.Bool("zzz-extra",'),
            self.edit("internal/transport/http/history_export.go", '"vocabulary": &opts.Vocabulary', '"zzz_param": &opts.Vocabulary'))),
            {("docs/DAILY_USE.md", "-zzz-extra"), ("docs/ARCHITECTURE.md", "export zzz_param"),
             ("docs/ARCHITECTURE.md", "export-preview zzz_param")})

    def test_requiring_json_without_naming_the_sign_in_form_fails(self):
        for doc, text in (("docs/RELEASE.md", "Browser mutation bodies require `application/json`, otherwise `415`."),
                          ("docs/ARCHITECTURE.md", "It checks a JSON content type for browser mutations."),
                          ("docs/DEMO.md", "Every browser write must send JSON."),
                          ("README.zh-CN.md", "浏览器的写请求只接受 JSON。")):
            with self.subTest(text=text):
                before = self.tree.read(doc, raw=True)
                new = self.added(doc_facts.check_browser_json, lambda: self.append(doc, f"\n## Zzz\n\n{text}\n"))
                self.assertEqual({f for f, _ in new}, {doc})
                self.write(doc, before)

    def test_naming_the_exception_or_having_none_passes(self):
        text = "\nBrowser writes need a JSON body, except the sign-in page's form post.\n\n浏览器写请求只接受 JSON（登录页表单除外）。\n"
        self.assertEqual(self.added(doc_facts.check_browser_json, lambda: self.append("docs/DEMO.md", text)), set())
        new = self.added(doc_facts.check_browser_json, lambda: (
            self.edit("internal/transport/http/browser_boundary.go", "func signInForm(", "func removedForm("),
            self.append("docs/DEMO.md", "\nBrowser writes require JSON.\n")))
        self.assertEqual(new, set())


class Defaults(Case):
    def injected(self, doc, text):
        return self.added(doc_facts.check_defaults, lambda: self.append(doc, f"\n{text}\n"))

    def test_the_defaults_come_from_the_code(self):
        found = doc_facts.server_defaults(self.tree)
        self.assertEqual(found["PORT"], ("text", "8080"))
        self.assertEqual(found["OPENAI_TIMEOUT"], ("seconds", 8))
        self.assertEqual(found["SEMANTIC_BATCH_SIZE"], ("text", "32"))
        self.assertEqual(found["LISTENING_PLAYLIST_MAX_ITEMS"], ("text", "50"))
        self.assertEqual(found["FLH_AUTH_MODE"], ("text", "off"))
        self.assertEqual(found["FLH_AUTH_SESSION_TTL"], ("seconds", 12 * 3600))
        self.assertIsNone(found["LISTEN_HOST"])

    def test_a_changed_port_default_in_go_fails_every_place_that_states_it(self):
        new = self.added(doc_facts.check_defaults, lambda: self.edit(
            "internal/config/config.go", 'getenv("PORT", "8080")', 'getenv("PORT", "9090")'))
        files = {f for f, _ in new}
        self.assertTrue({"README.md", "README.zh-CN.md", "docs/ARCHITECTURE.md", "compose.yaml", ".env.example",
                         "Dockerfile"} <= files, files)

    def test_a_changed_duration_default_in_go_fails(self):
        new = self.added(doc_facts.check_defaults, lambda: self.edit(
            "internal/config/config.go", "defaultQdrantTimeout    = 5 * time.Second", "defaultQdrantTimeout    = 7 * time.Second"))
        self.assertIn(("docs/ARCHITECTURE.md", "QDRANT_TIMEOUT"), new)
        self.assertIn(("docs/SEMANTIC_SEARCH.md", "QDRANT_TIMEOUT=5 s"), new)

    def test_a_changed_table_cell_fails(self):
        for doc, old, new in (("docs/ARCHITECTURE.md", "| `PORT`               | `8080`", "| `PORT`               | `9090`"),
                              ("README.md", "| `PORT` | `8080` |", "| `PORT` | `9090` |"),
                              ("README.zh-CN.md", "| `DB_PATH` | `data/app.db` |", "| `DB_PATH` | `app.db` |"),
                              ("docs/ARCHITECTURE.md", "| `OPENAI_MODEL`       | _(none)_ ", "| `OPENAI_MODEL`       | `gpt` ")):
            with self.subTest(new=new):
                before = self.tree.read(doc, raw=True)
                self.assertIn(doc, {f for f, _ in self.added(doc_facts.check_defaults, lambda: self.edit(doc, old, new))})
                self.write(doc, before)

    def test_a_removed_port_row_fails(self):
        row = next(line for line in self.tree.read("README.md").split("\n") if line.startswith("| `PORT` |"))
        new = self.added(doc_facts.check_defaults, lambda: self.edit("README.md", row + "\n", ""))
        self.assertIn(("README.md", "PORT"), new)

    def test_compose_and_docker_defaults_fail(self):
        for rel, old, new in (("compose.yaml", "${FLH_HOST_PORT:-8080}", "${FLH_HOST_PORT:-9090}"),
                              ("compose.yaml", 'PORT: "8080"', 'PORT: "9090"'),
                              ("compose.yaml", "${AI_PROVIDER:-rule-based}", "${AI_PROVIDER:-openai}"),
                              ("compose.yaml", "${LISTENING_TIMEZONE:-UTC}", "${LISTENING_TIMEZONE:-CET}"),
                              ("Dockerfile", "ENV PORT=8080", "ENV PORT=9090"),
                              ("Dockerfile", "EXPOSE 8080", "EXPOSE 9090")):
            with self.subTest(new=new):
                before = self.tree.read(rel)
                self.assertTrue(self.added(doc_facts.check_defaults, lambda: self.edit(rel, old, new)))
                self.write(rel, before)

    def test_wrong_prose_defaults_fail(self):
        for text, key in (("`OPENAI_TIMEOUT` (default 9s) applies.", "OPENAI_TIMEOUT=9s"),
                          ("Optional: `SEMANTIC_BATCH_SIZE` (default 64).", "SEMANTIC_BATCH_SIZE=64"),
                          ("`READING_PROVIDER=openai` (default `openai`) works.", "READING_PROVIDER=openai"),
                          ("`FLH_AUTH_MODE` (`session`, the default, or `off`).", "FLH_AUTH_MODE=session"),
                          ("The default `AI_PROVIDER=openai` calls a model.", "AI_PROVIDER=openai"),
                          ("`WRITING_PROVIDER=openai`（默认）。", "WRITING_PROVIDER=openai"),
                          ("`FLH_AUTH_SESSION_TTL`, default `24h`.", "FLH_AUTH_SESSION_TTL=24h"),
                          ("`FLH_DATA_DIR` (default `./elsewhere`).", "FLH_DATA_DIR=./elsewhere")):
            with self.subTest(text=text):
                before = self.tree.read("docs/DEMO.md")
                self.assertIn(("docs/DEMO.md", key), self.injected("docs/DEMO.md", text))
                self.write("docs/DEMO.md", before)

    def test_right_prose_defaults_pass(self):
        self.assertEqual(self.injected(
            "docs/DEMO.md", "`READING_PROVIDER=openai` (default `disabled`) and `OPENAI_TIMEOUT` (default 8 s); "
            "`AI_PROVIDER=rule-based` (the default); `FLH_DATA_DIR` (default `data/release`)."), set())

    def test_the_release_guide_forwarding_list_is_checked(self):
        new = self.added(doc_facts.check_defaults, lambda: self.edit(
            "docs/RELEASE.md", "`AI_PROVIDER` (`rule-based`)", "`AI_PROVIDER` (`openai`)"))
        self.assertIn(("docs/RELEASE.md", "AI_PROVIDER=openai"), new)

    def test_the_env_template_is_checked(self):
        new = self.added(doc_facts.check_defaults,
                         lambda: self.edit(".env.example", "HTTP_READ_TIMEOUT=10", "HTTP_READ_TIMEOUT=30"))
        self.assertEqual(new, {(".env.example", "HTTP_READ_TIMEOUT")})

    def test_a_stale_local_port_fails(self):
        self.assertEqual(self.injected("README.md", "Open http://localhost:8099/ now."), {("README.md", "localhost:8099")})

    def test_an_unreadable_default_is_a_source_error(self):
        self.edit("internal/config/config.go", 'getenv("PORT", "8080")', "portFromSomewhere()")
        with self.assertRaises(doc_facts.SourceError):
            self.findings(doc_facts.check_defaults)


class Reverse(Case):
    def test_an_appendix_route_that_does_not_exist_fails(self):
        for text, key in (("`GET /reading/zzz`", "GET /reading/zzz"),
                          ("curl -X DELETE localhost:8080/healthz", "DELETE /healthz")):
            with self.subTest(text=text):
                before = self.tree.read("docs/ARCHITECTURE.md", raw=True)
                new = self.added(doc_facts.check_appendix,
                                 lambda: self.append("docs/ARCHITECTURE.md", f"\n{text}\n"))
                self.assertEqual(new, {("docs/ARCHITECTURE.md", key)})
                self.write("docs/ARCHITECTURE.md", before)

    def routes_added(self, doc, text):
        return self.added(doc_facts.check_route_refs, lambda: self.append(doc, f"\n{text}\n"))

    def test_a_document_naming_a_missing_route_fails(self):
        for doc, text, key in (("README.md", "Call `POST /flashcards`.", "POST /flashcards"),
                               ("docs/DEMO.md", "Call `DELETE /entries/{id}`.", "DELETE /entries/{id}"),
                               ("docs/RELEASE.md", "See `/listening/podcasts`.", "/listening/podcasts"),
                               ("web/README.md", "curl http://localhost:8080/api/exam/results", "GET /api/exam/results"),
                               ("tools/speaking/README.md", "It answers `GET /v2/nothing`.", "GET /v2/nothing")):
            with self.subTest(text=text):
                before = self.tree.read(doc, raw=True)
                self.assertIn((doc, key), self.routes_added(doc, text))
                self.write(doc, before)

    def test_real_routes_other_services_and_other_hosts_pass(self):
        self.assertEqual(self.routes_added("docs/DEMO.md",
            "`GET /api/entries/42/source`, `/knowledge-units/{id}/concept-*`, `/listening/*`, `GET /manifest` "
            "of the local service, `GET /` and\ncurl -fsSL https://github.com/a/b/releases/x"), set())

    def test_a_route_removed_from_the_server_fails_the_documents_that_name_it(self):
        def change():
            doc = json.loads(self.tree.read(doc_facts.ROUTES))
            doc["routes"] = [r for r in doc["routes"] if r["path"] != "/knowledge-library/hybrid-search"]
            self.write(doc_facts.ROUTES, json.dumps(doc))
        self.assertIn("docs/ARCHITECTURE.md", {f for f, _ in self.added(doc_facts.check_route_refs, change)})

    def test_a_document_naming_a_setting_nothing_reads_fails(self):
        for doc, text in (("README.md", "| `OPENAI_RETRIES` | `3` | retries |"),
                          ("README.md", "Set `LISTENING_RETRY_LIMIT` to retry."),
                          ("docs/DEMO.md", "Run `ZZZ_RETIRED_SWITCH=1 make run`."),
                          ("docs/DEMO.md", "```bash\nexport FLH_OLD_FLAG=1\n```"),
                          (".env.example", "# OPENAI_RETRIES=3"),
                          ("scripts/daily/daily.env.example", "FLH_OLD_FLAG=1")):
            with self.subTest(text=text):
                before = self.tree.read(doc, raw=True)
                new = self.added(doc_facts.check_env_refs, lambda: self.append(doc, f"\n{text}\n"))
                self.assertEqual({f for f, _ in new}, {doc})
                self.write(doc, before)

    def test_a_template_comment_naming_a_missing_file_or_an_unread_setting_fails(self):
        # F31A-004: .env.example named FLH_DICTIONARY_DIR and compose.dictionary.yaml, neither of which exists.
        for doc in (".env.example", "scripts/daily/daily.env.example"):
            with self.subTest(doc=doc):
                before = self.tree.read(doc, raw=True)
                new = self.added(doc_facts.check_env_refs, lambda: self.append(
                    doc, "\n# FLH_OLD_DIR (compose.retired.yaml only) is the host directory.\n"))
                self.assertEqual(new, {(doc, "FLH_OLD_DIR"), (doc, "compose.retired.yaml")})
                self.write(doc, before)

    def test_a_template_comment_naming_real_files_passes(self):
        new = self.added(doc_facts.check_env_refs, lambda: self.append(
            ".env.example", "\n# See docs/DICTIONARY.md and compose.yaml; FLH_DICTIONARY_FILE is read at start-up.\n"))
        self.assertEqual(new, set())

    def test_a_variable_the_code_stops_reading_fails(self):
        def change():
            for pattern in ("internal/**/*.go", "cmd/**/*.go", "compose*.yaml", "scripts/**/*.sh", "scripts/**/*.py",
                            "deploy/**/*", "tools/**/*.py"):
                for f in self.tree.glob(pattern):
                    path = self.tree.path(f)
                    if not os.path.isfile(path) or f.endswith(".md") or "doc_facts" in f:
                        continue
                    with open(path, "rb") as fh:
                        data = fh.read()
                    if b"YOUTUBE_TIMEOUT" in data:
                        with open(path, "wb") as fh:
                            fh.write(data.replace(b"YOUTUBE_TIMEOUT", b"YOUTUBE_DEADLINE"))
        self.assertIn(("docs/ARCHITECTURE.md", "YOUTUBE_TIMEOUT"), self.added(doc_facts.check_env_refs, change))

    def test_a_local_env_file_is_never_read(self):
        self.write(".env", "FLH_ONLY_IN_THE_LOCAL_ENV=1\n")
        code, anywhere = doc_facts.source_names(self.tree)
        self.assertNotIn("FLH_ONLY_IN_THE_LOCAL_ENV", anywhere)

    def test_a_shell_variable_the_document_defines_passes(self):
        new = self.added(doc_facts.check_env_refs, lambda: self.append(
            "docs/DEMO.md", '\n```bash\nTRIAL_ROOT=$(mktemp -d); ls "$TRIAL_ROOT"\n```\n'))
        self.assertEqual(new, set())


class Allow(Case):
    DOC = "docs/DEMO.md"

    def run_allow(self, text):
        self.append(self.DOC, f"\n## Zzz\n\n{text}\n")
        failing, _ = doc_facts.run(self.tree)
        return {(f.check, f.key) for f in failing if f.file == self.DOC}

    def test_a_marker_with_a_reason_allows_its_finding_only(self):
        found = self.run_allow('It saw 7 migrations and 12 routes.\n\n<!-- doc-facts:allow counts "7 migrations": a quote -->')
        self.assertEqual(found, {("counts", "12 routes")})

    def test_a_marker_without_a_reason_fails_and_allows_nothing(self):
        self.assertEqual(self.run_allow('It saw 7 migrations.\n\n<!-- doc-facts:allow counts "7 migrations": -->'),
                         {("counts", "7 migrations"), ("allow", "7 migrations")})

    def test_a_marker_that_matches_nothing_fails(self):
        self.assertEqual(self.run_allow('<!-- doc-facts:allow counts "6 routes": gone -->'), {("allow", "6 routes")})

    def test_structural_checks_cannot_be_allowed(self):
        self.assertIn(("allow", "source-tree"), self.run_allow('<!-- doc-facts:allow blocks "source-tree": no -->'))

    def test_a_marker_in_another_document_allows_nothing(self):
        self.append("docs/RELEASE.md", '\n<!-- doc-facts:allow counts "7 migrations": elsewhere -->\n')
        self.assertIn(("counts", "7 migrations"), self.run_allow("It saw 7 migrations."))

    def test_generate_keeps_markers(self):
        doc = "docs/ARCHITECTURE.md"
        before = self.tree.read(doc, raw=True)
        self.assertIn("doc-facts:allow", before)
        self.write(doc, before.replace("| Mock Exam | `#/exam` |", "| Exam | `#/exam` |", 1))
        doc_facts.generate(self.tree)
        self.assertEqual(self.tree.read(doc, raw=True), before)


class Pending(Case):
    ENTRY = {"check": "links", "file": "docs/contracts/reading.md", "key": "NOPE.md",
             "reason": "r", "proposal": "p"}

    def setUp(self):
        super().setUp()
        self.write(doc_facts.PENDING, "# comment\n\n" + json.dumps(self.ENTRY) + "\n")

    def keys(self, findings):
        return {(f.check, f.file, f.key) for f in findings}

    def test_a_listed_finding_is_held_and_an_applied_fix_makes_the_entry_fail(self):
        before = self.tree.read(self.ENTRY["file"])
        self.append(self.ENTRY["file"], "\n[a](NOPE.md)\n")
        failing, held = doc_facts.run(self.tree)
        self.assertIn(("links", self.ENTRY["file"], "NOPE.md"), self.keys(held))
        self.assertNotIn(("links", self.ENTRY["file"], "NOPE.md"), self.keys(failing))
        self.write(self.ENTRY["file"], before)
        failing, held = doc_facts.run(self.tree)
        self.assertIn(("pending", doc_facts.PENDING, "NOPE.md"), self.keys(failing))

    def test_a_file_this_checker_may_edit_cannot_be_listed(self):
        self.write(doc_facts.PENDING, json.dumps(dict(self.ENTRY, file="docs/DEMO.md")) + "\n")
        self.append("docs/DEMO.md", "\n[a](NOPE.md)\n")
        failing, held = doc_facts.run(self.tree)
        self.assertEqual(held, [])
        self.assertIn(("links", "docs/DEMO.md", "NOPE.md"), self.keys(failing))
        self.assertIn(("pending", doc_facts.PENDING, "NOPE.md"), self.keys(failing))

    def test_an_entry_without_a_reason_is_refused(self):
        self.write(doc_facts.PENDING, json.dumps(dict(self.ENTRY, reason=" ")) + "\n")
        with self.assertRaises(doc_facts.SourceError):
            doc_facts.run(self.tree)


class Wiring(unittest.TestCase):
    """The check runs where drift has to be caught: the CI `ci` job and `make verify`."""
    COMMAND = "python3 -B scripts/ci/doc_facts.py check"

    def read(self, rel):
        return doc_facts.Tree(REPO).read(rel)

    def test_the_ci_job_runs_the_check(self):
        job = self.read(".github/workflows/ci.yml").split("\n  ci:\n", 1)[1].split("\n  qdrant-integration:\n", 1)[0]
        self.assertRegex(job, rf"(?m)^        run: {self.COMMAND}$")

    def test_make_verify_runs_the_check(self):
        recipe = self.read("Makefile").split("\nverify:\n", 1)[1].split("\n\n", 1)[0]
        self.assertIn(f"\t{self.COMMAND}\n", recipe)


class CommandLine(Case):
    def main(self, *argv):
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            return doc_facts.main([*argv, "--root", self.root])

    def test_check_exits_nonzero_on_drift_and_writes_nothing(self):
        self.append("docs/DEMO.md", "\n[a](NOPE.md)\n")
        before = digest(self.root)
        self.assertEqual(self.main("check"), 1)
        self.assertEqual(digest(self.root), before)

    def test_an_unreadable_source_exits_2(self):
        os.remove(self.tree.path("Makefile"))
        self.assertEqual(self.main("check"), 2)


if __name__ == "__main__":
    unittest.main()
