#!/bin/bash
# FLH-094 checks for scripts/daily/flh-daily.sh, without starting any container
# (plus the v1.0 rehearsal's opt-in isolated-project mode).
#
#   bash scripts/validation/flh094/test_wrapper.sh WORK_DIR
#
# A `docker` shim first on PATH passes only `docker compose ... config` to the
# real Docker CLI (read-only interpolation, no daemon state change) and records
# every other invocation instead of running it. Settings files, data and
# backups live in WORK_DIR (new/empty, outside the repository). The key is a
# placeholder; the check fails if it ever appears in any output.
set -uo pipefail
REPO=$(cd "$(dirname "$0")/../../.." && pwd -P)
WORK=${1:?usage: test_wrapper.sh WORK_DIR}
WORK=$(realpath -m "$WORK")
case "$WORK/" in "$REPO"/*) echo "refused: WORK_DIR must be outside the repository" >&2; exit 2 ;; esac
mkdir -p "$WORK"
[ -z "$(ls -A "$WORK")" ] || { echo "refused: WORK_DIR must be empty" >&2; exit 2; }
REAL_DOCKER=$(command -v docker) || { echo "refused: docker CLI required for compose config" >&2; exit 2; }
W="$REPO/scripts/daily/flh-daily.sh"
SECRET=placeholder-flh094-not-a-real-key
YT_SECRET=placeholder-youtube-not-a-real-key
TG_SECRET=123456:placeholder-telegram-not-a-real-token
failures=0
pass() { echo "PASS $1"; }
fail() { echo "FAIL $1"; failures=$((failures + 1)); }

mkdir -p "$WORK/bin" "$WORK/state"
cat > "$WORK/bin/docker" <<EOF
#!/bin/bash
echo "docker \$*" >> "$WORK/shim.log"
echo "  inherited AI_PROVIDER=\${AI_PROVIDER-<unset>} FLH_DATA_DIR=\${FLH_DATA_DIR-<unset>}" >> "$WORK/shim.log"
case " \$* " in
  *" config "*) exec "$REAL_DOCKER" "\$@" ;;
  # state/build_fails: the image build fails. state/created: a container an up
  # that was cut off left in state "created"; while it is there, up starts nothing
  # (what Docker Compose does), until it is removed.
  *" build app "*) [ ! -f "$WORK/state/build_fails" ] || { echo "fake build failure" >&2; exit 17; }; exit 0 ;;
  *" ps -a --status created -q app "*) [ -f "$WORK/state/created" ] && echo createdid; exit 0 ;;
  " rm ") echo '"docker rm" requires at least 1 argument.' >&2; exit 1 ;;
  " rm createdid ") [ ! -f "$WORK/state/rm_fails" ] || { echo "fake rm failure" >&2; exit 1; }; rm -f "$WORK/state/created"; exit 0 ;;
  *" up "*) [ -f "$WORK/state/created" ] || touch "$WORK/state/running"; exit 0 ;;
  *" ps --status running -q app "*) [ -f "$WORK/state/running" ] && echo fakeid; exit 0 ;;
  *" ps -q app "*) echo fakeid; exit 0 ;;
  *" ps -aq app "*) [ -f "$WORK/state/mounts" ] && echo fakeid; exit 0 ;;
  " inspect --format {{range .Mounts}}"*) cat "$WORK/state/mounts"; exit 0 ;;
  " inspect "*) if [ -f "$WORK/state/created" ]; then echo created; else echo healthy; fi; exit 0 ;;
  *" stop "*) rm -f "$WORK/state/running"; exit 0 ;;
  *" up "*|*" start "*|*" restart "*) touch "$WORK/state/running"; exit 0 ;;
  *" exec "*) exit "\$(cat "$WORK/state/pull_rc" 2> /dev/null || echo 0)" ;;
  *) exit 0 ;;
esac
EOF
chmod 755 "$WORK/bin/docker"
export PATH="$WORK/bin:$PATH"

DATA="$WORK/daily-data"
mkdir -m 700 "$DATA"
good() { # good FILE [extra lines]: a complete, valid settings file
  {
    echo "FLH_DATA_DIR=$DATA"
    echo "FLH_UID=$(id -u)"
    echo "FLH_GID=$(id -g)"
    echo "FLH_HOST_PORT=18094"
    echo "AI_PROVIDER=openai"
    echo "EXTRACTOR_PROVIDER=openai"
    echo "OPENAI_MODEL=owner-chosen-model-placeholder"
    echo "OPENAI_API_KEY='$SECRET'"
    echo "OPENAI_TIMEOUT=60"
    echo "HTTP_WRITE_TIMEOUT=75"
  } > "$1"
  chmod 600 "$1"
}
run() { # run NAME EXPECT_RC PATTERN SETTINGS [args...]
  local name=$1 want=$2 pattern=$3 env=$4; shift 4
  local out rc
  out=$(FLH_DAILY_ENV="$env" bash "$W" "$@" 2>&1); rc=$?
  echo "$out" >> "$WORK/outputs.log"
  if [ "$rc" = "$want" ] && grep -qE -- "$pattern" <<< "$out"; then pass "$name"; else fail "$name (rc=$rc) :: $(head -c 400 <<< "$out")"; fi
}

# ---- Refusals: nothing is started. ----
run "missing settings file is refused" 2 "settings file not found" "$WORK/none.env" check
good "$WORK/open.env"; chmod 644 "$WORK/open.env"
run "a settings file readable by others is refused" 2 "readable by others" "$WORK/open.env" check
good "$WORK/implicit.env"; sed -i '/^AI_PROVIDER=/d' "$WORK/implicit.env"
run "an implicit (unset) analyzer provider is refused" 2 "AI_PROVIDER must be stated explicitly" "$WORK/implicit.env" check
good "$WORK/nokey.env"; sed -i '/^OPENAI_API_KEY=/d' "$WORK/nokey.env"
run "a real provider without a key is refused" 2 "OPENAI_API_KEY must be set" "$WORK/nokey.env" check
good "$WORK/nomodel.env"; sed -i '/^OPENAI_MODEL=/d' "$WORK/nomodel.env"
run "a real provider without a model is refused" 2 "OPENAI_MODEL must be set" "$WORK/nomodel.env" check
good "$WORK/nodata.env"; sed -i '/^FLH_DATA_DIR=/d' "$WORK/nodata.env"
run "a missing FLH_DATA_DIR is refused (no ./data/release default)" 2 "FLH_DATA_DIR must be set" "$WORK/nodata.env" check
good "$WORK/absent.env"; sed -i "s|^FLH_DATA_DIR=.*|FLH_DATA_DIR=$WORK/absent-dir|" "$WORK/absent.env"
run "a non-existent data directory is refused" 2 "does not exist" "$WORK/absent.env" check
mkdir -m 755 "$WORK/open-data"
good "$WORK/opendata.env"; sed -i "s|^FLH_DATA_DIR=.*|FLH_DATA_DIR=$WORK/open-data|" "$WORK/opendata.env"
run "a data directory readable by others is refused" 2 "must be private" "$WORK/opendata.env" check
mkdir -m 700 "$WORK/acceptance"; touch "$WORK/acceptance/flh092-session" "$WORK/acceptance/fixture.db"
good "$WORK/accept.env"; sed -i "s|^FLH_DATA_DIR=.*|FLH_DATA_DIR=$WORK/acceptance|" "$WORK/accept.env"
run "an acceptance-session directory is refused as daily data" 2 "disposable acceptance" "$WORK/accept.env" check
good "$WORK/timeouts.env"; sed -i 's/^OPENAI_TIMEOUT=.*/OPENAI_TIMEOUT=80/' "$WORK/timeouts.env"
run "a provider timeout not below the write timeout is refused" 2 "must be below HTTP_WRITE_TIMEOUT" "$WORK/timeouts.env" check
good "$WORK/defaults.env"; sed -i '/^OPENAI_TIMEOUT=/d; /^HTTP_WRITE_TIMEOUT=/d' "$WORK/defaults.env"
run "the default timeouts (8 s < 10 s) are accepted" 0 "provider 8s < write 10s" "$WORK/defaults.env" check
good "$WORK/local.env"; sed -i 's/^AI_PROVIDER=.*/AI_PROVIDER=rule-based/; s/^EXTRACTOR_PROVIDER=.*/EXTRACTOR_PROVIDER=disabled/; /^OPENAI_/d' "$WORK/local.env"
run "explicitly local providers are accepted and labelled" 0 "analysis:   rule-based — local" "$WORK/local.env" check
# R6-EXT: Anthropic for analysis and extraction (uses the same placeholder
# secret, so the final leak check covers ANTHROPIC_API_KEY too).
anth() { # anth FILE: both steps on Anthropic, no OpenAI settings at all
  good "$1"
  sed -i 's/^AI_PROVIDER=.*/AI_PROVIDER=anthropic/; s/^EXTRACTOR_PROVIDER=.*/EXTRACTOR_PROVIDER=anthropic/; /^OPENAI_/d' "$1"
  { echo "ANTHROPIC_MODEL=owner-chosen-model-placeholder"; echo "ANTHROPIC_API_KEY='$SECRET'"; echo "ANTHROPIC_TIMEOUT=60"; } >> "$1"
}
anth "$WORK/anth.env"
run "anthropic for both steps needs no OpenAI key and is labelled as billed" 0 "extraction: anthropic — explicit requests call the provider and may be billed" "$WORK/anth.env" check
run "anthropic settings are summarised without values" 0 "ANTHROPIC_MODEL: set · ANTHROPIC_API_KEY: set · ANTHROPIC_WORKSPACE_ID: not set · ANTHROPIC_BASE_URL: default \\(public Anthropic API\\) · timeouts: provider 60s < write 75s" "$WORK/anth.env" check
anth "$WORK/anthws.env"; echo "ANTHROPIC_WORKSPACE_ID=wrkspc_placeholder" >> "$WORK/anthws.env"
run "a workspace id is reported as set, never shown" 0 "ANTHROPIC_WORKSPACE_ID: set ·" "$WORK/anthws.env" check
anth "$WORK/anthnokey.env"; sed -i '/^ANTHROPIC_API_KEY=/d' "$WORK/anthnokey.env"
run "anthropic without a key is refused" 2 "ANTHROPIC_API_KEY must be set" "$WORK/anthnokey.env" check
anth "$WORK/anthnomodel.env"; sed -i '/^ANTHROPIC_MODEL=/d' "$WORK/anthnomodel.env"
run "anthropic without a model is refused" 2 "ANTHROPIC_MODEL must be set" "$WORK/anthnomodel.env" check
anth "$WORK/anthtimeout.env"; sed -i 's/^ANTHROPIC_TIMEOUT=.*/ANTHROPIC_TIMEOUT=80/' "$WORK/anthtimeout.env"
run "an anthropic timeout not below the write timeout is refused" 2 "ANTHROPIC_TIMEOUT \\(80s\\) must be below HTTP_WRITE_TIMEOUT" "$WORK/anthtimeout.env" check
good "$WORK/mixed.env"; sed -i 's/^EXTRACTOR_PROVIDER=.*/EXTRACTOR_PROVIDER=anthropic/' "$WORK/mixed.env"
{ echo "ANTHROPIC_MODEL=owner-chosen-model-placeholder"; echo "ANTHROPIC_API_KEY='$SECRET'"; } >> "$WORK/mixed.env"
run "openai analysis with anthropic extraction is accepted" 0 "analysis:   openai — explicit" "$WORK/mixed.env" check
anth "$WORK/anthv3.env"; echo "EXTRACTOR_CONTRACT=knowledge_extraction_v3" >> "$WORK/anthv3.env"
run "the opt-in extraction contract v3 is accepted (R6-EXT-056)" 0 "extraction: anthropic" "$WORK/anthv3.env" check
anth "$WORK/badcontract.env"; echo "EXTRACTOR_CONTRACT=knowledge_extraction_v9" >> "$WORK/badcontract.env"
run "an unknown extraction contract is refused (R6-EXT-056)" 2 "EXTRACTOR_CONTRACT must be knowledge_extraction_v2 or knowledge_extraction_v3" "$WORK/badcontract.env" check
good "$WORK/badai.env"; sed -i 's/^AI_PROVIDER=.*/AI_PROVIDER=claude/' "$WORK/badai.env"
run "an unknown analyzer provider is refused" 2 "AI_PROVIDER must be anthropic, openai or rule-based" "$WORK/badai.env" check
# FLH-097: SUGGESTION_PROVIDER accepts only disabled or openai, and openai needs
# the same key and model as the other providers.
good "$WORK/badsuggest.env"; echo "SUGGESTION_PROVIDER=claude" >> "$WORK/badsuggest.env"
run "an unknown suggestion provider is refused" 2 "SUGGESTION_PROVIDER must be anthropic, openai or disabled" "$WORK/badsuggest.env" check
good "$WORK/badsuggest-up.env"; echo "SUGGESTION_PROVIDER=claude" >> "$WORK/badsuggest-up.env"
run "up with an unknown suggestion provider is refused" 2 "SUGGESTION_PROVIDER must be anthropic, openai or disabled" "$WORK/badsuggest-up.env" up
# R6-EXT-061: anthropic suggestions use ANTHROPIC_* only.
good "$WORK/suggestanth.env"
sed -i 's/^AI_PROVIDER=.*/AI_PROVIDER=rule-based/; s/^EXTRACTOR_PROVIDER=.*/EXTRACTOR_PROVIDER=disabled/; /^OPENAI_/d' "$WORK/suggestanth.env"
{ echo "SUGGESTION_PROVIDER=anthropic"; echo "ANTHROPIC_MODEL=owner-chosen-model-placeholder"; echo "ANTHROPIC_API_KEY='$SECRET'"; } >> "$WORK/suggestanth.env"
run "anthropic suggestions need no OpenAI key and are labelled as billable (R6-EXT-061)" 0 "suggestions: anthropic — explicit requests call the provider" "$WORK/suggestanth.env" check
good "$WORK/suggestanthnokey.env"
sed -i 's/^AI_PROVIDER=.*/AI_PROVIDER=rule-based/; s/^EXTRACTOR_PROVIDER=.*/EXTRACTOR_PROVIDER=disabled/' "$WORK/suggestanthnokey.env"
echo "SUGGESTION_PROVIDER=anthropic" >> "$WORK/suggestanthnokey.env"
run "anthropic suggestions without an Anthropic key are refused (R6-EXT-061)" 2 "ANTHROPIC_API_KEY must be set" "$WORK/suggestanthnokey.env" check
good "$WORK/suggestnokey.env"
sed -i 's/^AI_PROVIDER=.*/AI_PROVIDER=rule-based/; s/^EXTRACTOR_PROVIDER=.*/EXTRACTOR_PROVIDER=disabled/; /^OPENAI_API_KEY=/d' "$WORK/suggestnokey.env"
echo "SUGGESTION_PROVIDER=openai" >> "$WORK/suggestnokey.env"
run "openai suggestions alone still require the key" 2 "OPENAI_API_KEY must be set" "$WORK/suggestnokey.env" check
if grep -q "^docker compose .* \(up\|start\|stop\|restart\)" "$WORK/shim.log" 2> /dev/null; then fail "refusals started or stopped nothing"; else pass "refusals started or stopped nothing"; fi
run "suggestions default to disabled when unset" 0 "suggestions: disabled — off" "$WORK/defaults.env" check
good "$WORK/suggestoff.env"; echo "SUGGESTION_PROVIDER=disabled" >> "$WORK/suggestoff.env"
run "explicitly disabled suggestions are accepted" 0 "suggestions: disabled — off" "$WORK/suggestoff.env" check
good "$WORK/suggeston.env"; echo "SUGGESTION_PROVIDER=openai" >> "$WORK/suggeston.env"
run "openai suggestions are accepted and labelled as billable" 0 "suggestions: openai — explicit requests call the provider" "$WORK/suggeston.env" check
# Listening v1: LISTENING_PROVIDER follows the same rules as SUGGESTION_PROVIDER.
good "$WORK/badlisten.env"; echo "LISTENING_PROVIDER=anthropic" >> "$WORK/badlisten.env"
run "an unknown listening provider is refused" 2 "LISTENING_PROVIDER must be openai or disabled" "$WORK/badlisten.env" check
good "$WORK/listennokey.env"
sed -i 's/^AI_PROVIDER=.*/AI_PROVIDER=rule-based/; s/^EXTRACTOR_PROVIDER=.*/EXTRACTOR_PROVIDER=disabled/; /^OPENAI_API_KEY=/d' "$WORK/listennokey.env"
echo "LISTENING_PROVIDER=openai" >> "$WORK/listennokey.env"
run "openai listening alone still requires the key" 2 "OPENAI_API_KEY must be set" "$WORK/listennokey.env" check
run "listening defaults to disabled when unset" 0 "listening:  disabled — off" "$WORK/defaults.env" check
good "$WORK/listenon.env"; echo "LISTENING_PROVIDER=openai" >> "$WORK/listenon.env"
run "openai listening is accepted and labelled as billable" 0 "listening:  openai — explicit requests call the provider" "$WORK/listenon.env" check
# Reading v1: READING_PROVIDER follows the same rules as LISTENING_PROVIDER.
good "$WORK/badread.env"; echo "READING_PROVIDER=claude" >> "$WORK/badread.env"
run "an unknown reading provider is refused" 2 "READING_PROVIDER must be anthropic, openai or disabled" "$WORK/badread.env" check
# ANT-004: anthropic reading exercises use ANTHROPIC_* only.
good "$WORK/readanth.env"
sed -i 's/^AI_PROVIDER=.*/AI_PROVIDER=rule-based/; s/^EXTRACTOR_PROVIDER=.*/EXTRACTOR_PROVIDER=disabled/; /^OPENAI_/d' "$WORK/readanth.env"
{ echo "READING_PROVIDER=anthropic"; echo "ANTHROPIC_MODEL=owner-chosen-model-placeholder"; echo "ANTHROPIC_API_KEY='$SECRET'"; } >> "$WORK/readanth.env"
run "anthropic reading needs no OpenAI key and is labelled as billable (ANT-004)" 0 "reading:    anthropic — explicit requests call the provider" "$WORK/readanth.env" check
good "$WORK/readanthnokey.env"
sed -i 's/^AI_PROVIDER=.*/AI_PROVIDER=rule-based/; s/^EXTRACTOR_PROVIDER=.*/EXTRACTOR_PROVIDER=disabled/' "$WORK/readanthnokey.env"
echo "READING_PROVIDER=anthropic" >> "$WORK/readanthnokey.env"
run "anthropic reading without an Anthropic key is refused (ANT-004)" 2 "ANTHROPIC_API_KEY must be set" "$WORK/readanthnokey.env" check
good "$WORK/readanthtimeout.env"
sed -i 's/^AI_PROVIDER=.*/AI_PROVIDER=rule-based/; s/^EXTRACTOR_PROVIDER=.*/EXTRACTOR_PROVIDER=disabled/; /^OPENAI_/d; /^ANTHROPIC_TIMEOUT=/d; /^HTTP_WRITE_TIMEOUT=/d' "$WORK/readanthtimeout.env"
{ echo "READING_PROVIDER=anthropic"; echo "ANTHROPIC_MODEL=owner-chosen-model-placeholder"; echo "ANTHROPIC_API_KEY='$SECRET'"; echo "ANTHROPIC_TIMEOUT=80"; echo "HTTP_WRITE_TIMEOUT=75"; } >> "$WORK/readanthtimeout.env"
run "anthropic reading with a timeout not below the write timeout is refused (ANT-004)" 2 "ANTHROPIC_TIMEOUT \\(80s\\) must be below HTTP_WRITE_TIMEOUT" "$WORK/readanthtimeout.env" check
good "$WORK/readnokey.env"
sed -i 's/^AI_PROVIDER=.*/AI_PROVIDER=rule-based/; s/^EXTRACTOR_PROVIDER=.*/EXTRACTOR_PROVIDER=disabled/; /^OPENAI_API_KEY=/d' "$WORK/readnokey.env"
echo "READING_PROVIDER=openai" >> "$WORK/readnokey.env"
run "openai reading alone still requires the key" 2 "OPENAI_API_KEY must be set" "$WORK/readnokey.env" check
run "reading defaults to disabled when unset" 0 "reading:    disabled — off \\(authored examples still work\\)" "$WORK/defaults.env" check
good "$WORK/readon.env"; echo "READING_PROVIDER=openai" >> "$WORK/readon.env"
run "openai reading is accepted and labelled as billable" 0 "reading:    openai — explicit requests call the provider" "$WORK/readon.env" check
# Writing v1: WRITING_PROVIDER follows the same rules.
good "$WORK/badwrite.env"; echo "WRITING_PROVIDER=claude" >> "$WORK/badwrite.env"
run "an unknown writing provider is refused" 2 "WRITING_PROVIDER must be anthropic, openai or disabled" "$WORK/badwrite.env" check
# R6-EXT-063: anthropic writing feedback uses ANTHROPIC_* only.
good "$WORK/writeanth.env"
sed -i 's/^AI_PROVIDER=.*/AI_PROVIDER=rule-based/; s/^EXTRACTOR_PROVIDER=.*/EXTRACTOR_PROVIDER=disabled/; /^OPENAI_/d' "$WORK/writeanth.env"
{ echo "WRITING_PROVIDER=anthropic"; echo "ANTHROPIC_MODEL=owner-chosen-model-placeholder"; echo "ANTHROPIC_API_KEY='$SECRET'"; } >> "$WORK/writeanth.env"
run "anthropic writing needs no OpenAI key and is labelled as billable (R6-EXT-063)" 0 "writing:    anthropic — explicit feedback requests call the provider" "$WORK/writeanth.env" check
good "$WORK/writeanthnokey.env"
sed -i 's/^AI_PROVIDER=.*/AI_PROVIDER=rule-based/; s/^EXTRACTOR_PROVIDER=.*/EXTRACTOR_PROVIDER=disabled/' "$WORK/writeanthnokey.env"
echo "WRITING_PROVIDER=anthropic" >> "$WORK/writeanthnokey.env"
run "anthropic writing without an Anthropic key is refused (R6-EXT-063)" 2 "ANTHROPIC_API_KEY must be set" "$WORK/writeanthnokey.env" check
good "$WORK/writenokey.env"
sed -i 's/^AI_PROVIDER=.*/AI_PROVIDER=rule-based/; s/^EXTRACTOR_PROVIDER=.*/EXTRACTOR_PROVIDER=disabled/; /^OPENAI_API_KEY=/d' "$WORK/writenokey.env"
echo "WRITING_PROVIDER=openai" >> "$WORK/writenokey.env"
run "openai writing alone still requires the key" 2 "OPENAI_API_KEY must be set" "$WORK/writenokey.env" check
run "writing defaults to disabled when unset" 0 "writing:    disabled — off \\(drafting and revising still work\\)" "$WORK/defaults.env" check
good "$WORK/writeon.env"; echo "WRITING_PROVIDER=openai" >> "$WORK/writeon.env"
run "openai writing is accepted and labelled as billable" 0 "writing:    openai — explicit feedback requests call the provider" "$WORK/writeon.env" check
# Speaking v1: two independent providers; transcription needs its own model.
good "$WORK/badspeak.env"; echo "SPEAKING_PROVIDER=claude" >> "$WORK/badspeak.env"
run "an unknown speaking feedback provider is refused" 2 "SPEAKING_PROVIDER must be anthropic, openai or disabled" "$WORK/badspeak.env" check
good "$WORK/speakanth.env"
sed -i 's/^AI_PROVIDER=.*/AI_PROVIDER=rule-based/; s/^EXTRACTOR_PROVIDER=.*/EXTRACTOR_PROVIDER=disabled/; /^OPENAI_API_KEY=/d; /^OPENAI_MODEL=/d' "$WORK/speakanth.env"
{ echo "SPEAKING_PROVIDER=anthropic"; echo "ANTHROPIC_MODEL=owner-chosen-model-placeholder"; echo "ANTHROPIC_API_KEY='$SECRET'"; } >> "$WORK/speakanth.env"
run "anthropic speaking feedback needs no OpenAI key and is labelled as billable" 0 "speaking feedback: anthropic — explicit feedback requests call the provider" "$WORK/speakanth.env" check
good "$WORK/speakanthnokey.env"
sed -i 's/^AI_PROVIDER=.*/AI_PROVIDER=rule-based/; s/^EXTRACTOR_PROVIDER=.*/EXTRACTOR_PROVIDER=disabled/' "$WORK/speakanthnokey.env"
echo "SPEAKING_PROVIDER=anthropic" >> "$WORK/speakanthnokey.env"
run "anthropic speaking feedback without an Anthropic key is refused" 2 "ANTHROPIC_API_KEY must be set" "$WORK/speakanthnokey.env" check
good "$WORK/badstt.env"; echo "SPEAKING_TRANSCRIPTION_PROVIDER=whisper" >> "$WORK/badstt.env"
run "an unknown transcription provider is refused" 2 "SPEAKING_TRANSCRIPTION_PROVIDER must be openai, local or disabled" "$WORK/badstt.env" check
good "$WORK/sttlocalnourl.env"; { echo "SPEAKING_TRANSCRIPTION_PROVIDER=local"; echo "SPEAKING_TRANSCRIPTION_MODEL=whisper-base@x/flh_speaking_transcribe_v1/cpu-fp32/0"; } >> "$WORK/sttlocalnourl.env"
run "local transcription requires the service URL" 2 "SPEAKING_TRANSCRIPTION_BASE_URL must be" "$WORK/sttlocalnourl.env" check
good "$WORK/sttlocal.env"
sed -i 's/^AI_PROVIDER=.*/AI_PROVIDER=rule-based/; s/^EXTRACTOR_PROVIDER=.*/EXTRACTOR_PROVIDER=disabled/; /^OPENAI_API_KEY=/d; /^OPENAI_MODEL=/d' "$WORK/sttlocal.env"
{ echo "SPEAKING_TRANSCRIPTION_PROVIDER=local"; echo "SPEAKING_TRANSCRIPTION_MODEL=whisper-base@x/flh_speaking_transcribe_v1/cpu-fp32/0"; echo "SPEAKING_TRANSCRIPTION_BASE_URL=http://172.17.0.1:8765/v1"; } >> "$WORK/sttlocal.env"
run "local transcription needs no key and is labelled as not billed" 0 "speaking transcription: local — each explicit click sends the audio of one take to your local service" "$WORK/sttlocal.env" check
echo "SPEAKING_TRANSCRIPTION_TIMEOUT=90" >> "$WORK/sttlocal.env"
run "a local transcription timeout not below the write timeout is refused" 2 "SPEAKING_TRANSCRIPTION_TIMEOUT \\(90s\\) must be below HTTP_WRITE_TIMEOUT" "$WORK/sttlocal.env" check
good "$WORK/sttnomodel.env"; echo "SPEAKING_TRANSCRIPTION_PROVIDER=openai" >> "$WORK/sttnomodel.env"
run "openai transcription requires its own model" 2 "SPEAKING_TRANSCRIPTION_MODEL must be set" "$WORK/sttnomodel.env" check
good "$WORK/sttnokey.env"
sed -i 's/^AI_PROVIDER=.*/AI_PROVIDER=rule-based/; s/^EXTRACTOR_PROVIDER=.*/EXTRACTOR_PROVIDER=disabled/; /^OPENAI_API_KEY=/d; /^OPENAI_MODEL=/d' "$WORK/sttnokey.env"
{ echo "SPEAKING_TRANSCRIPTION_PROVIDER=openai"; echo "SPEAKING_TRANSCRIPTION_MODEL=gpt-transcribe"; } >> "$WORK/sttnokey.env"
run "openai transcription alone still requires the key" 2 "OPENAI_API_KEY must be set" "$WORK/sttnokey.env" check
good "$WORK/sttonly.env"
sed -i 's/^AI_PROVIDER=.*/AI_PROVIDER=rule-based/; s/^EXTRACTOR_PROVIDER=.*/EXTRACTOR_PROVIDER=disabled/; /^OPENAI_MODEL=/d' "$WORK/sttonly.env"
{ echo "SPEAKING_TRANSCRIPTION_PROVIDER=openai"; echo "SPEAKING_TRANSCRIPTION_MODEL=gpt-transcribe"; } >> "$WORK/sttonly.env"
run "openai transcription alone needs no text model and is labelled as sending audio" 0 "speaking transcription: openai — each explicit click sends the audio of one take" "$WORK/sttonly.env" check
run "speaking defaults to disabled when unset" 0 "speaking feedback: disabled — off \\(recording and transcripts still work\\)" "$WORK/defaults.env" check
good "$WORK/speakon.env"; echo "SPEAKING_PROVIDER=openai" >> "$WORK/speakon.env"
run "openai speaking feedback is accepted and labelled as billable" 0 "speaking feedback: openai — explicit feedback requests call the provider" "$WORK/speakon.env" check
# Daily Listening: every part off by default; each enabled part needs its settings.
daily() { # daily FILE: a valid settings file with every Daily Listening part on
  good "$1"
  {
    echo "LISTENING_PROVIDER=openai"
    echo "LISTENING_PLAYLIST_SOURCE=youtube"
    echo "LISTENING_PLAYLIST_ID=PLflh094WrapperTest"
    echo "YOUTUBE_API_KEY='$YT_SECRET'"
    echo "LISTENING_AUTO_PREPARE=daily"
    echo "LISTENING_TIMEZONE=Europe/Paris"
    echo "LISTENING_NOTIFY=telegram"
    echo "TELEGRAM_BOT_TOKEN='$TG_SECRET'"
    echo "TELEGRAM_CHAT_ID=-1001234567890"
  } >> "$1"
}
run "daily listening is off by default" 0 "daily listening: off" "$WORK/defaults.env" check
daily "$WORK/dailyon.env"
run "a full daily listening configuration is accepted and labelled" 0 "daily preparation: daily — at most 1 lesson per day \(Europe/Paris\); a pull calls the provider and may be billed" "$WORK/dailyon.env" check
run "the daily notifier is labelled without values" 0 "daily notify: telegram \(TELEGRAM_BOT_TOKEN set · TELEGRAM_CHAT_ID set\)" "$WORK/dailyon.env" check
daily "$WORK/badsource.env"; sed -i 's/^LISTENING_PLAYLIST_SOURCE=.*/LISTENING_PLAYLIST_SOURCE=rss/' "$WORK/badsource.env"
run "an unknown playlist source is refused" 2 "LISTENING_PLAYLIST_SOURCE must be youtube or disabled" "$WORK/badsource.env" check
daily "$WORK/noytkey.env"; sed -i '/^YOUTUBE_API_KEY=/d' "$WORK/noytkey.env"
run "a playlist source without its key is refused" 2 "needs YOUTUBE_API_KEY" "$WORK/noytkey.env" check
daily "$WORK/noplaylist.env"; sed -i '/^LISTENING_PLAYLIST_ID=/d' "$WORK/noplaylist.env"
run "a playlist source without a playlist is refused" 2 "needs LISTENING_PLAYLIST_ID" "$WORK/noplaylist.env" check
daily "$WORK/autonogen.env"; sed -i 's/^LISTENING_PROVIDER=.*/LISTENING_PROVIDER=disabled/' "$WORK/autonogen.env"
run "automatic preparation without the generator is refused" 2 "LISTENING_AUTO_PREPARE=daily needs LISTENING_PROVIDER=openai" "$WORK/autonogen.env" check
daily "$WORK/notifyonly.env"; sed -i 's/^LISTENING_AUTO_PREPARE=.*/LISTENING_AUTO_PREPARE=disabled/' "$WORK/notifyonly.env"
run "a notifier without automatic preparation is refused" 2 "LISTENING_NOTIFY=telegram needs LISTENING_AUTO_PREPARE=daily" "$WORK/notifyonly.env" check
daily "$WORK/notoken.env"; sed -i '/^TELEGRAM_BOT_TOKEN=/d' "$WORK/notoken.env"
run "a notifier without its token is refused" 2 "needs TELEGRAM_BOT_TOKEN" "$WORK/notoken.env" check
daily "$WORK/badtz.env"; sed -i 's/^LISTENING_TIMEZONE=.*/LISTENING_TIMEZONE=Paris time/' "$WORK/badtz.env"
run "a malformed timezone is refused" 2 "LISTENING_TIMEZONE must be an IANA time zone name" "$WORK/badtz.env" check

