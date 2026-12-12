#!/usr/bin/env bash
# Opt-in real test of the CodeWorks editor extension (not part of check.sh).
# Starts, all in a scratch folder and all on 127.0.0.1:
#   - a CodeWorks test copy from this worktree's source on port 7851 (own data folder, own tmux socket, a fixed hook key,
#     the editor key it makes itself in its data folder), never the live one on 7600. Its stand-in `claude` runs
#     relay.mjs in the session's tmux pane: editor_state is served only to calls from the session's own processes;
#   - a user-level code-server (release tarball already unpacked: $CODE_SERVER_DIR) on port 18432 with the built .vsix,
#     started as step 1 should start it: a clean environment holding only CODEWORKS_DATA_DIR (where the extension
#     finds the editor key) and CODEWORKS_URL, one window on the project folder, and a short reconnection grace time.
# Then drive.mjs (Playwright) opens a file, selects, sets a breakpoint, runs a Node debug stop, and checks that the
# reports reach the test copy (editor_state's route), and that "Ask Claude about this" lands as a question.
# Everything started is stopped and the scratch folder deleted at the end, also on failure.
#   bash extensions/codeworks-editor/test/real/run.sh
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../../../.." && pwd)"
SCRATCH_BASE="${SCRATCH_BASE:-${TMPDIR:-/tmp}}"   # where the throwaway folder is made
CODE_SERVER_DIR="${CODE_SERVER_DIR:-}"            # required: an unpacked code-server release (has bin/code-server)
CW_PORT=7851
CS_PORT=18432
HOOK_KEY="real-test-hook-key-$$"
ROOT="$(mktemp -d "$SCRATCH_BASE/editor-real.XXXXXX")"
SOCK="cwedtest$$"
CW_PID=""; CS_PID=""; RC=1

cleanup() {
  [ -n "$CS_PID" ] && kill -- -"$CS_PID" 2>/dev/null
  [ -n "$CW_PID" ] && kill -- -"$CW_PID" 2>/dev/null
  # Only this run's own tmux socket, one session at a time (never kill-server, never the codeworks socket).
  case "$SOCK" in cwedtest[0-9]*) for s in $(tmux -L "$SOCK" list-sessions -F '#{session_name}' 2>/dev/null); do tmux -L "$SOCK" kill-session -t "$s" 2>/dev/null; done ;; esac
  sleep 1
  [ -n "$CS_PID" ] && kill -9 -- -"$CS_PID" 2>/dev/null
  [ -n "$CW_PID" ] && kill -9 -- -"$CW_PID" 2>/dev/null
  case "$ROOT" in "$SCRATCH_BASE"/editor-real.*) rm -rf "$ROOT" ;; esac
  exit "$RC"
}
trap cleanup EXIT
trap 'RC=130; exit 130' INT TERM

[ -x "$CODE_SERVER_DIR/bin/code-server" ] || { echo "FAIL setup: set CODE_SERVER_DIR to an unpacked code-server release (got: ${CODE_SERVER_DIR:-nothing})"; exit 1; }
for p in $CW_PORT $CS_PORT; do ss -ltn "sport = :$p" | grep -q LISTEN && { echo "FAIL setup: port $p is in use"; exit 1; }; done

echo "== build the extension"
VSIX="$(cd "$REPO" && bash scripts/build-editor-extension.sh)" || { echo "FAIL setup: build"; exit 1; }
echo "vsix: $VSIX"

# Scratch layout
mkdir -p "$ROOT"/{home,data,projects/demo-app/.vscode,stub,cs/ud/User,cs/ext,cs/home,cw-transcripts}
echo '{"security.workspace.trust.enabled": false, "workbench.startupEditor": "none", "chat.disableAIFeatures": true, "editor.minimap.enabled": false}' > "$ROOT/cs/ud/User/settings.json"
WS="$ROOT/projects/demo-app"
cat > "$WS/app.js" <<'JS'
function add(a, b) {
  const sum = a + b;
  return sum;
}

const total = add(2, 3);
console.log('total', total);
JS
cat > "$WS/.vscode/launch.json" <<'JSON'
{
  "version": "0.2.0",
  "configurations": [
    { "type": "node", "request": "launch", "name": "Run app.js", "program": "${workspaceFolder}/app.js", "skipFiles": ["<node_internals>/**"] }
  ]
}
JSON
# A stand-in for Claude Code: the test copy starts "claude" in its own tmux socket. In that pane it runs relay.mjs (the
# calls drive.mjs makes "as the session"); started any other way it only stays alive.
cat > "$ROOT/stub/claude" <<STUB
#!/bin/sh
if [ -n "\$TMUX" ]; then exec /usr/bin/env node "$HERE/relay.mjs" "$ROOT/relay" "http://127.0.0.1:$CW_PORT"; fi
exec sleep 3000
STUB
chmod +x "$ROOT/stub/claude"
BASE_PATH="/usr/local/bin:/usr/bin:/bin"

