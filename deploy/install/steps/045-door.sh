# ---- The door: how this server's CodeWorks is reached, and a firewall that lets in nothing else ----
# Nothing on the internet reaches CodeWorks: the tailscale door listens only on the server's tailnet addresses, the ssh
# door only on 127.0.0.1 (the person's own SSH tunnel brings them there), and the cloudflare door has no open port at all
# (the Tunnel program dials out). Apache's side of a private door is on ports 743 and 744, below 1024, which only root can
# take. The firewall keeps every port SSH listens on open (read from sshd itself and from ssh.socket, so a server whose
# SSH is on another port or socket-started keeps its way in). A firewall that was already on keeps its own rules and
# defaults; one that was off is turned on only when nothing else this server offers on a public address would be cut off.
begin door
# Never on a server that runs the home edition of CodeWorks (deploy/install/standalone/home-check.sh; the installer
# asked once before it wrote anything, and each step that changes the server asks again).
cw_refuse_home
install -d -m 0755 -o root -g root /etc/codeworks
CW_SSHD_BIN=/usr/sbin/sshd
# Every TCP port SSH listens on: sshd's own settings (Port, ListenAddress) and, on a server where systemd starts SSH from a
# socket, that socket's ListenStream lines (they decide the port then).
cw_ssh_ports() {
  {
    # Each may fail (no sshd here, no ssh.socket): that is never an error by itself; finding no port at all is (below).
    { "$CW_SSHD_BIN" -T 2>/dev/null || true; } | awk '$1 == "port" {print $2} $1 == "listenaddress" {n = split($2, a, ":"); print a[n]}' || true
    { systemctl cat ssh.socket 2>/dev/null || true; } | sed -nE 's/^[[:space:]]*ListenStream[[:space:]]*=[[:space:]]*//p' | sed -E 's/^.*[]:]([0-9]+)[[:space:]]*$/\1/; s/[[:space:]]+$//' || true
  } | { grep -Ex '[0-9]{1,5}' || true; } | sort -un
}
# What listens on a public address (TCP and UDP; not loopback, not the tailnet's ranges), but SSH's ports and a DHCP
# client: the things turning the firewall on would cut off. One "address:port/proto (program)" per line.
cw_public_listeners() {
  local ssh_ports=" $1 "
  ss -Hlntup 2>/dev/null | awk -v ssh="$ssh_ports" '{
    proto = $1; local = $5; prog = $7
    port = local; sub(/^.*:/, "", port)
    addr = local; sub(/:[^:]*$/, "", addr); gsub(/[][]/, "", addr); sub(/%.*$/, "", addr)
    if (addr ~ /^127\./ || addr == "::1" || addr ~ /^::ffff:127\./) next
    if (addr ~ /^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\./ || addr ~ /^fd7a:115c:a1e0:/) next
    if (proto == "tcp" && index(ssh, " " port " ")) next
    if (proto == "udp" && (port == "68" || port == "546")) next
    print local "/" proto " " prog
  }' | sort -u
}
CW_SSH_PORTS="$(cw_ssh_ports | tr '\n' ' ' | sed 's/ *$//')"
[ -n "$CW_SSH_PORTS" ] || fail "The installer couldn't tell which port SSH listens on (sshd -T, ssh.socket), so it won't touch the firewall (it could cut you off). Check that SSH runs, then run this again."
CW_UFW_WAS="$(ufw status 2>/dev/null | sed -n 's/^Status: //p')"
if [ "$CW_UFW_WAS" = active ]; then
  # An admin's own rules decide who may reach SSH (an address, the tailnet): no rule of the installer's goes over them.
  echo "The firewall (ufw) was already on: its rules and defaults stay as they are (SSH is let in as your own rules say); only CodeWorks' own rule for the door is added."
else
  CW_PUBLIC="$(cw_public_listeners "$CW_SSH_PORTS")"
  if [ -n "$CW_PUBLIC" ]; then
    fail "The firewall (ufw) is off, and these listen on public addresses: $(tr '\n' ';' <<< "$CW_PUBLIC" | sed 's/;$//'). Turning the firewall on would cut them off, so the installer stops without changing it. Close them, or turn ufw on yourself with rules for them, then run this again."
  fi
  ufw default deny incoming
  ufw default allow outgoing
  for CW_PORT in $CW_SSH_PORTS; do ufw allow "$CW_PORT/tcp" comment 'SSH (sign in to the server; keys only is best)'; done
  echo "The firewall will let in SSH on port(s) $CW_SSH_PORTS$([ "$CW_DOOR" = tailscale ] && echo ', and the door (743, 744) from the tailnet only'), and nothing else."
