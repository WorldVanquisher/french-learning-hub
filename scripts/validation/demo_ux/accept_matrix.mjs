// Public demo UX matrix: a real-browser acceptance of the first-visit
// walkthrough, navigation, keyboard use, long text and layout, at 320 px and
// 390 px phones (true phone emulation: isMobile, touch, DPR 2) and a 1280 px
// desktop, in English and 简体中文, against a running demo (normally the packaged
// release binary). Read-only: every request must be a same-origin GET on the
// demo allowlist; long text is injected in the browser, never on the server.
//
// Overflow is measured against the DEVICE width, twice and separately: the
// document (root scrollWidth: the page scrolls sideways) and every element
// (its right edge past the device edge, even where an ancestor clips it, so
// text is cut off without any scrolling). Under phone emulation the layout
// viewport (innerWidth) grows to fit wide content, so the old check
// `scrollWidth <= innerWidth` could not fail (421 px passed on a 390 px phone).
// Built-in self-tests inject the old evidence-row layout, plain and clipped
// with `overflow-x: hidden`, and require each check to catch what it should;
// otherwise the run fails.
//
// Shared links (demo-candidate lane): a malformed link opens the start with a
// notice; a link to an ID the build lacks says so and opens a working example
// without a reload; coming back focuses the control that left a screen; a
// language change keeps the screen and the history.
//
//   node accept_matrix.mjs URL OUT_DIR [mechanical|model]
//
// Needs playwright-core (no browser download) and CHROME=/path/to/chromium.
//
// Locators (RST-002, DEMO-WORKSPACE-STYLE.md step 1): elements are found by role,
// accessible name, visible text, element ids the components set for focus and
// links, and the address; never by a demo style class, so the matrix survives
// the demo taking the workspace look. The selectors are collected in `S` below.
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [url, out, expectVectors = "mechanical"] = process.argv.slice(2);
if (!url || !out) {
  console.error("usage: node accept_matrix.mjs URL OUT_DIR [mechanical|model]");
  process.exit(2);
}
mkdirSync(out, { recursive: true });
const base = url.replace(/\/?$/, "/");
const origin = new URL(base).origin;
const checks = [];
const metrics = {};
const overflowTable = [];
const check = (name, ok, detail = "") => checks.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 300) });

const SIZES = [
  { size: "phone-320", width: 320, height: 640, mobile: true },
  { size: "phone-390", width: 390, height: 844, mobile: true },
  { size: "desktop", width: 1280, height: 900, mobile: false },
];
const LOCALES = ["en", "zh-CN"];
// Visible text and accessible names (web/src/i18n/en.ts, zh-CN.ts).
const TEXT = {
  en: { step3: "Step 3 of 4 · Concept", step4: "Step 4 of 4 · Source evidence", noMatch: "Nothing found? Try one of these", empty: "This demo build has no Concepts to show.",
    ret: "Return", back: "← Back to examples and search", exLoading: "Loading the example…", readOnly: "Read-only", synthetic: "Synthetic data", mechanical: "Development build", placeholder: "Placeholder vectors:" },
  "zh-CN": { step3: "第 3 步，共 4 步 · 概念", step4: "第 4 步，共 4 步 · 来源证据", noMatch: "没有找到？试试这些", empty: "此演示构建中没有可显示的概念。",
    ret: "返回", back: "← 返回示例和搜索", exLoading: "正在加载示例…", readOnly: "只读", synthetic: "合成数据", mechanical: "开发构建", placeholder: "占位向量：" },
};
// The D1 authored examples (fixture data; shown untranslated in every locale).
// R2: the most beginner-friendly question first, and a fourth example whose
// learner question is written in English (its two units are a comparison).
const EXAMPLES = [
  { key: "en-train-de", question: "est-ce que « je suis cuisinant » existe ?", units: 2, concepts: 2 },
  { key: "y-en", question: "« j'y vais » et « j'en veux »", units: 2, concepts: 1 },
  { key: "il-faut-venir", question: "Pourquoi « viennes » et pas « viens » ?", units: 1, concepts: 1 },
  { key: "imparfait", question: "When do I use the imparfait instead of the passé composé?", units: 2, concepts: 2 },
];
// Selectors: element, ARIA and id attributes only (no class). Ids are the ones the
// components set for focus return and links (ExampleScreen.tsx, KnowledgeLibrary.tsx).
const S = {
  cards: EXAMPLES.map((e) => `#demo-example-${e.key}`).join(", "),
  // The example screen: its "What next" heading is there in every state.
  example: "#demo-next-heading",
  // The learner's question: the quotation under step 1 of an example, under the record on the evidence.
  question: "#demo-step-question ~ blockquote",
  evidenceQuestion: "#src-entry ~ blockquote",
  evidence: "#src-entry",
  extracted: "#demo-step-extracted ~ ul > li",
  conceptsOf: "#demo-step-concepts ~ ul > li",
  openConcept: 'button[id^="demo-ex-open-concept-"]',
  // A loaded Concept: the region whose sibling lists the supporting units.
  conceptRegion: "div:has(> section > #lib-support) > section:first-of-type",
  conceptH2: "div:has(> section > #lib-support) > section:first-of-type h2",
  // Source buttons of the current evidence (preferred and supporting units).
  source: 'button[id^="library-source-preferred-"], button[id^="library-source-supporting-"]',
  result: 'button[id^="library-result-"]',
  resultItem: 'li:has(> button[id^="library-result-"])',
  badLink: '[role="status"]:has(#demo-bad-link-example)',
  notFound: '[role="status"]:has(#demo-not-found-example)',
  noMatchHelp: 'section[aria-labelledby="demo-no-match-heading"]',
  noMatchText: 'div:has(> section[aria-labelledby="demo-no-match-heading"]) > :first-child',
  ret: (T) => `nav[aria-label="${T.ret}"]`,
};
const ALLOWED = /^\/(api\/)?(knowledge-library\/(concepts(\/\d+)?|units\/\d+\/source|demo(\/(semantic|hybrid)-search)?)|assets\/[^/]+|favicon\.[a-z]+|readyz|healthz)?$/;
// The evidence-row layout before the fix (and before this lane's demo rules).
// (Structural selectors: the evidence rows are a description list's groups.)
// With it, the self-test also writes LONG_ID (an identifier without break points)
// into one text-only evidence value: RST-010 found that under the workspace look
// the fixture ID that used to overflow a 390 px phone by 9 px fits, so the
// self-test no longer depends on one stored value's width.
const OLD_LAYOUT = `
  dl > div { display: grid !important; grid-template-columns: 110px 1fr !important; }
  dl dd, dl dd *, main p, main dd { overflow-wrap: normal !important; word-break: normal !important; }`;
