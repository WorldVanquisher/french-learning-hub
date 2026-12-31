import { useId, useRef, useState } from "react";
import * as api from "../api/client";
import { useI18n, type MessageKey } from "../i18n";
import { randomOperationId } from "../pages/annotationOperation";
import { buildReportText, MAX_NOTE, REPORT_CATEGORIES, type ReportCategory, type ReportTarget } from "./reportText";

// "Report an error" beside a Reading or Listening text or question (F22D-001, F22D-002). It opens a
// small form (what is wrong, one sentence); "Copy report" puts a plain-text report on the clipboard
// and "Save report" stores it (POST /content-error-reports, idempotent by report_id) for the learner's
// own list. It sends nothing elsewhere, never reads the answer the learner typed, and changes nothing
// in the lesson. It is
// closed until asked; a button, radios and a textarea are all it needs, so the keyboard works as is,
// and Escape closes it and returns focus to the button.

export function ReportIssue({ target, where }: { target: ReportTarget; where?: string }) {
  const { t } = useI18n();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<ReportCategory>("wrong_answer");
  const [note, setNote] = useState("");
  const [state, setState] = useState<"idle" | "copied" | "manual">("idle");
  // One id per report: a double click, a second press after "saved", or a retry after a lost
  // answer saves once (the server returns the stored report for the same id and words). The id is
  // kept after a save; the server may hold it with the words last sent, so changed words are
  // another report and take a new id: the same id with other words is a 409 on every retry. "Words"
  // include the target (the same component can be shown for another question or passage version).
  const [reportId, setReportId] = useState(() => randomOperationId());
  const sentWith = useRef<{ id: string; words: string } | null>(null);
  const [save, setSave] = useState<{ status: "idle" | "saving" | "saved" } | { status: "failed"; message: string }>({ status: "idle" });
  const opener = useRef<HTMLButtonElement>(null);
  const text = buildReportText(target, category, note);
  const place = where ?? target.location;

  const close = () => {
    setOpen(false);
    setState("idle");
    setSave({ status: "idle" });
    opener.current?.focus();
  };
  const copy = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("no clipboard");
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("manual");
    }
  };

  const store = async () => {
    const words = [target.kind, target.contentId, target.title, target.location, target.excerpt ?? "", category, note].join("\u0000");
    let rid = reportId;
    if (sentWith.current && sentWith.current.id === rid && sentWith.current.words !== words) {
      rid = randomOperationId();
      setReportId(rid);
    }
    sentWith.current = { id: rid, words };
    setSave({ status: "saving" });
    try {
      await api.saveContentErrorReport({
        report_id: rid, kind: target.kind, content_id: target.contentId, title: target.title, location: target.location,
        category, note, excerpt: target.excerpt ?? "",
      });
      setSave({ status: "saved" });
    } catch (e) {
      setSave({ status: "failed", message: e instanceof Error ? e.message : String(e) });
    }
  };

  return (
    <div className="report-issue">
      <button
        ref={opener}
        type="button"
        className="ghost report-open"
        aria-expanded={open}
        aria-controls={`${id}-form`}
        aria-label={t("report.openLabel", { where: place })}
        onClick={() => (open ? close() : setOpen(true))}
      >
        {t("report.open")}
      </button>
      {open ? (
        <fieldset
          id={`${id}-form`}
          className="report-form"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              close();
            }
          }}
        >
          <legend>{t("report.heading", { where: place })}</legend>
          <p className="label">{t("report.category")}</p>
          {REPORT_CATEGORIES.map((c) => (
            <label key={c} className="report-choice">
              <input type="radio" name={`${id}-cat`} value={c} checked={category === c} onChange={() => { setCategory(c); if (save.status === "saved") setSave({ status: "idle" }); }} />{" "}
              {t(`report.cat_${c}` as MessageKey)}
            </label>
          ))}
          <label htmlFor={`${id}-note`}>{t("report.note", { max: MAX_NOTE })}</label>
          <textarea id={`${id}-note`} rows={2} maxLength={MAX_NOTE} autoComplete="off" value={note} onChange={(e) => { setNote(e.target.value); if (save.status === "saved") setSave({ status: "idle" }); }} />
          <div className="actions">
            <button type="button" onClick={store} disabled={save.status === "saving"}>
              {t(save.status === "saving" ? "report.saving" : "report.save")}
            </button>
            <button type="button" className="ghost" onClick={copy}>
              {t("report.copy")}
            </button>
            <button type="button" className="ghost" onClick={close}>
              {t("report.close")}
            </button>
          </div>
          <p className="hint">{t("report.hint")}</p>
          {save.status === "saved" ? (
            <p className="hint" role="status">
              {t("report.saved")}
            </p>
          ) : null}
          {save.status === "failed" ? (
            <p className="banner error" role="alert">
              {t("report.saveFailed", { message: save.message })}
            </p>
          ) : null}
          {state === "copied" ? (
            <p className="hint" role="status">
              {t("report.copied")}
            </p>
          ) : null}
          {state === "manual" ? (
            <div role="status">
              <p className="hint">{t("report.manualHint")}</p>
              <label htmlFor={`${id}-text`}>{t("report.manual")}</label>
              <textarea id={`${id}-text`} rows={6} readOnly value={text} onFocus={(e) => e.currentTarget.select()} />
            </div>
          ) : null}
        </fieldset>
      ) : null}
    </div>
  );
}
