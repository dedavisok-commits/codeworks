#!/usr/bin/env bash
# Builds the CodeWorks editor extension's .vsix: from the repo's top folder,
#   scripts/build-editor-extension.sh
# installs the extension's own build tools when they are missing (npm ci, dev packages included: this box's shell has
# NODE_ENV=production, which would drop them), builds it and packages it with vsce (package only, never publish), then
# prints the .vsix's path. Nothing here reaches the network except npm ci's first install.
set -euo pipefail
cd "$(dirname "$0")/../extensions/codeworks-editor"
if [ ! -d node_modules ]; then
  NODE_ENV=development npm ci --include=dev --no-audit --no-fund >&2
fi
npm run package --silent >&2
VERSION="$(node -p "require('./package.json').version")"
VSIX="$PWD/build/codeworks-editor-$VERSION.vsix"
[ -f "$VSIX" ] || { echo "build-editor-extension: $VSIX was not made" >&2; exit 1; }
echo "$VSIX"
