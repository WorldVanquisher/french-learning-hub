#!/usr/bin/env python3
"""Measure the public demo's cold start for several packaged builds (R6-DEM-011/012/014).

    CHROME=/path/to/chromium python3 -I -B scripts/validation/demo_perf/run.py OUT_DIR \\
        --node-modules DIR_WITH_PLAYWRIGHT_CORE [--runs 5] [--port 18995] LABEL=PACKAGE_DIR ...

Each PACKAGE_DIR is a public-demo package (scripts/demo/flh076/package.sh output). For each one,
in the order given:
  1. its own server (bin/linux-<arch>/flh-server -public-demo-artifact artifact -web-dir web, with
     -public-demo-allow-mechanical for a BLOCKED package) starts on 127.0.0.1:PORT with an empty
     environment and every provider disabled;
  2. measure.mjs (next to this file) loads it RUNS times, each in a new browser, with CPU x4 and
     DevTools' Slow 4G preset, and reports medians;
  3. the server is stopped (only the process this script started).
Sizes are computed from the package files: the entry script named in web/index.html, raw and
gzip -9 (Python gzip, mtime 0), and every web/assets/*.js.

Writes OUT_DIR/<label>.json (measure.mjs output), OUT_DIR/results.json and OUT_DIR/results.md.
OUT_DIR must be new or empty. Loopback only; nothing is installed or uploaded; no Git.
Exit 0 when every build was measured, 1 otherwise, 2 on a usage problem.
"""
import argparse, gzip, json, os, platform, re, shutil, signal, subprocess, sys, tempfile, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))


def sizes(pkg):
    web = os.path.join(pkg, "web")
    index = open(os.path.join(web, "index.html"), encoding="utf-8").read()
    m = re.search(r'<script\b[^>]*\btype="module"[^>]*\bsrc="/?(assets/[^"]+\.js)"', index)
    if not m:
        raise SystemExit(f"{pkg}: no module entry script in web/index.html")
    entry = open(os.path.join(web, m.group(1)), "rb").read()
    js = [f for f in os.listdir(os.path.join(web, "assets")) if f.endswith(".js")]
    total = sum(os.path.getsize(os.path.join(web, "assets", f)) for f in js)
    total_gz = sum(len(gzip.compress(open(os.path.join(web, "assets", f), "rb").read(), 9, mtime=0)) for f in js)
    return {"entry": m.group(1), "entry_raw": len(entry), "entry_gzip9": len(gzip.compress(entry, 9, mtime=0)),
            "js_files": len(js), "js_raw_total": total, "js_gzip9_total": total_gz}


