# Private daily use with real providers

This is the repeatable way to run your own workbench on your own data, with a
real analyzer and extractor: Anthropic (recommended) or OpenAI (optional
backup). It reuses the
personal-use release ([RELEASE.md](RELEASE.md)): one Docker image, one Compose
service on `127.0.0.1`, SQLite in a host directory. The only addition is
`scripts/daily/flh-daily.sh`, which runs that same Compose service with **one
settings file, every time**.

The settings file is needed because plain `docker compose` takes its values
from your shell or from a `.env` next to `compose.yaml`. A `docker compose up`
run without them, including RELEASE.md's restore step, recreates the container
with the defaults:
- the rule-based analyzer;
- extraction disabled;
- **`./data/release`, a different database.**

The script always passes the same settings file. It ignores inherited shell
values for those variables, and refuses to start when anything required is
missing.

To look at the workbench without any of your data or settings, for example to
try a change before upgrading, run a throwaway instance instead:

```bash
python3 -B scripts/release/tryout.py
```

It serves the working tree you run it from on a free `127.0.0.1` port, over a new
temporary database filled with synthetic samples, with every provider off, and
deletes it all on Ctrl-C. It never uses the daily settings file, data directory,
Docker project or port 8080. It needs Node, `web/node_modules`, and the Go
modules and the pinned Go toolchain (`go.mod`) already downloaded, since it builds
with the Go proxy off; see the README's "Try it with sample data".

## Daily use versus acceptance sessions

| | Daily use (this page) | Acceptance session (FLH-092) |
|---|---|---|
| Command | `scripts/daily/flh-daily.sh` | `scripts/validation/flh092/serve.sh` |
| Database | your persistent `FLH_DATA_DIR/app.db` | a disposable `WORK_DIR/fixture.db` |
| Data | your real questions | 1,000 synthetic records, seeded |
| Providers | your settings: `anthropic` (recommended) or `openai`, or explicitly local | rule-based analyzer, local stub extractor, fake key |
| Special input | none | `[fx:N]` markers for the stub |
| Port | `FLH_HOST_PORT` (default 8080) | 18990 / 18991 |

Never point one at the other's directory. `flh-daily.sh` refuses a data
directory that contains the acceptance markers (`flh092-session`,
`fixture.db`, `seed.json`).

## 1. One-time setup [NAS]

You need Docker with the Compose plugin, `sqlite3` and `sha256sum`, plus this
repository checkout.

1. **A private data directory outside the repository.** The example uses
   `~/flh-daily-data`; any absolute path works.

   ```bash
   install -d -m 700 ~/flh-daily-data
   ```

2. **Your settings file**, outside the repository and readable only by you:

   ```bash
   install -d -m 700 ~/.config/flh
   install -m 600 ~/workspace/flh-nas-claude/scripts/daily/daily.env.example ~/.config/flh/daily.env
   ```

