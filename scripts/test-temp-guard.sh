#!/usr/bin/env bash
# Runs a test command and fails if it leaves temp files behind (tests once left tens of thousands of folders in /tmp; when
# a small memory-backed /tmp fills, every session loses its command output). Usage: scripts/test-temp-guard.sh <command> [args...]   (./scripts/check.sh wraps each test suite)
#
# Two checks, both after the command ends:
#  1. The command runs with TMPDIR set to a new folder of its own (/tmp/cwcheck-...), so everything it makes through the
#     temp directory lands there. Only this run writes there, so anything left in it is this run's leak: it fails.
#  2. Something written straight to /tmp (a hard-coded path) can't be redirected, so the names in /tmp are compared
#     before and after: a new one that looks like CodeWorks' tests made it (OURS below) fails, and so does a lock file
#     the tests' invisible screen (Xvfb, server/src/services/xvfb.ts) left. Other projects write to /tmp at the same
#     time, so only CodeWorks' test names count; if another CodeWorks test run (another working copy) was going at the
#     same time, a new name could be its, so then it is only reported, not failed.
# The cwcheck- folder is removed at the end either way, also when the run is stopped (Ctrl-C, a timeout).
set -uo pipefail
[ $# -gt 0 ] || { echo "usage: $0 <command> [args...]" >&2; exit 2; }

# The temp names CodeWorks' tests use (their mkdtemp prefixes; new ones should begin with cw).
OURS='^(cw|bypass-(keep|root)-|(proj|outside|outside-r|written|work|routes|pkgsrc|hist|evil|elsewhere|brief|bare)-[A-Za-z0-9]{6}$)'
# Not counted: other CodeWorks test runs' own folders (check 1 of the run that made them covers them), and names the
# live CodeWorks service and the clean-package scripts make in /tmp while they work (each removes its own).
NOT_OURS='^(cwcheck-|cwrun-|cwhist-|cw-scrcpy-|cw-android-[A-Za-z0-9]{6}$|cw-clean-check-|cw-pack-clean\.)'
# The invisible screen's lock files (displays 90 to 120).
XLOCK='^\.X(9[0-9]|1[01][0-9]|120)-lock$'

names() { find /tmp -mindepth 1 -maxdepth 1 -user "$(id -u)" -printf '%f\n' 2>/dev/null | LC_ALL=C sort; }

# A guard that was killed outright (kill -9) can't remove its folder: the next guard does, once its owner is gone and an
# hour has passed. Only this user's cwcheck- folders that hold an owner-pid file are looked at.
for old in /tmp/cwcheck-??????; do
  [ -O "$old" ] && [ -f "$old/.owner-pid" ] && [ -n "$(find "$old/.owner-pid" -mmin +60 2>/dev/null)" ] || continue
  pid="$(tr -dc '0-9' < "$old/.owner-pid" 2>/dev/null)"
  [ -n "$pid" ] && { tr '\0' ' ' < "/proc/$pid/cmdline"; } 2>/dev/null | grep -q test-temp-guard && continue
  rm -rf "$old"
done

GUARD="$(mktemp -d /tmp/cwcheck-XXXXXX)" || { echo "test-temp-guard: could not make a folder in /tmp" >&2; exit 1; }
echo $$ > "$GUARD/.owner-pid"
SAMPLER=
cleanup() { [ -n "$SAMPLER" ] && kill "$SAMPLER" 2>/dev/null; rm -rf "$GUARD"; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
BEFORE="$GUARD/.before"
OTHERS="$GUARD/.others"
names > "$BEFORE"
: > "$OTHERS"

# Another vitest or Playwright test run of this user's that isn't ours means check 2 can't tell whose new names are whose.
# Ours carry CODEWORKS_TEMP_GUARD (every process this script starts inherits it). Looked at every 2 seconds, and the
# looking stops by itself if this script is gone.
export CODEWORKS_TEMP_GUARD="$GUARD"
RUNNERS='node_modules/(\.bin/)?vitest|node_modules/vitest/|playwright(\.js)? test'
ours() { { tr '\0' '\n' < "/proc/$1/environ"; } 2>/dev/null | grep -qxF "CODEWORKS_TEMP_GUARD=$GUARD"; }
others() {
  local p env cmd
  for p in $(pgrep -u "$(id -u)" -f "$RUNNERS" 2>/dev/null); do
    # A process that has just ended (or is ending) can't be read: skip it.
    env="$( { tr '\0' '\n' < "/proc/$p/environ"; } 2>/dev/null )" && [ -n "$env" ] || continue
    grep -qxF "CODEWORKS_TEMP_GUARD=$GUARD" <<<"$env" && continue
    cmd="$( { tr '\0' ' ' < "/proc/$p/cmdline"; } 2>/dev/null )" || continue
    echo "$p ${cmd:0:120}"
  done
}
ME=$$
( while kill -0 "$ME" 2>/dev/null; do others >> "$OTHERS"; sleep 2; done ) &
SAMPLER=$!

TMPDIR="$GUARD" "$@"
rc=$?

kill "$SAMPLER" 2>/dev/null; wait "$SAMPLER" 2>/dev/null; SAMPLER=
others >> "$OTHERS"

fail=0
# claude-<uid> is Claude Code's own temp folder (the mod's tests run `claude plugin test`); outside the guard it is the
# /tmp/claude-<uid> every session already has, not a test's leftover. It goes with the guard's folder.
left="$(find "$GUARD" -mindepth 1 -maxdepth 1 ! -name .before ! -name .others ! -name .owner-pid ! -name "claude-$(id -u)" -printf '%f\n' | LC_ALL=C sort)"
if [ -n "$left" ]; then
  echo "test-temp-guard: the tests left $(wc -l <<<"$left") thing(s) in their temp folder:"
  sed 's/^/  /' <<<"$left" | head -40
  fail=1
fi

added="$(names | LC_ALL=C comm -13 "$BEFORE" -)"
new="$(grep -E "$OURS" <<<"$added" | grep -vE "$NOT_OURS" || true)"
# A new screen lock is the tests' when its screen is still one of this run's processes, or is gone (a stale lock).
while read -r lock; do
  [ -n "$lock" ] || continue
  pid="$( { tr -dc '0-9' < "/tmp/$lock"; } 2>/dev/null )"
  if [ -z "$pid" ] || [ ! -e "/proc/$pid" ] || ours "$pid"; then new="${new:+$new$'\n'}$lock"; fi
done < <(grep -E "$XLOCK" <<<"$added" || true)
if [ -n "$new" ]; then
  if [ -s "$OTHERS" ]; then
    echo "test-temp-guard: new CodeWorks-looking names in /tmp, but another test run was going at the same time, so"
    echo "  they may be its (run again when it's done to be sure):"
    sed 's/^/  /' <<<"$new" | head -40
  else
    echo "test-temp-guard: the tests left $(wc -l <<<"$new") new thing(s) straight in /tmp:"
    sed 's/^/  /' <<<"$new" | head -40
    fail=1
  fi
fi

[ $fail = 0 ] && [ $rc = 0 ] && echo "test-temp-guard: nothing left behind"
[ $rc != 0 ] && exit $rc
exit $fail
