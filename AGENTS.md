## Project Overview

This repository contains a personal French-learning knowledge service and an
engineering portfolio project. It preserves learner-authored records, produces
versioned interpretations and extraction evidence, and supports auditable human
organization of KnowledgeUnits into durable KnowledgeConcepts.

The current priority is a usable, reproducibly released service: complete daily
workflows, backend correctness, maintainable UI, deployment and recovery.
Preserve existing data and research capabilities. Model training and new
retrieval experiments are deferred until the operational baseline is reliable.
Prefer simple, testable implementations over speculative platform architecture.

## Current Stage

The application is a single Go HTTP service backed by SQLite, built up in
incremental milestones. Implemented so far:

The feature list is the table under Feature Contracts below.

Inspect the repository before proposing changes; do not assume planned
directories, frameworks, services, or database schemas exist until confirmed.

## Feature Contracts

Each implemented feature's contract (its rules, invariants and boundaries) lives in
`docs/contracts/`, one file per feature, moved there unchanged from this file.
Those files are not loaded automatically: before changing a feature's code, tests,
migrations, configuration or documentation, read its whole contract file below.
A change that touches several features needs each of their contracts. When no row
fits, read `docs/contracts/README.md`.

| Contract | Read before changing |
| --- | --- |
| [`entries-analysis.md`](docs/contracts/entries-analysis.md) | `/entries`, `/analyses`, `/learning-records`; `internal/analyzer`; Entry/Analysis/Feedback/inventory code; `RecordsBrowser*`; migrations 001–003 |
| [`captures.md`](docs/contracts/captures.md) | `/captures`; `cmd/capture`, `internal/captureclient`; migration 004 |
| [`knowledge-extraction.md`](docs/contracts/knowledge-extraction.md) | `/entries/{id}/extractions`, `/extractions`, `/knowledge-units/{id}/admission*`, `/entries/{id}/current-extraction`; `internal/extractor`; migration 005 |
| [`concept-resolution.md`](docs/contracts/concept-resolution.md) | `/concepts`, `/knowledge-units/{id}/concept-*`, `/reviewable-units`, `/annotation-operations`; `internal/transport/http/concept*.go`, `internal/storage/sqlite/concept_repository.go`, `annotation_operation*`; Concept Review UI; migrations 006–009 |
| [`annotation-dataset.md`](docs/contracts/annotation-dataset.md) | `/effective-annotations`, `/annotation-dataset/v1*`; `internal/transport/http/annotation_dataset*.go`, `effective_annotation*`, `web/src/pages/AnnotationInspector*` |
| [`retrieval-evaluation.md`](docs/contracts/retrieval-evaluation.md) | `/retrieval-evaluation/v1`, `/retrieval-comparison/v1`; `concept_*retriev*`, `ConceptRetrieverRegistry`; `internal/transport/http/retrieval_*.go`, `web/src/pages/ExperimentDashboard*` |
| [`knowledge-library.md`](docs/contracts/knowledge-library.md) | `/knowledge-library/concepts*`, `/knowledge-library/units/{id}/source`; `internal/transport/http/knowledge_library*.go`, `web/src/pages/KnowledgeLibrary*`; `scripts/demo/flh034/` |
| [`semantic-search.md`](docs/contracts/semantic-search.md) | `/knowledge-library/semantic-search`, `/knowledge-library/hybrid-search`; `cmd/semantic-index`, `internal/vectorindex`, `internal/embedding`, `hybrid_search*`, `tools/embedding/`; migrations 010–011 |
| [`release.md`](docs/contracts/release.md) | `Dockerfile`, `compose*.yaml`, `.dockerignore`, `cmd/server` serving flags, `/healthz`, `/readyz`, `internal/transport/http/body_limit*.go`, `scripts/release/`, `scripts/daily/`, `docs/RELEASE.md`, `docs/QUICKSTART.md` |
| [`sign-in.md`](docs/contracts/sign-in.md) | `/auth/*`, `FLH_AUTH_*`, `internal/clientauth`, `compose.auth.yaml`, the auth gate, `internal/tenancy` |
| [`demo-processes.md`](docs/contracts/demo-processes.md) | `LISTEN_HOST`; `scripts/demo/` launchers, `proc_guard.py` |
| [`public-demo.md`](docs/contracts/public-demo.md) | `internal/publicdemo`, `public_demo*.go`, `web/src/demo/`, `web/src/PublicDemoApp.tsx`, `scripts/demo/flh073/`, `docs/PUBLIC_DEMO.md` |
| [`aws-demo.md`](docs/contracts/aws-demo.md) | `deploy/aws/`, `docs/AWS_DEMO.md`, `scripts/validation/flh084/` |
| [`workbench-ui.md`](docs/contracts/workbench-ui.md) | `web/src/i18n/`, any new UI text, `web/src/theme.tsx`, `web/src/theme-endfield.css`, `web/src/workspace.*`, `web/src/portal.*` |
| [`bilingual-explanations.md`](docs/contracts/bilingual-explanations.md) | `explanation_en/_zh`, `statement_en/_zh`, analyzer/extractor prompts and decoders, Explanation-language preference; migration 012 |
| [`concept-suggestions.md`](docs/contracts/concept-suggestions.md) | `/concept-suggestion-runs*`, `/concept-suggestion-items/{id}/confirm`; `internal/suggester`, `internal/transport/http/concept_suggestion*.go`, `web/src/pages/ConceptSuggestions*`; migration 013 |
| [`recall-practice.md`](docs/contracts/recall-practice.md) | `web/src/pages/RecallPractice.tsx` |
| [`prior-questions.md`](docs/contracts/prior-questions.md) | `/prior-questions`; `internal/application/prior_questions*.go`, `internal/transport/http/prior_questions*.go`, `web/src/components/PriorQuestions*` |
| [`listening.md`](docs/contracts/listening.md) | `/listening/*` (except scripts), `cmd/listening-pull`, `internal/listening`, `LISTENING_*`, `internal/transport/http/listening.go`, `listening_daily*.go`, `web/src/pages/Listening.tsx`, `ListeningDaily.tsx`, `web/src/pages/listening/`, `Dictation*`, `web/src/components/AccentBar*`, `web/src/pages/dictation/`, `web/src/speech/`, `scripts/daily/systemd/`; migrations 014–015 |
| [`listening-scripts.md`](docs/contracts/listening-scripts.md) | `/listening/scripts/*`, `/listening/materials/{id}/script-update`, `internal/listening/pack/`, `internal/transport/http/listening_script*.go`, `listening_revision_studio*`, `web/src/pages/ListeningScripts*`, `ListeningRevisions*`, `RevisionStudio*`, `tools/workbooks/`; migration 021 |
| [`reading.md`](docs/contracts/reading.md) | `/reading/*`, `internal/reading`, `internal/transport/http/reading*.go`, `web/src/pages/Reading*`, `web/src/pages/reading/`, `READING_PROVIDER`; migration 016 |
| [`writing.md`](docs/contracts/writing.md) | `/writing/*`, `internal/writing`, `internal/transport/http/writing*.go`, `web/src/pages/Writing*`, `WRITING_PROVIDER`; migration 017 |
| [`speaking.md`](docs/contracts/speaking.md) | `/speaking/*`, `internal/speaking`, `internal/transport/http/speaking*.go`, `web/src/pages/Speaking*`, `speakingRecorder.ts`, `SPEAKING_*`, `tools/speaking/`; migration 018 |
| [`review-today.md`](docs/contracts/review-today.md) | `/review-today`, `/learning-week`, `web/src/pages/ReviewToday*.tsx`, `NotebookPractice.tsx`, `practiceDraft.ts`, `LearningWeek*`, `internal/transport/http/review_today*.go`, `learning_week.go`, `scripts/demo/review_today/` |
| [`practice-prototype.md`](docs/contracts/practice-prototype.md) | `web/src/prototype/`, `scripts/validation/practice_feed/`, `scripts/validation/extraction_practice/` |
| [`history-export.md`](docs/contracts/history-export.md) | `/learning-history/*`, `cmd/history-export`, `internal/historyexport`, `web/src/pages/HistoryExport*` |
| [`obsidian-export.md`](docs/contracts/obsidian-export.md) | `cmd/obsidian-export`, `internal/obsidianexport` |
| [`mistake-notebook.md`](docs/contracts/mistake-notebook.md) | `source_ref`, `/mistake-notebook/*`, `MistakeSourceResolver`, `internal/transport/http/notebook*.go`, `web/src/pages/MistakeNotebook*`, `NotebookPractice*`, `retryDiff*`, `ConceptKinds.tsx`, `LearningHome.tsx`; migration 019 |
| [`invite.md`](docs/contracts/invite.md) | `scripts/invite/`, `docs/INVITE.md`, `docs/invite/` |
| [`mock-exam.md`](docs/contracts/mock-exam.md) | `/exam/*`, `internal/exam`, `internal/transport/http/exam*.go`, `web/src/pages/MockExam*`; migration 020 |
| [`README.md`](docs/contracts/README.md) (no contract file yet) | `/vocabulary*`, `vocabulary*`, `FLH_MIGRATE`, `cmd/flh-migrate`, `internal/storage/sqlite/migrate_gate.go` |

