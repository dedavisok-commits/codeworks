#!/usr/bin/env bash
# Builds the clean edition's package: one tar.gz holding the built server and interface, Help
# and its pictures, the bridge mod, the package lists, the third-party notices and the install pieces for a clean server. No source comments, no
# docs, no tests, no history, nothing of the owner's: the cleanliness check (in a copy of the source
# without it, the secret-shape check scripts/secret-check.ts) reads every file of the package and, if it finds any
# detail, nothing is written.
#
#   ./scripts/pack-clean.sh [-o <folder>]       writes <folder>/codeworks-clean-<version>.tar.gz and a .sha256 beside it
#                                               (default folder: dist-clean/ in the repo). There is no way to skip the check.
#
# It builds in a temporary staging folder and never touches web/dist or server/dist (the owner's live CodeWorks runs from them).
#
# What the server that installs it runs (the install script's job, from the unpacked top folder `codeworks/`):
#   npm ci --omit=dev --workspace=server --include-workspace-root=false
# That installs only the server's runtime packages (fastify, argon2, better-sqlite3, node-pty, ...); the interface is
# already built, so web's packages are not installed. Then:  node server/dist/index.js
# (argon2, better-sqlite3 and node-pty are native: the box needs build tools (build-essential, python3) only if no ready-made
# build exists for its Node version.)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO="$(pwd -P)"
# It packs the files git tracks here, so this folder must be its own git repository: a copy without one, sitting inside
# another repository, would otherwise read that other repository's lists.
TOP="$(git rev-parse --show-toplevel 2>/dev/null || true)"
if [ "$TOP" != "$REPO" ]; then
  echo "pack-clean: $REPO is not the top of its own git repository (clone it, or run git init and commit, first)." >&2
  exit 2
fi

OUT="$REPO/dist-clean"
while [ $# -gt 0 ]; do
  case "$1" in
    -o) [ $# -ge 2 ] || { echo "pack-clean: -o needs a folder" >&2; exit 2; }; OUT="$(mkdir -p "$2" && cd "$2" && pwd)"; shift 2 ;;
    *) echo "pack-clean: unknown argument: $1 (usage: scripts/pack-clean.sh [-o <folder>])" >&2; exit 2 ;;
  esac
done

STAGE="$(mktemp -d "${TMPDIR:-/tmp}/cw-pack-clean.XXXXXX")"
cleanup() { rm -rf "$STAGE"; }
trap cleanup EXIT
PKG="$STAGE/codeworks"
mkdir -p "$PKG"

# --- version: <package.json version>-<UTC yyyymmddHHMM>-<git short hash>, "-dirty" when the work tree has changes
BASE="$(node -p "require('./package.json').version")"
HASH="$(git rev-parse --short HEAD 2>/dev/null || echo nogit)"
DIRTY=""
# Only what goes into the package counts (a changed plan or note elsewhere in the repo doesn't make a build "dirty",
# which Push update and Rent refuse).
if [ -n "$(git status --porcelain -- server web mods extensions/codeworks-editor deploy/dos deploy/install docs/screenshots package.json package-lock.json templates/android-apps.clean.md scripts/pack-clean.sh scripts/bridge-parts.ts scripts/clean-check.ts scripts/secret-check.ts scripts/notices.ts notices THIRD-PARTY-NOTICES.txt 2>/dev/null)" ]; then DIRTY="-dirty"; fi
VERSION="$BASE-$(date -u +%Y%m%d%H%M)-$HASH$DIRTY"
echo "== packing CodeWorks clean $VERSION"

# --- the interface, built as the clean edition (CW_EDITION=clean drops the home-only parts and Help topics)
echo "== web (clean edition)"
(cd web && CW_EDITION=clean npx vite build --outDir "$PKG/web/dist" --emptyOutDir --logLevel warn)

