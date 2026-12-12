# ---- CodeWorks itself, and its door: Apache's site, the door's stamps, door.json, then the package ----
# The pieces come from the package itself (its deploy/ folder), so they are always the ones of the version installed.
begin codeworks
# Never on a server that runs the home edition of CodeWorks (deploy/install/standalone/home-check.sh).
cw_refuse_home
CW_PIECES="$(mktemp -d /root/.codeworks-pieces.XXXXXX)"
tar -xzf "$CW_PACKAGE" -C "$CW_PIECES" --no-same-owner --wildcards '*/deploy/*'
CW_TOPS=("$CW_PIECES"/*)
[ "${#CW_TOPS[@]}" -eq 1 ] && [ -d "${CW_TOPS[0]}/deploy/dos" ] && [ -d "${CW_TOPS[0]}/deploy/install/standalone" ] || fail "The package must hold one top folder with deploy/dos and deploy/install/standalone."
CW_DEPLOY="${CW_TOPS[0]}/deploy"
CW_SA="$CW_DEPLOY/install/standalone"

# The service, its two ports (held by systemd) and the tools: the same files a rented server gets, and the two of this kind.
for CW_UNIT in codeworks.service codeworks-app.socket codeworks-preview.socket; do install -m 0644 "$CW_DEPLOY/dos/$CW_UNIT" "/etc/systemd/system/$CW_UNIT"; done
for CW_TOOL in codeworks-dos-install codeworks-code-install; do install -m 0750 "$CW_DEPLOY/dos/$CW_TOOL" "/usr/local/sbin/$CW_TOOL"; done
for CW_TOOL in codeworks-setup codeworks-door; do install -m 0750 "$CW_SA/$CW_TOOL" "/usr/local/sbin/$CW_TOOL"; done
install -d -m 0755 /usr/local/share/codeworks
install -m 0644 "$CW_DEPLOY/install/pins/code-server.json" /usr/local/share/codeworks/code-server-pins.json
systemctl daemon-reload

a2enmod -q proxy proxy_http proxy_wstunnel headers rewrite remoteip
# Apache's status and info pages would show every visit, the preview door's one-time pass among them, to any account on the
# server (Ubuntu's default site answers /server-status locally): turned off. `codeworks-door check` warns if they come back.
for CW_MOD in status info; do
  if [ -e "/etc/apache2/mods-enabled/$CW_MOD.load" ]; then a2dismod -q -f "$CW_MOD"; echo "Turned off Apache's $CW_MOD module."; fi
done
case "$CW_DOOR" in
  tailscale|ssh)
    # Two stamps, one for the app and one for the preview door: Apache alone holds them (root-only); CodeWorks keeps their sha256.
    CW_APP_STAMP="$(openssl rand -hex 32)"
    CW_PREVIEW_STAMP="$(openssl rand -hex 32)"
    umask 077
    printf 'Define CW_DOOR_APP_STAMP %s\nDefine CW_DOOR_PREVIEW_STAMP %s\n' "$CW_APP_STAMP" "$CW_PREVIEW_STAMP" > /etc/apache2/codeworks-door-secret.conf.new
    umask 022
    chown root:root /etc/apache2/codeworks-door-secret.conf.new
    chmod 0600 /etc/apache2/codeworks-door-secret.conf.new
    CW_APP_SHA="$(printf '%s' "$CW_APP_STAMP" | sha256sum | cut -d' ' -f1)"
    CW_PREVIEW_SHA="$(printf '%s' "$CW_PREVIEW_STAMP" | sha256sum | cut -d' ' -f1)"
    unset CW_APP_STAMP CW_PREVIEW_STAMP
    if [ "$CW_DOOR" = tailscale ]; then
      CW_TS_JSON="$(tailscale status --json --peers=false)"
      CW_HOST="$(node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{const j=JSON.parse(s);process.stdout.write(String((j.Self&&j.Self.DNSName)||"").replace(/\.$/,"").toLowerCase())})' <<< "$CW_TS_JSON")"
      unset CW_TS_JSON
      printf '%s' "$CW_HOST" | grep -Eqx '([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}' || fail "Tailscale gave this server no name in your tailnet (MagicDNS). Turn MagicDNS on in your tailnet's admin console (DNS page), then run this installer again."
      CW_IP4="$(tailscale ip -4 2>/dev/null | head -n 1)"
      CW_IP6="$(tailscale ip -6 2>/dev/null | head -n 1)"
      printf '%s' "$CW_IP4" | grep -Eqx '100\.([0-9]{1,3}\.){2}[0-9]{1,3}' || fail "Tailscale gave this server no tailnet address."
      printf '%s' "$CW_IP6" | grep -Eqix 'fd7a:115c:a1e0:[0-9a-f:]+' || CW_IP6=""
      install -d -m 0700 -o root -g root /etc/codeworks/tls
      tailscale cert --cert-file /etc/codeworks/tls/door.crt --key-file /etc/codeworks/tls/door.key "$CW_HOST" \
        || fail "Tailscale could not make a certificate for $CW_HOST. Turn on HTTPS certificates in your tailnet's admin console (DNS page), then run this installer again."
      chmod 0600 /etc/codeworks/tls/door.key
      a2enmod -q ssl
      CW_ORIGIN_APP="https://$CW_HOST:743"
      CW_ORIGIN_PREVIEW="https://$CW_HOST:744"
      sed -e "s/@HOST@/$CW_HOST/g" -e "s/@IP4@/$CW_IP4/g" "$CW_SA/apache-door-tailscale.conf" > /etc/apache2/sites-available/codeworks-door.conf.new
      if [ -n "$CW_IP6" ]; then
        sed -i -e "s/@IP6@/$CW_IP6/g" -e 's/[[:space:]]*#ip6only$//' /etc/apache2/sites-available/codeworks-door.conf.new
      else
        sed -i -e '/#ip6only$/d' -e 's/ \[@IP6@\]:[0-9]*//g' -e 's/ @IP6@//g' /etc/apache2/sites-available/codeworks-door.conf.new
      fi
      # Renew the certificate every week (Tailscale's last 90 days), then reload Apache.
      install -m 0644 "$CW_SA/codeworks-door-cert.service" /etc/systemd/system/codeworks-door-cert.service
      install -m 0644 "$CW_SA/codeworks-door-cert.timer" /etc/systemd/system/codeworks-door-cert.timer
      # Apache binds the tailnet addresses, so it starts after Tailscale has them, and tries again if it was too early.
      install -d -m 0755 /etc/systemd/system/apache2.service.d
      install -m 0644 "$CW_SA/apache2-after-tailscale.conf" /etc/systemd/system/apache2.service.d/codeworks-door.conf
      systemctl daemon-reload
      systemctl enable --now codeworks-door-cert.timer
    else
      CW_ORIGIN_APP="http://localhost:7443"
      CW_ORIGIN_PREVIEW="http://localhost:7444"
      install -m 0644 "$CW_SA/apache-door-ssh.conf" /etc/apache2/sites-available/codeworks-door.conf.new
    fi
    grep -q '@[A-Z0-9]*@' /etc/apache2/sites-available/codeworks-door.conf.new && fail "The door's Apache site was not filled in completely."
    mv -f /etc/apache2/codeworks-door-secret.conf.new /etc/apache2/codeworks-door-secret.conf
    mv -f /etc/apache2/sites-available/codeworks-door.conf.new /etc/apache2/sites-available/codeworks-door.conf
    # Apache's side of the door is 743 and 744 (below 1024, root's only); an ssh door's browser side is the tunnel's
    # local end, http://localhost:7443 and 7444, which the tunnel leads to 743 and 744.
    printf '{"mode":"%s","app":{"origin":"%s","listenPort":743,"stampSha256":"%s"},"preview":{"origin":"%s","listenPort":744,"stampSha256":"%s"}}\n' \
      "$CW_DOOR" "$CW_ORIGIN_APP" "$CW_APP_SHA" "$CW_ORIGIN_PREVIEW" "$CW_PREVIEW_SHA" > /etc/codeworks/door.json.new
    chown root:root /etc/codeworks/door.json.new
    chmod 0644 /etc/codeworks/door.json.new
    mv -f /etc/codeworks/door.json.new /etc/codeworks/door.json
    a2ensite -q codeworks-door
    ;;
  cloudflare)
    # The user's own Cloudflare Tunnel and Access: the rented layout (deploy/dos), filled in with their own values.
    printf '%s\n%s\n' "$CW_CF_APP_HOST" "$CW_CF_PREVIEW_HOST" | grep -Ecx '([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}' | grep -qx 2 \
      || fail "The two Cloudflare addresses (--cf-app-host, --cf-preview-host) must be plain lower-case names like name.example.com."
    install -d -o dev -g dev -m 0700 /home/dev/.codeworks
    CW_ACCESS="$(node -e '
      const [team, email, appHost, appAud, prevHost, prevAud] = process.argv.slice(1);
      process.stdout.write(JSON.stringify({ teamDomain: team, email, app: { hostname: appHost, aud: appAud }, preview: { hostname: prevHost, aud: prevAud } }));
    ' "$CW_CF_TEAM" "$CW_CF_EMAIL" "$CW_CF_APP_HOST" "$CW_CF_APP_AUD" "$CW_CF_PREVIEW_HOST" "$CW_CF_PREVIEW_AUD")"
    umask 077
    printf '%s\n' "$CW_ACCESS" > /home/dev/.codeworks/access.json
    umask 022
    chown dev:dev /home/dev/.codeworks/access.json
    chmod 0600 /home/dev/.codeworks/access.json
    sed -e "s/@APP_HOST@/$CW_CF_APP_HOST/g" -e "s/@PREVIEW_HOST@/$CW_CF_PREVIEW_HOST/g" "$CW_DEPLOY/dos/apache-codeworks.conf" > /etc/apache2/sites-available/codeworks.conf
    install -m 0644 "$CW_DEPLOY/dos/codeworks-cloudflared.service" /etc/systemd/system/codeworks-cloudflared.service
    install -m 0750 "$CW_DEPLOY/dos/codeworks-dos-tunnel" /usr/local/sbin/codeworks-dos-tunnel
    printf '{"mode":"cloudflare"}\n' > /etc/codeworks/door.json
    chmod 0644 /etc/codeworks/door.json
    a2ensite -q codeworks
    ;;
esac
apachectl configtest || fail "Apache's own test of the door's site failed (above)."
systemctl reload apache2 || systemctl restart apache2

# The package: unpacked into /opt/codeworks-<version>, its program parts installed, the service started (deploy/dos/codeworks-dos-install).
/usr/local/sbin/codeworks-dos-install "$CW_PACKAGE" || fail "CodeWorks did not install or did not start (above)."
if [ "$CW_DOOR" = cloudflare ]; then
  /usr/local/sbin/codeworks-dos-tunnel < "$CW_CF_TOKEN_FILE" || fail "The Cloudflare Tunnel did not start (above): check the Tunnel key."
fi
rm -rf "$CW_PIECES"
unset CW_PIECES CW_TOPS CW_DEPLOY CW_SA
