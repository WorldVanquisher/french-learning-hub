# Learning capture import and capture CLI

Contract for `learning_capture_v1` import and the `cmd/capture` transport client.
Moved unchanged from `AGENTS.md` (lines 42–67 before the split); only headings changed.
The rules in `AGENTS.md` apply as well.

## Implemented capability

* A **structured learning capture import** (`POST /captures`, `GET
  /captures/{capture_id}`) that ingests a versioned `learning_capture_v1`
  document — a French discussion the user already had elsewhere — as a normal
  entry plus an optional version-1 analysis, in one atomic transaction. It is
  **not a chatbot** and makes **no AI call**: no model is contacted, no
  conversation is scraped, and only the structured fields are ingested. Imports
  are idempotent by a client-supplied `capture_id` (decided by a content
  fingerprint over the receipt table `learning_captures`); a differing
  resubmission conflicts rather than overwriting. Imported analyses reuse the
  shared taxonomy, the existing analysis validation, and server-constructed
  `imported:<source>:learning_capture_v1` provenance, and flow through the
  feedback, effective-resolution, and inventory features unchanged.
* A thin **capture CLI** (`cmd/capture`, backed by `internal/captureclient`)
  that reads a prepared `learning_capture_v1` document from a file or stdin and
  posts it, unchanged, to the backend's `POST /captures` endpoint over HTTP. It
  is a transport client only — **not a chatbot, analyzer, or importer that
  rewrites data**: it contacts no model, duplicates no server-side domain
  validation, and never modifies the payload. The backend URL resolves as `-url`
  flag → `FRENCH_HUB_URL` → `http://localhost:8080`. It handles the existing
  server outcomes (201 new, 200 idempotent replay as success, 409 conflict,
  400/422 validation, 500) and never leaks learning content or credentials into
  errors. `-batch FILE...` sends at most 100 files one request each in byte-wise
  path order (`internal/captureclient/batch.go`) and reports created / replayed /
  conflict / invalid / unconfirmed / not_attempted per file; `-batch -preview`
  makes no HTTP request. No automatic retry: a rerun of the same files lets the
  server receipt settle unconfirmed files. No new route, schema or migration.