# --- the server: no comments, no source maps; the home profile is swapped for the clean one so it never ships
echo "== server"
npx tsc -p server/tsconfig.json --outDir "$PKG/server/dist" --removeComments --sourceMap false
printf "export { CLEAN_PROFILE as HOME_PROFILE } from './clean.js';\n" > "$PKG/server/dist/profile/home.js"
# the home profile's own list of off-limits hosts (home.js imported it) never ships either
rm -f "$PKG/server/dist/profile/offLimitsList.js"
# the home-only features (server/src/homeFeatures/) never ship; the server only reads that
# folder in the home edition anyway
rm -rf "$PKG/server/dist/homeFeatures"
# the session guard's home fallback name (used when owner.json can't be read) never ships either
printf "export const FALLBACK_OWNER = 'the owner';\n" > "$PKG/server/dist/guard/homeFallback.mjs"
# the speech helper the server starts (server/src/services/speech.ts)
if [ -d server/speech ]; then mkdir -p "$PKG/server/speech" && cp server/speech/* "$PKG/server/speech/"; fi

# --- the bridge mod: its hooks without comments (TypeScript's printer keeps them TypeScript); no tests, no README
echo "== bridge mod"
MOD="$PKG/mods/codeworks-bridge"
mkdir -p "$MOD"
# Only the files git tracks: Claude Code writes generated files into the mod's folder (.claude-plugin/types: the tool
# descriptions of the sessions on this box), and those never ship.
(cd mods/codeworks-bridge && git ls-files -z -- . ':!:test' ':!:README.md' | tar --null -T - -cf -) | tar -C "$MOD" -xf -
# the rest is scripts/bridge-parts.ts packBridge (server/test/bridgeParts.test.ts runs it on a copy): the home edition's
# own bridge parts emptied out, comments taken from every code file under hooks/ (subfolders too), the home fallbacks
# made neutral, and the manifest's author made CodeWorks
npx tsx scripts/bridge-parts.ts pack "$MOD"

# --- the skills pack: the second plugin the skills-pack feature adds to project sessions (plain Markdown, typed
#     /cw:<skill>); the files git tracks, as they are (no code, so nothing to strip)
echo "== skills pack"
SKILLS="$PKG/mods/codeworks-skills"
mkdir -p "$SKILLS"
(cd mods/codeworks-skills && git ls-files -z -- . | tar --null -T - -cf -) | tar -C "$SKILLS" -xf -

# --- the Learning dial's plugin: the Coach output style, plain Markdown the learning-dial feature adds to project
#     sessions; the files git tracks, as they are (its refusals are the bridge mod's part, packed above)
echo "== learning dial"
LEARN="$PKG/mods/codeworks-learning"
mkdir -p "$LEARN"
(cd mods/codeworks-learning && git ls-files -z -- . | tar --null -T - -cf -) | tar -C "$LEARN" -xf -

# --- the CodeWorks Guide skill: the clean edition's Help as a plugin, /cw-guide:ask <question>. Made here from the
#     Help topics, never tracked; it refuses while the Help check fails (a guide built over out-of-date Help would repeat it)
echo "== guide skill"
npx tsx scripts/guide-skill.ts --out "$PKG/mods/codeworks-guide"

# --- the editor extension (extensions/codeworks-editor), built: its .vsix, which step 1 installs on the client server
#     with  code-server --install-extension codeworks/extensions/codeworks-editor/build/codeworks-editor-<version>.vsix
#     (README.md beside it says how code-server must be started for it). Its code is checked unpacked, below: the
#     cleanliness check can't see inside the .vsix's compressed files.
echo "== editor extension (.vsix)"
EXT="$PKG/extensions/codeworks-editor"
mkdir -p "$EXT/build"
VSIX="$(bash scripts/build-editor-extension.sh)"
# The installer finds it by the version in the pinned list: built and pinned must be the same, or it is silently skipped.
PINNED="$(node -p "require('./deploy/install/pins/code-server.json').extensions.find((e) => e.id === 'codeworks.codeworks-editor').version")"
case "$(basename "$VSIX")" in
  "codeworks-editor-$PINNED.vsix") ;;
  *) echo "pack-clean: the editor extension built is $(basename "$VSIX"), and the pinned list says $PINNED: make them the same (deploy/install/pins/code-server.json)." >&2; exit 1 ;;
esac
cp "$VSIX" "$EXT/build/$(basename "$VSIX")"
for f in README.md LICENSE; do cp "extensions/codeworks-editor/$f" "$EXT/$f"; done
VSIX_CHECK="$(mktemp -d "${TMPDIR:-/tmp}/cw-pack-vsix.XXXXXX")"
cleanup() { rm -rf "$STAGE" "$VSIX_CHECK"; }
unzip -q "$EXT/build/$(basename "$VSIX")" -d "$VSIX_CHECK/vsix"

# --- the package lists: what `npm ci` needs, and nothing else
echo "== package files"
mkdir -p "$PKG/server" "$PKG/web"
node -e "
const p = require('./package.json');
const keep = { name: p.name, version: p.version, private: p.private, type: p.type, workspaces: p.workspaces };
if (p.overrides) keep.overrides = p.overrides;
require('fs').writeFileSync(process.argv[1], JSON.stringify(keep, null, 2) + '\n');
" "$PKG/package.json"
cp package-lock.json "$PKG/package-lock.json"
cp server/package.json "$PKG/server/package.json"
cp web/package.json "$PKG/web/package.json"

# --- install pieces for a clean server (written by the install script work; this server's own deploy/apache and
#     deploy/systemd are not for it)
if [ -d deploy/dos ]; then mkdir -p "$PKG/deploy" && cp -r deploy/dos "$PKG/deploy/dos"; fi
# install-steps: begin (server/test/installSteps.test.ts runs this block on its own, under set -euo pipefail)
# the install steps, helpers and pinned downloads the install script and the standalone installer read (deploy/install/);
# a step marked edition=home is the home edition's own rented-server step and never ships
if [ -d deploy/install ]; then
  mkdir -p "$PKG/deploy" && cp -r deploy/install "$PKG/deploy/install"
  for s in "$PKG"/deploy/install/steps/*.step; do
    if grep -q '^edition=home' "$s"; then rm -f "$s" "${s%.step}.sh"; fi
  done
  # A server rented before the pins moved still has a codeworks-dos-install that looks for the list in deploy/dos/ when a
  # package is pushed to it, so the package carries a copy there too. Remove this line once no such server is left (every
  # server has had one push update of this version or a later one).
  mkdir -p "$PKG/deploy/dos" && cp deploy/install/pins/code-server.json "$PKG/deploy/dos/code-server-pins.json"
fi
# install-steps: end
# The clean edition's Android instructions (New project › Android app; server/src/services/androidProject.ts TEMPLATE_FILE
# reads <package>/templates/android-apps.clean.md there). Only that one: templates/android-apps.md is the home edition's.
mkdir -p "$PKG/templates" && cp templates/android-apps.clean.md "$PKG/templates/android-apps.clean.md"
# The standalone installer (scripts/make-installer.ts), made from the package's own copy of the steps, at its top: a person
# unpacks the package and runs  sudo bash codeworks/codeworks-install --door ... --package <this package's file>
if [ -d "$PKG/deploy/install" ]; then npx tsx scripts/make-installer.ts --install-dir "$PKG/deploy/install" --out "$PKG/codeworks-install"; fi

# --- the third-party notices (scripts/notices.ts): every open-source part the package ships, with its copyright lines and
#     licence texts, at the package's top (the server also serves it at /third-party-notices.txt). Refused when out of
#     date or when a part's licence is unknown or unreviewed, so a package never ships without its notices.
echo "== third-party notices"
if ! npx tsx scripts/notices.ts --check; then
  echo "pack-clean: the third-party notices are out of date or a licence needs a review (npm run notices), so nothing was written." >&2
  exit 1
fi
cp THIRD-PARTY-NOTICES.txt "$PKG/THIRD-PARTY-NOTICES.txt"

echo "$VERSION" > "$PKG/VERSION"

# --- the cleanliness check, on exactly what would ship (and on the .vsix's files, unpacked). A copy of the source without
#     the full check (the clean source leaves the full cleanliness check out: it reads private lists that stay on the box that
#     made the source) checks the package for secret-shaped text only (scripts/secret-check.ts, the full check's patterns).
echo "== cleanliness check"
# Only a positive sign of the clean source (its home profile is the clean one) drops to the
# secret-shape check: in the repo a missing the full cleanliness check fails here, it never quietly downgrades what ships.
if ! grep -q 'CLEAN_PROFILE as HOME_PROFILE' server/src/profile/home.ts 2>/dev/null; then CHECK=(npx tsx scripts/clean-check.ts --package)
else
  echo "pack-clean: the full cleanliness check (scripts/clean-check.ts) is not in this copy of the source, so the package is checked for secret-shaped text only."
  CHECK=(npx tsx scripts/secret-check.ts --package)
fi
if ! "${CHECK[@]}" "$STAGE"; then
  echo "pack-clean: the package has details that must not ship, so nothing was written." >&2
  exit 1
fi
if ! "${CHECK[@]}" "$VSIX_CHECK"; then
  echo "pack-clean: the editor extension's .vsix has details that must not ship, so nothing was written." >&2
  exit 1
fi

# --- the file
mkdir -p "$OUT"
NAME="codeworks-clean-$VERSION.tar.gz"
MTIME="$(git log -1 --format=%ct 2>/dev/null || date +%s)"
tar -C "$STAGE" --sort=name --owner=0 --group=0 --numeric-owner --mtime="@$MTIME" -czf "$OUT/$NAME" codeworks
(cd "$OUT" && sha256sum "$NAME" > "$NAME.sha256")
echo "== done: $(du -h "$OUT/$NAME" | cut -f1)"
echo "$OUT/$NAME"
