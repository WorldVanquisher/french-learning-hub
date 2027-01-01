// Accessibility walk of every workbench view in a real browser (docs/validation/A11Y.md).
// One window size and one interface language per run: SIZE=desktop (1280x800) or SIZE=phone (375x812, touch emulation);
// LOCALE=en or zh-CN (stored as the explicit Language choice before the first load, as a learner's choice would be).
// For each view `#/<view>` (web/src/workbenchViews.ts order), on an EMPTY database first, then after Home's
// "Add the N-day starter course" (plus the page "Start day 1" opens and the "Jour 1" item opened from the Listening
// and Writing lists), the script records:
//   name   - visible buttons, links, fields and [role] controls with no accessible name (aria-labelledby, aria-label,
//            <label>, wrapping label, alt, title, text). A field named only by its placeholder is "placeholder-only".
//   role   - elements with a click handler style (cursor:pointer, tabindex) that are not a button/link/field/role.
//   keyboard - Tab from the top up to TABS presses: controls never reached (not disabled, not tabindex=-1, not inside
//            a closed <details> or an aria-hidden subtree), positive tabindex, and focus stops with no visible change
//            of outline/box-shadow/border/background against the same element before the walk (no focus indicator).
//   contrast - text whose colour against the nearest opaque background is below WCAG AA (4.5:1, or 3:1 for text of
//            24px, or 18.66px bold). A background image or gradient on the way makes the pair "unknown", not a finding.
//   target - controls smaller than 24x24 CSS px (WCAG 2.5.8, minimum) and, on phone, smaller than 44x44 (2.5.5, ideal).
//            A link inside a sentence (its parent has other text) is the 2.5.8 inline exception and is listed apart
//            (inlineSmall), and so is an undersized control with no other control within 12px of its centre
//            (target24Spaced, the spacing exception); target24 lists the rest. A labelled checkbox or radio counts its label.
//   placeholder / fieldEdge - placeholder text under 4.5:1; a text field whose border and fill both stand out less than
//            3:1 from the background around it (1.4.11). focusRing - a focus outline under 3:1 against the background.
//   headings - not exactly one visible h1, a skipped heading level, or no main landmark.
//   obscured - a focus stop whose centre (after the browser scrolled it into view) is covered by another element (2.4.11).
// This is a heuristic checker, not a screen reader: it finds candidates; docs/validation/A11Y.md says which were fixed.
//
// Usage (a NEW EMPTY database, every provider disabled, a server you started on a free port, never 8080/5173):
//   DB_PATH=<dir>/app.db LISTEN_HOST=127.0.0.1 PORT=<port> READING_PROVIDER=disabled WRITING_PROVIDER=disabled \
//     LISTENING_PROVIDER=disabled SPEAKING_PROVIDER=disabled <go-built server> -web-dir <vite build output>
//   BASE=http://127.0.0.1:<port>/ CHROMIUM=<chrome or headless shell> PW=<dir containing node_modules/playwright-core> \
//   OUT=<dir> SIZE=desktop|phone LOCALE=en|zh-CN [TABS=120] [STARTER=1] [THEME=standard|endfield] node walk.mjs
// THEME=endfield stores the opt-in Endfield theme choice before the first load (output file name gets "-endfield").
// STARTER=1 (default) adds the starter course on Home after the empty pass (the database is modified); STARTER=0 walks
// the empty database only. Any request to another host is blocked and counted.
// Output: OUT/a11y-<locale>-<size>[-endfield].json {size, locale, theme, pages:[{pass, view, url, counts, findings}], foreignRequests,
// consoleErrors} and a one-line summary per page on stdout.
// Exit 0: walked (findings do not change the exit code), 2: refused arguments, 3: no browser or no playwright-core.
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.env.BASE;
const basePort = (() => { try { return new URL(BASE).port; } catch { return ""; } })();
if (!BASE || !/^http:\/\/127\.0\.0\.1:(\d+)\/$/.test(BASE) || basePort === "8080" || basePort === "5173") {
  console.error("BASE must be http://127.0.0.1:<port>/ of a throwaway instance (not 8080 or 5173)");
  process.exit(2);
}
if (!process.env.OUT) { console.error("OUT is required"); process.exit(2); }
const OUT = process.env.OUT;
const SIZE = [
  { name: "desktop", width: 1280, height: 800 },
  { name: "phone", width: 375, height: 812 },
].find((s) => s.name === process.env.SIZE);
if (!SIZE) { console.error("SIZE must be desktop or phone"); process.exit(2); }
const LOCALE = process.env.LOCALE || "en";
if (LOCALE !== "en" && LOCALE !== "zh-CN") { console.error("LOCALE must be en or zh-CN"); process.exit(2); }
const TABS = Number(process.env.TABS || 120);
if (!Number.isInteger(TABS) || TABS < 1) { console.error("TABS must be a whole number from 1"); process.exit(2); }
const STARTER = (process.env.STARTER ?? "1") !== "0";
const THEME = process.env.THEME || "standard";
if (THEME !== "standard" && THEME !== "endfield") { console.error("THEME must be standard or endfield"); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..", "..", "..");
// The views, in tab order, read from web/src/workbenchViews.ts (`export const VIEWS ... = [ ... ];`).
const VIEWS = (() => {
  const src = fs.readFileSync(path.join(ROOT, "web", "src", "workbenchViews.ts"), "utf8");
  const m = /export const VIEWS[^=]*=\s*\[([^\]]*)\]/.exec(src);
  return [...m[1].matchAll(/"([a-z]+)"/g)].map((x) => x[1]);
})();
// The catalog for LOCALE (web/src/i18n/<locale>/*.ts), for the starter-course buttons only.
const CAT = (() => {
  const dir = path.join(ROOT, "web", "src", "i18n", LOCALE);
  const all = {};
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".ts")).sort()) {
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    const at = src.indexOf("{", src.indexOf("export const messages"));
    Object.assign(all, Function(`"use strict"; return (${src.slice(at, src.lastIndexOf("}") + 1)});`)());
  }
  return all;
})();
const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const R = (key) => new RegExp("^" + esc(CAT[key]).replace(/\\\{\w+\\\}/g, ".+?") + "$");

