// Namespace "capture" (en): every key starts with "capture.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
export const messages = {
  // Capture import
  "capture.openImported": "Open imported record #{id}",
  "capture.openExisting": "Open existing record #{id}",
  "capture.readFailed": "Could not read {file}: {error}",
  "capture.notJson": "This is not valid JSON, so nothing was sent: {error}",
  "capture.imported.withAnalysis": "Imported capture {capture} as new record #{record} with imported analysis #{analysis} (unreviewed). {open}",
  "capture.imported.withoutAnalysis": "Imported capture {capture} as new record #{record} without an analysis. {open}",
  "capture.alreadyImported": "Already imported: capture {capture} with identical content is record #{record}. Nothing new was stored. {open}",
  "capture.noResponse": "No response was received, so the capture may or may not have been stored. Re-importing the identical document is safe: the server would return the existing record.",
  "capture.noResponse.checkable": "No response was received, so the capture may or may not have been stored. Check its status before importing again. Re-importing the identical document is safe: the server would return the existing record.",
  "capture.conflict": "Conflict ({status}): {message}. Nothing was changed. A new learning interaction needs a new capture_id; correct an interpretation with feedback instead of re-importing.",
  "capture.serverError": "The server reported an error and did not confirm the import ({status}): {message}.",
  "capture.rejected": "The server rejected this capture, so nothing was stored {error}.",
  "capture.conflictExisting": "Conflict ({status}): {message}. Nothing was changed. The existing capture {capture} is record #{record}. A new learning interaction needs a new capture_id; correct an interpretation with feedback instead. {open}",
  "capture.stored": "Stored: capture {capture} is record #{record}. {open}",
  "capture.notStored": "Not stored: no capture {capture} exists on the server. You can import it again.",
  "capture.checkFailed": "The status check also failed {error}. The import is still unconfirmed.",
  "capture.title": "Import a learning capture",
  "capture.hint": "Paste or load one {schema} JSON document. It is sent unchanged to the server, which validates it. Importing makes no AI call. Importing identical content again returns the existing record; different content under an existing capture_id is refused.",
  "capture.jsonLabel": "Capture JSON",
  "capture.loadFile": "Load from file",
  "capture.importing": "Importing…",
  "capture.import": "Import capture",
  "capture.checking": "Checking…",
  "capture.checkStatus": "Check import status",
} satisfies Record<string, string>;
