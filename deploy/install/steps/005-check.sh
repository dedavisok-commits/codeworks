# ---- Before anything changes: this server, the package and the door asked for ----
[ "$(id -u)" = 0 ] || { echo "The installer must run as root: sudo bash codeworks-install ..."; exit 1; }
begin check
# Never on a server that runs the home edition of CodeWorks (deploy/install/standalone/home-check.sh; the installer
# asked once before it wrote anything, and each step that changes the server asks again).
cw_refuse_home
. /etc/os-release
[ "${ID:-}" = ubuntu ] || fail "This installer is for Ubuntu; this server runs ${PRETTY_NAME:-another system}."
case "${VERSION_ID:-}" in
  26.04) ;;
  *) echo "Note: this installer is tested on Ubuntu 26.04; this server runs Ubuntu ${VERSION_ID:-of an unknown version}." ;;
esac
# A rented server (made by the Client servers window) is looked after from the CodeWorks that rented it: never turned into this.
[ ! -e /var/lib/codeworks-dos/server-id ] || fail "This is a rented CodeWorks server; it is updated from the CodeWorks that rented it, not with this installer."
[ -f "$CW_PACKAGE" ] || fail "The CodeWorks package $CW_PACKAGE is not there."
CW_LISTING="$(tar -tzf "$CW_PACKAGE" 2>/dev/null)" || fail "$CW_PACKAGE is not a readable .tar.gz package."
if grep -Eq '(^/|(^|/)\.\.(/|$))' <<< "$CW_LISTING"; then fail "The package has file names that point outside its own folder; refusing it."; fi
grep -Eq '^[^/]+/deploy/install/standalone/apache-door-ssh\.conf$' <<< "$CW_LISTING" || fail "The package has no standalone door files: it is not a clean CodeWorks package of this version or later."
unset CW_LISTING
if [ -n "$CW_PACKAGE_SHA256" ]; then
  printf '%s  %s\n' "$CW_PACKAGE_SHA256" "$CW_PACKAGE" | sha256sum -c --quiet - || fail "The package's checksum is not the one given with --sha256; refusing it."
fi
CW_FREE_MB="$(df -Pm / | awk 'NR==2 {print $4}')"
[ "${CW_FREE_MB:-0}" -ge 4096 ] || fail "This server has ${CW_FREE_MB:-no} MB free on its disk; CodeWorks needs at least 4096 MB."
# A server set up with one door keeps it: changing the door is a new install, not a second run of this one.
if [ -f /etc/codeworks/door.json ]; then
  grep -q "\"mode\":\"$CW_DOOR\"" /etc/codeworks/door.json || fail "This server already has another kind of door (/etc/codeworks/door.json). Run the installer with that door again, or remove CodeWorks first."
fi
# A fresh server only: the installer sets Apache's ports (127.0.0.1:80) and turns the firewall to deny by default, which
# would break sites this server already serves. Apache may have only its own default site and CodeWorks' (a second run);
# nothing but Apache may serve the web ports.
for CW_SITE in /etc/apache2/sites-enabled/*; do
  [ -e "$CW_SITE" ] || continue
  case "${CW_SITE##*/}" in
    000-default.conf|codeworks-door.conf|codeworks.conf) ;;
    *) fail "This server's Apache already serves a site (${CW_SITE##*/}). The installer is for a fresh server only: it would change Apache's ports and the firewall under that site." ;;
  esac
done
for CW_PORT in 80 443; do
  CW_HOLDER="$(ss -Hltnp "sport = :$CW_PORT" 2>/dev/null || true)"
  if [ -n "$CW_HOLDER" ] && ! grep -Eq '"apache2"' <<< "$CW_HOLDER"; then
    fail "Something other than Apache already serves port $CW_PORT on this server. The installer is for a fresh server only."
  fi
done
# The door's ports on the server are below 1024 so that only root can listen there: not so on a server that lets any
# account bind low ports (net.ipv4.ip_unprivileged_port_start below 1024).
CW_UNPRIV="$(sysctl -n net.ipv4.ip_unprivileged_port_start 2>/dev/null || cat /proc/sys/net/ipv4/ip_unprivileged_port_start 2>/dev/null || echo unknown)"
case "$CW_UNPRIV" in
  ''|*[!0-9]*) fail "The installer couldn't read net.ipv4.ip_unprivileged_port_start, so it can't tell whether only root may listen on the door's ports." ;;
esac
[ "$CW_UNPRIV" -ge 1024 ] || fail "This server lets any account listen on ports from $CW_UNPRIV up (net.ipv4.ip_unprivileged_port_start), so the door's ports (743, 744) wouldn't be root's only. Set it back to 1024 (sudo sysctl -w net.ipv4.ip_unprivileged_port_start=1024, and in /etc/sysctl.d), then run this again."
if command -v getcap >/dev/null 2>&1; then
  CW_CAPS="$(getcap -r /usr/bin /usr/sbin /usr/local/bin /usr/local/sbin /opt 2>/dev/null | grep -i cap_net_bind_service || true)"
  [ -z "$CW_CAPS" ] || echo "Note: these programs may listen on low ports without being root (cap_net_bind_service), and so could take the door's ports: $(tr '\n' ';' <<< "$CW_CAPS")"
fi
# The door's ports (Apache's side, below 1024) and CodeWorks' own: free, or held by what holds them after a first run (Apache,
# systemd's sockets).
for CW_PORT in 743 744 7600 7602; do
  CW_HOLDER="$(ss -Hltnp "sport = :$CW_PORT" 2>/dev/null || true)"
  if [ -n "$CW_HOLDER" ] && ! grep -Eq '"(apache2|systemd)"' <<< "$CW_HOLDER"; then
    fail "Something on this server already listens on port $CW_PORT, which CodeWorks needs."
  fi
done
unset CW_HOLDER
case "$CW_DOOR" in
  cloudflare)
    [ -f "$CW_CF_TOKEN_FILE" ] && [ -s "$CW_CF_TOKEN_FILE" ] || fail "The Cloudflare door needs your Tunnel key in a file (--cf-tunnel-token-file); it isn't there or is empty."
    ;;
esac
echo "Ubuntu ${VERSION_ID:-}, ${CW_FREE_MB} MB free, the package ${CW_PACKAGE##*/}, the $CW_DOOR door."
