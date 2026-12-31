// 简体中文 UI messages. The type requires exactly the English keys (missing or
// extra keys fail the typecheck); i18n.test.ts also checks that every message
// keeps the English {placeholders}. The decision vocabulary (SAME, NEW CONCEPT,
// BROADER, NARROWER, RELATED, DISTINCT, INVALID, RESTORE, REASSIGN, CURRENT SAME)
// stays in English because it names stored decisions. Chinese has no grammatical
// plural, so .one and .other read the same.
import type { MessageKey } from "./en";
// The messages live in one module per namespace under ./zh-CN/ (R6-WB-032); this file only
// gathers them. A public-demo build keeps only the demo's namespaces (src/demo/catalogScope.ts).
import { messages as ns_app } from "./zh-CN/app";
import { messages as ns_nav } from "./zh-CN/nav";
import { messages as ns_ws } from "./zh-CN/ws";
import { messages as ns_portal } from "./zh-CN/portal";
import { messages as ns_language } from "./zh-CN/language";
import { messages as ns_status } from "./zh-CN/status";
import { messages as ns_common } from "./zh-CN/common";
import { messages as ns_outcome } from "./zh-CN/outcome";
import { messages as ns_refresh } from "./zh-CN/refresh";
import { messages as ns_action } from "./zh-CN/action";
import { messages as ns_analysis } from "./zh-CN/analysis";
import { messages as ns_capture } from "./zh-CN/capture";
import { messages as ns_intake } from "./zh-CN/intake";
import { messages as ns_version } from "./zh-CN/version";
import { messages as ns_feedback } from "./zh-CN/feedback";
import { messages as ns_record } from "./zh-CN/record";
import { messages as ns_records } from "./zh-CN/records";
import { messages as ns_effective } from "./zh-CN/effective";
import { messages as ns_provenance } from "./zh-CN/provenance";
import { messages as ns_extraction } from "./zh-CN/extraction";
import { messages as ns_unit } from "./zh-CN/unit";
import { messages as ns_unitLinks } from "./zh-CN/unitLinks";
import { messages as ns_membership } from "./zh-CN/membership";
import { messages as ns_unitCard } from "./zh-CN/unitCard";
import { messages as ns_history } from "./zh-CN/history";
import { messages as ns_candidate } from "./zh-CN/candidate";
import { messages as ns_identity } from "./zh-CN/identity";
import { messages as ns_resolution } from "./zh-CN/resolution";
import { messages as ns_decision } from "./zh-CN/decision";
import { messages as ns_check } from "./zh-CN/check";
import { messages as ns_correction } from "./zh-CN/correction";
import { messages as ns_review } from "./zh-CN/review";
import { messages as ns_focus } from "./zh-CN/focus";
import { messages as ns_reconcile } from "./zh-CN/reconcile";
import { messages as ns_inspection } from "./zh-CN/inspection";
import { messages as ns_currency } from "./zh-CN/currency";
import { messages as ns_inspector } from "./zh-CN/inspector";
import { messages as ns_experiments } from "./zh-CN/experiments";
import { messages as ns_library } from "./zh-CN/library";
import { messages as ns_demo } from "./zh-CN/demo";
import { messages as ns_content } from "./zh-CN/content";
import { messages as ns_compare } from "./zh-CN/compare";
import { messages as ns_explanationLanguage } from "./zh-CN/explanationLanguage";
import { messages as ns_explanationText } from "./zh-CN/explanationText";
import { messages as ns_suggest } from "./zh-CN/suggest";
import { messages as ns_stage } from "./zh-CN/stage";
import { messages as ns_practice } from "./zh-CN/practice";
import { messages as ns_trail } from "./zh-CN/trail";
import { messages as ns_listening } from "./zh-CN/listening";
import { messages as ns_dictation } from "./zh-CN/dictation";
import { messages as ns_lookup } from "./zh-CN/lookup";
import { messages as ns_accents } from "./zh-CN/accents";
import { messages as ns_reading } from "./zh-CN/reading";
import { messages as ns_writing } from "./zh-CN/writing";
import { messages as ns_today } from "./zh-CN/today";
import { messages as ns_notebook } from "./zh-CN/notebook";
import { messages as ns_notePractice } from "./zh-CN/notePractice";
import { messages as ns_studio } from "./zh-CN/studio";
import { messages as ns_speaking } from "./zh-CN/speaking";
import { messages as ns_week } from "./zh-CN/week";
import { messages as ns_portable } from "./zh-CN/portable";
import { messages as ns_feedPractice } from "./zh-CN/feedPractice";
import { messages as ns_vocabulary } from "./zh-CN/vocabulary";
import { messages as ns_report } from "./zh-CN/report";
import { messages as ns_home } from "./zh-CN/home";
import { messages as ns_sections } from "./zh-CN/sections";
import { messages as ns_exam } from "./zh-CN/exam";
import { messages as ns_theme } from "./zh-CN/theme";
import { messages as ns_providerFailure } from "./zh-CN/providerFailure";

export const zhCN: Record<MessageKey, string> = {
  ...ns_app,
  ...ns_nav,
  ...ns_ws,
  ...ns_portal,
  ...ns_language,
  ...ns_status,
  ...ns_common,
  ...ns_outcome,
  ...ns_refresh,
  ...ns_action,
  ...ns_analysis,
  ...ns_capture,
  ...ns_intake,
  ...ns_version,
  ...ns_feedback,
  ...ns_record,
  ...ns_records,
  ...ns_effective,
  ...ns_provenance,
  ...ns_extraction,
  ...ns_unit,
  ...ns_unitLinks,
  ...ns_membership,
  ...ns_unitCard,
  ...ns_history,
  ...ns_candidate,
  ...ns_identity,
  ...ns_resolution,
  ...ns_decision,
  ...ns_check,
  ...ns_correction,
  ...ns_review,
  ...ns_focus,
  ...ns_reconcile,
  ...ns_inspection,
  ...ns_currency,
  ...ns_inspector,
  ...ns_experiments,
  ...ns_library,
  ...ns_demo,
  ...ns_content,
  ...ns_compare,
  ...ns_explanationLanguage,
  ...ns_explanationText,
  ...ns_suggest,
  ...ns_stage,
  ...ns_practice,
  ...ns_trail,
  ...ns_listening,
  ...ns_dictation,
  ...ns_lookup,
  ...ns_accents,
  ...ns_reading,
  ...ns_writing,
  ...ns_today,
  ...ns_notebook,
  ...ns_notePractice,
  ...ns_studio,
  ...ns_speaking,
  ...ns_week,
  ...ns_portable,
  ...ns_feedPractice,
  ...ns_vocabulary,
  ...ns_report,
  ...ns_home,
  ...ns_sections,
  ...ns_exam,
  ...ns_theme,
  ...ns_providerFailure,
};
