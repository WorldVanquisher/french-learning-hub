import { useId, useRef, useState } from "react";
import { useI18n, type MessageKey } from "../i18n";
import { buildReportText, MAX_NOTE, REPORT_CATEGORIES, type ReportCategory, type ReportTarget } from "./reportText";

// "Report an error" beside a Reading or Listening text or question (F22D-001). It opens a small form
// (what is wrong, one sentence) and copies a plain-text report to the clipboard. It stores and sends
// nothing, never reads the answer the learner typed, and changes nothing in the lesson. It is
// closed until asked; a button, radios and a textarea are all it needs, so the keyboard works as is,
// and Escape closes it and returns focus to the button.

export function ReportIssue({ target, where }: { target: ReportTarget; where?: string }) {
  const { t } = useI18n();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<ReportCategory>("wrong_answer");
  const [note, setNote] = useState("");
  const [state, setState] = useState<"idle" | "copied" | "manual">("idle");
  const opener = useRef<HTMLButtonElement>(null);
  const text = buildReportText(target, category, note);
  const place = where ?? target.location;

  const close = () => {
    setOpen(false);
    setState("idle");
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
              <input type="radio" name={`${id}-cat`} value={c} checked={category === c} onChange={() => setCategory(c)} />{" "}
              {t(`report.cat_${c}` as MessageKey)}
            </label>
          ))}
          <label htmlFor={`${id}-note`}>{t("report.note", { max: MAX_NOTE })}</label>
          <textarea id={`${id}-note`} rows={2} maxLength={MAX_NOTE} autoComplete="off" value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="actions">
            <button type="button" onClick={copy}>
              {t("report.copy")}
            </button>
            <button type="button" className="ghost" onClick={close}>
              {t("report.close")}
            </button>
          </div>
          <p className="hint">{t("report.hint")}</p>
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
