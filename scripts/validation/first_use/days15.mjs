// Fifteen days of the starter course in a real browser (docs/validation/FIFTEEN-DAYS.md).
// One window size per run (SIZE=desktop 1280x800, SIZE=phone 375x812 with touch emulation), on a database that is EMPTY
// AT THE START of the run (a new database per run). Day 1 adds the starter course from Home. Then, for every day N:
//   Home (what does it offer today?) -> carry-over checks (yesterday's saved words, mistakes, retries, records) ->
//   Reading of day N from Home: save a word, answer question 1 wrongly, reveal, "I missed it", Save to Mistake Notebook ->
//   Listening of day N from Home: reveal, "I missed it", save the missed point as a learning question, show the
//   transcript, save a word -> Writing task of day N from Home: type a draft and save it as version 1 ->
//   Mistake Notebook: mark today's misses for retry, run the retry session to the end -> Review Today: work it to
//   "All done" with "Done for today" -> (the end of the day: every stored date moves one day back).
// F35A steps (the outside check's findings 1, 2, 3 and 5, each its own step and screenshot "dayNN-<size>-f35a…"):
//   day 2: the learner adds their own writing task before day 2's writing, and saves a version of it after: Continue's
//     first item is that task (finding 2); day 3: Listening's one-click save with "Include my answer" ticked, the first
//     response dropped in the browser (the request reaches the server, the page hears nothing), the answer changed and
//     Save pressed again: the page says saved, never "Not saved" (finding 3); day 5: after Grammar, the Home card
//     "Open the Mistake Notebook" and Review Today's two notebook links each open Mistakes (finding 5); day 9: the word
//     saved on day 1 removed from Vocabulary, then Continue still points at Jour 9, never Jour 1 (finding 1).
//   A check that does not hold is a finding of kind "wrong". With DAYS below a step's day the step is not run.
// Each step records what is on the screen, whether the next control was on the first screen, the script seconds,
// whether the page scrolls sideways, clipped/overlapping controls it found, and a screenshot
// dayNN-<size>-<step>.png in OUT. A missing control is "blocked", not "failed", so the script can be re-run unchanged.
// Every step also records a list of "findings" (kind: stuck | lost-place | wrong | minor) the script detected itself.
//
// "The next day": the server reads the real clock (time.Now) and has no setting or test hook for another one. So at
// the end of each day shift_days.py (same directory) moves every stored RFC 3339 timestamp of the throwaway database
// one day back (rows whose triggers refuse an update keep their value; the count is recorded per day). After day N,
// day 1's records are N days old and "today" is the real date of the run. One browser context (one profile, as one
// learner's browser) is kept for all days; each day starts with a fresh load of Home. This tests what the pages make
// of stored dates; not the server's clock, a real overnight, or a time-zone change.
//
// Usage (a NEW EMPTY database, every provider disabled, server started by you on a free port above 18600, never 8080/5173):
//   DB_PATH=<dir>/app.db LISTEN_HOST=127.0.0.1 PORT=<port> READING_PROVIDER=disabled WRITING_PROVIDER=disabled \
//     LISTENING_PROVIDER=disabled SPEAKING_PROVIDER=disabled <go-built server> -web-dir <vite build output>
//   BASE=http://127.0.0.1:<port>/ DB=<dir>/app.db CHROMIUM=<chrome or headless shell> PW=<dir containing node_modules/playwright-core> \
//   OUT=<dir> SIZE=desktop|phone [DAYS=15] [LOCALE=en|zh-CN] node days15.mjs
// LOCALE (default en): the interface language. zh-CN chooses 简体中文 in the Language menu on day 1, as a learner
// would, and runs with browser locale zh-CN; en leaves the default (English) and runs with en-US. Every control and
// message the script looks for is built from the workbench's own catalogs (web/src/i18n/<locale>/*.ts, read at start),
// so the same steps run in either language. With zh-CN, screenshots and the JSON are prefixed "zh-", and each step
// also lists the interface text it saw that looks untranslated (English words outside French content) or badly
// joined (double spaces, half-width punctuation next to Chinese, an unfilled {placeholder}).
// DB is required (the day change). The database is modified: it is the walk. BASE must be 127.0.0.1 and not 8080/5173;
// any request to another host is blocked and counted.
// Output: JSON {size, locale, days:[{day, shifted, steps:[...]}], copy, foreignRequests, consoleErrors} on stdout and
// OUT/[zh-]days15-<size>.json.
// Exit 0: every step ok, 1: some step blocked or failed, 2: refused arguments (BASE, DB, OUT, SIZE, DAYS, LOCALE), 3: no browser
// or no playwright-core under PW.
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.env.BASE;
const basePort = (() => { try { return new URL(BASE).port; } catch { return ""; } })();
if (!BASE || !/^http:\/\/127\.0\.0\.1:(\d+)\//.test(BASE) || basePort === "8080" || basePort === "5173") {
  console.error("BASE must be http://127.0.0.1:<port>/ of a throwaway instance (not 8080 or 5173)");
  process.exit(2);
}
if (!process.env.DB || !process.env.OUT) { console.error("DB (the throwaway database) and OUT are required"); process.exit(2); }
const OUT = process.env.OUT;
fs.mkdirSync(OUT, { recursive: true });
const DAYS = Number(process.env.DAYS || 15);
// A DAYS that is not a whole number from 1 would walk no day and exit 0 ("every step ok") with no step at all.
if (!Number.isInteger(DAYS) || DAYS < 1) { console.error("DAYS must be a whole number from 1 (default 15)"); process.exit(2); }
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SIZE = [
  { name: "desktop", width: 1280, height: 800 },
  { name: "phone", width: 375, height: 812 },
].find((s) => s.name === process.env.SIZE);
if (!SIZE) { console.error("SIZE must be desktop or phone"); process.exit(2); }
const LOCALE = process.env.LOCALE || "en";
if (LOCALE !== "en" && LOCALE !== "zh-CN") { console.error("LOCALE must be en or zh-CN"); process.exit(2); }
const ZH = LOCALE === "zh-CN";
const PREFIX = ZH ? "zh-" : "";

