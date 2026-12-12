#!/usr/bin/env bash
# Runs a test command and fails if it started a Claude Code session or left a session or a tmux server behind
# (server tests once started real `claude` sessions on CodeWorks' live tmux socket and never ended them; they piled up
# overnight until the box ran out of memory).
# Usage: scripts/test-session-guard.sh <command> [args...]   (./scripts/check.sh wraps each test suite)
#
# It only looks: CodeWorks' live tmux server (-L codeworks) is read with list-sessions and list-panes, nothing else, and
# nothing found is ended (a leak is for a person to look at). What fails the run:
#  1. A new session on the live socket whose pane carries a test run's marks (CODEWORKS_SESSION_GUARD, a path in the
#     run's temp folder, or a path in any vitest run's cwrun- folder, where the tests' data folder is, in its environment
#     or as its working folder; never its command line). New sessions without those marks are someone's own (the user's,
#     another session's) and are only listed.
#  2. A real Claude Code session (the claude program with --session-id or --resume) started by the run: looked for every
#     2 seconds while the command runs, and once more after. A fake claude a test makes (a script) doesn't count: only
#     the real program (real_claude). This is the last of three layers (the vitest configs put a claude stand-in first
#     on the tests' PATH, and services/tmux.ts underTest stands in for a claude session start), so one that ends within
#     2 seconds may be missed here.
#  3. A tmux server, or a real claude, of the run's still running a few seconds after the command ended.
# Every process the command starts carries CODEWORKS_SESSION_GUARD=<this run's mark>, and a tmux server a test starts
# passes it on to its panes, so they are told from others' by that.
set -uo pipefail
[ $# -gt 0 ] || { echo "usage: $0 <command> [args...]" >&2; exit 2; }

MARK="sg-$$-$(od -An -N6 -tx1 /dev/urandom | tr -d ' \n')"
export CODEWORKS_SESSION_GUARD="$MARK"
# The run's temp folder: test-temp-guard.sh (which wraps this) gives the run a folder of its own; a path in it in a live
# pane is this run's. With no folder of its own (TMPDIR is /tmp or unset) only the mark counts.
RUN_TMP=
case "${TMPDIR:-}" in /tmp/cwcheck-??????) RUN_TMP="$TMPDIR" ;; esac
ME=$$

# CodeWorks' live socket; CODEWORKS_GUARD_LIVE_SOCKET names another only to try this script on a throwaway server.
LIVE_SOCKET="${CODEWORKS_GUARD_LIVE_SOCKET:-codeworks}"
live() { env -u TMUX -u TMUX_TMPDIR tmux -L "$LIVE_SOCKET" "$@" 2>/dev/null; }
# id, name and creation time of each session on the live socket.
live_sessions() { live list-sessions -F '#{session_id} #{session_name} #{session_created}' | LC_ALL=C sort; }

