// R6-I18N-006: the 简体中文 catalog loaded on demand (public demo builds). The
// on-demand source is mocked with a loader the test resolves or rejects, so each
// moment of the state machine in docs/plans/R6-I18N-CATALOG-ON-DEMAND.md is
// checked: the first switch, switching back while loading, a failed load and its
// explicit retry, a stored choice at startup (never an English flash) and a
// failure there. Each test loads a fresh copy of the i18n module (its catalogs
// live for the page's lifetime, as in the browser). All data is synthetic.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MessageKey } from "./en";

type Catalog = Record<MessageKey, string>;
type Deferred = { resolve: (c: Catalog) => void; reject: (e: unknown) => void };

const loads: Deferred[] = [];
const loader = vi.fn(
  () =>
    new Promise<Catalog>((resolve, reject) => {
      loads.push({ resolve, reject });
    }),
);
vi.mock("./zhCatalog", () => ({ zhCatalog: { ready: null, load: () => loader() } }));

const memory = new Map<string, string>();
beforeAll(() => {
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      get length() {
        return memory.size;
      },
      clear: () => memory.clear(),
      getItem: (k: string) => (memory.has(k) ? memory.get(k)! : null),
      key: (i: number) => [...memory.keys()][i] ?? null,
      removeItem: (k: string) => void memory.delete(k),
      setItem: (k: string, v: string) => void memory.set(k, String(v)),
    },
  });
});

let zhCN: Catalog;
beforeEach(async () => {
  memory.clear();
  loads.length = 0;
  loader.mockClear();
  vi.resetModules();
  zhCN = (await vi.importActual<typeof import("./zh-CN")>("./zh-CN")).zhCN;
});
afterEach(() => cleanup());

// A fresh page: the i18n module is evaluated again (as on a reload).
async function page() {
  const i18n = await import(".");
  function Probe() {
    const { t } = i18n.useI18n();
    return (
      <>
        <h1>{t("demo.title")}</h1>
        <textarea aria-label="draft" defaultValue="" />
        <i18n.LanguageSelect />
      </>
    );
  }
  render(
    <i18n.LocaleProvider>
      <Probe />
    </i18n.LocaleProvider>,
  );
  return i18n;
}
const choose = (value: string) => fireEvent.change(screen.getByRole("combobox"), { target: { value } });
const settle = (fn: () => void) => act(async () => fn());

describe("the Chinese catalog on demand", () => {
  it("starts in English without requesting the Chinese catalog", async () => {
    await page();
    expect(screen.getByRole("heading", { name: "Knowledge Library" })).toBeInTheDocument();
    expect(loader).not.toHaveBeenCalled();
    expect(document.documentElement.lang).toBe("en");
  });

  it("first switch: stays in English and says it is loading, then shows Chinese in place and stores the choice", async () => {
    const i18n = await page();
    fireEvent.change(screen.getByLabelText("draft"), { target: { value: "brouillon" } });
    choose("zh-CN");
    expect(loader).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("heading", { name: "Knowledge Library" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Loading 简体中文…");
    expect(screen.getByRole("combobox")).toHaveValue("zh-CN");
    expect(screen.getByRole("combobox")).toHaveAttribute("aria-busy", "true");
    expect(memory.get(i18n.LOCALE_STORAGE_KEY)).toBeUndefined();
    await settle(() => loads[0].resolve(zhCN));
    expect(screen.getByRole("heading", { name: zhCN["demo.title"] })).toBeInTheDocument();
    expect(screen.getByLabelText("draft")).toHaveValue("brouillon"); // not remounted
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("combobox")).not.toHaveAttribute("aria-busy");
    expect(memory.get(i18n.LOCALE_STORAGE_KEY)).toBe("zh-CN");
    expect(document.documentElement.lang).toBe("zh-CN");
    // Back and forth afterwards is immediate, with no further request.
    choose("en");
    expect(screen.getByRole("heading", { name: "Knowledge Library" })).toBeInTheDocument();
    choose("zh-CN");
    expect(screen.getByRole("heading", { name: zhCN["demo.title"] })).toBeInTheDocument();
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("switching back to English while loading wins; the late catalog is kept but not applied", async () => {
    const i18n = await page();
    choose("zh-CN");
    choose("en");
    expect(screen.getByRole("combobox")).toHaveValue("en");
    expect(screen.queryByRole("status")).toBeNull();
    await settle(() => loads[0].resolve(zhCN));
    expect(screen.getByRole("heading", { name: "Knowledge Library" })).toBeInTheDocument();
    expect(memory.get(i18n.LOCALE_STORAGE_KEY)).toBe("en");
    choose("zh-CN"); // now in memory: immediate
    expect(screen.getByRole("heading", { name: zhCN["demo.title"] })).toBeInTheDocument();
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("a failed load keeps English and says so; only choosing again retries", async () => {
    const i18n = await page();
    choose("zh-CN");
    await settle(() => loads[0].reject(new TypeError("Failed to fetch dynamically imported module")));
    expect(screen.getByRole("heading", { name: "Knowledge Library" })).toBeInTheDocument();
    expect(screen.getByRole("combobox")).toHaveValue("en");
    expect(screen.getByRole("alert")).toHaveTextContent("简体中文 could not be loaded. Check the connection, then choose it again.");
    expect(memory.get(i18n.LOCALE_STORAGE_KEY)).toBeUndefined();
    expect(loader).toHaveBeenCalledTimes(1); // no automatic retry
    choose("zh-CN");
    expect(loader).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
    await settle(() => loads[1].resolve(zhCN));
    expect(screen.getByRole("heading", { name: zhCN["demo.title"] })).toBeInTheDocument();
    expect(memory.get(i18n.LOCALE_STORAGE_KEY)).toBe("zh-CN");
  });

  it("a stored Chinese choice requests the catalog before the first render and shows the loading status, never English", async () => {
    memory.set("flh.ui-locale.v1", "zh-CN");
    await page();
    expect(loader).toHaveBeenCalledTimes(1); // once: the module's early request is shared by the provider
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Loading French Learning Hub… · 正在加载…");
    await settle(() => loads[0].resolve(zhCN));
    expect(screen.getByRole("heading", { name: zhCN["demo.title"] })).toBeInTheDocument();
    expect(screen.getByRole("combobox")).toHaveValue("zh-CN");
    expect(document.documentElement.lang).toBe("zh-CN");
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("a stored Chinese choice that cannot load falls back to English, says so, and keeps the stored choice for the next visit", async () => {
    memory.set("flh.ui-locale.v1", "zh-CN");
    await page();
    await settle(() => loads[0].reject(new TypeError("offline")));
    expect(screen.getByRole("heading", { name: "Knowledge Library" })).toBeInTheDocument();
    expect(screen.getByRole("combobox")).toHaveValue("en");
    expect(screen.getByRole("alert")).toHaveTextContent("简体中文 could not be loaded.");
    expect(memory.get("flh.ui-locale.v1")).toBe("zh-CN");
    expect(document.documentElement.lang).toBe("en");
  });

  it("an invalid stored value is English and requests nothing", async () => {
    memory.set("flh.ui-locale.v1", "zh");
    await page();
    expect(screen.getByRole("heading", { name: "Knowledge Library" })).toBeInTheDocument();
    expect(loader).not.toHaveBeenCalled();
  });
});

describe("the bundled source (workbench)", () => {
  it("has the Chinese catalog before the first render", async () => {
    const real = await vi.importActual<typeof import("./zhCatalog")>("./zhCatalog");
    expect(real.zhCatalog.ready).toBe(zhCN);
    await expect(real.zhCatalog.load()).resolves.toBe(zhCN);
  });
});
