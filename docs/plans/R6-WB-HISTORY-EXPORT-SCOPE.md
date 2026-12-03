# R6-WB-039: what the portable history exports — decision page

Status: **step 1 of option A implemented by recommendation, 按推荐，待 owner 确认** (lane wbnext, run
R6-20261122-w7, WBN-005…007; OWNER-DECISIONS-v1.2 row 10, W4). Originally: decision page; scope statement shipped.
Lane workbooks, run R6-20261122, base 9f09c6f.

## What `learning_history_export_v1` holds today

Confirmed by the owner's real run (2026-11-22) and by `HistoryExportService.records()`
(`internal/application/history_export.go`): four record kinds only —

| Kind | Key | Texts (opt-in) |
| --- | --- | --- |
| `listening_material` | `listening:script:<pack id>` or `listening:video:<id>` | — |
| `speaking_take` | `speaking:prompt:<prompt>:take:<n>` | transcripts (`-transcripts`) |
| `writing_draft` | writing task + version | draft text (`-notes`) |
| `notebook_record` | `notebook:capture:<capture_id>` | learner's words (`-notes`) |

**Not exported:** everyday questions (learning entries that are not notebook records), their
analyses and feedback, extractions/units, Concepts (identity, membership, relations) and saved
vocabulary. This lane added the sentence to the export page (`portable.scope`, en + zh) and asks
release to carry it into ARCHITECTURE §4.8.1 (proposal `ARCHITECTURE.md.history-export.hunk.patch`).

## The question

Should the export also carry the four missing families? Each would be a new additive record kind
in `learning_history_export_v1` (old files still preview; import preview compares by key).

| Family | Proposed kind / key | Privacy | Size (order of magnitude) | Value |
| --- | --- | --- | --- | --- |
| Everyday questions | `entry`, `entry:capture:<id>` or `entry:<id>` | learner's own text: **opt-in** like notes | ~0.2–1 KB each; ~470 today → < 0.5 MB | high: the source of truth (Design Priority 1) |
| Analyses + feedback | `analysis`, per entry and version | AI text + human corrections; opt-in (texts) | ~1–3 KB each (bilingual) → ~1–1.5 MB | medium: re-creatable only by paid calls |
| Concepts | `concept` (identity, state) + current SAME members by unit key | identities are curated wording, not personal | ~0.3–1 KB each | medium: human annotation work |
| Saved vocabulary | `vocabulary_term`, `vocabulary:concept:<identity signature>` | low | tiny | low–medium |

Risks: a larger file with more personal text (keep every text opt-in, as now); unit/Concept keys must be
portable across databases (IDs are not — use capture IDs and identity signatures, never row IDs);
extraction and Concept history are append-only and large — export current state, not history.

## Options

- **A (recommended):** add `entry` (texts opt-in) and `vocabulary_term` first; then `analysis` (latest
  effective per entry, texts opt-in); `concept` last, after a portable key scheme is agreed.
- B: all four at once.
- C: keep the scope; only the statement (done).

Default if unanswered: **C** — nothing beyond the statement is implemented. Each step of A needs tests
in `history_export_r6_test.go` style (keys, omitted vs absent, preview same/new/conflict, privacy walk
R6-WB-024 extended to the new kinds).

## Step 1 of option A (R6-20261122-w7, lane wbnext) — 按推荐，待 owner 确认

### Decision record

| | |
| --- | --- |
| Question | Which families does the portable export carry beyond the four of v1.2.0? |
| Options | A stepwise (entries + vocabulary first) / B all four / C statement only |
| Trade-offs | see "Options" above: A adds the source of truth first and keeps every learner text opt-in; B is larger and needs a portable Concept key now; C keeps the gap |
| Recommendation | A (OWNER-DECISIONS-v1.2 row 10) |
| Default taken | **A, step 1**: `entry` and `vocabulary_term`, each section opt-in; entry texts a further opt-in. Analyses and Concepts are not started |
| Undo | drop the wbnext W4 commit: the format stays `learning_history_export_v1`, so files written meanwhile still preview on the older reader |

