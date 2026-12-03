// Public demo first visit: real-browser acceptance of the guided examples,
// their return paths and the failure states, in English and 简体中文 at desktop
// (1280×900) and phone (390×844) widths, against a running demo (normally the
// packaged release binary). Read-only: every request must be a same-origin GET
// on the demo allowlist. Complements ../demo_refresh/accept_paths.mjs (search
// paths and private-route probes), which must still pass.
//
//   node accept_guided.mjs URL OUT_DIR [mechanical|model]
//
// Needs playwright-core (no browser download) and CHROME=/path/to/chromium.
//
// Locators (RST-002, DEMO-WORKSPACE-STYLE.md step 1): role, accessible name, visible
// text, the element ids the components set for focus and links, and the address;
// never a demo style class (`S` below), so the suite survives a restyle.
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [url, out, expectVectors = "mechanical"] = process.argv.slice(2);
if (!url || !out) {
  console.error("usage: node accept_guided.mjs URL OUT_DIR [mechanical|model]");
  process.exit(2);
}
mkdirSync(out, { recursive: true });
const checks = [];
const check = (name, ok, detail = "") => checks.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 300) });

// The D1 authored examples (fixture data; shown untranslated in every locale).
const EXAMPLES = [
  // R2: the most beginner-friendly question first, and a fourth example whose
  // learner question is written in English (its two units are a comparison).
  { key: "en-train-de", question: "est-ce que « je suis cuisinant » existe ?", units: 2, concepts: 2 },
  { key: "y-en", question: "« j'y vais » et « j'en veux »", units: 2, concepts: 1 },
  { key: "il-faut-venir", question: "Pourquoi « viennes » et pas « viens » ?", units: 1, concepts: 1, otherEvidence: true },
  { key: "imparfait", question: "When do I use the imparfait instead of the passé composé?", units: 2, concepts: 2, lang: "en" },
];
const ALLOWED = /^\/(api\/)?(knowledge-library\/(concepts(\/\d+)?|units\/\d+\/source|demo(\/(semantic|hybrid)-search)?)|assets\/.+|readyz|healthz)?$/;
const origin = new URL(url).origin;
// Selectors: element, ARIA and id attributes only (no class).
const S = {
  cards: EXAMPLES.map((e) => `#demo-example-${e.key}`).join(", "),
  question: "#demo-step-question ~ blockquote",
  extracted: "#demo-step-extracted ~ ul > li",
  conceptsOf: "#demo-step-concepts ~ ul > li",
  openConcept: 'button[id^="demo-ex-open-concept-"]',
  conceptH2: "div:has(> section > #lib-support) > section:first-of-type h2",
  source: 'button[id^="library-source-preferred-"], button[id^="library-source-supporting-"]',
  retButton: ':is(nav[aria-label="Return"], nav[aria-label="返回"]) button',
  result: 'button[id^="library-result-"]',
  noMatchText: 'div:has(> section[aria-labelledby="demo-no-match-heading"]) > :first-child',
};
// Visible text and accessible names (web/src/i18n/en.ts, zh-CN.ts).
const TEXT = {
  en: { start: "Start here", readOnly: "Read-only", synthetic: "Synthetic data", mechanical: "Development build" },
  "zh-CN": { start: "从这里开始", readOnly: "只读", synthetic: "合成数据", mechanical: "开发构建" },
};
const LEAD = /^(Follow a French learner's question to the rules taken from it, the Concept they are filed under and the original evidence\.|跟随一个法语学习者的问题，查看从中提取的规则、它们归入的概念以及原始证据。)$/;
const BACK = /^← (Back to examples and search|返回示例和搜索)$/;
const PLACEHOLDER = /Placeholder vectors:|占位向量：/;

const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox"] });
for (const locale of ["en", "zh-CN"]) {
  for (const [w, h, size] of [[1280, 900, "desktop"], [390, 844, "mobile"]]) {
    const tag = `${locale}-${size}`;
    const T = TEXT[locale];
    const ctx = await browser.newContext({ viewport: { width: w, height: h } });
    await ctx.addInitScript((l) => {
      try { localStorage.setItem("flh.ui-locale.v1", l); } catch {}
    }, locale);
    const page = await ctx.newPage();
    const requests = [];
    const consoleErrors = [];
    page.on("request", (r) => requests.push({ method: r.method(), url: r.url() }));
    page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
    const shot = (n) => page.screenshot({ path: join(out, `${tag}-${n}.png`), fullPage: true });
    const noSideScroll = async (where) => {
      const o = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      check(`${tag}: ${where}: no horizontal scroll`, o <= 0, `${o}px`);
    };

    await page.goto(url);
    await page.waitForSelector(S.cards);
    check(`${tag}: lead sentence visible`, await page.getByText(LEAD).isVisible());
    check(`${tag}: ${EXAMPLES.length} example entry points`, (await page.locator(S.cards).count()) === EXAMPLES.length);
    check(`${tag}: read-only and synthetic labels visible`,
      (await page.getByText(T.readOnly, { exact: true }).isVisible()) && (await page.getByText(T.synthetic, { exact: true }).isVisible()));
    if (expectVectors === "mechanical") {
      check(`${tag}: mechanical warning visible on landing`, await page.getByRole("region", { name: T.start, exact: true }).getByRole("status").first().isVisible());
      check(`${tag}: development-build label`, await page.getByText(T.mechanical, { exact: true }).isVisible());
    } else {
      check(`${tag}: no mechanical warning for a model build`, (await page.getByText(T.mechanical, { exact: true }).count()) === 0);
    }
    check(`${tag}: direct search kept`, await page.locator("#library-query").isVisible());
    const firstCard = await page.locator(`#demo-example-${EXAMPLES[0].key}`).boundingBox();
    check(`${tag}: first example fully on the first screen`, firstCard && firstCard.y >= 0 && firstCard.y + firstCard.height <= h, JSON.stringify(firstCard));
    check(`${tag}: synthetic notice and artifact identity visible`, await page.locator("section[aria-label] > p", { hasText: /synthetic|合成|Artifact|工件/ }).first().isVisible());
    await noSideScroll("landing");
    await shot("01-landing");

    // Keyboard: the first example card is reachable with Tab and opens with Enter.
    let reached = false;
    for (let i = 0; i < 25 && !reached; i++) {
      await page.keyboard.press("Tab");
      reached = await page.evaluate((k) => document.activeElement?.id === `demo-example-${k}`, EXAMPLES[0].key);
    }
    check(`${tag}: first example reachable by keyboard`, reached);

    for (const [i, ex] of EXAMPLES.entries()) {
      const n = String(i + 2).padStart(2, "0");
      if (i === 0 && reached) await page.keyboard.press("Enter");
      else await page.click(`#demo-example-${ex.key}`);
      await page.waitForSelector(S.question);
      check(`${tag}: ${ex.key}: heading focused`, await page.evaluate(() => document.activeElement?.tagName === "H2"));
      const q = page.locator(S.question);
      check(`${tag}: ${ex.key}: original question shown unchanged`, (await q.innerText()).includes(ex.question), await q.innerText());
      check(`${tag}: ${ex.key}: question marked with its language (${ex.lang ?? "fr"})`, (await q.getAttribute("lang")) === (ex.lang ?? "fr"));
      check(`${tag}: ${ex.key}: ${ex.units} extracted units`, (await page.locator(S.extracted).count()) === ex.units);
      check(`${tag}: ${ex.key}: ${ex.concepts} Concepts`, (await page.locator(S.conceptsOf).count()) === ex.concepts);
      await noSideScroll(`${ex.key} example`);
      await shot(`${n}-example-${ex.key}`);

      // Example → Concept → evidence → back to the Concept → back to the example.
      await page.locator(S.openConcept).first().click();
      await page.waitForSelector(S.conceptH2);
      await noSideScroll(`${ex.key} concept`);
      await shot(`${n}-concept-${ex.key}`);
      await page.locator(S.source).first().click();
      await page.waitForSelector("#src-entry");
      check(`${tag}: ${ex.key}: evidence shows a learner question`, (await page.locator("#src-entry ~ blockquote, #src-entry ~ dl [lang]").first().innerText()).length > 0);
      await noSideScroll(`${ex.key} evidence`);
      await shot(`${n}-evidence-${ex.key}`);
      await page.locator(S.retButton).first().click(); // back to the Concept
      await page.waitForSelector(S.conceptH2);
      await page.locator(S.retButton).first().click(); // back to the example
      await page.waitForSelector(S.question);
      check(`${tag}: ${ex.key}: returned to the same example`, (await page.locator(S.question).innerText()).includes(ex.question));
      await page.getByRole("button", { name: BACK }).click(); // back to the start
      await page.waitForSelector(S.cards);
      check(`${tag}: ${ex.key}: focus back on its example card`, await page.evaluate((k) => document.activeElement?.id === `demo-example-${k}`, ex.key));
    }

    // The browser's (or phone's) Back retraces the screens without leaving the demo.
    const startUrl = page.url();
    await page.click("#demo-example-il-faut-venir");
    await page.waitForSelector(S.question);
    await page.locator(S.openConcept).first().click();
    await page.waitForSelector(S.conceptH2);
    await page.goBack();
    await page.waitForSelector(S.question);
    check(`${tag}: browser Back from a Concept returns to its example`, (await page.locator(S.question).innerText()).includes("viennes"));
    await page.goBack();
    await page.waitForSelector(S.cards);
    check(`${tag}: browser Back from an example returns to the start`, page.url() === startUrl && (await page.getByText(LEAD).isVisible()));
    check(`${tag}: browser Back restores focus on the example card`, await page.evaluate(() => document.activeElement?.id === "demo-example-il-faut-venir"));

    // Semantic scores in a mechanical build carry their own notice.
    if (expectVectors === "mechanical") {
      await page.check('input[name="library-mode"][value="semantic"]');
      await page.click('form[role=search] button[type=submit]');
      const notice = page.getByRole("note").filter({ hasText: PLACEHOLDER });
      await notice.first().waitFor({ timeout: 8000 }).catch(() => {});
      check(`${tag}: mechanical notice beside semantic scores`, await notice.first().isVisible());
      await page.check('input[name="library-mode"][value="keyword"]');
    }

    // Search state survives a guided example.
    await page.fill("#library-query", "pronouns");
    await page.press("#library-query", "Enter");
    await page.waitForSelector(S.result);
    await page.click("#demo-example-y-en");
    await page.waitForSelector(S.question);
    await page.getByRole("button", { name: BACK }).click();
    await page.waitForSelector(S.cards);
    check(`${tag}: search query kept after an example`, (await page.inputValue("#library-query")) === "pronouns");
    check(`${tag}: search results kept after an example`, (await page.locator(S.result).count()) === 1);

    const bad = requests.filter((r) => {
      const u = new URL(r.url);
      return u.origin !== origin || r.method !== "GET" || !ALLOWED.test(u.pathname);
    });
    check(`${tag}: every request a same-origin GET on the allowlist`, bad.length === 0, JSON.stringify(bad.slice(0, 3)));
    check(`${tag}: no console errors`, consoleErrors.length === 0, consoleErrors.join(" | "));
    await ctx.close();
  }
}

// Failure and edge states (English desktop): slow load, failed read with retry,
// no keyword match.
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(url);
  await page.waitForSelector(S.cards);
  let release;
  const gate = new Promise((r) => (release = r));
  await page.route(/\/knowledge-library\/units\/\d+\/source$/, async (route) => {
    await gate;
    await route.continue();
  });
  await page.click("#demo-example-y-en");
  const loading = page.getByRole("status").filter({ hasText: "Loading the example…" });
  await loading.first().waitFor({ timeout: 8000 }).catch(() => {});
  check("en-desktop: example shows a loading state", (await loading.count()) === 1 && (await loading.innerText()).length > 0);
  release();
  await page.waitForSelector(S.question);
  await page.unroute(/\/knowledge-library\/units\/\d+\/source$/);
  await page.getByRole("button", { name: BACK }).click();
  await page.waitForSelector(S.cards);

  await page.route(/\/knowledge-library\/concepts\/\d+$/, (route) => route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"unavailable"}' }));
  await page.click("#demo-example-en-train-de");
  await page.waitForSelector('[role="alert"]');
  check("en-desktop: failed example read is stated with a retry", (await page.getByRole("alert").getByRole("button").count()) === 1);
  await page.screenshot({ path: join(out, "en-desktop-90-example-failed.png"), fullPage: true });
  await page.unroute(/\/knowledge-library\/concepts\/\d+$/);
  await page.getByRole("alert").getByRole("button").click();
  await page.waitForSelector(S.question);
  check("en-desktop: retry recovers the example", (await page.locator(S.question).innerText()).includes("cuisinant"));
  await page.getByRole("button", { name: BACK }).click();
  await page.waitForSelector(S.cards);

  await page.fill("#library-query", "zzzzqx");
  await page.press("#library-query", "Enter");
  // R2-045: a search's outcome is announced by one status region present before the search (#demo-search-status); the visible line is plain text.
  const noMatch = page.locator(S.noMatchText, { hasText: "zzzzqx" });
  await noMatch.waitFor({ timeout: 5000 }).catch(() => {});
  check("en-desktop: no keyword match is stated", (await noMatch.count()) === 1);
  await page.screenshot({ path: join(out, "en-desktop-91-no-match.png"), fullPage: true });
  await ctx.close();
}
await browser.close();

const failed = checks.filter((c) => !c.ok);
writeFileSync(join(out, "results.json"), JSON.stringify({ url, expectVectors, passed: checks.length - failed.length, failed: failed.length, checks }, null, 2));
for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"} ${c.name}${c.ok || !c.detail ? "" : ` — ${c.detail}`}`);
console.log(`${checks.length - failed.length}/${checks.length} checks passed`);
process.exit(failed.length ? 1 : 0);
