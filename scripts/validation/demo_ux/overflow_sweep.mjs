// No horizontal scroll anywhere in the public demo (R6-DEM-016).
//
//   CHROME=/path/to/chromium node overflow_sweep.mjs URL OUT_DIR
//
// Visits every kind of public screen, freshly loaded from its address, and then
// the five-step guided tour clicked through. It does this at a 320 px and a 390 px
// phone (true phone emulation: isMobile, touch, DPR 2) and a 1280 px desktop,
// in English and 简体中文. On each screen it checks, against the DEVICE width,
// that:
//   - the document does not scroll sideways (root scrollWidth); and
//   - no rendered element ends past the device edge outside a horizontal
//     scroller.
// This is the same rule as accept_matrix.mjs. Under phone emulation the layout
// viewport grows to fit wide content, so `scrollWidth <= innerWidth` cannot fail:
// 421 px passed on a 390 px phone before R2.
// Self-test first: a 421 px block injected into a 390 px phone page must fail
// both checks, otherwise the run fails.
// Screens are reached by address and recognised by role and text only (a visible
// heading; the tour by its named navigation and buttons), never by a style class
// or colour, so the sweep survives a restyle of the demo (owner direction
// 2026-11-23: the demo will take the workspace's look).
// Read-only: only same-origin GETs are allowed; any other request fails the run.
// Writes OUT_DIR/overflow.json and a screenshot of every failing screen.
// Exit 0 when every check passed, 1 otherwise, 2 on a usage problem.
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [url, out] = process.argv.slice(2);
if (!url || !out || !process.env.CHROME) {
  console.error("usage: CHROME=/path/to/chromium node overflow_sweep.mjs URL OUT_DIR");
  process.exit(2);
}
mkdirSync(out, { recursive: true });
const base = url.replace(/\/?$/, "/");
const origin = new URL(base).origin;
const SIZES = [
  { size: "320", width: 320, height: 640, mobile: true },
  { size: "390", width: 390, height: 844, mobile: true },
  { size: "1280", width: 1280, height: 900, mobile: false },
];
const LOCALES = ["en", "zh-CN"];
// Every kind of public screen (docs/PUBLIC_DEMO.md "Supported addresses" and the
// R5 tour table): [what, address, the address the page settles on].
const EXAMPLES = ["en-train-de", "y-en", "il-faut-venir", "imparfait"];
const COMPARISONS = ["present-en-train-de", "imparfait-passe-compose", "depuis-pendant"];
const SCREENS = [
  ["start", "", ""],
  ...EXAMPLES.map((k) => [`example ${k}`, `#example=${k}`]),
  ...[1, 2, 3, 4].map((s) => [`walkthrough step ${s}`, `#example=en-train-de&step=${s}`]),
  ["analysis", "#analysis=en-train-de"],
  ["source of a unit", "#example=en-train-de&concept=14&unit=16"],
  ["keyword search", "#q=action+en+cours"],
  ["search, no match", "#q=zzzzqqq"],
  ...COMPARISONS.map((c) => [`comparison ${c}`, `#compare=${c}`]),
  ["comparison practice", "#compare=present-en-train-de&practice=1"],
  ["orphaned Concept", "#concept=11"],
  ["Concept not in the demo", "#concept=999"],
  ["unit not in the demo", "#concept=12&unit=999"],
  ["semantic preset", "#mode=semantic&preset=right-now"],
  ["hybrid preset", "#mode=hybrid&preset=right-now"],
  // A malformed link opens the start, with a notice (role status), and clears the address.
  ["malformed link", "#example=no-such-example", ""],
];
// The tour's controls by accessible name (web/src/i18n/en.ts, zh-CN.ts).
const TOUR = { en: { tour: "Guided tour", finish: "Finish the tour" }, "zh-CN": { tour: "导览", finish: "结束导览" } };

