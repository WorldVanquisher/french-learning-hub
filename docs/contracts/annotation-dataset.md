# Annotation authority, dataset and quality report

Contract for M11-A effective annotation authority, M11-B Inspector, M11-C dataset, M11-D quality report.
Moved unchanged from `AGENTS.md` (lines 175–185 before the split); only headings changed.
The rules in `AGENTS.md` apply as well.

## M11-A through M11-D

- M11-A is the read-only effective annotation authority; M11-B exposes it through
  the Inspector API/UI, and neither creates annotation authority.
- M11-C exposes the versioned, current-extraction-only
  `concept_annotation_dataset_v1` JSON/NDJSON dataset. It consumes M11-A and does
  not reconstruct annotation semantics from history.
- M11-D exposes the read-only `concept_annotation_quality_report_v1` at
  `GET /annotation-dataset/v1/quality`. It consumes M11-C only, reports structural
  errors, human-supervision inventory, sorted provenance distributions, and
  grouping/leakage risk. Warnings do not invalidate the report.
- These milestones do not declare universal training eligibility, create splits,
  compute retrieval metrics, train models, or implement retrieval.
