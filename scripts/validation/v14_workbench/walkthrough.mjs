// v1.4.x workbench walkthrough in real Chromium (FLHR8 lane flh-browser wrote it; FLHR9 lane flh-browser2 ran and corrected it).
// Results and the browser used: docs/validation/V14-WORKBENCH-BROWSER.md.
//
// Usage (the instance is the throwaway one from `python3 -B scripts/release/tryout.py --keep DIR`):
//   BASE=http://127.0.0.1:<port>/ CHROMIUM=/path/to/chrome-or-headless-shell OUT=<dir> \
//   PW=<dir containing node_modules/playwright-core> [SCHEME=dark|light] [STEPS=name,name] node walkthrough.mjs
// BASE must be 127.0.0.1 and not 8080 or 5173. Every request to anything but BASE's own host and port is blocked and counted:
// any is a failure. Exit 0 = all steps passed, 1 = a step failed, 2 = refused BASE, 3 = the browser could not start.
// SCHEME is the browser's colour scheme (the workbench is dark by default); STEPS runs only the named steps.
//
// Steps: Home; This week previous/next/last 8 weeks; French character bar; learning-record totals and
// JSONL link; "Have I asked this before?"; history export choices; Listening transcript from a
// file; Reading passage from a file; Notebook retry word differences; Notebook retry by keyboard alone;
// Notebook Practice word differences; dictation keys and focus. Each runs at 1280x800 and 390x844 with a
// no-horizontal-scroll check; the console must stay free of errors. The dictation step uses a stand-in
// speech engine (no real voice). Screenshots: <SCHEME>-<size>-<step>.png (whole page) and -view.png (what
// the learner sees where the step ended).
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const BASE = process.env.BASE;
const OUT = process.env.OUT || ".";
const I18N = process.env.I18N_DIR || new URL("../../../web/src/i18n", import.meta.url).pathname;
// The port is compared as a number after URL parsing: ":08080" is the daily 8080 too.
const basePort = (() => { try { return new URL(BASE).port; } catch { return ""; } })();
if (!BASE || !/^http:\/\/127\.0\.0\.1:(\d+)\//.test(BASE) || basePort === "8080" || basePort === "5173") {
  console.error("BASE must be http://127.0.0.1:<port>/ of a throwaway instance (not 8080 or 5173)");
  process.exit(2);
}
const require = createRequire((process.env.PW || ".") + "/");
const { chromium } = require("playwright-core");

// English catalog, split by namespace (en.ts plus en/*.ts).
const catalog = {};
for (const f of [`${I18N}/en.ts`, ...fs.readdirSync(`${I18N}/en`).filter((x) => x.endsWith(".ts") && !x.endsWith(".test.ts")).map((x) => `${I18N}/en/${x}`)]) {
  for (const m of fs.readFileSync(f, "utf8").matchAll(/^\s*"([^"]+)":\s*("(?:[^"\\\n]|\\.)*"),?\s*$/gm)) catalog[m[1]] = JSON.parse(m[2]);
}
const T = (key, vars = {}) => {
  if (catalog[key] === undefined) throw new Error(`missing catalog key ${key}`);
  return catalog[key].replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? `{${k}}`));
};

const SCHEME = process.env.SCHEME === "light" ? "light" : "dark"; // the workbench is dark unless the browser asks for light
const ONLY = process.env.STEPS ? process.env.STEPS.split(",") : null; // run only these steps while debugging
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM, args: ["--no-sandbox"] });
} catch (e) {
  console.error("browser could not start:", String(e.message).split("\n")[0]);
  process.exit(3);
}

const results = [];
const foreign = [];
const consoleErrors = [];
const sizes = [
  { name: "desktop", width: 1280, height: 800 },
  { name: "phone", width: 390, height: 844 },
];
// A word the browser had to break across two lines ("Producti-on") has two or more rects on different lines.
const brokenWords = (page, selector) =>
  page.evaluate((sel) => {
    const bad = [];
    for (const el of document.querySelectorAll(sel)) {
      if (!el.getClientRects().length) continue;
      const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        for (const m of n.textContent.matchAll(/\S+/g)) {
          const r = document.createRange();
          r.setStart(n, m.index);
          r.setEnd(n, m.index + m[0].length);
          const tops = new Set([...r.getClientRects()].map((q) => Math.round(q.top / 4)));
          if (tops.size > 1) bad.push(m[0]);
        }
      }
    }
    return bad;
  }, selector);

