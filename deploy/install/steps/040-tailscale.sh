# ---- Tailscale (the admin's way in, one way only: this server can start nothing toward the admin's network) ----
begin tailscale
CW_CODENAME="$(. /etc/os-release && echo "$VERSION_CODENAME")"
if curl -fsI "https://pkgs.tailscale.com/stable/ubuntu/$CW_CODENAME.noarmor.gpg" >/dev/null 2>&1; then CW_TS_SUITE="$CW_CODENAME"; else CW_TS_SUITE=noble; fi
add_key "https://pkgs.tailscale.com/stable/ubuntu/$CW_TS_SUITE.noarmor.gpg" /usr/share/keyrings/tailscale-archive-keyring.gpg
echo "deb [signed-by=/usr/share/keyrings/tailscale-archive-keyring.gpg] https://pkgs.tailscale.com/stable/ubuntu $CW_TS_SUITE main" > /etc/apt/sources.list.d/tailscale.list
apt_update
apt_get install tailscale
systemctl enable --now tailscaled
# Try again sends this script once more to a server that joined on its first run (its one-off key is spent and revoked by
# then, so that copy carries none): a server already joined stays as it is and needs no key. Tailscale may be restarting
# just now (the install above can upgrade it), so on such a server its state is asked again for up to 2 minutes until it
# settles. The marker file is written once the server has joined.
CW_TS_STATE=""
for _ in $(seq 1 24); do
  CW_TS_JSON="$(tailscale status --json --peers=false 2>/dev/null || true)"
  CW_TS_STATE="$(sed -nE 's/^[[:space:]]*"BackendState":[[:space:]]*"([A-Za-z]+)".*/\1/p' <<< "$CW_TS_JSON" | head -n 1)"
  case "$CW_TS_STATE" in Running|NeedsLogin|NeedsMachineAuth|Stopped) break ;; esac
  case "$CW_TS_KEY" in tskey-*) [ -e "$CW_STATE_DIR/tailscale-joined" ] || break ;; esac
  sleep 5
done
if [ "$CW_TS_STATE" = Running ]; then
  echo "Already joined to Tailscale (an earlier run of this script joined it): no key needed."
else
  case "$CW_TS_KEY" in
    tskey-*) ;;
    *)
      if [ -e "$CW_STATE_DIR/tailscale-joined" ]; then
        fail "This server joined Tailscale before, but Tailscale is not running on it now (it says ${CW_TS_STATE:-nothing}), and this copy of the script has no key to join again."
      fi
      fail "No Tailscale key was sent with this script, so the server could not join Tailscale." ;;
  esac
  # The tag (CW_TS_TAG above) comes from the key itself. No Tailscale SSH, and no routes or DNS taken from the network.
  echo "Joining Tailscale (tag from the key: $CW_TS_TAG)"
  timeout 180 tailscale up --auth-key="$CW_TS_KEY" --hostname="$CW_TS_HOSTNAME" --accept-routes=false --accept-dns=false --ssh=false
fi
touch "$CW_STATE_DIR/tailscale-joined"
CW_TS_KEY="used"
# Take the key out of the copies of this script that are lying on this disk. That is all this can do, and it is not
# enough on its own: DigitalOcean's metadata service keeps the user data (this whole script, key included) and gives it to
# anything on this server that asks, for as long as the server exists, and cloud-init's own saved state (obj.pkl, a binary
# file) holds a copy too. Neither can be cleaned from in here. That is why the key is single-use (the join above spent it)
# and why CodeWorks revokes it as soon as the server has joined: what is left in those places is a dead key.
for f in /var/lib/cloud/instance/user-data.txt /var/lib/cloud/instance/user-data.txt.i /var/lib/cloud/instance/scripts/* /run/cloud-init/instance-data*.json; do
  if [ -f "$f" ]; then sed -i -E 's/tskey-[A-Za-z0-9_-]+/tskey-removed/g' "$f" || true; fi
done
#@if tailscale
# Admin access is kept: Tailscale stays joined.
#@else
# Admin access was not asked for. The server still joins, because the package and the Tunnel key are pushed over
# Tailscale; this marker makes codeworks-dos-finish log out and remove the admin key afterwards.
touch "$CW_STATE_DIR/drop-admin"
#@end
