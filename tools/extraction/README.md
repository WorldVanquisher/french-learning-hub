# tools/extraction — knowledge-extraction data, evaluation and training preparation

Offline tooling for the `knowledge_extraction_v2` extractor
(`internal/extractor/openai.go`). It changes nothing in the product: the live
extractor, its prompt, schema and routing are untouched.

| Piece | Where | What it does |
|---|---|---|
| Policy | `ANNOTATION_POLICY.md` | task boundary, labelling rules, error codes, human review rubric |
| Boundary cases | `authoring/boundary_a.py`, `boundary_b.py`, `build_boundary.py` | 80 hand-written decisions with rationales |
| Training candidates | `authoring/bank_train_*.py`, `zero_bank.py`, `generate_train.py` | 1,200 synthetic candidates from 122 learning points, quarantine for ambiguous items |
| Evaluation candidates | `authoring/bank_eval.py`, `generate_eval.py` | 200 held-out candidates from a separate bank and separate scenario formats |
| Production render/validate | `cmd/extraction-render` (Go) | the exact production request; production parsing and validation of any output; a capped, confirmed baseline `run` of the configured extractor |
| Checks and evaluation | `flh_extraction/` | records, duplicates, splits and leakage, manifests, provisional automatic matching with human-judgment override, SFT records, prediction, training |
| Failure-mode audit | `flh_extraction/audit.py` (`audit`) | training data counted by over/under-splitting, duplicates, false premises, abstention cues, bilingual drift and unsupported claims, with examples (HEURISTIC) |
| Increment v2 | `authoring/bank_increment_v2.py`, `generate_increment.py`, `increment_v2_rule_based.json`; `flh_extraction/increment.py` (`increment-check`) | 182 targeted candidates (misconceptions, wrong explanations, production-style abstention and counter-shortcut records, splitting boundaries) reusing training points; validation against base, evaluation and boundary data |
| Quality report | `flh_extraction/quality.py` (`quality`, `quality-compare`) | structural validity with parse diagnostics, unit counts, split/merge, abstention, grounding and bilingual fidelity, each labelled exact / heuristic / human |
| Probes and controls | `flh_extraction/probe.py` (`probe`), `controls.py` (`control-matrix`) | the frozen evaluation as the production analyzer presents it (`rb`, `swap`; never training data); controlled failures showing what each metric catches |
| Review and promotion | `flh_extraction/review_packet.py` (`review-packet`), `promotion.py` (`promotion-check`), `review/` | a 25-item prioritized packet (v2) and a 19-item expansion with a rubric and one example per label (v3); pre-registered promotion criteria as PASS / FAIL / PENDING |
| Cue challenge slice | `authoring/bank_challenge_v1.py`, `generate_challenge.py`, `challenge_v1_rule_based.json`; `flh_extraction/challenge.py` (`challenge-check`) | 32 groups × 3 cue variants (96 records, evaluation only): the learner text and reference stay fixed while category and explanation change; group-level splits; validator and leakage checks |
| Comparison | `flh_extraction/comparison.py` (`shortcut-repro`, `account`, `parsing-fixture`), `paired.py` (`paired-consistency`, `paired-demo`), `matrix.py` (`comparison-slice`, `comparison-matrix`, `compare`), `decision.py` (`decision-report`) | the category-shortcut reproduction with confusion counts; one status per reference row (nothing dropped); paired consistency with its components; the pinned three-system matrix; the pre-registered decision (PENDING / NO_WINNER / winner) |
| Packaging and assets | `flh_extraction/packaging.py`, `scripts/check_model_assets.py` | installed stack vs `requirements-train.txt` (the SageMaker entry refuses a stale image); exact presence and hashes of the pinned tokenizer and weight files, with the owner command |
| Reviewer sample | `flh_extraction/review_sample.py` (`review-sample`, `review-agreement`, `export-check`), `review/review-sample-v1.*`, `REVIEW_SAMPLE_V1.md` | a frozen 35-item sample of the held-out references (documented selection rule); a rubric that asks about learning intent and wording separately, with positive and negative examples; disputed items stay unresolved until a person decides; a privacy check for reviewer exports. Offline only |
| Review sheet and experimental report | `flh_extraction/review_sheet.py` (`review-sheet export/import`), `review/REVIEW_SHEET_V1.csv` + `.md`; `flh_extraction/experimental_report.py` (`experimental-report`) | a spreadsheet for the reviewer sample with intent, evidence and wording apart (open disputes labelled; a verdict with blank answers is refused); a DRAFT report beside `decision-report` that can never issue a production GO and needs explicit human false-claim, unsupported-unit and bilingual evidence (missing evidence is PENDING). Offline only |
| Reviewer evidence and one-record fixture | `flh_extraction/reviewer_evidence.py` (`reviewer-queue`), `fixture_one_record.py` (`one-record-fixture`), `fixtures/one_record_v1/` (`fixture.json`, `expected.json`, `CONTRACT.md`) | per-unit reviewer evidence bound to each output by hash (source raised by this record, claim true, Chinese the same); the experimental report (v1) needs it for a preference: a missing review is PENDING, an explicit `no` excludes the system. A synthetic fixture around one learning record shows the outputs every automatic report accepts (false claim, Chinese drift) and how reviewer evidence rejects them. Offline only |
| Evidence review | `flh_extraction/evidence_review.py` (`evidence-review`), `fixtures/evidence_review_v1/` | each predicted unit beside a bounded excerpt of its source (SHA-256, never the full text). Classes: malformed record, missing evidence, unsupported, evidence only in the explanation, anchored, conflicting evidence. Coverage per kind; a deterministic A-vs-B comparison of added, removed and reclassified units, where only new regressions count; the FLH-154 F1 expected failure is listed apart; paginated. HEURISTIC location: claim truth needs a human. Offline only |
| Practice prototype (Extraction 2.0, PROTOTYPE) | `flh_extraction/practice.py`, `packet.py`, `practice_workflow.py` (`practice …`), `fixtures/practice_v1/`, `practice_prompts/`, `PRACTICE.md` | one French question and its evidence → a draft with exact-quote grounding beside each statement (supported / uncertain / unsupported / generated; the evidence-review heuristic shown beside it) → learner approve / reject / correct (append-only, carried across source revisions only while unchanged) → explain, choose and produce practice with hidden answers, accepted variants and self-check → study / tutor packets (Markdown + JSON from one source; rubrics only by explicit choice; privacy gate) → read-only preview of an agent's returned proposals. Extraction 2.1 (`practice_flow.py`): a review that batches supported items and new practice examples (unsupported, uncertain and revised items stay one by one), 9 → 3 steps to the first practice; a second contrast (savoir / connaître); packet v2 with the last confusion, the next exercise and what changed since the previous agent session; `accept` for one agent correction; a sealed synthetic Workbooks bundle (`fixtures/practice_v1/workbooks/`, `verify.py`). Extraction 2.2 (`practice2 …`; `review2.py`, `practice22.py`, `exercises.py`, `portable.py`, `recall.py`, `feed2.py`, `feed_compat.py`, `storage_rt.py`, `storage_check.py`, `practice_flow22.py`): quote vs paraphrase, word cues and conflicts kept out of batches, material changes and no silent reactivation across revisions, resumable batches; agent exercise proposals approved or rejected by the learner; packet v3 for any agent (minimal variant, omissions); a delayed recall probe; feed additions and a storage round trip for Workbooks (`fixtures/practice_v1/workbooks2/`). Offline, synthetic data, no migration |
| Private extraction service (Extraction 3, PROTOTYPE) | `flh_extraction/service.py`, `Dockerfile.service`, `SERVICE.md`, `scripts/app_workflow.py`, `scripts/service_examples.py`, `fixtures/service_v1/` | the practice pipeline (grounding, 2.2 review, feed, agent-return preview) over private HTTP (`flh_extraction_service_v1`): versioned envelope and contract header, bounds, 14 result codes, deployment identity, readiness self-check, counters; stdlib-only image; FLH capture → service workflow rehearsal; payload examples for Runtime and Workbooks. Rules only, no model, no provider call |
| R4: runtime, grounding, loop, agent exchange (PROTOTYPE) | `flh_extraction/r4corpus.py` + `scripts/r4_corpus.py` (`fixtures/r4_v1/corpus`, frozen `baseline/`, `current/`); `scripts/runtime_rehearsal.py`, `scripts/service_bench.py`; `flh_extraction/grounding_quality.py` (`fixtures/r4_v1/quality`); `scripts/r4_lifecycle.py` (`fixtures/r4_v1/lifecycle`); `flh_extraction/loop.py` + `scripts/r4_loop.py`; `flh_extraction/exchange.py` + `scripts/r4_exchange.py`; `flh_extraction/feed_interop.py`; `flh_extraction/leakage.py` + `experiments/`; `LOOP.md` | a synthetic corpus through evidence, pending review, revision, withdrawal and restoration with a frozen baseline report. A container rehearsal: identity, contract, limits, logs, restart without state, outage recovery and teardown; cold and warm latency and peak memory. Four deterministic grounding systems are compared on annotated French cases (paraphrase, negation, accents, lexical overlap); proposed checks only ever add a review. Replay, correction and restoration provenance, with byte-identical CLI and HTTP feeds. `flh_learning_loop_v1`: attempt first, revisit, retention keep or discard. `flh_agent_context_v1` / `flh_agent_corrections_v1`: an exercise-scoped packet, agent-neutral Markdown, a preview that never applies, and recovery commands. A merged-Workbooks feed mirror and an open reason-code rule. A pre-registered answer-leakage experiment. Offline, synthetic, no model |
| Cross-subject units (2026-11-21, PROTOTYPE) | `flh_extraction/units.py`, `unit_eval.py`, `unit_handoff.py`, `unit_practice.py`; `scripts/xsubject.py`, `scripts/xsubject_catalog.py`, `scripts/model_readiness.py`; `fixtures/xsubject_v1/`; `UNITS.md` | Source → evidence → recall for any subject (music theory and chemistry in English, French as the control) through the normal `practice2` CLI. Delivers:<br>• `flh_learning_units_v1`: exact spans, source fingerprint, run key, claim and evidence keys, review reasons, span-supported recall that refuses leaks<br>• a review inbox<br>• the source contract v2 (subject, language, scope, explicit spans, extensions)<br>• deterministic revision comparison and rerun status<br>• contradictions with both evidence trails<br>• a gold-set evaluation with counts and denominators<br>• portable Claude Code / Codex handoffs with citations and follow-up revisions<br>• practice prompts of four recall types with tolerant grading<br>• privacy gates<br>• a generalisation corpus with a frozen split and failure analysis<br>• model readiness. Offline, synthetic, no model |
| Comparison pipeline | `scripts/comparison_pipeline.sh`, `COMPARISON_RUNBOOK.md` | regenerates every comparison artifact offline and deterministically; owner steps, what is measured and what is pending |
| Profile verification | `scripts/verify_profile.py`, `configs/qwen3.5-4b-851bf6e8.sha256` | the profile against the checkpoint's own small files: template, text-level masking, LoRA targets on real weight names; token-level with a tokenizer |
| Model profiles | `flh_extraction/models.py` | the only model-specific wiring: base model, pinned revision, loader, chat-template options, LoRA targets. Default candidate `Qwen/Qwen3.5-4B` (Qwen3-1.7B superseded, never run) |
| Training | `flh_extraction/train.py`, `sagemaker_entry.py`, `Dockerfile`, `requirements-train.txt`, `configs/` | SFT with answer-only loss through a model profile; SageMaker train and predict modes |
| Untuned baseline | `scripts/untuned_baseline.sh`, `scripts/select_eval_subset.py`, `flh_extraction/categories.py` | one command: fixed 50-item frozen-eval subset → predict → production validator → harness → schema validity, unsupported claims, abstention and splitting reported separately |
| AWS interface | `deploy/aws/sagemaker-extractor/` | bounded job templates (incl. `predict-base` without an adapter), renderer, IAM templates, `build_readiness.py` and `readiness/` (manifests, six rendered jobs with unique names, readiness checks, comparison matrix, experiment manifest, sequence, criteria); prepared, never launched |
| Runbook | `TRAINING_RUNBOOK.md` | the experiment, its gates, owner commands and cost bound |

