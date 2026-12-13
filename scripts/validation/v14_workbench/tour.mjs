// Screen tour of the v1.4.x workbench with automatic layout checks (FLHR9 lane flh-browser2).
//
// Visits every workbench screen in one language, colour scheme and window size, saves a full-page
// screenshot of each and reports, per screen: horizontal scroll, text cut off by its box, controls
// that show no focus ring on the first Tab stops, text with too little contrast, and (zh-CN only)
// English words outside French sample text. The reports are leads for a person looking at the
// screenshots, not verdicts: a contrast or "English" hit can be a false alarm and a clean report
// does not prove a screen is fine.
//
//   BASE=http://127.0.0.1:<port>/ CHROMIUM=<chrome or headless shell> PW=<dir with node_modules/playwright-core> \
//   OUT=<dir> [LANG_CODE=en|zh-CN] [SCHEME=dark|light] [SIZE=desktop|phone] [THEME=endfield] node tour.mjs
//
// BASE must be a throwaway instance on 127.0.0.1 (not 8080 or 5173); any other host or port is blocked and counted.
// Exit 0 = tour done (hits are in the JSON on stdout), 1 = a screen did not load or a foreign request
// was made, 2 = bad BASE, 3 = the browser could not start.
import { createRequire } from "node:module";
import path from "node:path";

const BASE = process.env.BASE;
const OUT = process.env.OUT || ".";
const LANG = process.env.LANG_CODE === "zh-CN" ? "zh-CN" : "en";
const SCHEME = process.env.SCHEME === "light" ? "light" : "dark";
const SIZE = process.env.SIZE === "phone" ? { name: "phone", width: 390, height: 844 } : { name: "desktop", width: 1280, height: 800 };
if (!BASE || !/^http:\/\/127\.0\.0\.1:(\d+)\//.test(BASE) || /:(8080|5173)\//.test(BASE)) {
  console.error("BASE must be http://127.0.0.1:<port>/ of a throwaway instance (not 8080 or 5173)");
  process.exit(2);
}
const { chromium } = createRequire((process.env.PW || ".") + "/")("playwright-core");
const VIEWS = ["home", "today", "records", "library", "listening", "reading", "writing", "speaking", "notebook", "exam", "review", "inspector", "experiments"];

let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM, args: ["--no-sandbox"] });
} catch (e) {
  console.error("browser could not start:", String(e.message).split("\n")[0]);
  process.exit(3);
}
const foreign = [];
const ctx = await browser.newContext({ viewport: { width: SIZE.width, height: SIZE.height }, reducedMotion: "reduce", colorScheme: SCHEME, locale: LANG });
const THEME = process.env.THEME === "endfield" ? "endfield" : "standard"; // the preview theme, kept in localStorage
await ctx.addInitScript(([lang, theme]) => {
  localStorage.setItem("flh.ui-locale.v1", lang);
  if (theme === "endfield") localStorage.setItem("flh.ui-theme.v1", "endfield");
}, [LANG, THEME]);
await ctx.route("**/*", (route) => {
  const u = new URL(route.request().url());
  if (u.host !== new URL(BASE).host) { // the throwaway instance only: another loopback port (the daily 8080, the dev 5173) is foreign too
    foreign.push(u.href);
    return route.abort();
  }
  return route.continue();
});
const page = await ctx.newPage();
const consoleErrors = [];
page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text().slice(0, 200)));
page.on("pageerror", (e) => consoleErrors.push("pageerror " + e.message.slice(0, 200)));

