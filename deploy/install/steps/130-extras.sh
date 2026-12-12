# ---- Extras: Python tools, Composer, PostgreSQL, Redis, Docker ----
begin extras
apt_get install python3-pip python3-venv pipx composer postgresql redis-server docker.io
# The databases listen on this server only.
for d in /etc/postgresql/*/main/conf.d; do
  if [ -d "$d" ]; then printf "listen_addresses = 'localhost'\n" > "$d/99-codeworks.conf"; fi
done
sed -i 's/^bind .*/bind 127.0.0.1 -::1/' /etc/redis/redis.conf
# Docker's published ports skip the firewall, so make them listen on this server only unless a project says otherwise.
mkdir -p /etc/docker
printf '{\n  "ip": "127.0.0.1"\n}\n' > /etc/docker/daemon.json
usermod -aG docker dev
systemctl restart postgresql redis-server docker
