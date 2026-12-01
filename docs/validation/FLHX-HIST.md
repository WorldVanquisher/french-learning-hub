# Learning history export: checks, CLI writes and the page (FLHA-20261125, lane history)

Synthetic data and disposable databases only. No migration, no new route, no new dependency, no
provider call, **no import**. The format name, its revision, the record fields and the footer
checksum algorithm are unchanged. All results: lane tree; rerun on merged main needed.

## What changed

| Item | Change | Test |
|---|---|---|
| FLHX-HIST-001 | The text copy prints a notebook record's `context:` and `attempt:` lines, or `[context omitted]` / `[attempt omitted]`; nothing when absent | `TestFLHXHist001_NotebookTextCopyCarriesContextAndAttempt` |
| FLHX-HIST-002 | In a file otherwise `complete`, a header `counts` value of a compared kind that differs from the lines (0 when missing) makes it `corrupted`; one problem per kind | `TestFLHXHist002_HeaderCountsMustMatchTheRecords` |
| FLHX-HIST-003 | A `false` `included` flag contradicted by the file makes it `corrupted`; the problem names the flag only. This also applies to a file that is already truncated or corrupted. Absent flags are not checked | `TestFLHXHist003_TextsContradictingIncludedFlagsAreCorrupted` |
| FLHX-HIST-004 | Each repeat of a key adds `line N repeats the key of line M`; integrity and rows unchanged | `TestFLHXHist004_RepeatedKeyIsReported`, `TestFLHXHist004_SameVideoSavedTwiceRepeatsAKeyInARealExport` |
| FLHX-HIST-005 | The CLI verifies header, footer, record count and SHA-256 before writing any file | `TestFLHXHist005_NDJSONIsVerifiedBeforeAnyFileIsWritten` |
| FLHX-HIST-006 | An answer longer than 64 MiB is an error naming the limit; exactly the limit is accepted | `TestFLHXHist006_OversizedResponseIsRefusedNotTruncated` |
| FLHX-HIST-007 | A failed write or close removes the file that call created, and no other | `TestFLHXHist007_FailedWriteLeavesNoPartialFile` |
| FLHX-HIST-008 | The export preview answers `check_max_bytes`; the page notes an export larger than it. Nothing is refused | `TestFLHXHist008_ExportPreviewSaysTheCheckLimit`, `HistoryExport.test.tsx` "FLHXHist008" |
| FLHX-HIST-009 | The check result names `uncompared_kinds` and the file's revision | `HistoryExport.test.tsx` "FLHXHist009" |

Each acceptance test was run before its change and failed. For FLHX-HIST-006 and FLHX-HIST-007 the
unexported limit and write hooks were added first, without changing behaviour, so the test could
run. The same-video test records existing keys and was written after FLHX-HIST-004.

## Changed fixtures

- `internal/historyexport/historyexport_test.go`: two handlers served `{"kind":"header"}`; they
  now serve a valid empty export (`flhxExport()`). Assertions unchanged.
- `web/src/pages/HistoryExport.test.tsx`: the `serve` fake takes an optional size override.
  Existing assertions unchanged.

## Known limits

- A real export can hold a key twice: saving the same video twice makes two materials with the key
  `listening:video:<id>`. The check lists the repeat, and compares both lines with one stored record,
  so one can show as a conflict. The key format is unchanged (owner decision).
- The `corrupted` message on the page still says the checksum does not match, which is not the
  reason when only the header disagrees; the problem list gives the reason. Changing the existing
  message is not part of these items.
- When an export is too large for the check, the older file line "the app's check below reads it" is
  still shown beside the new note.
- A header edit that stays consistent with the records (for example `revision`, `exported_at`,
  `parts`, `omitted_texts`, or a flag set to `true` or removed) is still not detected.
- The CLI verifies the NDJSON only: not the header's counts or flags, and not the text copy.
