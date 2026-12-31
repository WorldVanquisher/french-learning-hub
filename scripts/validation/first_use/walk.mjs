// First use on an empty database, in a real browser (round FLHR22, lane flh-firstuse; docs/validation/FIRST-USE-BROWSER.md).
// Walks the first ten minutes of a learner who has never used the workbench, at one window size per run (SIZE=desktop
// 1280x800, SIZE=phone 390x844), on a database that is EMPTY AT THE START of that run (use a new database per run):
//   Loop A (what the base offers): Home -> Reading -> an authored example -> answer, reveal, "I missed it" ->
//     Mistake Notebook -> mark for retry -> practise -> (next day) -> Review Today.
//   Loop B (acceptance A1): Reading/Listening -> save ONE word with one click -> My vocabulary -> a practice round ->
//     (next day) -> Review Today lists it. Each sub-step probes for the control a newcomer would look for; a missing control is
//     recorded as BLOCKED, not failed, so the script can be re-run unchanged after other lanes merge (selectors for
//     the new controls are the SAVE_WORD_* patterns below; adjust them to the merged wording if the probe says "absent").
// For every step it records: what is on the screen (heading + first words), whether the control for the next step was
// visible without scrolling, and the seconds the step took (script time, including a 600 ms settle: a lower bound for a
// person). Screenshots <size>-<NN>-<step>.png go to OUT.
//
// "The next day": the server reads the real clock and cannot be given another, so between the sessions
// shift_days.py (same directory) makes every stored timestamp of the throwaway database one day older, then a NEW browser
// context (a new page load) opens Review Today. This tests day-based listing/scheduling from stored dates; it does not
// test the server's clock, a real overnight, or a time zone change.
//
// Usage (a NEW EMPTY database, every provider disabled, server started by you on a free port above 18600, never 8080/5173):
//   DB_PATH=<dir>/app.db LISTEN_HOST=127.0.0.1 PORT=<port> READING_PROVIDER=disabled WRITING_PROVIDER=disabled \
//     LISTENING_PROVIDER=disabled go-built-server -web-dir <web/dist>
//   BASE=http://127.0.0.1:<port>/ DB=<dir>/app.db CHROMIUM=<chrome or headless shell> PW=<dir containing node_modules/playwright-core> \
//   OUT=<dir> SIZE=desktop|phone node walk.mjs
// DB is needed only for the next-day step; without it that step is "skipped". The database is modified (it is the walk).
// BASE must be 127.0.0.1 and not 8080/5173; any request to another host is blocked and counted as a failure.
// Output: JSON {sizes:[{size,steps:[...]}], foreignRequests, consoleErrors} on stdout and OUT/walk.json.
// Exit 0: loop A and loop B both completed, 1: some step blocked or failed (the report says which), 2 refused BASE, 3 no browser.
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.env.BASE;
const basePort = (() => { try { return new URL(BASE).port; } catch { return ""; } })();
if (!BASE || !/^http:\/\/127\.0\.0\.1:(\d+)\//.test(BASE) || basePort === "8080" || basePort === "5173") {
  console.error("BASE must be http://127.0.0.1:<port>/ of a throwaway instance (not 8080 or 5173)");
  process.exit(2);
}
const OUT = process.env.OUT || fs.mkdtempSync(path.join(os.tmpdir(), "flh-firstuse-"));
fs.mkdirSync(OUT, { recursive: true });
const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire((process.env.PW || ".") + "/");
const { chromium } = require("playwright-core");
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM, args: ["--no-sandbox"] });
} catch (e) {
  console.error("browser could not start:", String(e.message).split("\n")[0]);
  process.exit(3);
}
const SIZES = [
  { name: "desktop", width: 1280, height: 800 },
  { name: "phone", width: 390, height: 844 },
].filter((s) => s.name === process.env.SIZE);
if (SIZES.length !== 1) { console.error("SIZE must be desktop or phone"); process.exit(2); }

// What a newcomer would look for to keep a word. Loop B probes these; "absent" means BLOCKED.
const SAVE_WORD_BUTTON = /^(save (this )?(word|term)|save to my vocabulary|add to my vocabulary|收藏(这个)?(词|生词)?|加入(我的)?词汇)/i;
const SAVE_WORD_CONFIRM = /^(save|add|save word|收藏|保存)$/i;