const ok = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
const fits = async (page) => {
  const w = await page.evaluate(() => ({ s: document.documentElement.scrollWidth, i: window.innerWidth }));
  ok(w.s <= w.i + 1, `horizontal scroll: scrollWidth ${w.s} > innerWidth ${w.i}`);
};

for (const size of sizes) {
  const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height }, reducedMotion: "reduce", acceptDownloads: true, colorScheme: SCHEME });
  // A stand-in for the browser's speech engine: one local French voice that "plays" instantly and records what it was
  // given. It proves the page asks for the right text; it is NOT real speech (no real voice is tested here).
  await ctx.addInitScript(() => {
    const voice = { name: "Test FR", lang: "fr-FR", localService: true, default: true, voiceURI: "test-fr" };
    window.__spoken = [];
    const fake = { speaking: false, pending: false, paused: false, getVoices: () => [voice], cancel() {}, pause() {}, resume() {}, addEventListener() {}, removeEventListener() {},
      speak(u) { window.__spoken.push({ text: u.text, rate: u.rate }); setTimeout(() => u.onend && u.onend(new Event("end")), 30); } };
    Object.defineProperty(window, "speechSynthesis", { value: fake, configurable: true });
    // The real utterance refuses a voice object that is not the browser's own, so it is replaced as well.
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; this.rate = 1; this.lang = ""; this.voice = null; } };
  });
  await ctx.route("**/*", (route) => {
    const u = new URL(route.request().url());
    if (u.host !== new URL(BASE).host) { // the throwaway instance only: another loopback port (the daily 8080, the dev 5173) is foreign too
      foreign.push(u.href);
      return route.abort();
    }
    return route.continue();
  });
  const page = await ctx.newPage();
  page.on("console", (m) => m.type() === "error" && consoleErrors.push(`${SCHEME} ${size.name}: ${m.text()}`));
  page.on("pageerror", (e) => consoleErrors.push(`${SCHEME} ${size.name}: pageerror ${e.message}`));
  const go = async (view) => {
    await page.goto(`${BASE}#/${view}`);
    await page.waitForLoadState("networkidle");
  };
  const step = async (name, fn) => {
    if (ONLY && !ONLY.includes(name)) return;
    const label = `${SCHEME} ${size.name} ${name}`;
    try {
      await fn();
      await fits(page);
      results.push({ label, ok: true });
    } catch (e) {
      results.push({ label, ok: false, error: String(e.message).split("\n")[0] });
    }
    await page.screenshot({ path: path.join(OUT, `${SCHEME}-${size.name}-${name.replace(/\W+/g, "-")}.png`), fullPage: true }).catch(() => {});
    // What the learner sees where the step ended (the focused control scrolled into view), at true size.
    await page.evaluate(() => document.activeElement?.scrollIntoView?.({ block: "center" })).catch(() => {});
    await page.screenshot({ path: path.join(OUT, `${SCHEME}-${size.name}-${name.replace(/\W+/g, "-")}-view.png`) }).catch(() => {});
  };

  await step("home", async () => {
    await go("home");
    await page.getByRole("heading", { name: T("home.heading") }).waitFor({ timeout: 5000 });
    ok((await page.getByRole("button", { name: /Open the Mistake Notebook/ }).count()) + (await page.getByRole("link", { name: /Open the Mistake Notebook/ }).count()) > 0, "no notebook entry on Home");
  });

  await step("this-week", async () => {
    await go("today");
    const prev = page.getByRole("button", { name: T("week.previous") });
    const next = page.getByRole("button", { name: T("week.next") });
    await prev.waitFor({ timeout: 5000 });
    ok((await next.getAttribute("aria-disabled")) === "true", "Next week should be unavailable on the current week");
    const reads = [];
    page.on("request", (r) => /learning-week/.test(r.url()) && reads.push(r.url()));
    await prev.click();
    await page.waitForLoadState("networkidle");
    ok(reads.some((u) => /weeks_ago=1/.test(u)), "Previous week did not read weeks_ago=1");
    ok((await next.getAttribute("aria-disabled")) !== "true", "Next week should be available after going back");
    await next.click();
    await page.waitForLoadState("networkidle");
    ok((await next.getAttribute("aria-disabled")) === "true", "Next week should be unavailable again");
    await page.getByRole("button", { name: T("week.recent.toggle") }).click();
    // The week table above has rows of its own: count only the table captioned "Counts for each of the last 8 weeks in …".
    const recent = page.getByRole("table", { name: /last 8 weeks/ });
    await recent.waitFor({ timeout: 5000 });
    // Rows read "Loading…" until each week answers; a ready row is named by its dates, not by "This week".
    await recent.getByText(T("week.recent.loading")).first().waitFor({ state: "detached", timeout: 10000 }).catch(() => {});
    const rows = await recent.locator("tbody tr").count();
    ok(rows === 8, `last 8 weeks: expected 8 rows, saw ${rows}`);
    ok((await brokenWords(page, ".week-table thead th")).length === 0, `week table headers break words: ${(await brokenWords(page, ".week-table thead th")).join(", ")}`);
    const first = await recent.locator("tbody tr").first().locator("th").innerText();
    ok(/^\w{3}, \w{3} \d+ to \w{3}, \w{3} \d+$/.test(first), `first last-8-weeks row is not a date range: ${first}`);
    ok((await recent.getByText(T("week.recent.loading")).count()) === 0, "some of the last 8 weeks rows still say Loading…");
  });

  await step("french-characters", async () => {
    await go("records");
    // The search field is type="search" (role searchbox, not textbox); the intake form above it is hidden until opened.
    const search = page.getByRole("search");
    const box = search.getByRole("searchbox");
    await box.waitFor({ timeout: 5000 });
    await box.fill("a b");
    await box.focus();
    await box.evaluate((el) => el.setSelectionRange(1, 1));
    const bar = search.getByRole("toolbar", { name: T("accents.toolbar") });
    await bar.waitFor({ timeout: 5000 });
    await bar.getByRole("button", { name: T("accents.insert", { char: "é" }) }).click();
    ok((await box.inputValue()) === "aé b", `é was not written at the cursor: ${JSON.stringify(await box.inputValue())}`);
  });

  await step("record-totals-and-jsonl", async () => {
    await go("records");
    const totals = page.getByRole("group", { name: T("records.totals.label") });
    await totals.waitFor({ timeout: 5000 });
    ok(/\d+ learning records? in total/.test(await totals.innerText()), "totals line missing");
    const link = page.getByRole("link", { name: T("records.export.link") });
    const href = await link.getAttribute("href");
    ok(/learning-records\/export/.test(href ?? ""), `JSONL link href ${href}`);
    const res = await ctx.request.get(new URL(href, BASE).href);
    ok(res.ok(), `JSONL download answered ${res.status()}`);
    const lines = (await res.text()).split("\n").filter(Boolean);
    ok(lines.length > 0 && lines.every((l) => JSON.parse(l) !== undefined), "JSONL lines do not parse");
  });

  await step("prior-questions", async () => {
    await go("records");
    // The question intake sits in a hidden block until "Add a learning question" is pressed.
    await page.getByRole("button", { name: T("records.showImport") }).click();
    const ask = page.getByRole("button", { name: T("intake.prior.ask") });
    await ask.waitFor({ timeout: 5000 });
    const field = page.locator("#capture-import textarea").first();
    await field.fill("parler le japonais");
    await ask.click();
    await page.getByText(/Matching records found|No earlier question close to this one/).first().waitFor({ timeout: 5000 });
    ok((await page.getByText(T("intake.prior.title")).count()) > 0, "no Earlier questions block");
  });

  await step("history-export-options", async () => {
    await go("today");
    await page.getByRole("button", { name: T("portable.open") }).click();
    const entries = page.getByLabel(T("portable.option.entries"));
    await entries.waitFor({ timeout: 5000 });
    const texts = page.getByLabel(T("portable.option.entryTexts").slice(0, 30));
    ok(await texts.isDisabled(), "Original text option should be disabled until Everyday questions is ticked");
    await entries.check();
    ok(await texts.isEnabled(), "Original text option should be enabled after ticking Everyday questions");
  });

  await step("listening-transcript-file", async () => {
    await go("listening");
    const input = page.locator('input[type="file"]:visible').first();
    await input.waitFor({ timeout: 5000 });
    const dir = fs.mkdtempSync(path.join(OUT, "srt-"));
    const f = path.join(dir, "t.srt");
    fs.writeFileSync(f, "1\n00:00:01,000 --> 00:00:03,000\nBonjour, tout le monde.\n\n2\n00:00:03,500 --> 00:00:05,000\nÇa va très bien.\n");
    await input.setInputFiles(f);
    await page.getByText(/Loaded t\.srt: 2 timed lines/).waitFor({ timeout: 5000 });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await step("reading-passage-file", async () => {
    await go("reading");
    const input = page.locator('input[type="file"]:visible').first();
    await input.waitFor({ timeout: 5000 });
    const dir = fs.mkdtempSync(path.join(OUT, "md-"));
    const f = path.join(dir, "p.md");
    fs.writeFileSync(f, "# Le marché\n\nLe samedi, Élodie va au [[marché]] avec sa sœur.\n");
    await input.setInputFiles(f);
    await page.getByText(/Loaded p\.md/).waitFor({ timeout: 5000 });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await step("notebook-retry-word-differences", async () => {
    await go("notebook");
    // The sample data already has one item marked for retry ("Mark for retry" would only toggle it).
    await page.getByRole("button", { name: T("notebook.mode.retry"), exact: true }).click();
    await page.getByRole("button", { name: T("notebook.retry.start") }).click();
    const answer = page.getByLabel(T("notebook.retry.try"));
    await answer.waitFor({ timeout: 5000 });
    await answer.fill("zzz qqq");
    await page.getByRole("button", { name: T("notebook.retry.reveal") }).click();
    const diff = page.getByRole("group", { name: /^Differences from the/ });
    await diff.waitFor({ timeout: 5000 });
    ok((await diff.getByText(T("notebook.diff.typed")).count()) > 0, "no 'You typed:' line among the word differences");
  });


  // Focus must be visible wherever the keyboard lands: an outline or a ring from box-shadow.
  const focusVisible = () =>
    page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return { ok: false, what: "body" };
      const c = getComputedStyle(el);
      const outline = c.outlineStyle !== "none" && parseFloat(c.outlineWidth) > 0;
      const ring = c.boxShadow !== "none";
      return { ok: outline || ring, what: `${el.tagName.toLowerCase()} ${(el.textContent || el.id || "").trim().slice(0, 40)}` };
    });
  // Press Tab until the focused element's accessible text matches, checking each stop shows focus.
  const tabTo = async (pattern, max = 60) => {
    for (let i = 0; i < max; i++) {
      await page.keyboard.press("Tab");
      const f = await focusVisible();
      ok(f.ok, `no visible focus on ${f.what}`);
      const hit = await page.evaluate((src) => {
        const el = document.activeElement;
        const text = (el?.getAttribute("aria-label") || el?.textContent || "") + " " + (el?.labels ? [...el.labels].map((l) => l.textContent).join(" ") : "");
        return new RegExp(src).test(text);
      }, pattern.source);
      if (hit) return;
    }
    throw new Error(`Tab never reached ${pattern} in ${max} presses`);
  };

  await step("notebook-retry-keyboard-only", async () => {
    await go("notebook");
    // The workbench keeps a visited screen mounted, so the retry session of the step above would still be running.
    await page.reload();
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: T("notebook.mode.retry"), exact: true }).focus();
    await page.keyboard.press("Enter");
    await tabTo(new RegExp(T("notebook.retry.start")));
    await page.keyboard.press("Enter");
    await tabTo(new RegExp(T("notebook.retry.try").replace(/[()]/g, "\\$&")));
    await page.keyboard.type("zzz qqq");
    await tabTo(new RegExp(T("notebook.retry.reveal")));
    await page.keyboard.press("Enter");
    await page.getByRole("group", { name: /^Differences from the/ }).waitFor({ timeout: 5000 });
    await tabTo(new RegExp(`^\\s*${T("notebook.retry.got")}`));
    await page.keyboard.press("Space");
    ok((await page.getByRole("button", { name: T("notebook.retry.got") }).getAttribute("aria-pressed")) === "true", "Space did not mark 'I had it'");
    // With one item marked for retry the last button is Finish.
    const last = page.getByRole("button", { name: new RegExp(`^(${T("notebook.retry.next")}|${T("notebook.retry.finish")})$`) });
    await tabTo(new RegExp(`^\\s*(${T("notebook.retry.next")}|${T("notebook.retry.finish")})`));
    await page.keyboard.press("Enter");
    await last.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
    await page.getByRole("heading", { name: T("notebook.retry.done") }).waitFor({ timeout: 5000 });
  });

  await step("notebook-practice-word-differences", async () => {
    await go("notebook");
    await page.getByRole("button", { name: T("notebook.mode.practice"), exact: true }).click();
    const list = page.getByRole("list", { name: T("notePractice.select.label") });
    await list.waitFor({ timeout: 5000 });
    await list.getByRole("checkbox").first().check();
    await page.getByRole("button", { name: /^Preview 1 draft/ }).click();
    // Keyboard: Ctrl+Enter approves from inside the preview.
    await page.getByRole("textbox", { name: T("notePractice.draft.question") }).first().focus();
    await page.keyboard.press("Control+Enter");
    await page.getByRole("button", { name: T("notePractice.practiseNow") }).click();
    const answer = page.getByLabel(T("notebook.retry.try"));
    await answer.waitFor({ timeout: 5000 });
    await answer.fill("zzz qqq");
    await page.getByRole("button", { name: T("notebook.retry.reveal") }).click();
    const diff = page.getByRole("group", { name: /^Differences from the/ });
    await diff.waitFor({ timeout: 5000 });
    ok((await diff.getByText(T("notebook.diff.typed")).count()) > 0, "no 'You typed:' line among the Notebook Practice word differences");
  });

  await step("dictation-keys-and-focus", async () => {
    await go("listening");
    await page.getByRole("button", { name: /^Open À l.accueil/ }).first().click();
    await page.getByRole("button", { name: T("dictation.open") }).click();
    const box = page.getByLabel(T("dictation.answer"));
    await box.waitFor({ timeout: 5000 });
    const select = page.getByLabel(T("dictation.sentence"), { exact: true });
    const before = await select.inputValue();
    await page.getByRole("button", { name: T("dictation.play"), exact: true }).click();
    await page.waitForFunction(() => window.__spoken.length > 0);
    const spoken = await page.evaluate(() => window.__spoken[0]);
    ok(spoken.text && spoken.text.length > 3, "play did not hand a sentence to the voice");
    await box.focus();
    await page.keyboard.type("zzz qqq");
    await page.keyboard.press("Control+Enter");
    await page.getByRole("region", { name: T("dictation.result.region") }).waitFor({ timeout: 5000 });
    ok((await page.getByText(T("dictation.result.original")).count()) > 0, "Ctrl+Enter did not show the original sentence");
    await page.keyboard.press("Alt+ArrowDown");
    await page.waitForFunction((v) => document.querySelector('select[id^="dictation-sentence-"]')?.value !== v, before, { timeout: 3000 }).catch(() => {});
    ok((await select.inputValue()) !== before, "Alt+ArrowDown did not move to the next sentence");
    const f = await focusVisible();
    ok(f.what.startsWith("textarea") || f.what.startsWith("input"), `focus left the answer box after Alt+ArrowDown (now ${f.what})`);
    await page.keyboard.press("Alt+ArrowUp");
    ok((await select.inputValue()) === before, "Alt+ArrowUp did not come back");
  });

  await ctx.close();
}
await browser.close();

console.log(JSON.stringify({ results, foreignRequests: foreign, consoleErrors, notCovered: ["real speech voices (the dictation step uses a stand-in engine)", "screen readers", "Safari and Firefox", "a real phone"] }, null, 1));
const failed = results.filter((r) => !r.ok).length + foreign.length + consoleErrors.length;
process.exit(failed ? 1 : 0);