# ---- A valid configuration; inherited shell variables must not override it. ----
good "$WORK/daily.env"
out=$(AI_PROVIDER=rule-based EXTRACTOR_PROVIDER=disabled FLH_DATA_DIR=/tmp/elsewhere OPENAI_MODEL=wrong \
  FLH_DAILY_ENV="$WORK/daily.env" bash "$W" check 2>&1); rc=$?
echo "$out" >> "$WORK/outputs.log"
if [ $rc = 0 ] && grep -q "analysis:   openai" <<< "$out" && grep -q "extraction: openai" <<< "$out" && grep -q "database:   $DATA/app.db" <<< "$out"; then
  pass "shell exports cannot override the settings file (providers and database)"
else fail "shell exports cannot override the settings file :: $out"; fi
grep -q "inherited AI_PROVIDER=<unset> FLH_DATA_DIR=<unset>" "$WORK/shim.log" && pass "docker never sees the inherited provider or data variables" || fail "docker saw inherited variables"
echo "$out" | sed 's/^/    /'

: > "$WORK/shim.log"
run "up builds and starts with the settings file, then prints the loopback URL and tunnel" 0 "ssh -N -L 18094:127.0.0.1:18094" "$WORK/daily.env" up
grep -q "^docker compose --env-file $WORK/daily.env up -d --build" "$WORK/shim.log" && pass "up runs 'docker compose --env-file <settings> up -d --build'" || fail "up command line"

