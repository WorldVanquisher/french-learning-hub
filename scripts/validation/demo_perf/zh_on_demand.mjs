// The public demo's 简体中文 catalog on demand, in a real browser (R6-I18N-006).
//
//   CHROME=/path/to/chromium node zh_on_demand.mjs URL OUT_JSON
//
// URL serves a public demo package built from a tree with the on-demand catalog
// (scripts/demo/flh076/package.sh). Each case uses a new browser context (empty
// storage and cache), a 390x844 phone viewport and no throttling:
//   first-visit     English, and no request for the Chinese chunk;
//   first-switch    choosing 简体中文 requests the chunk once (held back 1.5 s by
//                   the test), keeps the English page with a "Loading 简体中文…"
//                   status meanwhile, then shows Chinese in place and stores it;
//   back-and-forth  en ↔ zh-CN afterwards with no further request;
//   failed-retry    the chunk request fails: English stays, an alert says so,
//                   nothing is stored; choosing 简体中文 again (the request now
//                   allowed) loads it — the browser does retry a failed import;
//   reload          a stored zh-CN choice renders Chinese after a reload and the
//                   English title never appears on the way;
//   boot-failure    a stored zh-CN choice whose chunk cannot load shows English
//                   with the alert, and the stored choice is kept.
// Page errors other than the deliberately failed chunk fail the case. Needs
// playwright-core next to this file (node_modules) and CHROME; loopback only.
import { chromium } from "playwright-core";
import { writeFileSync } from "node:fs";

const [url, out] = process.argv.slice(2);
if (!url || !out || !process.env.CHROME) {
  console.error("usage: CHROME=/path/to/chromium node zh_on_demand.mjs URL OUT_JSON");
  process.exit(2);
}
const EN_TITLE = "Knowledge Library";
const ZH_TITLE = "知识库";
const KEY = "flh.ui-locale.v1";
const CHUNK = /\/assets\/zh-CN-[\w-]+\.js$/;

const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox"] });
const version = browser.version();
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