const require = createRequire((process.env.PW || ".") + "/");
let chromium;
try { ({ chromium } = require("playwright-core")); } catch { console.error("playwright-core not found under PW"); process.exit(3); }
let browser;
try { browser = await chromium.launch({ executablePath: process.env.CHROMIUM, args: ["--no-sandbox"] }); } catch (e) {
  console.error("browser could not start:", String(e.message).split("\n")[0]);
  process.exit(3);
}
const foreign = [];
const consoleErrors = [];
const ctx = await browser.newContext({
  viewport: { width: SIZE.width, height: SIZE.height }, reducedMotion: "reduce", locale: LOCALE === "zh-CN" ? "zh-CN" : "en-US",
  timezoneId: "America/Toronto",
  ...(SIZE.name === "phone" ? { hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : {}),
});
await ctx.route("**/*", (route) => {
  const u = new URL(route.request().url());
  if (u.host !== new URL(BASE).host) { foreign.push(u.href); return route.abort(); }
  return route.continue();
});
await ctx.addInitScript(([loc, theme]) => {
  try { localStorage.setItem("flh.ui-locale.v1", loc); if (theme === "endfield") localStorage.setItem("flh.ui-theme.v1", "endfield"); } catch { /* storage refused */ }
}, [LOCALE, THEME]);
const page = await ctx.newPage();
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text().slice(0, 200)); });
page.on("pageerror", (e) => consoleErrors.push("pageerror " + String(e.message).slice(0, 200)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function settle() {
  await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
  await page.locator("main, [role=main]").first().waitFor({ timeout: 10000 }).catch(() => {});
  await sleep(400);
}

// Static checks (names, roles, contrast, targets) and the baseline styles for the focus check. Runs in the page.
function staticAudit(phone) {
  const out = { name: [], placeholderOnly: [], role: [], contrast: [], contrastUnknown: 0, minContrast: 99, placeholder: [], fieldEdge: [], headings: [], focusRing: [], target24: [], target24Spaced: [], target44: [], inlineSmall: [], dupId: [], imgAlt: [] };
  const small = [];
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none" && !el.closest("[aria-hidden=true], [hidden], [inert]");
  };
  const label = (el) => {
    const t = (el.getAttribute("aria-label") || el.innerText || el.value || el.textContent || "").replace(/\s+/g, " ").trim();
    const where = el.closest("section, form, fieldset, [role=region], [role=dialog], nav, header")?.querySelector("h1,h2,h3,h4,legend")?.textContent?.trim();
    return `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}${el.className && typeof el.className === "string" ? "." + el.className.split(/\s+/).filter(Boolean).slice(0, 2).join(".") : ""} “${t.slice(0, 40)}”${where ? " in “" + where.slice(0, 40) + "”" : ""}`;
  };
  const textOf = (id) => (document.getElementById(id)?.textContent || "").trim();
  const accName = (el) => {
    const lb = el.getAttribute("aria-labelledby");
    if (lb) { const t = lb.split(/\s+/).map(textOf).join(" ").trim(); if (t) return t; }
    const al = (el.getAttribute("aria-label") || "").trim();
    if (al) return al;
    if (el.labels && el.labels.length) { const t = [...el.labels].map((l) => l.textContent.trim()).join(" ").trim(); if (t) return t; }
    if (el.tagName === "IMG") return (el.getAttribute("alt") || "").trim();
    if (["BUTTON", "A", "SUMMARY"].includes(el.tagName) || el.getAttribute("role")) {
      const t = (el.textContent || "").trim();
      if (t) return t;
      const img = el.querySelector("img[alt], svg[aria-label]");
      if (img) return (img.getAttribute("alt") || img.getAttribute("aria-label") || "").trim();
    }
    if (el.tagName === "INPUT" && ["submit", "button", "reset"].includes(el.type)) return el.value.trim();
    return (el.getAttribute("title") || "").trim();
  };
  const CONTROLS = "button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=tab], [role=checkbox], [role=radio], [role=switch], [role=menuitem], [role=option], [role=combobox], [role=slider], [tabindex]:not([tabindex='-1'])";
  const controls = [...document.querySelectorAll(CONTROLS)].filter(shown);
  window.__a11yControls = controls;
  const ids = new Map();
  for (const el of document.querySelectorAll("[id]")) ids.set(el.id, (ids.get(el.id) || 0) + 1);
  for (const [id, n] of ids) if (n > 1) out.dupId.push(`#${id} ×${n}`);
  for (const img of document.querySelectorAll("img")) if (shown(img) && !img.hasAttribute("alt")) out.imgAlt.push(label(img));
  controls.forEach((el, i) => {
    el.setAttribute("data-a11y-i", String(i));
    const st = getComputedStyle(el);
    el.__a11yBase = [st.outlineStyle, st.outlineWidth, st.outlineColor, st.boxShadow, st.borderColor, st.backgroundColor, st.textDecorationLine].join("|");
    const name = accName(el);
    if (!name) {
      if (el.getAttribute("placeholder")) out.placeholderOnly.push(label(el) + ` placeholder=“${el.getAttribute("placeholder").slice(0, 30)}”`);
      else out.name.push(label(el));
    }
    if (el.disabled) return;
    const r = el.getBoundingClientRect();
    if (el.tagName === "INPUT" && ["checkbox", "radio"].includes(el.type) && el.labels?.length) {
      // A labelled checkbox or radio: the label is part of the target.
      const lr = el.labels[0].getBoundingClientRect();
      if (Math.max(r.width, lr.width) >= 24 && Math.max(r.height, lr.height) >= 24) return;
    }
    const w = Math.round(r.width), h = Math.round(r.height);
    const inline = el.tagName === "A" && st.display === "inline" && (el.parentElement?.textContent || "").trim().length > (el.textContent || "").trim().length + 3;
    if (w < 24 || h < 24) small.push({ el, r, inline, text: `${label(el)} ${w}×${h}` });
    else if (phone && (w < 44 || h < 44) && !inline) out.target44.push(`${label(el)} ${w}×${h}`);
  });
  // WCAG 2.5.8 spacing exception: an undersized target passes when the 24x24 square centred on it meets no other
  // control (a square stands in for the 24px circle). The rest are findings.
  for (const s of small) {
    const cx = s.r.left + s.r.width / 2, cy = s.r.top + s.r.height / 2;
    const own = s.el.labels ? [...s.el.labels] : [];
    const crowded = controls.find((o) => {
      if (o === s.el || o.disabled || own.includes(o) || o.contains(s.el) || s.el.contains(o)) return false;
      const q = o.getBoundingClientRect();
      return q.width > 0 && q.left < cx + 12 && q.right > cx - 12 && q.top < cy + 12 && q.bottom > cy - 12;
    });
    (s.inline ? out.inlineSmall : crowded ? out.target24 : out.target24Spaced).push(s.text + (crowded && !s.inline ? ` (near ${label(crowded)})` : ""));
  }
  // Elements that look clickable but are not exposed as controls.
  for (const el of document.querySelectorAll("div, span, li, td, tr, img, svg")) {
    if (!shown(el) || el.closest(CONTROLS) || el.querySelector(CONTROLS)) continue;
    if (getComputedStyle(el).cursor === "pointer") out.role.push(label(el));
  }
  // Contrast.
  const parse = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]; };
  const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const blend = (fg, bg) => [0, 1, 2].map((i) => fg[i] * fg[3] + bg[i] * (1 - fg[3])).concat(1);
  const bgOf = (el) => {
    const layers = [];
    for (let e = el; e; e = e.parentElement) {
      const st = getComputedStyle(e);
      if (st.backgroundImage && st.backgroundImage !== "none") return null;
      const c = parse(st.backgroundColor);
      if (c && c[3] > 0) { layers.push(c); if (c[3] >= 1) break; }
    }
    let bg = [255, 255, 255, 1];
    for (const c of layers.reverse()) bg = blend(c, bg);
    return bg;
  };
  const seen = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!el || seen.has(el) || !n.textContent.trim() || !shown(el)) continue;
    if (el.closest("script, style, option, [disabled], [aria-disabled=true]")) continue;
    seen.add(el);
    const st = getComputedStyle(el);
    let fg = parse(st.color);
    const bg = bgOf(el);
    if (!fg || !bg) { out.contrastUnknown++; continue; }
    let op = 1;
    for (let e = el; e; e = e.parentElement) op *= Number(getComputedStyle(e).opacity);
    fg = blend([fg[0], fg[1], fg[2], fg[3] * op], bg);
    const L1 = lum(fg), L2 = lum(bg);
    const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
    const px = parseFloat(st.fontSize), bold = Number(st.fontWeight) >= 700;
    out.minContrast = Math.min(out.minContrast, Math.round(ratio * 100) / 100);
    const need = px >= 24 || (bold && px >= 18.66) ? 3 : 4.5;
    if (ratio < need) out.contrast.push(`${label(el)} ${ratio.toFixed(2)}:1 (needs ${need}) ${st.color} on rgb(${bg.slice(0, 3).map(Math.round).join(", ")}) ${px}px`);
  }
  const ratioOf = (a, b) => { const L1 = lum(a), L2 = lum(b); return (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05); };
  // Placeholder text (4.5:1, as text) and the edge of a field against what is around it (1.4.11, 3:1): a field passes
  // when its border or its own fill stands out 3:1 from the background behind it.
  for (const el of controls) {
    if (!["INPUT", "SELECT", "TEXTAREA"].includes(el.tagName) || ["checkbox", "radio", "range", "color", "file"].includes(el.type) || el.disabled) continue;
    const st = getComputedStyle(el);
    const own = bgOf(el), around = el.parentElement ? bgOf(el.parentElement) : null;
    if (!own || !around) continue;
    if (el.getAttribute("placeholder")) {
      const pc = parse(getComputedStyle(el, "::placeholder").color);
      if (pc) { const r = ratioOf(blend(pc, own), own); if (r < 4.5) out.placeholder.push(`${label(el)} ${r.toFixed(2)}:1`); }
    }
    const bc = parse(st.borderTopColor), bw = parseFloat(st.borderTopWidth);
    const edge = Math.max(bc && bw > 0 && st.borderTopStyle !== "none" ? ratioOf(blend(bc, around), around) : 1, ratioOf(own, around));
    if (edge < 3) out.fieldEdge.push(`${label(el)} border ${st.borderTopColor} ${edge.toFixed(2)}:1`);
  }
  // Headings: one h1 per screen, no skipped level.
  const hs = [...document.querySelectorAll("h1,h2,h3,h4,h5,h6")].filter(shown).map((h) => Number(h.tagName[1]));
  if (hs.filter((n) => n === 1).length !== 1) out.headings.push(`h1 count ${hs.filter((n) => n === 1).length}`);
  for (let i = 1; i < hs.length; i++) if (hs[i] > hs[i - 1] + 1) out.headings.push(`h${hs[i - 1]} → h${hs[i]}`);
  if (!document.querySelector("main, [role=main]")) out.headings.push("no main landmark");
  for (const k of Object.keys(out)) if (Array.isArray(out[k])) out[k] = [...new Set(out[k])];
  return { out, controlCount: controls.length };
}