# ---- Backup and restore on a real SQLite file. ----
sqlite3 "$DATA/app.db" "CREATE TABLE t(v TEXT); INSERT INTO t VALUES ('avant');"
: > "$WORK/shim.log"
run "backup writes a verified copy" 0 "backup written to" "$WORK/daily.env" backup
backup=$(ls -d "$DATA.backups"/flh-* 2> /dev/null | head -1)
if [ -n "$backup" ] && (cd "$backup" && sha256sum --quiet -c SHA256SUMS) && [ "$(sqlite3 -readonly "$backup/app.db" 'SELECT v FROM t')" = avant ] \
  && [ "$(stat -c %a "$backup")" = 700 ]; then pass "the backup has the data, a valid SHA256SUMS and mode 700"; else fail "backup contents"; fi
grep -qE "compose --env-file .* stop" "$WORK/shim.log" && grep -qE "compose --env-file .* start" "$WORK/shim.log" \
  && pass "backup stops the running service and starts it again" || fail "backup stop/start"
# A backup that fails partway: a 4 KiB file-size limit stops `cp` as a full disk
# would. The service stays stopped (documented), but the wrapper must say so,
# name the command to start again and keep the copy only as .incomplete.
sleep 1 # backup directories are named by the second
touch "$WORK/state/running"; : > "$WORK/shim.log"
out=$( (cd "$WORK" && ulimit -c 0 && ulimit -f 4 && FLH_DAILY_ENV="$WORK/daily.env" bash "$W" backup) 2>&1); rc=$?
echo "$out" >> "$WORK/outputs.log"
inc=$(ls -d "$DATA.backups"/flh-*.incomplete 2> /dev/null | head -1)
if [ $rc != 0 ] && grep -q "backup FAILED" <<< "$out" && grep -q "the service is stopped.*flh-daily.sh start" <<< "$out" && [ ! -f "$WORK/state/running" ] \
  && [ -n "$inc" ] && [ ! -e "$inc/SHA256SUMS" ] && [ "$(ls -d "$DATA.backups"/flh-* | grep -vc incomplete)" = 1 ]; then
  pass "a backup that fails partway says so, names the start command and keeps the copy only as .incomplete"
