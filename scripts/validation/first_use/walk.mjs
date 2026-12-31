// First use on an empty database, in a real browser (docs/validation/FIRST-USE-BROWSER.md).
// Walks acceptance A1 for a learner who has never used the workbench, one window size per run (SIZE=desktop 1280x800,
// SIZE=phone 375x812 with touch emulation), on a database that is EMPTY AT THE START of the run (new database per run):
//   Home -> add the starter course -> Start day 1 -> Reading -> click a word (dictionary lookup, no dictionary file) ->
//   select a word (save bar) -> Save word -> marker in the text -> Undo -> save again -> answer, reveal, "I missed it" ->
//   Save to Mistake Notebook (one click) -> Mistake Notebook: mark for retry -> My vocabulary -> cloze round ->
//   Listening (day 1) -> back to the open Vocabulary (the Listening word is listed) -> Reading: save another word -> Vocabulary
//   lists it -> remove it there -> Reading saves it again -> Listening: its marks are still there -> (next day) -> Review Today.
// Each step records what is on the screen, whether the next control was visible without scrolling, the seconds the step
// took (script time incl. a 600 ms settle: a lower bound for a person) and a screenshot <size>-<NN>-<step>.png in OUT.
// A missing control is "blocked", not "failed", so the script can be re-run after later changes.
//
// "The next day": the server reads the real clock and cannot be given another, so between the sessions shift_days.py
// (same directory) makes every stored timestamp of the throwaway database one day older, then a NEW browser context
// opens Review Today. This tests listing from stored dates; not the server's clock, a real overnight or a time zone.
// What a headless browser cannot show (a real long-press selection on a phone, a real touch keyboard, a French voice)
// is not claimed: the phone run uses touch emulation and mouse-driven selection (see the A1 report).
//
// Usage (a NEW EMPTY database, every provider disabled, server started by you on a free port above 18600, never 8080/5173):
//   DB_PATH=<dir>/app.db LISTEN_HOST=127.0.0.1 PORT=<port> READING_PROVIDER=disabled WRITING_PROVIDER=disabled \
//     LISTENING_PROVIDER=disabled go-built-server -web-dir <web/dist>
//   BASE=http://127.0.0.1:<port>/ DB=<dir>/app.db CHROMIUM=<chrome or headless shell> PW=<dir containing node_modules/playwright-core> \
//   OUT=<dir> SIZE=desktop|phone node walk.mjs
// DB is needed only for the next-day step; without it that step is "skipped". The database is modified (it is the walk).
// BASE must be 127.0.0.1 and not 8080/5173; any request to another host is blocked and counted as a failure.
// WITH_DICTIONARY=1 (optional): start the server with FLH_DICTIONARY_FILE=<a dictionary_v1 file holding the passage's first words>
// and step 4 then expects the meaning, not the 'no dictionary' line. Two more steps run after the Listening save (the last
// word of the last transcript line selected at the bottom edge; a tapped meaning plus a second word selected: meaning and
// Save word both on the screen, not overlapping). The file only needs the words of the day-1 texts (any meaning text that
// starts "synthetic meaning of <word>"; see docs/validation/FIRST-USE-BROWSER.md, Walk 3).
// Output: JSON {sizes:[{size,steps:[...]}], foreignRequests, consoleErrors} on stdout and OUT/walk.json.
// Exit 0: every step ok, 1: some step blocked or failed (the report says which), 2 refused BASE, 3 no browser.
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
  { name: "phone", width: 375, height: 812 },
].filter((s) => s.name === process.env.SIZE);
if (SIZES.length !== 1) { console.error("SIZE must be desktop or phone"); process.exit(2); }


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
      if (r && r.blocked) { status = "blocked"; note = r.blocked; } else if (r && r.note) note = r.note;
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
  const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height }, reducedMotion: "reduce", locale: "en-US", ...(size.name === "phone" ? { hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : {}) });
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
const WORD_PROBE = "p1";