## Design Priorities

1. Preserve original learning questions without information loss.
2. Keep AI-generated metadata separate from original user data.
3. Keep every workflow complete from input to persistent storage.
4. Preserve history: prefer append-only, versioned records over in-place edits.
5. Add higher-level features (review generation, scheduling) only after the
   layers they depend on work reliably.

## Core Data Principles

Every learning record should preserve:

* Original user input
* Original surrounding context
* Creation and update timestamps
* Detected learning category
* AI-generated explanation
* Confidence or uncertainty metadata
* Corrections and later review history

The original user input is the source of truth.

AI classifications and explanations are editable metadata. They must never
replace or silently rewrite the original record. Human corrections and feedback
are stored as additional immutable records, never by mutating the analysis they
refer to.

## Architecture Principles

* Keep HTTP transport, business logic, persistence, and AI integration separate.
* HTTP handlers must not contain direct database logic.
* AI output must be validated before storage.
* Database schema changes must use explicit migrations.
* Prefer stable core tables plus extensible metadata over uncontrolled
  AI-generated schema changes.
* Do not introduce distributed services, Kubernetes, event buses, or complex
  agent orchestration unless a demonstrated requirement justifies them.
* Prefer standard libraries and mature dependencies.
* Keep components replaceable through small interfaces.