else fail "failed backup :: rc=$rc inc=$inc :: $out"; fi
rm -rf "$inc"
# Two backups in the same second: the later one fails at its directory and must
# not touch the earlier one. Valid backups are placed under the next seconds' names.
now=$(date -u +%s); taken=()
for i in 0 1 2 3; do
  d="$DATA.backups/flh-$(date -u -d "@$((now + i))" +%Y%m%dT%H%M%SZ)"
  [ -e "$d" ] || { cp -a "$backup" "$d"; taken+=("$d"); }
done
out=$(FLH_DAILY_ENV="$WORK/daily.env" bash "$W" backup 2>&1); rc=$?
echo "$out" >> "$WORK/outputs.log"
ok=1
for d in "${taken[@]}"; do (cd "$d" && sha256sum --quiet -c SHA256SUMS) && [ ! -e "$d.incomplete" ] || ok=0; done
[ $rc != 0 ] && [ $ok = 1 ] && grep -q "backup FAILED" <<< "$out" \
  && pass "a backup that collides with an earlier one fails and leaves the earlier one untouched" \
  || fail "same-second backup :: rc=$rc :: $out"
rm -rf "${taken[@]}"
sqlite3 "$DATA/app.db" "UPDATE t SET v = 'après';"
cp -a "$backup" "$WORK/tampered"; echo x >> "$WORK/tampered/app.db"
run "a backup whose checksum does not match is refused" 2 "checksums do not match" "$WORK/daily.env" restore "$WORK/tampered"
[ "$(sqlite3 -readonly "$DATA/app.db" 'SELECT v FROM t')" = après ] && pass "a refused restore leaves the active data untouched" || fail "active data changed by a refused restore"
: > "$WORK/shim.log"
run "restore puts the backup in place" 0 "previous data is kept" "$WORK/daily.env" restore "$backup"
old=$(ls -d "$DATA".before-restore-* 2> /dev/null | head -1)
[ "$(sqlite3 -readonly "$DATA/app.db" 'SELECT v FROM t')" = avant ] && [ -n "$old" ] && [ "$(sqlite3 -readonly "$old/app.db" 'SELECT v FROM t')" = après ] \
  && pass "restored data is active and the previous data is preserved" || fail "restore result"
grep -q "^docker compose --env-file $WORK/daily.env up -d --force-recreate" "$WORK/shim.log" \
  && pass "restore recreates the container with the same settings file" || fail "restore recreate command"
# A backup made read-only is restored read-only (cp -a): /readyz would pass and the
# first write fail, so the service must not be started on it (FLH-152).
cp -a "$backup" "$WORK/ro-backup"; chmod 444 "$WORK/ro-backup"/app.db*
sleep 1 # restore paths carry a per-second timestamp
: > "$WORK/shim.log"
run "a read-only backup is restored but the service is not started" 2 "could not write the restored database" "$WORK/daily.env" restore "$WORK/ro-backup"
grep -q "up -d --force-recreate" "$WORK/shim.log" && fail "the service was started on a read-only restore" || pass "no start after a failed write check"
chmod 600 "$DATA"/app.db*

