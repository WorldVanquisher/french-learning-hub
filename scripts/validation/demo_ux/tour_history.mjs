// The five-step guided tour: each step's link, and browser Back/Forward (R6-DEM-017).
//
//   CHROME=/path/to/chromium node tour_history.mjs URL OUT_DIR
//
// For a 390 px phone and a 1280 px desktop, in English and 简体中文:
//  links    each step's documented address (docs/PUBLIC_DEMO.md, R5 tour table),
//           opened fresh, shows that step's screen. The tour bar is page memory,
//           so a shared link opens the screen WITHOUT the bar;
//  forward  "Guided tour", then Next four times: each step has its address and
//           the bar names the step ("… N … 5 …");
//  back     browser Back four times walks steps 4, 3, 2, 1 (address, bar and
//           screen); a fifth Back reaches the start screen, where the bar says
//           the visitor left the tour's path and offers to resume it;
//  forward  browser Forward five times returns through steps 1 to 5;
//  history  the tour adds exactly one history entry per step.
// Elements are found by role, accessible name, text and address only, never by a
// style class or colour, so the check survives a restyle of the demo (owner
// direction 2026-11-23: the demo will take the workspace's look).
// Read-only: only same-origin GETs, no page error. Writes OUT_DIR/tour.json.
// Exit 0 when every check passed, 1 otherwise, 2 on a usage problem.
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [url, out] = process.argv.slice(2);
if (!url || !out || !process.env.CHROME) {
  console.error("usage: CHROME=/path/to/chromium node tour_history.mjs URL OUT_DIR");
  process.exit(2);
}
mkdirSync(out, { recursive: true });
const base = url.replace(/\/?$/, "/");
const origin = new URL(base).origin;
// Interface text (web/src/i18n/en.ts, zh-CN.ts) and the synthetic fixture's French
// text (scripts/demo/flh073/fixtures/catalog.json), which is the same in both languages.
const L = {
  en: { tour: "Guided tour", start: "Guided tour", finish: "Finish the tour", resume: "Return to the tour", practice: "Which form completes the example?" },
  "zh-CN": { tour: "导览", start: "导览", finish: "结束导览", resume: "回到导览", practice: "哪个形式能补全例句？" },
};
// What shows that a step's screen is there: the learner's French question (steps 1, 2),
// the rule's wording (3), the search box holding the example's query (4), the retry's
// question heading (5).
const STEPS = [
  { n: 1, hash: "#example=en-train-de", screen: { text: "je suis cuisinant" } },
  { n: 2, hash: "#analysis=en-train-de", screen: { text: "je suis cuisinant" } },
  { n: 3, hash: "#example=en-train-de&concept=14&unit=16", screen: { text: "être en train de" } },
  { n: 4, hash: "#q=action+en+cours", screen: { searchbox: "action en cours" } },
  // After step 4 the retry keeps the search in the address (PUBLIC_DEMO.md).
  { n: 5, hash: "#q=action+en+cours&compare=present-en-train-de&practice=1", link: "#compare=present-en-train-de&practice=1", screen: { heading: "practice" } },
];
const SIZES = [
  { size: "390", width: 390, height: 844, mobile: true },
  { size: "1280", width: 1280, height: 900, mobile: false },
];
const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok: Boolean(ok), detail: typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 300) });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `  ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 300)}`}`);
};
const foreign = [];

const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
try {
  for (const sz of SIZES) {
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
      const T = L[locale];
      const hash = () => new URL(page.url()).hash;
      const bar = page.getByRole("navigation", { name: T.tour, exact: true });
      const where = async () => ((await bar.count()) ? (await bar.innerText({ timeout: 2000 }).catch(() => null)) : null)?.replace(/\s+/g, " ").trim() ?? null;
      // Screens stay mounted while hidden, so only a VISIBLE match counts.
      const shown = async (screen) => {
        const want = screen.heading ? T[screen.heading] : screen.text ?? null;
        return page
          .waitForFunction(
            ([text, heading, box]) => {
              const vis = (e) => Boolean(e && e.getClientRects().length && getComputedStyle(e).visibility !== "hidden" && !e.closest("[hidden]"));
              if (box !== null) return [...document.querySelectorAll('input[type="search"], [role="searchbox"]')].some((e) => vis(e) && e.value === box);
              if (heading) return [...document.querySelectorAll('h1, h2, h3, h4, [role="heading"]')].some((e) => vis(e) && e.textContent.trim() === text);
              return [...document.querySelectorAll("body *")].some((e) => vis(e) && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.includes(text)));
            },
            [want, Boolean(screen.heading), screen.searchbox ?? null],
            { timeout: 15000 },
          )
          .then(() => true, () => false);
      };
      const names = (text, n) => text !== null && new RegExp(`(^|\\D)${n}(\\D|$)`).test(text) && /(^|\D)5(\D|$)/.test(text);

      // Each step's own link, fresh: its screen, without the tour bar.
      for (const s of STEPS) {
        await page.goto("about:blank");
        await page.goto(base + (s.link ?? s.hash), { waitUntil: "networkidle" });
        const ok = await shown(s.screen);
        check(`${tag}: link to step ${s.n} (${s.link ?? s.hash}) opens its screen without the tour bar`, ok && (await bar.count()) === 0, { screen: s.screen, ok, hash: hash() });
      }

      // The tour, forward with Next.
      await page.goto("about:blank");
      await page.goto(base, { waitUntil: "networkidle" });
      const startBtn = page.getByRole("button", { name: T.start, exact: true }).first();
      await startBtn.waitFor({ timeout: 15000 });
      const startLen = await page.evaluate(() => history.length);
      await startBtn.click();
      const texts = [];
      for (const s of STEPS) {
        if (s.n > 1) {
          // "Next: <title of the next step>", inside the tour bar; Playwright waits until it is enabled.
          await bar.getByRole("button", { name: /^(Next: |下一步：)/ }).click({ timeout: 15000 }).catch(() => {});
        }
        await page.waitForFunction((h) => location.hash === h, s.hash, { timeout: 15000 }).catch(() => {});
        const ok = await shown(s.screen);
        const w = await where();
        texts.push(w);
        check(`${tag}: Next reaches step ${s.n}: ${s.hash}, its screen, and the bar names step ${s.n} of 5`, hash() === s.hash && ok && names(w, s.n), { hash: hash(), where: w });
      }
      check(`${tag}: each step's bar text differs`, new Set(texts).size === 5, texts);
      check(`${tag}: the tour added one history entry per step`, (await page.evaluate(() => history.length)) === startLen + 5, { start: startLen, now: await page.evaluate(() => history.length) });

      // Browser Back through the steps, then to the start.
      for (const s of [...STEPS].reverse().slice(1)) {
        await page.goBack();
        await page.waitForFunction((h) => location.hash === h, s.hash, { timeout: 15000 }).catch(() => {});
        const ok = await shown(s.screen);
        const w = await where();
        check(`${tag}: Back returns to step ${s.n} (address, screen, bar)`, hash() === s.hash && ok && names(w, s.n), { hash: hash(), where: w });
      }
      await page.goBack();
      await page.waitForFunction(() => location.hash === "", null, { timeout: 15000 }).catch(() => {});
      const resume = await bar.getByRole("button", { name: T.resume, exact: true }).waitFor({ timeout: 15000 }).then(() => true, () => false);
      const atStart = await startBtn.waitFor({ timeout: 15000 }).then(() => true, () => false);
      check(`${tag}: one more Back reaches the start; the bar says the path was left and offers Resume`, hash() === "" && resume && atStart, { hash: hash(), where: await where() });

      // Browser Forward through all five steps again.
      for (const s of STEPS) {
        await page.goForward();
        await page.waitForFunction((h) => location.hash === h, s.hash, { timeout: 15000 }).catch(() => {});
        const ok = await shown(s.screen);
        const w = await where();
        check(`${tag}: Forward returns to step ${s.n} (address, screen, bar)`, hash() === s.hash && ok && names(w, s.n), { hash: hash(), where: w });
      }
      await context.close();
    }
  }
} finally {
  await browser.close();
}
check("only same-origin GETs, no page error", foreign.length === 0, foreign.slice(0, 5).join("; "));
const failed = checks.filter((c) => !c.ok).length;
writeFileSync(join(out, "tour.json"), JSON.stringify({ schema: "flh_demo_tour_history_v1", url: base, checks }, null, 1) + "\n");
console.log(`tour history: ${checks.length - failed}/${checks.length} checks passed`);
process.exit(failed ? 1 : 0);
