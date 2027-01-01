// DF-004 (FLHR42 day-walk #12): text a learner reads names no server setting
// (WRITING_PROVIDER, SPEAKING_TRANSCRIPTION_PROVIDER, ...). The setting goes in
// the folded hint for whoever runs FLH (components/OperatorHint), which takes
// the name as a value and is the only place that shows it.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { OperatorHint } from "../components/OperatorHint";
import { en, type MessageKey } from "./en";
import { LocaleProvider, loadCatalog } from "./index";
import { zhCN } from "./zh-CN";

afterEach(() => {
  cleanup();
  localStorage.removeItem("flh.ui-locale.v1");
});

const SETTING = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]{2,}\b/;

// Failure reasons of a provider the person running FLH has switched on and must
// fix on the server; they are not notices a learner meets every day (DECISIONS D6).
const OPERATOR_FAILURES = new Set<MessageKey>([
  "providerFailure.code.provider_workspace_required",
  "speaking.failure.local.provider_unavailable",
  "speaking.failure.local.provider_timeout",
]);

describe("no server setting name in learner text (DF-004)", () => {
  for (const [locale, catalog] of [["en", en], ["zh-CN", zhCN]] as const)
    it(`${locale}: only the operator failure reasons name a setting`, () => {
      const named = (Object.entries(catalog) as [MessageKey, string][]).filter(([k, v]) => SETTING.test(v) && !OPERATOR_FAILURES.has(k)).map(([k]) => k);
      expect(named).toEqual([]);
    });

  it("the operator hint is folded and names the setting (English)", () => {
    render(
      <LocaleProvider>
        <OperatorHint setting="WRITING_PROVIDER=disabled" />
      </LocaleProvider>,
    );
    const summary = screen.getByText("For the person who runs FLH");
    expect(summary.closest("details")).not.toHaveAttribute("open");
    fireEvent.click(summary);
    expect(screen.getByText("Server setting: WRITING_PROVIDER=disabled")).toBeInTheDocument();
  });

  it("the operator hint is folded and names the setting (简体中文)", async () => {
    await loadCatalog("zh-CN");
    localStorage.setItem("flh.ui-locale.v1", "zh-CN");
    render(
      <LocaleProvider>
        <OperatorHint setting="SPEAKING_TRANSCRIPTION_PROVIDER=disabled" />
      </LocaleProvider>,
    );
    expect(screen.getByText("给运行 FLH 的人")).toBeInTheDocument();
    expect(screen.getByText("服务器设置：SPEAKING_TRANSCRIPTION_PROVIDER=disabled")).toBeInTheDocument();
  });
});
