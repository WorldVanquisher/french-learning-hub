// Namespace "reconcile" (en): every key starts with "reconcile.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
export const messages = {
  "reconcile.region": "Unknown decision outcome",
  "reconcile.checking": "Checking the server for {label} on unit #{id}…",
  "reconcile.found": "Found on the server: {text} {label} is stored.",
  "reconcile.unknown": "Outcome of {label} still unknown",
  "reconcile.savedOperation": "Saved operation {key}. Editing the selection does not change this saved payload.",
  "reconcile.checkReceipt": "Check receipt",
  "reconcile.retrySaved": "Retry saved operation",
  "reconcile.retryWaits": "Retry waits until browser storage is rechecked; checking the receipt sends nothing.",
  "reconcile.checkFailed": "Could not check the server for {label}: {text}",
  "reconcile.notVisible": "Not visible on the server yet: {text} The original request may still be in progress on the server, or may never have arrived. It was not sent again.",
  "reconcile.allowed": "You allowed another decision for unit #{id} although the outcome of {label} is still unknown.",
  "reconcile.waiting": "Decisions for unit #{id} wait until the check finds it or you allow another decision.",
  "reconcile.checkAgain": "Check again",
  "reconcile.allow": "Allow another decision for unit #{id}",
  "reconcile.allow.confirm": "Allow another decision",
  "reconcile.allow.explain": "The earlier request may still be stored later. {risk} Check again first if you can. Nothing is sent until you choose a decision yourself.",
} satisfies Record<string, string>;