let listeningDepth = null; // screens between the top of Listening and the workbook-script import list
const foreign = [];
const consoleErrors = [];
const report = [];
const ok = (c, m) => { if (!c) throw new Error(m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeWalker(page, size, start = 0) {
  const steps = [];
  let n = start;
  const vis = (loc) => loc.locator("visible=true");
  const main = () => vis(page.locator("main, [role=main]")).first();
  const saw = async () => {
    const h = await vis(page.getByRole("heading")).first().innerText().catch(() => "");
    const t = (await main().innerText().catch(() => "")).replace(/\s+/g, " ").trim();
    return `${h.trim()} :: ${t.slice(0, 220)}`;
  };
  // next: a locator for the control the next step uses; reports whether it was on the first screen.
  async function nextState(next) {
    if (!next) return "n/a";
    const loc = vis(next).first();
    if ((await loc.count()) === 0) return "not found";
    const box = await loc.boundingBox();
    if (!box) return "not found";
    const vp = page.viewportSize();
    return box.y + box.height <= vp.height && box.x + box.width <= vp.width && box.y >= 0 ? "visible on the first screen" : "below the fold or off-screen";
  }
  async function step(key, title, fn, next) {
    n++;
    const t0 = Date.now();
    let status = "ok", note = "";
    try {
      const r = await fn();
      if (r && r.blocked) { status = "blocked"; note = r.blocked; }
    } catch (e) {
      status = "failed"; note = String(e.message).split("\n")[0].slice(0, 300);
    }
    await sleep(600);
    const seconds = Math.round((Date.now() - t0) / 100) / 10;
    const shot = `${size.name}-${String(n).padStart(2, "0")}-${key}.png`;
    await page.screenshot({ path: path.join(OUT, shot) }).catch(() => {});
    const scrollX = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth).catch(() => false);
    const rec = { n, key, title, status, note: note || (key === "listening" && listeningDepth != null ? `the import list starts ${listeningDepth} screens below the top of the page` : ""), saw: await saw(), nextControl: await nextState(next), seconds, horizontalScroll: scrollX, screenshot: shot };
    steps.push(rec);
    console.error(`[${size.name} ${String(n).padStart(2, "0")}] ${status.toUpperCase().padEnd(7)} ${title} (${seconds}s) next: ${rec.nextControl}${note ? " — " + note : ""}`);
    return rec;
  }
  return { steps, step, vis, main };
}

async function newPage(size) {
  const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height }, reducedMotion: "reduce", locale: "en-US" });
  await ctx.route("**/*", (route) => {
    const u = new URL(route.request().url());
    if (u.host !== new URL(BASE).host) { foreign.push(u.href); return route.abort(); }
    return route.continue();
  });
  const page = await ctx.newPage();
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(`${size.name}: ${m.text().slice(0, 200)}`); });
  page.on("pageerror", (e) => consoleErrors.push(`${size.name}: pageerror ${String(e.message).slice(0, 200)}`));
  return { ctx, page };
}

const ANSWER = "Il prévient la locataire du passage du technicien.";

