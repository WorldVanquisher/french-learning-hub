import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client";
import { format, formatEn, msg } from "../i18n";
import { providerFailureCodes, providerFailureReason } from "./providerFailure";

// R6 workbooks: provider failure codes (R6-EXT-046) get UI-language text; the
// raw server message is shown unchanged; unknown or missing codes add nothing.
describe("providerFailureReason", () => {
  const err = (body: unknown) => new ApiError(502, "extraction provider does not offer the configured model; change OPENAI_MODEL or ANTHROPIC_MODEL", body);

  it("covers the ten documented codes", () => {
    expect([...providerFailureCodes].sort()).toEqual([
      "invalid_output",
      "provider_auth_failed",
      "provider_billing",
      "provider_model_unavailable",
      "provider_rate_limited",
      "provider_refused",
      "provider_request_rejected",
      "provider_timeout",
      "provider_unavailable",
      "provider_workspace_required",
    ]);
  });

  it("maps every code to an English and a Chinese sentence", () => {
    for (const code of providerFailureCodes) {
      const reason = providerFailureReason(err({ error: "x", code }));
      expect(reason).not.toBeNull();
      expect(formatEn(reason!)).toMatch(/\.$/);
      expect(format("zh-CN", reason!.msgKey)).toMatch(/。$/);
      expect(format("zh-CN", reason!.msgKey)).not.toBe(formatEn(reason!));
    }
  });

  it("ignores a missing, unknown or non-string code", () => {
    for (const body of [null, "text", { error: "x" }, { code: "provider_new_thing" }, { code: 3 }, { code: "toString" }]) {
      expect(providerFailureReason(err(body))).toBeNull();
    }
  });

  it("keeps the raw server message and adds the translated reason", () => {
    const e = err({ error: "x", code: "provider_model_unavailable" });
    const text = msg("providerFailure.extraction", { detail: `(${e.status}) ${e.message}`, reason: providerFailureReason(e)! });
    expect(formatEn(text)).toBe(
      "No extraction was stored (502) extraction provider does not offer the configured model; change OPENAI_MODEL or ANTHROPIC_MODEL. The provider does not offer the configured model: check the model setting on the server. Nothing was retried; the extraction provider may have been called.",
    );
    const zh = format("zh-CN", text.msgKey, text.vars);
    expect(zh).toContain("extraction provider does not offer the configured model");
    expect(zh).toContain("服务提供方不提供所配置的模型");
    const analysis = msg("providerFailure.analysis", { status: 502, message: e.message, reason: providerFailureReason(e)! });
    expect(format("zh-CN", analysis.msgKey, analysis.vars)).toContain("服务器消息：extraction provider does not offer");
  });
});
