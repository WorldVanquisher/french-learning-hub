# R6-WB-038: learner reports of errors in authored content — design only

Status: **design; nothing implemented** (a stored report needs a migration number from the owner).
Lane workbooks, run R6-20261122.

## The case

A learner practising an authored item (listening script question, reading question, mock-exam item,
writing or speaking prompt, workbook study pack) thinks the item is wrong: the keyed answer, an
ambiguous question, a typo, evidence that does not support the answer, a bad Chinese explanation, a
line the script does not contain. Today there is no way to record it except a Mistake Notebook capture,
which is the learner's own mistake, not the content's.

## What a report records (`content_error_report_v1`)

| Field | Type | Source | Notes |
| --- | --- | --- | --- |
| `report_id` | UUID | client | idempotency: a resend returns the stored report |
| `surface` | `listening_script` / `reading` / `exam` / `writing_prompt` / `speaking_prompt` / `study_pack` | client | where it was seen |
| `pack` | `{pack_id, version or fingerprint}` | server, from the stored item | e.g. `flh_listening_script_pack_v1`, `pack_fingerprint` |
| `item` | `{record_id, item_id, revision}` | server | stored record + authored item id (`u05-l04`) + script/passage revision the learner saw |
| `item_sha256` | hex | server | content hash of the exact frozen item shown (exam items already have one) |
| `category` | `wrong_key` / `ambiguous` / `not_in_source` / `typo` / `explanation` / `translation` / `other` | learner | one choice |
| `note` | text ≤ 1,000 chars | learner | private learner text; never sent to a model |
| `learner_answer` | text, optional | learner, opt-in tick | like `source_ref.attempt` |
| `ui_locale`, `explanation_language` | | client | what was on screen |
| `created_at` | RFC 3339 | server | |

The server resolves `pack`, `item`, `item_sha256` from what it stores (like `MistakeSourceResolver`),
so a report can never point at an item that was not shown; an unknown item is 422.

## Where it is stored (options for the owner)

| Option | Pros | Cons |
| --- | --- | --- |
| **A (recommended)** append-only table `content_error_reports` (+ `UNIQUE(report_id)`), migration number allocated by the owner | durable, exportable, the authoring tools can read it | a migration (gate applies) |
| B a capture (`learning_capture_v1`, `source: content_report`) | no migration | mixes content feedback into learner records, Concepts and Review Today |
| C no storage: "Copy report" puts the JSON on the clipboard | nothing to migrate | lost unless the learner pastes it somewhere |

Recommendation: **A**, with C as the interim UI if the owner wants the button before the migration.
Default if unanswered: nothing is built.

## How it is used

- `GET /content-reports` (private) and an NDJSON export; `python3 -m flh_workbooks report --reports FILE`
  lists them against the current pack: still present / already fixed (fingerprint changed) / item gone.
- A report never changes content, answers, scores, notebook records, Concept authority or the pack; a
  correction is an authoring change (pack revision, `script-update`), reviewed like any other.
- Never in the public demo (not allowlisted; table empty in artifacts). Never sent to a provider.
- i18n: new UI text in both catalogs (namespace `contentReport`).
