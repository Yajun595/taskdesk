#!/usr/bin/env bash
# One load-test run (sim.ts + clients.mjs) on a copy of generated data; stops both by PID at the end.
# Usage: scripts/load/run.sh <genDir> <port> <working> <windows> <phones> <seconds> [label]
set -euo pipefail
GEN=$1 PORT=$2 WORKING=$3 WINDOWS=$4 PHONES=$5 SECS=$6 LABEL=${7:-run}
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
DATA=/tmp/td-load-$LABEL-$PORT
HOMEDIR=/tmp/td-load-home-$PORT
rm -rf "$DATA" "$HOMEDIR"
cp -a "$GEN" "$DATA"
mkdir -p "$HOMEDIR"
env -i PATH="$PATH" HOME="$HOMEDIR" TASKDESK_MODE=${MODE:-server} TASKDESK_DATA="$DATA" TASKDESK_PORT="$PORT" \
  TASKDESK_RETRO=off TASKDESK_PRICES=off TASKDESK_OPEN_MODELS=off TASKDESK_VERSION_CHECK=off TASKDESK_BROWSER=${BROWSER:-off} \
  TASKDESK_WHATSAPP=off TASKDESK_INBOX_SYNC=off TASKDESK_RELOGIN=off TASKDESK_MEMORY_IMPORT=off TASKDESK_ISSUE_TIDY=off \
  TASKDESK_LOAD_HISTORY=off TASKDESK_CARE_REPAIR=off TASKDESK_REPORT_URL=off TASKDESK_TELEGRAM=off TASKDESK_SLACK=off \
  TASKDESK_DISCORD=off TASKDESK_LARK=off TASKDESK_EMAIL=off TASKDESK_MAC_CHANNEL=off TASKDESK_MOBILE_HOST=none TASKDESK_MOBILE_PORT=$((PORT + 1000)) \
  TASKDESK_MESH_CONTROL=https://mesh.example.invalid TASKDESK_MESH_NAME=load \
  ANTHROPIC_BASE_URL=http://127.0.0.1:9 ANTHROPIC_API_KEY=load-test-no-key \
  LOAD_WORKING="$WORKING" LOAD_EVERY=10000 ${EXTRA_ENV:-} \
  node ${NODE_FLAGS:-} "$ROOT/scripts/load/sim.ts" >"$DATA.sim.log" 2>&1 &
SIM=$!
for _ in $(seq 60); do curl -s -o /dev/null "http://127.0.0.1:$PORT/" && break; sleep 0.5; done
PHONE_TOKEN="$(cat "$DATA/mobile-token")" node "$ROOT/scripts/load/clients.mjs" "$PORT" "$WINDOWS" "$PHONES" 10000 >"$DATA.clients.log" 2>&1 &
CL=$!
echo "sim pid $SIM clients pid $CL"
sleep "$SECS"
kill "$CL" "$SIM" 2>/dev/null || true
wait "$SIM" "$CL" 2>/dev/null || true
grep '^LOAD' "$DATA.sim.log" | tail -n +2 | sed 's/^LOAD //'
grep '^CLIENTS' "$DATA.clients.log" | tail -n +2 | sed 's/^CLIENTS //'