const LONG_VALUE = (id) => {
  const dd = [...document.querySelectorAll("#src-entry ~ dl dd, dl dd")].find((d) => !d.children.length);
  if (dd) dd.textContent = id;
};
// A "fix" that hides the overflow instead: the page no longer scrolls sideways,
// so only the element check can still see the cut-off text.
const CLIPPED = "html, body { overflow-x: hidden !important; }";
const LONG_ID = "fixture:flh073:fr_l2_taxonomy_v1:" + "segment_without_breaks_".repeat(6);
const LONG_FR =
  "Dans un très long message, une apprenante écrit : « Quand j'y vais avec mes collègues et qu'on en parle pendant des heures, " +
  "est-ce que « y » et « en » remplacent toujours la même chose ? » anticonstitutionnellementanticonstitutionnellement";
const BILINGUAL = "Explanation in English. 中文解释：这个规则说明“y”替代地点，“en”替代由 de 引导的名词。" + "长".repeat(60) + " Et en français : y remplace à + lieu.";

const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox"] });

async function open(sz, locale, extra = {}) {
  const ctx = await browser.newContext({
    viewport: { width: sz.width, height: sz.height },
    ...(sz.mobile ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}),
    ...extra,
  });
  await ctx.addInitScript((l) => {
    try { localStorage.setItem("flh.ui-locale.v1", l); } catch {}
  }, locale);
  const page = await ctx.newPage();
  const requests = [];
  const errors = [];
  page.on("request", (r) => requests.push({ method: r.method(), url: r.url() }));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  return { ctx, page, requests, errors };
}

// The document viewport and the elements, measured separately against the
// device width: the root's scrollWidth (and the viewports, for the record), and
// the leaf-most rendered elements whose right edge lies past the device edge.
// Content inside a horizontal scroll container is that container's business;
// the container itself is still measured.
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
      innerWidth: window.innerWidth,
      clientWidth: document.documentElement.clientWidth,
      visualWidth: Math.round(window.visualViewport?.width ?? window.innerWidth),
      widestRight: Math.round(Math.max(0, ...leaf.map((el) => el.getBoundingClientRect().right + window.scrollX))),
      wide: leaf.slice(0, 3).map((el) => `${el.tagName.toLowerCase()}${el.className ? "." + String(el.className).trim().split(/\s+/).join(".") : ""} “${(el.textContent || "").trim().slice(0, 40)}”`),
      wideCount: leaf.length,
    };
  }, device);
const fits = async (page, sz, tag, where) => {
  const device = sz.mobile ? sz.width : (await page.evaluate(() => document.documentElement.clientWidth));
  const m = await measure(page, device);
  overflowTable.push({ tag, where, device, ...m });
  check(`${tag}: ${where}: document fits the device (scrollWidth ${m.scrollWidth} <= ${device})`, m.scrollWidth <= device, `${m.scrollWidth}px ${m.wide.join(", ")}`);
  check(`${tag}: ${where}: no element past the device edge`, m.wideCount === 0, `${m.wideCount} element(s) to ${m.widestRight}px: ${m.wide.join(", ")}`);
  return m;
};
const focusVisible = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return false;
    const s = getComputedStyle(el);
    return (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0) || s.boxShadow !== "none" || /^H[23]$/.test(el.tagName);
  });
const notUnderBar = (page, T) =>
  page.evaluate((sel) => {
    const el = document.activeElement;
    const bar = document.querySelector(sel);
    if (!el || !bar || bar.contains(el)) return true;
    const a = el.getBoundingClientRect();
    const b = bar.getBoundingClientRect();
    return a.top >= b.bottom - 1 || a.bottom <= b.top;
  }, S.ret(T));
