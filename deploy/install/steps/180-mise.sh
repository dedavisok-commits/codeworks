# ---- mise: the tool that reads a project's mise.toml and installs the language versions it names ----
# The pinned release from deploy/install/pins/mise.json (the values below are copied from it; a test keeps them equal), its
# checksum checked before anything is unpacked. Only the program goes in, to /usr/local/bin/mise; the tools it installs later
# go into the working user's own home (~/.local/share/mise), so the system Node that CodeWorks runs on is never touched, and
# nothing here activates mise in anyone's shell. CodeWorks never runs mise on a project's file (a mise.toml can carry code).
begin mise
CW_MISE_VERSION="2026.10.19"
CW_MISE_URL="https://github.com/jdx/mise/releases/download/v2026.10.19/mise-v2026.10.19-linux-x64.tar.gz"
CW_MISE_SHA256="b7ad610a39474b36663a6b1134c17086fa77e0f39b7ecce85c684165eed5f086"
# Download, check, unpack and install in a subshell: its temporary folder goes on every way out, and the exit code says which part failed.
cw_mise_unpack() (
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  retry curl --proto '=https' --proto-redir '=https' -fsSL "$CW_MISE_URL" -o "$tmp/mise.tar.gz" || exit 11
  echo "$CW_MISE_SHA256  $tmp/mise.tar.gz" | sha256sum -c - >/dev/null 2>&1 || exit 12
  tar --no-same-owner -xzf "$tmp/mise.tar.gz" -C "$tmp" mise/bin/mise mise/LICENSE || exit 13
  install -m 0755 "$tmp/mise/bin/mise" /usr/local/bin/mise || exit 14
  install -d -m 0755 /usr/local/share/doc/mise || exit 14
  install -m 0644 "$tmp/mise/LICENSE" /usr/local/share/doc/mise/LICENSE || exit 14
)
if [ "$(/usr/local/bin/mise --version 2>/dev/null | cut -d' ' -f1)" = "$CW_MISE_VERSION" ]; then
  echo "mise $CW_MISE_VERSION is in place already."
else
  cw_mise_unpack && CW_MISE_RC=0 || CW_MISE_RC=$?
  case "$CW_MISE_RC" in
    0) ;;
    11) fail "mise could not be downloaded from its release page. Try again in a few minutes." ;;
    12) fail "The mise download did not match its checksum, so it was not installed." ;;
    13) fail "The mise download could not be unpacked, so it was not installed." ;;
    *) fail "mise could not be put in place in /usr/local/bin." ;;
  esac
fi
[ "$(as_dev mise --version 2>/dev/null | cut -d' ' -f1)" = "$CW_MISE_VERSION" ] || fail "mise installed, but the working user cannot run it."
# Paranoid mode for every user on the server, from the system config (a project can't turn it off): every project config file,
# .tool-versions and other tools' version files included, then needs `mise trust` before mise reads it. A drop-in file of its own
# (/etc/mise/conf.d is read like /etc/mise/config.toml), so an existing system config is left as it is. Checked on the pinned
# release: `mise settings get paranoid` says true, and an untrusted .tool-versions stops with "not trusted".
install -d -m 0755 /etc/mise/conf.d || fail "The mise system settings folder could not be made."
printf '# Written by the CodeWorks installer: every project config file needs `mise trust` before mise reads it.\n[settings]\nparanoid = true\n' > /etc/mise/conf.d/codeworks-paranoid.toml || fail "The mise system setting could not be written."
chmod 0644 /etc/mise/conf.d/codeworks-paranoid.toml
[ "$(as_dev env MISE_NO_UPDATE_CHECK=1 mise settings get paranoid 2>/dev/null)" = "true" ] || fail "mise is installed, but its paranoid setting did not take effect."
echo "mise $CW_MISE_VERSION is in place."
