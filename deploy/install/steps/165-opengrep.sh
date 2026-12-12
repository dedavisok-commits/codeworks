# ---- Opengrep: the program behind the Error inbox's Code check (LGPL-2.1, a Semgrep fork) ----
# The pinned release (version, address and sha256 below), its checksum checked before it is put in place. Only the program goes in, to /usr/local/bin/opengrep. CodeWorks runs it only
# through its sandboxed command runner (no network), never downloads it while it runs, and has no update path for it.
# Once a person has looked at a release, its version, address and sha256 are also written to a pins file in deploy/install/pins/ (the pin
# reader needs a whole entry, so none is added while the values are empty) and a test then keeps the two equal.
# Until then the three values are empty and this step installs nothing: the Code check says Opengrep is not installed.
# Only the standalone installer runs this step.
begin opengrep
CW_OPENGREP_VERSION=""
CW_OPENGREP_URL=""
CW_OPENGREP_SHA256=""
if [ -z "$CW_OPENGREP_SHA256" ] || [ -z "$CW_OPENGREP_URL" ]; then
  echo "No Opengrep release is pinned in this build, so it was not installed. The Code check will say so."
else
  cw_opengrep_fetch() (
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' EXIT
    retry curl --proto '=https' --proto-redir '=https' --connect-timeout 20 --max-time 300 -fsSL "$CW_OPENGREP_URL" -o "$tmp/opengrep" || exit 11
    echo "$CW_OPENGREP_SHA256  $tmp/opengrep" | sha256sum -c - >/dev/null 2>&1 || exit 12
    install -m 0755 "$tmp/opengrep" /usr/local/bin/opengrep || exit 13
  )
  if [ -x /usr/local/bin/opengrep ] && echo "$CW_OPENGREP_SHA256  /usr/local/bin/opengrep" | sha256sum -c - >/dev/null 2>&1; then
    echo "Opengrep $CW_OPENGREP_VERSION is in place already."
  else
    cw_opengrep_fetch && CW_OPENGREP_RC=0 || CW_OPENGREP_RC=$?
    case "$CW_OPENGREP_RC" in
      0) echo "Opengrep $CW_OPENGREP_VERSION is in place." ;;
      11) fail "Opengrep could not be downloaded from its release page. Try again in a few minutes." ;;
      12) fail "The Opengrep download did not match its checksum, so it was not installed." ;;
      *) fail "Opengrep could not be put in place in /usr/local/bin." ;;
    esac
  fi
fi