// The first French word of the first paragraph of the passage that is long enough to be a word; its box, for a click.
// unitIndex: which [data-phrase-unit] (default the first; -1 the last); index -1: the last word of that unit.
async function wordBox(page, vis, index, unitIndex = 0) {
  const para = vis(page.locator("[data-phrase-unit]")).first();
  await para.waitFor({ timeout: 8000 });
  return page.evaluate(([idx, ui]) => {
    // only units that take room on the page (a collapsed or hidden copy has no box)
    const units = [...document.querySelectorAll("[data-phrase-unit]")].filter((u) => u.getBoundingClientRect().height > 0);
    const unit = units[ui < 0 ? units.length + ui : ui];
    const walker = document.createTreeWalker(unit, NodeFilter.SHOW_TEXT);
    const found = [];
    let node;
    while ((node = walker.nextNode())) {
      const re = /[A-Za-zÀ-ÿ]{5,}/g; let m;
      while ((m = re.exec(node.data))) found.push([node, m.index, m[0]]);
    }
    const hit = found[idx < 0 ? found.length + idx : idx];
    if (!hit) return null;
    const r = document.createRange(); r.setStart(hit[0], hit[1] + 2); r.setEnd(hit[0], hit[1] + 3);
    const b = r.getBoundingClientRect();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2, word: hit[2], unit: ui };
  }, [index, unitIndex]);
}

// Select the word at (x, y). Desktop: a real double-click. Phone: a long press sent through the DevTools touch protocol
// (what Chrome on Android turns into a word selection); where the headless engine does not select on it, the selection is set
// by script on the word's own range. The returned method says which one happened: a script-set selection is NOT a finger.
let selectMethod = "";
async function selectWord(page, size, wb) {
  if (size.name === "desktop") { await page.mouse.dblclick(wb.x, wb.y); selectMethod = "mouse double-click"; return; }
  const cdp = await page.context().newCDPSession(page);
  const pt = [{ x: wb.x, y: wb.y, id: 1 }];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: pt });
  await sleep(900);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(300);
  const has = await page.evaluate(() => !!window.getSelection()?.toString().trim());
  if (has) { selectMethod = "touch long-press via DevTools"; return; }
  await page.evaluate(([word, ui]) => {
    const units = [...document.querySelectorAll("[data-phrase-unit]")].filter((u) => u.getBoundingClientRect().height > 0);
    const walker = document.createTreeWalker(units[ui < 0 ? units.length + ui : ui], NodeFilter.SHOW_TEXT);
    let t;
    while ((t = walker.nextNode())) {
      const a = t.data.indexOf(word);
      if (a >= 0) { window.getSelection().setBaseAndExtent(t, a, t, a + word.length); return; }
    }
  }, [wb.word, wb.unit ?? 0]);
  selectMethod = "selection set by script (long-press did not select in this headless browser)";
}

