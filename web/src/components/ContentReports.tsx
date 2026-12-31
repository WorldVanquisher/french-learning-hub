import { useId, useState } from "react";
import * as api from "../api/client";
import { useI18n, type MessageKey } from "../i18n";
import type { ContentErrorReportList } from "../types/contentReport";

// "My reports" (F22D-002): the learner's saved content error reports, read-only, with a JSON
// download. Nothing is requested until the learner asks to see them.

type Load = { status: "idle" | "loading" } | { status: "error"; message: string } | { status: "ready"; data: ContentErrorReportList };

export function ContentReports() {
  const { t, tp } = useI18n();
  const id = useId();
  const [shown, setShown] = useState(false);
  const [load, setLoad] = useState<Load>({ status: "idle" });
  const fetchList = async () => {
    setLoad({ status: "loading" });
    try {
      setLoad({ status: "ready", data: await api.listContentErrorReports() });
    } catch (e) {
      setLoad({ status: "error", message: e instanceof Error ? e.message : String(e) });
    }
  };
  const toggle = () => {
    const next = !shown;
    setShown(next);
    if (next) void fetchList();
  };
  return (
    <section className="panel content-reports" aria-label={t("report.mine")}>
      <h2>{t("report.mine")}</h2>
      <p className="hint">{t("report.mineHint")}</p>
      <button type="button" className="ghost" aria-expanded={shown} aria-controls={`${id}-list`} onClick={toggle}>
        {t(shown ? "report.hide" : "report.show")}
      </button>
      {shown ? (
        <div id={`${id}-list`}>
          {load.status === "loading" ? (
            <p className="hint" role="status">{t("report.loading")}</p>
          ) : load.status === "error" ? (
            <div className="banner error" role="alert">
              {t("report.loadFailed", { message: load.message })}{" "}
              <button type="button" className="ghost" onClick={() => void fetchList()}>
                {t("common.retry")}
              </button>
            </div>
          ) : load.status === "ready" && load.data.reports.length === 0 ? (
            <p className="empty">{t("report.empty")}</p>
          ) : load.status === "ready" ? (
            <>
              <p className="hint">{tp("report.count", load.data.count)}</p>
              <ul className="content-report-list">
                {load.data.reports.map((r) => (
                  <li key={r.id}>
                    <p>
                      <strong>{r.title || `#${r.content_id}`}</strong>{" "}
                      <span className="tag">{t(`report.cat_${r.category}` as MessageKey)}</span>
                    </p>
                    <p className="hint">{t("report.item", { kind: r.kind, id: r.content_id, location: r.location })}</p>
                    {r.note ? <p>{r.note}</p> : null}
                    {r.excerpt ? <p lang="fr" className="french hint">{r.excerpt}</p> : null}
                  </li>
                ))}
              </ul>
              <a href={api.contentErrorReportsExportUrl()} download="content-error-reports.json">
                {t("report.export")}
              </a>
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
