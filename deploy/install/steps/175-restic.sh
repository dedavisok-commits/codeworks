# ---- restic: the program behind Backups (BSD 2-Clause, https://restic.net) ----
# The pinned release (version, address and sha256 below), its checksum checked before it is put in place. Only the program goes in, to /usr/local/bin/restic.
# CodeWorks runs it straight with a time limit and only the environment it needs, never downloads it while it runs, and has no update path for it.
# Once a person has looked at a release (its own SHA256SUMS, checked by hand), its version, address and sha256 are written here and to a pins file in
# deploy/install/pins/. Until then the three values are empty and this step installs nothing: Backups says restic is not installed.
# Only the standalone installer runs this step.
begin restic
CW_RESTIC_VERSION=""
CW_RESTIC_URL=""
CW_RESTIC_SHA256=""
if [ -z "$CW_RESTIC_SHA256" ] || [ -z "$CW_RESTIC_URL" ]; then
  echo "No restic release is pinned in this build, so it was not installed. Backups will say so."
else
  cw_restic_fetch() (
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' EXIT
    retry curl --proto '=https' --proto-redir '=https' --connect-timeout 20 --max-time 300 -fsSL "$CW_RESTIC_URL" -o "$tmp/restic.bz2" || exit 11
    echo "$CW_RESTIC_SHA256  $tmp/restic.bz2" | sha256sum -c - >/dev/null 2>&1 || exit 12
    bunzip2 "$tmp/restic.bz2" || exit 13
    install -m 0755 "$tmp/restic" /usr/local/bin/restic || exit 13
  )
  if [ -x /usr/local/bin/restic ] && /usr/local/bin/restic version 2>/dev/null | grep -q "restic $CW_RESTIC_VERSION "; then
    echo "restic $CW_RESTIC_VERSION is in place already."
  else
    cw_restic_fetch && CW_RESTIC_RC=0 || CW_RESTIC_RC=$?
    case "$CW_RESTIC_RC" in
      0) echo "restic $CW_RESTIC_VERSION is in place." ;;
      11) fail "restic could not be downloaded from its release page. Try again in a few minutes." ;;
      12) fail "The restic download did not match its checksum, so it was not installed." ;;
      *) fail "restic could not be put in place in /usr/local/bin." ;;
    esac
  fi
fi
