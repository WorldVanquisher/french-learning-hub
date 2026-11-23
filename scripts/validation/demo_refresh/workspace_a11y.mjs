// Accessibility of the private workspace shell and the entry preview (R6-DEM-032).
//
//   CHROME=/path/to/chromium AXE=/path/to/axe.min.js node workspace_a11y.mjs URL OUT_DIR
//
// URL is a private workbench server built with VITE_FLH_PUBLIC_DEMO_URL set (so the
// entry preview has its link), on loopback with synthetic data. For a 1280 px desktop
// and a 390 px phone, in English and 简体中文:
//  axe       axe-core (WCAG 2.0/2.1 A and AA rules) on /?portal and on every workspace
//            section (#/home … #/experiments). A serious or critical violation in the
//            SHELL (the named section navigation, the skip control, the named
//            display-settings group, the page header) fails the run; the entry preview
//            is gated as a whole.
//            Violations inside a section's own content are reported per section and
//            rule for its owner. They are counted, but they are not this check's gate.
//  keyboard  from the top of #/home: the first Tab stop is the skip control, and Enter
//            on it moves focus to the section title. Tabbing then reaches every section
//            button in VIEWS order with a visible focus indicator (outline or box
//            shadow). Enter on a section button opens it: aria-pressed, address
//            #/<view>.
//  names     the section navigation is a named landmark; every section button and
//            settings control has an accessible name.
// The shell is found by role and accessible name, never by a style class, so the
// check survives a restyle (owner direction 2026-11-23).
// Read-only (GET only; any other request fails the run). Writes OUT_DIR/a11y.json.
// Exit 0 when the gate passes, 1 otherwise, 2 on a usage problem.
import { chromium } from "playwright-core";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [url, out] = process.argv.slice(2);
if (!url || !out || !process.env.CHROME || !process.env.AXE) {
  console.error("usage: CHROME=/path/to/chromium AXE=/path/to/axe.min.js node workspace_a11y.mjs URL OUT_DIR");
  process.exit(2);
}
mkdirSync(out, { recursive: true });
const base = url.replace(/\/?$/, "/");
const origin = new URL(base).origin;
const AXE = readFileSync(process.env.AXE, "utf8");
const VIEWS = ["home", "today", "records", "library", "listening", "reading", "writing", "speaking", "notebook", "exam", "review", "inspector", "experiments"];
// Accessible names of the shell (web/src/i18n/en.ts, zh-CN.ts: nav.label, ws.skip, ws.settings).
const NAMES = {
  en: { nav: "Workbench views", skip: "Skip to the section content", settings: "Display settings" },
  "zh-CN": { nav: "工作台视图", skip: "跳到本节内容", settings: "显示设置" },
};
const SIZES = [
  { size: "1280", width: 1280, height: 800, mobile: false },
  { size: "390", width: 390, height: 844, mobile: true },
];
const checks = [];
const findings = [];
const check = (name, ok, detail = "") => {
  const d = typeof detail === "string" ? detail : JSON.stringify(detail);
  checks.push({ name, ok: Boolean(ok), detail: d.slice(0, 400) });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `  ${d.slice(0, 400)}`}`);
};
const foreign = [];

async function axe(page, names) {
  await page.addScriptTag({ content: AXE });
  return page.evaluate(async (n) => {
    const inShell = (el) =>
      Boolean(el && (el.closest(`nav[aria-label="${n.nav}"]`) || el.closest(`[role="group"][aria-label="${n.settings}"]`) || el.closest("header") ||
        (el.tagName === "BUTTON" && el.textContent.trim() === n.skip)));
    const r = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] }, resultTypes: ["violations"] });
    return r.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      nodes: v.nodes.map((x) => ({ target: x.target.join(" "), shell: (() => { try { return inShell(document.querySelector(x.target.join(" "))); } catch { return false; } })() })),
    }));
  }, names);
}

const focusInfo = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return { tag: "body" };
    const s = getComputedStyle(el);
    const b = el.getBoundingClientRect();
    return {
      tag: el.tagName.toLowerCase(),
      cls: String(el.className || ""),
      view: el.getAttribute("data-view"),
      name: (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 40),
      ring: (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0) || (s.boxShadow && s.boxShadow !== "none"),
      visible: b.width > 0 && b.height > 0,
    };
  });

const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
try {
  for (const sz of SIZES) {
    for (const locale of ["en", "zh-CN"]) {
      const tag = `${locale}-${sz.size}`;
      const N = NAMES[locale];
      const context = await browser.newContext({ viewport: { width: sz.width, height: sz.height }, isMobile: sz.mobile, hasTouch: sz.mobile, deviceScaleFactor: sz.mobile ? 2 : 1, reducedMotion: "reduce" });
      await context.addInitScript((loc) => { try { localStorage.setItem("flh.ui-locale.v1", loc); } catch { /* unavailable */ } }, locale);
      await context.route("**/*", (route) => {
        const r = route.request();
        if (r.method() !== "GET" || !r.url().startsWith(origin)) { foreign.push(`${r.method()} ${r.url()}`); return route.abort(); }
        return route.continue();
      });
      const page = await context.newPage();
      page.on("pageerror", (e) => foreign.push(`page error: ${e.message}`));

      // Self-test: a nameless button injected into the rail must be reported as a shell violation.
      if (tag === "en-1280") {
        await page.goto(base + "#/home", { waitUntil: "networkidle" });
        await page.getByRole("navigation", { name: N.nav, exact: true }).waitFor({ timeout: 15000 }).catch(() => {});
        await page.evaluate((nav) => { const b = document.createElement("button"); b.type = "button"; document.querySelector(`nav[aria-label="${nav}"]`)?.appendChild(b); }, N.nav);
        const st = await axe(page, N);
        const hit = st.find((v) => v.id === "button-name" && ["serious", "critical"].includes(v.impact) && v.nodes.some((n) => n.shell));
        check("self-test: axe reports a nameless button injected into the rail as a shell violation", Boolean(hit), st.map((v) => v.id).join(","));
        await page.goto("about:blank");
      }
      // The entry preview.
      await page.goto(base + "?portal", { waitUntil: "networkidle" });
      const pv = await axe(page, N);
      const pvBad = pv.filter((v) => ["serious", "critical"].includes(v.impact));
      check(`${tag}: entry preview: no serious or critical axe violation`, pvBad.length === 0, pvBad.map((v) => `${v.id} (${v.impact}) ${v.nodes.map((n) => n.target).join(", ")}`).join("; "));
      for (const v of pv) findings.push({ tag, where: "portal", ...v });

      // Every section.
      let shellBad = [];
      for (const view of VIEWS) {
        await page.goto("about:blank");
        await page.goto(base + `#/${view}`, { waitUntil: "networkidle" });
        await page.waitForSelector(`button[data-view="${view}"][aria-pressed="true"]`, { timeout: 15000 }).catch(() => {});
        const vs = await axe(page, N);
        for (const v of vs) findings.push({ tag, where: view, ...v });
        shellBad = shellBad.concat(vs.filter((v) => ["serious", "critical"].includes(v.impact) && v.nodes.some((n) => n.shell)).map((v) => `${view}: ${v.id} ${v.nodes.filter((n) => n.shell).map((n) => n.target).join(", ")}`));
      }
      check(`${tag}: shell (rail/strip, skip, settings): no serious or critical axe violation on any of ${VIEWS.length} sections`, shellBad.length === 0, shellBad.join("; "));

      // Names and landmark.
      await page.goto("about:blank");
      await page.goto(base + "#/home", { waitUntil: "networkidle" });
      await page.waitForSelector('button[data-view="home"][aria-pressed="true"]', { timeout: 15000 }).catch(() => {});
      const names = await page.evaluate((n) => {
        const nav = document.querySelector(`nav[aria-label="${n.nav}"]`);
        const settings = document.querySelector(`[role="group"][aria-label="${n.settings}"]`);
        const skip = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === n.skip);
        const controls = [...(nav?.querySelectorAll("button") ?? []), ...(settings?.querySelectorAll("button, select") ?? [])];
        const unnamed = controls.filter((el) => !(el.getAttribute("aria-label") || el.textContent || "").trim() && !el.labels?.length);
        return { navName: nav?.getAttribute("aria-label") ?? null, settings: Boolean(settings), skip: Boolean(skip), buttons: nav?.querySelectorAll("button[aria-pressed]").length ?? 0, unnamed: unnamed.length };
      }, N);
      check(`${tag}: the section navigation is a named landmark; all ${names.buttons} section buttons and the settings have names`, Boolean(names.navName) && names.settings && names.skip && names.buttons === VIEWS.length && names.unnamed === 0, names);

      // Keyboard: skip control first, then the sections in order, each with a visible ring.
      await page.evaluate(() => { document.activeElement?.blur?.(); window.scrollTo(0, 0); });
      await page.keyboard.press("Tab");
      const first = await focusInfo(page);
      check(`${tag}: the first Tab stop is the skip control, with a visible focus ring`, first.tag === "button" && first.name === N.skip && first.ring && first.visible, first);
      await page.keyboard.press("Enter");
      const title = await focusInfo(page);
      check(`${tag}: Enter on the skip control moves focus to the section title`, /^h[12]$/.test(title.tag), title);
      await page.evaluate(() => { document.activeElement?.blur?.(); window.scrollTo(0, 0); });
      const order = [];
      const noRing = [];
      for (let i = 0; i < 60 && order.length < VIEWS.length; i++) {
        await page.keyboard.press("Tab");
        const f = await focusInfo(page);
        if (f.view) { order.push(f.view); if (!f.ring || !f.visible) noRing.push(f.view); }
      }
      check(`${tag}: Tab reaches every section button in VIEWS order`, JSON.stringify(order) === JSON.stringify(VIEWS), order);
      check(`${tag}: every section button shows a visible focus ring`, noRing.length === 0, noRing);
      await page.focus('button[data-view="library"]');
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => location.hash.startsWith("#/library"), null, { timeout: 10000 }).catch(() => {});
      const opened = await page.evaluate(() => ({ hash: location.hash, pressed: document.querySelector('button[data-view="library"]')?.getAttribute("aria-pressed") }));
      check(`${tag}: Enter on a section button opens it (aria-pressed, #/library)`, opened.pressed === "true" && opened.hash.startsWith("#/library"), opened);
      await context.close();
    }
  }
} finally {
  await browser.close();
}
check("only same-origin GETs, no page error", foreign.length === 0, foreign.slice(0, 5).join("; "));
const failed = checks.filter((c) => !c.ok).length;
const byRule = {};
for (const f of findings) {
  const k = `${f.where} | ${f.id} (${f.impact})`;
  byRule[k] = byRule[k] ?? { configs: 0, nodes: 0, shell: false };
  byRule[k].configs += 1;
  byRule[k].nodes += f.nodes.length;
  byRule[k].shell ||= f.nodes.some((n) => n.shell);
}
writeFileSync(join(out, "a11y.json"), JSON.stringify({ schema: "flh_workspace_a11y_v1", url: base, axe: "4.10.2", checks, findings_by_section_rule: byRule, findings }, null, 1) + "\n");
console.log("axe findings by section and rule (configs, nodes, in shell):");
for (const [k, v] of Object.entries(byRule).sort()) console.log(`  ${k}: ${v.configs} configs, ${v.nodes} nodes${v.shell ? ", SHELL" : ""}`);
console.log(`workspace a11y: ${checks.length - failed}/${checks.length} checks passed`);
process.exit(failed ? 1 : 0);