3. **Edit `~/.config/flh/daily.env` in an editor.** Don't put the key on a
   command line, where it would be saved in shell history. Set:

   | Setting | What to put |
   |---|---|
   | `FLH_DATA_DIR` | the absolute path from step 1, e.g. `/home/<you>/flh-daily-data` |
   | `FLH_UID`, `FLH_GID` | your `id -u` and `id -g` (the owner of the data directory) |
   | `AI_PROVIDER`, `EXTRACTOR_PROVIDER` | `anthropic` (recommended) or `openai` for real analysis and extraction. `rule-based` / `disabled` keep a step local or off. Both must be stated |
   | `ANTHROPIC_MODEL` | the model **you** choose ([Choosing and changing the model](#choosing-and-changing-the-model)); the code has no default |
   | `ANTHROPIC_API_KEY` | your key, in single quotes |
   | `ANTHROPIC_WORKSPACE_ID` | only if your key is not bound to one workspace (the API otherwise answers 400 "must include the anthropic-workspace-id header") |
   | `ANTHROPIC_TIMEOUT`, `HTTP_WRITE_TIMEOUT` | the template's `60` / `75`; the provider timeout must stay below the write timeout |
   | `EXTRACTOR_CONTRACT` | optional; `knowledge_extraction_v3` is recommended for daily use (it classifies depuis / pendant as grammar and keeps a contrast as one unit; recommended default, pending the owner's confirmation). Unset means `knowledge_extraction_v2`. The contract is part of each new extraction's provenance; earlier extractions keep theirs |
   | `OPENAI_MODEL`, `OPENAI_API_KEY`, `OPENAI_TIMEOUT` | only when a provider is `openai`: the backup, and the optional Listening and Speaking transcription features, which have no Anthropic option. Suggestions (`SUGGESTION_PROVIDER`), Reading (`READING_PROVIDER`), Writing feedback (`WRITING_PROVIDER`) and Speaking feedback (`SPEAKING_PROVIDER`) take `anthropic` or `openai` |
   | `FLH_HOST_PORT` | `8080` unless that port is taken |

   To use another settings file, set `FLH_DAILY_ENV=/path/to/file` in front of
   each command.

4. **Check the settings.** Nothing starts and no provider is called:

   ```bash
   cd ~/workspace/flh-nas-claude
   bash scripts/daily/flh-daily.sh check
   ```

   The check prints only non-secret facts, for example:

   ```text
   analysis:   anthropic — explicit requests call the provider and may be billed
   extraction: anthropic — explicit requests call the provider and may be billed
   suggestions: disabled — off
   listening:  disabled — off
   reading:    disabled — off (authored examples still work)
   writing:    disabled — off (drafting and revising still work)
   speaking transcription: disabled — off (type the transcript)
   speaking feedback: disabled — off (recording and transcripts still work)
   daily listening: off
   ANTHROPIC_MODEL: set · ANTHROPIC_API_KEY: set · ANTHROPIC_WORKSPACE_ID: not set · ANTHROPIC_BASE_URL: default (public Anthropic API) · timeouts: provider 60s < write 75s
   database:   /home/<you>/flh-daily-data/app.db
   browser:    http://127.0.0.1:8080/  (loopback only)
   dictionary: off
   sign-in:    off — anyone who can reach the port can use the workbench
   ```

   (The template's settings; the lines follow the script's `check` output.)

   It refuses, naming the problem, when:
   - the file is missing or readable by others;
   - a provider is not stated explicitly;
   - a key or model is missing;
   - the data directory is missing, not private, inside the repository, or an
     acceptance session;
   - the timeouts are inverted;
   - `FLH_DICTIONARY_FILE` is set but the file does not exist or `FLH_UID`
     cannot read it ([DICTIONARY.md](DICTIONARY.md)).

5. **Existing data (optional).** If you already have a daily database, first
   make a verified backup of it with RELEASE.md's **Migrate the daily
   database** block. Then restore that backup here:
   `bash scripts/daily/flh-daily.sh restore <that backup directory>`.

### Choosing and changing the model

The model is one line in your settings file; nothing in the code picks one.

| Provider | Recommended (2026-11-22) | Why |
|---|---|---|
| Anthropic (daily) | `ANTHROPIC_MODEL=claude-opus-5-5` | Anthropic's current default model. Measured 2026-11-22: about $0.03 per question (one analysis plus one extraction); the 472-request extraction baseline extrapolates to about $4.9. For lower cost, `claude-sonnet-5-5` or `claude-haiku-5-5` use the same settings; the choice is yours (recommended default, confirmed by the owner) |
| OpenAI (backup) | `OPENAI_MODEL=gpt-5.6-luna` | In the owner's 2026-11-22 run (same questions, fresh databases) it passed 51/51 steps, answered faster than `gpt-4o-mini` and wrote clean vocabulary headwords |

To change models: edit `ANTHROPIC_MODEL` (or `OPENAI_MODEL`), run
`flh-daily.sh check`, then `flh-daily.sh up`. Use `up`, not `restart`, after
any change to the settings file: `restart` restarts the existing container,
which keeps the values it was created with. New analyses and extractions
record the new model in their provenance (`anthropic:<model>:…`); earlier
versions keep the model that produced them.

When a model is retired or the name is wrong, nothing is stored and the
workbench shows `(502) analysis provider does not offer the configured model;
change OPENAI_MODEL or ANTHROPIC_MODEL` (code `provider_model_unavailable`). The
server log has one line such as `provider call failed: provider=anthropic
model="…" contract=… status=404 reason=provider_model_unavailable`.

Each answered call also logs its token counts (`provider usage: … input_tokens=…
output_tokens=…`), so `flh-daily.sh logs` shows what a session used.

## 2. Start, stop, restart [NAS]

```bash
cd ~/workspace/flh-nas-claude
bash scripts/daily/flh-daily.sh up        # build if needed, start, wait until healthy
bash scripts/daily/flh-daily.sh status    # settings summary + docker compose ps
bash scripts/daily/flh-daily.sh logs -f   # follow the server log (never shows keys)
bash scripts/daily/flh-daily.sh stop      # stop; container and data kept
bash scripts/daily/flh-daily.sh start     # start the stopped container again
bash scripts/daily/flh-daily.sh restart
```

- **`up`:** prints `ready at http://127.0.0.1:8080/` and the tunnel command.
- **Rebuilding:** run `up` again after updating the checkout. **Back up first**:
  a newer image may migrate the database (see Section 6).
- **Same container as plain Compose:** this is the Compose project from
  `compose.yaml` (`french-learning-hub`), so `docker compose ps` shows the same
  container.
- **Don't mix in plain `up`:** don't run plain `docker compose up` for daily
  use, because it would drop your settings.

## 3. Browse from another machine [Mac]

The service listens on the NAS loopback only. Replace `<NAS_SSH_HOST>` with the
alias or `user@address` you use for `ssh`:

```bash
ssh -N -L 8080:127.0.0.1:8080 <NAS_SSH_HOST>
```

Then open `http://127.0.0.1:8080/`.
- **Same origin:** the browser's Host and Origin are both `127.0.0.1:8080`, so
  saving and decisions work without any extra origin setting.
- **Port taken on the Mac:** use another local port
  (`-L 18080:127.0.0.1:8080`) and open that port instead.

**Password (optional).** The tunnel above needs no password: the service is on
the NAS loopback. If the service is ever reachable from other machines without
the tunnel, turn on sign-in first (full rules:
[RELEASE.md "Signing in"](RELEASE.md#signing-in-optional)):

1. On the NAS: `install -d -m 700 ~/.config/flh/auth`, then
   `install -m 600 /dev/null ~/.config/flh/auth/password` and write the password
   (12+ characters) into it. Optionally a `token` file (32+ characters) in the
   same directory for the command-line tools.
2. Add to `~/.config/flh/daily.env`: `FLH_AUTH_MODE=session`,
   `FLH_AUTH_SECRETS_DIR=/home/you/.config/flh/auth`,
   `FLH_AUTH_PASSWORD_FILE=/run/flh-auth/password` (and
   `FLH_AUTH_TOKEN_FILE=/run/flh-auth/token`). Run `flh-daily.sh check`, then `up`.
3. In the browser open `/api/auth/login`, sign in, and you land on the
   workbench. The session lasts 12 hours (`FLH_AUTH_SESSION_TTL`) and ends when
   the service restarts (`up`, `restart`, `backup`, `restore`). Without a
   session the workbench shows a notice with a **Sign in** link to that page (in a
   new tab when the page was in use, so unsaved text stays; then come back and try
   again). It has no control for signing out. A wrong password shows the server's JSON error. Five wrong
   passwords from one machine within a minute make that machine wait a minute;
   other machines are not affected.

Without `FLH_AUTH_MODE` nothing changes. `/healthz` and `/readyz` stay open.

## 4. What calls a model, and what never does

| Step in the workbench | Model call? | Result |
|---|---|---|
| 1. **Add a learning question** → **Save question** | **No** | A record with your text as typed (outer whitespace trimmed), state `unanalyzed` |
| 1a. **Add a learning question** → **Have I asked this before?** | **No** | Nothing is stored. Lists up to 10 of your earlier records that share words with the question, with your original words, the record, the explanation in force (and whether you corrected it) and the Concepts |
| 2. **Capture JSON** → **Import capture** | **No** | The record and, if the JSON has one, its analysis as an `unreviewed` candidate (`imported:<source>:…` provenance). Importing never means you accepted it |
| 3. **Request analysis…** → **Create a new analysis version** | **Yes**, once, `AI_PROVIDER` | A new immutable analysis version, `unreviewed`, provenance `anthropic:<your model>:fr_l2_taxonomy_v1.explanation_en_zh_v1` (or `openai:…`), with English and Chinese explanations from the same call. **Accept**, **Correct** or **Reject** are your separate decisions and call nothing |
| 4. **Request extraction…** → **Send to the extraction provider** | **Yes**, once, `EXTRACTOR_PROVIDER` | Refused before any call when the record has no analysis or its latest analysis was rejected. Otherwise a new extraction version with **zero or more** units, provenance `anthropic:<your model>:knowledge_extraction_v2` (`…_v3` with `EXTRACTOR_CONTRACT=knowledge_extraction_v3`; or `openai:…`), each statement in English and Chinese from the same call |
| 5. **Concept Review**: SAME, NEW CONCEPT, … | **No** | Only your explicit decision is recorded. Nothing is filed automatically |
| 6. **Concept Review → AI suggestions** → select at most 10 units → **Generate suggestions** | **Yes**, once per request, `SUGGESTION_PROVIDER` (optional, default `disabled`) | A stored suggestion run, provenance `anthropic:<your model>:concept_suggestion_v1` (or `openai:…`): for each unit an existing Concept from at most 5 candidates, *no suitable candidate* or *uncertain*, with a short reason. Nothing is filed. A unit with no candidate is not sent |
| 7. **Confirm SAME to Concept #n** on one suggestion | **No** | A human SAME, recorded only if the unit and Concept are still in the state the suggestion saw; otherwise it is refused as stale. **Leave unused** records nothing: the item stays open and it is not DISTINCT or any other label |
| 8. Any **Open …** / **← Back to …** link between views | **No** | Opens a read-only view; nothing is recorded |
| 9. **Listening → Prepare exercise** | **Yes**, once, `LISTENING_PROVIDER` (optional, default `disabled`) | One exercise over your own transcript, checked against it before it is stored ([§9](#9-listening-practice-with-your-own-transcript)) |
| 10. **Listening → Pull now**, `flh-daily.sh listening-pull` or the timer | Only the parts you enabled (optional, all default off) | A YouTube playlist metadata read; at most one preparation per day (`LISTENING_AUTO_PREPARE`); one Telegram message for that lesson (`LISTENING_NOTIFY`) ([§10](#10-daily-listening-pull-prepare-notify)) |
| 11. **Reading → Use this example**, reading, answering, revealing | **No** | An authored lesson with its reviewed exercise; nothing is sent while you read or answer ([§11](#11-reading-practice)) |
| 12. **Reading → Prepare exercise** (your own passage) | **Yes**, once, `READING_PROVIDER` (optional, default `disabled`) | One exercise over your exact passage, checked before it is stored ([§11](#11-reading-practice)) |
| 13. **Writing**: start a task, save, revise and compare versions | **No** | Each save is a new version; earlier versions never change ([§12](#12-writing-practice)) |
| 14. **Writing → Request feedback on version N** | **Yes**, once, `WRITING_PROVIDER` (optional, default `disabled`) | One report about that version only, its quotes checked against its exact text ([§12](#12-writing-practice)) |
| 15. **Speaking**: record, play back, upload a file, type or correct a transcript, compare | **No** | The audio stays in your browser and is never stored; a take keeps only its type, size, digest and duration ([§13](#13-speaking-practice)) |
| 16. **Speaking → Send audio for transcription** | **Yes**, once, `SPEAKING_TRANSCRIPTION_PROVIDER` (optional, default `disabled`) | That take's audio is sent once and not stored; you check and confirm the transcript ([§13](#13-speaking-practice)) |
| 17. **Speaking → Request feedback on version N** | **Yes**, once, `SPEAKING_PROVIDER` (optional, default `disabled`) | One report about that confirmed transcript only; nothing about pronunciation ([§13](#13-speaking-practice)) |
| 18. **Mistake Notebook**: browse, filter, mark for retry, retry session, Grammar / Vocabulary | **No** | Reads saved records and their stored sources; marking is your explicit choice; retry answers and self-checks are not saved ([§14](#14-mistake-notebook)) |

**Have I asked this before?** (在中文界面是 **这个我问过吗**) is keyword matching
on this server only. It reads the question and context you wrote in earlier
records, not explanations or Concept names, ignores case and accents, treats
« œ » and "oe" (« æ » and "ae") as the same, and matches the start of a word.
Common French and English words such as « pourquoi », « expliquer » or « the »
do not list a record by themselves unless the text has no other word. Chinese is
compared by pairs of adjacent characters, so « 为什么用现在时 » also finds
« 这里为什么要用现在时 »; pairs from question phrases such as 为什么, 怎么 or 区别
likewise do not list a record by themselves unless there is nothing else. There
is no Chinese word segmentation: a record can show up, usually low in the list,
for one shared pair that means nothing. It does not understand meaning:
synonyms, other conjugated forms that do not share the beginning, and typos are
missed. If a record was analyzed again, a correction or rejection made on the
older version is not shown here; open the record to see it.

Suggestion requests use more tokens than one analysis (up to 10 units and 5
candidates each), so allow `ANTHROPIC_TIMEOUT` (or `OPENAI_TIMEOUT`) headroom
as for extraction.

Every request is sent once and never retried automatically. If no response
arrives, the workbench says the outcome is unknown rather than failed. Use
its check or explicit resend controls; the server shows whether a new version
was stored. Each analysis or extraction request may be billed by your
provider.

## 5. Where a record stands, and what to do next

Every record detail starts with **Where this record stands**. It is read from
the server's current records each time the record is shown; nothing in it is
stored.

| Step | What it is | When it is done |
|---|---|---|
| 1. **Analysis** | Describes and classifies your question (category and explanation). It is **not** knowledge yet | You accepted or corrected the latest version |
| 2. **Extraction** | Produces the knowledge statements (**units**). The units, not the analysis, are what you file | A current extraction exists (zero units is a valid result) |
| 3. **Concept decisions** | Your explicit SAME / NEW CONCEPT (files the unit) or INVALID (sets it aside) per unit | No current unit awaits review |

The **Next:** line names one action:

| Next says | Do this |
|---|---|
| Request analysis below | **Request analysis…** (one provider call) |
| Review analysis vN below | **Accept**, **Correct** or **Reject**, then request extraction. Extraction is allowed without review, but it then uses an unchecked interpretation |
| The latest analysis was rejected | Request a new analysis; extraction is refused until then |
| Request extraction below | **Request extraction…** (one provider call) |
| Nothing to file: extraction vN found no knowledge statements | Nothing; request another extraction only if you expected units |
| N of M units await a decision | **Open unit #N in Concept Review**, or select those units under **AI suggestions** |
| Nothing is left to decide | Done. Each filed unit says **Filed under Concept #N (CURRENT SAME …)** and links to it |

**Moving between views without losing your place:**
- **Open Concept #N in Knowledge Library** on a filed unit (or in a reviewed
  unit's inspection) opens that Concept.
- On the Concept, **View source record #N** shows the unit's original question.
  **Open record #N in Learning Records** opens that record.
- An AI suggestion offers **Open record #N** and, once the unit is filed,
  **Open Concept #N**.
- The **← Back to …** banner returns to the record, AI suggestions or the
  library exactly as you left them. Leaving AI suggestions keeps the open run;
  coming back re-reads it.

**Three distinctions to keep in mind:**
- **A suggestion is advisory.** Generating suggestions records nothing. Only
  **Confirm SAME** on one item records a human SAME, after the server re-checks
  the state.
- **A confirmed SAME can later become history.** The unit's CURRENT SAME is
  what counts now. A later correction moves it, and the earlier decision stays
  visible as history.
- **"No suitable candidate"** applies only to the at most 5 candidates the
  model was shown. Another Concept may still fit.

## 6. Backup and restore [NAS]

```bash
bash scripts/daily/flh-daily.sh backup
```

**What it does:**
- stops the service if it is running;
- copies `app.db` and its present WAL/SHM files into
  `<FLH_DATA_DIR>.backups/flh-<UTC time>/` (mode 700);
- requires `PRAGMA integrity_check` to be exactly `ok`;
- writes `SHA256SUMS`;
- starts the service again if it was running.

On any failure it stops and leaves the service stopped. Copy backups off the
NAS as well. Back up before every image upgrade.

```bash
bash scripts/daily/flh-daily.sh restore <FLH_DATA_DIR>.backups/flh-<UTC time>
```

**What it does:**
1. Verifies `SHA256SUMS` and that the filesystem beside `<FLH_DATA_DIR>` has
   room for the copy.
2. Copies the backup into a staging directory and checks its integrity.
   The service keeps running during steps 1–2.
3. Stops the service, then renames the current data directory to
   `<FLH_DATA_DIR>.before-restore-<time>`. That copy is kept, never deleted.
4. Moves the staged copy into place.
5. Checks that the service can write the restored files
   (`scripts/release/restore_write_check.py`). `/readyz` alone passes on a
   database the service may not write, and a backup kept read-only restores
   read-only.
6. Recreates the container **with the same settings file**.

**If it fails:**
- **Steps 1–2** (a checksum mismatch, not enough space, a full disk or a
  read-only destination during the copy, an integrity failure) change no data
  and **do not stop the service**. A partial staging copy is removed; an
  integrity failure keeps it for inspection. The message names the cause; fix
  it and run `restore` again.
- **Step 4:** if the move fails, the original directory is put back and the
  service stays stopped until you run `start`.
- **Step 5:** when the write check fails, the restored data is already in
  place (the previous data kept aside) and the service stays stopped. Make the
  files writable as the message says (for example `chmod 600` on
  `<FLH_DATA_DIR>/app.db*`), run the printed check again, then `start`.

After a restore, check the records you expect.

### Health check [NAS]

```bash
bash scripts/daily/flh-daily.sh status          # settings summary + "(healthy)" in docker compose ps
curl -fsS http://127.0.0.1:8080/healthz         # {"status":"ok"}: the process answers
curl -fsS http://127.0.0.1:8080/readyz          # {"status":"ready"}: SQLite is reachable
```

Use your `FLH_HOST_PORT` instead of `8080`. `up`, `start`, `restart`, `backup`
and `restore` already wait for the container's own `/readyz` healthcheck.

### Upgrade [NAS]

Migrations are forward-only (RELEASE.md, **Upgrades and migration rollback
limits**). Always back up first, and keep the image that works under a second
tag. That is what you go back to if the upgrade fails:

```bash
bash scripts/daily/flh-daily.sh backup          # note the printed backup directory
docker image tag french-learning-hub:local french-learning-hub:before-upgrade
# update the checkout to the new version (your own Git step)
bash scripts/daily/flh-daily.sh check
bash scripts/daily/flh-daily.sh up              # rebuilds the image, starts, waits until healthy
curl -fsS http://127.0.0.1:8080/readyz
```

`up` builds the new image first. If the build fails, it stops there and the
old version keeps running ("the build failed; nothing was stopped or changed").

`up` also protects you when you forget the first line: if the database lacks a
migration the new version ships, it prints "this version applies N pending
migration(s) … when it starts"; after the build it stops the old service and
takes the same verified backup before it starts the new version. If that backup
fails, nothing is upgraded ("pre-upgrade backup FAILED; nothing was started or
migrated"). The manual backup above is still the one to note down, together
with the image tag.

An `up` that was cut off halfway (a closed terminal, a reboot) can leave an app
container in Docker's state "created", and the next `up` would then start
nothing. `up` removes such a container (only one in state "created") before it
starts the service.

When `up` fails, it says so after 60 s: "the service did not become healthy
… See: … logs". `bash scripts/daily/flh-daily.sh logs --tail 50` shows why.

**The server itself refuses an unbacked upgrade** (R6-WB-003). When the
database holds learner data and the new version has migrations it lacks, the
server migrates only if `<FLH_DATA_DIR>/app.db.migrate-backup.json` records a
verified backup whose files are byte-identical to the database (the wrapper
writes it right after the pre-upgrade backup above), or if `FLH_MIGRATE=apply`
is set (not forwarded by Compose). Otherwise it migrates nothing and stays up
with `/readyz` answering 503 `{"status":"not_ready","reason":"migration_backup_required"}`,
so `up` reports "did not become healthy". The log names the pending migrations
and the commands:

```bash
bash scripts/daily/flh-daily.sh logs --tail 20   # "migrations: REFUSED, not ready: …"
bash scripts/daily/flh-daily.sh up               # takes the backup, records it, starts again
```

Outside the wrapper (`go run ./cmd/server`, a hand-run container): stop the
server, back up `app.db*` with a `SHA256SUMS` file, then
`go run ./cmd/flh-migrate mark-backup -db <DB_PATH> -backup <BACKUP_DIR>`;
`go run ./cmd/flh-migrate status -db <DB_PATH>` says what the server would do
and never writes (exit status `0` when the server would start, `1` when it would
refuse or cannot read the database). "unknown to this binary" lists ledger
migrations this checkout does not ship: a newer version migrated the database,
so do not run this one on it (roll back as below). `up` and the server's log
say the same without stopping. A write after the backup makes the record stale; take a new one.

### Roll back a failed upgrade [NAS]

`restore` recreates the container from the image currently tagged
`french-learning-hub:local`; it does not rebuild. If that is still the newer
image, it would migrate the restored database again. Never start an older
image on a newer database. Use this order:

```bash
bash scripts/daily/flh-daily.sh stop                                        # 1. stop the failed service
docker image tag french-learning-hub:before-upgrade french-learning-hub:local  # 2. the known-good image
bash scripts/daily/flh-daily.sh restore <FLH_DATA_DIR>.backups/flh-<time of the pre-upgrade backup>  # 3.
curl -fsS http://127.0.0.1:8080/readyz
```

- **Check out the previous version** (your own Git step) before the next `up`,
  because `up` rebuilds the image from the checkout.
- **No `before-upgrade` tag?** In step 2, check out the previous version and
  run `docker compose build app` in the repository directory instead. Building
  needs no settings and starts nothing.
- **Data written after that backup is not carried back.** The replaced data
  stays in `<FLH_DATA_DIR>.before-restore-<time>`.
- **A newer image will not silently migrate the restored data again.** The
  restore replaces the data directory, so the backup record from the failed
  upgrade is not in the new one; a newer image started on it refuses with
  `migration_backup_required` until you back up and upgrade on purpose.
- **Nothing was migrated?** If the release notes say "Nothing to migrate" (for
  example v1.3.0 to v1.4.1: both ship `001`–`022`), the database is not newer.
  With the previous version checked out, `go run ./cmd/flh-migrate status -db
  <DB_PATH>` says `unknown to this binary: none`, and going back needs no
  restore: check out the previous version and run `up`, and what you wrote since
  the upgrade stays. Take a backup first anyway. Remove settings the previous
  version does not know before that `up` (for example `SPEAKING_PROVIDER=anthropic`
  is refused by v1.3.0's `check`). This was tried with the two server programs
  in process on a synthetic database, not with Docker.
- **Going back from this version to v1.4.1 (migrations `025` and `026`).** They only
  add tables (`content_error_reports`, `saved_phrases`, `saved_phrase_events`); no
  existing table or row changes. Rehearsed without Docker on a synthetic database with
  rows in every table (`scripts/validation/upgrade_nodocker/rehearse.sh`): the v1.4.1
  server **does** start on a database that already ran `025` and `026` (`/readyz` 200,
  every older table unchanged, one "migrations: warning … unknown to this program" log
  line), so a failed upgrade does not leave the data unreadable. That is still not a
  supported way back: v1.4.1 cannot show what you saved or reported in the new
  tables, and a later rollback target may not be this forgiving. To return to exactly
  the state before the upgrade, use the restore order above; the restored database has
  the old ledger (`022`), and the next `up` backs up and migrates again.
- **Rehearsed:** this order was exercised end to end with real Docker in an
  isolated project. See
  [V1-RELEASE-REHEARSAL](validation/V1-RELEASE-REHEARSAL.md).

## 7. Shortest real-question walkthrough

1. **[NAS]** `bash scripts/daily/flh-daily.sh up`.
2. **[Mac]** Run the tunnel, then open `http://127.0.0.1:8080/`. Click
   **Learning Records**, then **Add a learning question**.
3. Type a real question under **Your question**, add the context, and click
   **Save question**. Nothing is sent to a model. Then click
   **Open saved record #N**. **Where this record stands** says
   "Next: Request analysis below".
4. Click **Request analysis…**, then **Create a new analysis version**. That
   is one provider call. Read it, then **Accept**, **Correct** or **Reject**.
5. Click **Request extraction…**, then **Send to the extraction provider**.
   That is one provider call. Zero units is a valid result.
6. For each unit, click **Open unit #N in Concept Review** (in the stage
   summary) or **Review unit #N in Concept Review**:
   - read the unit and its original question;
   - inspect a candidate's contents;
   - decide SAME or NEW CONCEPT explicitly.
   Optionally, **Concept Review → AI suggestions** proposes an existing
   Concept for selected units; confirm one item at a time or leave it unused.
7. **← Back to record #N**: the stage now says the unit is filed. Click
   **Open Concept #N in Knowledge Library** to see the Concept and each unit's
   source record.
8. **[NAS]** `bash scripts/daily/flh-daily.sh backup` when you finish a session.

## 8. Recall practice from a Concept

Recall practice reads only. It sends no write and calls no model, so it needs
no backup.

1. **[Mac]** Open **Knowledge Library** and then a Concept that at least two
   of your questions support, such as the `en` Concept from the positive SAME
   walkthrough.
2. Under **Recall practice**, click **Start recall practice…**. Tick the
   questions that make good prompts (up to 5), then **Start practice**.
3. For each question, answer aloud or in **Your attempt**, then click
   **Reveal stored explanation**. Compare, click **Open the original source**
   if you want the record, and **← Back to practice**.
4. Mark **Recalled**, **Try again** or **Skip**. At the end, run the second
   pass over the **Try again** items, or **End practice**.

**Limitations:**
- **The reveal is the explanation stored for the unit.** Reusing it does not
  establish its linguistic quality, and practising does not demonstrate
  learning gains. Nothing judges your answer.
- **Nothing is remembered.** There is no score, schedule or history; leaving
  practice, switching the Concept or reloading the page discards the session.
- **Only current support is offered,** at most the first 10 supporting units,
  in the order the Library lists them, without shuffling.
- **The question is your record as written.** A question that gives the answer
  away, or a context that you need, is your choice to skip; the context is
  shown only on the source screen.

### 8.1 Recall practice across several Concepts

Same rules as above: reads only, nothing is remembered.

1. **[Mac]** In **Knowledge Library**, search (or browse) and tick the box before a
   Concept's name (a screen reader calls it *Practise this Concept: …*) on two to
   five Concepts. Retired Concepts have no box.
2. Click **Start recall practice across N Concepts**. Each Concept lists its
   current support (the first 5 supporting units), under **Concept #id** only.
   Tick up to 5 questions in all. A unit that two Concepts both list appears
   once. A Concept or source that cannot be read is under **Not offered**; the
   others still work.
3. Questions from different Concepts alternate, in the same order every time
   for the same choice. After **Reveal stored explanation**, the card says
   which Concept it came from.

## 9. Listening practice with your own transcript

**Saving, browsing and opening a video read only.** Only **Prepare exercise**
calls the provider, and only when `LISTENING_PROVIDER=openai` is in your
settings file (then `check` shows `listening:  openai — explicit requests call
the provider and may be billed`). **Save learning record** creates one ordinary
learning record.

1. **[Mac]** Open **Listening**. Paste a YouTube video link, a title and the
   French transcript you have; then **Save material**. Without a transcript the
   lesson says **Waiting for a transcript** until you paste one.
   Instead of typing timed lines you can use **Load a subtitle file (.srt, .vtt,
   .txt)**, or paste the text of YouTube's transcript panel into the box and
   choose **Convert the pasted text**. Read the result before saving; the file
   stays on your device. Over 200 lines, **Merge neighbouring lines to fit 200**
   joins lines without removing words; over 12,000 bytes, take a shorter extract.
2. Click **Prepare exercise**: one request. The lesson shows two to four French
   questions; the transcript, answers and notes stay hidden.
3. Watch the video (**Open the video on YouTube ↗**), answer, then click
   **Reveal answers and evidence**. Compare with the reference answer, its
   reason (Explanation language applies) and the cited lines of your transcript;
   a timestamp link opens the video at that point when your source gave one.
4. On a question you missed, click **Save as a learning question…**, write what
   you missed or want to ask, check the attached context, and click
   **Save learning record**. **Open record #N in Learning Records** shows it; it
   then follows the usual analysis → extraction → Concept path.

**A synthetic rehearsal** (no real video, no billed call): the Go test
`TestListeningLesson_PrepareReopenAndSaveMissedPoint` runs this whole path
against a local fake provider with the authored transcript in
[examples/listening/](../examples/listening/). To see it in the workbench
without a provider, save that transcript with any well-formed link (for
example `https://youtu.be/FLHlisten01`, which is not a real video) and leave
`LISTENING_PROVIDER=disabled`: the lesson says preparation is off.

**Typing French.** Under the dictation answer, the Writing editor, the question
field, the Speaking transcript and wording boxes, the Notebook Practice boxes
and the record search box there is a row of French characters (é è ç œ « » ’ …; **⇧** or a
held Shift gives capitals). A click inserts at the cursor; while a phone or other input method is in the
middle of a word it inserts nothing and asks you to finish the word first. It is one Tab stop;
the arrow keys move along it. The browser's Undo may not remove a character
added this way: delete it as usual.

In dictation: **Ctrl+Enter** (**⌘+Enter**) checks, **Alt+↓ / Alt+↑** go to the
next or previous sentence, **Esc** stops the sentence being played, and
**Ctrl+Shift+Enter** switches **Only sentences that showed differences**. No
shortcut starts playback; use a play button (click, or Enter / Space on it).

**Local voice and dictation** (no provider, nothing billed). A lesson with a
transcript can be read aloud by a French voice installed on your **[Mac]** or
other device and offers sentence dictation with hints about what differs. The
voice is machine-synthesised, an online voice is never used, and what you type
stays on the page. Steps and limits:
[LISTENING_WORKBOOK.md](LISTENING_WORKBOOK.md#local-voice-and-dictation). It
works the same for your own transcript and the workbook scripts.

**Limitations:**
- **You supply the transcript.** Nothing is transcribed, downloaded or read
  from YouTube captions. Timestamps exist only where your source gave them.
- **The exercise is generated.** Its references are checked against your
  transcript (existing lines, verbatim excerpts, no invented times), but the
  quality of its questions and French has not been evaluated with a real
  model. It is a self-check, not an exam score or a CEFR level.
- **Answers and self-checks are not saved.** Leaving the page discards them.
- **A failed preparation is shown, never retried.** Click again only if you
  want another (possibly billed) request. If the answer is lost, the page looks
  the request up before anything else; if the outcome is unknown (a timeout or
  a dropped connection after sending), it says so, and a new request needs
  **Retry preparation (may be billed again)**.

## 10. Daily Listening: pull, prepare, notify

Optional. Every part is off until you enable it in your settings file, and the
server never starts a pull by itself: a pull runs when you press **Pull now**
in **Listening**, or run the same pull from the command line (or from a timer
you install).

**What a pull does:**
1. **Playlist** (`LISTENING_PLAYLIST_SOURCE=youtube`): reads one YouTube
   playlist's official metadata (video ID, title, date) with the YouTube Data
   API. Each new video becomes material marked **Waiting for a transcript** and
   **From your playlist**; a video already saved, by a pull or by hand, is never
   added twice. Private and deleted videos are skipped. Nothing is downloaded,
   scraped or transcribed.
2. **Preparation** (`LISTENING_AUTO_PREPARE=daily`, needs
   `LISTENING_PROVIDER=openai`): prepares **at most one lesson per day** in
   `LISTENING_TIMEZONE`, from the oldest playlist video you gave a transcript.
   One call, possibly billed. The button, the command and the timer share that
   one lesson a day.
3. **Notification** (`LISTENING_NOTIFY=telegram`, needs the daily
   preparation): one Telegram message for the lesson that pull prepared, with
   its title only (no transcript, answers, links or credentials). A video still
   waiting for its transcript never sends anything.

**Nothing retries by itself.** A failed or unknown step is shown on the
lesson and in **Last pull** and waits for you:
- **Preparation outcome unknown** (a timeout or a dropped connection after the
  request was sent): the provider may have finished and billed. Later pulls
  skip that video. Open it and choose **Retry preparation (may be billed again)**
  if you want another call.
- **Notification delivery unknown**: the message may have arrived. Check
  Telegram; send it again only with **Send again anyway (it may arrive twice)**.
  A refused or unsent message shows **Send the notification again**.
- **No answer from the server** after a click: the page first looks the request
  up by its key. If nothing is recorded yet, **Send the same request again**
  reuses the same key, so it can never prepare, pull or send twice.

**Set it up [NAS]:**
1. Create a YouTube Data API key restricted to the YouTube Data API (and, if you
   can, to your NAS address); make the playlist public or unlisted. Optionally,
   create a Telegram bot with @BotFather and get your chat ID.
2. Add the settings to your settings file (see the commented block in
   `scripts/daily/daily.env.example`): `LISTENING_PLAYLIST_SOURCE=youtube`,
   `LISTENING_PLAYLIST_ID`, `YOUTUBE_API_KEY`, then optionally
   `LISTENING_AUTO_PREPARE=daily`, `LISTENING_TIMEZONE=Europe/Paris`,
   `LISTENING_NOTIFY=telegram`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`.
3. `bash scripts/daily/flh-daily.sh check`: it shows `daily pull:`,
   `daily preparation:` and `daily notify:` lines without values. Then
   `bash scripts/daily/flh-daily.sh up` recreates the container with them.
   (Changing settings always needs `up`: the running container keeps the old
   values.)
4. Press **Pull now**, or run it from the command line:

   ```bash
   bash scripts/daily/flh-daily.sh listening-pull     # one pull now (manual)
   bash scripts/daily/flh-daily.sh listening-status   # settings, today's use, last pull
   ```

   Exit status: `0` done; `3` a step failed or is unknown (look at the lesson);
   `4` another pull was running, so nothing started; `5` daily listening is not
   configured; `2` wrong arguments; `1` error.

**Optional: a daily timer [NAS].** `scripts/daily/systemd/` has an example
user service and timer (07:30 Europe/Paris). Nothing installs or enables them.
To use them, copy both to `~/.config/systemd/user/`, replace
`/path/to/french-learning-hub` with your checkout, keep the `OnCalendar` zone
equal to `LISTENING_TIMEZONE`, then:

```bash
systemd-analyze verify --user ~/.config/systemd/user/flh-listening-pull.timer
systemctl --user daemon-reload
systemctl --user enable --now flh-listening-pull.timer
systemctl --user list-timers flh-listening-pull.timer
loginctl enable-linger "$USER"   # only if it must run while you are logged out
```

The timer runs `flh-daily.sh listening-pull --scheduled`. A run missed while
the NAS was off is not run late. Runs never overlap: systemd does not start the
service while it is still running, and a pull refuses to start while another
one (the button, say) holds its database lease. To stop:
`systemctl --user disable --now flh-listening-pull.timer`.

**A synthetic rehearsal** (no real service): the Go tests
`TestDailyListening_*` (internal/transport/http) and
`TestListeningPull_*` (cmd/listening-pull) run every path above against local
fakes of YouTube, the model and Telegram.

**Limitations:**
- Not tried against the real YouTube, OpenAI or Telegram services; only local
  fakes. The YouTube Data API's daily quota applies (each request of up
  to 50 videos uses quota).
- The cap counts attempts, not successes: if today's attempt failed or is
  unknown, the next pull waits until tomorrow; you can still prepare that
  lesson yourself.
- A **Pull now** can take longer than `HTTP_WRITE_TIMEOUT` when the playlist,
  the model and Telegram are all slow (`check` prints a note). The pull still
  finishes; the page finds it by its key.

## 11. Reading practice

**Using the authored examples, reading, answering and revealing call no
model.** Only **Prepare exercise** on your own passage calls the provider,
and only when `READING_PROVIDER=anthropic` (it uses your `ANTHROPIC_MODEL`) or
`READING_PROVIDER=openai` is in your settings file.

1. **[Mac]** Open **Reading**. Either:
   - under **Authored examples**, choose **Use this example**. These are six
     original practice passages with reviewed questions, written in an A2–B1
     style; they are not official exam items; or
   - add your own: a title, the French passage (blank lines separate
     paragraphs) and, optionally, the `https` link where you found it, which is
     stored and never fetched.
     **Load a .txt or .md file** fills the passage (and an empty title) from a
     note on your device; from Markdown the front matter and wikilink brackets
     are removed, and other formatting stays for you to edit.
2. For your own passage, **Prepare exercise** sends one request. If no answer
   arrives, the page looks the request up first; an unknown outcome is shown
   and needs **Retry preparation (may be billed again)**.
3. Read and answer with the passage beside the questions. Then **Reveal
   answers and evidence**: the reference answer, the other accepted answers,
   plausible wrong answers with their reasons (authored examples), and the
   explanation (Explanation language applies). **Show in the passage (pN)**
   highlights the cited words. An inference question is labelled as one.
4. On a question you missed, choose **Save as a learning question…**, write
   what you missed, and choose **Save learning record**. The record keeps the
   lesson, question and excerpt, and links back with **← Back to Reading**.

**Save a word you meet (no provider, nothing billed).** Select a word or phrase
in the passage (at most 6 words, inside one paragraph) and press **Save word**:
it is kept with its sentence and where it came from. **Undo** removes it at once.
With the dictionary on, tapping a word shows **Save word** inside its answer
panel, so no long press is needed and nothing covers the line you tapped.
It works the same in a Listening lesson's full transcript once you have revealed
the answers. Saved words are marked in the text, listed under **Saved from texts**
on the Vocabulary page with the day you saved them (remove one there; press
**Meaning** to see it in your local dictionary), and can be practised there as a cloze
round, a dictation round or downloaded for Anki. A Knowledge Library search finds
only Concepts; when it finds nothing it links to these saved words. They are not Concepts: nothing
is extracted or explained, and accents matter (`café` is not `cafe`). Saving the
same word in the same sentence again changes nothing.

**Limitations:**
- A generated exercise is checked mechanically: real paragraphs, verbatim and
  unambiguous excerpts, a valid kind mix. The quality of its questions has not
  been evaluated with a real model.
- It is practice: there is no score, level or official exam claim, and your
  answers are not saved.

## 12. Writing practice

**Starting a task, writing, revising and comparing call no model.** Only
**Request feedback on version N** calls the provider, and only when
`WRITING_PROVIDER=anthropic` (it uses your `ANTHROPIC_MODEL`) or
`WRITING_PROVIDER=openai` is in your settings file.

1. **[Mac]** Open **Writing**. Either:
   - under **Practice tasks**, choose **Start this task**. These are three
     original practice tasks (an email or a message, A2 style); they are not
     official exam items. **Use the example draft** fills the editor with a
     first draft that contains mistakes on purpose; or
   - under **Your own task**, enter a title, the French prompt and, optionally,
     content points (one per line).
2. Write and **Save as version 1**. The live count follows the word convention
   shown with the task. Every save is a new version; an unchanged text is not
   saved again.
3. **Request feedback on version 1** sends that version once. The report says
   which version it is about. You see the hints first. If no answer arrives,
   the page looks the request up first; an unknown outcome needs **Request
   again anyway (it may be charged twice)**. Your versions are safe whatever
   happens.
4. Revise in the editor from the hints, then **Save as version 2**. Reveal
   **Show suggested wording** only when you want it. Version 2 has no feedback
   until you request it, because a report is never carried over. **Compare**
   shows what changed between two versions.
5. On a correction, choose **Save this mistake…**, type your revised wording,
   and choose **Save learning record**. The record keeps your phrase, your
   wording and the reason, names the task and version, and links back with
   **← Back to Writing**.

**Limitations:**
- Quotes are checked mechanically: a quote is shown in the text only when it
  occurs exactly once in that version. A repeated phrase gets no position, and
  a quote that is not in the text is listed separately. The quality of the
  feedback has not been evaluated with a real model.
- It is practice: the task rating is not a score, and there is no mark, level
  or official exam claim.

## 13. Speaking practice

**Recording, playback, typing and correcting a transcript, and comparing call
no model.** Only **Send audio for transcription** (with
`SPEAKING_TRANSCRIPTION_PROVIDER=openai`, or `local` for your own service, and
`SPEAKING_TRANSCRIPTION_MODEL`) and **Request feedback on version N** (with
`SPEAKING_PROVIDER=anthropic`, which uses your `ANTHROPIC_MODEL`, or
`SPEAKING_PROVIDER=openai`) call a model, each once per click. Anthropic
feedback has been tested against local fake servers only; no real request has
been made with it yet.

1. **[Mac]** Open **Speaking** and **Start** one of the three practice prompts
   (a voicemail reply to an invitation, a request for information, a change of
   plan). They are original practice prompts, not official exam items.
2. **Start recording**. The browser asks for the microphone: the workbench must
   be opened at `127.0.0.1` or `localhost` (the tunnel) for the browser to
   allow it. Speak, then **Stop**. Play the take back as often as you like:
   nothing has been sent. **Use as take 1** saves only its type, size, digest
   and duration.
   - If you refuse the microphone, or the browser cannot record, the page says
     so. Choose **Upload an audio file** (webm, m4a/mp4, mp3 or wav, at most
     2 minutes and 8 MB) or **Type what you said instead**.
   - If saving says "No answer arrived", choose **Check whether it was saved**
     before saving again. Saving again is safe anyway: the same recording, or a
     typed take while the last one is still empty, names the take already
     saved.
3. **Send audio of take 1 for transcription…** shows what will be sent (length,
   size, type, provider). **Send audio** sends it once. The audio is not stored;
   if you reload the page it is gone, and you can still type the transcript.
   If you still have the file, **Choose the same audio file again** takes it
   back (only a file with the take's SHA-256) so you can play and transcribe
   it. Saving the same audio twice keeps one take.
4. Check the machine transcript. Correct what was misheard, but keep your own
   words, mistakes included. Then **Confirm as version 1**. A later correction
   is a new version; confirmed versions never change. If no answer arrives,
   **Check whether it was saved** shows the saved version; confirming again also
   finds it instead of saving a second one.
5. **Request feedback on version 1**. The report says which take and version
   it is about, shows hints first, and never comments on pronunciation. If no
   answer arrives, the page looks the request up first; an unknown outcome needs
   an explicit **Request again (may be billed twice)**.
   - **Feedback off** (`SPEAKING_PROVIDER` disabled): the take offers a
     self-review instead. Tick the prompt's points your transcript covers (the
     ticks stay on the page and are never saved) and check the length against
     the target, then record the next take.
6. Record **take 2** from the hints. **Compare** shows the word differences
   between two confirmed transcripts and, for each point of the earlier
   version's feedback, whether the later transcript contains the suggested
   wording, still has the quoted words, or neither (a text check, not a
   judgement).
7. On an improvement, choose **Save this mistake…**, type how you would say it
   now, and **Save learning record**. The record names the exercise, take,
   transcript version and feedback, and links back with **← Back to Speaking**.
8. Back on **Speaking**, **Speaking practice** counts your takes: only a take
   whose latest checked transcript has feedback is completed; waiting, failed
   and unknown requests are counted apart. **Next steps** gives one suggestion
   per exercise with its reason (for example "the feedback suggests 2
   improvements. Answer again using them."), and **Open** goes to that take.
   **Continue where you left off** opens the exercise you worked on last that
   is not complete, at its take. An exercise never leaves the list because a
   provider is off: a failed or unknown request still says so, with what you
   can do instead (type the transcript, or review it yourself and answer
   again).
   **Attempts** in an exercise lists every take with its state and the report
   that counts. **Download all attempts (NDJSON)** saves the metadata,
   transcripts and feedback; there is no audio in it and no import.
9. **A corrected prompt.** When the prompt set corrects a prompt you already
   started, the exercise keeps the wording you answered (shown with its
   revision); **Show the corrected wording in the set** shows the new one and
   what changed. Your takes stay with the wording you answered; practising the
   corrected wording as a separate exercise is not available yet.

**Limitations:**
- Feedback reads text. It cannot hear pronunciation, intonation or fluency, and
  spelling or punctuation come from the transcriber.
- The 2-minute limit is measured by your browser; the server checks the size
  and that the audio sent is the take you recorded.
- It is practice: the task rating is not a score, and there is no mark, level
  or official exam claim.

## 14. Mistake Notebook

**Nothing here calls a model.** The notebook collects the records you saved
from an exercise (**Save learning record** in Listening, Reading, Writing or
Speaking), each linked to the exact item it came from.

1. **[Mac]** In any skill, save a miss as before. In Listening and Reading you
   can tick **Include my answer in the record**; it is off by default. Saving
   the same item again from a new form says "already saved as learning record
   #N" and saves nothing new.
2. Open **Mistake Notebook**. Filter by skill or by **Only items marked for
   retry**. **Show reference** reveals the reference answer or suggested
   wording. **Open source** opens the lesson, the writing task at that draft
   version, or the speaking take at that transcript version, with **← Back to
   Mistake Notebook**.
3. **Mark for retry** on the items you want to practise again, then open
   **Retry session**. For each item, read the prompt, try again, **Reveal
   reference**, and check yourself. If you typed an answer, the words that
   differ from the reference (or from the suggestion) are listed under it as
   hints; they can be wrong, another wording may also be right, and capitals,
   punctuation and symbols are not compared. The session saves nothing. At the end,
   **Practise only … not yet right** goes through just the items you marked
   **Not yet** again, and you can take the items you had off the retry list.
4. **Grammar** and **Vocabulary** list Concepts whose supporting units are all
   grammar or all vocabulary. **Unclassified** lists the rest, with the reason.
   A Concept opens in the Knowledge Library, where its source records are
   listed and **Recall practice** starts.
5. The **Home** tab names the seven learning sections and the Mock Exam and
   opens each one; **Open Grammar** and **Open Vocabulary** go straight to those
   views.

Reading an item: **What I got wrong** is your side (your words or included
answer, and your record). The reference says who wrote it: an **authored
reference** was written by the pack's author (authored does not mean
reviewed); a **system suggestion**
names the model and nobody reviewed it. If the lesson or transcript has a
newer version, the item says so and stays as it was saved; **Open source**
marks the question when the lesson still shows it, and says so when it does
not. If an item's stored source can no longer be read, it shows only its
stored reference; your record and retry mark are unchanged.

**This week**, on **Review Today**, counts the last seven days in your time
zone. **Previous week** and **Next week** move seven days at a time, up to 52
weeks back. An earlier week is counted from the records as they are now: a
notebook record you marked done counts on the day of its latest mark change, so
one you marked again since is missing there. Nothing is stored, and below 20
counted actions a week shows no percentage.

**Last 8 weeks**, on **Review Today** under the week's summary, lists the counts
of the week ending today and the seven before it, one row each: production
practice, reviewed, your corrections and feedback received. It is read only when
you open it, shows no percentage and stores nothing. A week that cannot be read
says so in its own row; close and open the table to try again.

**Days follow the device you read on.** Review Today and This week name each day
in your phone's or laptop's time zone. A tab left open overnight, or on a device
whose time zone you just changed, reads again when you come back to it. After a
change of zone, past work is shown on the days of the new zone: something done
on a Tokyo morning appears on the day before when read in Toronto. Details:
`docs/TIMEZONE.md`.

**A file for Anki.** The Vocabulary page (**Download all saved words for
Anki**, or **Download N ticked words for Anki** when you ticked some) and the
Mistake Notebook list (**Download for Anki**) make a text file you import in
Anki with File > Import. The file is made in the page from what it has already
read: nothing is sent anywhere, nothing is stored, and nothing is read back
from Anki, so what you do in Anki never reaches this app. It is not in the
public demo. Vocabulary: one note per saved word; the front is the word; the back
has the meaning in the explanation language you chose (marked "generated by"
the extractor: it is written by the AI), your saved example sentences
(marked "generated", as on the page) and the record numbers. Mistake Notebook: only the items on
the page that have a reference sentence; the front is your own sentence with
its category, the back is the reference sentence, the explanation, whether the
reference is authored or a system suggestion, and the record number. The page
says how many items were left out and why (no reference sentence, no sentence of
your own, or the same front as an earlier one: the first one is kept, and capital letters,
spacing and the two apostrophes do not make fronts differ). The file
is UTF-8 text, tab-separated, with the header lines `#separator:tab`,
`#html:true`, `#columns:Front` and `Back`, `#notetype:Basic` and `#deck`
(decks `French::Saved words` and `French::Corrected sentences`); its name carries the
day, such as `flh-saved-words-2026-12-13.txt`. A line break inside a note is
written as `<br>` (so `#html` is true) and a tab as a space; a `&`, `<` or `>` in
your text is escaped, so it stays text. If the vocabulary cannot be read
completely, no file is made and the page says why. The tests read the file back
with a strict parser; it has not been tried in a real Anki.

**Limitations:**
- Records saved before this feature, or without a source link, are not in the
  notebook. They are never linked by guessing, and their record says so.
- A self-check is not a score, a mastery level or a schedule.

## 15. Mock Exam

1. Open **Mock Exam** (or **Home → Open the Mock Exam**). Start **examen
   blanc 1** (9 questions, 20 minutes) or **entraînement express** (3
   questions, 90 seconds). The timer is the server's.
2. Read each document and choose an answer; each choice is saved as you make
   it ("Saved."). If a save fails, **Save again**. A reload or a lost
   connection loses nothing: open **Mock Exam** and **Resume exam #N**.
3. **Submit my answers** asks for confirmation. If the page cannot confirm the
   submission, **Check status**, or **Submit the same answers again**: a
   repeat returns the same result. At zero the page submits by itself; only
   answers saved before the deadline count.
4. The result shows each question with your answer, the authored answer, why
   your choice was wrong, the explanation, **Show evidence** in the document
   and the frozen source. It is authored practice, not an official score.
5. For a miss: **Save this missed point…** (explicit; it appears in the
   Mistake Notebook linked to the same authored question in Reading) and
   **Practise a related question** (one question, two minutes).

**Limitations:** reading comprehension only (no listening, writing or speaking
section yet); questions are multiple choice from the authored pack, so the
number of different exams is small.

## 16. Export your learning history

**Nothing here calls a model, and nothing is imported.**

1. **[Mac]** Open **Review Today**, then **Export or check your learning
   history…**. Choose whether to include **Speaking transcripts** and **Notes
   and drafts**, **Everyday questions**, **Original text of those questions**
   (only with Everyday questions) and **Saved vocabulary** (all off by default).
   **Everyday questions** means every learning entry, your Mistake Notebook
   records included, so their original text carries your notebook words even
   when **Notes and drafts** is off. Then
   **Preview the export**, then **Download .ndjson** (or **.txt**). Analyses,
   audio and credentials are never exported.
2. **Check an export file** compares a file you exported earlier with what is
   stored now. It writes nothing; rows of a file that fails its integrity check
   are shown as untrusted.
3. **[NAS]** From the checkout, the same export as files in a directory you
   choose (the image does not contain this command):

   ```bash
   install -d -m 700 ~/flh-exports   # the directory must exist
   go run ./cmd/history-export -url http://127.0.0.1:8080 -dir ~/flh-exports
   ```

   It writes `learning-history-<date>.ndjson` and `.txt` (`-name` changes the
   name before the extension) and never overwrites a
   file. `-transcripts` and `-notes` add those texts. `-entries` adds every
   learning entry without its texts, `-entry-texts` adds their original input
   and context, and `-vocabulary` adds saved terms (the same choices the page
   offers). Two more are offered here only, not on the page yet, and are off by
   default too: `-saved-phrases` adds the words you saved straight from a
   Reading or Listening text (only those still saved), each with its lesson,
   text version, position and date, but without the word and its sentence;
   `-phrase-texts` adds those (and implies `-saved-phrases`). `-starter-days`
   adds the starter course days you have done, by the same rule as the starter
   course page. With sign-in on, set
   `FRENCH_HUB_TOKEN_FILE` to a file holding the command-line token
   ([RELEASE.md "Signing in"](RELEASE.md#signing-in-optional)). The file must be
   readable by you alone (`chmod 600`). On Windows that cannot be told from the
   permission bits, so a token file is refused there: run the command inside
   WSL, with the file in your WSL home directory.

The format is `learning_history_export_v1` ([v1.1.0 notes](releases/v1.1.0.md)).

## 17. Export notes into an Obsidian vault

**Nothing here calls a model, and the command only reads the server.**

> The exported notes are ordinary files in your vault. If the vault is
> synchronized (Syncthing to a NAS, for example), what you export leaves this
> machine with it, and copies or old versions may stay there after you delete a
> note here. The command says this on every run.

**[NAS]** From the checkout (the image does not contain this command), with the
service running:

```bash
go run ./cmd/obsidian-export -url http://127.0.0.1:8080 -vault /path/to/your/vault
```

`-vault` is a directory on the machine that runs the command: for a vault that is
synchronized to other computers, that machine's copy. The letter-case check below
sees only what that copy holds. The command is not tested on Windows.

**Before the first real run, look with `-dry-run`.** Point it at your real vault
and read what it would do:

```bash
go run ./cmd/obsidian-export -dry-run -url http://127.0.0.1:8080 -vault /path/to/your/vault
```

It refuses what a run refuses, sends the same `GET` requests, and creates and
writes nothing in the vault: no `FLH/` folder, note or temporary file. Between
two lines starting with `dry run:` it prints the report of a run, so there
`written` means "would be written": each such line says `new note` or
`replaces the note of an earlier export`; `kept` (a file you wrote or edited, or
one in the way by letter case), `stale` and `leftover` are as below. Notes that
would stay as they are only appear in the counts. It prints paths and reasons,
not note texts. Give it the options you mean to run with (`-include-original`,
`-zone`). It cannot show what only writing shows (missing write permission, a
file system without hard links, a full disk), and the run reads the server and
the vault again, so its report differs if either changed in between. The exit
status is 0 when the plan or the run finished (kept, stale and leftover files
included), 1 when it was refused or failed, 2 for wrong arguments or an unusable
token file setting.

The vault directory must exist. Only its `FLH/` folder is written:

| Note | Holds |
| --- | --- |
| `FLH/flh-index.md` | links to every other note of the export |
| `FLH/flh-mistakes.md` | Mistake Notebook records: source ids, retry mark, reference answer, explanation, hint |
| `FLH/flh-vocabulary.md` | saved vocabulary: Concept, example unit, meaning, example sentence |
| `FLH/flh-week.md` | the last seven days' practice counts and your own corrections, by id |
| `FLH/flh-saved-phrases.md` | words saved straight from a Reading or Listening text and still saved: lesson, text version, position, starter course day, date |
| `FLH/flh-starter.md` | every starter course day with its level and theme, whether you have done it (the starter course page's rule) and each part's latest activity |
| `FLH/questions/flh-question-N.md` | one record: its effective explanation (a human correction is marked; a rejected one is not shown) and its Concepts |
| `FLH/concepts/flh-concept-N.md` | a Concept that a record or a saved word belongs to, with the records |

Note text is in Chinese; the French content and the explanations are as stored.
Every note starts with frontmatter (`type`, `source: FLH`, `flh_ids`,
`export_version: flh_obsidian_v1`, `includes_original`). `flh_ids` are record
ids on question and mistake notes, Concept ids on vocabulary and Concept notes,
saved phrase ids on the saved phrases note, the day numbers done on the starter
note, and empty on the index and the week, which name ids in their rows. A server
that does not offer saved phrases or the starter course gets those two notes
saying so. `[[...]]` links
point only at notes of the same export. The same data gives the same bytes: no
export time is written. The week is the one the server computes today.

Options:

- `-include-original` adds your own texts: questions and contexts, quoted words,
  recorded answers, Mistake Notebook record texts, exercise or task titles and prompts, and
  each saved phrase with the sentence you saved it from. Without
  it they are left out, and a generated or corrected text that repeats one of
  them word for word (12 characters or more) is replaced by a notice. **This is
  not anonymization:** explanations, corrections you typed yourself, corrected
  sentences, reference answers and Concept fields (target, scope, intent,
  features) are exported. A corrected sentence may differ from yours by a few
  characters, and any of these can paraphrase what you wrote, quote part of it,
  quote it with a word changed, or repeat something shorter than 12 characters.
  The check also errs the other way: when a whole text of yours, or one line of
  it (a question or its context, quoted words, a recorded answer, an exercise or
  task title or prompt, a saved phrase's sentence), is only a phrase of 12 characters or more
  (`après il faut que`), every Concept field, explanation or other generated text
  containing that phrase is replaced by the notice too. `-include-original`
  exports them.
- `-zone Europe/Paris` sets the time zone of the week (default `UTC`).
- `-url` (else `FRENCH_HUB_URL`, else `http://localhost:8080`). With sign-in on,
  set `FRENCH_HUB_TOKEN_FILE` to a file holding the command-line token
  ([RELEASE.md "Signing in"](RELEASE.md#signing-in-optional)). The file must be
  readable by you alone (`chmod 600`). On Windows that cannot be told from the
  permission bits, so a token file is refused there: run the command inside WSL,
  with the file in your WSL home directory (`-vault` is then a path as WSL sees
  it). The token is never written or printed.
- `-allow-remote-server` permits a server that is not on a loopback address.
  Use it only for your own instance. With a token such a server must be `https`:
  over `http` the command refuses, since the token would cross the network
  unencrypted. Without a token `http` is accepted, and the records cross the
  network unencrypted.
- `-invite-root DIR` names another directory of invited instances to refuse.

Audio and credentials are never exported.

Addresses in the exported text are broken on purpose so that Markdown does not
turn them into links: `://` is shown as `[:]//`, `www.` as `www[.]`, `mailto:`
and `xmpp:` as `mailto[:]` and `xmpp[:]`. `www.` directly after a Latin letter
(`Awww.`) is left alone. A bare e-mail address is left as it is.

**Invited instances are never exported.** The command refuses, before sending
anything, a server on a port of the invite tool's default range (18201–18299),
or whose port or host name belongs to an instance (also a removed one) under
`FLH_INVITE_ROOT`, `~/flh-invite` or `-invite-root`. An invited instance as the
invite tool creates it also has sign-in on and no command-line token, so it
answers 401. Limit: the server does not say who it belongs to, and the checks
see only the address you type and the invite roots on this machine. A tunnel or
proxy that gives an instance another port and host name, or an instance on
another machine reached by its domain with `-allow-remote-server`, is not
recognized; only its sign-in then stands in the way. Point the command only at
your own instance.

**Your files are safe in the following sense.** A note is replaced only if it
still is exactly what an export wrote (a marker line under the frontmatter
carries a checksum). A file of the same name that you wrote, or an exported note
that you edited, is kept and listed as `kept`; move it away to get a fresh one.
A kept note whose frontmatter still says it was exported with original texts is
listed with that remark: those texts are still in it.
Nothing is deleted: a note whose record or Concept is no longer exported is
listed as `stale`, with a remark when it was exported with original texts. A
symbolic link at the vault itself, `FLH/`, a subfolder or a note, or a `..` in
the vault path, stops the run before anything is written (links in the
directories above the vault are followed). If `FLH/` or a subfolder is moved or
replaced while a note is being written, the run stops there and takes back that
note; notes written earlier stay. For the instant between its checks such a note
does exist in the moved folder, where a synchronization tool could see it. A
folder moved away between two notes is not noticed as such: it is made again and
new notes go into it (a note that was to be replaced there stops the run).

A note never appears half written: it goes to a temporary file
`.flh-export-<16 hex digits>.tmp` beside it and takes its name in one step. A run
that is killed can leave that file. The next run that finishes lists it as
`leftover`; it may hold part of a note, original texts included, and its name
starts with a dot, so look for it outside Obsidian and delete it by hand (a
synchronization tool may have copied it to your other devices). New
notes need a file system with hard links (exFAT has none): without them the run
stops at the first new note.

Names that differ only in letter case are one name on Windows and, by default, on
macOS. Before writing, a folder such as `flh/` or `FLH/Questions/` beside the one
the export uses stops the run; a file such as `FLH/Flh-Week.md` keeps that note
from being written, and it is listed as `kept`.

The server is read with several requests, not as one snapshot: avoid editing in
the workbench during an export. A failed read writes nothing; if writing itself
fails, notes already written stay and the next run completes them.

## Troubleshooting

| Symptom | Cause / action |
|---|---|
| `flh-daily: … must be set` / `refused` | Fix the named setting in your settings file, then run `check` |
| Service restarts repeatedly | A configuration error (e.g. `AI_PROVIDER=anthropic requires ANTHROPIC_API_KEY to be set`); see `logs`. Values are never logged |
| `unable to open database file` | `FLH_UID`/`FLH_GID` do not own `FLH_DATA_DIR` |
| Extraction says it is not enabled | `EXTRACTOR_PROVIDER` is `disabled` in the settings, or the browser reached another server (check the tunnel's port) |
| Analysis or extraction: `provider_auth_failed` ("rejected the credentials") | Nothing was stored. The key is wrong, revoked or lacks access; for Anthropic, check `ANTHROPIC_WORKSPACE_ID` |
| `provider_model_unavailable` ("does not offer the configured model") | The model name is wrong or retired: change `ANTHROPIC_MODEL` / `OPENAI_MODEL` ([above](#choosing-and-changing-the-model)) |
| `provider_rate_limited` / `provider_billing` | Rate limit, quota or credit; wait, or check the provider console |
| `provider_workspace_required` | The Anthropic key is an organization key that is not scoped to a workspace: set `ANTHROPIC_WORKSPACE_ID` to the ID of the key's workspace |
| `provider_request_rejected` | The provider refused the request as built; `logs` shows the upstream status |
| `provider_unavailable` | The provider or the network is down; request again later. `logs` shows the upstream status |
| `invalid_output` | The model answered outside the contract (wrong or extra fields); nothing was stored. Request again, or try another model |
| An outcome is "unknown" | No response arrived; often a provider slower than its timeout (`ANTHROPIC_TIMEOUT` / `OPENAI_TIMEOUT`). Use the workbench's check, or raise both timeouts, keeping the provider timeout below the write timeout |
| `request host is not allowed` (403) | Browse through the tunnel at `127.0.0.1` or `localhost` |
| `up` says "did not become healthy"; `/readyz` answers 503 `migration_backup_required` | The new version has migrations and no backup was recorded for this database. Nothing was migrated. Run `up` again (it backs up and records the backup first); outside the wrapper use `flh-migrate` ([§6 Upgrade](#upgrade-nas)) |
| With `FLH_AUTH_MODE=session` the workbench shows errors (`401`) instead of your data, and no sign-in page appears | Open `/api/auth/login` and sign in: the workbench never opens that page itself, and a session ends after 12 hours by default or at any restart. If that address answers `404`, the running container predates the setting: run `up`; `check` must print `sign-in:    session — …` |
| Port in use | Change `FLH_HOST_PORT` in the settings file and the tunnel |