const visibleH2 = (page) => page.evaluate(() => [...document.querySelectorAll("h2")].find((h) => h.offsetParent !== null)?.textContent?.trim() ?? "");
// Which screen shows, from the elements only that screen renders (ids and structure).
const KIND = [["source", S.evidence], ["concept", S.conceptRegion], ["example", S.example], ["start", S.cards]];
const screenKind = (page) =>
  page.evaluate((kinds) => {
    const shown = (s) => [...document.querySelectorAll(s)].some((e) => e.offsetParent !== null);
    return kinds.find(([, s]) => shown(s))?.[0] ?? "other";
  }, KIND);
const waitKind = async (page, kind) => {
  await page.waitForFunction(([k, kinds]) => {
    const shown = (s) => [...document.querySelectorAll(s)].some((e) => e.offsetParent !== null);
    return (kinds.find(([, s]) => shown(s))?.[0] ?? "other") === k;
  }, [kind, KIND], { timeout: 8000 }).catch(() => {});
  return screenKind(page);
};
const settle = async (page, sel) => page.waitForSelector(sel, { timeout: 8000 }).catch(() => {});
async function keyTo(page, matcher, { back = false, max = 80 } = {}) {
  for (let i = 1; i <= max; i++) {
    await page.keyboard.press(back ? "Shift+Tab" : "Tab");
    if (await page.evaluate(matcher)) return i;
  }
  return -1;
}
// Focus predicates for keyTo / waitForFunction (run in the page).
const matchesFocus = (sel) => new Function(`return document.activeElement?.matches(${JSON.stringify(sel)}) ?? false;`);
const focusNamed = (name) => new Function(`const e = document.activeElement; return Boolean(e && e.tagName === "BUTTON" && e.textContent.trim() === ${JSON.stringify(name)});`);
// A button in the return bar: the one naming a Concept by number ("#12") or not.
const inReturnBar = (T, numbered) => new Function(
  `const e = document.activeElement; return Boolean(e && e.closest(${JSON.stringify(`nav[aria-label="${T.ret}"]`)}) && ${numbered ? "" : "!"}/#\\d/.test(e.textContent ?? ""));`);
const requestChecks = (tag, requests, errors) => {
  const bad = requests.filter((r) => {
    const u = new URL(r.url);
    return u.origin !== origin || r.method !== "GET" || !ALLOWED.test(u.pathname);
  });
  check(`${tag}: every request a same-origin GET on the demo allowlist`, bad.length === 0, JSON.stringify(bad.slice(0, 3)));
  check(`${tag}: no console or page errors`, errors.length === 0, errors.join(" | "));
};