async function context(storedLocale) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: "en-US" });
  if (storedLocale) await ctx.addInitScript(([k, v]) => {
    if (!sessionStorage.getItem("flh-test-seeded")) {
      localStorage.setItem(k, v);
      sessionStorage.setItem("flh-test-seeded", "1");
    }
  }, [KEY, storedLocale]);
  // Record every title the page ever shows, to prove no English flash.
  await ctx.addInitScript(() => {
    window.__titles = [];
    new MutationObserver(() => {
      const h = document.querySelector("h1");
      if (h && window.__titles[window.__titles.length - 1] !== h.textContent) window.__titles.push(h.textContent);
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  const page = await ctx.newPage();
  const chunkRequests = [];
  page.on("request", (r) => {
    if (CHUNK.test(new URL(r.url()).pathname)) chunkRequests.push(r.url());
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  return { ctx, page, chunkRequests, errors };
}
const ready = (page) => page.waitForSelector("#library-query:not([disabled])", { timeout: 30000 });
const title = (page) => page.locator("h1").first().textContent();
const select = (page) => page.locator("select:has(option[value='zh-CN'])").first();
const stored = (page) => page.evaluate((k) => localStorage.getItem(k), KEY);

async function run(name, fn) {
  const c = await context(name.startsWith("reload") || name.startsWith("boot") ? "zh-CN" : null);
  try {
    await fn(c);
    const unexpected = c.errors.filter((e) => !/dynamically imported module|Failed to fetch/i.test(e));
    check(`${name}: no page errors`, unexpected.length === 0, unexpected.join(" | "));
  } catch (e) {
    check(`${name}: completed`, false, String(e).slice(0, 300));
  } finally {
    await c.ctx.close();
  }
}

await run("first-visit", async ({ page, chunkRequests }) => {
  await page.goto(url);
  await ready(page);
  check("first-visit: English title", (await title(page)) === EN_TITLE);
  check("first-visit: html lang en", (await page.evaluate(() => document.documentElement.lang)) === "en");
  await page.waitForTimeout(1500);
  check("first-visit: Chinese chunk not requested", chunkRequests.length === 0, chunkRequests.join(","));
});

await run("first-switch", async ({ page, chunkRequests }) => {
  await page.route(CHUNK, async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await page.goto(url);
  await ready(page);
  await page.fill("#library-query", "brouillon");
  await select(page).selectOption("zh-CN");
  const status = page.getByRole("status").filter({ hasText: "Loading 简体中文…" });
  await status.waitFor({ timeout: 1000 });
  check("first-switch: loading status shown while the chunk is on its way", await status.isVisible());
  check("first-switch: page still English meanwhile", (await title(page)) === EN_TITLE);
  check("first-switch: selector busy", (await select(page).getAttribute("aria-busy")) === "true");
  await page.waitForFunction((t) => document.querySelector("h1")?.textContent === t, ZH_TITLE, { timeout: 15000 });
  check("first-switch: Chinese after the chunk", true);
  check("first-switch: one chunk request", chunkRequests.length === 1, String(chunkRequests.length));
  check("first-switch: search text kept (no remount)", (await page.inputValue("#library-query")) === "brouillon");
  check("first-switch: choice stored", (await stored(page)) === "zh-CN");
  check("first-switch: html lang zh-CN", (await page.evaluate(() => document.documentElement.lang)) === "zh-CN");
});

await run("back-and-forth", async ({ page, chunkRequests }) => {
  await page.goto(url);
  await ready(page);
  for (let i = 0; i < 3; i++) {
    await select(page).selectOption("zh-CN");
    await page.waitForFunction((t) => document.querySelector("h1")?.textContent === t, ZH_TITLE, { timeout: 15000 });
    await select(page).selectOption("en");
    await page.waitForFunction((t) => document.querySelector("h1")?.textContent === t, EN_TITLE, { timeout: 5000 });
  }
  check("back-and-forth: three round trips, one chunk request", chunkRequests.length === 1, String(chunkRequests.length));
  check("back-and-forth: English stored last", (await stored(page)) === "en");
});

await run("failed-retry", async ({ page, chunkRequests }) => {
  let fail = true;
  await page.route(CHUNK, (route) => (fail ? route.abort("internetdisconnected") : route.continue()));
  await page.goto(url);
  await ready(page);
  await select(page).selectOption("zh-CN");
  const alert = page.getByRole("alert").filter({ hasText: "简体中文 could not be loaded" });
  await alert.waitFor({ timeout: 10000 });
  check("failed-retry: alert shown", await alert.isVisible());
  check("failed-retry: English kept", (await title(page)) === EN_TITLE);
  check("failed-retry: selector back on English", (await select(page).inputValue()) === "en");
  check("failed-retry: nothing stored", (await stored(page)) === null);
  const before = chunkRequests.length;
  await page.waitForTimeout(1500);
  check("failed-retry: no automatic retry", chunkRequests.length === before, `${before} → ${chunkRequests.length}`);
  fail = false;
  await select(page).selectOption("zh-CN");
  await page.waitForFunction((t) => document.querySelector("h1")?.textContent === t, ZH_TITLE, { timeout: 15000 });
  check("failed-retry: explicit retry loads Chinese", true);
  check("failed-retry: alert gone", (await page.getByRole("alert").filter({ hasText: "could not be loaded" }).count()) === 0);
  check("failed-retry: choice stored after success", (await stored(page)) === "zh-CN");
});

await run("reload", async ({ page, chunkRequests }) => {
  await page.goto(url);
  await page.waitForFunction((t) => document.querySelector("h1")?.textContent === t, ZH_TITLE, { timeout: 30000 });
  await ready(page);
  const titles1 = await page.evaluate(() => window.__titles);
  check("reload: stored zh-CN shows Chinese on the first visit, English never shown", !titles1.includes(EN_TITLE), JSON.stringify(titles1));
  await page.reload();
  await page.waitForFunction((t) => document.querySelector("h1")?.textContent === t, ZH_TITLE, { timeout: 30000 });
  const titles2 = await page.evaluate(() => window.__titles);
  check("reload: after a reload still Chinese, English never shown", !titles2.includes(EN_TITLE), JSON.stringify(titles2));
  check("reload: selector on 简体中文", (await select(page).inputValue()) === "zh-CN");
  check("reload: chunk requested once per load", chunkRequests.length === 2, String(chunkRequests.length));
});

await run("boot-failure", async ({ page }) => {
  await page.route(CHUNK, (route) => route.abort("internetdisconnected"));
  await page.goto(url);
  await ready(page);
  check("boot-failure: English shown", (await title(page)) === EN_TITLE);
  check("boot-failure: alert shown", (await page.getByRole("alert").filter({ hasText: "简体中文 could not be loaded" }).count()) === 1);
  check("boot-failure: stored choice kept for the next visit", (await stored(page)) === "zh-CN");
});

await browser.close();
const failed = results.filter((r) => !r.ok).length;
writeFileSync(out, JSON.stringify({ schema: "flh_zh_on_demand_v1", url, browser: version, passed: results.length - failed, failed, results }, null, 1));
console.log(`${results.length - failed} PASS, ${failed} FAIL`);
process.exit(failed ? 1 : 0);
