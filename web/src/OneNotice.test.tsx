import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { lazy } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { noteAccess, noteConnection } from "./api/access";
import { noteNewer, useNewerVersion } from "./freshness";
import { LocaleProvider } from "./i18n";
import { LazySection } from "./LazySection";
import { PageNotice } from "./pageNotice";
import { RETURN_KEY } from "./signedOut";
import type { View } from "./workbenchViews";

// One notice at a time (OBA-001): no connection, then signed out (with or
// without a newer version), then a newer version, then "this page did not
// load". A lower one appears only once the higher ones are gone. The page's
// access, connection and "newer" state live for the whole test file (module
// state), so each test sets all three.

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.head.querySelectorAll("script[data-test-entry]").forEach((n) => n.remove());
});

function setState({ online = true, access = "ok" as "ok" | "ended" }) {
  act(() => {
    noteConnection(online ? "ok" : "lost");
    if (access === "ok") noteAccess(200, "GET");
    else {
      noteAccess(200, "GET"); // the page was in use
      noteAccess(401, "GET");
    }
  });
}

const notice = (newer: boolean, view: View = "reading", locale: "en" | "zh-CN" = "en") => {
  window.localStorage.setItem("flh.ui-locale.v1", locale);
  return render(
    <LocaleProvider>
      <PageNotice newer={newer} view={view} />
    </LocaleProvider>,
  );
};

const boxes = (root: HTMLElement) => root.querySelectorAll(".banner");

describe("PageNotice: one box, by priority", () => {
  it("signed out after an upgrade: one box, one link that signs in in this tab and returns to this page", () => {
    setState({ access: "ended" });
    window.history.replaceState(null, "", "/#/reading");
    const { container } = notice(true);
    expect(boxes(container)).toHaveLength(1);
    const box = boxes(container)[0] as HTMLElement;
    expect(box).toHaveTextContent("FLH has been updated and your sign-in has ended");
    // Reading keeps typed answers, not the Add a passage form (Reading.tsx AddPassageForm).
    expect(box).toHaveTextContent("Your draft and typed answers are kept; text in a form you have not saved yet, such as a new task or passage, is lost");
    expect(box).not.toHaveTextContent("What you typed on this page is kept");
    const links = within(box).getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(within(box).queryAllByRole("button")).toHaveLength(0);
    const link = links[0];
    expect(link).toHaveTextContent("Sign in again");
    expect(link).toHaveAttribute("href", "/api/auth/login");
    expect(link).not.toHaveAttribute("target");
    fireEvent.click(link);
    expect(JSON.parse(window.localStorage.getItem(RETURN_KEY) ?? "{}").hash).toBe("#/reading");
    expect(container).not.toHaveTextContent("Reload");
  });

  it("the same box in Chinese", () => {
    setState({ access: "ended" });
    const { container } = notice(true, "reading", "zh-CN");
    expect(boxes(container)).toHaveLength(1);
    expect(boxes(container)[0]).toHaveTextContent("FLH 已经更新");
    expect(within(boxes(container)[0] as HTMLElement).getByRole("link")).toHaveTextContent("重新登录");
    window.localStorage.removeItem("flh.ui-locale.v1");
  });

  it("no connection comes first, even when signed out and a newer version is known", () => {
    setState({ online: false, access: "ended" });
    const { container } = notice(true);
    expect(boxes(container)).toHaveLength(1);
    expect(boxes(container)[0]).toHaveTextContent("No connection");
  });

  it("signed out without a newer version: the signed-out box only", () => {
    setState({ access: "ended" });
    const { container } = notice(false);
    expect(boxes(container)).toHaveLength(1);
    expect(boxes(container)[0]).toHaveTextContent("You are signed out");
  });

  it("a newer version alone: one box with Reload", () => {
    setState({});
    const { container } = notice(true, "writing");
    expect(boxes(container)).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
  });

  it("nothing to say: no box", () => {
    setState({});
    const { container } = notice(false);
    expect(boxes(container)).toHaveLength(0);
  });
});

