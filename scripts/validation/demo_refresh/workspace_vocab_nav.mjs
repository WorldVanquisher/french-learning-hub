// Workspace ↔ Vocabulary navigation: focus and address (R6-DEM-036).
//
//   CHROME=/path/to/chromium node workspace_vocab_nav.mjs URL OUT_DIR
//
// URL is a private workbench on loopback, seeded with scripts/demo/vocabulary/seed.py
// and at least one saved term. For a 1280 px desktop and a 390 px phone, in English
// and 简体中文, by keyboard:
//  open     #/home → focus "Open Vocabulary", Enter → address #/notebook, Notebook
//           pressed, "My vocabulary" shown, focus on the section title (not <body>:
//           the bug this check was written for);
//  source   a saved term's source opens by keyboard, and its "Back to the list"
//           returns focus to that term's button;
//  back     browser Back → #/home, Home pressed, focus on the section title;
//  forward  browser Forward → #/notebook, "My vocabulary" still shown, focus on
//           the title;
//  rail     the rail's Home button by keyboard → #/home, focus stays on the rail;
//  reload   a reload of #/notebook reopens the Notebook section.
// Elements are found by role, accessible name, text and address, never by a style
// class (owner direction 2026-11-23). Never leaves focus on <body>. Read-only except the GETs the pages make (any
// non-GET request fails the run). Writes OUT_DIR/vocab-nav.json.
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [url, out] = process.argv.slice(2);
if (!url || !out || !process.env.CHROME) {
  console.error("usage: CHROME=/path/to/chromium node workspace_vocab_nav.mjs URL OUT_DIR");
  process.exit(2);
}
mkdirSync(out, { recursive: true });
const base = url.replace(/\/?$/, "/");
const origin = new URL(base).origin;
// Exact interface text (web/src/i18n/en.ts and zh-CN.ts).
const T = {
  en: { nav: "Workbench views", open: "Open Vocabulary", mine: "My vocabulary", home: "Learning home", notebook: "Mistake Notebook", back: "← Back to my vocabulary", source: "Open the source of " },
  "zh-CN": { nav: "工作台视图", open: "打开词汇", mine: "我的词汇", home: "学习主页", notebook: "错题本", back: "← 返回我的词汇", source: "打开 " },
};
const checks = [];
const check = (name, ok, detail = "") => {
  const d = typeof detail === "string" ? detail : JSON.stringify(detail);
  checks.push({ name, ok: Boolean(ok), detail: d.slice(0, 300) });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `  ${d.slice(0, 300)}`}`);
};
const foreign = [];

const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
try {
  for (const sz of [{ size: "1280", width: 1280, height: 800, mobile: false }, { size: "390", width: 390, height: 844, mobile: true }]) {
    for (const locale of ["en", "zh-CN"]) {
      const tag = `${locale}-${sz.size}`;
      const context = await browser.newContext({ viewport: { width: sz.width, height: sz.height }, isMobile: sz.mobile, hasTouch: sz.mobile, deviceScaleFactor: sz.mobile ? 2 : 1, reducedMotion: "reduce" });
      await context.addInitScript((loc) => { try { localStorage.setItem("flh.ui-locale.v1", loc); } catch { /* unavailable */ } }, locale);
      await context.route("**/*", (route) => {
        const r = route.request();
        if (r.method() !== "GET" || !r.url().startsWith(origin)) { foreign.push(`${r.method()} ${r.url()}`); return route.abort(); }
        return route.continue();
      });
      const page = await context.newPage();
      page.on("pageerror", (e) => foreign.push(`page error: ${e.message}`));
      const L = T[locale];
      const state = () =>
        page.evaluate(([mineLabel, navLabel]) => {
          const nav = document.querySelector(`nav[aria-label="${navLabel}"]`);
          const a = document.activeElement;
          const shown = (el) => Boolean(el && el.offsetParent !== null);
          const h1 = [...document.querySelectorAll('h1[tabindex="-1"]')].find(shown);
          return {
            hash: location.hash,
            pressed: nav?.querySelector('button[aria-pressed="true"]')?.getAttribute("data-view") ?? null,
            focus: !a || a === document.body ? "body" : a === h1 ? "title" : nav?.contains(a) ? `rail:${a.getAttribute("data-view")}` : `${a.tagName.toLowerCase()}:${(a.getAttribute("aria-label") || a.textContent || "").trim().slice(0, 60)}`,
            title: h1?.textContent?.trim() ?? null,
            mine: [...document.querySelectorAll('[role="region"], section')].some((r) => {
              if (!shown(r)) return false;
              const byId = r.getAttribute("aria-labelledby");
              const name = r.getAttribute("aria-label") ?? (byId ? document.getElementById(byId)?.textContent?.trim() : null);
              return name === mineLabel;
            }),
          };
        }, [L.mine, L.nav]);
      const settle = async (pred, ms = 8000) => {
        const end = Date.now() + ms;
        let s = await state();
        while (!pred(s) && Date.now() < end) { await page.waitForTimeout(100); s = await state(); }
        return s;
      };
      // The labels come from the page itself (its catalog), so both languages use the same steps.
      await page.goto(base + "#/home", { waitUntil: "networkidle" });
      await page.getByRole("navigation", { name: L.nav, exact: true }).locator('button[aria-pressed="true"][data-view="home"]').waitFor({ timeout: 15000 });
      const homeTitle = (await state()).title;
      check(`${tag}: Home's title is ${L.home}`, homeTitle === L.home, homeTitle);
      const openBtn = page.getByRole("button", { name: L.open, exact: true });
      const openCount = await openBtn.count();
      check(`${tag}: Home offers the Vocabulary action`, openCount === 1, { openCount });
      await openBtn.focus();
      await page.keyboard.press("Enter");
      const opened = await settle((s) => s.hash === "#/notebook" && s.mine && s.focus !== "body");
      check(`${tag}: Enter on Home's Vocabulary action opens #/notebook with My vocabulary shown and focus on the section title (not <body>)`, opened.hash === "#/notebook" && opened.pressed === "notebook" && opened.mine && opened.focus === "title", opened);
      const notebookTitle = opened.title;
      check(`${tag}: the Notebook's title is ${L.notebook}`, notebookTitle === L.notebook, notebookTitle);

      // A term's source, by keyboard, and back to the same button.
      const target = page.locator(`li[data-concept] button[aria-label^="${L.source}"]`).first();
      const label = await target.getAttribute("aria-label", { timeout: 8000 }).catch(() => null);
      await target.focus().catch(() => {});
      await page.keyboard.press("Enter");
      const back = page.getByRole("button", { name: L.back, exact: true });
      const inSource = await back.waitFor({ timeout: 8000 }).then(() => true, () => false);
      if (inSource) {
        await back.focus();
        await page.keyboard.press("Enter");
      }
      const returned = await settle((s) => label !== null && s.focus === `button:${label.slice(0, 60)}`);
      check(`${tag}: a term's source opens by keyboard, and Back to the list returns focus to that term's button`, inSource && label !== null && returned.focus === `button:${label.slice(0, 60)}`, { label, returned, inSource });

      await page.goBack();
      const b1 = await settle((s) => s.hash === "#/home" && s.focus !== "body");
      check(`${tag}: browser Back returns to #/home (Home pressed) with focus on its title`, b1.hash === "#/home" && b1.pressed === "home" && b1.focus === "title" && b1.title === homeTitle, b1);
      await page.goForward();
      const f1 = await settle((s) => s.hash === "#/notebook" && s.focus !== "body");
      check(`${tag}: browser Forward returns to #/notebook, My vocabulary still shown, focus on its title`, f1.hash === "#/notebook" && f1.pressed === "notebook" && f1.mine && f1.focus === "title" && f1.title === notebookTitle, f1);

      await page.getByRole("navigation", { name: L.nav, exact: true }).locator('button[data-view="home"]').focus();
      await page.keyboard.press("Enter");
      const r1 = await settle((s) => s.hash === "#/home");
      check(`${tag}: the rail's Home button by keyboard opens #/home and keeps focus on the rail`, r1.hash === "#/home" && r1.pressed === "home" && r1.focus === "rail:home", r1);

      await page.goto(base + "#/notebook", { waitUntil: "networkidle" });
      await page.reload({ waitUntil: "networkidle" });
      const rl = await settle((s) => s.pressed === "notebook");
      check(`${tag}: a reload of #/notebook reopens the Notebook section`, rl.hash === "#/notebook" && rl.pressed === "notebook", rl);
      await context.close();
    }
  }
} finally {
  await browser.close();
}
check("only GETs to the workbench, no page error", foreign.length === 0, foreign.slice(0, 5).join("; "));
const failed = checks.filter((c) => !c.ok).length;
writeFileSync(join(out, "vocab-nav.json"), JSON.stringify({ schema: "flh_workspace_vocab_nav_v1", url: base, checks }, null, 1) + "\n");
console.log(`workspace vocabulary navigation: ${checks.length - failed}/${checks.length} checks passed`);
process.exit(failed ? 1 : 0);
