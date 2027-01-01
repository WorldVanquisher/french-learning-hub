import { useI18n } from "../i18n";

// OperatorHint: the server setting behind a notice, for whoever runs FLH, folded
// under the learner's sentence (DF-004). Learner text names no setting; the name
// is passed here as a value (never translated: it is what the settings file says).
export function OperatorHint({ setting }: { setting: string }) {
  const { t } = useI18n();
  return (
    <details className="hint operator-hint">
      <summary>{t("common.operatorHint.summary")}</summary>
      <p>{t("common.operatorHint.setting", { setting })}</p>
    </details>
  );
}