// The workbench's message catalog for LOCALE: every web/src/i18n/<locale>/*.ts is `export const messages… = { "key": "text", … };`.
function loadCatalog(locale) {
  const dir = path.join(HERE, "..", "..", "..", "web", "src", "i18n", locale);
  const all = {};
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".ts")).sort()) {
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    const at = src.indexOf("{", src.indexOf("export const messages"));
    const end = src.lastIndexOf("}");
    Object.assign(all, Function(`"use strict"; return (${src.slice(at, end + 1)});`)());
  }
  return all;
}
const CAT = loadCatalog(LOCALE);
const EN = ZH ? loadCatalog("en") : CAT;
// T: the text of a message, {placeholders} filled from vars (left as they are otherwise).
const T = (key, vars = {}) => {
  if (!(key in CAT)) throw new Error("no message " + key);
  return CAT[key].replace(/\{(\w+)\}/g, (w, n) => (n in vars ? String(vars[n]) : w));
};
const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// R: a RegExp for a message. A placeholder becomes vars[name] (a string: literal; a RegExp: its source) or "(.+?)".
// opts.exact anchors it; opts.prefix keeps only the text before the first unfilled placeholder.
const Rsrc = (key, vars = {}, opts = {}) => {
  if (!(key in CAT)) throw new Error("no message " + key);
  let src = "";
  let last = 0;
  const tpl = CAT[key];
  for (const m of tpl.matchAll(/\{(\w+)\}/g)) {
    src += esc(tpl.slice(last, m.index));
    const v = vars[m[1]];
    if (v === undefined && opts.prefix) return opts.exact ? "^" + src : src;
    src += v instanceof RegExp ? `(?:${v.source})` : v !== undefined ? esc(String(v)) : "(.+?)";
    last = m.index + m[0].length;
  }
  src += esc(tpl.slice(last));
  return opts.exact ? `^${src}$` : src;
};
const R = (key, vars, opts) => new RegExp(Rsrc(key, vars, opts), opts?.flags || "");
const RA = (keys, vars, opts) => new RegExp(keys.map((k) => Rsrc(k, vars, opts)).join("|"), opts?.flags || "");
// A date as Intl formats it in LOCALE with dateStyle "medium" (Mistake Notebook "Saved <date>").
const MEDIUM_DATE = ZH ? /\d{4}年\d{1,2}月\d{1,2}日/ : /(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}, \d{4}/;
const require = createRequire((process.env.PW || ".") + "/");
let chromium;
try {
  ({ chromium } = require("playwright-core"));
} catch {
  console.error("playwright-core not found under PW");
  process.exit(3);
}
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM, args: ["--no-sandbox"] });
} catch (e) {
  console.error("browser could not start:", String(e.message).split("\n")[0]);
  process.exit(3);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const foreign = [];
const consoleErrors = [];
const ctx = await browser.newContext({
  viewport: { width: SIZE.width, height: SIZE.height }, reducedMotion: "reduce", locale: ZH ? "zh-CN" : "en-US", timezoneId: "America/Toronto",
  ...(SIZE.name === "phone" ? { hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : {}),
});
await ctx.route("**/*", (route) => {
  const u = new URL(route.request().url());
  if (u.host !== new URL(BASE).host) { foreign.push(u.href); return route.abort(); }
  return route.continue();
});
const page = await ctx.newPage();
let curDay = 0;
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(`day ${curDay}: ${m.text().slice(0, 200)}`); });
page.on("pageerror", (e) => consoleErrors.push(`day ${curDay}: pageerror ${String(e.message).slice(0, 200)}`));

const vis = (loc) => loc.locator("visible=true");
const btn = (name) => page.getByRole("button", { name });
const main = () => vis(page.locator("main, [role=main]")).first();
const bodyText = async () => (await main().innerText().catch(() => "")).replace(/\s+/g, " ");
const api = (p) => page.evaluate(async (u) => { const r = await fetch(u); return r.ok ? r.json() : { status: r.status }; }, p);

// Controls whose text is cut or that spill past the screen edge, and pairs of visible buttons that overlap.
async function layoutProblems() {
  return page.evaluate(() => {
    const out = [];
    const els = [...document.querySelectorAll("button, a, h1, h2, h3, label, .tag")].filter((e) => {
      const r = e.getBoundingClientRect();
      const st = getComputedStyle(e);
      return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && r.bottom > 0 && r.top < innerHeight;
    });
    for (const e of els) {
      const r = e.getBoundingClientRect();
      const name = (e.textContent || "").trim().slice(0, 40);
      if (r.right > innerWidth + 1 || r.left < -1) out.push(`off-screen: ${e.tagName} “${name}” x=${Math.round(r.left)}..${Math.round(r.right)}`);
      const st = getComputedStyle(e);
      if ((e.scrollWidth > e.clientWidth + 1 && st.overflow !== "visible" && st.overflowX !== "visible") || (st.textOverflow === "ellipsis" && e.scrollWidth > e.clientWidth + 1)) out.push(`text cut: ${e.tagName} “${name}”`);
    }
    const bs = els.filter((e) => e.tagName === "BUTTON");
    for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) {
      if (bs[i].contains(bs[j]) || bs[j].contains(bs[i])) continue;
      const a = bs[i].getBoundingClientRect(), b = bs[j].getBoundingClientRect();
      const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left), oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (ox > 2 && oy > 2) out.push(`overlap: “${(bs[i].textContent || "").trim().slice(0, 30)}” / “${(bs[j].textContent || "").trim().slice(0, 30)}”`);
    }
    return [...new Set(out)].slice(0, 8);
  }).catch(() => []);
}

// zh-CN only: interface text on the screen that looks untranslated or badly joined. French learner content is left
// out (the reading passage and transcript units, anything under lang="fr", stored English explanations shown under
// lang="en", text fields, and lines with no English function word). Visible text nodes plus aria-label, placeholder and title of visible elements are read.
async function copyProblems() {
  if (!ZH) return [];
  return page.evaluate(() => {
    const out = [];
    const english = /\b(the|you|your|with|this|that|from|and|are|was|were|has|have|will|what|which|saved|save|open|show|not|for|day|days|item|items|word|words|version|record|records|retry|mistakes?|review|today|reading|listening|writing|speaking|loading)\b/i;
    const cjk = /[\u3400-\u9fff]/;
    const skip = (el) => !!el?.closest?.('[data-phrase-unit], [lang^="fr"], [lang="en"], textarea, input, script, style, code, pre, .notebook-answer, .passage, .transcript');
    const shown = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); const st = getComputedStyle(el); return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none"; };
    const check = (text, where) => {
      const t = text.replace(/\u00a0/g, " ");
      const one = t.replace(/\s+/g, " ").trim();
      if (!one) return;
      if (/\{\w+\}/.test(one)) out.push(`placeholder: “${one.slice(0, 80)}”${where}`);
      if (/\S {2,}\S/.test(t.trim()) && !/\n/.test(t)) out.push(`double space: “${one.slice(0, 80)}”${where}`);
      if (/[\u3400-\u9fff][,;:!?](?:\s|$)|[，。：；！？] [\u3400-\u9fff]|\s[，。：；！？]/.test(one)) out.push(`punctuation: “${one.slice(0, 80)}”${where}`);
      // English: an English function word, and the words around it are not French (French lines are content).
      if (english.test(one) && !/\b(le|la|les|des|une|est|pour|avec|dans|vous|nous|je|pas|qui|que|du|au|aux|et)\b/i.test(one)) {
        const latin = one.replace(/[^A-Za-z ]+/g, " ").trim();
        if (!cjk.test(one) || /[A-Za-z]{3,}(\s+[A-Za-z]{2,}){2,}/.test(latin)) out.push(`english: “${one.slice(0, 80)}”${where}`);
      }
    };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) {
      const el = n.parentElement;
      if (!n.data.trim() || skip(el) || !shown(el)) continue;
      check(n.data, "");
    }
    for (const el of document.querySelectorAll("[aria-label], [placeholder], [title]")) {
      if (skip(el.parentElement) || !shown(el)) continue;
      for (const a of ["aria-label", "placeholder", "title"]) { const v = el.getAttribute(a); if (v) check(v, ` (${a} of ${el.tagName.toLowerCase()})`); }
    }
    return [...new Set(out)].slice(0, 20);
  }).catch(() => []);
}
const copySeen = new Map(); // problem -> first {day, step, screenshot}

