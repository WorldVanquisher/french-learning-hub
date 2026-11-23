#!/usr/bin/env bash
# Real acceptance of knowledge_extraction_v3 on depuis / pendant (R6-EXT-059), for the owner or mastermind.
#
#   bash tools/extraction/scripts/accept_v3_depuis_pendant.sh WORK --dry-run
#   ANTHROPIC_API_KEY=… ANTHROPIC_MODEL=claude-opus-5-5 [ANTHROPIC_WORKSPACE_ID=…] \
#     bash tools/extraction/scripts/accept_v3_depuis_pendant.sh WORK --confirm-paid-calls
#
# One v3 extraction per fixture (6 synthetic interactions, internal/extractor/testdata/depuis_pendant_v3.json),
# through `extraction-render budget-run`: at most 6 requests and $0.50. Each request reserves
# 3,000 input + 2,000 output tokens (max_tokens 2000 is sent, so the output part is enforced) at
# PRICE_INPUT / PRICE_OUTPUT USD per 1M tokens (default 4 / 20 = claude-opus-5-5; set both for any
# other model). Then the results are judged by depuis_pendant_check.py (same rule as the Go tests).
#
# The key is read from the environment only; nothing here prints it or writes it to a file or a
# command line. A rerun with the same WORK resumes: answered fixtures are skipped, and a request that
# was sent without a recorded result is "unknown" and is not resent. Writes only inside WORK.
# Exit: 0 all 6 fixtures pass (or dry run done); 1 some fixture failed; 2 usage or setup error.
set -euo pipefail
WORK=${1:?usage: accept_v3_depuis_pendant.sh WORK (--dry-run | --confirm-paid-calls)}
MODE=${2:-}
case "$MODE" in --dry-run|--confirm-paid-calls) ;; *) echo "usage: accept_v3_depuis_pendant.sh WORK (--dry-run | --confirm-paid-calls)" >&2; exit 2 ;; esac
REPO=$(cd "$(dirname "$0")/../../.." && pwd)
MAX_USD=0.50 MAX_REQ=6 MAX_IN=3000 MAX_OUT=2000
if [ -z "${PRICE_INPUT:-}${PRICE_OUTPUT:-}" ]; then
  if [ "$MODE" = --confirm-paid-calls ] && [ "${ANTHROPIC_MODEL:-}" != claude-opus-5-5 ]; then
    echo "ANTHROPIC_MODEL is not claude-opus-5-5: set PRICE_INPUT and PRICE_OUTPUT (USD per 1M tokens) for it" >&2; exit 2
  fi
  PRICE_INPUT=4 PRICE_OUTPUT=20
fi
if [ "$MODE" = --confirm-paid-calls ]; then
  [ -n "${ANTHROPIC_API_KEY:-}" ] || { echo "ANTHROPIC_API_KEY is not set (it is read from the environment only)" >&2; exit 2; }
  [ -n "${ANTHROPIC_MODEL:-}" ] || { echo "ANTHROPIC_MODEL is not set" >&2; exit 2; }
fi
mkdir -p "$WORK"
export PYTHONDONTWRITEBYTECODE=1
(cd "$REPO" && go build -o "$WORK/extraction-render" ./cmd/extraction-render)
[ -s "$WORK/inputs.jsonl" ] || python3 -I -B "$REPO/tools/extraction/scripts/depuis_pendant_check.py" inputs --out "$WORK/inputs.jsonl"
common=(-in "$WORK/inputs.jsonl" -out "$WORK/results.jsonl" -max-requests "$MAX_REQ" -max-usd "$MAX_USD"
        -price-input "$PRICE_INPUT" -price-output "$PRICE_OUTPUT" -max-input-tokens "$MAX_IN" -max-output-tokens "$MAX_OUT")
echo "== plan (sends nothing)"
"$WORK/extraction-render" budget-run "${common[@]}" -dry-run | tee "$WORK/plan.json"
if [ "$MODE" = --dry-run ]; then
  echo "dry run only: nothing was sent"
  exit 0
fi
echo "== v3 extraction, provider anthropic, model ${ANTHROPIC_MODEL}"
# The server settings this run needs; other provider settings in the environment are not used.
EXTRACTOR_PROVIDER=anthropic EXTRACTOR_CONTRACT=knowledge_extraction_v3 AI_PROVIDER=rule-based \
  "$WORK/extraction-render" budget-run "${common[@]}" -confirm-paid-calls 2> "$WORK/run.log" | tee "$WORK/summary.json"
grep -c "provider usage:" "$WORK/run.log" | sed 's/^/usage lines: /' || true
grep "provider call failed:" "$WORK/run.log" || true
echo "== judge"
python3 -I -B "$REPO/tools/extraction/scripts/depuis_pendant_check.py" score --results "$WORK/results.jsonl" --json "$WORK/score.json"