for (const sz of SIZES) {
  for (const locale of LOCALES) {
    const tag = `${sz.size}-${locale}`;
    const T = TEXT[locale];
    let n = 0;
    const { ctx, page, requests, errors } = await open(sz, locale);
    const shot = (name, fullPage = true, p = page) => p.screenshot({ path: join(out, `${tag}-${String(++n).padStart(2, "0")}-${name}.png`), fullPage });

    // 1. Start.
    const t0 = Date.now();
    await page.goto(base);
    await settle(page, S.cards);
    check(`${tag}: start: ${EXAMPLES.length} examples`, (await page.locator(S.cards).count()) === EXAMPLES.length);
    check(`${tag}: start: read-only and synthetic labels`,
      (await page.getByText(T.readOnly, { exact: true }).count()) >= 1 && (await page.getByText(T.synthetic, { exact: true }).count()) >= 1);
    check(`${tag}: start: development-build label matches the vectors`, (await page.getByText(T.mechanical, { exact: true }).count()) === (expectVectors === "mechanical" ? 1 : 0));
    // The first example is whole on the first screen from 390 px up; on a 320 px
    // phone its title line is. A mechanical (never public) build adds a
    // development-only banner above it; R6-DEM-028: since R5's start actions,
    // that banner alone pushed the title off a 320 px screen, so for mechanical
    // vectors the check measures the layout a released build has, i.e. without
    // the banner's height. A model build is measured as it is.
    const card = await page.locator(`#demo-example-${EXAMPLES[0].key}`).boundingBox();
    // Found by role and name (the status inside the "Start here" region,
    // PublicDemoApp.tsx), not by its style, so the check survives a restyle.
    let devBanner = 0;
    if (expectVectors === "mechanical") {
      const st = page.getByRole("region", { name: /^(Start here|从这里开始)$/ }).getByRole("status").first();
      const box = (await st.count()) ? await st.boundingBox() : null;
      devBanner = box ? box.height + (await st.evaluate((b) => parseFloat(getComputedStyle(b).marginTop) + parseFloat(getComputedStyle(b).marginBottom))) : 0;
    }
    const need = sz.width >= 390 ? card?.height ?? 0 : 64;
    check(`${tag}: start: first example on the first screen`, card && card.y >= 0 && card.y - devBanner + need <= sz.height, JSON.stringify({ ...card, devBanner }));
    metrics[`${tag}: first example card top (px)`] = Math.round(card?.y ?? -1);
    await fits(page, sz, tag, "start");
    await shot("start");

    // 2. Each example: question → units → Concept → evidence, then back.
    for (const ex of EXAMPLES) {
      await page.click(`#demo-example-${ex.key}`);
      await settle(page, S.question);
      if (ex.key === "y-en") metrics[`${tag}: ms from load to the first question`] = Date.now() - t0;
      check(`${tag}: ${ex.key}: question shown unchanged`, (await page.locator(S.question).innerText()).includes(ex.question));
      check(`${tag}: ${ex.key}: four steps on the example`, (await page.locator("#demo-step-question, #demo-step-extracted, #demo-step-concepts, #demo-step-evidence").count()) === 4);
      check(`${tag}: ${ex.key}: ${ex.units} units and ${ex.concepts} Concept(s)`,
        (await page.locator(S.extracted).count()) === ex.units && (await page.locator(S.conceptsOf).count()) === ex.concepts);
      await fits(page, sz, tag, `${ex.key} example`);
      await shot(`example-${ex.key}`);
      await page.locator(S.openConcept).first().click();
      await settle(page, S.conceptH2);
      check(`${tag}: ${ex.key}: Concept names step 3`, (await page.locator(S.conceptRegion).getByText(T.step3, { exact: true }).count()) === 1);
      await fits(page, sz, tag, `${ex.key} Concept`);
      await shot(`concept-${ex.key}`);
      await page.locator(S.source).first().click();
      await settle(page, S.evidence);
      check(`${tag}: ${ex.key}: evidence names step 4`, (await page.getByText(T.step4, { exact: true }).count()) === 1);
      check(`${tag}: ${ex.key}: evidence shows a learner question`, (await page.locator(S.evidenceQuestion).innerText()).length > 0);
      await fits(page, sz, tag, `${ex.key} evidence`);
      await shot(`evidence-${ex.key}`);
      // In-page back, then the browser's Back: one move further back each time.
      const lengthBefore = await page.evaluate(() => history.length);
      await page.locator(`${S.ret(T)} button`).first().click();
      check(`${tag}: ${ex.key}: in-page back to the Concept`, (await waitKind(page, "concept")) === "concept");
      check(`${tag}: ${ex.key}: in-page back adds no history entry`, (await page.evaluate(() => history.length)) === lengthBefore);
      await page.goBack();
      check(`${tag}: ${ex.key}: browser Back then goes to the example, not to the evidence just left`, (await waitKind(page, "example")) === "example");
      await page.goForward();
      check(`${tag}: ${ex.key}: browser Forward returns to the Concept`, (await waitKind(page, "concept")) === "concept");
      await page.goForward();
      check(`${tag}: ${ex.key}: …and to the evidence`, (await waitKind(page, "source")) === "source");
      await page.reload();
      check(`${tag}: ${ex.key}: reload stays on the evidence`, (await waitKind(page, "source")) === "source");
      await page.locator(`${S.ret(T)} button`).nth(1).click(); // back to the example
      check(`${tag}: ${ex.key}: evidence → back to the example`, (await waitKind(page, "example")) === "example");
      await page.getByRole("button", { name: T.back, exact: true }).click();
      await waitKind(page, "start");
      await page.waitForFunction((k) => document.activeElement?.id === `demo-example-${k}`, ex.key, { timeout: 3000 }).catch(() => {});
      check(`${tag}: ${ex.key}: back at the start, focus on its card`, await page.evaluate((k) => document.activeElement?.id === `demo-example-${k}`, ex.key));
    }

    // 3. A search: an entry of its own, kept by a reload and by the way back.
    await page.fill("#library-query", "il faut");
    await page.press("#library-query", "Enter");
    await settle(page, S.result);
    check(`${tag}: search: the address names it`, new URL(page.url()).hash === "#q=il+faut", page.url());
    // FLH-153 follow-up: Search shows its result without the visitor scrolling, focus stays in the field.
    const onScreen = () => page.evaluate((sel) => {
      const r = document.querySelector(sel)?.getBoundingClientRect();
      const f = document.activeElement?.getBoundingClientRect();
      return { result: Boolean(r) && r.top >= 0 && r.top < innerHeight, field: document.activeElement?.id === "library-query" && Boolean(f) && f.top >= 0 && f.bottom <= innerHeight };
    }, S.resultItem);
    await page.waitForFunction((sel) => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r && r.top >= 0 && r.top < innerHeight; }, S.resultItem, { timeout: 3000 }).catch(() => {});
    const seen = await onScreen();
    check(`${tag}: search: the first result is on screen after Search`, seen.result, JSON.stringify(seen));
    check(`${tag}: search: …and the search field keeps focus, in view`, seen.field, JSON.stringify(seen));
    await page.locator(S.result).first().click();
    await settle(page, S.conceptH2);
    const title = await visibleH2(page);
    await page.reload();
    await settle(page, S.conceptH2);
    check(`${tag}: search: reload keeps the Concept`, (await visibleH2(page)) === title, title);
    check(`${tag}: search: …and the way back to the search`, (await page.locator(`${S.ret(T)} button`).first().innerText()).includes("il faut"));
    await page.locator(`${S.ret(T)} button`).first().click();
    await settle(page, S.result);
    check(`${tag}: search: back to its results with the query`, (await page.inputValue("#library-query")) === "il faut");
    await page.waitForFunction(() => document.activeElement?.id?.startsWith("library-result-"), null, { timeout: 3000 }).catch(() => {});
    check(`${tag}: search: focus back on the Concept opened`, await page.evaluate(() => document.activeElement?.id?.startsWith("library-result-")));
    await page.goBack();
    await page.waitForFunction(() => document.querySelector("#library-query")?.value === "", null, { timeout: 3000 }).catch(() => {});
    check(`${tag}: search: browser Back undoes the search`, (await page.inputValue("#library-query")) === "" && new URL(page.url()).hash === "");
    await fits(page, sz, tag, "start after search");

    // 4. Keyboard only: start → example → Concept → evidence, focus visible.
    await page.goto(base);
    await settle(page, S.cards);
    let keys = 0;
    const stop = async (name, presses) => {
      check(`${tag}: keyboard: ${name}`, presses > 0, presses);
      if (presses > 0) keys += presses;
      check(`${tag}: keyboard: ${name}: focus visible`, await focusVisible(page));
      check(`${tag}: keyboard: ${name}: not under the return bar`, await notUnderBar(page, T));
    };
    const enter = async (sel) => { await page.keyboard.press("Enter"); keys += 1; await settle(page, sel); };
    await stop("first example card", await keyTo(page, () => document.activeElement?.id === "demo-example-y-en"));
    await enter(S.question);
    await stop("“Open the Concept”", await keyTo(page, matchesFocus(S.openConcept)));
    await enter(S.conceptH2);
    check(`${tag}: keyboard: Concept heading focused`, await page.evaluate(() => document.activeElement?.tagName === "H2"));
    await stop("a source link", await keyTo(page, matchesFocus(S.source)));
    await enter(S.evidence);
    check(`${tag}: keyboard: evidence heading focused`, await page.evaluate(() => document.activeElement?.tagName === "H2"));
    await shot("keyboard-evidence", false);
    await stop("“Back to the example” (Shift+Tab)", await keyTo(page, inReturnBar(T, false), { back: true }));
    await enter(S.question);
    await page.waitForFunction(matchesFocus(S.openConcept), null, { timeout: 3000 }).catch(() => {});
    check(`${tag}: keyboard: back on the example, focus on “Open the Concept”, the control used`,
      await page.evaluate(matchesFocus(S.openConcept)));
    await stop("“Back to examples and search” (Shift+Tab)", await keyTo(page, focusNamed(T.back), { back: true }));
    await page.keyboard.press("Enter");
    keys += 1;
    await page.waitForFunction(() => document.activeElement?.id === "demo-example-y-en", null, { timeout: 3000 }).catch(() => {});
    check(`${tag}: keyboard: focus restored to the first card`, await page.evaluate(() => document.activeElement?.id === "demo-example-y-en"));
    metrics[`${tag}: key presses, start → evidence → start`] = keys;

    // 4b. Shared links: matched nothing, an ID the build lacks, the way back, a language change.
    // Each link is opened as a new document, as a pasted link is. The 404 a
    // link to a missing ID answers is expected here and nowhere else.
    {
      const fresh = async (hash) => { await page.goto("about:blank"); await page.goto(`${base}${hash}`); };
      const errorsBefore = errors.length;
      await fresh("#concept=abc");
      await settle(page, S.cards);
      check(`${tag}: links: a malformed link opens the start with a notice`,
        (await page.locator(S.badLink).count()) === 1 && new URL(page.url()).hash === "", page.url());
      await fits(page, sz, tag, "malformed-link notice");
      await shot("link-malformed", false);
      for (const [hash, kind] of [["#concept=999", "Concept"], ["#concept=12&unit=999", "unit"]]) {
        await fresh(hash);
        await settle(page, S.notFound);
        check(`${tag}: links: ${hash} says the ${kind} is not in this demo, with no retry`,
          (await page.locator(S.notFound).count()) === 1 && (await page.locator(S.notFound).getByRole("button", { name: /Try again|再试一次/ }).count()) === 0);
        await fits(page, sz, tag, `not-in-demo ${kind}`);
        await shot(`link-missing-${kind}`, false);
        await page.evaluate(() => { window.__flhSameDocument = 1; });
        const before = await page.evaluate(() => history.length);
        await page.locator("#demo-not-found-example").click({ timeout: 5000 }).catch(() => {});
        await settle(page, S.question);
        check(`${tag}: links: ${hash}: its button opens a working example without a reload`,
          (await screenKind(page)) === "example" && (await page.evaluate(() => window.__flhSameDocument === 1)) &&
          (await page.evaluate(() => history.length)) === before + 1);
        await page.goBack();
        await settle(page, S.notFound);
        check(`${tag}: links: ${hash}: Back returns to the link's screen`, (await page.locator(S.notFound).count()) === 1);
      }
      // The way back to the start when nothing it remembers is on the page
      // focuses a heading, never the page body (FLH-153).
      const focusedId = () => page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName || "none");
      await fresh("#concept=999");
      await settle(page, S.notFound);
      await page.locator(`${S.ret(T)} button`).first().focus();
      await page.keyboard.press("Enter");
      await settle(page, S.cards);
      await page.waitForFunction(() => document.activeElement?.id === "demo-examples-heading", null, { timeout: 3000 }).catch(() => {});
      check(`${tag}: links: back from a missing Concept focuses the examples heading`, (await focusedId()) === "demo-examples-heading", await focusedId());
      const linkErrors = errors.splice(errorsBefore);
      const unexpected = linkErrors.filter((e) => !/status of 404/.test(e));
      errors.push(...unexpected);
      check(`${tag}: links: the only console errors are the missing IDs' 404s`, unexpected.length === 0 && linkErrors.length > 0, linkErrors.length);
      await fresh("#q=il+faut&concept=12");
      await settle(page, S.conceptH2);
      await page.locator(`${S.ret(T)} button`).first().focus();
      await page.keyboard.press("Enter");
      await settle(page, '[id^="library-result-"]');
      await page.waitForFunction(() => document.activeElement?.id === "demo-search-heading", null, { timeout: 3000 }).catch(() => {});
      const listed = await page.evaluate(() => Boolean(document.getElementById("library-result-12")));
      check(`${tag}: links: back to a search that does not list the link's Concept focuses the search heading`,
        !listed && (await focusedId()) === "demo-search-heading" && (await focusVisible(page)), `${await focusedId()} listed=${listed}`);
      // Coming back focuses the control that left the screen (keyboard).
      await fresh("#example=y-en");
      await settle(page, S.question);
      await keyTo(page, matchesFocus(S.openConcept));
      const opener = await page.evaluate(() => document.activeElement?.id);
      await page.keyboard.press("Enter");
      await settle(page, S.conceptH2);
      await keyTo(page, matchesFocus(S.source));
      await keyTo(page, matchesFocus(S.source)); // the second one
      const used = await page.evaluate(() => document.activeElement?.id);
      await page.keyboard.press("Enter");
      await settle(page, S.evidence);
      await keyTo(page, inReturnBar(T, true), { back: true });
      await page.keyboard.press("Enter");
      await settle(page, S.conceptH2);
      await page.waitForFunction((id) => document.activeElement?.id === id, used, { timeout: 3000 }).catch(() => {});
      check(`${tag}: links: in-page back from the evidence focuses the source button used`, Boolean(used) && (await page.evaluate(() => document.activeElement?.id)) === used, used);
      check(`${tag}: links: …visible and clear of the return bar`, (await focusVisible(page)) && (await notUnderBar(page, T)));
      await page.goBack();
      await settle(page, S.question);
      await page.waitForFunction((id) => document.activeElement?.id === id, opener, { timeout: 3000 }).catch(() => {});
      check(`${tag}: links: browser Back to the example focuses its “Open the Concept” button`, Boolean(opener) && (await page.evaluate(() => document.activeElement?.id)) === opener, opener);
      // A language change keeps the screen, its address and the history.
      await fresh("#q=il+faut&concept=1");
      await settle(page, S.conceptH2);
      const [hashBefore, lenBefore] = await page.evaluate(() => [location.hash, history.length]);
      const other = locale === "en" ? "zh-CN" : "en";
      await page.selectOption("header select", other);
      await page.waitForFunction((l) => document.documentElement.lang === l, other, { timeout: 3000 }).catch(() => {});
      const [hashAfter, lenAfter, lang] = await page.evaluate(() => [location.hash, history.length, document.documentElement.lang]);
      check(`${tag}: links: a language change keeps the screen, address and history`,
        lang === other && hashAfter === hashBefore && lenAfter === lenBefore && (await screenKind(page)) === "concept", `${lang} ${hashAfter} ${lenBefore}->${lenAfter}`);
      await page.selectOption("header select", locale);
    }

    // 5. Every Concept and every supporting unit's evidence, by direct link.
    const concepts = await page.evaluate(async () => (await (await fetch("/knowledge-library/concepts?state=all")).json()).results.map((r) => r.concept.id));
    let screens = 0;
    for (const c of concepts) {
      await page.goto(`${base}#concept=${c}`);
      await page.reload();
      await settle(page, S.conceptH2);
      await fits(page, sz, tag, `Concept ${c}`);
      screens++;
      const units = await page.evaluate(async (id) => (await (await fetch(`/knowledge-library/concepts/${id}`)).json()).supporting_units.map((u) => u.unit_id), c);
      for (const u of units) {
        await page.goto(`${base}#concept=${c}&unit=${u}`);
        await page.reload();
        await settle(page, S.evidence);
        await fits(page, sz, tag, `evidence of unit ${u}`);
        screens++;
      }
    }
    metrics[`${tag}: Concept and evidence screens measured`] = screens;

    // 6. Semantic preset results (the preset list is the widest control).
    await page.goto(base);
    await settle(page, S.cards);
    await page.check('input[name="library-mode"][value="semantic"]');
    await page.click('form[role=search] button[type=submit]');
    await settle(page, S.result);
    // The notice beside the scores is a note (role note) naming the placeholder vectors.
    if (expectVectors === "mechanical") check(`${tag}: semantic: mechanical notice beside the scores`, await page.getByRole("note").filter({ hasText: T.placeholder }).first().isVisible());
    await fits(page, sz, tag, "semantic results");
    await shot("semantic", false);
    requestChecks(tag, requests, errors);
    await ctx.close();

    // 7. Long and bilingual text (injected in the browser) through the walk.
    {
      const { ctx, page, requests, errors } = await open(sz, locale);
      await page.route(/\/knowledge-library\/concepts\/\d+$/, async (route) => {
        const r = await route.fetch();
        const d = await r.json();
        d.concept.target = `${d.concept.target} — ${"une explication très longue du concept ".repeat(4)}${"x".repeat(80)}`;
        d.concept.scope = LONG_ID;
        d.concept.identity_features = { ...d.concept.identity_features, very_long_feature_name_without_spaces: LONG_ID };
        for (const u of [d.preferred_unit, ...d.supporting_units].filter(Boolean)) {
          u.canonical = `${u.canonical} ${"y".repeat(70)}`;
          u.statement = `${u.statement} ${BILINGUAL}`;
          u.example = `${u.example ?? ""} ${"Et encore une phrase d'exemple en français. ".repeat(4)}`;
        }
        await route.fulfill({ response: r, json: d });
      });
      await page.route(/\/knowledge-library\/units\/\d+\/source$/, async (route) => {
        const r = await route.fetch();
        const d = await r.json();
        d.entry.original_input = LONG_FR;
        d.entry.original_context = `${BILINGUAL} ${"Contexte : ".repeat(20)}`;
        d.entry.created_at = "2026-11-12T02:28:09.131184273Z";
        d.extraction.extractor = LONG_ID;
        d.source_interpretation.analysis.analyzer = LONG_ID;
        if (d.source_interpretation.effective.effective) d.source_interpretation.effective.effective.explanation = BILINGUAL;
        await route.fulfill({ response: r, json: d });
      });
      await page.goto(base);
      await settle(page, S.cards);
      await page.click("#demo-example-y-en");
      await settle(page, S.question);
      check(`${tag}: long text: whole long question shown`, (await page.locator(S.question).innerText()).includes("anticonstitutionnellement"));
      await fits(page, sz, tag, "long text example");
      await page.locator(S.openConcept).first().click();
      await settle(page, S.conceptH2);
      await page.locator(`${S.conceptRegion} details > summary`).click();
      await fits(page, sz, tag, "long text Concept (details open)");
      await shot("long-concept", true, page);
      await page.locator(S.source).first().click();
      await settle(page, S.evidence);
      await fits(page, sz, tag, "long text evidence");
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      const bar = await page.locator(S.ret(T)).boundingBox();
      check(`${tag}: long text: return bar stays in view after scrolling`, bar && bar.y >= -1 && bar.y < 10, JSON.stringify(bar));
      await shot("long-evidence", true, page);
      requestChecks(`${tag} long text`, requests, errors);
      await ctx.close();
    }

    // 7b. Right-to-left learner text (injected in the browser): the question and
    // context keep their own direction (FLH-153 follow-up); French stays left-to-right.
    {
      const { ctx, page } = await open(sz, locale);
      const dirOf = (sel) => page.evaluate((sel) => { const e = document.querySelector(sel); return e ? getComputedStyle(e).direction : "missing"; }, sel);
      await page.goto(`${base}#example=y-en`);
      await settle(page, S.question);
      check(`${tag}: rtl: a French question stays left-to-right`, (await dirOf(S.question)) === "ltr");
      await page.route(/\/knowledge-library\/units\/\d+\/source$/, async (route) => {
        const r = await route.fetch();
        const d = await r.json();
        d.entry.original_input = "كيف أقول « j'y vais » بالعربية؟";
        d.entry.original_context = "שאלה בעברית על « en » ועל « y ».";
        await route.fulfill({ response: r, json: d });
      });
      await page.goto("about:blank");
      await page.goto(`${base}#example=y-en`);
      await settle(page, S.question);
      check(`${tag}: rtl: an Arabic question on the example is laid out right-to-left`, (await dirOf(S.question)) === "rtl");
      await fits(page, sz, tag, "rtl example");
      await page.goto("about:blank");
      await page.goto(`${base}#example=y-en&concept=12&unit=12`);
      await settle(page, S.evidence);
      check(`${tag}: rtl: on the evidence, the question and the Hebrew context are right-to-left`,
        (await dirOf(S.evidenceQuestion)) === "rtl" && (await dirOf("#src-entry ~ dl dd bdi")) === "rtl",
        `${await dirOf(S.evidenceQuestion)} ${await dirOf("#src-entry ~ dl dd bdi")}`);
      await fits(page, sz, tag, "rtl evidence");
      await shot("rtl-evidence", false, page);
      await ctx.close();
    }

    // 8. Loading, empty, no-match and unavailable states.
    {
      const { ctx, page } = await open(sz, locale);
      let failInfo = true;
      await page.route(/\/knowledge-library\/demo$/, (route) =>
        failInfo ? route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"unavailable"}' }) : route.continue());
      await page.goto(base);
      await settle(page, '[role="alert"]');
      check(`${tag}: unavailable: stated with its status and a retry`, (await page.getByRole("alert").innerText()).includes("503") && (await page.getByRole("alert").getByRole("button").count()) === 1);
      await fits(page, sz, tag, "unavailable");
      await shot("state-unavailable", false, page);
      failInfo = false;
      await page.getByRole("alert").getByRole("button").click();
      await settle(page, S.cards);
      check(`${tag}: unavailable: retry recovers without a reload`, (await page.locator(S.cards).count()) === EXAMPLES.length);

      let release;
      const gate = new Promise((r) => (release = r));
      await page.route(/\/knowledge-library\/units\/\d+\/source$/, async (route) => { await gate; await route.continue(); });
      await page.click("#demo-example-y-en");
      const loadingLine = page.getByRole("status").filter({ hasText: T.exLoading });
      await loadingLine.first().waitFor({ timeout: 8000 }).catch(() => {});
      check(`${tag}: loading: example states it is loading`, (await loadingLine.count()) === 1);
      await shot("state-loading", false, page);
      release();
      await settle(page, S.question);
      await page.unroute(/\/knowledge-library\/units\/\d+\/source$/);
      await page.getByRole("button", { name: T.back, exact: true }).click();
      await settle(page, S.cards);

      await page.fill("#library-query", "subjonctiff");
      await page.press("#library-query", "Enter");
      await settle(page, S.noMatchHelp);
      // R2-045: a search's outcome is announced by one status region present before the search (#demo-search-status); the visible line is plain text.
      check(`${tag}: no match: stated, with how matching works`, (await page.locator(S.noMatchText).count()) === 1 && (await page.locator("#demo-search-status[role=status]").innerText()).length > 0 && (await page.locator("#demo-no-match-heading").innerText()) === T.noMatch);
      await fits(page, sz, tag, "no match");
      await shot("state-no-match", false, page);
      await page.locator(`${S.noMatchHelp} button`).first().click();
      await settle(page, S.result);
      check(`${tag}: no match: a suggestion finds Concepts`, (await page.locator(S.result).count()) >= 1);

      await page.route(/\/knowledge-library\/concepts(\?.*)?$/, (route) =>
        route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ schema_version: "knowledge_library_search_v1", query: "", tokens: [], state: "all", limit: 20, total_matches: 0, truncated: false, results: [] }) }));
      await page.goto(base);
      await page.reload();
      await page.getByText(T.empty, { exact: true }).waitFor({ timeout: 8000 }).catch(() => {});
      check(`${tag}: empty: an empty catalog is the demo build's`, (await page.getByText(T.empty, { exact: true }).count()) === 1 && (await page.locator(S.noMatchHelp).count()) === 0);
      await ctx.close();
    }
  }
}