## Development Workflow

For non-trivial tasks:

1. Inspect relevant working-tree files and task context without Git/GitHub commands.
2. Explain the existing behavior and constraints.
3. Propose a concise implementation plan.
4. Identify exact files that will be created or modified.
5. Implement only the requested scope.
6. Format changed files.
7. Run relevant tests.
8. Report changed files, commands executed, test results, and unresolved risks.

For small and obvious fixes, proceed after inspecting the affected files.

## Agent Roles and Coordination

These are task-assignment defaults, not claims about model capability. The human
owner may override them for an explicitly scoped task.

* **Claude Code owns large tasks:** cross-layer features, substantial refactors,
  daily-use workflow changes, release/deployment work, and integration of a
  coherent milestone. Before implementation, inspect the relevant code, agree on
  contracts, and divide the task into reviewable steps with acceptance criteria.
  Large scope does not authorize unrelated changes or a whole-repository rewrite.
* **Codex owns small, bounded tasks:** focused bug fixes, validation, targeted
  tests, documentation corrections, and isolated helpers. Codex also performs
  bounded sanity checks and independent reviews of Claude's changes.
* Either tool may review the other's work. A review assignment is read-only
  unless the human owner explicitly transfers implementation ownership.
* Claude Code backed by Kiro credits and Claude Code backed by a personal
  subscription are separate sessions of the same role. Neither is automatically
  a coordinator or entitled to edit the other's files. Provider configuration and
  credentials stay outside this repository.

### One writer by default

One shared working tree has one implementation owner at a time. Other agents
may inspect files and report findings, but must not edit, run mutating formatters,
install dependencies, regenerate code, or update snapshots in that working tree.
Use read-only checks or isolated temporary output; defer checks that would
rewrite shared outputs until the implementation owner finishes.

Before modifying files, every implementation task must identify:

1. Task ID or descriptive name and acceptance criteria.
2. Implementation owner and provided working directory.
3. Exact files or bounded directories it owns.
4. API, schema, and shared-file dependencies.
5. Validation commands and isolated test database/output locations.

If ownership is missing or ambiguous, inspect and propose the scope first;
do not start a second writer. Do not take over an active task merely because its
owner is waiting, slow, or has hit a usage limit.

### Parallel work and shared contracts

* Prefer separate working copies prepared by the human owner for concurrent
  implementation. Different machines do not isolate a shared NAS-mounted folder.
  Agents must not create branches/worktrees themselves.
