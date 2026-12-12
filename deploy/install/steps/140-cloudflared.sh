# ---- The Cloudflare Tunnel program: installed here, started later when its key arrives ----
begin cloudflared
add_key https://pkg.cloudflare.com/cloudflare-main.gpg /usr/share/keyrings/cloudflare-main.gpg
echo "deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main" > /etc/apt/sources.list.d/cloudflared.list
apt_update
apt_get install cloudflared