### Plan (WBN-005)

1. **Format version.** The format name stays `learning_history_export_v1`; the header gains `"revision": 2`.
   A header without `revision` is revision 1 (every file written before this step). Renaming the format would
   make every deployed reader call new files `unreadable`; a revision inside v1 keeps them readable.
2. **Each new section is opt-in, and entry bodies a second opt-in.** Query `entries=true`, `vocabulary=true`,
   `entry_texts=true` (only together with `entries=true`; alone it is a 400); CLI `-entries`, `-vocabulary`,
   `-entry-texts` (implies `-entries`). The header's `included` names all three; `parts` says whether this server
   can read each family. Why opt-in for the sections themselves: the export page (not changed in this step, no new
   message keys) says "Not exported: your everyday questions, … and saved vocabulary"; with the sections opt-in
   that sentence stays true for everything the page downloads. Showing the new options on the page needs new
   message keys (requested in the wbnext handoff, NOTES-FOR-i18n).
3. **`entry` records** (every learning entry, current state; entries are immutable):
   `key` `entry:capture:<capture_id>` for a captured entry, otherwise `entry:created:<created_at RFC 3339 nano>`
   (`#2`, `#3` … on a tie, in ID order) — never a row ID; `ref` `entry:<id>` (this server only); `capture_id`
   (`null` when none); `created_at`; `original_input` / `original_context` with `_state`
   `included`/`omitted`/`absent`. Mistake Notebook records keep their own `notebook_record` lines.
4. **`vocabulary_term` records** (currently saved terms, current state, no mark history):
   `key` `vocabulary:concept:sha256:<SHA-256 of the Concept's identity signature>` (signatures are portable
   between databases; IDs are not); `ref` `vocabulary:concept:<id>`; `concept` {`target`, `pedagogical_intent`,
   `scope`, `identity_schema_version`}; `concept_state`; `first_saved_at`, `saved_at`; `examples`
   [{`entry_key`, `extraction_version`}] (the portable key of each example's learner record; no unit or row IDs).
   The Concept's identity is curated wording, not learner text, so it is not behind `entry_texts`.
5. **Compatibility.** Old reader (v1.2.0) on a revision-2 file: the integrity check covers every record line, so
   the file is `complete`; it has no rules for the new kinds, so their lines show as `new` with nothing compared;
   nothing breaks and nothing is written (checked by running the v1.2.0 reader code on a revision-2 file).
   New reader: compares `entry` (`capture_id`, texts when both sides carry them) and `vocabulary_term`
   (`concept`, `examples`); reports `revision` and `uncompared_kinds` (kinds in the file it has no rules for,
   e.g. a later revision's), additively. A revision-1 file previews exactly as before.
6. **Integrity rules unchanged.** Footer count + SHA-256 over every record line, new kinds included: a changed,
   removed or added `entry`/`vocabulary_term` line makes the file `corrupted`/`truncated` and every line
   `untrusted`. The CLI still writes both files or neither, never overwrites, and never exports audio or
   credentials (`audio`/`credentials` remain a 400).
7. **Code.** `internal/application/history_export.go` (records, header, preview, text copy);
   `internal/domain/history_export.go` (new: the two read shapes); `internal/storage/sqlite/history_export_reads.go`
   (new: two read-only queries as methods of the entry repository the service already receives, found through an
   optional interface — so `cmd/server/main.go` is not edited); `internal/transport/http/history_export.go`
   (the three query options, `revision`/`uncompared_kinds` in the preview JSON); `internal/historyexport` +
   `cmd/history-export` (flags, usage). No migration, no new route, no UI change.
8. **Tests.** Round trip (export → preview: all `same`), each opt-in on/off (omitted vs absent vs included,
   section absent from the file when not asked), entry key without capture and on a tie, old (revision-1) file,
   v1.2.0 reader on a revision-2 file, tampered/removed new-kind line → `untrusted`, `entry_texts` alone → 400,
   CLI flags → query, SQLite reads against a migrated temporary database.