describe("the reload wording says what a reload really loses (OBA-002)", () => {
  const text = (view: View, locale: "en" | "zh-CN" = "en") => {
    setState({});
    const { container } = notice(true, view, locale);
    const t = container.textContent ?? "";
    cleanup();
    return t;
  };
  it("no longer says drafts are discarded", () => {
    for (const view of ["home", "writing", "reading", "speaking", "records"] as View[]) {
      expect(text(view)).not.toContain("unsaved drafts and recorded audio");
      expect(text(view)).not.toContain("Reloading discards");
    }
  });
  // Writing keeps the editor and Reading the typed answers (keptText.ts), but
  // the new-task form (Writing.tsx) and the Add a passage form (Reading.tsx)
  // are plain state: a reload loses them, so the notice must not say nothing.
  it("Writing and Reading: the draft and answers come back, an unsaved form does not", () => {
    for (const view of ["writing", "reading"] as View[]) {
      expect(text(view)).toContain("A newer version of FLH is on the server. Reload to use it.");
      expect(text(view)).toContain("Your draft and typed answers come back after a reload; text in a form you have not saved yet, such as a new task or passage, is lost.");
      expect(text(view)).not.toMatch(/recording/);
    }
    expect(text("reading", "zh-CN")).toContain("还没保存的表单里的文字");
    window.localStorage.removeItem("flh.ui-locale.v1");
  });
  it("Speaking: only an unsaved recording is lost", () => {
    expect(text("speaking")).toContain("Reloading keeps your typed text but loses a recording you have not saved.");
    expect(text("speaking", "zh-CN")).toContain("没保存的录音");
    window.localStorage.removeItem("flh.ui-locale.v1");
  });
  it("pages with fields that are not kept say so; pages without them say nothing", () => {
    expect(text("records")).toContain("Text you typed on this page and have not saved is lost when you reload");
    expect(text("home")).not.toMatch(/lost|recording/);
  });
});

describe("'This page did not load' waits for the higher notices", () => {
  const FailingLazy = () => {
    const L = lazy(() => Promise.reject(new Error("file gone")));
    return (
      <LocaleProvider>
        <LazySection>
          <L />
        </LazySection>
      </LocaleProvider>
    );
  };
  it("shows nothing in the section while signed out, offline or a newer version is known", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
    setState({ access: "ended" });
    const { container } = render(<FailingLazy />);
    await act(async () => undefined);
    await act(async () => undefined);
    expect(container.querySelectorAll(".banner")).toHaveLength(0);
    setState({ online: false });
    expect(container.querySelectorAll(".banner")).toHaveLength(0);
    setState({});
    expect(container.querySelectorAll(".banner")).toHaveLength(1);
    act(() => noteNewer());
    expect(container.querySelectorAll(".banner")).toHaveLength(0);
  });
});

describe("a session that ends asks once whether FLH was updated (an upgrade is a restart)", () => {
  it("checks GET / when the session ends", async () => {
    const s = document.createElement("script");
    s.type = "module";
    s.setAttribute("src", "/assets/index-old00000.js");
    s.dataset.testEntry = "1";
    document.head.appendChild(s);
    const f = vi.fn(async () => new Response(`<script type="module" crossorigin src="/assets/index-new00000.js"></script>`, { status: 200 })) as unknown as typeof fetch;
    let seen = false;
    function Probe() {
      seen = useNewerVersion(f);
      return null;
    }
    setState({});
    render(<Probe />);
    expect(f).not.toHaveBeenCalled();
    await act(async () => {
      noteAccess(401, "GET");
    });
    expect(f).toHaveBeenCalledTimes(1);
    expect(seen).toBe(true);
  });
});

describe("the workbench shows one box, kept in view (OBA-001, OBA-004)", () => {
  it("never-signed-in page that learns of a newer version still shows a single box", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "authentication required" }), { status: 401, headers: { "Content-Type": "application/json" } })));
    const { container } = render(<App />);
    await act(async () => undefined);
    act(() => noteNewer());
    const region = container.querySelector(".page-notice");
    expect(region).not.toBeNull();
    expect(region!.querySelectorAll(".banner")).toHaveLength(1);
    expect(container.querySelectorAll(".version-notice")).toHaveLength(0);
  });

  it("the notice area sticks to the top of the screen", () => {
    const css = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
    const start = css.indexOf(".page-notice {");
    expect(start, "missing .page-notice rule").toBeGreaterThanOrEqual(0);
    const body = css.slice(start, css.indexOf("}", start));
    expect(body).toMatch(/position:\s*sticky/);
    expect(body).toMatch(/top:\s*0/);
    expect(body).toMatch(/z-index:\s*\d+/);
  });
});
