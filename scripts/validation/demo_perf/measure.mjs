// Cold-start lab measurement of one served public demo (R6-DEM-011).
//
//   CHROME=/path/to/chromium node measure.mjs URL OUT_JSON [RUNS]
//
// Each run launches a NEW browser (no HTTP cache, no code cache), opens URL in
// a phone-sized page and, through the DevTools protocol, applies:
//   - CPU throttling x4 (Emulation.setCPUThrottlingRate rate 4);
//   - DevTools' "Slow 4G" network preset: 562.5 ms latency, 180,000 B/s down,
//     84,375 B/s up (1.6 Mbps x 0.9 / 750 kbps x 0.9, latency 150 ms x 3.75).
// Recorded per run (milliseconds from navigation start unless noted):
//   fcp            first-contentful-paint;
//   lcp            the last largest-contentful-paint entry before the page is ready;
//   ready          the search box (#library-query) is in the page and enabled: the
//                  first moment a visitor can use the demo;
//   tti            lab approximation: the end of the last long task (> 50 ms) that
//                  starts before a 5 s window with no long task after `ready`
//                  (bounded at 45 s), never earlier than `ready`;
//   entry_js       the module script named in index.html: start, responseEnd,
//                  download (responseEnd - responseStart), duration, encoded and
//                  decoded bytes, content-encoding;
//   js_encoded     sum of encoded bytes of every script resource.
// Writes OUT_JSON with every run and the medians. Needs playwright-core next to
// this file (node_modules) and CHROME. Never downloads a browser.
import { chromium } from "playwright-core";
import { writeFileSync } from "node:fs";

const [url, out, runsArg] = process.argv.slice(2);
if (!url || !out || !process.env.CHROME) {
  console.error("usage: CHROME=/path/to/chromium node measure.mjs URL OUT_JSON [RUNS]");
  process.exit(2);
}
const RUNS = Number(runsArg ?? 5);
const SLOW_4G = { offline: false, latency: 562.5, downloadThroughput: 180000, uploadThroughput: 84375 };
const CPU_RATE = 4;
const QUIET_MS = 5000;
const CAP_MS = 45000;

const OBSERVE = () => {
  window.__perf = { lcp: [], longtasks: [], ready: null };
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) window.__perf.lcp.push({ t: e.startTime, size: e.size, tag: e.element ? e.element.tagName : null });
  }).observe({ type: "largest-contentful-paint", buffered: true });
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) window.__perf.longtasks.push({ start: e.startTime, end: e.startTime + e.duration });
  }).observe({ type: "longtask", buffered: true });
  const poll = () => {
    const q = document.querySelector("#library-query");
    if (q && !q.disabled && q.getBoundingClientRect().height > 0) {
      window.__perf.ready = performance.now();
      return;
    }
    requestAnimationFrame(poll);
  };
  requestAnimationFrame(poll);
};

const median = (xs) => {
  const v = xs.filter((x) => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};

async function once(i) {
  const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: "en-US" });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    await cdp.send("Network.emulateNetworkConditions", SLOW_4G);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_RATE });
    const encodings = {};
    page.on("response", (r) => {
      encodings[new URL(r.url()).pathname] = r.headers()["content-encoding"] ?? "identity";
    });
    await page.addInitScript(OBSERVE);
    await page.goto(url, { waitUntil: "load", timeout: 120000 });
    await page.waitForFunction(() => window.__perf && window.__perf.ready !== null, null, { timeout: 120000, polling: 50 });
    // Wait for a quiet window after ready (or the cap) to settle TTI.
    await page.waitForFunction(
      ({ quiet, cap }) => {
        const p = window.__perf;
        const now = performance.now();
        const last = p.longtasks.reduce((m, t) => Math.max(m, t.end), p.ready);
        return now - Math.max(last, p.ready) >= quiet || now >= cap;
      },
      { quiet: QUIET_MS, cap: CAP_MS },
      { timeout: CAP_MS + 30000, polling: 200 },
    );
    const r = await page.evaluate(() => {
      const p = window.__perf;
      const fcp = performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? null;
      const lcpBefore = p.lcp.filter((e) => e.t <= p.ready + 1);
      const lcp = (lcpBefore.length ? lcpBefore : p.lcp).slice(-1)[0] ?? null;
      const entrySrc = document.querySelector('script[type="module"][src]')?.getAttribute("src") ?? null;
      const res = performance.getEntriesByType("resource");
      const entry = entrySrc ? res.find((e) => new URL(e.name).pathname === new URL(entrySrc, location.href).pathname) : null;
      const scripts = res.filter((e) => e.initiatorType === "script" || /\.js(\?|$)/.test(e.name));
      const lastLong = p.longtasks.filter((t) => t.start >= 0).reduce((m, t) => Math.max(m, t.end), 0);
      return {
        fcp,
        lcp: lcp ? lcp.t : null,
        lcp_element: lcp ? lcp.tag : null,
        ready: p.ready,
        tti: Math.max(p.ready, lastLong),
        long_tasks: p.longtasks.length,
        entry_src: entrySrc,
        entry_js: entry
          ? { start: entry.startTime, response_start: entry.responseStart, response_end: entry.responseEnd, download: entry.responseEnd - entry.responseStart, duration: entry.duration, encoded: entry.encodedBodySize, decoded: entry.decodedBodySize }
          : null,
        js_encoded: scripts.reduce((s, e) => s + (e.encodedBodySize || 0), 0),
        js_files: scripts.length,
      };
    });
    if (r.entry_js && r.entry_src) r.entry_js.content_encoding = encodings[new URL(r.entry_src, url).pathname] ?? null;
    console.log(`run ${i}: fcp ${r.fcp?.toFixed(0)} lcp ${r.lcp?.toFixed(0)} ready ${r.ready?.toFixed(0)} tti ${r.tti?.toFixed(0)} entry download ${r.entry_js?.download?.toFixed(0)} ms (${r.entry_js?.encoded} B ${r.entry_js?.content_encoding})`);
    return r;
  } finally {
    await browser.close();
  }
}

const runs = [];
for (let i = 1; i <= RUNS; i++) runs.push(await once(i));
const pick = (f) => median(runs.map(f));
const result = {
  schema: "flh_demo_perf_v1",
  url,
  conditions: { cpu_throttling: CPU_RATE, network: { preset: "DevTools Slow 4G", ...SLOW_4G }, viewport: "390x844 @2x mobile", cache: "cold (new browser per run, cache disabled)" },
  browser: (await (async () => { const b = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox"] }); const v = b.version(); await b.close(); return v; })()),
  runs,
  median: {
    fcp: pick((r) => r.fcp),
    lcp: pick((r) => r.lcp),
    ready: pick((r) => r.ready),
    tti: pick((r) => r.tti),
    entry_download: pick((r) => r.entry_js?.download),
    entry_response_end: pick((r) => r.entry_js?.response_end),
    entry_encoded: pick((r) => r.entry_js?.encoded),
    entry_decoded: pick((r) => r.entry_js?.decoded),
    js_encoded: pick((r) => r.js_encoded),
  },
};
writeFileSync(out, JSON.stringify(result, null, 1) + "\n");
console.log(`median: ${JSON.stringify(result.median)}`);