async function nextState(next) {
  if (!next) return "n/a";
  const loc = vis(next).first();
  if ((await loc.count()) === 0) return "not found";
  const box = await loc.boundingBox();
  if (!box) return "not found";
  const vp = page.viewportSize();
  return box.y + box.height <= vp.height && box.x + box.width <= vp.width && box.y >= 0 ? "visible on the first screen" : "below the fold or off-screen";
}

let dayRec = null;
const allDays = [];
async function step(key, title, fn, next) {
  const t0 = Date.now();
  let status = "ok", note = "";
  const findings = [];
  const find = (kind, saw, expected) => findings.push({ kind, saw, expected });
  try {
    const r = await fn(find);
    if (r && r.blocked) { status = "blocked"; note = r.blocked; } else if (r && r.note) note = r.note;
  } catch (e) {
    status = "failed"; note = String(e.message).split("\n")[0].slice(0, 300);
  }
  await sleep(500);
  const seconds = Math.round((Date.now() - t0) / 100) / 10;
  const shot = `${PREFIX}day${String(curDay).padStart(2, "0")}-${SIZE.name}-${key}.png`;
  await page.screenshot({ path: path.join(OUT, shot) }).catch(() => {});
  const horizontalScroll = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth).catch(() => false);
  const layout = await layoutProblems();
  const copy = await copyProblems();
  for (const c of copy) if (!copySeen.has(c)) copySeen.set(c, { day: curDay, step: key, screenshot: shot });
  const h = await vis(page.getByRole("heading")).first().innerText().catch(() => "");
  const rec = { key, title, status, note, saw: `${h.trim()} :: ${(await bodyText()).trim().slice(0, 240)}`, nextControl: await nextState(next), seconds, horizontalScroll, layout, copy, findings, screenshot: shot };
  dayRec.steps.push(rec);
  console.error(`[d${String(curDay).padStart(2, "0")} ${SIZE.name}] ${status.toUpperCase().padEnd(7)} ${title} (${seconds}s)${note ? " — " + note : ""}${findings.length ? " FINDINGS: " + findings.map((f) => f.kind + ": " + f.saw).join(" | ") : ""}${layout.length ? " LAYOUT: " + layout.join(" | ") : ""}${copy.length ? " COPY: " + copy.length : ""}`);
  return rec;
}

// A French word of a [data-phrase-unit] (the reading passage or the listening transcript), as a box to click.
async function wordBox(index, unitIndex = 0, scope = "main") {
  await vis(page.locator(`${scope} [data-phrase-unit]`)).first().waitFor({ timeout: 8000 });
  return page.evaluate(([idx, ui, sc]) => {
    const units = [...document.querySelectorAll(`${sc} [data-phrase-unit]`)].filter((u) => u.getBoundingClientRect().height > 0);
    const unit = units[ui < 0 ? units.length + ui : ui];
    if (!unit) return null;
    unit.scrollIntoView({ block: "center" });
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
    return { x: b.x + b.width / 2, y: b.y + b.height / 2, word: hit[2], unit: ui, scope: sc };
  }, [index, unitIndex, scope]);
}

// Desktop: a real double-click. Phone: the selection is set by script on the word's range (a headless long-press does
// not select; see FIRST-USE-BROWSER.md): the page reacts to the real selectionchange.
async function selectWord(wb) {
  if (SIZE.name === "desktop") { await page.mouse.dblclick(wb.x, wb.y); return "mouse double-click"; }
  await page.evaluate(([word, ui, sc]) => {
    const units = [...document.querySelectorAll(`${sc} [data-phrase-unit]`)].filter((u) => u.getBoundingClientRect().height > 0);
    const walker = document.createTreeWalker(units[ui < 0 ? units.length + ui : ui], NodeFilter.SHOW_TEXT);
    let t;
    while ((t = walker.nextNode())) {
      const a = t.data.indexOf(word);
      if (a >= 0) { window.getSelection().setBaseAndExtent(t, a, t, a + word.length); return; }
    }
  }, [wb.word, wb.unit ?? 0, wb.scope]);
  return "selection set by script";
}

async function saveWordFrom(scope, index, unitIndex, find) {
  // Pick a word not saved yet: from the given unit and word on, then the following units.
  const units = await page.evaluate((sc) => [...document.querySelectorAll(`${sc} [data-phrase-unit]`)].filter((u) => u.getBoundingClientRect().height > 0).length, scope);
  for (let ui = unitIndex; ui < Math.max(units, unitIndex + 1); ui++) {
    for (let k = ui === unitIndex ? index : 0; k < 12; k++) {
      const wb = await wordBox(k, ui, scope);
      if (!wb) break;
      if (savedWords.some((w) => w.toLowerCase() === wb.word.toLowerCase())) continue;
      await page.evaluate(() => getSelection()?.removeAllRanges());
      const how = await selectWord(wb);
      await sleep(400);
      const b = vis(btn(R("vocabulary.phrase.save", {}, { exact: true })));
      if (!(await b.count())) continue; // already saved, or no save bar
      const covered = await b.first().evaluate((el) => {
        const r = el.getBoundingClientRect();
        if (r.bottom > innerHeight || r.top < 0) return "outside the screen (y=" + Math.round(r.top) + ")";
        const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return top === el || el.contains(top) ? "" : "covered by " + top?.tagName + "." + top?.className;
      });
      if (covered) find("stuck", `Save word button ${covered} after selecting “${wb.word}”`, "Save word visible and clickable");
      await b.first().click({ force: !!covered });
      await vis(page.getByText(R("vocabulary.phrase.saved", { phrase: /.+/ }))).first().waitFor({ timeout: 5000 });
      return { word: wb.word, how, unit: ui, index: k };
    }
  }
  return null;
}

async function goHome() {
  await page.goto(BASE + "#/home");
  await vis(page.getByRole("heading", { name: R("home.starter.heading") })).first().waitFor({ timeout: 10000 });
  await sleep(300);
}

const DRAFT = (n) => `Bonjour Madame, je vous écris pour le jour ${n} du cours. Hier, je suis allé au marché avec mon voisin et nous avons acheté des légumes frais. ` +
  `Je voudrais savoir si la réunion de jeudi est toujours prévue à dix-huit heures, parce que je dois finir mon travail avant de partir. ` +
  `Merci beaucoup pour votre aide et à bientôt. Cordialement, Alex`;

