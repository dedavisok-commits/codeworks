#!/usr/bin/env bash
# Install the Android drop folder scripts (cw-android-build, cw-android-publish) into the shared Android area,
# ~/android/bin (CW_ANDROID_BIN overrides), mode 0755, and make the drop folder ~/android/apps
# (CW_ANDROID_APPS overrides). Idempotent: an unchanged script is left alone; a changed one is replaced in one rename,
# so a build that is running the old copy is not disturbed.
set -euo pipefail

src=$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd -P)
bin=${CW_ANDROID_BIN:-/data/android/bin}
apps=${CW_ANDROID_APPS:-/data/android/apps}

for d in "$bin" "$apps"; do
  if [[ -L $d ]]; then echo "install.sh: $d is a symbolic link; refusing" >&2; exit 1; fi
  mkdir -p -m 0755 "$d"
done

for name in cw-android-build cw-android-publish; do
  dest="$bin/$name"
  if [[ -L $dest ]]; then echo "install.sh: $dest is a symbolic link; refusing" >&2; exit 1; fi
  if [[ -f $dest ]] && cmp -s "$src/$name" "$dest" && [[ $(stat -c %a "$dest") == 755 ]]; then
    echo "unchanged  $dest"
    continue
  fi
  tmp=$(mktemp "$bin/.$name.XXXXXX")
  trap 'rm -f "$tmp"' EXIT
  cp "$src/$name" "$tmp"
  chmod 0755 "$tmp"
  mv -f "$tmp" "$dest"
  trap - EXIT
  echo "installed  $dest"
done