# A restore that cannot succeed must not take the running service down: the
# checksums, the free space, the staging copy and its integrity are checked
# before the stop (staging host rehearsal, item 15). Nothing is changed.
restore_refused() { # NAME PATTERN SETTINGS BACKUP [ulimit KiB]
  local name=$1 pattern=$2 env=$3 b=$4 lim=${5:-} out rc d before
  d=$(sed -n 's/^FLH_DATA_DIR=//p' "$env")
  before=$(sqlite3 -readonly "$d/app.db" 'SELECT v FROM t')
  sleep 1; touch "$WORK/state/running"; : > "$WORK/shim.log"
  if [ -n "$lim" ]; then
    out=$( (ulimit -c 0 && ulimit -f "$lim" && FLH_DAILY_ENV="$env" bash "$W" restore "$b") 2>&1); rc=$?
  else
    out=$(FLH_DAILY_ENV="$env" bash "$W" restore "$b" 2>&1); rc=$?
  fi
  echo "$out" >> "$WORK/outputs.log"
  if [ $rc != 0 ] && grep -qE -- "$pattern" <<< "$out" && grep -q "the service was not stopped" <<< "$out" \
    && ! grep -qE " stop( |$)" "$WORK/shim.log" && [ -f "$WORK/state/running" ] \
    && [ "$(sqlite3 -readonly "$d/app.db" 'SELECT v FROM t')" = "$before" ] && ! ls -d "$d".restore-* > /dev/null 2>&1; then
    pass "$name"
  else fail "$name :: rc=$rc stage=$(ls -d "$d".restore-* 2> /dev/null) :: $out"; fi
}
restore_refused "a checksum mismatch is refused without stopping the service" "checksums do not match" "$WORK/daily.env" "$WORK/tampered"
big="$WORK/big-backup"; cp -a "$backup" "$big"; chmod 600 "$big"/*
sqlite3 "$big/app.db" "CREATE TABLE pad(b BLOB); INSERT INTO pad VALUES (zeroblob(65536));"
(cd "$big" && sha256sum app.db* > SHA256SUMS)
restore_refused "a disk that fills during the staging copy: refused, partial copy removed, service not stopped" "restore FAILED .* while preparing the copy" "$WORK/daily.env" "$big" 16
rodest="$WORK/rodest"; mkdir -m 700 "$rodest" "$rodest/data"; cp -a "$DATA/app.db" "$rodest/data/"
sed "s#^FLH_DATA_DIR=.*#FLH_DATA_DIR=$rodest/data#" "$WORK/daily.env" > "$WORK/rodest.env"; chmod 600 "$WORK/rodest.env"
chmod 555 "$rodest"
restore_refused "a read-only restore destination: refused, service not stopped" "restore FAILED .* while preparing the copy" "$WORK/rodest.env" "$backup"
chmod 700 "$rodest"
mkdir -p "$WORK/dfbin"; printf '#!/bin/sh\necho "Filesystem 1-blocks Used Available Capacity Mounted"\necho "fake 100 99 1 99%% /"\n' > "$WORK/dfbin/df"; chmod 755 "$WORK/dfbin/df"
PATH="$WORK/dfbin:$PATH" restore_refused "not enough free space for the copy: refused before anything, service not stopped" "not enough free space" "$WORK/daily.env" "$backup"
: > "$WORK/shim.log"; sleep 1
run "restore still swaps and starts after these refusals" 0 "previous data is kept" "$WORK/daily.env" restore "$backup"
grep -qE " stop( |$)" "$WORK/shim.log" && grep -q "up -d --force-recreate" "$WORK/shim.log" \
  && pass "a successful restore stops only for the swap and recreates the container" || fail "restore stop/start after refusals"

# ---- v1.0 rehearsal: opt-in isolated project (FLH_COMPOSE_PROJECT + FLH_COMPOSE_OVERRIDE). ----
grep -q "^docker compose -p\|^docker compose -f" "$WORK/shim.log" && fail "normal mode passes no -p/-f" || pass "normal mode passes no -p/-f (invocation unchanged)"
printf 'services:\n  app:\n    image: flh-rehearsal-test:app\n' > "$WORK/iso.yaml"
printf 'services:\n  app:\n    user: "1000:1000"\n' > "$WORK/noimage.yaml"
iso() { # iso NAME EXPECT_RC PATTERN PROJECT OVERRIDE args...
  local name=$1 want=$2 pattern=$3 project=$4 override=$5; shift 5
  local out rc
  out=$(FLH_COMPOSE_PROJECT="$project" FLH_COMPOSE_OVERRIDE="$override" FLH_DAILY_ENV="$WORK/daily.env" bash "$W" "$@" 2>&1); rc=$?
  echo "$out" >> "$WORK/outputs.log"
  if [ "$rc" = "$want" ] && grep -qE -- "$pattern" <<< "$out"; then pass "$name"; else fail "$name (rc=$rc) :: $(head -c 400 <<< "$out")"; fi
}
: > "$WORK/shim.log"
iso "isolated mode needs both variables (project only)" 2 "needs both" flh-rehearsal-test "" check
iso "isolated mode needs both variables (override only)" 2 "needs both" "" "$WORK/iso.yaml" check
iso "isolated mode refuses the daily project name" 2 "must not be the daily project" french-learning-hub "$WORK/iso.yaml" check
iso "isolated mode refuses an invalid project name" 2 "Compose project name" "Bad Name" "$WORK/iso.yaml" check
iso "isolated mode refuses an override that keeps the daily image" 2 "image name other than french-learning-hub" flh-rehearsal-test "$WORK/noimage.yaml" up
if grep -q " up \| stop \| start " "$WORK/shim.log" 2> /dev/null; then fail "isolated refusals started or stopped nothing"; else pass "isolated refusals started or stopped nothing"; fi
iso "isolated mode reports its project and image" 0 "project:    flh-rehearsal-test \(isolated rehearsal; image flh-rehearsal-test:app\)" flh-rehearsal-test "$WORK/iso.yaml" up
grep -q "^docker compose -p flh-rehearsal-test -f $REPO/compose.yaml -f $WORK/iso.yaml --env-file $WORK/daily.env up -d --build" "$WORK/shim.log" \
  && pass "isolated up runs 'docker compose -p <project> -f compose.yaml -f <override> --env-file <settings> up -d --build'" || fail "isolated up command line"
: > "$WORK/shim.log"
run "normal up after isolated runs is unchanged" 0 "ready at" "$WORK/daily.env" up
grep -q "^docker compose --env-file $WORK/daily.env up -d --build" "$WORK/shim.log" && ! grep -q -- " -p " "$WORK/shim.log" \
  && pass "normal up still runs 'docker compose --env-file <settings> up -d --build'" || fail "normal up changed"

# ---- R6-REL-053: sign-in settings reach the container; the secrets are mounted, never read. ----
PW_SECRET=placeholder-flh-password-not-real
SECRETS="$WORK/auth-secrets"
mkdir -m 700 "$SECRETS"
printf '%s\n' "$PW_SECRET" > "$SECRETS/password"; chmod 600 "$SECRETS/password"
printf 'tok_%s\n' "$(printf 'x%.0s' $(seq 40))" > "$SECRETS/token"; chmod 600 "$SECRETS/token"
authenv() { # authenv FILE: a valid session configuration
  good "$1"
  { echo "FLH_AUTH_MODE=session"; echo "FLH_AUTH_SECRETS_DIR=$SECRETS"; echo "FLH_AUTH_PASSWORD_FILE=/run/flh-auth/password"; } >> "$1"
}
good "$WORK/authoff.env"
run "sign-in off is reported" 0 "sign-in:    off — anyone who can reach the port" "$WORK/authoff.env" check
out=$(FLH_AUTH_MODE=session FLH_DAILY_ENV="$WORK/authoff.env" bash "$W" check 2>&1); echo "$out" >> "$WORK/outputs.log"
if grep -q "sign-in:    off" <<< "$out" && ! grep -q "compose.auth.yaml" <<< "$(tail -n 4 "$WORK/shim.log")"; then pass "an inherited FLH_AUTH_MODE=session does not switch sign-in on"; else fail "an inherited FLH_AUTH_MODE=session does not switch sign-in on"; fi
authenv "$WORK/auth.env"
before=$(wc -l < "$WORK/shim.log")
run "session sign-in is accepted and summarised without values" 0 "sign-in:    session — password file set · command-line token: not set · trusted proxies: none" "$WORK/auth.env" check
calls=$(tail -n +"$((before + 1))" "$WORK/shim.log")
if grep -q -- "-f $REPO/compose.yaml -f $REPO/compose.auth.yaml --env-file" <<< "$calls"; then pass "session layers compose.auth.yaml"; else fail "session layers compose.auth.yaml"; fi
authenv "$WORK/authtok.env"; { echo "FLH_AUTH_TOKEN_FILE=/run/flh-auth/token"; echo "FLH_AUTH_TRUSTED_PROXIES=172.16.0.0/12"; } >> "$WORK/authtok.env"
run "a token file and trusted proxies are reported as set" 0 "command-line token: set · trusted proxies: set" "$WORK/authtok.env" check
cfg=$(cd "$REPO" && env -u FLH_AUTH_MODE docker compose -f compose.yaml -f compose.auth.yaml --env-file "$WORK/authtok.env" config --format json 2> /dev/null)
if python3 -I -c 'import json,sys; a=json.load(sys.stdin)["services"]["app"]; e=a["environment"]; m=[v for v in a["volumes"] if v["target"]=="/run/flh-auth"]
sys.exit(0 if e["FLH_AUTH_MODE"]=="session" and e["FLH_AUTH_PASSWORD_FILE"]=="/run/flh-auth/password" and e["FLH_AUTH_TOKEN_FILE"]=="/run/flh-auth/token" and e["FLH_AUTH_TRUSTED_PROXIES"]=="172.16.0.0/12" and m and m[0]["read_only"] and m[0]["source"]==sys.argv[1] else 1)' "$SECRETS" <<< "$cfg"; then
  pass "the container gets FLH_AUTH_* and a read-only mount of the secrets directory"; else fail "the container gets FLH_AUTH_* and a read-only mount of the secrets directory"; fi
cfg=$(cd "$REPO" && docker compose -f compose.yaml --env-file "$WORK/authoff.env" config --format json 2> /dev/null)
if python3 -I -c 'import json,sys; a=json.load(sys.stdin)["services"]["app"]; e=a["environment"]
sys.exit(0 if e["FLH_AUTH_MODE"]=="off" and not any(v["target"]=="/run/flh-auth" for v in a["volumes"]) and all(not e[k] for k in e if k.startswith("FLH_AUTH_") and k!="FLH_AUTH_MODE") else 1)' <<< "$cfg"; then
  pass "by default the container gets FLH_AUTH_MODE=off and no secrets mount"; else fail "by default the container gets FLH_AUTH_MODE=off and no secrets mount"; fi
authenv "$WORK/authnodir.env"; sed -i '/^FLH_AUTH_SECRETS_DIR=/d' "$WORK/authnodir.env"
run "session without FLH_AUTH_SECRETS_DIR is refused" 2 "could not read the configuration" "$WORK/authnodir.env" check
mkdir -m 755 "$WORK/open-secrets"; cp -p "$SECRETS/password" "$WORK/open-secrets/password"
authenv "$WORK/authopendir.env"; sed -i "s|^FLH_AUTH_SECRETS_DIR=.*|FLH_AUTH_SECRETS_DIR=$WORK/open-secrets|" "$WORK/authopendir.env"
run "a secrets directory readable by others is refused" 2 "FLH_AUTH_SECRETS_DIR must be private" "$WORK/authopendir.env" check
mkdir -m 700 "$WORK/open-pw"; printf '%s\n' "$PW_SECRET" > "$WORK/open-pw/password"; chmod 644 "$WORK/open-pw/password"
authenv "$WORK/authopenpw.env"; sed -i "s|^FLH_AUTH_SECRETS_DIR=.*|FLH_AUTH_SECRETS_DIR=$WORK/open-pw|" "$WORK/authopenpw.env"
run "a password file readable by others is refused" 2 "FLH_AUTH_PASSWORD_FILE: the file must be private" "$WORK/authopenpw.env" check
authenv "$WORK/authhostpath.env"; sed -i "s|^FLH_AUTH_PASSWORD_FILE=.*|FLH_AUTH_PASSWORD_FILE=$SECRETS/password|" "$WORK/authhostpath.env"
run "a host path as the password file is refused" 2 "must be /run/flh-auth/<file name>" "$WORK/authhostpath.env" check
authenv "$WORK/authmissing.env"; sed -i "s|^FLH_AUTH_PASSWORD_FILE=.*|FLH_AUTH_PASSWORD_FILE=/run/flh-auth/nope|" "$WORK/authmissing.env"
run "a missing password file is refused" 2 "FLH_AUTH_PASSWORD_FILE: no such file" "$WORK/authmissing.env" check
good "$WORK/authstray.env"; echo "FLH_AUTH_PASSWORD_FILE=/run/flh-auth/password" >> "$WORK/authstray.env"
run "a sign-in setting while sign-in is off is refused" 2 "FLH_AUTH_PASSWORD_FILE is set but FLH_AUTH_MODE is not session" "$WORK/authstray.env" check
good "$WORK/authbad.env"; echo "FLH_AUTH_MODE=basic" >> "$WORK/authbad.env"
run "an unknown sign-in mode is refused" 2 "FLH_AUTH_MODE must be off or session" "$WORK/authbad.env" check
if grep -rq -e "$PW_SECRET" -e "tok_xxxx" "$WORK/outputs.log" "$WORK/shim.log"; then fail "the password and token never appear in output"; else pass "the password and token never appear in output or in docker command lines"; fi

# ---- Local dictionary (docs/DICTIONARY.md): check refuses a path FLH could not start with. ----
# A few made-up lines in the documented format, never a real dictionary.
DICT="$WORK/dictionary"
mkdir -p "$DICT"
printf '%s\n' '{"word": "flhmot", "pos": "nom", "meanings": ["a made-up test word"]}' \
  '{"word": "flhessayer", "pos": "verbe", "meanings": ["to try (made up)"]}' > "$DICT/good.jsonl"
chmod 644 "$DICT/good.jsonl"
good "$WORK/dictoff.env"
run "no FLH_DICTIONARY_FILE: check passes and reports the dictionary off" 0 "dictionary: off" "$WORK/dictoff.env" check
good "$WORK/dictgood.env"; echo "FLH_DICTIONARY_FILE=$DICT/good.jsonl" >> "$WORK/dictgood.env"
run "a readable dictionary file: check passes and reports the dictionary on" 0 "dictionary: on" "$WORK/dictgood.env" check
good "$WORK/dictmissing.env"; echo "FLH_DICTIONARY_FILE=$DICT/absent.jsonl" >> "$WORK/dictmissing.env"
run "a dictionary path that does not exist is refused and named" 2 "FLH_DICTIONARY_FILE is not an existing file: $DICT/absent.jsonl" "$WORK/dictmissing.env" check
before=$(wc -l < "$WORK/shim.log")
run "up with a missing dictionary file is refused" 2 "FLH_DICTIONARY_FILE is not an existing file" "$WORK/dictmissing.env" up
run "status with a missing dictionary file warns in one line and still gives the status" 0 "flh-daily: warning: FLH_DICTIONARY_FILE is not an existing file: $DICT/absent.jsonl" "$WORK/dictmissing.env" status
run "status with a missing dictionary file still reports the dictionary setting" 0 "dictionary: on" "$WORK/dictmissing.env" status
touch "$WORK/state/running"
run "listening-status with a missing dictionary file warns and still asks the pull status" 0 "flh-daily: warning: FLH_DICTIONARY_FILE is not an existing file" "$WORK/dictmissing.env" listening-status
rm -f "$WORK/state/running"
run "backup with a missing dictionary file is still refused" 2 "FLH_DICTIONARY_FILE is not an existing file" "$WORK/dictmissing.env" backup
run "restart with a missing dictionary file is still refused" 2 "FLH_DICTIONARY_FILE is not an existing file" "$WORK/dictmissing.env" restart
if grep -qE " (up|stop|start|restart) " <<< "$(tail -n +"$((before + 1))" "$WORK/shim.log")"; then fail "a missing dictionary file stops or starts nothing"; else pass "a missing dictionary file stops or starts nothing"; fi
cp "$DICT/good.jsonl" "$DICT/unreadable.jsonl"; chmod 000 "$DICT/unreadable.jsonl"
good "$WORK/dictunreadable.env"; echo "FLH_DICTIONARY_FILE=$DICT/unreadable.jsonl" >> "$WORK/dictunreadable.env"
if [ "$(id -u)" = 0 ]; then
  pass "a dictionary file FLH_UID cannot read is refused (not exercised: FLH_UID is root here, which reads any file)"
else
  run "a dictionary file FLH_UID cannot read is refused and named" 2 "FLH_DICTIONARY_FILE cannot be read by FLH_UID $(id -u): $DICT/unreadable.jsonl" "$WORK/dictunreadable.env" check
fi
# The owner's bits decide for the owner: a private (0600) file FLH_UID owns is readable,
# one whose owner bits forbid reading (0044) is not, whatever the group and other bits say.
cp "$DICT/good.jsonl" "$DICT/private.jsonl"; chmod 600 "$DICT/private.jsonl"
good "$WORK/dictprivate.env"; echo "FLH_DICTIONARY_FILE=$DICT/private.jsonl" >> "$WORK/dictprivate.env"
run "a private (0600) dictionary file FLH_UID owns passes" 0 "dictionary: on" "$WORK/dictprivate.env" check
cp "$DICT/good.jsonl" "$DICT/ownerdenied.jsonl"; chmod 044 "$DICT/ownerdenied.jsonl"
good "$WORK/dictownerdenied.env"; echo "FLH_DICTIONARY_FILE=$DICT/ownerdenied.jsonl" >> "$WORK/dictownerdenied.env"
if [ "$(id -u)" = 0 ]; then
  pass "a dictionary file whose owner bits forbid FLH_UID is refused (not exercised: FLH_UID is root here)"
else
  run "a dictionary file whose owner bits forbid FLH_UID is refused, even if others may read it" 2 "FLH_DICTIONARY_FILE cannot be read by FLH_UID $(id -u): $DICT/ownerdenied.jsonl" "$WORK/dictownerdenied.env" check
fi

# ---- DF-006: a LICENCE.txt next to the dictionary is mounted beside it (source and licence line). ----
# Made-up licence lines, never a real dictionary's.
LIC="$WORK/dictlicence"
mkdir -p "$LIC"
cp "$DICT/good.jsonl" "$LIC/dictionary.jsonl"
printf '%s\n' 'Source: made-up test words (not a real dictionary)' 'Licence: test only, https://example.invalid/licence' > "$LIC/LICENCE.txt"
chmod 644 "$LIC/LICENCE.txt"
good "$WORK/dictlic.env"; echo "FLH_DICTIONARY_FILE=$LIC/dictionary.jsonl" >> "$WORK/dictlic.env"
: > "$WORK/shim.log"
run "a LICENCE.txt next to the dictionary: check reports it mounted" 0 "dictionary licence: LICENCE.txt mounted next to it" "$WORK/dictlic.env" check
if grep -q -- "-f $REPO/scripts/daily/compose.dictionary-licence.yaml" "$WORK/shim.log"; then pass "a readable LICENCE.txt layers compose.dictionary-licence.yaml"; else fail "a readable LICENCE.txt layers compose.dictionary-licence.yaml"; fi
: > "$WORK/shim.log"
run "no LICENCE.txt next to the dictionary: check reports none mounted" 0 "dictionary licence: none mounted" "$WORK/dictgood.env" check
if grep -q "compose.dictionary-licence.yaml" "$WORK/shim.log"; then fail "without a LICENCE.txt nothing more is mounted"; else pass "without a LICENCE.txt nothing more is mounted"; fi
if FLH_DICTIONARY_LICENCE=/etc/hostname FLH_DAILY_ENV="$WORK/dictgood.env" bash "$W" check > /dev/null 2>&1 && ! grep -q "compose.dictionary-licence.yaml" "$WORK/shim.log"; then
  pass "an inherited FLH_DICTIONARY_LICENCE mounts nothing"
else fail "an inherited FLH_DICTIONARY_LICENCE mounts nothing"; fi
: > "$WORK/shim.log"
run "no dictionary at all: no licence line either" 0 "dictionary: off" "$WORK/dictoff.env" check
if grep -q "compose.dictionary-licence.yaml" "$WORK/shim.log"; then fail "no dictionary: no licence mount"; else pass "no dictionary: no licence mount"; fi
LIC2="$WORK/dictlicence-private"
mkdir -p "$LIC2"
cp "$DICT/good.jsonl" "$LIC2/dictionary.jsonl"; cp "$LIC/LICENCE.txt" "$LIC2/LICENCE.txt"; chmod 044 "$LIC2/LICENCE.txt"
good "$WORK/dictlicunreadable.env"; echo "FLH_DICTIONARY_FILE=$LIC2/dictionary.jsonl" >> "$WORK/dictlicunreadable.env"
if [ "$(id -u)" = 0 ]; then
  pass "a LICENCE.txt FLH_UID cannot read is not mounted (not exercised: FLH_UID is root here, which reads any file)"
else
  : > "$WORK/shim.log"
  run "a LICENCE.txt FLH_UID cannot read: one note, check still passes, none mounted" 0 "flh-daily: note: $LIC2/LICENCE.txt cannot be read by FLH_UID $(id -u), so it is not mounted" "$WORK/dictlicunreadable.env" check
  run "a LICENCE.txt FLH_UID cannot read: check reports none mounted" 0 "dictionary licence: none mounted" "$WORK/dictlicunreadable.env" check
  if grep -q "compose.dictionary-licence.yaml" "$WORK/shim.log"; then fail "an unreadable LICENCE.txt is not mounted"; else pass "an unreadable LICENCE.txt is not mounted"; fi
fi

# ---- OS-006: a container keeps the mounts it was created with. ----
# After up created the service with the dictionary and its LICENCE.txt, moving
# either means Docker cannot start that container again, so start, restart and
# backup refuse BEFORE they stop anything. state/mounts stands for what up
# created the container with (the shim answers `ps -aq` and `inspect` from it).
MD="$WORK/mounted-data"; mkdir -m 700 "$MD"; sqlite3 "$MD/app.db" "CREATE TABLE t(v TEXT); INSERT INTO t VALUES ('monté');"
MT="$WORK/mounted"
created_with_both() { # created_with_both: both files in place, the container created with them and running
  mkdir -p "$MT"; rm -rf "$WORK/moved"
  cp "$DICT/good.jsonl" "$MT/dictionary.jsonl"; cp "$LIC/LICENCE.txt" "$MT/LICENCE.txt"; chmod 644 "$MT/dictionary.jsonl" "$MT/LICENCE.txt"
  printf '%s\n' "/data $MD" "/run/flh-dictionary/dictionary.jsonl $MT/dictionary.jsonl" "/run/flh-dictionary/LICENCE.txt $MT/LICENCE.txt" > "$WORK/state/mounts"
  touch "$WORK/state/running"; : > "$WORK/shim.log"
}
good "$WORK/mounted.env"; sed -i "s|^FLH_DATA_DIR=.*|FLH_DATA_DIR=$MD|" "$WORK/mounted.env"; echo "FLH_DICTIONARY_FILE=$MT/dictionary.jsonl" >> "$WORK/mounted.env"
# The dictionary moved and the setting follows it: the settings are valid, the container is not.
good "$WORK/moved.env"; sed -i "s|^FLH_DATA_DIR=.*|FLH_DATA_DIR=$MD|" "$WORK/moved.env"; echo "FLH_DICTIONARY_FILE=$WORK/moved/dictionary.jsonl" >> "$WORK/moved.env"
still_running() { # still_running NAME: nothing was stopped or started, the service still runs
  local acted; acted=$(grep -E "^docker .* (stop|restart|start|up)( |$)" "$WORK/shim.log")
  if [ -f "$WORK/state/running" ] && [ -z "$acted" ]; then pass "$1"; else fail "$1 :: $(head -c 300 <<< "$acted")"; fi
}
for cmd in restart backup; do
  created_with_both; mv "$MT/LICENCE.txt" "$WORK/LICENCE.moved"
  run "$cmd after LICENCE.txt was moved is refused, naming it" 2 "created with $MT/LICENCE.txt, which is no longer there.*nothing was stopped" "$WORK/mounted.env" "$cmd"
  still_running "$cmd after LICENCE.txt was moved: the service is still running"
  rm -f "$WORK/LICENCE.moved"
  created_with_both; mkdir -p "$WORK/moved"; mv "$MT/dictionary.jsonl" "$WORK/moved/dictionary.jsonl"
  run "$cmd after the dictionary was moved (setting updated) is refused, naming it" 2 "created with $MT/dictionary.jsonl, which is no longer there.*nothing was stopped" "$WORK/moved.env" "$cmd"
  still_running "$cmd after the dictionary was moved (setting updated): the service is still running"
  created_with_both; mkdir -p "$WORK/moved"; mv "$MT/dictionary.jsonl" "$WORK/moved/dictionary.jsonl"
  run "$cmd after the dictionary was moved (setting unchanged) is refused" 2 "FLH_DICTIONARY_FILE is not an existing file" "$WORK/mounted.env" "$cmd"
  still_running "$cmd after the dictionary was moved (setting unchanged): the service is still running"
  created_with_both
  if [ "$cmd" = backup ]; then want="backup written to"; else want="^"; fi
  run "$cmd with the dictionary and LICENCE.txt in place goes ahead" 0 "$want" "$WORK/mounted.env" "$cmd"
  if grep -qE "^docker .* $([ "$cmd" = backup ] && echo stop || echo restart)( |$)" "$WORK/shim.log" && [ -f "$WORK/state/running" ]; then
    pass "$cmd with both files in place stops or restarts as before, and the service runs again"
  else fail "$cmd with both files in place :: $(tail -n 5 "$WORK/shim.log")"; fi
done
created_with_both; rm -f "$WORK/state/running"; mv "$MT/LICENCE.txt" "$WORK/LICENCE.moved"
run "start of a stopped service created with a LICENCE.txt that was moved is refused, naming it" 2 "created with $MT/LICENCE.txt, which is no longer there" "$WORK/mounted.env" start
if grep -qE "^docker .* start( |$)" "$WORK/shim.log"; then fail "a refused start starts nothing"; else pass "a refused start starts nothing"; fi
rm -f "$WORK/LICENCE.moved" "$WORK/state/mounts"; rm -rf "$WORK/moved"

# ---- Daily Listening pull: only inside the running container, never started here. ----
rm -f "$WORK/state/running"; : > "$WORK/shim.log"
run "listening-pull refuses when the service is not running" 2 "the service is not running" "$WORK/dailyon.env" listening-pull
grep -q " exec " "$WORK/shim.log" && fail "a refused listening-pull ran nothing" || pass "a refused listening-pull ran nothing"
touch "$WORK/state/running"
run "listening-pull refuses an unknown argument" 2 "usage" "$WORK/dailyon.env" listening-pull --hourly
echo 3 > "$WORK/state/pull_rc"
run "listening-pull --scheduled passes the command's exit status through" 3 "" "$WORK/dailyon.env" listening-pull --scheduled
grep -q "^docker compose --env-file $WORK/dailyon.env exec -T app /app/listening-pull -trigger scheduled" "$WORK/shim.log" \
  && pass "listening-pull runs 'docker compose --env-file <settings> exec -T app /app/listening-pull -trigger scheduled'" || fail "listening-pull command line"
echo 0 > "$WORK/state/pull_rc"; : > "$WORK/shim.log"
run "listening-pull without --scheduled is a manual pull" 0 "" "$WORK/dailyon.env" listening-pull
grep -q "exec -T app /app/listening-pull -trigger manual" "$WORK/shim.log" && pass "a manual pull is labelled manual" || fail "manual trigger"
run "listening-status reads the last pull" 0 "" "$WORK/dailyon.env" listening-status
grep -q "exec -T app /app/listening-pull status" "$WORK/shim.log" && pass "listening-status runs the read-only status" || fail "listening-status command line"
grep -qE " (up|start|stop|restart|enable|systemctl)( |$)" "$WORK/shim.log" && fail "listening-pull starts, stops or enables nothing" || pass "listening-pull starts, stops or enables nothing"

# ---- R6-REL-033: up takes a verified backup before it would apply pending migrations. ----
UP="$WORK/upgrade-data"; mkdir -m 700 "$UP"
good "$WORK/upgrade.env"; sed -i "s#^FLH_DATA_DIR=.*#FLH_DATA_DIR=$UP#" "$WORK/upgrade.env"
first=$(cd "$REPO/migrations" && ls -1 -- *.sql | LC_ALL=C sort | head -1)
sqlite3 "$UP/app.db" "CREATE TABLE schema_migrations (name TEXT PRIMARY KEY); INSERT INTO schema_migrations VALUES ('$first');"
rm -f "$WORK/state/running"; : > "$WORK/shim.log"
run "up names the pending migrations and backs up first" 0 "pending migration\(s\) to $UP/app.db when it starts:.*022_vocabulary.sql" "$WORK/upgrade.env" up
pre=$(ls -d "$UP.backups"/flh-* 2> /dev/null | head -1)
if [ -n "$pre" ] && (cd "$pre" && sha256sum --quiet -c SHA256SUMS) && grep -n " up -d --build" "$WORK/shim.log" | head -1 | grep -q . \
  && [ "$(grep -n ' stop' "$WORK/shim.log" | head -1 | cut -d: -f1)" -lt "$(grep -n ' up -d --build' "$WORK/shim.log" | head -1 | cut -d: -f1)" ]; then
  pass "the pre-upgrade backup is verified and taken before the build and start"
else fail "pre-upgrade backup order or contents :: $(cat "$WORK/shim.log" | head -c 300)"; fi
# R6-REL-059 / R6-WB-005: the marker for the server's migration gate names the verified copy.
if grep -q "recorded backup $(basename "$pre") for the server's migration gate" "$WORK/outputs.log" && [ "$(stat -c %a "$UP/app.db.migrate-backup.json")" = 600 ] \
  && python3 -I -c 'import json,sys,hashlib; m=json.load(open(sys.argv[1])); d=hashlib.sha256(open(sys.argv[2],"rb").read()).hexdigest()
sys.exit(0 if m["format"]=="flh-migrate-backup-marker/v1" and m["files"]["app.db"]==d and m["backup"]==sys.argv[3] and m["ledger_count"]==1 else 1)' "$UP/app.db.migrate-backup.json" "$UP/app.db" "$(basename "$pre")"; then
  pass "the pre-upgrade backup is recorded for the migration gate (0600 marker, hash of the live database)"
else fail "migration gate marker :: $(cat "$UP/app.db.migrate-backup.json" 2> /dev/null | head -c 300)"; fi
rm -f "$UP/app.db.migrate-backup.json"; rm -rf "$UP.backups"; touch "$WORK/state/running"; : > "$WORK/shim.log"; sleep 1
run "an upgrade of a running service stops it and leaves it stopped until the new start" 0 "stopping the running service for the upgrade" "$WORK/upgrade.env" up
s_stop=$(grep -n ' stop' "$WORK/shim.log" | head -1 | cut -d: -f1); s_up=$(grep -n ' up -d --build' "$WORK/shim.log" | head -1 | cut -d: -f1)
if [ -n "$s_stop" ] && [ -n "$s_up" ] && [ "$s_stop" -lt "$s_up" ] && ! sed -n "${s_stop},${s_up}p" "$WORK/shim.log" | grep -qE ' (start|restart)( |$)'; then
  pass "no start of the old service between the backup and the new version"
else fail "old service restarted before the upgrade :: $(head -c 400 "$WORK/shim.log")"; fi
sqlite3 "$UP/app.db" "INSERT INTO schema_migrations SELECT value FROM json_each('$(cd "$REPO/migrations" && ls -1 -- *.sql | python3 -c 'import json,sys;print(json.dumps([l.strip() for l in sys.stdin if l.strip()]))')') WHERE value <> '$first';"
n=$(ls -d "$UP.backups"/flh-* | wc -l); sleep 1; : > "$WORK/shim.log"
run "up with an up-to-date ledger takes no backup" 0 "ready at" "$WORK/upgrade.env" up
[ "$(ls -d "$UP.backups"/flh-* | wc -l)" = "$n" ] && ! grep -q " stop" "$WORK/shim.log" && pass "no backup and no stop when nothing is pending" || fail "an up-to-date up took a backup"
sqlite3 "$UP/app.db" "DELETE FROM schema_migrations WHERE name = '022_vocabulary.sql';"
sleep 1; : > "$WORK/shim.log"
out=$( (cd "$WORK" && ulimit -c 0 && ulimit -f 4 && FLH_DAILY_ENV="$WORK/upgrade.env" bash "$W" up) 2>&1); rc=$?
echo "$out" >> "$WORK/outputs.log"
if [ $rc != 0 ] && grep -q "pre-upgrade backup FAILED; nothing was started or migrated" <<< "$out" && ! grep -q " up -d --build" "$WORK/shim.log"; then
  pass "a failed pre-upgrade backup stops the upgrade before any start"
else fail "failed pre-upgrade backup :: rc=$rc :: $(head -c 300 <<< "$out")"; fi
rm -rf "$UP.backups"/flh-*.incomplete

# ---- UWA-001: up builds the image before it backs up or stops anything. ----
# A failed build (a migration is pending on UP here) leaves the old service
# running and the data, its backups and the migration-gate marker as they were.
snapshot() { (cd "$WORK" && find upgrade-data upgrade-data.backups -printf '%p %s %T@ %m\n' 2> /dev/null | LC_ALL=C sort; sha256sum upgrade-data/app.db* 2> /dev/null); }
sleep 1; touch "$WORK/state/running" "$WORK/state/build_fails"; : > "$WORK/shim.log"
before=$(snapshot)
out=$(FLH_DAILY_ENV="$WORK/upgrade.env" bash "$W" up 2>&1); rc=$?
echo "$out" >> "$WORK/outputs.log"
acted=$(grep -E "^docker .* (stop|start|restart|up|rm|kill|down)( |$)" "$WORK/shim.log")
if [ $rc != 0 ] && grep -q "the build failed; nothing was stopped or changed" <<< "$out" && ! grep -q "pending migration" <<< "$out" \
  && [ -f "$WORK/state/running" ] && [ -z "$acted" ] && grep -q "^docker compose --env-file $WORK/upgrade.env build app" "$WORK/shim.log" \
  && [ "$(snapshot)" = "$before" ]; then
  pass "UWA-001: a failed build with a migration pending stops nothing, takes no backup and changes nothing"
else fail "UWA-001: failed build :: rc=$rc :: acted=$acted :: $(head -c 300 <<< "$out")"; fi
rm -f "$WORK/state/build_fails"; sleep 1; : > "$WORK/shim.log"
run "UWA-001: after the build is fixed, the same up upgrades" 0 "ready at" "$WORK/upgrade.env" up
s_build=$(grep -n ' build app' "$WORK/shim.log" | head -1 | cut -d: -f1); s_stop=$(grep -n ' stop' "$WORK/shim.log" | head -1 | cut -d: -f1)
s_up=$(grep -n ' up -d --build' "$WORK/shim.log" | head -1 | cut -d: -f1)
if [ -n "$s_build" ] && [ -n "$s_stop" ] && [ -n "$s_up" ] && [ "$s_build" -lt "$s_stop" ] && [ "$s_stop" -lt "$s_up" ]; then
  pass "UWA-001: the build comes before the pre-upgrade stop and backup, the start after them"
else fail "UWA-001: build order :: $(head -c 400 "$WORK/shim.log")"; fi

# ---- UWA-002: a container a cut-off up left in state "created" is removed first. ----
# While it is there Docker Compose starts nothing (the shim does the same).
rm -f "$WORK/state/running"; touch "$WORK/state/created"; : > "$WORK/shim.log"
run "UWA-002: up with a container left in state created still starts" 0 "ready at" "$WORK/daily.env" up
s_rm=$(grep -n '^docker rm createdid' "$WORK/shim.log" | head -1 | cut -d: -f1); s_up=$(grep -n ' up -d --build' "$WORK/shim.log" | head -1 | cut -d: -f1)
if [ -f "$WORK/state/running" ] && [ ! -e "$WORK/state/created" ] && [ -n "$s_rm" ] && [ -n "$s_up" ] && [ "$s_rm" -lt "$s_up" ] \
  && ! grep -qE "^docker rm .*(fakeid|-f)" "$WORK/shim.log"; then
  pass "UWA-002: only the created container is removed, before the start, and the service runs"
else fail "UWA-002: created container :: $(head -c 400 "$WORK/shim.log")"; fi
rm -f "$WORK/state/running"; touch "$WORK/state/created" "$WORK/state/rm_fails"; : > "$WORK/shim.log"
run "UWA-002: a created container that cannot be removed is reported and nothing is started" 2 "could not remove the app container an interrupted up left in state created" "$WORK/daily.env" up
grep -q " up -d" "$WORK/shim.log" && fail "UWA-002: no start after a failed removal" || pass "UWA-002: no start after a failed removal"
rm -f "$WORK/state/created" "$WORK/state/rm_fails"

# ---- FLHX-OPS-005: up says when the database is newer than the checkout. ----
NEW="$WORK/newer-data"; mkdir -m 700 "$NEW"
good "$WORK/newer.env"; sed -i "s#^FLH_DATA_DIR=.*#FLH_DATA_DIR=$NEW#" "$WORK/newer.env"
sqlite3 "$NEW/app.db" "CREATE TABLE schema_migrations (name TEXT PRIMARY KEY);"
(cd "$REPO/migrations" && ls -1 -- *.sql) | while read -r m; do sqlite3 "$NEW/app.db" "INSERT INTO schema_migrations VALUES ('$m');"; done
newer_up() { # newer_up: runs up on NEW; sets rc, keeps stdout and stderr apart
  sleep 1; touch "$WORK/state/running"; : > "$WORK/shim.log"
  FLH_DAILY_ENV="$WORK/newer.env" bash "$W" up > "$WORK/newer.out" 2> "$WORK/newer.err"; rc=$?
  cat "$WORK/newer.out" "$WORK/newer.err" >> "$WORK/outputs.log"
}
untouched() { # no backup, no stop, and the usual build and start
  [ ! -e "$NEW.backups" ] && ! grep -q " stop" "$WORK/shim.log" && grep -q " up -d --build" "$WORK/shim.log"
}
newer_up
if [ $rc = 0 ] && grep -q "ready at" "$WORK/newer.out" && ! grep -q "does not ship" "$WORK/newer.out" "$WORK/newer.err" && untouched; then
  pass "FLHX-OPS-005: a ledger this checkout ships gets no newer-database note"
else fail "FLHX-OPS-005: known ledger :: rc=$rc :: $(cat "$WORK/newer.err")"; fi
sqlite3 "$NEW/app.db" "INSERT INTO schema_migrations VALUES ('999_flhx_future.sql'), ('998_flhx_future.sql');"
newer_up
note=$(grep "does not ship" "$WORK/newer.err")
if [ "$(grep -c "does not ship" "$WORK/newer.err")" = 1 ] && ! grep -q "does not ship" "$WORK/newer.out" \
  && grep -q "2 migration(s) this checkout does not ship (998_flhx_future.sql 999_flhx_future.sql)" <<< "$note" \
  && grep -q "docs/RELEASE.md.*rollback" <<< "$note"; then
  pass "FLHX-OPS-005: up notes once on stderr the unknown migrations and the rollback section"
else fail "FLHX-OPS-005: newer-database note :: $(cat "$WORK/newer.err")"; fi
if [ $rc = 0 ] && grep -q "ready at" "$WORK/newer.out" && untouched; then
  pass "FLHX-OPS-005: the note changes no exit status, backup or start"
else fail "FLHX-OPS-005: newer database behaviour :: rc=$rc :: $(head -c 400 "$WORK/shim.log")"; fi
sqlite3 "$NEW/app.db" "DELETE FROM schema_migrations WHERE name = '022_vocabulary.sql';"
newer_up
if [ $rc = 0 ] && [ "$(grep -c "does not ship" "$WORK/newer.err")" = 1 ] && grep -q "pending migration(s) to $NEW/app.db when it starts: 022_vocabulary.sql" "$WORK/newer.out" \
  && [ "$(ls -d "$NEW.backups"/flh-*Z | wc -l)" = 1 ] && grep -q " stop" "$WORK/shim.log" && grep -q " up -d --build" "$WORK/shim.log"; then
  pass "FLHX-OPS-005: a newer database with a pending migration gets one note and the same backup"
else fail "FLHX-OPS-005: newer and pending :: rc=$rc :: $(cat "$WORK/newer.err")"; fi

# ---- Secrets ----
if grep -rq -e "$SECRET" -e "$YT_SECRET" -e "$TG_SECRET" -e wrkspc_placeholder "$WORK/outputs.log" "$WORK/shim.log"; then fail "the keys never appear in output"; else pass "the keys and the bot token never appear in output or in docker command lines"; fi

echo "{\"failures\": $failures}"
exit $((failures > 0))
