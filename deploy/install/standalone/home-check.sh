# Never on a server that runs the home edition of CodeWorks. scripts/make-installer.ts puts these two functions at the top
# of the standalone installer: it asks before it writes anything (its state folder, its log), and each step that changes the
# server asks again first thing (005-check, 045-door, 145-share, 155-codeworks call cw_refuse_home right after they begin).
# Fails closed: a sign it can't read counts as the home edition. CW_ROOT (empty on a real run) lets the tests point it at a
# made-up folder.

# Why this server must not be touched (one line), or nothing.
cw_home_reason() {
  local root="${CW_ROOT:-}" f unit="" found=0
  # CodeWorks' service: the clean edition's unit (deploy/dos/codeworks.service) says CODEWORKS_EDITION=clean; the home one doesn't.
  for f in "$root/etc/systemd/system/codeworks.service" "$root/lib/systemd/system/codeworks.service" "$root/usr/lib/systemd/system/codeworks.service" \
           "$root"/etc/systemd/system/codeworks.service.d/*.conf "$root"/run/systemd/system/codeworks.service; do
    if [ -e "$f" ] || [ -L "$f" ]; then
      found=1
      if [ ! -r "$f" ] || [ -d "$f" ]; then echo "The installer can't read $f, so it can't tell whether this server runs the home edition of CodeWorks; it stops."; return 0; fi
      unit+="$(cat -- "$f")"$'\n'
    fi
  done
  if [ -z "$root" ] && command -v systemctl >/dev/null 2>&1 && systemctl cat codeworks.service >/dev/null 2>&1; then
    found=1
    unit+="$(systemctl cat codeworks.service 2>/dev/null)"$'\n'
  fi
  if [ "$found" = 1 ] && ! grep -q '^Environment=CODEWORKS_EDITION=clean$' <<< "$unit"; then
    echo "This server runs the home edition of CodeWorks (its codeworks.service is not the clean edition's): the standalone installer never changes it."
    return 0
  fi
  # The home edition's own certificate, and its Apache site (which stamps its devices with X-CW-Device).
  if [ -e "$root/etc/codeworks/tls/codeworks.pem" ] || [ -L "$root/etc/codeworks/tls/codeworks.pem" ]; then
    echo "This server has the home edition of CodeWorks' certificate ($root/etc/codeworks/tls/codeworks.pem): the standalone installer never changes it."
    return 0
  fi
  if [ -d "$root/etc/apache2/sites-enabled" ] && [ ! -r "$root/etc/apache2/sites-enabled" ]; then
    echo "The installer can't read $root/etc/apache2/sites-enabled, so it can't tell whether this server runs the home edition of CodeWorks; it stops."
    return 0
  fi
  for f in "$root"/etc/apache2/sites-enabled/*; do
    [ -e "$f" ] || continue
    if [ ! -r "$f" ]; then echo "The installer can't read $f, so it can't tell whether this server runs the home edition of CodeWorks; it stops."; return 0; fi
    if grep -qi 'X-CW-Device' -- "$f"; then
      echo "This server's Apache serves the home edition of CodeWorks ($f): the standalone installer never changes it."
      return 0
    fi
  done
  return 0
}

# In a step: stop the install when cw_home_reason gives a reason.
cw_refuse_home() {
  local why
  why="$(cw_home_reason)"
  [ -z "$why" ] || fail "$why"
}