const checks = [];
const rows = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 300) });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `  ${detail}`}`);
};

const measure = (page, device) =>
  page.evaluate((dw) => {
    const inScroller = (el) => {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        if (/(auto|scroll)/.test(getComputedStyle(p).overflowX)) return true;
      }
      return false;
    };
    const all = [...document.querySelectorAll("body *")].filter((el) => {
      const b = el.getBoundingClientRect();
      return (b.width > 0 || b.height > 0) && b.right + window.scrollX > dw + 0.5 && !inScroller(el);
    });
    const leaf = all.filter((el) => !all.some((o) => o !== el && el.contains(o)));
    return {
      scrollWidth: document.documentElement.scrollWidth,
      wide: leaf.slice(0, 3).map((el) => `${el.tagName.toLowerCase()}${el.className ? "." + String(el.className).trim().split(/\s+/).join(".") : ""} “${(el.textContent || "").trim().slice(0, 40)}”`),
      wideCount: leaf.length,
      widestRight: Math.round(Math.max(0, ...leaf.map((el) => el.getBoundingClientRect().right + window.scrollX))),
    };
  }, device);

let foreign = [];
async function newPage(browser, sz, locale) {
  const context = await browser.newContext({ viewport: { width: sz.width, height: sz.height }, isMobile: sz.mobile, hasTouch: sz.mobile, deviceScaleFactor: sz.mobile ? 2 : 1, reducedMotion: "reduce" });
  await context.addInitScript((loc) => { try { localStorage.setItem("flh.ui-locale.v1", loc); } catch { /* storage may be unavailable */ } }, locale);
  await context.route("**/*", (route) => {
    const r = route.request();
    if (r.method() !== "GET" || !r.url().startsWith(origin)) {
      foreign.push(`${r.method()} ${r.url()}`);
      return route.abort();
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => foreign.push(`page error: ${e.message}`));
  return page;
}

async function fits(page, sz, tag, where) {
  const device = sz.mobile ? sz.width : await page.evaluate(() => document.documentElement.clientWidth);
  const m = await measure(page, device);
  const ok = m.scrollWidth <= device && m.wideCount === 0;
  rows.push({ tag, where, device, ...m, ok });
  check(`${tag}: ${where}: no horizontal scroll (scrollWidth ${m.scrollWidth} <= ${device}; ${m.wideCount} element(s) past the edge)`, ok, `${m.widestRight}px ${m.wide.join(", ")}`);
  if (!ok) await page.screenshot({ path: join(out, `${tag}-${where.replace(/[^a-z0-9]+/gi, "_")}.png`), fullPage: true });
}

const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
try {
  // Self-test: the checks must catch the old 421 px overflow on a 390 px phone.
  {
    const page = await newPage(browser, SIZES[1], "en");
    await page.goto(base, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: TOUR.en.tour, exact: true }).first().waitFor({ timeout: 15000 });
    await page.evaluate(() => {
      const d = document.createElement("div");
      d.style.cssText = "width:421px;height:10px";
      d.textContent = "self-test";
      document.body.appendChild(d);
    });
    const m = await measure(page, 390);
    check("self-test: a 421 px block on a 390 px phone is caught by both checks", m.scrollWidth > 390 && m.wideCount > 0, `scrollWidth ${m.scrollWidth}, ${m.wideCount} element(s)`);
    await page.context().close();
  }
  for (const sz of SIZES) {
    for (const locale of LOCALES) {
      const tag = `${locale}-${sz.size}`;
      const page = await newPage(browser, sz, locale);
      for (const [where, hash, settles] of SCREENS) {
        const final = settles ?? hash;
        await page.goto("about:blank");
        await page.goto(base + hash, { waitUntil: "networkidle" });
        const atAddress = await page.waitForFunction((h) => location.hash === h, final, { timeout: 15000 }).then(() => true, () => false);
        // Screens stay mounted while hidden: a VISIBLE heading must be there.
        const heading = await page
          .waitForFunction(() => [...document.querySelectorAll('h1, h2, h3, [role="heading"]')].some((e) => e.getClientRects().length && !e.closest("[hidden]") && getComputedStyle(e).visibility !== "hidden"), null, { timeout: 15000 })
          .then(() => true, () => false);
        const notice = where === "malformed link" ? (await page.getByRole("status").filter({ hasText: /\S/ }).count()) > 0 : true;
        check(`${tag}: ${where}: rendered (address ${final || "(start)"}, a visible heading${where === "malformed link" ? ", a notice" : ""})`, atAddress && heading && notice, hash);
        await fits(page, sz, tag, where);
      }
      // The guided tour, clicked through as a visitor would.
      await page.goto("about:blank");
      await page.goto(base, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: TOUR[locale].tour, exact: true }).first().click({ timeout: 15000 });
      const bar = page.getByRole("navigation", { name: TOUR[locale].tour, exact: true });
      for (let step = 1; step <= 5; step++) {
        await bar.waitFor({ timeout: 15000 }).catch(() => {});
        await page.waitForLoadState("networkidle");
        await fits(page, sz, tag, `tour step ${step}`);
        if (step < 5) {
          // "Next: <title>"; Playwright waits until the button is enabled.
          await bar.getByRole("button", { name: /^(Next: |下一步：)/ }).click({ timeout: 15000 }).catch((e) => check(`${tag}: tour step ${step}: Next works`, false, e.message));
        }
      }
      await page.context().close();
    }
  }
} finally {
  await browser.close();
}
check("only same-origin GETs, no page error", foreign.length === 0, foreign.slice(0, 5).join("; "));
const failed = checks.filter((c) => !c.ok).length;
writeFileSync(join(out, "overflow.json"), JSON.stringify({ schema: "flh_demo_overflow_sweep_v1", url: base, checks, rows }, null, 1) + "\n");
console.log(`overflow sweep: ${checks.length - failed}/${checks.length} checks passed`);
process.exit(failed ? 1 : 0);
