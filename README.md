# French Learning Hub

[简体中文](README.zh-CN.md)

A local-first Go, SQLite and React service that keeps French-learning questions
as traceable records. Each record can then be interpreted, corrected by a human,
broken into reviewable knowledge units, and organized into durable concepts that
you can search and trace back to the original question.

## The problem

Questions asked while learning a language — in class, in a journal, or in a chat
with an AI assistant — tend to disappear inside individual conversations. Even
when they are saved, a machine's explanation is easily mistaken for the
learner's own record, a later correction silently replaces an earlier answer,
and nobody can tell which piece of evidence supports which learned idea.

French Learning Hub treats the learner's original words as the source of truth
and stores everything said about them — analyses, human corrections, extracted
knowledge units and concept decisions — as separate, versioned or append-only
records. Current state is derived from that history instead of overwriting it.

## How it works

```text
learner question (typed, or imported from a prepared capture document)
  -> Entry                    the learner's original input and context, never rewritten
  -> Analysis (versioned)     local rule-based by default, Anthropic or OpenAI optional
  -> Feedback (append-only)   accept / correct / reject; the effective view is derived
  -> Knowledge extraction     explicit, provider-backed; produces immutable units
  -> Concept Review           a human files units under durable Concepts
  -> Knowledge Library        search Concepts and trace each one back to its source
  -> Dataset and retrieval reports (read-only research instruments)
```

Two distinctions run through the whole system:

- **Evidence versus identity.** An extracted unit is immutable evidence from one
  extraction; a Concept is the durable learning identity. Re-extracting a record
  creates new units without rewriting old ones.
- **Membership versus support.** A unit can be *filed under* a Concept (its
  current SAME membership) without *supporting* it: support also requires the
  unit to come from its record's current extraction and not to be hidden by the
  learner. Support is derived when read, never stored.

The full explanation is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Current capabilities

- Store learning **Entries** and append versioned **Analyses** from a local,
  deterministic rule-based analyzer (no API key) or an opt-in Anthropic or
  OpenAI analyzer.
- Record immutable human **Feedback** and read the derived effective
  interpretation and a cross-entry **learning inventory** with JSONL export.
- Save a typed learning question in the workbench as an unanalyzed record, or
  import prepared `learning_capture_v1` documents idempotently, through the API,
  the workbench or the `cmd/capture` CLI. Neither calls a model.
- While writing a question, ask **Have I asked this before?**: a keyword lookup
  on your own server over your earlier questions, showing your original words,
  the explanation in force (and whether you corrected it) and the Concepts they
  are filed under. It calls no model and stores nothing; it matches words, not
  meaning, and is not part of the public demo.
- Run explicit **knowledge extraction** (Anthropic or OpenAI, disabled by default)
  with a fixed admission ruleset and append-only human overrides.
- Read generated explanations and unit statements in **English and Simplified
  Chinese**, both returned by the same explicit provider request. A separate
  Explanation-language preference chooses what is shown; older records stay
  readable and are labelled when their language was not recorded. Feedback
  records which languages you reviewed and can correct each one.
- Ask for **AI-assisted Concept suggestions** (opt-in, `SUGGESTION_PROVIDER`)
  for a small, explicitly selected batch of reviewable units. The model only
  proposes existing Concepts from a bounded candidate list, with a short
  reason; suggestions are stored as advisory evidence and change nothing until
  you confirm one item at a time. There is no bulk acceptance.
- Follow each learning record through a **stage summary** (analysis →
  extraction → Concept decisions) with one next action, derived from the
  server's current records, and move between a record, its filed units'
  Concepts, their source records and AI suggestions without losing your place.