* The human owner must confirm disjoint file ownership and compatible contracts
  before parallel edits. Never have two agents edit the same file concurrently,
  including this document and task-status files.
* Schema/migration allocation, shared domain types, HTTP DTOs, API client types,
  dependency manifests/lockfiles, global configuration, Makefile and CI changes
  require one designated owner. Agree on these before dependent implementation.
* Migration numbers are allocated only by the human owner, in the round plan that
  assigns the implementing task (number, file name, owning lane). A lane never takes
  a number by writing `migrations/0NN_*.sql` first, and a proposal names the number
  it asks for as "proposed". A reserved number does not exist until its file merges;
  documents say "reserved", not "used". (R6-WB-009: 022 was taken by vocabulary while
  practice storage still proposed it.)
* If a task needs another owner's file or a contract change, report the dependency
  and continue independent in-scope work. Do not make a competing edit.
* Do not run repository-wide formatting, auto-fixes, dependency upgrades, or
  generated-file updates while another implementation task is active.
* Tests use separate temporary databases, output directories and ports. Never
  share a writable test database or mutate the user's daily database.
* Temporary discussion belongs in per-task notes under docs/plans/ when useful;
  a note's file has one owner. Do not invent a shared editable lock file as a
  guarantee of mutual exclusion.

### Handoff and review

The implementation owner reports the modified files, contract changes,
validation evidence, pending work and known risks, then stops editing before
ownership transfers. The receiving agent rereads the current files and must not
overwrite newer work using a stale snapshot.

Review findings must name the affected location, concrete failure scenario,
impact and suggested verification. Report findings instead of silently patching.
The implementation owner fixes valid findings and runs relevant checks.
The human owner integrates separate copies and owns all Git/GitHub operations.
After integration, validate the combined working tree; separate passing checks
alone do not prove integration correctness.

Do not spawn further coding agents, expand file ownership, or start an unattended
multi-agent loop unless explicitly requested for that task.

## Working Rules

* Never claim a command or test passed unless it was actually executed.
* Do not silently modify unrelated files.
* Do not delete user work merely because another structure seems cleaner.
* Do not place credentials, tokens, account data, or local machine paths in Git.
* Do not read or expose `.env`, credential databases, SSH keys, or secret files.
* Keep working-tree changes small and focused so the human owner can commit them
  cleanly.
* Update this document when real project commands or architecture change.
* Coding agents must not run Git or GitHub commands at all, including read-only
  inspection. The human owner exclusively controls branches, staging, commits,
  pushes, pull requests, merges, and rebases. Coding agents work only from the
  provided working tree: they inspect files, modify the requested scope, format,
  test, and report.

## Toolchains, Checks and Publication

Moved unchanged from the feature blocks named in each subheading.

### From v1.0 release verification

- Root `make verify` is the non-mutating release check: Go formatting, tests,
  vet, server/capture builds, and frontend typecheck/tests/production build. It
  expects `web/node_modules` to have been installed separately with `npm ci`.
