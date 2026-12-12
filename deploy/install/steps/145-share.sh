# ---- cloudflared for Share: the program behind a Share link (a Cloudflare protected quick tunnel) ----
# Only the program, from Cloudflare's own package source; nothing is started, no key or account is set up, no port is opened.
# CodeWorks runs it only when the person makes a link, inside bubblewrap, and ends it when the link ends.
# A server whose door is Cloudflare has it already (the door step), so this step leaves it as it is.
begin share
# Never on a server that runs the home edition of CodeWorks (deploy/install/standalone/home-check.sh).
cw_refuse_home
if command -v cloudflared >/dev/null 2>&1; then
  echo "cloudflared is in place already."
else
  add_key https://pkg.cloudflare.com/cloudflare-main.gpg /usr/share/keyrings/cloudflare-main.gpg
  echo "deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main" > /etc/apt/sources.list.d/cloudflared.list
  apt_update
  apt_get install cloudflared
  echo "cloudflared is installed. Turn Share on in Settings > Features to use it."
fi
