import { StrictMode } from "react";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import PublicDemoApp from "../PublicDemoApp";
import { en } from "../i18n/en";
import { zhCN } from "../i18n/zh-CN";
import { demoServer } from "./demoTestServer";

// R6-DEM-025: the demo's wording and its "Fixture replay" labelling stay in
// step. Two journey steps show what the private workbench would do with a
// learner's records (docs/PUBLIC_DEMO.md, R5): step 2 replays a correction
// (journeyFixtures.ts), step 5 frames the comparison question as a replay of a
// Mistake Notebook retry. Anything shown from a fixture must carry the tag, in
// both languages, and the operator guide must quote the tag the page shows.

const demoDir = resolve(process.cwd(), "src/demo");
const sources = readdirSync(demoDir)
  .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
  .map((f) => ({ file: f, text: readFileSync(resolve(demoDir, f), "utf8") }));
const catalogs = [
  ["en", en],
  ["zh-CN", zhCN],
] as const;

describe("fixture replays are labelled (R6-DEM-025)", () => {
  it("uses the journey fixtures only where a replay section carries the tag", () => {
    const users = sources.filter((s) => /from "\.\/journeyFixtures"/.test(s.text)).map((s) => s.file);
    expect(users).toEqual(["AnalysisScreen.tsx"]);
    for (const s of sources) {
      const sections = (s.text.match(/data-fixture-replay=/g) ?? []).length;
      const tags = (s.text.match(/t\("demo\.replay\.tag"\)/g) ?? []).length;
      expect(tags, `${s.file}: one tag per fixture-replay section`).toBe(sections);
    }
    expect(sources.some((s) => /data-fixture-replay=/.test(s.text))).toBe(true);
  });

  it("names the replay in both languages wherever the tour presents one (steps 2 and 5)", () => {
    for (const [locale, c] of catalogs) {
      const tag = c["demo.replay.tag"];
      expect(tag.trim().length, locale).toBeGreaterThan(0);
      for (const key of ["demo.tour.hint.2", "demo.tour.hint.5"] as const)
        expect(c[key].toLowerCase(), `${locale} ${key}`).toContain(tag.toLowerCase());
    }
    expect(en["demo.replay.tag"]).not.toBe(zhCN["demo.replay.tag"]);
    // The correction replay says it is not from the server and not stored.
    expect(en["demo.analysis.replayHint"]).toMatch(/^Not from this server and not stored\./);
    expect(zhCN["demo.analysis.replayHint"]).toMatch(/^并非来自本服务器，也不会保存。/);
  });

  it("is quoted exactly by the operator guide", () => {
    const guide = readFileSync(resolve(process.cwd(), "../docs/PUBLIC_DEMO.md"), "utf8");
    const r5 = guide.slice(guide.indexOf("## The first-visit journey and the feature gallery (R5"));
    expect(r5).toContain(`tagged "${en["demo.replay.tag"]}"`);
    expect(r5).toMatch(/\*\*Step 2:\*\*/);
    expect(r5).toMatch(/\*\*Step 5:\*\* the step's hint says it is a fixture replay/);
  });

  it("shows the Chinese tag on the Chinese analysis screen", async () => {
    demoServer();
    window.localStorage.setItem("flh.ui-locale.v1", "zh-CN");
    try {
      window.history.pushState(null, "", "/#analysis=en-train-de");
      render(
        <StrictMode>
          <PublicDemoApp />
        </StrictMode>,
      );
      const replay = await screen.findByRole("region", { name: zhCN["demo.analysis.replayHeading"] }, { timeout: 3000 });
      expect(within(replay).getByText(zhCN["demo.replay.tag"])).toBeInTheDocument();
      expect(within(replay).queryByText(en["demo.replay.tag"])).toBeNull();
    } finally {
      window.localStorage.removeItem("flh.ui-locale.v1");
    }
  });
});