// 9. Self-test: the document check must catch the old evidence-row layout, and
// the element check must catch it when the overflow is hidden.
for (const locale of LOCALES) {
  for (const sz of SIZES.filter((s) => s.mobile)) {
    const tag = `regression ${sz.size}-${locale}`;
    const { ctx, page } = await open(sz, locale);
    await page.goto(`${base}#concept=10&unit=11`);
    await settle(page, S.evidence);
    const now = await measure(page, sz.width);
    check(`${tag}: current layout fits`, now.scrollWidth <= sz.width, `${now.scrollWidth}px`);
    await page.addStyleTag({ content: OLD_LAYOUT });
    await page.evaluate(LONG_VALUE, LONG_ID);
    await page.waitForTimeout(100);
    const old = await measure(page, sz.width);
    const caught = old.scrollWidth > sz.width && old.wide.some((w) => w.startsWith("dd"));
    check(`${tag}: the document check catches the old layout`, caught, `${old.scrollWidth}px ${old.wide.join(", ")}`);
    metrics[`${tag}: old layout width / innerWidth / old check would pass`] = `${old.scrollWidth} / ${old.innerWidth} / ${old.scrollWidth <= old.innerWidth + 1}`;
    await page.screenshot({ path: join(out, `regression-${sz.size}-${locale}-old-layout.png`) });
    // The same layout with the overflow hidden: no sideways scroll, text cut off.
    await page.addStyleTag({ content: CLIPPED });
    await page.waitForTimeout(100);
    const clipped = await measure(page, sz.width);
    check(`${tag}: clipped old layout: the document alone fits (scrollWidth ${clipped.scrollWidth})`, clipped.scrollWidth <= sz.width, `${clipped.scrollWidth}px`);
    check(`${tag}: clipped old layout: the element check still names the dd`, clipped.wideCount > 0 && clipped.wide.some((w) => w.startsWith("dd")),
      `${clipped.wideCount} element(s) to ${clipped.widestRight}px: ${clipped.wide.join(", ")}`);
    metrics[`${tag}: clipped old layout document / widest element (px)`] = `${clipped.scrollWidth} / ${clipped.widestRight}`;
    await page.screenshot({ path: join(out, `regression-${sz.size}-${locale}-clipped.png`) });
    await ctx.close();
  }
}

