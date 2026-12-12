# ---- gh: GitHub's command line, which the Pull request strip reads a branch's pull request and checks with ----
# From the server's own package list (Ubuntu's `gh` package), so nothing is downloaded from anywhere else. Only the program is put
# in place. It is NOT signed in: the person signs in themselves, in a terminal (gh auth login), ideally with a token limited to the
# repositories they choose. Every session on this server runs as the same user, so once gh is signed in any session can use it.
begin gh
if command -v gh >/dev/null 2>&1; then
  echo "gh is in place already."
else
  apt_update
  apt_get install gh || fail "gh could not be installed from the package list. The Pull request strip then shows 'gh is not installed'."
fi
command -v gh >/dev/null 2>&1 || fail "gh was installed, but the working user cannot find it."
echo "gh is in place (not signed in: run gh auth login in a terminal to sign in)."