for (const size of SIZES) {
  const { ctx, page } = await newPage(size);
  const w = makeWalker(page, size);
  const { step, vis } = w;
  const btn = (name) => page.getByRole("button", { name });
  const bar = () => page.getByRole("region", { name: /Save a word from this text/ });
  let picked = null;
  const bodyText = async () => (await w.main().innerText()).replace(/\s+/g, " ");

  await step("open", "Open the app on an empty database", async () => {
    await page.goto(BASE);
    await page.getByRole("heading").first().waitFor({ timeout: 8000 });
  }, btn(/Add the \d+-day starter course|Start day 1/));

  await step("add-starter", "Home: add the starter course", async () => {
    const add = vis(btn(/Add the \d+-day starter course/));
    if (!(await add.count())) return { blocked: "no 'Add the N-day starter course' button on Home" };
    await add.first().click();
    await vis(btn(/Start day 1/)).first().waitFor({ timeout: 15000 });
  }, btn(/Start day 1/));

  await step("start-day-1", "Home: Start day 1 (opens the reading)", async () => {
    await vis(btn(/Start day 1/)).first().click();
    await page.locator("[data-phrase-unit]").first().waitFor({ timeout: 10000 });
  }, null);

  // Does a plain click on a word look it up (here: say there is no dictionary) without starting a selection?
  await step("click-word-lookup", "Click one word in the passage (dictionary lookup, no dictionary file)", async () => {
    const wb = await wordBox(page, vis, 1); // the first screen as it opens: no scrolling first
    if (!wb) return { blocked: "no word found in the passage" };
    if (size.name === "phone") await page.touchscreen.tap(wb.x, wb.y); else await page.mouse.click(wb.x, wb.y);
    await sleep(400);
    if (process.env.WITH_DICTIONARY) await page.getByText(/synthetic meaning of/).first().waitFor({ timeout: 3000 }).catch(() => {});
    const txt = await bodyText();
    // WITH_DICTIONARY=1: the server was started with FLH_DICTIONARY_FILE; the click must show a meaning instead.
    const lookup = process.env.WITH_DICTIONARY ? /synthetic meaning of/.test(txt) : /No dictionary file is set up yet/.test(txt);
    const selecting = /Selected: “/.test(txt);
    if (selecting) return { blocked: "a plain click started a selection (save bar says Selected)" };
    if (!lookup) return { blocked: "click gave neither the lookup answer nor a selection: " + txt.slice(0, 120) };
  }, null);

  await step("select-word", "Select a word (desktop double-click; phone long-press): the save bar appears", async () => {
    const wb = await wordBox(page, vis, 3);
    if (!wb) return { blocked: "no word found in the passage" };
    picked = wb.word;
    await selectWord(page, size, wb);
    await sleep(400);
    const b = vis(btn(/^Save word$/));
    if (!(await b.count())) return { blocked: "no 'Save word' button after selecting “" + wb.word + "” (selected by: " + selectMethod + "; the page's selection is “" + (await page.evaluate(() => String(getSelection()))) + "”; the bar says: " + ((await bar().innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 120)) + ")" };
    const box = await b.first().boundingBox();
    const vp = page.viewportSize();
    if (!(box && box.y >= 0 && box.y + box.height <= vp.height)) return { blocked: "the Save word button exists but is outside the first screen (y=" + Math.round(box?.y ?? -1) + " of " + vp.height + "); selected by: " + selectMethod };
    // Inside the screen is not enough: another sticky element (the dictionary panel) once painted over the button.
    const covered = await b.first().evaluate((el) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return top === el || el.contains(top) ? "" : (top?.tagName + "." + top?.className + ": " + (top?.textContent || "").slice(0, 60));
    });
    if (covered) return { blocked: "the Save word button is covered by " + covered };
    return { note: "selected by: " + selectMethod };
  }, btn(/^Save word$/));

  await step("save-word", "Press Save word", async () => {
    await vis(btn(/^Save word$/)).first().click();
    await page.getByText(/Saved “.+” to My vocabulary/).first().waitFor({ timeout: 5000 });
  }, btn(/^Undo$/));

  await step("marker", "The saved word is marked in the text", async () => {
    const n = await page.evaluate(() => {
      const h = typeof CSS !== "undefined" && "highlights" in CSS ? CSS.highlights.get("saved-phrase") : null;
      return h ? h.size : -1;
    });
    if (n < 0) return { blocked: "this browser has no CSS Custom Highlight API" };
    if (n < 1) return { blocked: "no mark registered for the saved word" };
  }, null);

  await step("undo", "Undo the save", async () => {
    await vis(btn(/^Undo$/)).first().click();
    await page.getByText(/Removed “.+”/).first().waitFor({ timeout: 5000 });
    const n = await page.evaluate(() => { const h = CSS.highlights?.get("saved-phrase"); return h ? h.size : 0; });
    if (n !== 0) return { blocked: "the mark is still in the text after Undo" };
  }, null);

  await step("save-again", "Select the word again and save it (kept for practice)", async () => {
    const wb = await wordBox(page, vis, 3);
    await selectWord(page, size, wb);
    await sleep(300);
    await vis(btn(/^Save word$/)).first().click();
    await page.getByText(/Saved “.+” to My vocabulary/).first().waitFor({ timeout: 5000 });
  }, null);

  await step("answer-reveal", "Answer question 1 and reveal", async () => {
    await vis(page.getByRole("textbox")).first().fill(ANSWER);
    await vis(btn(/Reveal answers/)).first().click();
    await page.getByText(/Reference answer/).first().waitFor({ timeout: 5000 });
  }, btn(/I missed it/));

  await step("missed", "Mark the first question 'I missed it'", async () => {
    await vis(btn(/I missed it/)).first().click();
    await sleep(200);
    if (!(await vis(btn(/Save to Mistake Notebook/)).count())) return { blocked: "no 'Save to Mistake Notebook' button after I missed it" };
  }, btn(/Save to Mistake Notebook/));

  await step("save-miss", "Save to Mistake Notebook (one click)", async () => {
    await vis(btn(/Save to Mistake Notebook/)).first().click();
    await page.getByText(/Saved to your Mistake Notebook as learning record #\d+/).first().waitFor({ timeout: 6000 });
  }, page.getByRole("link", { name: /Mistake Notebook/ }));

  await step("to-notebook", "Open Mistake Notebook", async () => {
    await vis(page.getByRole("link", { name: /Mistake Notebook/ })).or(vis(btn(/^Mistake Notebook/))).first().click();
    await page.getByRole("heading", { name: /Mistake Notebook/ }).first().waitFor({ timeout: 5000 });
  }, btn(/Mark for retry|Retry/));

  await step("mark-retry", "See the saved miss; mark it for retry", async () => {
    const b = vis(btn(/Mark for retry|Mark .* retry/i));
    if (!(await b.count())) return { blocked: "no saved miss in the notebook, or no Mark-for-retry control" };
    await b.first().click();
  }, btn(/Retry session|Start retry/));

  await step("vocabulary", "Home -> Open Vocabulary: the saved word is listed", async () => {
    await page.goto(BASE + "#/home");
    await vis(btn(/Open Vocabulary/)).first().click();
    await sleep(800);
    const body = await bodyText();
    if (!/Saved from texts \(1\)/i.test(body)) return { blocked: "the saved word is not listed under 'Saved from texts (1)': " + body.slice(0, 160) };
    if (picked && !body.toLowerCase().includes(picked.toLowerCase())) return { blocked: "list shown but without the word " + picked };
  }, btn(/Cloze round/));

  await step("practice-vocab", "Practise the saved word: Cloze round", async () => {
    const b = vis(btn(/Cloze round/));
    if (!(await b.count())) return { blocked: "no Cloze round button for saved words" };
    await b.first().click();
    await sleep(500);
    const body = await bodyText();
    if (/No cloze sentence/.test(body)) return { blocked: "cloze round found no usable sentence: " + body.slice(0, 160) };
    // Answer the blank with the word that was saved and check it: the round must say it matches the saved sentence.
    const input = vis(page.getByRole("textbox", { name: "Missing word" }));
    if (!(await input.count())) return { blocked: "the cloze round shows no 'Missing word' field: " + body.slice(0, 160) };
    await input.first().fill(picked);
    await vis(btn(/^Check$/)).first().click();
    await page.getByText(/Same as the original sentence/).first().waitFor({ timeout: 4000 }).catch(() => {});
    if (!/Same as the original sentence/.test(await bodyText())) return { blocked: "Check did not say 'Same as the original sentence' for the saved word" };
  }, null);

  await step("listening", "Open Listening (day 1 script) from Home", async () => {
    await page.goto(BASE + "#/home");
    const b = vis(btn(/Open the listening of day 1/));
    await b.first().waitFor({ timeout: 5000 }).catch(() => {});
    if (!(await b.count())) return { blocked: "no 'Open the listening of day 1' on Home" };
    await b.first().click();
    await page.getByText(/Local voice|Script only|Read aloud/).first().waitFor({ timeout: 8000 });
  }, null);

  await step("listening-save-word", "Listening: show the transcript, select a word, Save word", async () => {
    const reveal = vis(btn(/^Reveal answers and evidence$|^Reveal/));
    if (await reveal.count()) await reveal.first().click();
    const show = vis(btn(/Show the full transcript/));
    if (!(await show.count())) return { blocked: "no 'Show the full transcript' button on the day-1 listening page" };
    await show.first().click();
    await page.locator("[data-phrase-unit]").first().waitFor({ timeout: 8000 });
    const wb = await wordBox(page, vis, 2);
    if (!wb) return { blocked: "no word found in the transcript" };
    await selectWord(page, size, wb);
    await sleep(300);
    const b = vis(btn(/^Save word$/));
    if (!(await b.count())) return { blocked: "no 'Save word' after selecting “" + wb.word + "” in the transcript (selected by: " + selectMethod + ")" };
    await b.first().click();
    await page.getByText(/Saved “.+” to My vocabulary/).first().waitFor({ timeout: 5000 });
    return { note: "selected by: " + selectMethod };
  }, null);

  // Vocabulary, Reading and Listening stay mounted while hidden (F31A-001, F31A-002). Vocabulary was opened above; every
  // move below is a hash change inside the same page (no reload), as a learner switching sections would make it.
  const savedCount = async () => {
    const m = (await bodyText()).match(/Saved from texts \((\d+)\)/i);
    return m ? Number(m[1]) : -1;
  };
  const openVocabulary = async () => {
    await page.goto(BASE + "#/home");
    await vis(btn(/Open Vocabulary/)).first().click();
    // The cloze round practised above is still open (the page kept its state): end it to see the list.
    const end = vis(btn(/End the cloze round/));
    if (await end.count()) await end.first().click();
    await page.getByRole("heading", { name: /Saved from texts/ }).first().waitFor({ timeout: 5000 }).catch(() => {});
    await sleep(500);
  };
  const openReading = async () => {
    await page.goto(BASE + "#/home");
    await vis(btn(/Open the reading of day 1/)).first().click();
    await vis(page.locator("[data-phrase-unit]")).first().waitFor({ timeout: 8000 });
  };
  let syncWord = null;

  await step("sync-vocab-after-listening", "Back to the open Vocabulary: the word saved in Listening is listed (no reload)", async () => {
    await openVocabulary();
    const n = await savedCount();
    const server = await page.evaluate(async () => (await (await fetch("/api/saved-phrases")).json()).saved);
    if (n !== server) return { blocked: "Vocabulary shows Saved from texts (" + n + "), the server has " + server };
    return { note: "list " + n + " = server " + server };
  }, null);

  await step("sync-reading-save", "Reading: save another word, then back to Vocabulary: it is listed (no reload)", async () => {
    await openReading();
    const wb = await wordBox(page, vis, 5);
    if (!wb) return { blocked: "no sixth word in the passage" };
    syncWord = wb.word;
    await selectWord(page, size, wb);
    await sleep(300);
    const b = vis(btn(/^Save word$/));
    if (!(await b.count())) return { blocked: "no 'Save word' for “" + wb.word + "” (selected by: " + selectMethod + ")" };
    await b.first().click();
    await vis(page.getByText(/Saved “.+” to My vocabulary/)).first().waitFor({ timeout: 5000 }); // the hidden Listening page has one too
    await openVocabulary();
    const n = await savedCount();
    const server = await page.evaluate(async () => (await (await fetch("/api/saved-phrases")).json()).saved);
    const listed = (await bodyText()).toLowerCase().includes(wb.word.toLowerCase());
    if (n !== server || !listed) return { blocked: "Vocabulary shows " + n + " (server " + server + "), “" + wb.word + "” listed: " + listed };
    return { note: "saved “" + wb.word + "”; list " + n + " = server " + server + "; selected by: " + selectMethod };
  }, null);

  await step("sync-remove-resave", "Vocabulary: remove that word; back in Reading the same word can be saved again", async () => {
    if (!syncWord) return { blocked: "no word saved in the previous step" };
    const rm = vis(page.getByRole("button", { name: new RegExp("^Remove " + syncWord + " from my list$", "i") }));
    if (!(await rm.count())) return { blocked: "no Remove button for “" + syncWord + "” in Saved from texts" };
    await rm.first().click();
    await vis(page.getByText(new RegExp("Removed “" + syncWord + "”", "i"))).first().waitFor({ timeout: 5000 });
    await openReading();
    const wb = await wordBox(page, vis, 5);
    await selectWord(page, size, wb);
    await sleep(400);
    const barText = (await vis(bar()).first().innerText().catch(() => "")).replace(/\s+/g, " ");
    if (/already saved/.test(barText)) return { blocked: "Reading still says “" + wb.word + "” is already saved: " + barText.slice(0, 120) };
    const b = vis(btn(/^Save word$/));
    if (!(await b.count())) return { blocked: "no 'Save word' for “" + wb.word + "” after removing it: " + barText.slice(0, 120) };
    await b.first().click();
    await vis(page.getByText(/Saved “.+” to My vocabulary/)).first().waitFor({ timeout: 5000 }); // the hidden Listening page has one too
    return { note: "removed and saved “" + wb.word + "” again; selected by: " + selectMethod };
  }, null);

  await step("listening-marks-kept", "Listening after Reading: the transcript's saved-word marks are still registered", async () => {
    await page.goto(BASE + "#/home");
    await vis(btn(/Open the listening of day 1/)).first().click();
    await vis(page.locator("main.listening [data-phrase-unit]")).first().waitFor({ timeout: 8000 });
    await sleep(300);
    const r = await page.evaluate(() => {
      const h = typeof CSS !== "undefined" && "highlights" in CSS ? CSS.highlights.get("saved-phrase") : null;
      if (!h) return null;
      const ranges = [...h];
      const where = (rg) => (rg.startContainer.parentElement?.closest("main.listening") ? "listening" : "other");
      return { listening: ranges.filter((rg) => where(rg) === "listening").length, other: ranges.filter((rg) => where(rg) === "other").length };
    });
    if (!r) return { blocked: "this browser has no CSS Custom Highlight API, or no saved-phrase highlight" };
    if (r.listening < 1) return { blocked: "no mark in the Listening transcript (" + r.other + " elsewhere)" };
    return { note: r.listening + " mark(s) in the Listening transcript, " + r.other + " elsewhere (the Reading passage)" };
  }, null);

  // WITH_DICTIONARY=1 only (the server has FLH_DICTIONARY_FILE): the two lookups-and-save paths that used to collide at the
  // bottom of the screen. Both need the transcript of the Listening page opened above.
  if (process.env.WITH_DICTIONARY) {
    const inView = (box) => !!box && box.y >= 0 && box.y + box.height <= page.viewportSize().height;
    const uncovered = (loc) => loc.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return top === el || el.contains(top) ? "" : (top?.tagName + "." + top?.className + ": " + (top?.textContent || "").slice(0, 60));
    });
    // Scroll so that the word's line is `gap` px above the bottom edge of the screen.
    const putWordAt = async (wb, gap) => {
      await page.evaluate((d) => window.scrollBy(0, d), wb.y - (page.viewportSize().height - gap));
      await sleep(250);
    };

    // A word saved a moment ago leaves "Saved … Undo" in the bar, which then stays stuck to the bottom edge. Start from a
    // page with nothing selected or saved in this visit, as a learner who reopens the lesson would.
    const reopenTranscript = async () => {
      await page.goto(BASE + "#/home");
      await page.reload();
      await vis(btn(/Open the listening of day 1/)).first().click();
      const reveal = vis(btn(/^Reveal answers and evidence$|^Reveal/));
      await reveal.first().waitFor({ timeout: 8000 });
      await reveal.first().click();
      await vis(btn(/Show the full transcript/)).first().click();
      await page.locator("[data-phrase-unit]").first().waitFor({ timeout: 8000 });
    };

    await step("listening-last-line-select", "Listening transcript: the LAST line sits at the bottom of the screen; select its last word and save it", async () => {
      await reopenTranscript();
      let wb = await wordBox(page, vis, -1, -1);
      if (!wb) return { blocked: "no word found in the last transcript line" };
      await putWordAt(wb, 24);
      wb = await wordBox(page, vis, -1, -1);
      const y0 = Math.round(wb.y);
      if (size.name === "desktop") await page.mouse.dblclick(wb.x, wb.y); // the first click opens the answer, the second selects
      else { await page.touchscreen.tap(wb.x, wb.y); await sleep(700); await selectWord(page, size, wb); } // phone: a tap opens the answer, then a long-press
      await sleep(400);
      const b = vis(btn(/^Save word$/));
      if (!(await b.count())) return { blocked: "no 'Save word' after selecting “" + wb.word + "” at y=" + y0 + " of " + page.viewportSize().height + " (selected by: " + selectMethod + "; the page's selection is “" + (await page.evaluate(() => String(getSelection()))) + "”)" };
      const box = await b.first().boundingBox();
      if (!inView(box)) return { blocked: "the Save word button is outside the screen (y=" + Math.round(box?.y ?? -1) + ")" };
      const cov = await uncovered(b.first());
      if (cov) return { blocked: "the Save word button is covered by " + cov };
      const sel = await page.evaluate(() => String(getSelection()).trim());
      if (sel !== wb.word) return { blocked: "the selection is “" + sel + "”, not “" + wb.word + "”" };
      await b.first().click();
      await page.getByText(/Saved “.+” to My vocabulary/).first().waitFor({ timeout: 5000 });
      return { note: "word at y=" + y0 + " of " + page.viewportSize().height + "; selected by: " + selectMethod };
    }, btn(/^Save word$/));

    await step("listening-lookup-then-save-other", "Listening transcript: tap a word (meaning), then select another word: meaning and Save word both on screen", async () => {
      await reopenTranscript();
      let a = await wordBox(page, vis, 0, 2);
      if (!a) return { blocked: "no word found in the third transcript line" };
      await putWordAt(a, Math.round(page.viewportSize().height * 0.45));
      a = await wordBox(page, vis, 0, 2);
      if (size.name === "phone") await page.touchscreen.tap(a.x, a.y); else await page.mouse.click(a.x, a.y);
      const panel = page.getByRole("region", { name: /Look up a word/ });
      await page.getByText(new RegExp("synthetic meaning of " + a.word.toLowerCase())).first().waitFor({ timeout: 4000 }).catch(() => {});
      const p1 = await panel.boundingBox();
      if (!inView(p1) || !(await bodyText()).includes("synthetic meaning of " + a.word.toLowerCase())) return { blocked: "the meaning of “" + a.word + "” is not visible on the screen after the tap" };
      await sleep(700); // past the moment the new answer lets clicks through
      const c = await wordBox(page, vis, 0, 3);
      if (!c) return { blocked: "no second word to select" };
      await selectWord(page, size, c);
      await sleep(400);
      const b = vis(btn(/^Save word$/));
      if (!(await b.count())) return { blocked: "no 'Save word' for “" + c.word + "” while the meaning of “" + a.word + "” is open (selected by: " + selectMethod + ")" };
      const bb = await b.first().boundingBox(), pb = await panel.boundingBox();
      if (!inView(bb) || !inView(pb)) return { blocked: "button or meaning outside the screen: button y=" + Math.round(bb?.y ?? -1) + ", meaning y=" + Math.round(pb?.y ?? -1) };
      if (bb.y < pb.y + pb.height && pb.y < bb.y + bb.height) return { blocked: "the meaning panel and the Save word button overlap" };
      const cov = await uncovered(b.first());
      if (cov) return { blocked: "the Save word button is covered by " + cov };
      await b.first().click();
      await page.getByText(new RegExp("Saved “" + c.word + "”", "i")).first().waitFor({ timeout: 5000 });
      return { note: "meaning of “" + a.word + "” open; saved “" + c.word + "”; button y=" + Math.round(bb.y) + ", panel y=" + Math.round(pb.y) + "–" + Math.round(pb.y + pb.height) + " of " + page.viewportSize().height + "; selected by: " + selectMethod };
    }, btn(/^Save word$/));
  }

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
      await c2.page.getByText(/Loading what is due/).first().waitFor({ state: "hidden", timeout: 8000 }).catch(() => {});
      const body = (await w2.main().innerText()).replace(/\s+/g, " ");
      if (/Nothing to review yet/.test(body)) return { blocked: "Review Today is empty the next day" };
      // The hint line and the "All done" text also say "retry", "saved" and "Notebook", so a loose word match passes on an
      // empty list. Only a listed row carries its reason sentence ("You marked this for retry on <date>.").
      if (!/You marked this for retry on/.test(body)) return { blocked: "Review Today does not list the marked miss: " + body.slice(0, 160) };
    }, null);
    // A1's last clause is about the saved WORD. Review Today keeps its sources (Speaking steps, marked retries), so this is
    // expected to be blocked until the owner decides whether a saved word is a source.
    await w2.step("next-day-word", "Next day: the saved word is in Review Today", async () => {
      const body = (await w2.main().innerText()).replace(/\s+/g, " ").toLowerCase();
      if (!picked || !body.includes(picked.toLowerCase())) return { blocked: "the saved word “" + picked + "” is not on Review Today" };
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