- Toolchains are pinned, and every worker host uses them (R6-REL-012/013): Go is
  the `go` line of `go.mod` (run with `GOTOOLCHAIN=go<that version>` when the
  host's `go` differs; a newer host Go is not a substitute), Node is `.nvmrc`
  (`web/package.json` `engines` admits only that 22.x line). Record the versions
  used in task evidence; do not run checks on another version and report them.
- CI fails on paths that differ only by case (`scripts/ci/case_collisions.py`;
  no allowlist since R6-DEM-001 renamed the two known pairs) and on any
  tracked `*.pyc` or `__pycache__` path. Python commands use `-B`.

### From Review Today

- Web typecheck is `npm run typecheck` (`tsc -b --noEmit`). `tsc --noEmit -p .`
  checks no file, because `tsconfig.json` lists none.

### From v1.0 personal-use release packaging

- Publishable metadata (commit messages, PR bodies, squash messages) carries no
  Claude/Anthropic co-author trailer or identity and no private `claude.ai` link;
  check it with `scripts/release/publish_metadata_check.py`.

### From R6 release lane (opt-in sign-in, route inventory, release checks)

- `docs/validation/R6-ROUTES.json` is generated (`go run ./scripts/release/routeinventory -o …`) and
  drift-tested; regenerate it with every route change. `pilot_check.py` and
  `scripts/release/anonymous_probe.py` read it.
- Test counts in documents are generated (`scripts/release/suite_counts.py`, committed
  `docs/validation/R6-PYTHON-SUITES.json`); never hand-write a count. Before a release,
  `suite_counts.py check … --fresh` must say OK.
- `CLAUDE.md` is the one line `@AGENTS.md` (not a symlink); put rules here, not there.

### From FLH-084 AWS demo deployment preparation

- Agents must not run `terraform plan/apply/destroy` or AWS commands; the owner
  runs `docs/AWS_DEMO.md`. `terraform fmt/init -backend=false/validate` and
  provider downloads were authorised for FLH-085 only. Decisions and cost:
  `docs/plans/FLH-084-aws-demo-deployment.md`.

## Documentation

Use:

* `README.md` for setup and user-facing project information (concise; no
  milestone history or full API reference)
* `docs/ARCHITECTURE.md` for the canonical current design, one section per
  topic, with the HTTP API reference in its Appendix A
* `docs/RELEASE.md`, `docs/QUICKSTART.md`, `docs/DEMO.md` for operations,
  first run and the synthetic demo
* `docs/plans/` for temporary implementation plans when useful, and
  `docs/validation/` for task evidence; both are historical records, kept in
  place and not rewritten
* `docs/history/` for the evidence-linked development history, and
  `docs/blog/` for retrospective article drafts (not published posts)
* `AGENTS.md` for durable instructions to coding agents

Documentation should describe the implemented system, not an imaginary future
platform. Keep temporary, task-specific instructions out of this file.

Every completed implementation task must ensure that `README.zh-CN.md` exists as
the maintained Simplified Chinese companion to `README.md`. When user-facing
behavior, setup, commands, API contracts, or architecture documented in the
English README changes, update the corresponding Chinese documentation in the
same task.

## Definition of Done

Before declaring a task complete:

1. Relevant files are formatted.
2. Relevant automated tests pass.
3. Error paths are handled.
4. Documentation is updated when behavior changes.
5. No credentials or generated local files are included.
6. The final report names modified files and validation commands.
7. The final report ends exactly with a suggested commit message for the human
   owner. The agent must only suggest it, never execute it.
8. The final report includes an executable `git add -- ...` command listing only
   the files modified for the task. The agent must display the command for the
   human owner and must never execute it.

```text
Suggested commit message:
<type>: <concise description>
```

## Scope Discipline

The existing React/Vite/TypeScript workbench may be extended for personal daily
use: capture import, learning-record browsing, explicit analysis/extraction,
concept review, and correction. Keep business rules and current authority in the
backend; UI convenience must not change annotation semantics.

AI-assisted batch resolution suggestions are within the current roadmap.
Suggestions must remain separate from CURRENT SAME and human labels. Human
acceptance must validate current state and preserve auditable provenance.
Automatic application of AI suggestions is not part of this phase.

AI-assisted resolution suggestions may use semantic judgment, but must remain
advisory. This does not authorize training a resolver or automatically applying
its decisions. Roadmap permission is not an instruction to implement the whole
roadmap in a single task.

Existing retrieval and embedding capabilities may be maintained, tested, and
fixed. New model experiments and retrieval capabilities are deferred.

Release packaging, production frontend/API wiring, health/readiness,
structured logging and backup/restore are within the current roadmap.
Choose a simple deployment path and implement only the assigned task.

Unless explicitly requested, do not introduce:

* Advanced or general-purpose agents
* Automatic schema rewriting
* Recommendation systems
* New embedding, vector-search, or semantic-retrieval capabilities
* Learned or automatically applied concept resolvers
* Review scheduling or mastery systems
* Speech processing (exceptions: the assigned Speaking features, and browser
  read-aloud with a local French voice, FLH-157; rules in
  `docs/contracts/speaking.md` and `docs/contracts/listening.md`)
* Authentication, multi-user features, or commercial product expansion
  (real-user distribution is limited to the assigned plan items; rules in
  `docs/contracts/sign-in.md`)
* Additional AI providers or automatic provider fallback
* Automatic retry systems, streaming, or batch analysis beyond the
  explicitly scoped batch resolution suggestions
* Usage or billing dashboards
* Infrastructure or architecture changes unrelated to the current task

## Human-Owned Git Workflow

The human owner exclusively manages branches, staging, commits, pushes, pull
requests, merges, and rebases. Coding agents do not inspect or operate on Git or
GitHub state; they modify, format, test, and report working-tree files only.