async function keyboardAudit() {
  await page.evaluate(() => { document.activeElement?.blur?.(); window.scrollTo(0, 0); });
  // Start from the top of the document, as a fresh Tab would.
  await page.evaluate(() => { const s = document.createElement("span"); s.tabIndex = -1; s.id = "__a11y_start"; document.body.prepend(s); s.focus(); s.remove(); });
  const visited = new Set();
  const noIndicator = new Set();
  const obscured = new Set();
  const weakRing = new Set();
  const order = [];
  let stuck = 0;
  for (let i = 0; i < TABS; i++) {
    await page.keyboard.press("Tab");
    const r = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return { body: true };
      const st = getComputedStyle(el);
      const now = [st.outlineStyle, st.outlineWidth, st.outlineColor, st.boxShadow, st.borderColor, st.backgroundColor, st.textDecorationLine].join("|");
      const idx = el.getAttribute("data-a11y-i");
      const ring = (st.outlineStyle !== "none" && parseFloat(st.outlineWidth) > 0) || (st.boxShadow && st.boxShadow !== "none");
      const changed = el.__a11yBase !== undefined ? el.__a11yBase !== now : ring;
      const rect = el.getBoundingClientRect();
      const t = (el.getAttribute("aria-label") || el.innerText || el.value || "").replace(/\s+/g, " ").trim().slice(0, 40);
      // Hidden focus (WCAG 2.4.11): after the browser scrolled it into view, is the focused control under something else?
      let hidden = false;
      const fx = Math.min(Math.max(rect.left + rect.width / 2, 0), innerWidth - 1), fy = Math.min(Math.max(rect.top + Math.min(rect.height / 2, 10), 0), innerHeight - 1);
      if (rect.width > 0 && rect.height > 0) {
        const top = document.elementFromPoint(fx, fy);
        hidden = !!top && !el.contains(top) && !top.contains(el) && !(el.labels && [...el.labels].some((l) => l.contains(top)));
      }
      // The ring's colour against the background behind the control (1.4.11, 3:1).
      let ringRatio = null;
      if (st.outlineStyle !== "none" && parseFloat(st.outlineWidth) > 0) {
        const m = st.outlineColor.match(/rgba?\(([^)]+)\)/);
        let bg = [255, 255, 255];
        for (let e = el.parentElement; e; e = e.parentElement) { const b = getComputedStyle(e).backgroundColor.match(/rgba?\(([^)]+)\)/); if (b) { const v = b[1].split(/[ ,/]+/).map(Number); if (v.length < 4 || v[3] >= 1) { bg = v; break; } } }
        if (m) {
          const c = m[1].split(/[ ,/]+/).map(Number);
          const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
          const L = (x) => 0.2126 * f(x[0]) + 0.7152 * f(x[1]) + 0.0722 * f(x[2]);
          ringRatio = (Math.max(L(c), L(bg)) + 0.05) / (Math.min(L(c), L(bg)) + 0.05);
        }
      }
      return { idx, hidden, ringRatio, changed: changed || ring, desc: `${el.tagName.toLowerCase()} “${t}”`, y: Math.round(rect.top + scrollY), pos: el.tabIndex > 0 };
    });
    if (r.body) { if (++stuck > 2) break; continue; }
    const key = r.idx ?? r.desc;
    if (visited.has(key) && order.length > 3 && order[0] === key) break; // wrapped around
    visited.add(key);
    order.push(key);
    if (!r.changed) noIndicator.add(r.desc);
    if (r.hidden) obscured.add(r.desc);
    if (r.ringRatio !== null && r.ringRatio < 3) weakRing.add(`${r.desc} ${r.ringRatio.toFixed(2)}:1`);
  }
  const unreached = await page.evaluate((seen) => (window.__a11yControls || []).filter((el, i) => {
    if (seen.includes(String(i)) || el.disabled || el.tabIndex < 0 || !el.isConnected) return false;
    // A radio group is one Tab stop (arrow keys move inside it): a radio is reached when one of its group was.
    if (el.type === "radio" && el.name) {
      const group = [...document.querySelectorAll(`input[type=radio][name="${CSS.escape(el.name)}"]`)];
      if (group.some((g) => seen.includes(g.getAttribute("data-a11y-i")))) return false;
    }
    if (el.closest("details:not([open])") && el.tagName !== "SUMMARY") return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }).map((el) => `${el.tagName.toLowerCase()} “${(el.getAttribute("aria-label") || el.innerText || el.value || "").replace(/\s+/g, " ").trim().slice(0, 40)}”`), [...visited]);
  const positive = await page.evaluate(() => [...document.querySelectorAll("[tabindex]")].filter((e) => e.tabIndex > 0).map((e) => e.tagName.toLowerCase() + " tabindex=" + e.tabIndex));
  return { tabStops: order.length, noIndicator: [...noIndicator], obscured: [...obscured], focusRing: [...weakRing], unreached: TABS > order.length ? [...new Set(unreached)] : [], positiveTabindex: positive, reachedLimit: order.length >= TABS };
}

