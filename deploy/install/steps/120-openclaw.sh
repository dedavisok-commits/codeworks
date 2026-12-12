# ---- OpenClaw: the public release, nothing configured ----
# Installed for the working user, into its own npm folder (/home/dev/.npm-global, from /home/dev/.npmrc), never system-wide.
# npm's own words are kept, so a release that asks for a newer Node than this server has is said plainly.
begin openclaw
CW_NPM_OUT="$(mktemp)"
if ! retry npm_global_logged "$CW_NPM_OUT" openclaw@latest; then
  # npm names the Node a package asks for on the line after the package's own name (EBADENGINE); OpenClaw's installer says it too.
  CW_OC_WANTS="$(grep -A1 -E "package: 'openclaw@" "$CW_NPM_OUT" | grep -oE "node: '[^']+'" | head -n 1 | sed -E "s/node: '([^']+)'/\1/" || true)"
  if [ -n "$CW_OC_WANTS" ] || grep -qE 'OpenClaw release requires Node' "$CW_NPM_OUT"; then
    rm -f "$CW_NPM_OUT"
    fail "OpenClaw needs a newer Node: this OpenClaw release asks for Node ${CW_OC_WANTS:-newer than this server has}, and this server has Node $(node --version). CodeWorks' install script has to put a newer Node on the server; once it does, press Try again."
  fi
  rm -f "$CW_NPM_OUT"
  fail "OpenClaw did not install: npm failed 5 times. Details are in $CW_LOG on the server."
fi
rm -f "$CW_NPM_OUT"
[ -x /home/dev/.npm-global/bin/openclaw ] || fail "OpenClaw installed, but its command is not in /home/dev/.npm-global/bin."