- Review units in the **Concept Review** workbench: SAME, NEW CONCEPT, BROADER,
  NARROWER, RELATED, DISTINCT and INVALID decisions, with append-only history,
  read-only inspection of each candidate's current supporting evidence and of
  the original questions behind it before deciding, explicit corrections (also from a record's unit inspection), and idempotent
  recovery for lost DISTINCT and relation responses.
- Search and browse curated Concepts in the read-only **Knowledge Library**,
  with plain-language status and links from each unit to the record and the exact
  interpretation it came from. An optional **semantic search** mode ranks
  Concepts by embedding similarity using a persistent, rebuildable Qdrant index
  and an embedding cache in SQLite, built only by an explicit operator command.
  Index runs are serialized by a lease and publish a fully verified collection
  in one step; `semantic-index status` verifies the live index point by point.
  From a Concept, a private **recall practice** shows the original questions you
  choose, reveals the stored explanation only when asked, and records nothing. Two to five
  Concepts ticked in the Knowledge Library's keyword results can be practised in
  one round, with their questions taking turns.
- Practise exam-style **Listening** from a YouTube link and a French transcript
  you supply: one explicit, opt-in request (`LISTENING_PROVIDER`) prepares a few
  questions checked against your transcript; answers and evidence stay hidden
  until you reveal them, and a missed point can be saved as a normal learning
  record. Optionally, a daily pull reads your YouTube playlist's metadata (new
  videos wait for your transcript), prepares at most one lesson a day and can
  announce it on Telegram; nothing is retried by itself. The 12 listening
  scripts of the synthetic workbook import as script-only lessons with their
  questions, without a model call; they have no audio, video or timestamp.
  After you reveal the answers, the full transcript has the same optional switch
  that marks your saved words (off by default; the questions, answers, cited
  evidence lines and dictation are never marked).
  A lesson with a transcript can be read aloud by a French voice installed on
  your device (the browser's own speech synthesis; machine-synthesised, not a
  recording; a voice the browser reports as online is never used), and offers
  sentence-by-sentence dictation (with keys to check and move, a list of just
  the sentences that showed differences, and a row of French characters, also
  in the Writing, Speaking, Notebook Practice, question and record-search boxes) with hints about what differs (accents,
  sound-alike words, silent endings…). Nothing you type is scored, and it is
  sent only if you tick it into a learning record you save.
  A subtitle file (`.srt`, `.vtt`) or text copied from YouTube's transcript
  panel can be turned into timed transcript lines in the browser; nothing is
  downloaded from YouTube.
- Practise exam-style **Reading** with authored example passages or your own
  French article: the passage stays visible, answers and highlighted evidence
  appear only when you reveal them, one opt-in request (`READING_PROVIDER`)
  prepares questions for your own text, and a missed point can be saved as a
  normal learning record (after "I missed it", one click on Save to Mistake
  Notebook does it; a miss already saved is not saved twice).
  Your article can also be loaded from a `.txt` or `.md` file, read in the
  browser.
  An optional switch marks your saved words in the passage (off by default;
  verb forms and plurals you did not save may be missed).
- Practise exam-style **Writing** on an authored task or your own: every draft
  is a version that is never overwritten, one opt-in request
  (`WRITING_PROVIDER`) gives feedback on the version you choose, with hints
  before suggestions and quotes checked against that exact text, versions can
  be compared, and a mistake can be saved as a normal learning record.
- Practise **Speaking** on authored prompts: record a take and play it back in
  the browser (nothing is sent, the audio is never stored), or upload a file
  or type what you said. Opt-in requests transcribe one take you choose
  (`SPEAKING_TRANSCRIPTION_PROVIDER`: OpenAI, or `local`, a Whisper service on
  your own machine, `tools/speaking`) and give feedback on one transcript
  version you confirmed (`SPEAKING_PROVIDER`: Anthropic or OpenAI), based on the
  text only and never on pronunciation. Takes can be compared, and a mistake can be saved as a
  normal learning record. A practice overview counts only takes whose checked
  transcript has feedback, suggests one next step per exercise with its
  reason, and exports every attempt (never audio) as NDJSON.
