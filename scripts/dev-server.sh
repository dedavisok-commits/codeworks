#!/usr/bin/env bash
# Restart the dev server (tsx) in the background, tracked by a pid file. Usage: scripts/dev-server.sh [stop]
set -u
PIDF="${TMPDIR:-/tmp}/codeworks-dev.pid"
LOG="${CW_DEV_LOG:-${TMPDIR:-/tmp}/codeworks-dev.log}"
if [ -f "$PIDF" ]; then kill -- -"$(cat "$PIDF")" 2>/dev/null; rm -f "$PIDF"; sleep 1; fi
[ "${1:-}" = stop ] && exit 0
cd "$(dirname "$0")/../server"
setsid npx tsx src/index.ts > "$LOG" 2>&1 < /dev/null &
echo $! > "$PIDF"
for i in $(seq 1 40); do curl -sf http://127.0.0.1:7600/api/health >/dev/null && { echo "dev server up (pid $(cat "$PIDF"), log $LOG)"; exit 0; }; sleep 0.25; done
echo "dev server failed to start; see $LOG"; tail -20 "$LOG"; exit 1
