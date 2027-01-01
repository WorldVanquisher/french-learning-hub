#!/usr/bin/env bash
# Runs walk.mjs in both languages at both window sizes, each on a NEW EMPTY database and its own server
# (LISTEN_HOST=127.0.0.1, every provider disabled; AI_PROVIDER=rule-based, which has no disabled mode and calls no service), then stops that server. See docs/validation/A11Y.md.
# Usage: SERVER=<go-built cmd/server> WEB_DIR=<vite build output> CHROMIUM=<chrome or headless shell> \
#   PW=<dir containing node_modules/playwright-core> WORK=<scratch dir> [PORT=18800] [COMBOS="en:desktop en:phone zh-CN:desktop zh-CN:phone"] [THEME=standard|endfield] \
#   bash run.sh
# PORT is the first port tried; the first free one from there up is used (8080 and 5173 are never used).
# Output: WORK/out/a11y-<locale>-<size>[-endfield].json and WORK/out/a11y-<locale>-<size>.log. Exit 1 if a walk did not finish.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
: "${SERVER:?}" "${WEB_DIR:?}" "${CHROMIUM:?}" "${PW:?}" "${WORK:?}"
combos="${COMBOS:-en:desktop en:phone zh-CN:desktop zh-CN:phone}"
theme="${THEME:-standard}"
mkdir -p "$WORK/out"
port="${PORT:-18800}"
free_port() {
  local p="$1"
  while [ "$p" = 8080 ] || [ "$p" = 5173 ] || (exec 3<>"/dev/tcp/127.0.0.1/$p") 2>/dev/null; do p=$((p + 1)); done
  echo "$p"
}
status=0
for combo in $combos; do
  locale="${combo%%:*}" size="${combo##*:}"
  db_dir="$(mktemp -d "$WORK/db.XXXXXX")"
  p="$(free_port "$port")"
  DB_PATH="$db_dir/app.db" LISTEN_HOST=127.0.0.1 PORT="$p" READING_PROVIDER=disabled WRITING_PROVIDER=disabled \
    LISTENING_PROVIDER=disabled SPEAKING_PROVIDER=disabled AI_PROVIDER=rule-based EXTRACTOR_PROVIDER=disabled EMBEDDING_PROVIDER=disabled \
    SUGGESTION_PROVIDER=disabled SPEAKING_TRANSCRIPTION_PROVIDER=disabled \
    "$SERVER" -web-dir "$WEB_DIR" >"$WORK/out/server-$locale-$size.log" 2>&1 &
  pid=$!
  for _ in $(seq 1 50); do (exec 3<>"/dev/tcp/127.0.0.1/$p") 2>/dev/null && break; sleep 0.2; done
  if BASE="http://127.0.0.1:$p/" OUT="$WORK/out" SIZE="$size" LOCALE="$locale" THEME="$theme" CHROMIUM="$CHROMIUM" PW="$PW" \
    node "$here/walk.mjs" >"$WORK/out/a11y-$locale-$size.log" 2>&1; then
    echo "ok $locale $size"
  else
    echo "FAILED $locale $size (see $WORK/out/a11y-$locale-$size.log)"; status=1
  fi
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
done
exit "$status"