- Revisit saved misses from all four skills in one **Mistake Notebook**. Each
  item is a normal learning record linked to the exact exercise item, draft
  version or transcript version it came from. You can filter by skill, mark
  items for retry and practise them in a Recall-style session (nothing is
  scored): after you reveal the reference, the words where your typed answer
  differs are listed as hints, and you can go through just the items you
  marked "Not yet" again. The corrected sentence, the suggested wording in
  Writing feedback and your saved words can be read aloud with a French voice installed on your
  device. Grammar and Vocabulary views list Concepts by the kinds of their
  supporting units. In Vocabulary you can save an approved term with its
  examples, search your saved terms (accents optional), open each example's
  source and review a term with Recall Practice, or fill the blanks in up to ten of your
  saved example sentences (typed, never scored), or dictate them: with a French
  voice installed on your device you hear each saved sentence once, type it,
  and after Check see the saved sentence and which words differ (up to ten
  sentences; nothing is saved, sent or scored). Removing a term from your
  list keeps its examples and history. In Reading, and in a Listening transcript once revealed, you can also select a word or phrase (or tap it, with the dictionary on) and press Save word: it is kept with its sentence and source in a separate list (not a Concept) under Vocabulary, where you can remove it and practise it as a cloze round, a dictation round or an Anki file. Saved words, and the corrected sentences in the Mistake Notebook that have a reference sentence, can be downloaded as a text file for Anki's File > Import; it is only an export made in the page (nothing is read back from Anki), and it has not been tried in a real Anki. A **Home** tab names the seven learning
  sections and the Mock Exam and opens each one.
- See what to act on in **Review Today**: Speaking steps and the workbook
  mistakes marked for retry, each with its reason and the record it is based
  on. A question saved from several lesson revisions appears once, and each
  item says when to review it next after a completed or a missed attempt
  (advisory; nothing is scheduled). Make practice drafts from notebook notes, compare and restore workbook
  script revisions, and read **This week**, a sparse-safe count of your
  practice in your own time zone, with up to 52 earlier weeks and the last 8
  side by side, and the kinds of mistake that came back in your Writing and
  Speaking feedback (counts only, each with its source). Export your learning history as NDJSON
  (texts only when you ask; never audio or credentials) and check an export
  file against what is stored (nothing is imported).
- Take a timed **Mock Exam** in reading comprehension, built only from the
  authored reading pack. The deadline and your answers live on the server, so a
  reload or a lost connection resumes; a repeated submission returns the same
  result. After submitting, each question is explained against the document,
  and a missed point can be saved or practised with a related question. It is
  practice, not an official score.
- Start on an empty instance with the **starter course**: from Home, one press
  adds fifteen days of machine-written, unreviewed practice (a reading passage, a
  listening script read with your device's French voice, and a writing task per
  day; no model call). Removing it later deletes only the days you have not worked
  on; text you typed but did not save, and days where you only did a dictation or
  a practice, are not kept.
- **Report an error** beside a Reading or Listening text or question: say what
  looks wrong in one sentence, then copy the report as plain text or save it on
  your server, where **My reports** lists it and downloads it as JSON. A report
  changes no lesson and is sent nowhere else.
- Inspect effective annotations, export the versioned Concept Annotation
  Dataset v1, check its quality report, and compare exact, weighted lexical,
  BM25 and optional embedding retrieval baselines under one evaluation
  population.
- Package the server and built workbench as one Docker image with health and
  readiness checks and documented backup, restore and upgrade procedures.
- Use the workbench and the public demo in **English** (the default) or
  **简体中文**, chosen with a language selector and remembered in the browser.
  Only interface text is translated: learner content, stored and AI-generated
  text, Concept identities, IDs, decision names and raw server errors are shown
  as written.
- Try the opt-in **Endfield preview** theme in the private workbench (Theme →
  Endfield preview). The standard look stays the default; the choice is
  remembered in the browser and never changes the public demo.
- The private workbench opens with a section rail (a one-row strip on phones),
  follows the system light/dark preference, and has a local entry preview at
  `/?portal` that checks the server before opening the workspace. Set
  `VITE_FLH_PUBLIC_DEMO_URL=https://…` at build time to link the public demo
  from it.
- Bookmark or reload a workbench section: each section has its own address
  (`#/home`, `#/library`, `#/speaking`, …; a library search is kept in it as
  `#/library?q=…`), and Back and Forward move between sections. An open
  lesson or task is one more step: Back returns to its list, and a reload
  opens the same lesson or task again. A page left
  open across an upgrade says when a newer version is on the server and offers
  a reload.
- Pick up where you left off from the learning home, which opens the item
  you last worked on in each section. The Knowledge Library marks the words that
  matched and remembers your last five searches in this browser only.

## What it is not

