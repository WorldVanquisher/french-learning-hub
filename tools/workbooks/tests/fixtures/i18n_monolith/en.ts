// English UI messages: the default and the reference catalog. Every other
// catalog must have exactly these keys (enforced by the type of zh-CN.ts and by
// i18n.test.ts, which also checks that {placeholders} match).
//
// Placeholders are {name}. Keys ending in .one/.other are plural forms selected by
// tp(). Templates used with tn() take React nodes for their placeholders; no
// markup is ever written inside a message.
export const en = {
  // Shell and navigation
  "app.documentTitleSection": "{section} — French Learning Hub",
  "app.newerVersion.workbench": "A newer version of the workbench is on the server. Reload to use it. Reloading discards anything this page holds only in memory, such as unsaved drafts and recorded audio.",
  "nav.label": "Workbench views",
  "nav.records": "Learning Records",
  "ws.brand.private": "Private workspace",
  "ws.group.start": "Start",
  "portal.kicker": "Private workspace · entry preview",
  "portal.title": "Turn your French questions into rules you can practise",
  "language.label": "Language",
  "language.notSaved": "This language choice could not be saved in this browser; it applies until the page is reloaded.",
  // Display labels for known status values. English shows the value itself, so
  // labels never change what English readers saw before; the raw value still
  // drives logic and styling.
  "status.unanalyzed": "unanalyzed",
  "status.unreviewed": "unreviewed",
  // Shared controls
  "common.retry": "Retry",
  "common.tryAgain": "Try again",
  // Explicit write controls
  "outcome.unknown": "Outcome unknown. ",
  "refresh.refreshing": "Re-reading {what} from the server…",
  "refresh.refreshed": "{what} re-read from the server.",
  "action.open": "{label}…",
  "action.waiting": "{label} — waiting for the server…",
  // Analysis request
  "analysis.created": "Created analysis v{version} with {analyzer}. It is unreviewed until a human gives feedback.",
  "analysis.blocked": "Unavailable until the analysis versions have been re-read after the unknown outcome. Use Retry if the re-read failed, then check for a new version.",
  // Capture import
  "capture.openImported": "Open imported record #{id}",
  "capture.openExisting": "Open existing record #{id}",
  "intake.title": "Add a learning question",
  "intake.modes": "How to add it",
  // Analysis versions (shared by the record detail and feedback)
  "version.latestTag": "(latest version)",
  "version.historicalTag": "(historical version; latest is v{latest})",
  // Feedback
  "feedback.accept": "Accept",
  "feedback.accept.help": "The interpretation is correct as stored.",
  // Record detail
  "record.back": "← Back to records",
  "records.unsaved.open": "Record #{id} has unsaved feedback. Opening record #{next} now would discard it.",
  "records.unsaved.close": "Record #{id} has unsaved feedback. Going back to the list now would discard it.",
  "record.heading": "Record #{id}",
  "effective.loading": "Loading the effective interpretation…",
  "effective.failed": "Could not load the effective interpretation: {message}",
  "provenance.noFeedback": "no feedback",
  // Knowledge extraction
  "extraction.stored.empty": "Stored extraction v{version} with 0 units (a valid empty result).",
  "extraction.stored.one": "Stored extraction v{version} with {count} unit.",
  "unit.candidateTitle": "Candidate #{id} · {kind}",
  "unit.state.historical": "Historical version",
  "unitLinks.historical": "Historical unit: not reviewable while another version is current.",
  "unitLinks.checking": "Checking review status…",
  // Learning records
  "records.notice": "Opening a record does not analyze, review, or extract anything. Analysis and extraction run only when you explicitly request them in a record's detail.",
  // Concept Review panels
  "membership.title": "Current membership",
  "membership.none": "No current SAME membership.",
  "unitCard.title": "Knowledge Unit (evidence)",
  "unitCard.unitId": "unit id",
  "history.title": "Resolution history",
  "history.hide": "hide",
  "candidate.heading": "concept {id}",
  "candidate.lifecycleSupport": "lifecycle / support",
  "identity.featureKey": "feature key {index}",
  "identity.key": "key",
  "resolution.title": "Human decision",
  "resolution.same.current": "SAME (already current)",
  // Concept Review decisions (the decision vocabulary stays untranslated)
  "decision.label.same": "SAME → concept #{id}",
  "decision.label.reassign": "REASSIGN SAME → concept #{id}",
  "check.receiptCommitted": "This request committed event #{event}. This historical result is separate from current authority.",
  "check.receiptMismatch": "Receipt does not match the saved operation.",
  // Unit corrections (FLH-082)
  "correction.none.mismatch": "The effective snapshot does not match this unit, so no correction is offered.",
  "correction.none.historical": "Historical units are read-only here: corrections are offered only for units of the record's current extraction.",
  // Concept Review queue
  "review.restoredOperation": "Restored unresolved operation. Check its receipt or explicitly retry the saved payload.",
  "review.storage.stillFailing": "Browser storage is still unavailable or unreadable. Nothing was sent; keyed decisions (BROADER, NARROWER, RELATED, DISTINCT) stay disabled. Allow site storage and recheck. Reloading does not repair an unreadable saved value.",
  "focus.context": "Record context",
  "focus.back": "← Back to record #{id}",
  "reconcile.region": "Unknown decision outcome",
  "reconcile.checking": "Checking the server for {label} on unit #{id}…",
  // Unit inspection and Annotation Inspector
  "inspection.heading": "Unit #{unit} from record #{record}",
  "inspection.hint": "Opening this view records nothing. Only an explicit, confirmed correction below writes.",
  "currency.region": "Unit currency",
  "currency.none": "The record has no current extraction ({mode} selection), so this unit is not reviewable and gives no concept support. Its stored labels are shown for reference.",
  "inspector.source": "source:",
  "inspector.event": "event #{id}",
  // Experiment Dashboard (retriever names, metric names and schema versions stay as they are)
  "experiments.valid": "Valid",
  "experiments.invalid": "Invalid",
  // Knowledge Library (shared with the public demo). Concept targets, unit text,
  // French examples, original questions, preset texts and provenance stay as stored.
  "library.field.target": "title",
  "library.field.pedagogical_intent": "type",
  // Public demo
  "demo.documentTitle": "Knowledge Library — read-only public demo",
  "demo.title": "Knowledge Library",
  // Concept content and membership comparison (FLH-093). Read-only views; the
  // decision vocabulary stays untranslated.
  "content.show": "Show what concept #{id} contains",
  "content.hide": "Hide the contents of concept #{id}",
  "compare.region": "Compare before deciding",
  "compare.title": "Compare before deciding",
  // Explanation languages (FLH-095): a reading preference, separate from the UI
  // language. Language names are endonyms in both catalogs.
  "explanationLanguage.label": "Explanation language",
  "explanationLanguage.both": "Both stored languages",
  "explanationText.notRecorded": "language not recorded",
  "explanationText.missing.explanation.en": "No English explanation is stored for this version.",
  "suggest.select.title": "Choose units for AI suggestions",
  "suggest.select.intro": "Select a small batch of reviewable units. The model only proposes existing Concepts from a short candidate list; nothing changes until you confirm one suggestion yourself.",
  // Daily workflow v1.0 RC: record stage, cross-view links
  "stage.region": "Stage of record #{id}",
  "stage.title": "Where this record stands",
  // Recall practice (Knowledge Library, private workbench only)
  "practice.entry.heading": "Recall practice",
  "practice.entry.hint": "Practise with your own original questions from this Concept's current support. You choose the questions, and the answers stay hidden until you reveal them. Nothing is saved.",
  "trail.backToListening": "← Back to Listening",
  "trail.fromListening": "Opened from a listening lesson.",
  "listening.kind.main_idea": "Main idea",
  "listening.kind.detail": "Detail",
  "reading.kind.main_idea": "Main idea",
  "reading.kind.detail": "Detail",
  "writing.loading": "Loading…",
  "writing.back": "← All writing tasks",
  "today.region": "Review Today",
  "today.heading": "Review Today",
  "notebook.mode.practice": "Make practice",
  "notePractice.region": "Make practice from notes",
  "notePractice.heading": "Make practice from your notes",
  "studio.region": "Revision studio",
  "studio.open": "Revision history (current: revision {n})",
  "speaking.status.region": "Take {n}: what this page has",
  "speaking.status.audioNone": "Audio: none (a typed take).",
  "week.region": "This week",
  "week.loading": "Loading this week…",
  "portable.region": "Portable learning history",
  "portable.open": "Export or check your learning history…",
  "feedPractice.region": "Practice from an approved concept",
  "feedPractice.exit": "← Back to Review Today",
  "notebook.loading": "Loading…",
  // VOC Workbooks (saved vocabulary): one isolated block.
  "vocabulary.region": "My vocabulary",
  "vocabulary.heading": "My vocabulary",
  "home.heading": "What would you like to practise?",
  "home.continue.heading": "Continue where you left off",
  "sections.side.mine": "What I got wrong",
  "sections.side.authored": "Authored reference (written and reviewed by a person)",
  "exam.loading": "Loading…",
  "exam.failed": "The mock exam could not be loaded: {message}",
  "theme.label": "Theme",
  "theme.standard": "Standard",
  // R6 Workbooks: provider failure codes (R6-EXT-046). The raw server message stays as sent.
  "providerFailure.analysis": "No analysis was stored ({status}). {reason} Server message: {message}. The configured analyzer may have been called.",
  "providerFailure.extraction": "No extraction was stored {detail}. {reason} Nothing was retried; the extraction provider may have been called.",
} satisfies Record<string, string>;

export type MessageKey = keyof typeof en;