Every generated record is `origin: synthetic`, `review_status: unreviewed`,
`label_status: machine_authored_unreviewed`. Nothing is gold until a human
reviewer accepts it (`authoring/build_review_queue.py`). Confidence values
follow an authoring convention and are not calibrated.

Evidence review on the synthetic fixture (A accepted, B rejected; conflicting
evidence and a unit without locatable evidence included):

```sh
python3 -B -m flh_extraction evidence-review --refs fixtures/evidence_review_v1/refs.jsonl \
    --a fixtures/evidence_review_v1/result-a.jsonl --b fixtures/evidence_review_v1/result-b.jsonl [--limit 50 --page 1] [--json OUT --md OUT]
```

The report names its inputs by SHA-256. For this fixture they are:
- `refs.jsonl` `49933ba3…25ad4da`;
- `result-a.jsonl` `aefb1253…04ef78b`;
- `result-b.jsonl` `22a9a4d2…9f89ad7`.

The same files give the same report; `tests/test_evidence_review.py` pins its counts.

```sh
python3 -B -m unittest discover -s tests -t tests     # the closing line gives the counts of this run
```

The counts are not written here: they change whenever a test is added, and a stale number misleads.
Read them from the run itself (`Ran N tests`, `OK (skipped=…, expected failures=…)`), or from the
summary table of `python3 -B scripts/ci/python_suites.py --hermetic` (extraction row) at the
repository root. Two kinds of non-pass are expected:
- skips that need `TINY_SFT` and torch (backend, SageMaker-layout dry run);
- one expected failure that records a known evaluate/quality discrepancy (FLH-154 F1).

