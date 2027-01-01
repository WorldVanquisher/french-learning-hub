/// <reference types="vitest/config" />
import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DEMO_MESSAGE_NAMESPACES, inlineCatalogEntry } from "./src/demo/catalogScope";

// The Go backend is the source of data. In development the frontend talks to it
// through a "/api" prefix that Vite proxies to the backend, so the browser makes
// same-origin requests and there is no CORS to weaken on the backend. The backend
// itself is never modified for the frontend's convenience: the proxy strips the
// "/api" prefix before forwarding, so the Go routes stay exactly as they are.
//
// Override the backend location with FRENCH_HUB_URL when it is not on :8080.
const backend = process.env.FRENCH_HUB_URL ?? "http://localhost:8080";

// Explicit build configuration for a release or staging candidate (all optional):
//   VITE_FLH_API_BASE  the API prefix the page calls, default "/api". It must be a
//                      same-origin path: the backend allows no cross-origin calls.
//   VITE_FLH_BUILD_ID  the candidate's identity (for example a tree digest),
//                      written into index.html as <meta name="flh-build">.
// Either one, when invalid, stops the build instead of producing a page that
// calls the wrong place or names the wrong candidate.
const apiBase = process.env.VITE_FLH_API_BASE ?? "/api";
if (!/^\/[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*$/.test(apiBase)) {
  throw new Error(`VITE_FLH_API_BASE must be a same-origin path such as /api, got ${JSON.stringify(apiBase)}`);
}
const buildId = process.env.VITE_FLH_BUILD_ID ?? "";
if (buildId !== "" && !/^[A-Za-z0-9._:+-]{1,80}$/.test(buildId)) {
  throw new Error(`VITE_FLH_BUILD_ID must be 1-80 characters of [A-Za-z0-9._:+-], got ${JSON.stringify(buildId)}`);
}

// Public demo builds only (VITE_FLH_PUBLIC_DEMO=1, as the app itself reads it).
// The workbench build is unchanged.
//  - main.tsx's import of the private workbench (./App) resolves to an empty
//    component, so no workbench code or lazily loaded workbench file is built
//    into, or served from, the public package. main.tsx renders PublicDemoApp
//    in these builds, so the stub never renders.
//  - The message catalogs keep only the namespaces the demo's code references
//    (src/demo/catalogScope.ts; its test walks the same graph without ./App).
//  - The 简体中文 catalog is loaded on demand: src/i18n/index.tsx's ./zhCatalog
//    resolves to ./zhCatalog.onDemand.ts, so zh-CN is its own chunk
//    (docs/plans/R6-I18N-CATALOG-ON-DEMAND.md).
const NO_WORKBENCH = "\0flh-demo-no-workbench";
function demoScope(): Plugin {
  return {
    name: "flh-demo-scope",
    enforce: "pre",
    resolveId(source, importer) {
      if (source === "./App" && importer && /[\\/]src[\\/]main\.tsx$/.test(importer)) return NO_WORKBENCH;
      // The 简体中文 catalog is a chunk requested on first need, not part of the
      // entry script (R6-I18N-006; English is the default on first use).
      if (source === "./zhCatalog" && importer && /[\\/]src[\\/]i18n[\\/]index\.tsx$/.test(importer)) return join(dirname(importer), "zhCatalog.onDemand.ts");
      return null;
    },
    load(id) {
      return id === NO_WORKBENCH ? "export default function App() { return null; }\n" : null;
    },
    transform(code, id) {
      const m = /[\\/]src[\\/]i18n[\\/](en|zh-CN)\.ts$/.exec(id);
      if (!m) return null;
      // The entries gather one module per namespace (R6-WB-032): keep the demo's
      // namespaces, written into the one object (no module per namespace).
      const read = (ns: string) => readFileSync(join(dirname(id), m[1], `${ns}.ts`), "utf8");
      return { code: inlineCatalogEntry(code, DEMO_MESSAGE_NAMESPACES, read).code, map: null };
    },
  };
}

// Workbench builds only (the mirror of demoScope): main.tsx's import of the
// public demo (./PublicDemoApp) resolves to an empty component. main.tsx never
// renders it in these builds, but the import alone kept the demo's code and the
// whole Knowledge Library in the entry script a phone downloads first, and the
// demo's stylesheet, whose every rule is scoped to .demo-app, which only the
// demo renders. Applied to `vite build` only: tests import the real module.
const NO_PUBLIC_DEMO = "\0flh-workbench-no-public-demo";
function workbenchScope(): Plugin {
  return {
    name: "flh-workbench-scope",
    apply: "build",
    enforce: "pre",
    resolveId(source, importer) {
      if (source === "./PublicDemoApp" && importer && /[\\/]src[\\/]main\.tsx$/.test(importer)) return NO_PUBLIC_DEMO;
      return null;
    },
    load(id) {
      return id === NO_PUBLIC_DEMO ? "export default function PublicDemoApp() { return null; }\n" : null;
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    ...(loadEnv(mode, process.cwd(), "VITE_").VITE_FLH_PUBLIC_DEMO === "1" ? [demoScope()] : [workbenchScope()]),
    {
      name: "flh-build-identity",
      transformIndexHtml: () => [
        { tag: "meta", attrs: { name: "flh-api-base", content: apiBase }, injectTo: "head" },
        ...(buildId ? [{ tag: "meta", attrs: { name: "flh-build", content: buildId }, injectTo: "head" as const }] : []),
      ],
    },
  ],
  server: {
    proxy: {
      "/api": {
        target: backend,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ""),
      },
    },
  },
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    css: false,
    // A test that normally takes about a second can take several on a busy
    // machine, past vitest's 5 s default; the limit only has to catch a hang.
    // Lookups have their own limit (asyncUtilTimeout in src/test/setup.ts).
    testTimeout: 15_000,
    // Test-only. Node 26 enables an experimental built-in localStorage that,
    // without --localstorage-file, is undefined and hides jsdom's, so every test
    // touching storage fails. The test workers turn it off; Node versions without
    // the flag are left alone, and the built app never runs under Node.
    ...(process.allowedNodeEnvironmentFlags.has("--no-experimental-webstorage")
      ? { poolOptions: { forks: { execArgv: ["--no-experimental-webstorage"] } } }
      : {}),
  },
}));
