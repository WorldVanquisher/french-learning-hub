# Quick start

This guide takes a fresh checkout from local startup to the current
workflows. The default configuration is useful without an API key: it runs the
Go service, SQLite persistence, the local rule-based analyzer, the capture CLI,
read-only inventory views, and the annotation/retrieval reports that can be
derived from data already in the database.

For repeated interview practice with real conversations, use the
[reusable local-learning workflow (简体中文)](LOCAL_LEARNING_WORKFLOW.zh-CN.md) and
its [copyable ChatGPT capture prompt](CAPTURE_PROMPT.zh-CN.md). It keeps records
across restarts in the isolated `data/local-trial/app.db`, explains one complete
Capture cycle, and identifies exactly what to repeat for each later discussion.
Extraction and human Concept annotation are optional follow-on steps; empty
retrieval metrics are expected without eligible human SAME examples.

This guide uses the development servers. To run the API and the built workbench
in one local container with a persistent data directory and backup/restore
procedures, see [RELEASE.md](RELEASE.md).

## Prerequisites

- Go 1.26.5, as declared by `go.mod`.
- Node.js 22.23.5 (`.nvmrc`; `web/package.json` `engines` admits `>=22.23.0 <23`)
  and npm for the `web/` workbench. CI reads `.nvmrc`.
- `curl` for the HTTP examples.

SQLite is embedded through the pure-Go `modernc.org/sqlite` driver. No SQLite
server and no CGO toolchain are required.

Clone the repository with your normal Git workflow, or enter an existing
checkout:

```bash
git clone https://github.com/WorldVanquisher/french-learning-hub.git
cd french-learning-hub
```

Install the locked frontend dependencies once:

```bash
cd web
npm ci
cd ..
```

Run the same important checks used for release verification:

```bash
make verify
```

`make verify` checks Go formatting without rewriting files, checks that the
documents agree with the code
(`python3 -B scripts/ci/doc_facts.py check`; it needs Python 3), runs all Go tests
and `go vet`, builds every command under `cmd/` in a temporary directory, then
runs frontend typechecking, unit tests, and the production build. It does not
install dependencies; run `npm ci` first as shown above.

## Start the backend

From the repository root:

```bash
make run
```

The first run creates `data/app.db` and applies the embedded migrations. The
server listens on `http://localhost:8080` by default. In another terminal:

```bash
curl -sS http://localhost:8080/healthz
```

The response is:

```json
{"status":"ok"}
```

