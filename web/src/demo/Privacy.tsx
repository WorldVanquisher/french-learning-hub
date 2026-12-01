import { useI18n, type MessageKey } from "../i18n";

// What a public visitor is told about their data: one line always in view and a
// short folded section. Application text only, no request. The statements
// describe the demo server (no request logging) and the published proxy
// configuration (request log without IP address, query string or browser
// details, kept 14 days). A change to either must change this text.
const ITEMS: readonly MessageKey[] = [
  "demo.privacy.page",
  "demo.privacy.browser",
  "demo.privacy.address",
  "demo.privacy.log",
  "demo.privacy.network",
];

export function Privacy() {
  const { t } = useI18n();
  return (
    <>
      <p className="hint">{t("demo.privacy.short")}</p>
      <details className="demo-details demo-privacy">
        <summary>{t("demo.privacy.summary")}</summary>
        <ul>
          {ITEMS.map((key) => (
            <li key={key} className="hint">
              {t(key)}
            </li>
          ))}
        </ul>
      </details>
    </>
  );
}