// Runs in the page. Only what is shown counts (the workbench keeps visited screens mounted but hidden).
const audit = (zh) => {
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden" && !el.closest("[hidden]") && !el.closest(".visually-hidden");
  };
  const out = { cutOff: [], contrast: [], english: [], scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth };
  const parse = (c) => {
    const m = c.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(/[ ,/]+/).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p[3] === undefined ? 1 : p[3] };
  };
  const lum = ({ r, g, b }) => {
    const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  // The colour behind an element: its own and its ancestors' backgrounds blended; null when an image or gradient is involved.
  const background = (el) => {
    const layers = [];
    for (let e = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.backgroundImage !== "none") return null;
      const c = parse(cs.backgroundColor);
      if (c && c.a > 0) {
        layers.push(c);
        if (c.a === 1) break;
      }
    }
    let base = layers.length && layers[layers.length - 1].a === 1 ? layers.pop() : { r: 255, g: 255, b: 255 };
    for (const c of layers.reverse()) base = { r: c.r * c.a + base.r * (1 - c.a), g: c.g * c.a + base.g * (1 - c.a), b: c.b * c.a + base.b * (1 - c.a) };
    return base;
  };
  const seen = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n.textContent.trim();
    const el = n.parentElement;
    if (!text || !el || !visible(el) || ["SCRIPT", "STYLE", "OPTION"].includes(el.tagName)) continue;
    const label = text.slice(0, 60);
    const cs = getComputedStyle(el);
    if ((cs.overflowX === "hidden" || cs.textOverflow === "ellipsis") && el.scrollWidth > el.clientWidth + 1 && !seen.has(el)) {
      seen.add(el);
      out.cutOff.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 30)}: ${label}`);
    }
    const fg = parse(cs.color);
    const bg = background(el);
    if (fg && bg && !seen.has("c" + text)) {
      const f = { r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a) };
      const [hi, lo] = [lum(f), lum(bg)].sort((x, y) => y - x);
      const ratio = (hi + 0.05) / (lo + 0.05);
      const px = parseFloat(cs.fontSize);
      const need = px >= 24 || (px >= 18.66 && parseInt(cs.fontWeight) >= 700) ? 3 : 4.5;
      if (ratio < need && !el.closest(":disabled, [aria-disabled=true]")) {
        seen.add("c" + text);
        out.contrast.push(`${ratio.toFixed(2)}<${need} ${el.tagName.toLowerCase()} "${label}" ${cs.color}`);
      }
    }
    // English left in the Chinese interface: a run of two or more Latin words outside French sample text.
    if (zh && !el.closest('[lang="fr"], .french, code, pre, kbd, [lang="en"]') && !/[À-ÿŒœ]/.test(text) && !seen.has("e" + text)) {
      const run = text.match(/[A-Za-z][A-Za-z'’-]*(?:\s+[A-Za-z][A-Za-z'’-]*)+/g);
      if (run) {
        seen.add("e" + text);
        out.english.push(`${run.join(" | ").slice(0, 90)}   <- ${el.tagName.toLowerCase()}`);
      }
    }
  }
  return out;
};

const results = [];
for (const view of VIEWS) {
  const row = { view };
  try {
    await page.goto(`${BASE}#/${view}`);
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(700);
    if (process.env.SELFTEST) {
      // Negative control: plant three known faults, the audit must report each one.
      await page.evaluate(() => {
        document.body.insertAdjacentHTML("afterbegin", '<div style="position:fixed;top:0;left:0;z-index:9;background:#888;color:#777">low contrast sample</div><div style="position:fixed;top:30px;left:0;width:40px;overflow:hidden;white-space:nowrap;z-index:9;background:#fff;color:#000">cut off cut off cut off</div><button id="selftest-ring" style="position:fixed;top:60px;left:0;z-index:9;outline:none;box-shadow:none">no ring</button>');
        document.getElementById("selftest-ring").setAttribute("tabindex", "1");
      });
    }
    Object.assign(row, await page.evaluate(audit, LANG === "zh-CN"));
    // The first Tab stops: each must show a focus ring.
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    row.noFocusRing = [];
    for (let i = 0; i < 14; i++) {
      await page.keyboard.press("Tab");
      const f = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return null;
        const c = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return { ring: (c.outlineStyle !== "none" && parseFloat(c.outlineWidth) > 0) || c.boxShadow !== "none", what: `${el.tagName.toLowerCase()} ${(el.textContent || el.getAttribute("aria-label") || el.id || "").trim().slice(0, 30)}`, shown: r.width > 0 };
      });
      if (f && f.shown && !f.ring) row.noFocusRing.push(f.what);
    }
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await page.screenshot({ path: path.join(OUT, `${LANG}-${SCHEME}${THEME === "endfield" ? "-endfield" : ""}-${SIZE.name}-${view}.png`), fullPage: true });
    // The first screenful at true size: a tall full-page image is too small to read on a phone.
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(OUT, `${LANG}-${SCHEME}${THEME === "endfield" ? "-endfield" : ""}-${SIZE.name}-${view}-top.png`) });
    row.ok = true;
  } catch (e) {
    row.ok = false;
    row.error = String(e.message).split("\n")[0];
  }
  results.push(row);
}
await browser.close();
console.log(JSON.stringify({ lang: LANG, scheme: SCHEME, theme: THEME, size: SIZE.name, results, foreignRequests: foreign, consoleErrors: [...new Set(consoleErrors)] }, null, 1));
process.exit(results.some((r) => !r.ok) || foreign.length ? 1 : 0);