It is a single-user learning-data service and research instrument. It is not a
chatbot, a consumer course, a spaced-repetition scheduler or mastery tracker, or
an automatic ML resolver. Sign-in is off by default and, when you turn it on
(`FLH_AUTH_MODE=session`, [RELEASE.md "Signing in"](docs/RELEASE.md#signing-in-optional)),
it is one password for one learner, not accounts: run it on localhost or a
trusted network. Inviting other people means a separate instance for each
([docs/INVITE.md](docs/INVITE.md), behind a proxy you set up); that path has not
been run with real Docker or a public entry. Knowledge extraction and the semantic retriever need an
external provider that you configure; there is no rule-based extractor and no
silent fallback. Library search is keyword prefix matching by default; the
optional semantic mode needs an embedding service and a Qdrant index you build,
and its similarity scores are not probabilities or identity judgments.
See [what is deliberately not built](docs/ARCHITECTURE.md#12-deliberately-not-built).

## Prerequisites

- Go 1.26.5, as declared by `go.mod`. SQLite is embedded through the pure-Go
  `modernc.org/sqlite` driver, so no SQLite server or CGO toolchain is needed.
- Node.js 22.23.5 (`.nvmrc`; `web/package.json` `engines` admits `>=22.23.0 <23`)
  and npm for the `web/` workbench. CI reads `.nvmrc`.
- `curl` for the HTTP examples, and Python 3 for `make verify` and the synthetic demo.
- Docker with Compose only for the packaged release.

## Quick start

```bash
cd web && npm ci && cd ..   # install locked frontend dependencies once
make verify                 # formatting, document facts, Go tests and vet, builds, frontend checks
make run                    # API on http://localhost:8080, database data/app.db
```

In a second terminal:

```bash
curl -sS http://localhost:8080/healthz
curl -sS -X POST http://localhost:8080/entries \
  -H 'Content-Type: application/json' \
  -d '{"original_input":"Pourquoi dit-on je vais ?","original_context":"Étude du verbe aller."}'
curl -sS -X POST http://localhost:8080/entries/1/analysis
make capture ARGS="-file examples/captures/manual-example.json"
make capture ARGS="-batch -preview captures/*.json"   # local checks only, no request
make capture ARGS="-batch captures/*.json"            # one request per file, per-file report
```

Batch mode sends at most 100 files, in path order, each unchanged; the server
still decides created, replayed, conflict or invalid. If a response is lost, the
file is reported `unconfirmed` and the command exits `3`: rerun it with the same
files, and the server reports already stored captures as `replayed`. See
[docs/ARCHITECTURE.md §A.9](docs/ARCHITECTURE.md#a9-capture-cli).

Start the workbench with `cd web && npm run dev` and open
`http://localhost:5173`. [docs/QUICKSTART.md](docs/QUICKSTART.md) walks through
the complete first run, including optional providers and why research reports
are empty on a fresh database.

## Try it with sample data

```bash
python3 -B scripts/release/tryout.py            # add --port N or --keep DIR if you want them
```

This builds the server, starts it on a free `127.0.0.1` port over a new database
in a temporary directory with every provider off, starts the workbench dev
server in front of it, saves synthetic samples through the HTTP API (Review
Today items, Chinese–French questions, two authored listening scripts, a reading
passage and a writing task) and prints the address and what to try. Ctrl-C stops
both processes and deletes the directory; `--keep DIR` (new or empty, outside the
repository) leaves it. It needs `web/node_modules` (`cd web && npm ci`; it
installs nothing) and Go modules and the pinned Go toolchain (the `go` line of
`go.mod`) already downloaded (it builds with the Go proxy off). The server and workbench get none of your settings, keys or `.env`; the
command does not open `data/` or use Docker. The processes and directory stay behind only if the command itself
is killed outright (`SIGKILL`, Task Manager).

## Two-minute synthetic demo

The Knowledge Library demo builds the server, starts it on loopback with a fresh
isolated database, and seeds four synthetic learning records and seven Concepts
through the public API. It uses the local analyzer and a local stub extractor:
no API key, paid provider or personal database is involved.

```bash
npm --prefix web ci && npm --prefix web run build
WORK=$(mktemp -d)/flh034-demo
sh scripts/demo/flh034/demo.sh setup "$WORK" "$PWD/web/dist"
# open http://127.0.0.1:18934/ and follow docs/DEMO.md
sh scripts/demo/flh034/demo.sh cleanup "$WORK"
```

<!-- doc-facts:allow defaults "127.0.0.1:18934": the fixed port of the synthetic demo launcher -->

The walkthrough, fixture contents, restart behaviour and supported platforms
(Linux and macOS) are in [docs/DEMO.md](docs/DEMO.md). Setup is preparation and
is not part of the two-minute presentation.

## Personal-use release

`Dockerfile` and `compose.yaml` package the API and the built workbench into
one image, published on `http://127.0.0.1:8080` only, with SQLite in
`./data/release`:

```bash
mkdir -p data/release
docker compose up -d --build   # wait for "(healthy)" in: docker compose ps
docker compose stop
```

Your existing `data/app.db` is not moved automatically. Back up only while the
service is stopped, restore through a staging directory, and back up before
every upgrade: migrations are forward-only and an older image must not run on a
newer database. A server refuses to migrate a database that holds learner data
until a verified backup is recorded (`go run ./cmd/flh-migrate mark-backup`, or the
daily wrapper's own backup) or `FLH_MIGRATE=apply` is set; until then `/readyz`
answers 503 `migration_backup_required` and nothing is changed; what to do then
is in [DAILY_USE §6 Upgrade](docs/DAILY_USE.md#upgrade-nas). The exact
procedures are in [docs/RELEASE.md](docs/RELEASE.md).

For private daily use with the real analyzer and extractor, run the same
service through `scripts/daily/flh-daily.sh` with one private settings file
outside the repository (data directory, providers, model, key). It checks the
settings without printing secrets, and provides `up`, `stop`, `backup` and
`restore`. See [docs/DAILY_USE.md](docs/DAILY_USE.md).

## Configuration defaults

The server reads the process environment and an optional untracked `.env` file
in its working directory; the process environment wins. The sign-in settings
(`FLH_AUTH_*`) and `FLH_MIGRATE` are the exception: they are read from the
process environment only, so a `.env` line for them has no effect (Compose and
`flh-daily.sh` pass them as environment variables). The defaults need no
credentials:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8080` | HTTP port |
| `LISTEN_HOST` | empty (all interfaces) | Optional IP literal to bind, e.g. `127.0.0.1` |
| `DB_PATH` | `data/app.db` | SQLite database file |
| `AI_PROVIDER` | `rule-based` | Analyzer: `rule-based`, `anthropic` or `openai` (no `disabled`: rule-based calls nothing) |
| `EXTRACTOR_PROVIDER` | `disabled` | Knowledge extractor: `disabled`, `anthropic` or `openai` |
| `EXTRACTOR_CONTRACT` | `knowledge_extraction_v2` | Extraction contract; `knowledge_extraction_v3` adds the depuis / pendant rules (recommended in the daily settings file, [DAILY_USE §1](docs/DAILY_USE.md#1-one-time-setup-nas)) |
| `SUGGESTION_PROVIDER` | `disabled` | Concept suggestions: `disabled`, `anthropic` or `openai` |
| `SPEAKING_PROVIDER` | `disabled` | Speaking feedback: `disabled`, `anthropic` or `openai` (transcription is `SPEAKING_TRANSCRIPTION_PROVIDER`, with no Anthropic option) |
| `EMBEDDING_PROVIDER` | `disabled` | Embedding service: `disabled` or `http` |
| `SEMANTIC_SEARCH` | `disabled` | Persistent semantic index: `disabled` or `qdrant` |
| `HTTP_ALLOWED_HOSTS` | loopback names only | Extra exact Host names or IPs to accept |
| `HTTP_TRUSTED_ORIGINS` | Vite dev origins on port 5173 | Browser origins allowed to send mutations |
| `FLH_AUTH_MODE` | `off` | `session` asks for one password before any API request ([Signing in](docs/RELEASE.md#signing-in-optional)); process environment only |
| `FLH_DICTIONARY_FILE` | empty | A local dictionary file for click-a-word lookup in Reading and Listening; nothing is read when empty ([DICTIONARY.md](docs/DICTIONARY.md)) |
| `FLH_MIGRATE` | empty | `apply` migrates a database with learner data without a recorded backup; process environment only, not forwarded by Compose |

Provider settings (`ANTHROPIC_*`, `OPENAI_*`, `EMBEDDING_*`, `QDRANT_*`) and timeouts are listed in
[`.env.example`](.env.example) and explained in
[ARCHITECTURE §10.2](docs/ARCHITECTURE.md#102-configuration). An Anthropic
organization key that is not bound to one workspace also needs
`ANTHROPIC_WORKSPACE_ID`; without it requests fail with
`provider_workspace_required`. Invalid configuration stops startup; nothing
falls back silently. Never commit credentials.

## Project status

The service, workbench and packaging described above are implemented in this
repository. Dated validation reports in [docs/validation/](docs/validation/)
record what was checked, by whom and with which limits — for example release
acceptance on Docker, browser acceptance of the workbench, a lost-response
investigation for annotation writes, and Knowledge Library acceptance on Linux
and in a real browser on macOS. Reports distinguish author verification from
independent review; a passing report is not a claim about every environment.
The development history, organized by theme and linked to that evidence, is in
[docs/history/](docs/history/README.md).

## Documentation

| Document | Use it for |
| --- | --- |
| [docs/QUICKSTART.md](docs/QUICKSTART.md) | First run from a fresh checkout |
| [docs/DEMO.md](docs/DEMO.md) | The synthetic Knowledge Library demo |
| [docs/SEMANTIC_SEARCH.md](docs/SEMANTIC_SEARCH.md) | Optional semantic search: setup, index operations, recovery, Go walkthrough |
| [docs/RELEASE.md](docs/RELEASE.md) | Docker release, backup, restore, upgrades, browser boundary settings |
| [docs/DAILY_USE.md](docs/DAILY_USE.md) | Private daily use with real providers: settings file, start/stop, tunnel, what calls a model, the daily journey, backup/restore, upgrade and health checks |
| [docs/DAILY_USE.md §17](docs/DAILY_USE.md#17-export-notes-into-an-obsidian-vault) | `cmd/obsidian-export`: part of your records as Markdown notes in `<vault>/FLH/`, by default without your original texts, though corrected sentences and explanations can quote them (not anonymization) |
| [docs/INVITE.md](docs/INVITE.md) | Invited users, one private instance each (`scripts/invite/`, Chinese): what needs root, an outside account or money; fixed per-instance networks, scheduled backup and clean-up, restore, export and deletion. Not yet run with real Docker or a public entry |
| [docs/releases/v1.6.0.md](docs/releases/v1.6.0.md) | v1.6.0 release notes: Home continues with the first starter day not worked on, Continue opens what you last worked on, the one-click Mistake Notebook save in Listening too, and a fifteen-day browser walk; no migration |
| [docs/releases/v1.7.0.md](docs/releases/v1.7.0.md) | v1.7.0 release notes: a day on a phone that loses nothing typed (kept on the device across a reload, a lost connection, a restart or an upgrade), one notice at a time, Save inside the lookup panel, saved words with their day and meaning, Review Today across days and time zones, the local dictionary with Docker Compose |
| [docs/releases/v1.5.0.md](docs/releases/v1.5.0.md) | v1.5.0 release notes: a 15-day starter course, saving a word by selecting it, click-a-word lookup from a local dictionary file (off by default), reporting errors in content, one-click save to the Mistake Notebook after "I missed it", migrations 025 and 026 |
| [docs/releases/v1.4.1.md](docs/releases/v1.4.1.md) | v1.4.1 release notes (includes v1.4.0): earlier weeks in This week, better matching of earlier questions, an accent bar, dictation keys, loading a transcript or passage from a file, record totals and a JSONL download, saved words marked in Reading, a cloze round, Recall Practice across Concepts and repeated mistakes |
| [docs/releases/v1.4.0.md](docs/releases/v1.4.0.md) | v1.4.0 release notes (released as part of v1.4.1): speaking transcription on a CUDA GPU, invite-only instance scripts, request body limits, local read-aloud and dictation, an unwired accounts experiment |
| [docs/releases/v1.3.0.md](docs/releases/v1.3.0.md) | v1.3.0 release notes: Home by default, browser sign-in fix, stricter history export checks, newer-database warnings, keyboard scroll areas |
| [docs/releases/v1.2.0.md](docs/releases/v1.2.0.md) | v1.2.0 release notes: maintenance (focus fix, demo packaging check, case-only names, agent contracts) |
| [docs/releases/v1.1.0.md](docs/releases/v1.1.0.md) | v1.1.0 release notes: exam practice, Anthropic provider, optional sign-in, guarded upgrades |
| [docs/releases/v1.0.0.md](docs/releases/v1.0.0.md) | v1.0.0 release notes, with [clean install and health check](docs/releases/v1.0.0-install.md) commands |
| [docs/AWS_DEMO.md](docs/AWS_DEMO.md) | AWS runbook for the read-only public demo: one EC2 instance, private preview over Session Manager; optional public HTTPS entry point prepared, not applied (FLH-088) |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | How the system works, with the HTTP API reference in Appendix A |
| [web/README.md](web/README.md) | Workbench views and annotation behaviour |
| [docs/LISTENING_WORKBOOK.md](docs/LISTENING_WORKBOOK.md) | Studying with the 12 workbook listening scripts (written scripts, no recordings): the local voice and dictation, one lesson end to end, the answer overview, updating a lesson after a workbook correction, the Mistake Notebook and the printable ten-minute study packs |
| [docs/LOCAL_LEARNING_WORKFLOW.zh-CN.md](docs/LOCAL_LEARNING_WORKFLOW.zh-CN.md) | Reusable local learning loop (Simplified Chinese), with the [capture prompt](docs/CAPTURE_PROMPT.zh-CN.md) |
| [docs/history/](docs/history/README.md) | How the design evolved, with dates and evidence |
| [docs/blog/](docs/blog/README.md) | Retrospective article drafts |
| [docs/plans/](docs/plans/), [docs/validation/](docs/validation/) | Original task contracts and validation reports |
| [AGENTS.md](AGENTS.md) | Instructions for coding agents working in this repository |
| [docs/contracts/](docs/contracts/README.md) | Per-feature contracts for coding agents, indexed from AGENTS.md |

## Repository layout

```text
cmd/server, cmd/capture    server entry point; thin capture CLI
cmd/semantic-index         operator CLI for the optional semantic index
cmd/history-export         writes a learning history export into a chosen directory
cmd/obsidian-export        writes mistakes, vocabulary, the week and explanations into an Obsidian vault
cmd/flh-migrate            migration-gate status and backup record (read-only status)
cmd/listening-pull         one Daily Listening pull (also in the image)
internal/                  domain, application, storage/sqlite, transport/http, config;
                           providers: analyzer, extractor, suggester, llm,
                           embedding, vectorindex; practice: listening, reading,
                           writing, speaking, exam; captureclient, clientauth,
                           historyexport, obsidianexport, learningunits, publicdemo,
                           starter (the starter course pack), dictionary; internal/tenancy
                           is an unwired per-account database experiment
migrations/                embedded, forward-only SQL migrations
tools/extraction/          extraction-model data preparation and evaluation harness
                           (synthetic, unreviewed; no trained model; see its README)
cmd/extraction-render      renders/validates extraction prompts with the production code
web/                       React + Vite + TypeScript workbench
examples/captures/         example learning_capture_v1 documents
captures/, seed_demo.py    16 synthetic captures and an importer that posts them
                           to a running backend you choose (it writes data)
scripts/demo/flh034/       synthetic Knowledge Library demo
scripts/validation/        isolated validation harnesses used by the reports
deploy/aws/                Terraform and host tooling for the read-only demo on EC2
                           (see docs/AWS_DEMO.md)
content/workbooks/         synthetic, unreviewed French workbooks (reading/listening and
                           writing/speaking) as canonical JSON, with adapters
tools/workbooks/           workbook build, quality gates, rendering and key-exposure scan
docs/                      documentation listed above
```

## Development

```bash
make test           # go test ./...
make vet            # go vet ./...
make fmt            # gofmt -w .
make build          # bin/server
make build-capture  # bin/capture
make build-semantic-index  # bin/semantic-index
make build-listening-pull  # bin/listening-pull
make verify         # non-mutating release check; needs web/node_modules (npm ci)
```

Before changing a feature, read its contract in [docs/contracts/](docs/contracts/README.md);
the table in [AGENTS.md](AGENTS.md) says which contract covers which files.

## License

Released under the [MIT License](LICENSE). Copyright (c) 2026 Sirui Liu. The
license covers this repository's own code and documentation; third-party
dependencies keep their own licenses.