Contract helpers kept beside the tests:
- `python3 -I -B scripts/units_go_parity.py --check`: the Go reader of `flh_learning_units_v1`
  (`internal/learningunits`) judges the same documents as `validate_units`. `--write` refreshes its
  cases after a units change; `tests/test_units_go_parity.py` fails while they are stale.
- `python3 -I -B scripts/prototype_fixtures.py check`: the workbench practice prototype's GENERATED
  modules are intact (every embedded document re-hashed) and equal a fresh build from the sealed
  handoffs. Where the sealed handoffs are absent (CI, another machine) it prints "rebuild skipped",
  runs the hash check only and exits 0; on the NAS that holds them, add `--require-rebuild` so a
  missing handoff fails (exit 3). `build --out NEW_DIR` regenerates them for the Workbooks lane to
  adopt; it never writes `web/`.

## Generated data (not committed)

The datasets are generated, deterministic outputs and are not stored in the
repository. Regenerate them from `authoring/` (fixed seed 20261110):

```sh
cd tools/extraction/authoring
python3 -B build_boundary.py OUT/boundary     # boundary_cases_v1.jsonl (80)
python3 -B generate_train.py OUT/train        # candidates.jsonl (1,200) + quarantine.jsonl (7)
python3 -B generate_eval.py  OUT/eval         # eval_candidates.jsonl (200)
python3 -B generate_increment.py OUT/inc     # increment_candidates.jsonl (182), uses increment_v2_rule_based.json
```

Expected SHA-256 (verified by regeneration on 2026-11-10):

```text
5960b48a3f0832afb752cefcf37c45ed7a9800ddcf0ff27e143d0e6faff92edc  boundary/boundary_cases_v1.jsonl
8ec9b1724340ad3cd96fcac822290df694def3e8a749e6d4c9b87165b690b59a  train/candidates.jsonl
98e8e58187022a7c8d5ca08da0ba2d8d27cf119cf161c53b61c3acc066bdca66  train/quarantine.jsonl
99602feba1cd13f526ad9530888ab2d57d7807beadfd1692be7536b78ecfe32a  eval/eval_candidates.jsonl
5a40c6e723adfdf9f097e89d5afc68438c143e475518466da86ca73b05ed6655  inc/increment_candidates.jsonl   (2026-11-12)
```

The increment's rule-based fields come from the production default analyzer
(`extraction-render analyze`), frozen in `authoring/increment_v2_rule_based.json`;
`generate_increment.py --analysis-requests` and `--freeze` regenerate them.

Then run `python3 -m flh_extraction check` (splits and leakage) and `manifest`
before any training or evaluation. A hash mismatch means the inputs changed.