echo "== start the CodeWorks test copy on 127.0.0.1:$CW_PORT (tmux socket $SOCK)"
# LANG: tmux clients without a UTF-8 locale print the tabs of CodeWorks' tmux formats as "_", and the test copy would
# then lose track of its session's pane (the live service has a locale).
( cd "$REPO/server" && exec setsid env -i HOME="$ROOT/home" PATH="$ROOT/stub:$BASE_PATH" LANG=C.UTF-8 \
    CODEWORKS_PORT=$CW_PORT CODEWORKS_PREVIEW_PORT=7852 CODEWORKS_TEST_ALLOW_TMP_ROOTS=1 CODEWORKS_DATA_DIR="$ROOT/data" CODEWORKS_TMUX_SOCKET="$SOCK" \
    CODEWORKS_HOOK_TOKEN_OVERRIDE="$HOOK_KEY" \
    CODEWORKS_TRANSCRIPTS_DIR="$ROOT/cw-transcripts" CODEWORKS_TEMP_ROOT="$ROOT/home" LOG_LEVEL=warn \
    "$REPO/node_modules/.bin/tsx" src/index.ts > "$ROOT/codeworks.log" 2>&1 < /dev/null ) &
CW_PID=$!
up=0
for i in $(seq 1 120); do curl -sf "http://127.0.0.1:$CW_PORT/api/health" >/dev/null && { up=1; break; }; kill -0 "$CW_PID" 2>/dev/null || break; sleep 0.5; done
[ $up = 1 ] || { echo "FAIL setup: the test copy did not start"; tail -30 "$ROOT/codeworks.log"; exit 1; }
# The editor key the test copy made in its data folder: the extension reads only that file.
[ -s "$ROOT/data/editor-token" ] || { echo "FAIL setup: the test copy made no editor key"; exit 1; }
EDITOR_KEY="$(cat "$ROOT/data/editor-token")"

echo "== install the .vsix and start code-server on 127.0.0.1:$CS_PORT"
CSENV=(env -i HOME="$ROOT/cs/home" PATH="$BASE_PATH" CODEWORKS_URL="http://127.0.0.1:$CW_PORT" CODEWORKS_DATA_DIR="$ROOT/data")
"${CSENV[@]}" "$CODE_SERVER_DIR/bin/code-server" --user-data-dir "$ROOT/cs/ud" --extensions-dir "$ROOT/cs/ext" --install-extension "$VSIX" > "$ROOT/install.log" 2>&1 \
  || { echo "FAIL setup: install"; cat "$ROOT/install.log"; exit 1; }
grep -i "installed" "$ROOT/install.log" | head -2
( exec setsid "${CSENV[@]}" "$CODE_SERVER_DIR/bin/code-server" --bind-addr 127.0.0.1:$CS_PORT --auth none --reconnection-grace-time 60 \
    --user-data-dir "$ROOT/cs/ud" --extensions-dir "$ROOT/cs/ext" "$WS" > "$ROOT/code-server.log" 2>&1 < /dev/null ) &
CS_PID=$!
up=0
for i in $(seq 1 120); do curl -sf "http://127.0.0.1:$CS_PORT/healthz" >/dev/null && { up=1; break; }; sleep 0.5; done
[ $up = 1 ] || { echo "FAIL setup: code-server did not start"; tail -20 "$ROOT/code-server.log"; exit 1; }

echo "== drive the editor"
cd "$HERE"
ROOT="$ROOT" WS="$WS" CW_URL="http://127.0.0.1:$CW_PORT" CS_URL="http://127.0.0.1:$CS_PORT" EDITOR_KEY="$EDITOR_KEY" HOOK_KEY="$HOOK_KEY" \
  NODE_PATH="$REPO/node_modules" node drive.mjs
RC=$?
if [ $RC != 0 ]; then echo "-- relay.log (tail)"; tail -15 "$ROOT/relay.log" 2>/dev/null; echo "-- the test copy's tmux panes"; tmux -L "$SOCK" list-panes -a -F '#{session_name} pid=#{pane_pid} dead=#{pane_dead} cmd=#{pane_current_command}' 2>&1; echo "-- codeworks.log (tail)"; tail -15 "$ROOT/codeworks.log"; echo "-- code-server.log (tail)"; tail -15 "$ROOT/code-server.log"; fi
exit $RC