`http://localhost:8080/readyz` answers `{"status":"ready"}` once SQLite is
usable. An existing `data/app.db` from an older version that already holds
learner data is not migrated silently: the server stays up, `/healthz` still
answers `ok`, `/readyz` and every other request answer `503` with
`migration_backup_required`, and the log names the pending migrations. Back up the database first, then record the backup with
`go run ./cmd/flh-migrate mark-backup -db data/app.db -backup <BACKUP_DIR>`
(`go run ./cmd/flh-migrate status -db data/app.db` shows what the server would
do and writes nothing). [DAILY_USE.md](DAILY_USE.md#upgrade-nas) has the full
upgrade and rollback order.

## Create and analyze an Entry

Create an Entry containing only learner-authored source data:

```bash
curl -sS -X POST http://localhost:8080/entries \
  -H 'Content-Type: application/json' \
  -d '{"original_input":"Pourquoi dit-on je vais ?","original_context":"Étude du verbe aller au présent."}'
```

Use the returned `id` in the next request. With the default
`AI_PROVIDER=rule-based`, analysis is deterministic, local, and makes no
external API call:

```bash
curl -sS -X POST http://localhost:8080/entries/1/analysis
curl -sS 'http://localhost:8080/learning-records?limit=20'
```

Analysis is versioned metadata; it never overwrites the Entry. The learning
inventory is a read-only projection over Entries, their latest Analysis, and
latest Feedback.

Alternatively, import the maintained example through the thin capture CLI (or
paste it into **Import a capture** in the workbench's Learning Records view):

```bash
make capture ARGS="-file examples/captures/manual-example.json"
```

The CLI sends the prepared `learning_capture_v1` document unchanged. Repeating
the same capture is an idempotent replay, not a duplicate import.

## Optional knowledge and research path

Knowledge extraction is intentionally provider-backed and disabled by default.
To continue an analyzed Entry into the Concept workflow, configure the existing
extractor adapter with placeholder values and restart the backend:

```bash
export EXTRACTOR_PROVIDER=anthropic
export ANTHROPIC_API_KEY=replace-with-your-key
export ANTHROPIC_MODEL=replace-with-your-model
make run
```

`openai` with `OPENAI_API_KEY` / `OPENAI_MODEL` works the same way. An Anthropic
organization key that is not bound to one workspace also needs
`ANTHROPIC_WORKSPACE_ID` (otherwise `provider_workspace_required`). Add
`EXTRACTOR_CONTRACT=knowledge_extraction_v3` for the depuis / pendant rules;
the default is `knowledge_extraction_v2`. No model has a
built-in default; [DAILY_USE.md](DAILY_USE.md#choosing-and-changing-the-model)
lists the recommended ones and how to change them. A wrong or retired model
answers `502` with code `provider_model_unavailable`.

Then explicitly start an extraction, using the real Entry ID:

```bash
curl -sS -X POST http://localhost:8080/entries/1/extractions
```

There is no rule-based extractor and no manual extraction-import shortcut. A
human must review the resulting units and record Concept decisions before the
annotation dataset has human retrieval truth.

## Start the workbench

Keep the backend running and start the frontend in a second terminal:

```bash
cd web
npm run dev
```

Open `http://localhost:5173` (or the URL printed by Vite). The workbench has
thirteen sections in four groups: Home and Review Today; Learning Records and
the Knowledge Library; the practice sections (Listening, Reading, Writing,
Speaking, Mistake Notebook, Mock Exam); and Concept Review, Annotation
Inspector and Experiment Dashboard. The practice sections are described in
[DAILY_USE.md](DAILY_USE.md). These five have different ownership boundaries:

- **Learning Records** lists records with the state filter and cursor
  pagination of `GET /learning-records`. It can import a `learning_capture_v1`
  document (**Import a capture**), and a record's detail shows its original input
  and context, analysis versions, the backend-owned effective interpretation, and
  stored extractions. Analysis and extraction run only after an explicit,
  confirmed request; with the default configuration extraction answers that it
  is not enabled.
- **Knowledge Library** is read-only: it searches curated Concepts and traces
  each one back to its source record. A fresh database has no Concepts; use the
  [synthetic demo](DEMO.md) to see it populated.
- **Concept Review** is write-capable: explicit human actions record Concept
  annotations and resolution decisions.
- **Annotation Inspector** is read-only and displays backend-owned effective
  annotation state. A unit opened from a record can be inspected the same way;
  if it belongs to the current extraction and was already reviewed, that view
  also offers explicit, confirmed corrections (reassign SAME, mark INVALID,
  restore).
- **Experiment Dashboard** is read-only and displays backend-owned dataset
  quality and retrieval-comparison results. It computes no metrics in the
  browser.

## Inspect quality and retrieval reports

The same reports used by the dashboard are available directly:

```bash
curl -sS http://localhost:8080/annotation-dataset/v1/quality
curl -sS http://localhost:8080/retrieval-comparison/v1
```

A fresh default database has no extracted KnowledgeUnits, human Concept
annotations, or retrieval ground truth. It therefore cannot jump directly from
one Entry to meaningful Concept/retrieval experiments: extraction must be
explicitly enabled and run, then Concept decisions must be recorded by a human.
Empty or null report metrics in that state are expected.

`EXTRACTOR_PROVIDER=disabled` is the default, so knowledge-extraction requests
are unavailable until an extractor is configured. Likewise,
`EMBEDDING_PROVIDER=disabled` leaves the optional semantic retriever
unregistered; the comparison report represents it as an explicit `unavailable`
row. That row is not a server failure. Exact-signature, weighted lexical, and
BM25 baselines remain available without an embedding provider.

Retrieval evaluation uses the **current non-retired Concept catalog**, not a
historically reconstructed catalog. All retrievers share the same evaluation
population and human-SAME truth, but the semantic baseline is not a perfectly
evidence-matched scorer-only ablation: `concept_embedding_text_v1` includes the
query example and candidate-identity target, while the lexical/BM25 query
representation does not. Interpret comparisons with that limitation in mind.

## Optional providers

Provider configuration is optional for the default workflow. Use
[`.env.example`](../.env.example) as the authoritative variable reference and
replace every placeholder with your own value. The server reads process
environment variables and an optional untracked `.env` file in its working
directory (the repository root for `make run`). A variable already set in the
process environment wins over `.env`, even when empty. Single-quote values that
contain `$` or `#`. The sign-in settings (`FLH_AUTH_*`, [RELEASE.md "Signing
in"](RELEASE.md#signing-in-optional)) and `FLH_MIGRATE` are read from the
process environment only; a `.env` line for them has no effect.

For example, the Analyzer can remain local while knowledge extraction uses the
Anthropic adapter (or `openai` with `OPENAI_*`):

```bash
export AI_PROVIDER=rule-based
export EXTRACTOR_PROVIDER=anthropic
export ANTHROPIC_API_KEY=replace-with-your-key
export ANTHROPIC_MODEL=replace-with-your-model
make run
```

Embedding configuration is independent of Analyzer and Extractor configuration.
There is no silent provider or retriever fallback. Never commit credentials or
paste them into learning payloads.

## Next references

- [README](../README.md) — overview, capabilities, configuration defaults
- [中文 README](../README.zh-CN.md) — maintained Simplified Chinese companion
- [Architecture](ARCHITECTURE.md) — how the system works; HTTP API reference
  and request/response examples in
  [Appendix A](ARCHITECTURE.md#appendix-a-http-api-reference)
- [Synthetic demo](DEMO.md) — the two-minute Knowledge Library walkthrough
- [Workbench guide](../web/README.md) — frontend behavior and annotation semantics
- [Development history](history/README.md) — how the design evolved