const expected = { words: 0, notebook: 0, records: 0, writing: 0 };
const savedWords = [];
const todayISO = () => page.evaluate(() => new Date().toLocaleDateString("en-CA"));

// ---- F35A steps (see the header)
const F35 = { ownTask: 2, lostResponse: 3, notebook: 5, unsave: 9 };
const OWN_TITLE = "Ma lettre à Camille";
let firstWord = null; // the word saved from day 1's reading
// The titles "Continue where you left off" lists, in order.
async function continueTitles() {
  await goHome();
  await vis(page.locator(".continue-item")).first().waitFor({ timeout: 8000 }).catch(() => {});
  // The step's screenshot shows the list (it is a few screens down on a phone).
  await page.locator(".continue-learning").first().evaluate((e) => e.scrollIntoView({ block: "start" })).catch(() => {});
  return page.locator(".continue-item .continue-title").allInnerTexts();
}
const jour = (title) => Number(title.match(/Jour (\d+)/)?.[1] || 0);
// The notebook tabs (Mistakes, Retry, …) that are pressed now, waiting up to 6 s for one to be.
const NOTEBOOK_MODES = ["mistakes", "retry", "practice", "grammar", "vocabulary", "unclassified"].map((k) => T("notebook.mode." + k));
async function notebookTab() {
  let pressed = [];
  for (let i = 0; i < 30; i++) {
    await sleep(200);
    pressed = await page.evaluate((names) => [...document.querySelectorAll("button[aria-pressed=true]")]
      .filter((b) => b.getBoundingClientRect().height > 0).map((b) => (b.textContent || "").trim()).filter((t) => names.includes(t)), NOTEBOOK_MODES);
    if (pressed.length) break;
  }
  return pressed;
}
// Open Grammar from Home, so the notebook was last left on another tab.
async function leaveNotebookAtGrammar() {
  await goHome();
  await vis(btn(R("home.grammar.action", {}, { exact: true }))).first().click();
  const pressed = await notebookTab();
  return pressed.includes(T("notebook.mode.grammar")) ? "" : `Grammar did not open (pressed: ${pressed.join(", ") || "none"})`;
}
async function f35Notebook(key, title, enter) {
  await step(key, title, async (find) => {
    const g = await leaveNotebookAtGrammar();
    if (g) return { blocked: g };
    const how = await enter();
    if (how && how.blocked) return how;
    const pressed = await notebookTab();
    if (!pressed.some((x) => R("notebook.mode.mistakes", {}, { exact: true }).test(x))) find("wrong", `the notebook opened at “${pressed.join(", ")}”`, "Mistakes");
    return { note: `pressed tab: ${pressed.join(", ")}` };
  }, null);
}

