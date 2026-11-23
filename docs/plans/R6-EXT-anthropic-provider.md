# R6-EXT-001: Anthropic provider for analysis and extraction (design note)

Lane: extraction, run R6-20261122, base `9f09c6fc`. Owner of this note: the extraction lane.
Status: implemented in R6-EXT-002 … 008, 046, 047 on the lane tree; not merged.

## 1. Goal and non-goals

- Add `AI_PROVIDER=anthropic` (analysis) and `EXTRACTOR_PROVIDER=anthropic` (knowledge
  extraction), so daily use can run on Anthropic while OpenAI stays an optional provider.
- Keep the stored contracts unchanged: the same `fr_l2_taxonomy_v1.explanation_en_zh_v1`
  analysis payload and the same `knowledge_extraction_v2` units, validated by the same domain
  rules. Only the provenance prefix differs (`anthropic:<model>:<contract>`).
- No automatic fallback between providers, no retry, no streaming, no SDK dependency (the
  repository uses standard-library HTTP clients; the owner asked for `net/http` only).

## 2. Configuration

| Variable | Meaning | Default |
|---|---|---|
| `AI_PROVIDER` | `rule-based`, `openai`, `anthropic` | `rule-based` |
| `EXTRACTOR_PROVIDER` | `disabled`, `openai`, `anthropic` | `disabled` |
| `ANTHROPIC_API_KEY` | required when any selection is `anthropic`; never logged | — |
| `ANTHROPIC_MODEL` | required; no application default (like `OPENAI_MODEL`) | — |
| `ANTHROPIC_BASE_URL` | API root; `/v1/messages` is appended | `https://api.anthropic.com` |
| `ANTHROPIC_TIMEOUT` | seconds per request | `8` (below the 10 s HTTP write timeout) |
| `ANTHROPIC_WORKSPACE_ID` | optional; when set, sent as `anthropic-workspace-id` | unset (header not sent) |
| `ANTHROPIC_EFFORT` | optional `low`/`medium`/`high`/`xhigh`/`max`, sent as `output_config.effort` | unset (model default) |

- `AI_PROVIDER` and `EXTRACTOR_PROVIDER` resolve and validate the `ANTHROPIC_*` values
  independently, as the OpenAI selections already do; either may be Anthropic while the other
  is OpenAI, rule-based or disabled.
- The workspace header exists because the owner's key (2026-11-22) is not bound to a workspace
  and the API answered 400 "must include the anthropic-workspace-id header".
- A model that thinks before answering can exceed 8 s. The documented daily settings raise
  `HTTP_WRITE_TIMEOUT` and `ANTHROPIC_TIMEOUT` together (see the DAILY_USE proposal);
  the default stays below the write timeout, as it does for OpenAI.
- Model choice is the owner's (§7). The model name is never written into code or tests as a
  default; documents name a recommended model and say how to change it.

## 3. Wire contract (Messages API, raw HTTP)

- `POST {base}/v1/messages`, headers `x-api-key`, `anthropic-version: 2026-10-21`,
  `content-type: application/json`, and `anthropic-workspace-id` only when configured.
- Trusted instructions go in `system`; the untrusted learner payload is the only `user`
  message (the same JSON payload the OpenAI path sends).
- Structured output by **tool use**: one tool (`record_analysis` / `record_knowledge_units`)
  with `strict: true` and an `input_schema` equal to the OpenAI schema minus `minimum`/`maximum`
  (unsupported in strict schemas; the domain validation already checks the range) and with the
  nullable `example` written as `anyOf`.
- `tool_choice: {"type": "auto"}` plus an instruction to call the tool. Forced `any`/`tool`
  returns 400 on current models (Opus 5.5, Sonnet 5.5, Fable 5.1/5.2). Because `auto` does not
  guarantee a call, a response without exactly one `tool_use` block of that name is
  `invalid_output`.
- No `temperature`/`top_p`/`top_k` (rejected on API version 2026-10-21), no `thinking` field
  (models that require thinking reject a disabled setting; omitting it is valid everywhere),
  `max_tokens: 16000` (room for thinking plus a short tool call).
- `stop_reason`: `tool_use` or `end_turn` with the tool block are accepted; `max_tokens`
  → `invalid_output` (truncated); `refusal` → `provider_refused`.

## 4. Errors and reason codes (shared with OpenAI, R6-EXT-046)

A new package `internal/llm` holds a `ProviderError` that wraps the existing
`domain.ErrProviderUnavailable` / `domain.ErrProviderTimeout` (or `domain.ErrValidation` for
schema violations), so every existing `errors.Is` check and HTTP status stays as it is. The
handlers add a `code` field:

| Upstream | code | HTTP |
|---|---|---|
| 401, 403 | `provider_auth_failed` | 502 |
| 402 | `provider_billing` | 502 |
| 429 | `provider_rate_limited` | 502 |
| 404 (model unknown, retired or not available to the key) | `provider_model_unavailable` | 502 |
| 4xx whose error message asks for the `anthropic-workspace-id` header (an organization key without `ANTHROPIC_WORKSPACE_ID`; R6-EXT-051) | `provider_workspace_required` | 502 |
| 400, 413, other 4xx | `provider_request_rejected` | 502 |
| 5xx, 529, network failure | `provider_unavailable` | 502 |
| deadline | `provider_timeout` | 504 |
| refusal | `provider_refused` | 502 |
| not JSON, missing/extra keys, no tool call, truncated | `invalid_output` | 502 (unparseable) / 422 (parsed but violates the contract) |

The server log gets one line per failed provider call: provider, contract, upstream status,
reason code. Never the key, headers, request or response body, or learner text.

## 5. Usage (R6-EXT-047)

Both providers parse `usage` (`input_tokens`/`output_tokens`; OpenAI Responses uses the same
names) and log one line per successful call: provider, model, contract, the two numbers.
Nothing is stored: storing usage needs a migration, and migration numbers are the owner's.

## 6. Other providers (suggester, listening, reading, writing, speaking feedback)

Not changed in this round. Each has its own OpenAI client and `*_PROVIDER` switch. Once the
owner stops using the OpenAI key, those features stay `disabled` and report themselves as not
enabled; nothing breaks, but they are unavailable.

Recommendation: add `anthropic` to them in a later round, one feature per change, reusing
`internal/llm/anthropic` (the client is generic: system + user payload + one strict tool).
Suggested order by daily value: writing feedback, speaking feedback, reading, listening,
suggester. Speaking transcription stays OpenAI or local Whisper (Anthropic has no
speech-to-text endpoint).

## 7. Owner decisions (summarised in the HANDOFF)

- Which model to use daily (`ANTHROPIC_MODEL`). This lane's recommendation and how to change
  it are in the DAILY_USE/QUICKSTART proposals; the code has no default.
- Whether to extend Anthropic to the five other providers (§6).
- Strict parsing (R6-EXT-006) is a behaviour change for OpenAI: extra or missing keys now fail
  as `invalid_output` instead of being dropped. Recommended: keep it.
