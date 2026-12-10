# Speaking v1

Contract for takes (metadata only), transcription, feedback, practice overview and export.
Moved unchanged from `AGENTS.md` (lines 674–716 before the split); only headings changed.
The rules in `AGENTS.md` apply as well.

## Speaking v1 (private workbench)

- Migration 018: `speaking_exercises` (authored prompts only, unique
  `prompt_id`), `speaking_takes` (audio METADATA only: type, size, SHA-256,
  browser-measured duration; there is no audio column), `speaking_transcriptions`
  + `speaking_transcription_requests`, `speaking_transcripts` (confirmed,
  immutable versions; origin `transcription`/`corrected`/`typed`),
  `speaking_feedback` + `speaking_feedback_requests` (about exactly one
  transcript version). Contract: `docs/ARCHITECTURE.md` §4.7, A.19.
- Recording and playback stay in the browser and send nothing. Never store
  audio (no column, file, log or browser storage). Audio leaves the browser
  only on an explicit transcription request, as base64 in JSON (do not loosen
  the browser boundary for it), checked first: accepted type, size, magic
  bytes and the take's SHA-256.
- `SPEAKING_TRANSCRIPTION_PROVIDER=openai` (+ `SPEAKING_TRANSCRIPTION_MODEL`)
  and `SPEAKING_PROVIDER=openai` or `anthropic` are opt-in, independent and
  default `disabled`. No language field, no prompt to the transcriber.
  Transcription has no Anthropic provider. `SPEAKING_PROVIDER=anthropic` reads
  `ANTHROPIC_*` and keeps the OpenAI generator's instruction, user payload,
  output (one strict tool), content refusals and unknown-outcome rule;
  provenance `anthropic:<model>:speaking_feedback_v1`. No fallback. Failure
  codes follow the Writing Anthropic adapter: a truncated answer or a 200 body
  that is not JSON is `invalid_output` (the OpenAI generator stores both as
  `provider_unavailable`).
- `SPEAKING_TRANSCRIPTION_PROVIDER=local` sends the take to the local Whisper
  service (`tools/speaking`, `tools/speaking/CONTRACT.md`) at
  `SPEAKING_TRANSCRIPTION_BASE_URL` with its own
  `SPEAKING_TRANSCRIPTION_TIMEOUT` and no key, so it runs beside OpenAI or
  Anthropic feedback. `SPEAKING_TRANSCRIPTION_MODEL` is the service's `deployment_id`,
  stored as `local:<deployment_id>:speaking_transcription_v1`; an answer naming
  another deployment is refused. Agents never run AWS commands for it.
- Feedback reads the confirmed text only. The server grounds quotes against
  that version. Categories exclude spelling, punctuation and pronunciation,
  and comments about pronunciation or scores are refused as `invalid_output`.
  A mistake is a capture (`source: manual`) on explicit confirmation only.
  Never in the public demo.
- Practice overview (`GET /speaking/practice`) and NDJSON export (`GET
  /speaking/export`) are read-only and derived on every read: a take's
  `state`, one queue item per exercise from its latest take, and counts in
  which only `feedback_ready` on the latest confirmed version is completed
  (a later request on that version never undoes it). Never drop a started,
  incomplete exercise from the queue because a provider is off: the reason
  follows from the take's state (`review_without_feedback` when feedback is
  off), and `request`/`request_enabled` say what can be sent now; failed and
  unknown stay failed and unknown. Self-review ticks stay in the page.
  The export never holds audio and has no import. The same audio SHA-256 in
  one exercise replays the existing take (`take_conflict` if its metadata
  differs); a typed save replays the latest take while it is typed and has no
  transcript. An exercise keeps its started wording; `pack_status` reports a
  corrected set and `current_prompt` shows it read-only (practising it needs
  a migration: `docs/plans/SPEAKING-PROMPT-REVISIONS.md`). Contract:
  `docs/ARCHITECTURE.md` §4.7, A.19.
