#!/usr/bin/env bash
# CI gate: lint, typecheck, unit tests for server and web, and the help check. Exit non-zero on any failure.
# Tests run with NODE_ENV=test: this box's shell has NODE_ENV=production, which silently skips the React render tests.
set -uo pipefail
cd "$(dirname "$0")/.."
fail=0
step() { echo; echo "== $1"; shift; if "$@"; then echo "-- ok"; else echo "-- FAILED"; fail=1; fi; }
# What lint reads: one path per line, so a lane adding its own script adds one line.
LINT_PATHS=(
  server/src
  server/test
  web/src
  scripts/help-check.ts
  scripts/helper-usage.ts
  scripts/clean-check.ts
  scripts/clean-tree.ts
  scripts/clean-source.ts
  scripts/secret-check.ts
  scripts/guide-skill.ts
  scripts/notices.ts
  scripts/land-kit.ts
  scripts/sync-guard-kit.ts
  scripts/bridge-parts.ts
  extensions/codeworks-editor/src
  extensions/codeworks-editor/test
)
[ -d mods/codeworks-bridge ] && LINT_PATHS+=(mods)
# Is this the clean source made from the repo (its home profile is the clean one)? Only a
# positive sign counts: in the repo a missing script or check fails loudly, never skips.
SOURCE_COPY=0
grep -q 'CLEAN_PROFILE as HOME_PROFILE' server/src/profile/home.ts 2>/dev/null && SOURCE_COPY=1
# The clean source leaves some of these out (the clean-source machinery): lint what is here.
if [ "$SOURCE_COPY" = 1 ]; then
  HERE_PATHS=()
  for p in "${LINT_PATHS[@]}"; do [ -e "$p" ] && HERE_PATHS+=("$p"); done
  LINT_PATHS=("${HERE_PATHS[@]}")
fi
step "lint" npx eslint "${LINT_PATHS[@]}" --max-warnings=50
step "typecheck server" npx tsc -p server/tsconfig.json --noEmit
step "typecheck web" bash -c 'cd web && npx tsc -p tsconfig.json'
step "typecheck e2e" npx tsc -p e2e/tsconfig.json
# Each suite runs inside scripts/test-temp-guard.sh, which fails it if it leaves anything in /tmp.
# Each also runs inside scripts/test-session-guard.sh, which fails it if it started a Claude Code session or left a session
# or tmux server behind (tests once left real sessions piling up on CodeWorks' live tmux socket).
step "unit tests server" scripts/test-temp-guard.sh scripts/test-session-guard.sh bash -c 'cd server && NODE_ENV=test npx vitest run'
# A11Y_BASELINE (web/src/test/a11y) writes the accessibility baseline: never let a stray one in the environment rewrite it here.
step "unit tests web" scripts/test-temp-guard.sh scripts/test-session-guard.sh bash -c 'cd web && unset A11Y_BASELINE && NODE_ENV=test npx vitest run'
if [ -d mods/codeworks-bridge ] && [ -f mods/codeworks-bridge/package.json ]; then
  step "unit tests mod" scripts/test-temp-guard.sh scripts/test-session-guard.sh bash -c 'cd mods/codeworks-bridge && npm test --silent'
fi
# The editor extension (extensions/codeworks-editor, its own packages): typecheck and unit tests. Its build tools are
# installed on first use (dev packages included: NODE_ENV=production would drop them).
step "typecheck editor extension" bash -c 'cd extensions/codeworks-editor && { [ -d node_modules ] || NODE_ENV=development npm ci --include=dev --no-audit --no-fund --silent; } && npm run typecheck --silent'
step "unit tests editor extension" scripts/test-temp-guard.sh scripts/test-session-guard.sh bash -c 'cd extensions/codeworks-editor && NODE_ENV=test npx vitest run'
# Help keeps up with the code: every window, page and feature has its topic, every code file of the app
# (web/src, server/src and the bridge mod; WATCHED in web/src/help/manifest.ts) is in one or in NOT_IN_HELP, and a topic
# whose code changed since it was last checked fails until it is updated and stamped again (npm run help:stamp -- <id>).
step "help check (coverage and freshness)" npx tsx scripts/help-check.ts
# The clean edition keeps nothing of the owner's in what ships: the shipped sources, read the way
# they are packed (comments dropped, home profile and tests left out), against the private word list on this box.
# The clean source leaves the clean check out (it reads the private lists, which stay on the box that makes it): there, both clean
# check steps are skipped with a note, and scripts/pack-clean.sh checks the package for secret-shaped text instead.
if [ "$SOURCE_COPY" = 0 ]; then
  step "clean check (fast)" npx tsx scripts/clean-check.ts --fast
else
  echo; echo "== clean check (fast)"; echo "-- skipped: the clean check (scripts/clean-check.ts) is not in this copy of the source; it belongs to the repo the source was made from"
fi
# The clean source as a ratchet (the clean-source script makes it): every file it carries, comments, tests and docs included,
# against the same list. Today's hits are saved in scripts/clean-baseline.json, which may only shrink; any new hit fails.
# The clean source itself never carries that list, so there (no list, and none committed) the step is skipped with a note.
if [ -f scripts/clean-baseline.json ] || git cat-file -e HEAD:scripts/clean-baseline.json 2>/dev/null; then
  step "clean check (strict, ratchet)" npx tsx scripts/clean-check.ts --strict
else
  echo; echo "== clean check (strict, ratchet)"; echo "-- skipped: no saved list here (scripts/clean-baseline.json); the ratchet belongs to the repo the clean source was made from"
fi
# The CodeWorks Guide skill made in memory from Help: every clean topic has its file, no picture or Help link is left, the
# description is short, and the server's own check of the plugin accepts it. (Help's freshness is the step above.)
step "guide skill (made from Help)" npx tsx scripts/guide-skill.ts --check
# Third-party notices (scripts/notices.ts): THIRD-PARTY-NOTICES.txt and Help's notices topic match what ships (every runtime
# package of the server and the interface, and notices/extra), and no part has an unknown, copyleft or unreviewed licence.
step "third-party notices" npx tsx scripts/notices.ts --check
echo
[ $fail = 0 ] && echo "CHECK PASSED" || echo "CHECK FAILED"
exit $fail
