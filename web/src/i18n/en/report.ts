// Namespace "report" (en): every key starts with "report.". Content error reports (F22D-001): the learner
// tells the author that a Reading or Listening text or question looks wrong.
export const messages = {
  "report.open": "Report an error",
  "report.openLabel": "Report an error in {where}",
  "report.heading": "Report an error in {where}",
  "report.category": "What is wrong?",
  "report.cat_wrong_answer": "The answer is wrong",
  "report.cat_ambiguous": "The question is ambiguous",
  "report.cat_not_in_text": "Not in the text",
  "report.cat_typo": "Typo",
  "report.cat_bad_explanation": "The explanation is wrong",
  "report.cat_other": "Something else",
  "report.note": "Describe it in one sentence (optional, at most {max} characters)",
  "report.copy": "Copy report",
  "report.copied": "Report copied. Paste it where you keep your notes.",
  "report.manual": "Select and copy this report",
  "report.manualHint": "The browser did not allow copying. Select the text below and copy it yourself.",
  "report.close": "Close",
  "report.hint": "The report is plain text for you to paste. Nothing is sent anywhere and the lesson is not changed.",
  "report.where.passage": "the passage",
  "report.where.question": "question {n}",
  "report.where.line": "line {n}",
} satisfies Record<string, string>;
