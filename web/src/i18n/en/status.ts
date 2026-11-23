// Namespace "status" (en): every key starts with "status.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
export const messages = {
  // Display labels for known status values. English shows the value itself, so
  // labels never change what English readers saw before; the raw value still
  // drives logic and styling.
  "status.unanalyzed": "unanalyzed",
  "status.unreviewed": "unreviewed",
  "status.accepted": "accepted",
  "status.corrected": "corrected",
  "status.rejected": "rejected",
  "status.superseded": "superseded",
  "status.active": "active",
  "status.orphaned": "orphaned",
  "status.retired": "retired",
  "status.normal": "normal",
  "status.supported": "supported",
  "status.resolved": "resolved",
  "status.unresolved": "unresolved",
  "status.invalid": "invalid",
  "status.restored": "restored",
  "status.suppressed": "suppressed",
  "status.needs_review": "needs_review",
  "status.automatic": "automatic",
  "status.pinned": "pinned",
  "status.evaluated": "evaluated",
  "status.blocked_invalid_dataset": "blocked_invalid_dataset",
  "status.unavailable": "unavailable",
  "status.published": "published",
  "status.verified_unchanged": "verified_unchanged",
  "status.failed": "failed",
  "status.interrupted": "interrupted",
  "status.sources_changed": "sources_changed",
} satisfies Record<string, string>;