fi
case "$CW_DOOR" in
  tailscale)
    CW_CODENAME="$(. /etc/os-release && echo "$VERSION_CODENAME")"
    if curl -fsI "https://pkgs.tailscale.com/stable/ubuntu/$CW_CODENAME.noarmor.gpg" >/dev/null 2>&1; then CW_TS_SUITE="$CW_CODENAME"; else CW_TS_SUITE=noble; fi
    add_key "https://pkgs.tailscale.com/stable/ubuntu/$CW_TS_SUITE.noarmor.gpg" /usr/share/keyrings/tailscale-archive-keyring.gpg
    echo "deb [signed-by=/usr/share/keyrings/tailscale-archive-keyring.gpg] https://pkgs.tailscale.com/stable/ubuntu $CW_TS_SUITE main" > /etc/apt/sources.list.d/tailscale.list
    apt_update
    apt_get install tailscale
    systemctl enable --now tailscaled
    if ! tailscale status --peers=false >/dev/null 2>&1; then
      [ -t 0 ] || fail "This server isn't signed in to Tailscale yet. Run: sudo tailscale up   (open the address it prints, sign in to your own Tailscale account), then run this installer again."
      echo "Sign this server in to your own Tailscale account: open the address below in your browser."
      timeout 900 tailscale up --accept-routes=false --accept-dns=false --ssh=false < /dev/tty || fail "Tailscale sign-in did not finish. Run: sudo tailscale up, then run this installer again."
    fi
    tailscale status --peers=false >/dev/null 2>&1 || fail "Tailscale is not running on this server."
    # The door's two ports, from the tailnet only (Tailscale also lets its peers past this firewall on its own: see Help, The door).
    ufw allow in on tailscale0 to any port 743:744 proto tcp comment 'CodeWorks door (tailnet only)'
    ;;
  ssh)
    # An SSH tunnel (ssh -L) needs local port forwarding for the account that opens it (--ssh-user). When this server's SSH
    # already allows that account to forward, nothing changes. When the admin turned forwarding off, it is turned on for that
    # one account only, only for local forwarding (-L, never -R), and only to the door's two ports; every other account keeps
    # the admin's setting. SSH's own test must pass before it is used, or the change is taken out again and the install stops.
    CW_SSHD_MAIN=/etc/ssh/sshd_config
    CW_SSHD_DIR=/etc/ssh/sshd_config.d
    CW_SSHD_DROP="$CW_SSHD_DIR/zz-codeworks-door.conf"
    id "$CW_SSH_USER" >/dev/null 2>&1 || fail "The account $CW_SSH_USER (--ssh-user) does not exist on this server."
    CW_FWD="$(/usr/sbin/sshd -T -f "$CW_SSHD_MAIN" -C "user=$CW_SSH_USER,host=localhost,addr=127.0.0.1" 2>/dev/null | awk '$1 == "allowtcpforwarding" {print $2}')"
    # Everything SSH says it does for any other account, before the change: it must be the same, line for line, after.
    CW_OTHERS_BEFORE="$(/usr/sbin/sshd -T -f "$CW_SSHD_MAIN" -C "user=codeworks-door-nobody,host=localhost,addr=127.0.0.1" 2>/dev/null || true)"
    case "$CW_FWD" in
      yes|all|local)
        echo "SSH already lets $CW_SSH_USER open the tunnel (AllowTcpForwarding $CW_FWD): SSH was not changed." ;;
      no|remote)
        if grep -Eqis "^[[:space:]]*Match[[:space:]]([^#]*[[:space:],])?User[[:space:]]+([^#]*,)?$CW_SSH_USER([[:space:],]|$)" "$CW_SSHD_MAIN" "$CW_SSHD_DIR"/*.conf; then
          fail "This server's SSH settings already have a Match block for $CW_SSH_USER, so the installer leaves them alone. Add these two lines to that block yourself:   AllowTcpForwarding local   PermitOpen 127.0.0.1:743 127.0.0.1:744   then check with: sudo sshd -t   reload SSH (sudo systemctl reload ssh), and run the installer again."
        fi
        install -d -m 0755 "$CW_SSHD_DIR"
        printf '# CodeWorks door (SSH-tunnel kind), written by the standalone installer: for this one account only, local\n# forwarding (ssh -L) to the door'"'"'s two ports. Every other account keeps this server'"'"'s own setting.\nMatch User %s\n    AllowTcpForwarding local\n    PermitOpen 127.0.0.1:743 127.0.0.1:744\n' "$CW_SSH_USER" > "$CW_SSHD_DROP"
        chmod 0644 "$CW_SSHD_DROP"
        if ! /usr/sbin/sshd -t -f "$CW_SSHD_MAIN"; then
          rm -f "$CW_SSHD_DROP"
          fail "SSH's own test refused the change (above), so it was taken out again; SSH was not changed."
        fi
        CW_FWD_AFTER="$(/usr/sbin/sshd -T -f "$CW_SSHD_MAIN" -C "user=$CW_SSH_USER,host=localhost,addr=127.0.0.1" 2>/dev/null | awk '$1 == "allowtcpforwarding" {print $2}')"
        CW_OTHERS_AFTER="$(/usr/sbin/sshd -T -f "$CW_SSHD_MAIN" -C "user=codeworks-door-nobody,host=localhost,addr=127.0.0.1" 2>/dev/null || true)"
        if [ "$CW_FWD_AFTER" != local ] || [ -z "$CW_OTHERS_BEFORE" ] || [ "$CW_OTHERS_AFTER" != "$CW_OTHERS_BEFORE" ]; then
          rm -f "$CW_SSHD_DROP"
          fail "SSH did not take the change as meant (for $CW_SSH_USER: ${CW_FWD_AFTER:-nothing}; other accounts' settings $([ "$CW_OTHERS_AFTER" = "$CW_OTHERS_BEFORE" ] && echo 'unchanged' || echo 'changed')), so it was taken out again; SSH was not changed."
        fi
        systemctl reload ssh || systemctl restart ssh
        echo "Changed SSH: wrote $CW_SSHD_DROP. For $CW_SSH_USER only: AllowTcpForwarding local and PermitOpen 127.0.0.1:743 127.0.0.1:744 (the door's two ports). Every other account keeps AllowTcpForwarding $CW_FWD." ;;
      *) fail "This server's SSH settings could not be read (sshd -T), so the installer can't tell whether $CW_SSH_USER may open the tunnel." ;;
    esac
    ;;
  cloudflare)
    add_key https://pkg.cloudflare.com/cloudflare-main.gpg /usr/share/keyrings/cloudflare-main.gpg
    echo "deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main" > /etc/apt/sources.list.d/cloudflared.list
    apt_update
    apt_get install cloudflared
    ;;
  *) fail "Unknown door: $CW_DOOR" ;;
esac
[ "$CW_UFW_WAS" = active ] || ufw --force enable
