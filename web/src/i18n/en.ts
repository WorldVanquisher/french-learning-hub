// English UI messages: the default and the reference catalog. Every other
// catalog must have exactly these keys (enforced by the type of zh-CN.ts and by
// i18n.test.ts, which also checks that {placeholders} match).
//
// Placeholders are {name}. Keys ending in .one/.other are plural forms selected by
// tp(). Templates used with tn() take React nodes for their placeholders; no
// markup is ever written inside a message.
// The messages live in one module per namespace under ./en/ (R6-WB-032); this file only
// gathers them. A public-demo build keeps only the demo's namespaces (src/demo/catalogScope.ts).
import { messages as ns_app } from "./en/app";
import { messages as ns_nav } from "./en/nav";
import { messages as ns_ws } from "./en/ws";
import { messages as ns_portal } from "./en/portal";
import { messages as ns_language } from "./en/language";
import { messages as ns_status } from "./en/status";
import { messages as ns_common } from "./en/common";
import { messages as ns_outcome } from "./en/outcome";
import { messages as ns_refresh } from "./en/refresh";
import { messages as ns_action } from "./en/action";
import { messages as ns_analysis } from "./en/analysis";
import { messages as ns_capture } from "./en/capture";
import { messages as ns_intake } from "./en/intake";
import { messages as ns_version } from "./en/version";
import { messages as ns_feedback } from "./en/feedback";
import { messages as ns_record } from "./en/record";
import { messages as ns_records } from "./en/records";
import { messages as ns_effective } from "./en/effective";
import { messages as ns_provenance } from "./en/provenance";
import { messages as ns_extraction } from "./en/extraction";
import { messages as ns_unit } from "./en/unit";
import { messages as ns_unitLinks } from "./en/unitLinks";
import { messages as ns_membership } from "./en/membership";
import { messages as ns_unitCard } from "./en/unitCard";
import { messages as ns_history } from "./en/history";
import { messages as ns_candidate } from "./en/candidate";
import { messages as ns_identity } from "./en/identity";
import { messages as ns_resolution } from "./en/resolution";
import { messages as ns_decision } from "./en/decision";
import { messages as ns_check } from "./en/check";
import { messages as ns_correction } from "./en/correction";
import { messages as ns_review } from "./en/review";
import { messages as ns_focus } from "./en/focus";
import { messages as ns_reconcile } from "./en/reconcile";
import { messages as ns_inspection } from "./en/inspection";
import { messages as ns_currency } from "./en/currency";
import { messages as ns_inspector } from "./en/inspector";
import { messages as ns_experiments } from "./en/experiments";
import { messages as ns_library } from "./en/library";
import { messages as ns_demo } from "./en/demo";
import { messages as ns_content } from "./en/content";
import { messages as ns_compare } from "./en/compare";
import { messages as ns_explanationLanguage } from "./en/explanationLanguage";
import { messages as ns_explanationText } from "./en/explanationText";
import { messages as ns_suggest } from "./en/suggest";
import { messages as ns_stage } from "./en/stage";
import { messages as ns_practice } from "./en/practice";
import { messages as ns_trail } from "./en/trail";
import { messages as ns_listening } from "./en/listening";
import { messages as ns_dictation } from "./en/dictation";
import { messages as ns_lookup } from "./en/lookup";
import { messages as ns_accents } from "./en/accents";
import { messages as ns_reading } from "./en/reading";
import { messages as ns_writing } from "./en/writing";
import { messages as ns_today } from "./en/today";
import { messages as ns_notebook } from "./en/notebook";
import { messages as ns_notePractice } from "./en/notePractice";
import { messages as ns_studio } from "./en/studio";
import { messages as ns_speaking } from "./en/speaking";
import { messages as ns_week } from "./en/week";
import { messages as ns_portable } from "./en/portable";
import { messages as ns_feedPractice } from "./en/feedPractice";
import { messages as ns_vocabulary } from "./en/vocabulary";
import { messages as ns_report } from "./en/report";
import { messages as ns_home } from "./en/home";
import { messages as ns_sections } from "./en/sections";
import { messages as ns_exam } from "./en/exam";
import { messages as ns_theme } from "./en/theme";
import { messages as ns_providerFailure } from "./en/providerFailure";

export const en = {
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
} satisfies Record<string, string>;

export type MessageKey = keyof typeof en;