for (let day = 1; day <= DAYS; day++) {
  curDay = day;
  dayRec = { day, steps: [], shifted: null };
  allDays.push(dayRec);
  let missTitle = null;

  await step("home", `Day ${day}: open Home`, async (find) => {
    await page.goto(BASE);
    await page.getByRole("heading").first().waitFor({ timeout: 10000 });
    if (day === 1 && ZH) {
      // The learner's explicit choice in the Language menu (kept in this browser profile for the other days).
      const sel = page.locator(".language-select select").first();
      await sel.waitFor({ timeout: 8000 });
      await sel.selectOption("zh-CN");
      await page.getByRole("heading", { name: R("home.heading") }).first().waitFor({ timeout: 8000 });
    }
    if (day === 1) {
      const add = vis(btn(R("home.starter.add", { days: /\d+/ })));
      await add.first().waitFor({ timeout: 8000 }).catch(() => {});
      if (!(await add.count())) return { blocked: "no 'Add the N-day starter course' button on Home" };
      await add.first().click();
      await vis(btn(R("home.starter.start"))).first().waitFor({ timeout: 15000 });
    }
    await goHome();
    const body = await bodyText();
    // Does Home say which day is today, or what is done?
    const start = await vis(btn(R("home.starter.start", {}, { exact: true }))).allInnerTexts().catch(() => []);
    // F33A: from day 2 Home offers "Continue with day N" (N the first day not worked on), on the first screen.
    const goOn = vis(btn(R("home.starter.continue", { day }, { exact: true })));
    const goOnTop = (await goOn.count()) ? await goOn.first().evaluate((e) => e.getBoundingClientRect().bottom <= innerHeight) : null;
    if (day > 1 && goOnTop === null) find("lost-place", `no “Continue with day ${day}” button on Home`, `“Continue with day ${day}”`);
    if (goOnTop === false) find("minor", `“Continue with day ${day}” is below the first screen`, "on the first screen");
    if (await goOn.count()) start.push((await goOn.first().innerText()) + (goOnTop ? " (first screen)" : " (below the first screen)"));
    if (day > 1 && start.some((s) => R("home.starter.start").test(s))) find("lost-place", `Home still offers “${start.join(", ")}” on day ${day}`, `Home offers day ${day} (or “Continue with day ${day}”)`);
    const doneMarks = await page.locator(".starter-day").evaluateAll((els) => els.map((e) => /done|completed|✓|finished/i.test(e.textContent || "")));
    if (day > 1 && !doneMarks.slice(0, day - 1).every(Boolean)) find("lost-place", `the starter day list ticks ${doneMarks.slice(0, day - 1).filter(Boolean).length} of days 1–${day - 1}`, "every day practised is ticked");
    if (doneMarks.slice(day - 1).some(Boolean)) find("wrong", `a day not practised yet (from day ${day}) is ticked`, "no tick before the learner works on a day");
    if (day > 1 && !doneMarks.slice(0, day - 1).some(Boolean)) find("lost-place", `the starter day list shows no done mark for days 1–${day - 1}`, "days already practised are marked");
    // "Continue where you left off": what does it point at, and how far down the page is it?
    const cont = await page.evaluate(([headSrc, startedSrc]) => {
      const h = [...document.querySelectorAll("h2, h3")].find((e) => new RegExp(headSrc, "i").test(e.textContent || ""));
      if (!h) return null;
      const sec = h.closest("section") || h.parentElement;
      const titles = [...sec.querySelectorAll(".continue-item")].map((li) => (li.textContent || "").replace(/\s+/g, " ").trim());
      return { screens: Math.round(((h.getBoundingClientRect().top + scrollY) / innerHeight) * 10) / 10, titles, started: new RegExp(startedSrc).test(sec.textContent || "") };
    }, [Rsrc("home.continue.heading"), Rsrc("home.continue.started", {}, { prefix: true })]);
    if (cont) {
      const days = cont.titles.map((t) => Number(t.match(/Jour (\d+)/)?.[1] || 0)).filter(Boolean);
      if (day === 1 && days.length) find("wrong", `right after adding the course, before any practice, Continue lists ${cont.titles.length} items as started: ${cont.titles.join(" / ").slice(0, 160)}`, "nothing started yet (or only what the learner opened)");
      if (cont.started && cont.titles.some((t) => /Jour \d+/.test(t) && R("home.continue.started", {}, { prefix: true }).test(t))) find("wrong", "Continue says “Started …” for a starter day", "“Last worked on …” (the learner's last action), or not listed");
      if (day > 1 && days.length && days[0] !== day - 1) find("lost-place", `Continue lists Jour ${days[0]} first`, `the day the learner worked on last (Jour ${day - 1}) first`);
      if (day > 1 && days.length && !days.includes(day - 1)) find("lost-place", `Continue points at Jour ${[...new Set(days)].join(", ")} (“${cont.titles[0].slice(0, 80)}”)`, `the day the learner worked on last (Jour ${day - 1})`);
    }
    return { note: "Home buttons: " + start.join(", ") + "; Continue section " + (cont ? `${cont.screens} screens down: ${cont.titles.join(" / ").slice(0, 200)}` : "not found") };
  }, btn(R("home.starter.openReadingNamed", { day }, { exact: true })));

  if (day > 1) {
    await step("carry-over", `Day ${day}: yesterday's work is where it should be (counts from the server and the pages)`, async (find) => {
      const sp = await api("/api/saved-phrases");
      const nb = await api("/api/mistake-notebook/items").catch(() => null);
      const notes = [];
      notes.push("saved words: server " + sp.saved + ", expected ≥ " + expected.words);
      if (typeof sp.saved === "number" && sp.saved < expected.words) find("wrong", `server lists ${sp.saved} saved words`, `at least ${expected.words} (saved on days 1–${day - 1})`);
      // Vocabulary page count
      await vis(btn(R("home.vocabulary.action"))).first().click();
      const end = vis(btn(R("vocabulary.cloze.exit")));
      if (await end.count()) await end.first().click();
      await page.getByRole("heading", { name: R("vocabulary.phrase.listHeading", {}, { prefix: true }) }).first().waitFor({ timeout: 5000 }).catch(() => {});
      await sleep(400);
      const m = (await bodyText()).match(new RegExp(Rsrc("vocabulary.phrase.listHeading", { count: /(\d+)/ }), "i"));
      const shown = m ? Number(m[1]) : -1;
      notes.push("Vocabulary page shows " + shown);
      if (shown !== sp.saved) find("wrong", `Vocabulary shows “Saved from texts (${shown})”`, `${sp.saved} (the server's count)`);
      const last = savedWords.at(-1);
      if (last && !(await bodyText()).toLowerCase().includes(last.toLowerCase())) find("wrong", `yesterday's word “${last}” not on the Vocabulary page`, "listed");
      notes.push("notebook api: " + (nb && Array.isArray(nb.items) ? nb.items.length : JSON.stringify(nb).slice(0, 60)));
      if (nb && Array.isArray(nb.items) && nb.items.length < expected.notebook) find("wrong", `the notebook lists ${nb.items.length} items`, `${expected.notebook} (saved on days 1–${day - 1})`);
      const rt = await api("/api/review-today?zone=America%2FToronto");
      const due = Array.isArray(rt.items) ? rt.items.length : -1;
      notes.push("Review Today before today's work: " + due + " items");
      if (due === 0) find("minor", `Review Today is empty at the start of day ${day}: yesterday's ${expected.notebook ? "misses were cleared by Done for today and" : ""} nothing comes back by itself`, "a rule for when a past miss returns (owner decision, see DECISIONS)");
      return { note: notes.join("; ") };
    }, null);
  }

  // ---- Reading
  let readingWord = null;
  await step("reading", `Day ${day}: Reading of day ${day} from Home, save a word`, async (find) => {
    await goHome();
    const open = vis(btn(R("home.starter.openReadingNamed", { day }, { exact: true })));
    if (!(await open.count())) return { blocked: `no 'Open the reading of day ${day}' on Home` };
    await open.first().click();
    await vis(page.locator("main [data-phrase-unit]")).first().waitFor({ timeout: 10000 });
    const h = await vis(page.getByRole("heading")).allInnerTexts();
    const r = await saveWordFrom("main", 3, 0, find);
    if (!r) return { blocked: "no word could be saved from the passage" };
    readingWord = r.word; savedWords.push(r.word); expected.words++;
    if (day === 1) firstWord = r.word;
    return { note: `headings: ${h.slice(0, 3).join(" | ")}; saved “${r.word}” (${r.how})` };
  }, btn(R("reading.reveal")));

  await step("reading-miss", `Day ${day}: answer question 1 wrongly, reveal, I missed it, Save to Mistake Notebook`, async (find) => {
    const tb = vis(page.locator("main textarea, main input[type=text]"));
    if (await tb.count()) await tb.first().fill("Je ne sais pas.");
    const rev = vis(btn(R("reading.reveal")));
    if (!(await rev.count())) return { blocked: "no Reveal answers button" };
    await rev.first().scrollIntoViewIfNeeded();
    await rev.first().click();
    await page.getByText(R("reading.reveal.expected")).first().waitFor({ timeout: 5000 });
    const miss = vis(btn(R("reading.check.missed")));
    if (!(await miss.count())) return { blocked: "no 'I missed it' after reveal" };
    await miss.first().click();
    const save = vis(btn(R("reading.quick.save")));
    await save.first().waitFor({ timeout: 3000 }).catch(() => {});
    if (!(await save.count())) return { blocked: "no 'Save to Mistake Notebook' after I missed it" };
    // F33A: include the typed answer (a box the learner ticks).
    const inc = vis(page.getByRole("checkbox", { name: R("notebook.save.includeAnswer", {}, { prefix: true }) }));
    if (await inc.count()) await inc.first().check();
    else find("minor", "no “Include my answer” box next to the one-click save", "the typed answer can go with the saved miss");
    await save.first().click();
    const ok = vis(page.getByText(R("reading.quick.saved", { id: /\d+/ }, { prefix: true }))).first();
    await ok.waitFor({ timeout: 6000 });
    const id = (await ok.innerText()).match(/#(\d+)/)?.[1];
    expected.notebook++; expected.records++;
    if (id && Number(id) !== expected.records) find("wrong", `the saved miss is learning record #${id}`, `#${expected.records} (one record per saved miss so far)`);
    return { note: "saved as record #" + id };
  }, null);

  // ---- Listening
  await step("listening", `Day ${day}: Listening of day ${day} from Home, reveal, I missed it, save it`, async (find) => {
    await goHome();
    const open = vis(btn(R("home.starter.openListeningNamed", { day }, { exact: true })));
    if (!(await open.count())) return { blocked: `no 'Open the listening of day ${day}' on Home` };
    await open.first().click();
    await page.getByText(RA(["dictation.read.heading", "listening.source.scriptOnly"])).first().waitFor({ timeout: 8000 });
    const tb = vis(page.locator("main.listening textarea, main.listening input[type=text]"));
    if (await tb.count()) await tb.first().fill("Je ne sais pas.");
    const rev = vis(btn(R("listening.reveal", {}, { exact: true })));
    if (!(await rev.count())) return { blocked: "no Reveal answers and evidence button on Listening" };
    await rev.first().click();
    const miss = vis(page.locator("main.listening").getByRole("button", { name: R("listening.check.missed") }));
    await miss.first().waitFor({ timeout: 4000 }).catch(() => {});
    if (!(await miss.count())) return { blocked: "no 'I missed it' on Listening after reveal" };
    await miss.first().click();
    const quick = vis(page.locator("main.listening").getByRole("button", { name: R("listening.quick.save") }));
    const open2 = vis(page.locator("main.listening").getByRole("button", { name: R("listening.save.open") }));
    await sleep(300);
    if (await quick.count()) {
      const inc = vis(page.locator("main.listening").getByRole("checkbox", { name: R("notebook.save.includeAnswer", {}, { prefix: true }) }));
      if (await inc.count()) await inc.first().check();
      if (day === F35.lostResponse) {
        // F35A-3: the request reaches the server and is stored; its response is dropped, so the page hears nothing.
        let dropped = 0;
        await page.route("**/api/captures", async (route) => {
          if (dropped++) return route.continue();
          await route.fetch();
          return route.abort("failed");
        });
        await quick.first().click();
        await vis(page.getByText(R("listening.save.unknown", {}, { prefix: true }))).first().waitFor({ timeout: 6000 });
        await page.unroute("**/api/captures");
        expected.notebook++; expected.records++;
        return { note: "first save's response dropped (stored on the server): the page says the outcome is unknown" };
      }
      await quick.first().click();
      await vis(page.getByText(RA(["listening.quick.saved", "listening.save.saved"], { id: /\d+/ }, { prefix: true }))).first().waitFor({ timeout: 6000 });
      expected.notebook++; expected.records++;
      return { note: "one-click Save to Mistake Notebook" };
    }
    if (!(await open2.count())) return { blocked: "neither 'Save to Mistake Notebook' nor 'Save as a learning question…' after I missed it" };
    find("minor", "Listening has no one-click 'Save to Mistake Notebook' after I missed it (Reading has); only 'Save as a learning question…' with a text field", "the same one-click save as Reading");
    await open2.first().click();
    const lab = vis(page.getByLabel(R("listening.save.label")));
    await lab.first().fill(`Jour ${day} : je n'ai pas compris la question 1.`);
    await vis(btn(R("listening.save.confirm", {}, { exact: true }))).first().click();
    const ok = vis(page.getByText(R("listening.save.saved", { id: /\d+/ }))).first();
    await ok.waitFor({ timeout: 6000 });
    expected.records++;
    const id = (await ok.innerText()).match(/#(\d+)/)?.[1];
    return { note: "saved as a learning question, record #" + id };
  }, btn(R("listening.transcript.show")));

  if (day === F35.lostResponse) {
    await step("f35a3-resend", `Day ${day}: F35A-3 change my answer and press Save again after the lost response`, async (find) => {
      const tb = vis(page.locator("main.listening textarea, main.listening input[type=text]"));
      await tb.first().fill("Je ne sais vraiment pas.");
      await vis(page.locator("main.listening").getByRole("button", { name: R("listening.quick.save") })).first().click();
      const ok = vis(page.getByText(RA(["listening.quick.saved", "notebook.save.duplicate"], { id: /\d+/ }, { prefix: true }))).first();
      await ok.waitFor({ timeout: 6000 }).catch(() => {});
      const said = (await ok.innerText().catch(() => "")) || "";
      const notSaved = await vis(page.getByText(R("listening.save.failed", {}, { prefix: true }))).count();
      if (!said) find("wrong", "no saved message after Save again", "saved (or already saved as record #N)");
      if (notSaved) find("wrong", "the page says “Not saved” after Save again", "saved");
      const focused = await page.evaluate(() => (document.activeElement === document.body ? "body" : (document.activeElement?.getAttribute("role") || document.activeElement?.tagName || "")));
      if (focused === "body") find("minor", "keyboard focus is on the page body after the save", "the saved message");
      const nb = await api("/api/mistake-notebook/items");
      return { note: `said: “${said.slice(0, 120)}”; Not saved shown: ${notSaved}; focus: ${focused}; notebook items: ${Array.isArray(nb.items) ? nb.items.length : "?"}` };
    }, null);
  }

  await step("listening-word", `Day ${day}: Listening transcript, save a word`, async (find) => {
    const show = vis(btn(R("listening.transcript.show")));
    if (await show.count()) await show.first().click();
    await vis(page.locator("main.listening [data-phrase-unit]")).first().waitFor({ timeout: 8000 });
    const r = await saveWordFrom("main.listening", 2, 1, find);
    if (!r) return { blocked: "no word could be saved from the transcript" };
    savedWords.push(r.word); expected.words++;
    return { note: `saved “${r.word}” (${r.how})` };
  }, null);

  if (day === F35.ownTask) {
    await step("f35a2-own-task", `Day ${day}: F35A-2 add my own writing task “${OWN_TITLE}” (no version yet)`, async () => {
      await page.goto(BASE + "?own=" + Date.now() + "#/writing");
      const titleBox = vis(page.getByLabel(R("writing.own.title", {}, { exact: true })));
      await titleBox.first().waitFor({ timeout: 8000 });
      await titleBox.first().fill(OWN_TITLE);
      await vis(page.getByLabel(R("writing.own.prompt", {}, { exact: true }))).first().fill("Écrivez à Camille pour lui raconter votre semaine.");
      await vis(btn(R("writing.own.save", {}, { exact: true }))).first().click();
      await vis(page.getByRole("textbox", { name: R("writing.editor.label", { version: "1" }) })).first().waitFor({ timeout: 8000 });
      return { note: "task saved; its editor is open, nothing typed" };
    }, null);
  }

  // ---- Writing
  await step("writing", `Day ${day}: Writing task of day ${day} from Home, type a draft, save version 1`, async (find) => {
    await goHome();
    const open = vis(btn(R("home.starter.openWritingNamed", { day }, { exact: true })));
    if (!(await open.count())) return { blocked: `no 'Open the writing task of day ${day}' on Home` };
    await open.first().click();
    const ed = vis(page.getByRole("textbox", { name: R("writing.editor.label", { version: /\d+/ }) }));
    await ed.first().waitFor({ timeout: 8000 }).catch(() => {});
    if (!(await ed.count())) {
      const start = vis(btn(R("writing.prompts.start")));
      if (await start.count()) { find("stuck", "the writing task opened on a list; 'Start this task' needed first", "the task's editor"); await start.first().click(); await ed.first().waitFor({ timeout: 6000 }); }
      else return { blocked: "no draft editor ('Text of version N') on the writing task" };
    }
    const label = await ed.first().getAttribute("aria-label").catch(() => "") || "";
    const head = await vis(page.getByRole("heading", { name: RA(["writing.editor.firstHeading", "writing.editor.reviseHeading"], {}, { prefix: true }) })).first().innerText().catch(() => "");
    if (!R("writing.editor.firstHeading", {}, { flags: "i" }).test(head)) find("wrong", `the day-${day} writing task opens at “${head}”`, "Write version 1 (a new task)");
    await ed.first().click();
    await ed.first().fill("");
    await ed.first().pressSequentially(DRAFT(day).slice(0, 60), { delay: 5 });
    await ed.first().fill(DRAFT(day));
    await sleep(200);
    const count = ((await vis(page.getByText(R("writing.editor.count", { words: /\d+/ }, { exact: true }))).first().innerText().catch(() => "?")).match(/\d+/) || ["?"])[0];
    const save = vis(btn(R("writing.editor.save", { version: /\d+/ }, { exact: true })));
    if (!(await save.count())) return { blocked: "no 'Save as version N' button" };
    await save.first().click();
    await vis(page.getByText(RA(["writing.versions.item", "writing.versions.shown"], { version: "1" }, { prefix: true }))).first().waitFor({ timeout: 6000 });
    expected.writing++;
    return { note: `heading “${head}”; counter said ${count} words; editor ${label}` };
  }, null);

  if (day === F35.ownTask) {
    await step("f35a2-own-draft", `Day ${day}: F35A-2 save version 1 of my own task after day ${day}'s draft; Continue points at my task`, async (find) => {
      await page.goto(BASE + "?own=" + Date.now() + "#/writing");
      const open = vis(page.getByRole("button", { name: OWN_TITLE, exact: true }));
      await open.first().waitFor({ timeout: 8000 });
      await open.first().click();
      const ed = vis(page.getByRole("textbox", { name: R("writing.editor.label", { version: "1" }) }));
      await ed.first().waitFor({ timeout: 8000 });
      await ed.first().fill(DRAFT(day).replace("Madame", "Camille"));
      await vis(btn(R("writing.editor.save", { version: "1" }, { exact: true }))).first().click();
      await vis(page.getByText(RA(["writing.versions.item", "writing.versions.shown"], { version: "1" }, { prefix: true }))).first().waitFor({ timeout: 6000 });
      const titles = await continueTitles();
      if (titles[0] !== OWN_TITLE) find("wrong", `Continue lists “${titles[0]}” first (${titles.join(" / ")})`, `my own task “${OWN_TITLE}”, saved last`);
      return { note: `Continue: ${titles.join(" / ")}` };
    }, null);
  }

  // ---- Mistake Notebook: mark for retry and retry
  await step("notebook", `Day ${day}: Mistake Notebook, mark today's miss for retry`, async (find) => {
    const link = vis(page.getByRole("link", { name: R("nav.notebook") })).or(vis(btn(new RegExp("^" + Rsrc("nav.notebook")))));
    if (!(await link.count())) {
      await goHome();
      if (!(await link.count())) return { blocked: "no Mistake Notebook link on the page or on Home" };
      find("minor", "no Mistake Notebook link visible from the writing page; went back to Home", "a link reachable from where the learner is");
    }
    await link.first().click();
    await page.getByRole("heading", { name: R("nav.notebook") }).first().waitFor({ timeout: 5000 });
    await sleep(300);
    // The notebook stays mounted with the tab last used (Vocabulary after the carry-over check): go to Mistakes.
    const mistakesTab = R("notebook.mode.mistakes", {}, { exact: true });
    const tabs = vis(page.getByRole("tab", { name: mistakesTab })).or(vis(btn(mistakesTab)));
    const onTab = await page.evaluate(() => [...document.querySelectorAll("[aria-selected=true], [aria-pressed=true], [aria-current]")].map((e) => (e.textContent || "").trim()).join("|"));
    if (day > 1 && !onTab.split("|").some((x) => mistakesTab.test(x))) find("lost-place", `the Mistake Notebook link opens the tab used last (“${onTab}”), not Mistakes`, "a predictable start (Mistakes) or a clear tab state");
    if (await tabs.count()) await tabs.first().click();
    await sleep(500);
    const marks = vis(btn(R("notebook.retry.mark", {}, { exact: true })));
    const n = await marks.count();
    if (!n) return { blocked: "no 'Mark for retry' control in the notebook" };
    let marked = 0;
    for (let i = 0; i < 2 && (await marks.count()); i++) { await marks.first().click(); await sleep(400); marked++; }
    const already = await vis(btn(R("notebook.retry.marked"))).count();
    const nbText = await bodyText();
    if (R("notebook.source.reading", {}, { prefix: true }).test(nbText)) find("minor", "a starter mistake's source reads “Reading lesson #…”", "its day (“Starter course · Jour N · …”)");
    if (R("notebook.item.noAttempt").test(nbText)) find("minor", "an item says “Your answer was not saved with this item.” although an answer was typed and ticked", "the typed answer");
    if (!R("notebook.item.saved", { date: MEDIUM_DATE }).test(nbText)) find("minor", "no “Saved <date>” on the Mistakes items", "the day each miss was saved");
    if (day === 2 && !new RegExp(`${MEDIUM_DATE.source}|\\d{4}-\\d\\d-\\d\\d|\\d{1,2}\\/\\d{1,2}\\/\\d{4}`).test(nbText)) find("minor", "Mistakes list shows no date on any item, so yesterday's and today's misses look alike", "the day each miss was saved");
    return { note: `marked ${marked}; ${already} now marked; Mark-for-retry buttons before: ${n}` };
  }, btn(R("notebook.retry.start")));

  await step("retry", `Day ${day}: run the retry session to the end`, async (find) => {
    const start = vis(btn(R("notebook.retry.start")));
    if (!(await start.count())) {
      const tab = vis(page.getByRole("tab", { name: R("notebook.mode.retry") })).or(vis(btn(R("notebook.mode.retry", {}, { exact: true }))));
      if (await tab.count()) await tab.first().click();
      await sleep(300);
    }
    if (!(await start.count())) return { blocked: "no 'Start retry session' button" };
    const ready = (await bodyText()).match(RA(["notebook.retry.ready.one", "notebook.retry.ready.other"], { count: /(\d+)/ }))?.slice(1).find(Boolean);
    await start.first().click();
    let cards = 0;
    for (; cards < 40; cards++) {
      const tb = vis(page.getByRole("textbox", { name: R("notebook.retry.try") }));
      if (await tb.count()) await tb.first().fill("Je réessaie.");
      const rv = vis(btn(R("notebook.retry.reveal", {}, { exact: true })));
      if (await rv.count()) await rv.first().click();
      const nt = vis(btn(R("notebook.retry.notyet", {}, { exact: true })));
      if (await nt.count()) await nt.first().click();
      const next = vis(btn(R("notebook.retry.next", {}, { exact: true })));
      const fin = vis(btn(R("notebook.retry.finish", {}, { exact: true })));
      if (await next.count()) { await next.first().click(); await sleep(150); continue; }
      if (await fin.count()) { await fin.first().click(); cards++; break; }
      return { blocked: "the retry card has neither Next item nor Finish" };
    }
    await vis(page.getByText(R("notebook.retry.done"))).first().waitFor({ timeout: 4000 });
    const summary = (await bodyText()).match(R("notebook.retry.summary", { total: /[^.。]*?/, got: /\d+/, notyet: /\d+/ }))?.[0] || "";
    if (ready && Number(ready) !== cards) find("wrong", `“${ready} items are marked for retry” but the session had ${cards} cards`, "the same number");
    return { note: `${ready} marked; ${cards} cards; ${summary}` };
  }, null);

  // ---- Review Today
  await step("today", `Day ${day}: Review Today, work it to All done`, async (find) => {
    const link = vis(page.getByRole("link", { name: R("nav.today") })).or(vis(btn(new RegExp("^" + Rsrc("nav.today")))));
    if (await link.count()) await link.first().click(); else { find("minor", "no Review Today link on the notebook page; opened #/today", "a visible link"); await page.goto(BASE + "#/today"); }
    await page.getByRole("heading", { name: R("today.heading", {}, { flags: "i" }) }).first().waitFor({ timeout: 6000 });
    await page.getByText(R("today.loading")).first().waitFor({ state: "hidden", timeout: 8000 }).catch(() => {});
    await sleep(400);
    const body = await bodyText();
    const listed = await vis(btn(R("today.done", {}, { exact: true }))).count();
    const dates = [...body.matchAll(new RegExp(Rsrc("today.reason.retry_marked", { date: /([^.。 ]+)/ }), "g"))].map((m) => m[1]);
    if (R("today.nothingYet", {}, { prefix: true }).test(body)) find("stuck", "Review Today says “Nothing to review yet” after a miss was marked for retry", "the marked miss listed");
    const today = await todayISO();
    await page.screenshot({ path: path.join(OUT, `${PREFIX}day${String(curDay).padStart(2, "0")}-${SIZE.name}-today-list.png`) }).catch(() => {});
    let done = 0;
    for (let i = 0; i < 40; i++) {
      const d = vis(btn(R("today.done", {}, { exact: true })));
      if (!(await d.count())) break;
      await d.first().click();
      await sleep(500);
      done++;
    }
    const after = await bodyText();
    if (!R("today.allDone").test(after)) find("stuck", "after Done for today on every item Review Today does not say All done: " + after.slice(0, 100), "All done for now");
    return { note: `${listed} listed; reasons dated ${[...new Set(dates)].join(", ") || "(none)"}; browser today ${today}; pressed Done ${done}×; schedule: ${(body.match(RA(["today.schedule.ifCompleted.one", "today.schedule.ifCompleted.other"], {}, { prefix: true })) || [""])[0]}` };
  }, null);

  if (day === F35.notebook) {
    await f35Notebook("f35a5-home-card", `Day ${day}: F35A-5 after Grammar, Home card “Open the Mistake Notebook” opens Mistakes`, async () => {
      await goHome();
      await vis(btn(R("home.notebook.action", {}, { exact: true }))).first().click();
    });
    await f35Notebook("f35a5-today-open", `Day ${day}: F35A-5 after Grammar, Review Today “Open the Mistake Notebook” opens Mistakes`, async () => {
      await page.goto(BASE + "#/today");
      const b = vis(btn(R("today.openNotebook", {}, { exact: true })));
      await b.first().waitFor({ timeout: 8000 }).catch(() => {});
      if (!(await b.count())) return { blocked: "no “Open the Mistake Notebook” on Review Today" };
      await b.first().click();
    });
    await f35Notebook("f35a5-today-history", `Day ${day}: F35A-5 after Grammar, Review Today history link “Mistake Notebook” opens Mistakes`, async () => {
      await page.goto(BASE + "#/today");
      const b = vis(page.locator(".today-history").getByRole("button", { name: R("today.historyNotebook", {}, { exact: true }) }));
      await b.first().waitFor({ timeout: 8000 }).catch(() => {});
      if (!(await b.count())) return { blocked: "no history link “Mistake Notebook” on Review Today" };
      await b.first().click();
    });
  }

  if (day === F35.unsave) {
    await step("f35a1-unsave", `Day ${day}: F35A-1 remove the word saved on day 1 (“${firstWord}”) from Vocabulary`, async () => {
      if (!firstWord) return { blocked: "no word was saved on day 1" };
      await goHome();
      await vis(btn(R("home.vocabulary.action"))).first().click();
      const end = vis(btn(R("vocabulary.cloze.exit")));
      if (await end.count()) await end.first().click();
      const rm = vis(btn(R("vocabulary.phrase.removeLabel", { phrase: firstWord }, { exact: true, flags: "i" })));
      await rm.first().waitFor({ timeout: 8000 }).catch(() => {});
      if (!(await rm.count())) return { blocked: `no “Remove ${firstWord} from my list” on Vocabulary` };
      await rm.first().scrollIntoViewIfNeeded();
      await rm.first().click();
      await vis(page.getByText(R("vocabulary.phrase.removed", { phrase: /.+/ }, { prefix: true }))).first().waitFor({ timeout: 6000 });
      expected.words--;
      return { note: `removed “${firstWord}”` };
    }, null);
    await step("f35a1-continue", `Day ${day}: F35A-1 Continue still points at Jour ${day}, not Jour 1`, async (find) => {
      const titles = await continueTitles();
      const days = titles.map(jour).filter(Boolean);
      if (days[0] !== day) find("wrong", `Continue lists Jour ${days[0]} first (${titles.join(" / ")})`, `Jour ${day} (removing a word is not the latest work)`);
      if (days.includes(1)) find("wrong", "Continue lists Jour 1 after its word was removed", `only Jour ${day}`);
      return { note: `Continue: ${titles.join(" / ")}` };
    }, null);
  }

  // ---- the end of the day
  if (day < DAYS) {
    try {
      dayRec.shifted = execFileSync("python3", ["-I", "-B", path.join(HERE, "shift_days.py"), process.env.DB, "--i-know-this-is-throwaway"], { encoding: "utf8" }).trim();
    } catch (e) { dayRec.shifted = "shift failed: " + String(e.message).split("\n")[0]; }
    console.error(`[d${String(day).padStart(2, "0")} ${SIZE.name}] end of day: ${dayRec.shifted} timestamps moved one day back`);
  }
}

await browser.close();
const copySummary = [...copySeen].map(([problem, at]) => ({ problem, ...at }));
const out = { size: SIZE.name, locale: LOCALE, copy: copySummary, days: allDays, expected, savedWords, foreignRequests: foreign, consoleErrors };
fs.writeFileSync(path.join(OUT, `${PREFIX}days15-${SIZE.name}.json`), JSON.stringify(out, null, 2));
console.log(JSON.stringify({ size: SIZE.name, locale: LOCALE, copyProblems: copySummary.length, steps: allDays.flatMap((d) => d.steps).length, notOk: allDays.flatMap((d) => d.steps.filter((s) => s.status !== "ok").map((s) => `d${d.day} ${s.key}: ${s.status}`)), foreign: foreign.length, consoleErrors: consoleErrors.length }, null, 2));
const bad = allDays.flatMap((d) => d.steps).filter((s) => s.status !== "ok").length + foreign.length;
process.exit(bad ? 1 : 0);