# Whether a process carries this run's marks: in its environment only. Never its command line: a session someone else
# starts while the run goes (a helper whose start prompt quotes a path this step printed, /tmp/cwcheck-.../cwrun-...)
# would be taken for the run's. Every process the run really starts carries the mark variable in its environment.
marked() {
  local p=$1 text
  text="$( { tr '\0' '\n' < "/proc/$p/environ"; } 2>/dev/null )" || return 1
  grep -qxF "CODEWORKS_SESSION_GUARD=$MARK" <<<"$text" && return 0
  [ -n "$RUN_TMP" ] && grep -qF "$RUN_TMP/" <<<"$text" && return 0
  return 1
}
# Whether a pane on the live socket is a test's: this run's marks, or a path in any test run's temp folder (cwrun-, where
# vitest.config.ts puts the data folder a test's session keys and projects live in), which the live CodeWorks never has,
# in its environment or as its working folder (or a working folder in this run's temp folder). A pane's environment
# comes from the live server, not the test, so a test's raw `tmux -L codeworks new-session` shows only by its working
# folder. The command line isn't searched for cwrun- paths: a helper's start prompt may quote a failing test's temp path.
test_pane() {
  local cwd
  marked "$1" && return 0
  tr '\0' '\n' < "/proc/$1/environ" 2>/dev/null | grep -qE '/cwrun-[A-Za-z0-9]{6}(/|$)' && return 0
  cwd="$(readlink "/proc/$1/cwd" 2>/dev/null)" || return 1
  [[ "$cwd/" =~ /cwrun-[A-Za-z0-9]{6}/ ]] && return 0
  [ -n "$RUN_TMP" ] && [[ "$cwd/" == "$RUN_TMP/"* ]] && return 0
  return 1
}
# Whether a process runs the real claude program, not a script named claude: its program file is claude (the npm
# package's claude or claude.exe, or the native installer's .../claude/versions/<n>), or node running the package's cli.js.
real_claude() {
  local exe arg1
  exe="$(readlink "/proc/$1/exe" 2>/dev/null)" || return 1
  exe="${exe% (deleted)}"
  [[ "${exe##*/}" =~ ^claude(\.exe)?$ ]] && return 0
  [[ "$exe" == */claude/versions/* ]] && return 0
  if [[ "${exe##*/}" == node* ]]; then
    arg1="$(tr '\0' '\n' < "/proc/$1/cmdline" 2>/dev/null | sed -n 2p)"
    [[ "$arg1" =~ (^|/)claude-code/cli\.[cm]?js$ || "$arg1" == */@anthropic-ai/claude-code/* ]] && return 0
  fi
  return 1
}
# This run's real Claude Code sessions running now: "<pid> <command line>".
claude_sessions() {
  local p cmd
  for p in $(pgrep -u "$(id -u)" 2>/dev/null); do
    real_claude "$p" || continue
    cmd="$( { tr '\0' ' ' < "/proc/$p/cmdline"; } 2>/dev/null )" || continue
    case " $cmd " in *" --session-id "*|*" --resume "*) ;; *) continue ;; esac
    marked "$p" || continue
    echo "$p ${cmd:0:160}"
  done
}
# This run's tmux processes and real claudes still running after the command ended: "<pid> <program> <command line>".
# (This script runs no tmux or claude of its own by then: its live list-sessions and list-panes calls have ended.)
survivors() {
  local p cmd
  for p in $(pgrep -u "$(id -u)" 2>/dev/null); do
    [ "$p" = "$ME" ] && continue
    marked "$p" || continue
    cmd="$( { tr '\0' ' ' < "/proc/$p/cmdline"; } 2>/dev/null )" || continue
    if real_claude "$p"; then echo "$p claude ${cmd:0:160}"
    elif [[ "$(cat "/proc/$p/comm" 2>/dev/null)" == tmux* ]]; then echo "$p tmux ${cmd:0:160}" # a server calls itself "tmux: server"
    fi
  done
}

BEFORE="$(live_sessions)"
SEEN=
SAMPLES="$(mktemp -d "${TMPDIR:-/tmp}/cwsg-XXXXXX")" || { echo "test-session-guard: could not make a folder for its notes" >&2; exit 1; }
SAMPLER=
cleanup() { [ -n "$SAMPLER" ] && kill "$SAMPLER" 2>/dev/null; rm -rf "$SAMPLES"; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
( while kill -0 "$ME" 2>/dev/null; do claude_sessions >> "$SAMPLES/claude"; sleep 2; done ) &
SAMPLER=$!

"$@"
rc=$?

kill "$SAMPLER" 2>/dev/null; wait "$SAMPLER" 2>/dev/null; SAMPLER=
claude_sessions >> "$SAMPLES/claude"
SEEN="$(sort -u "$SAMPLES/claude" 2>/dev/null)"

fail=0
# 1. New sessions on the live socket.
AFTER="$(live_sessions)"
new="$(LC_ALL=C comm -13 <(echo "$BEFORE") <(echo "$AFTER") | sed '/^$/d')"
gone="$(LC_ALL=C comm -23 <(echo "$BEFORE") <(echo "$AFTER") | sed '/^$/d')"
while read -r id name _; do
  [ -n "$id" ] || continue
  ours=0
  for pane in $(live list-panes -s -t "$id" -F '#{pane_pid}'); do
    test_pane "$pane" && ours=1
    for child in $(pgrep -P "$pane" 2>/dev/null); do test_pane "$child" && ours=1; done
  done
  if [ $ours = 1 ]; then
    echo "test-session-guard: the tests started a session on CodeWorks' live tmux socket: $name ($id). Not ended here: look at it, then end it with kill-session -t '$id'."
    fail=1
  else
    echo "test-session-guard: a new session appeared on CodeWorks' live tmux socket while the tests ran, without the tests' marks (someone's own): $name"
  fi
done <<<"$new"
while read -r id name _; do
  [ -n "$id" ] && echo "test-session-guard: a session on CodeWorks' live tmux socket ended while the tests ran (it may have been ended by its user): $name"
done <<<"$gone"

# 2. Real Claude Code sessions the run started.
if [ -n "$SEEN" ]; then
  echo "test-session-guard: the tests started $(wc -l <<<"$SEEN") real Claude Code session process(es):"
  sed 's/^/  /' <<<"$SEEN" | head -20
  fail=1
fi

# 3. What of the run's is still running (a few seconds' grace for what is ending).
left=
for _ in 1 2 3 4 5 6 7 8 9 10; do
  left="$(survivors)"
  [ -z "$left" ] && break
  sleep 0.5
done
if [ -n "$left" ]; then
  echo "test-session-guard: the tests left $(wc -l <<<"$left") tmux server(s) or Claude Code process(es) running (not ended here):"
  sed 's/^/  /' <<<"$left" | head -20
  fail=1
fi

[ $fail = 0 ] && [ $rc = 0 ] && echo "test-session-guard: no session started or left behind"
[ $rc != 0 ] && exit $rc
exit $fail