const pages = [];
async function audit(pass, view) {
  const s = await page.evaluate(staticAudit, SIZE.name === "phone");
  const k = await keyboardAudit();
  const { lang, theme } = await page.evaluate(() => ({ lang: document.documentElement.lang, theme: document.documentElement.dataset.theme || "standard" }));
  const f = { ...s.out, ...k, lang, theme };
  const counts = { controls: s.controlCount, name: f.name.length, placeholderOnly: f.placeholderOnly.length, role: f.role.length, contrast: f.contrast.length, minContrast: f.minContrast, target24: f.target24.length, target24Spaced: f.target24Spaced.length, inlineSmall: f.inlineSmall.length, target44: f.target44.length, noIndicator: f.noIndicator.length, obscured: f.obscured.length, focusRing: f.focusRing.length, placeholder: f.placeholder.length, fieldEdge: f.fieldEdge.length, headings: f.headings.length, unreached: f.unreached.length, tabStops: f.tabStops, dupId: f.dupId.length };
  pages.push({ pass, view, url: page.url().replace(BASE, "/"), counts, findings: f });
  console.log(`${pass}/${view}: ${JSON.stringify(counts)}`);
}

for (const pass of STARTER ? ["empty", "starter"] : ["empty"]) {
  if (pass === "starter") {
    await page.goto(BASE + "#/home");
    await settle();
    const add = page.getByRole("button", { name: R("home.starter.add") });
    if (await add.count()) { await add.first().click(); await page.getByRole("button", { name: R("home.starter.start") }).first().waitFor({ timeout: 15000 }).catch(() => {}); }
  }
  for (const view of VIEWS) {
    await page.goto(BASE + "#/" + view);
    await page.reload();
    await settle();
    await audit(pass, view);
    // With the starter course: the day 1 item opened from the Listening and Writing lists (Reading's is below).
    if (pass === "starter" && (view === "listening" || view === "writing")) {
      const first = page.locator("main:visible").getByRole("button", { name: /^Jour 1 · / });
      if (await first.count()) { await first.first().click(); await settle(); await audit(pass, view + "→jour-1"); }
    }
  }
  if (pass === "starter") {
    // The page "Start day 1" opens (the first thing a new learner does).
    await page.goto(BASE + "#/home");
    await settle();
    const start = page.getByRole("button", { name: R("home.starter.start") });
    if (await start.count()) { await start.first().click(); await settle(); await audit(pass, "home→start-day-1"); }
  }
}
const file = path.join(OUT, `a11y-${LOCALE}-${SIZE.name}${THEME === "endfield" ? "-endfield" : ""}.json`);
fs.writeFileSync(file, JSON.stringify({ size: SIZE.name, locale: LOCALE, theme: THEME, tabs: TABS, pages, foreignRequests: foreign, consoleErrors }, null, 1));
console.log(`wrote ${file}; foreign requests ${foreign.length}; console errors ${consoleErrors.length}`);
await browser.close();
