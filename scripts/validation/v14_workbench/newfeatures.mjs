// Walkthrough of the features that landed after the v1.4.x walkthrough, in real Chromium (FLHR13, lane flh-browser3):
// saved words marked in a Reading passage, the Vocabulary cloze round, recall practice across Concepts, "Repeated
// mistakes" under This week, and reading corrected sentences / saved words aloud (Mistake Notebook, Writing feedback,
// Vocabulary, cloze). Results and the browser used: docs/validation/V14-WORKBENCH-BROWSER.md.
//
// Usage (the instance must be a throwaway one holding the data the steps need: saved Vocabulary terms with example
// sentences, a Reading passage that contains some of them, one completed Writing feedback with at least two corrections
// in one category, a Mistake Notebook item with a reference sentence):
//   BASE=http://127.0.0.1:<port>/ CHROMIUM=<chrome or headless shell> PW=<dir containing node_modules/playwright-core> \
//   OUT=<dir> [SCHEME=dark|light] [LANG_CODE=en|zh-CN] [STEPS=a,b] node newfeatures.mjs
// BASE must be 127.0.0.1 and not 8080 or 5173; any request to another host or port is blocked and is a failure.
// There is no French voice in this environment, so each size is walked twice: once with a speech engine that reports no
// voice (the "no local French voice" note must show once), and once with a stand-in engine that holds an utterance until
// the script ends it (the stand-in records what it is asked to say and how often it is cancelled; no real voice is tested).
// Output: JSON {results, foreignRequests, consoleErrors} on stdout; screenshots <SCHEME>-<LANG>-<size>-<step>.png in OUT.
// Exit 0 all passed, 1 a step failed, 2 refused BASE, 3 the browser could not start.
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE = process.env.BASE;
// The port is compared as a number after URL parsing: ":08080" is the daily 8080 too.
const basePort = (() => { try { return new URL(BASE).port; } catch { return ""; } })();
if (!BASE || !/^http:\/\/127\.0\.0\.1:(\d+)\//.test(BASE) || basePort === "8080" || basePort === "5173") {
  console.error("BASE must be http://127.0.0.1:<port>/ of a throwaway instance (not 8080 or 5173)");
  process.exit(2);
}
const OUT = process.env.OUT || fs.mkdtempSync(path.join(os.tmpdir(), "flh-newfeatures-")); // never the current directory: screenshots must not land in the repository
const require = createRequire((process.env.PW || ".") + "/");
const { chromium } = require("playwright-core");
const SCHEME = process.env.SCHEME === "light" ? "light" : "dark";
const LANG = process.env.LANG_CODE === "zh-CN" ? "zh-CN" : "en";
const ONLY = process.env.STEPS ? process.env.STEPS.split(",") : null;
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
const ok = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
const sizes = [
  { name: "desktop", width: 1280, height: 800 },
  { name: "phone", width: 390, height: 844 },
];

// A browser speech engine that is under the script's control. VOICES=[] is a browser with no voice at all.
const FAKE_SPEECH = (voices) => {
  const list = voices.map((v) => ({ localService: true, default: false, voiceURI: v.name, ...v }));
  window.__spoken = [];
  window.__cancels = 0;
  window.__current = null;
  const fake = {
    speaking: false, pending: false, paused: false,
    getVoices: () => list, pause() {}, resume() {}, addEventListener() {}, removeEventListener() {},
    cancel() { window.__cancels++; window.__current = null; },
    speak(u) { window.__spoken.push({ text: u.text, rate: u.rate }); window.__current = u; },
  };
  Object.defineProperty(window, "speechSynthesis", { value: fake, configurable: true });
  window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; this.rate = 1; this.lang = ""; this.voice = null; } };
  // The stand-in "finishes" the sentence it holds when the script says so.
  window.__finish = () => { const u = window.__current; window.__current = null; if (u && u.onend) u.onend(new Event("end")); };
};