def wait_ready(port, proc, seconds=30):
    end = time.time() + seconds
    while time.time() < end:
        if proc.poll() is not None:
            return False
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/healthz", timeout=1) as r:
                if r.status == 200:
                    return True
        except OSError:
            time.sleep(0.2)
    return False


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("builds", nargs="+")
    ap.add_argument("--node-modules", required=True)
    ap.add_argument("--runs", type=int, default=5)
    ap.add_argument("--port", type=int, default=18995)
    a = ap.parse_args()
    if not os.environ.get("CHROME"):
        print("refused: set CHROME=/path/to/chromium", file=sys.stderr)
        return 2
    if not os.path.isdir(os.path.join(a.node_modules, "playwright-core")):
        print("refused: --node-modules has no playwright-core", file=sys.stderr)
        return 2
    out = os.path.abspath(a.out)
    if os.path.exists(out) and os.listdir(out):
        print("refused: OUT_DIR must be new or empty", file=sys.stderr)
        return 2
    os.makedirs(out, exist_ok=True)
    arch = {"x86_64": "amd64", "amd64": "amd64", "aarch64": "arm64", "arm64": "arm64"}.get(platform.machine().lower())
    tools = tempfile.mkdtemp(prefix="demo-perf-")
    shutil.copy(os.path.join(HERE, "measure.mjs"), tools)
    os.symlink(os.path.abspath(a.node_modules), os.path.join(tools, "node_modules"))
    results, failed = [], 0
    try:
        for spec in a.builds:
            label, _, pkg = spec.partition("=")
            pkg = os.path.abspath(pkg)
            release = json.load(open(os.path.join(pkg, "RELEASE.json")))
            row = {"label": label, "package": os.path.basename(pkg), "release_status": release.get("release_status"),
                   "artifact_version": release.get("artifact", {}).get("version"), **sizes(pkg)}
            args = [os.path.join(pkg, "bin", f"linux-{arch}", "flh-server"), "-public-demo-artifact", os.path.join(pkg, "artifact"),
                    "-web-dir", os.path.join(pkg, "web")]
            if release.get("release_status") == "BLOCKED":
                args.append("-public-demo-allow-mechanical")
            env = {"PATH": "/usr/bin:/bin", "HOME": tools, "LISTEN_HOST": "127.0.0.1", "PORT": str(a.port), "AI_PROVIDER": "rule-based",
                   "EXTRACTOR_PROVIDER": "disabled", "EMBEDDING_PROVIDER": "disabled", "SEMANTIC_SEARCH": "disabled", "HTTP_ALLOWED_HOSTS": ""}
            log = open(os.path.join(out, f"{label}.server.log"), "w")
            proc = subprocess.Popen(args, env=env, cwd=tools, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
            try:
                if not wait_ready(a.port, proc):
                    row["error"] = "server did not become ready"
                    failed = 1
                else:
                    r = subprocess.run(["node", os.path.join(tools, "measure.mjs"), f"http://127.0.0.1:{a.port}/", os.path.join(out, f"{label}.json"), str(a.runs)],
                                       cwd=tools, capture_output=True, text=True, timeout=1800)
                    open(os.path.join(out, f"{label}.measure.log"), "w").write(r.stdout + r.stderr)
                    if r.returncode:
                        row["error"] = f"measure.mjs exit {r.returncode}"
                        failed = 1
                    else:
                        m = json.load(open(os.path.join(out, f"{label}.json")))
                        row["median"], row["browser"], row["conditions"] = m["median"], m["browser"], m["conditions"]
                        row["entry_content_encoding"] = sorted({x["entry_js"].get("content_encoding") for x in m["runs"] if x.get("entry_js")})
            finally:
                proc.send_signal(signal.SIGTERM)
                try:
                    proc.wait(10)
                except subprocess.TimeoutExpired:
                    proc.kill()
                log.close()
            results.append(row)
            print(json.dumps({k: row.get(k) for k in ("label", "entry_raw", "entry_gzip9", "median", "error")}))
    finally:
        shutil.rmtree(tools, ignore_errors=True)
    json.dump({"schema": "flh_demo_perf_results_v1", "runs_per_build": a.runs, "builds": results}, open(os.path.join(out, "results.json"), "w"), indent=1)
    f = lambda v: "n/a" if v is None else f"{v:,.0f}"
    lines = ["| build | entry JS raw (B) | entry JS gzip -9 (B) | served encoding | all JS raw / gzip (B) | FCP | LCP | ready | TTI (lab) | entry JS download | entry JS done |",
             "|---|---|---|---|---|---|---|---|---|---|---|"]
    for r in results:
        md = r.get("median") or {}
        lines.append(f"| {r['label']} | {f(r['entry_raw'])} | {f(r['entry_gzip9'])} | {','.join(map(str, r.get('entry_content_encoding') or ['n/a']))} | "
                     f"{f(r['js_raw_total'])} / {f(r['js_gzip9_total'])} | {f(md.get('fcp'))} | {f(md.get('lcp'))} | {f(md.get('ready'))} | {f(md.get('tti'))} | "
                     f"{f(md.get('entry_download'))} | {f(md.get('entry_response_end'))} |")
    lines.append("")
    lines.append(f"Times are medians of {a.runs} cold runs, in milliseconds from navigation start (CPU x4, DevTools Slow 4G, 390x844 mobile).")
    open(os.path.join(out, "results.md"), "w").write("\n".join(lines) + "\n")
    print("\n".join(lines))
    return failed


if __name__ == "__main__":
    sys.exit(main())
