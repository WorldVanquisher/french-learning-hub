# R6-EXT-031: cost of the 472-request extractor baseline, OpenAI vs Anthropic (estimate, 2026-11-22)

Owner: the extraction lane, R6-20261122. **Estimate, no paid call made.** The 472 requests are the
FLH-154 comparison slice (`COMPARISON_RUNBOOK.md`: `extraction-render run -max-requests 472`), one
`knowledge_extraction_v2` request per input.

## Prices (per 1M tokens, standard tier)

| Provider / model | Input | Output | Source, date |
|---|---|---|---|
| OpenAI `gpt-4o-mini` | $0.15 | $0.60 | developers.openai.com/api/docs/pricing, fetched 2026-11-22 |
| OpenAI `gpt-5.6-luna` | $0.20 | $1.20 | same |
| OpenAI `gpt-6-luna` | $0.10 | $0.50 | same |
| Anthropic `claude-haiku-5-5` | $0.10 | $0.50 (prompts ≤ 100K) | Anthropic model table in the claude-api reference shipped with Claude Code, cached 2026-11-03; check the official pricing page before spending |
| Anthropic `claude-sonnet-5-5` | $2.00 | $10.00 | same |
| Anthropic `claude-opus-5-5` | $4.00 | $20.00 | same |

## Token volume per request (measured bytes, estimated tokens)

The bytes were measured on the production render:
- `go build ./cmd/extraction-render && extraction-render render` over the 200 frozen evaluation
  candidates;
- regenerated offline with `tools/extraction/authoring/generate_eval.py`;
- real run, this NAS.

| Part | Bytes | Tokens (bytes/4 … bytes/3) |
|---|---|---|
| developer instruction (fixed) | 1,894 | ≈ 470–630 |
| output schema (fixed) | 618 | ≈ 150–210 |
| user payload (French, some Chinese) | mean 515, max 723 | ≈ 130–240 |
| expected answer (bilingual JSON) | mean 441, p90 798 | ≈ 150–270 |

Assumptions:
- **Input:**
  - OpenAI: 760 / 900 / 1,050 tokens per request (low / central / high).
  - Anthropic: 1,110 / 1,300 / 1,500. This adds the tool-use system overhead, the tool definition
    and the output-channel instruction.
- **Output:**
  - Visible output: 150 / 200 / 270 tokens.
  - Anthropic models think before answering (adaptive thinking cannot be switched off on Opus 5.5,
    and the default effort is medium). Thinking tokens are billed as output: assumed **0 / 500 /
    1,500 per request**. This is the largest uncertainty.
  - Whether the OpenAI "luna" models bill hidden reasoning tokens is not stated on the page used;
    their estimate excludes it.

## Estimate for 472 requests (USD)

Computed by the script in `evidence/ext031/cost-table.txt` of the extraction handoff:

| Model | Low | Central | High |
|---|---|---|---|
| OpenAI gpt-4o-mini | 0.10 | 0.12 | 0.15 |
| OpenAI gpt-5.6-luna | 0.16 | 0.20 | 0.25 |
| OpenAI gpt-6-luna | 0.07 | 0.09 | 0.11 |
| Anthropic claude-haiku-5-5 | 0.09 | 0.23 | 0.49 |
| Anthropic claude-sonnet-5-5 | 1.76 | 4.53 | 9.77 |
| Anthropic claude-opus-5-5 | 3.51 | 9.06 | 19.54 |

## Reading it

- Against the owner's **$100 Anthropic credit** (valid until about 2026-12-22), one full baseline costs:
  - claude-opus-5-5: about $4–20, so roughly 5–25 full runs;
  - claude-sonnet-5-5: about half that;
  - claude-haiku-5-5: under $0.50.
- The real number comes from the usage lines this lane added (R6-EXT-047): `provider usage: …
  input_tokens=… output_tokens=…` per call. R6-EXT-033's 20-request sample, owner-only, measures
  the thinking share first; the runner (R6-EXT-032) caps by dollars using the same prices.
- `ANTHROPIC_EFFORT=low` lowers the thinking share. Whether quality holds at low effort is a
  measurement, not an assumption.