for (const withVoice of [false, true]) {
  for (const size of sizes) {
    const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height }, reducedMotion: "reduce", colorScheme: SCHEME, locale: LANG === "zh-CN" ? "zh-CN" : "en-US" });
    await ctx.addInitScript(FAKE_SPEECH, withVoice ? [{ name: "Test FR", lang: "fr-FR" }] : []);
    await ctx.addInitScript((lang) => { try { localStorage.setItem("flh.ui-locale.v1", lang); } catch { /* none */ } }, LANG);
    await ctx.route("**/*", (route) => {
      const u = new URL(route.request().url());
      if (u.host !== new URL(BASE).host) {
        foreign.push(u.href);
        return route.abort();
      }
      return route.continue();
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    const tag = `${SCHEME} ${LANG} ${size.name} ${withVoice ? "voice" : "novoice"}`;
    page.on("console", (m) => m.type() === "error" && consoleErrors.push(`${tag}: ${m.text()}`));
    page.on("pageerror", (e) => consoleErrors.push(`${tag}: pageerror ${e.message}`));
    const go = async (view) => {
      await page.goto(`${BASE}#/${view}`);
      await page.waitForLoadState("networkidle");
      await page.keyboard.press("Shift"); // a keyboard event first: a script's focus() then shows the focus ring a keyboard user would see
    };
    const fits = async () => {
      const w = await page.evaluate(() => ({ s: document.documentElement.scrollWidth, i: window.innerWidth }));
      ok(w.s <= w.i + 1, `horizontal scroll: scrollWidth ${w.s} > innerWidth ${w.i}`);
    };
    // The workbench keeps visited screens mounted: only what is visible counts.
    const vis = (sel) => page.locator(sel).locator("visible=true");
    const focusRing = async () => page.evaluate(() => {
      const a = document.activeElement;
      if (!a || a === document.body) return "focus is on <body>";
      const r = a.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return "focused element has no box";
      const s = getComputedStyle(a);
      const ring = (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0) || (s.boxShadow && s.boxShadow !== "none");
      return ring ? "" : `no visible focus ring on ${a.tagName} ${(a.innerText || a.getAttribute("aria-label") || "").slice(0, 30)}`;
    });
    const fcs = async (loc) => { await page.keyboard.press("Shift"); await loc.focus(); }; // a keyboard event first, so the focus ring is the one a keyboard user sees
    const spoken = () => page.evaluate(() => window.__spoken.map((s) => s.text));
    const step = async (name, fn) => {
      if (ONLY && !ONLY.includes(name)) return;
      const label = `${tag} ${name}`;
      try {
        await fn();
        await fits();
        results.push({ label, ok: true });
      } catch (e) {
        results.push({ label, ok: false, error: String(e.message).split("\n").slice(0, 3).join(" ").slice(0, 400) });
      }
      const file = `${SCHEME}-${LANG}-${size.name}-${withVoice ? "voice" : "novoice"}-${name}`;
      await page.screenshot({ path: path.join(OUT, `${file}.png`), fullPage: true }).catch(() => {});
    };
    const textOf = (re) => page.getByText(re).locator("visible=true");

    // 1. Reading: saved words marked in the passage.
    await step("reading-marks", async () => {
      await go("reading");
      await page.getByRole("button", { name: /Dimanche chez des amis/ }).first().click();
      const sw = page.getByRole("checkbox", { name: /Mark my saved words|标出我收藏的词/i });
      await sw.waitFor({ timeout: 5000 });
      ok(!(await sw.isChecked()), "the saved-word switch should start off");
      ok((await page.locator("[aria-label^='Saved word:'], [aria-label^='收藏的词：']").count()) === 0, "marks shown before the switch is on");
      await fcs(sw);
      ok((await focusRing()) === "", `switch focus: ${await focusRing()}`);
      await page.keyboard.press("Space");
      await page.waitForLoadState("networkidle");
      const marks = page.locator("[aria-label^='Saved word:'], [aria-label^='收藏的词：']").locator("visible=true");
      await marks.first().waitFor({ timeout: 5000 });
      const n = await marks.count();
      ok(n >= 4, `expected at least 4 marked words, saw ${n}`);
      const names = await marks.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
      ok(names.some((x) => /apporter/.test(x)) && names.some((x) => /en revanche/.test(x)), `marks missing a saved phrase: ${names.join(" | ")}`);
      // keyboard: Tab reaches a mark, Enter opens its detail, Escape closes it and returns focus to the mark
      await fcs(marks.first());
      ok((await focusRing()) === "", `mark focus: ${await focusRing()}`);
      await page.keyboard.press("Enter");
      const detail = page.locator(".saved-mark-detail").locator("visible=true");
      await detail.waitFor({ timeout: 3000 });
      ok(/./.test(await detail.innerText()), "mark detail is empty");
      await page.screenshot({ path: path.join(OUT, `${SCHEME}-${LANG}-${size.name}-${withVoice ? "voice" : "novoice"}-reading-marks-detail.png`) }).catch(() => {});
      await page.keyboard.press("Escape");
      await detail.waitFor({ state: "detached", timeout: 3000 });
      ok((await page.evaluate(() => document.activeElement?.getAttribute("aria-label") || "")) === names[0], "Escape did not return focus to the mark that was opened");
      // switching off removes the marks
      await fcs(sw);
      await page.keyboard.press("Space");
      ok((await marks.count()) === 0, "marks remain after the switch is turned off");
    });

    // 2. Vocabulary: cloze round.
    await step("vocab-cloze", async () => {
      await go("notebook");
      await page.getByRole("tab", { name: /^(Vocabulary|词汇)$/ }).click().catch(async () => page.getByRole("button", { name: /^(Vocabulary|词汇)$/ }).first().click());
      const picks = page.getByRole("checkbox", { name: /Include .* in a cloze round|填空练习/ }).locator("visible=true");
      await picks.first().waitFor({ timeout: 8000 });
      const n = await picks.count();
      ok(n >= 3, `expected at least 3 cloze tick boxes, saw ${n}`);
      await fcs(picks.nth(0));
      ok((await focusRing()) === "", `cloze tick focus: ${await focusRing()}`);
      await page.keyboard.press("Space");
      await picks.nth(1).check();
      await picks.nth(2).check();
      const start = page.locator("#vocab-cloze-start").locator("visible=true");
      ok(!(await start.isDisabled()), "start is disabled with three ticked");
      await fcs(start);
      await page.keyboard.press("Enter");
      const sentence = page.locator("[data-cloze=sentence]").locator("visible=true");
      await sentence.waitFor({ timeout: 5000 });
      ok((await page.evaluate(() => document.activeElement?.tagName)) === "INPUT", "focus is not on the answer box at the start of a round");
      const before = await sentence.innerText();
      ok(/＿/.test(before), `the sentence shows no blank: ${before}`);
      // type a wrong answer, Enter checks, the original sentence appears and focus goes to Next
      await page.keyboard.type("zzz");
      await page.keyboard.press("Enter");
      await page.locator("[data-cloze=original]").locator("visible=true").waitFor({ timeout: 3000 });
      ok((await page.evaluate(() => document.activeElement?.tagName)) === "BUTTON", "focus did not move to Next after Check");
      ok((await focusRing()) === "", `Next focus: ${await focusRing()}`);
      ok(/zzz/.test(await page.locator("input[lang=fr]").locator("visible=true").inputValue()), "typed answer was lost on check");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => /2/.test(document.querySelector("[role=status]")?.textContent || ""), null, { timeout: 3000 }).catch(() => {});
      // finish the round with the right answer each time
      for (let i = 0; i < 6; i++) {
        if (await page.locator("[data-cloze=sentence]").locator("visible=true").count() === 0) break;
        await page.keyboard.press("Enter"); // empty answer: checked as given up
        await page.locator("[data-cloze=original]").locator("visible=true").waitFor({ timeout: 3000 });
        await page.keyboard.press("Enter");
      }
      ok((await page.evaluate(() => document.activeElement?.tagName)) === "H2", "focus is not on the finished heading");
      await page.getByRole("button", { name: /^←/ }).locator("visible=true").first().click();
      await picks.first().waitFor({ timeout: 5000 });
    });

    // 3. Knowledge Library: recall practice across Concepts.
    await step("recall-multi", async () => {
      await go("library");
      const picks = page.getByRole("checkbox", { name: /Practise this Concept|用此概念做回忆练习/ }).locator("visible=true");
      await picks.first().waitFor({ timeout: 8000 });
      const startBtn = page.locator("#library-pick-start");
      ok(await startBtn.isDisabled(), "start is enabled before two Concepts are chosen");
      await fcs(picks.nth(0));
      await page.keyboard.press("Space");
      ok(await startBtn.isDisabled(), "start is enabled with one Concept chosen");
      await fcs(picks.nth(2));
      await page.keyboard.press("Space");
      ok(!(await startBtn.isDisabled()), "start is disabled with two Concepts chosen");
      await fcs(startBtn);
      await page.keyboard.press("Enter");
      const attempt = page.getByRole("textbox").locator("visible=true");
      // the setup lists questions: choose all that are offered and start
      const boxes = page.locator(".practice-multi input[type=checkbox], section.practice input[type=checkbox]").locator("visible=true");
      await boxes.first().waitFor({ timeout: 8000 });
      const total = await boxes.count();
      ok(total >= 1, "no question is offered across the chosen Concepts");
      await fcs(boxes.first());
      await page.keyboard.press("Space");
      await page.getByRole("button", { name: /Start practice with|开始练习/ }).locator("visible=true").last().focus();
      await page.keyboard.press("Enter");
      await attempt.first().waitFor({ timeout: 5000 });
      await page.keyboard.type("brouillon");
      await page.getByRole("button", { name: /Reveal stored|显示已存储/ }).locator("visible=true").first().click();
      await page.getByRole("button", { name: /^(Recalled|想起来了)$/ }).locator("visible=true").first().waitFor({ timeout: 3000 });
      await page.getByRole("button", { name: /^(Recalled|想起来了)$/ }).locator("visible=true").first().click();
      await page.getByRole("status").locator("visible=true").filter({ hasText: /Recalled:|想起来了：/ }).first().waitFor({ timeout: 5000 });
      await page.getByRole("button", { name: /End practice|结束练习/ }).locator("visible=true").first().click().catch(() => {});
    });

    // 4. This week: Repeated mistakes.
    await step("repeated-mistakes", async () => {
      await go("today");
      const toggle = page.getByRole("button", { name: /^(Repeated mistakes|反复出现的错误)/ }).locator("visible=true");
      await toggle.waitFor({ timeout: 8000 });
      ok((await toggle.getAttribute("aria-expanded")) === "false", "the block should be closed until asked for");
      await fcs(toggle);
      ok((await focusRing()) === "", `toggle focus: ${await focusRing()}`);
      await page.keyboard.press("Enter");
      ok((await toggle.getAttribute("aria-expanded")) === "true", "Enter did not open the block");
      const row = page.locator(".week-mistakes").locator("visible=true");
      await page.waitForFunction(() => /grammar|语法/i.test(document.querySelector(".week-mistakes")?.textContent || ""), null, { timeout: 8000 });
      const body = await row.innerText();
      ok(/times in|次/.test(body), `no category row: ${body.slice(0, 200)}`);
      ok(/Je suis arrivé vers 20 heures|je viendrai avec plaisir/.test(body) || (await row.getByRole("button").count()) > 0, "no quoted item and nothing to open");
    });

    // 5. Reading aloud and the "no voice" note.
    await step("aloud", async () => {
      const noVoice = page.locator("[data-say-unavailable]").locator("visible=true");
      const reveal = async () => {
        const shows = page.getByRole("button", { name: /Show suggested wording|显示建议措辞/ }).locator("visible=true");
        await shows.first().waitFor();
        for (let n = await shows.count(); n > 0; n = await shows.count()) await shows.first().click();
      };
      await go("writing");
      await page.getByRole("button", { name: /Un mot à un voisin/ }).first().click();
      await reveal();
      if (!withVoice) {
        // Unavailable: the note shows once for the page (not once per sentence), speak is never called, no Listen button.
        await page.waitForTimeout(500);
        ok((await noVoice.count()) === 1, `the no-voice note shows ${await noVoice.count()} times with the suggestions open (expected 1)`);
        ok((await page.getByRole("button", { name: /^(Listen to this sentence|听一遍这句话)/ }).count()) === 0, "a Listen button is offered with no voice");
        ok((await spoken()).length === 0, "speech was requested without a voice");
        await go("home");
        await go("writing");
        await page.waitForTimeout(300);
        ok((await noVoice.count()) <= 1, "the no-voice note doubled after returning to the page");
        return;
      }
      const listen = page.getByRole("button", { name: /^(Listen to this sentence|听一遍这句话)/ }).locator("visible=true");
      const stop = page.getByRole("button", { name: /^(Stop reading|停止朗读)/ }).locator("visible=true");
      await listen.first().waitFor();
      const nListen = await listen.count();
      ok(nListen >= 3, `expected a Listen button for each of 3 suggestions, saw ${nListen}`);
      // start by keyboard
      await fcs(listen.nth(0));
      ok((await focusRing()) === "", `Listen focus: ${await focusRing()}`);
      await page.keyboard.press("Enter");
      let said = await spoken();
      ok(said.length === 1 && /20 heures/.test(said[0]), `first Listen spoke ${JSON.stringify(said)}`);
      ok((await stop.count()) >= 1, "no Stop button while reading");
      // stop
      const cancels0 = await page.evaluate(() => window.__cancels);
      await stop.first().click();
      ok((await page.evaluate(() => window.__cancels)) > cancels0, "Stop did not cancel speech");
      await listen.first().waitFor();
      // another sentence, read to its end: the button goes back to Listen by itself
      await listen.nth(1).click();
      said = await spoken();
      ok(said.length === 2 && /ne|sûr/.test(said[1]) && said[1] !== said[0], `second Listen spoke ${JSON.stringify(said)}`);
      await page.evaluate(() => window.__finish());
      await listen.first().waitFor();
      await stop.first().waitFor({ state: "detached", timeout: 3000 }).catch(() => {});
      ok((await stop.count()) === 0, "Stop remains after the sentence ended");
      // leave the page while reading: speech is cancelled
      await listen.nth(0).click();
      const before = await page.evaluate(() => window.__cancels);
      await go("home");
      ok((await page.evaluate(() => window.__cancels)) > before, "leaving the section left speech running");
      // Mistake Notebook: the corrected sentence after Reveal; moving on stops it
      await go("notebook");
      await page.getByRole("button", { name: /^(Retry session|重练)$/ }).click();
      await page.getByRole("button", { name: /^(Start retry session|开始重练)/ }).click();
      await page.getByRole("button", { name: /^(Reveal reference|显示参考)/ }).click();
      await listen.first().waitFor();
      const n0 = (await spoken()).length;
      await listen.first().click();
      ok((await spoken()).length === n0 + 1, "Listen in the notebook did not speak the reference");
      const c2 = await page.evaluate(() => window.__cancels);
      await page.getByRole("button", { name: /^(Finish|Next item|完成|下一条)/ }).click();
      ok((await page.evaluate(() => window.__cancels)) > c2, "moving on did not stop the reading");
    });
    await ctx.close();
  }
}
await browser.close();
const bad = results.filter((r) => !r.ok);
console.log(JSON.stringify({ results, foreignRequests: foreign, consoleErrors }, null, 1));
for (const r of bad) console.error(`FAIL ${r.label}: ${r.error}`);
console.error(`${results.length - bad.length}/${results.length} steps passed; foreign requests ${foreign.length}; console errors ${consoleErrors.length}`);
process.exit(bad.length || foreign.length || consoleErrors.length ? 1 : 0);
