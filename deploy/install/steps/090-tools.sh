# ---- Node {{NODE_MAJOR}} (the long-term-support line), tmux, git and the build tools ----
# Node comes from NodeSource's node_{{NODE_MAJOR}}.x archive, held to that one major version. A server that has an older Node
# (an earlier copy of this script put Node 22 on it) is moved up in place: the archive line below replaces the old one and
# the install upgrades the package. OpenClaw needs at least {{NODE_MIN}}, so anything older stops here with that said.
begin tools
printf 'Package: nodejs\nPin: origin deb.nodesource.com\nPin-Priority: 1001\n' > /etc/apt/preferences.d/nodesource
add_key https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key /usr/share/keyrings/nodesource.gpg
echo "deb [signed-by=/usr/share/keyrings/nodesource.gpg] https://deb.nodesource.com/node_{{NODE_MAJOR}}.x nodistro main" > /etc/apt/sources.list.d/nodesource.list
apt_update
apt_get install nodejs tmux git build-essential python3
CW_NODE_V="$(node --version 2>/dev/null || echo none)"
case "$CW_NODE_V" in
  v{{NODE_MAJOR}}.*) ;;
  *) fail "Node {{NODE_MAJOR}} did not install (this server has Node $CW_NODE_V)." ;;
esac
IFS=. read -r _ CW_NODE_MINOR CW_NODE_PATCH <<< "${CW_NODE_V#v}"
if ! [[ "$CW_NODE_MINOR" =~ ^[0-9]+$ && "$CW_NODE_PATCH" =~ ^[0-9]+$ ]] || (( CW_NODE_MINOR < {{NODE_MIN_MINOR}} || (CW_NODE_MINOR == {{NODE_MIN_MINOR}} && CW_NODE_PATCH < {{NODE_MIN_PATCH}}) )); then
  fail "Node $CW_NODE_V installed, but {{NODE_MIN}} or newer is needed (OpenClaw asks for it). NodeSource may not have it yet: try again later."
fi
echo "Node $CW_NODE_V and npm $(npm --version) are in place."
# git's name and email for the working user: the client's own, from their client record, so a first commit never stops at
# "Author identity unknown". One already set (by the client, or an earlier run of this script) is kept.
as_dev git config --global --get user.name >/dev/null || as_dev git config --global user.name "$CW_GIT_NAME"
as_dev git config --global --get user.email >/dev/null || as_dev git config --global user.email "$CW_GIT_EMAIL"