for (const size of SIZES) {
  const { ctx, page } = await newPage(size);
  const w = makeWalker(page, size);
  const { step, vis } = w;
  const btn = (name) => page.getByRole("button", { name });
  const link = (name) => page.getByRole("link", { name });
  let leftReading = false;

  await step("open", "Open the app on an empty database", async () => {
    await page.goto(BASE);
    await page.getByRole("heading").first().waitFor({ timeout: 8000 });
  }, btn(/Open Reading/));

  await step("home-to-reading", "From Home, open Reading", async () => {
    await vis(btn(/Open Reading/)).first().click();
    await page.getByText(/Authored examples/i).first().waitFor({ timeout: 5000 });
  }, btn(/Use this example/));

  await step("pick-example", "Open the first authored example", async () => {
    await vis(btn(/Use this example/)).first().click();
    await page.getByText("Reveal answers and evidence").first().waitFor({ timeout: 8000 });
  }, page.getByRole("textbox"));

  // Loop B probe 1: keep a word from the passage with one click.
  await step("save-word-from-reading", "Select a word in the passage and save it as vocabulary", async () => {
    // The passage is shown as paragraphs "p1 ...". Double-click on a word near the start of the first one.
    const para = vis(page.locator("p, li").filter({ hasText: /^p1\s/ })).first();
    if (!(await para.count())) return { blocked: "could not find the passage's first paragraph" };
    const box = await para.boundingBox();
    await page.mouse.dblclick(box.x + 70, box.y + Math.min(14, box.height / 2));
    const b = vis(btn(SAVE_WORD_BUTTON));
    if (!(await b.count())) return { blocked: "absent: no control to save a selected word (looked for a button matching " + SAVE_WORD_BUTTON + ")" };
    await b.first().click();
    const confirm = vis(btn(SAVE_WORD_CONFIRM));
    if (await confirm.count()) await confirm.first().click();
    await page.getByText(/saved|收藏了|已保存/i).first().waitFor({ timeout: 4000 });
  }, null);

  await step("answer-reveal", "Answer question 1 and reveal", async () => {
    await vis(page.getByRole("textbox")).first().fill(ANSWER);
    await vis(btn(/Reveal answers/)).first().click();
    await page.getByText(/Reference answer/).first().waitFor({ timeout: 5000 });
  }, btn(/I missed it/));

  await step("missed", "Mark the first question 'I missed it'", async () => {
    await vis(btn(/I missed it/)).first().click();
  }, btn(/Save as a learning question/));

  // "I missed it" alone keeps nothing; a newcomer has to find "Save as a learning question…".
  await step("save-miss", "Keep the miss: Save as a learning question, then Save learning record", async () => {
    await vis(btn(/Save as a learning question/)).first().click();
    const box = vis(page.getByRole("textbox", { name: /What did you miss/ }));
    if (await box.count()) { if (!(await box.first().inputValue())) await box.first().fill("Je ne comprends pas cette phrase."); }
    await vis(btn(/Save learning record/)).first().click();
    await page.getByText(/saved|Open the record|record #/i).first().waitFor({ timeout: 6000 });
  }, btn(/^Mistake Notebook/));

  await step("to-notebook", "Open Mistake Notebook", async () => {
    await vis(page.getByRole("link", { name: /Mistake Notebook/ })).or(vis(btn(/^Mistake Notebook/))).first().click();
    await page.getByRole("heading", { name: /Mistake Notebook/ }).first().waitFor({ timeout: 5000 });
  }, btn(/Mark for retry|Retry/));
  leftReading = true;

  await step("mark-retry", "See the saved miss; mark it for retry", async () => {
    const b = vis(btn(/Mark for retry|Mark .* retry/i));
    if (!(await b.count())) return { blocked: "no saved miss in the notebook, or no Mark-for-retry control" };
    await b.first().click();
  }, btn(/Retry session|Start retry/));

  await step("retry-practice", "Practise the marked miss (Retry session)", async () => {
    await vis(btn(/Retry session/)).first().click();
    await sleep(500);
    const body = (await w.main().innerText()).replace(/\s+/g, " ");
    if (/nothing|no items|not marked/i.test(body) && !/Show|Reveal|Your answer/i.test(body)) return { blocked: "the retry session offers nothing: " + body.slice(0, 160) };
  }, null);

  await step("vocabulary", "Look for my saved words (Home -> Open Vocabulary)", async () => {
    await page.goto(BASE + "#/home");
    await vis(btn(/Open Vocabulary/)).first().click();
    await sleep(500);
    const body = (await w.main().innerText()).replace(/\s+/g, " ");
    if (!/saved term|Saved terms/i.test(body) || /have not saved any term|library is empty|Nothing/i.test(body)) return { blocked: "no saved word is listed: " + body.slice(0, 160) };
  }, null);

  await step("practice-vocab", "Practise saved words (cloze or dictation)", async () => {
    const b = vis(btn(/cloze|Practise|Dictation|Start practice/i));
    if (!(await b.count())) return { blocked: "no practice round is offered for saved words" };
    await b.first().click();
  }, null);

  await step("listening", "Open Listening and open one lesson (import a workbook script)", async () => {
    await page.goto(BASE + "#/listening");
    await page.getByRole("heading", { name: /Listening/ }).first().waitFor({ timeout: 5000 });
    // The workbook scripts sit below the "Add a video" form; count how far down they are for a newcomer.
    const head = page.getByText(/Workbook listening scripts/i).first();
    await head.waitFor({ timeout: 5000 }).catch(() => {});
    const hb = (await head.count()) ? await head.boundingBox() : null;
    const screens = hb ? Math.round((hb.y / page.viewportSize().height) * 10) / 10 : null;
    await head.scrollIntoViewIfNeeded().catch(() => {});
    const imp = vis(btn(/^Import /));
    await imp.first().waitFor({ timeout: 5000 }).catch(() => {});
    if (!(await imp.count())) return { blocked: "nothing to import or play on an empty database" };
    listeningDepth = screens;
    await imp.first().click();
    await page.getByText(/Local voice|Script only/).first().waitFor({ timeout: 8000 });
  }, null);

  await ctx.close();

  // ---- the next day: a new browser context after the stored dates moved back one day
  {
    let shifted = "skipped (no DB given)";
    if (process.env.DB) {
      try {
        shifted = "rewrote " + execFileSync("python3", ["-I", "-B", path.join(HERE, "shift_days.py"), process.env.DB, "--i-know-this-is-throwaway"], { encoding: "utf8" }).trim() + " timestamps one day back";
      } catch (e) { shifted = "shift failed: " + String(e.message).split("\n")[0]; }
    }
    const c2 = await newPage(size);
    const w2 = makeWalker(c2.page, size, w.steps.length);
    await w2.step("next-day-today", "Next day: open Review Today (" + shifted + ")", async () => {
      await c2.page.goto(BASE + "#/today");
      await c2.page.getByRole("heading", { name: /Review Today/i }).first().waitFor({ timeout: 5000 });
      const body = (await w2.main().innerText()).replace(/\s+/g, " ");
      if (/Nothing to review yet/.test(body)) return { blocked: "Review Today is empty the next day" };
      // The hint line and the "All done" text also say "retry", "saved" and "Notebook", so a loose word match passes on an
      // empty list. Only a listed row carries its reason sentence ("You marked this for retry on <date>.").
      if (!/You marked this for retry on/.test(body)) return { blocked: "Review Today does not list the marked miss: " + body.slice(0, 160) };
    }, null);
    w.steps.push(...w2.steps);
    await c2.ctx.close();
  }
  report.push({ size: size.name, steps: w.steps });
}
await browser.close();

const out = { sizes: report, foreignRequests: foreign, consoleErrors };
fs.writeFileSync(path.join(OUT, "walk.json"), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
const bad = report.flatMap((r) => r.steps).filter((s) => s.status !== "ok").length + foreign.length;
process.exit(bad ? 1 : 0);