// 10. The read-only boundary: private routes stay closed whatever the page shows.
{
  const ctx = await browser.newContext();
  for (const [method, path, want] of [["GET", "/entries", 404], ["GET", "/api/entries", 404], ["GET", "/listening/materials", 404],
    ["GET", "/reading/lessons", 404], ["GET", "/mistake-notebook/items", 404], ["GET", "/RELEASE.json", 404],
    ["POST", "/knowledge-library/concepts", 405], ["POST", "/api/captures", 405], ["PUT", "/api/knowledge-library/concepts/1", 405]]) {
    const r = await ctx.request.fetch(`${origin}${path}`, { method, failOnStatusCode: false });
    check(`boundary: ${method} ${path} -> ${want}`, r.status() === want, r.status());
  }
  await ctx.close();
}
await browser.close();

const failed = checks.filter((c) => !c.ok);
writeFileSync(join(out, "results.json"), JSON.stringify({ url, expectVectors, passed: checks.length - failed.length, failed: failed.length, metrics, checks }, null, 1));
writeFileSync(join(out, "overflow.json"), JSON.stringify(overflowTable, null, 1));
for (const f of failed) console.log(`FAIL ${f.name} — ${f.detail}`);
for (const [k, v] of Object.entries(metrics)) console.log(`METRIC ${k}: ${v}`);
console.log(`${checks.length - failed.length}/${checks.length} checks passed; ${overflowTable.length} screens measured for overflow`);
process.exit(failed.length ? 1 : 0);
