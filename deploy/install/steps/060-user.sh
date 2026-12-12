# ---- The working user: dev, with full admin rights and no password ----
begin user
id dev >/dev/null 2>&1 || useradd --create-home --shell /bin/bash --groups sudo dev
passwd -l dev >/dev/null
printf 'dev ALL=(ALL) NOPASSWD:ALL\n' > /etc/sudoers.d/90-codeworks-dev
chmod 0440 /etc/sudoers.d/90-codeworks-dev
visudo -cf /etc/sudoers.d/90-codeworks-dev
install -d -o dev -g dev -m 0755 /home/dev/projects /home/dev/.npm-global
printf 'prefix=/home/dev/.npm-global\n' > /home/dev/.npmrc
chown dev:dev /home/dev/.npmrc
for rc in /home/dev/.profile /home/dev/.bashrc; do
  grep -q 'codeworks-dev-path' "$rc" 2>/dev/null || printf '\n# codeworks-dev-path\nexport PATH="$HOME/.npm-global/bin:$HOME/.local/bin:$PATH"\n' >> "$rc"
  chown dev:dev "$rc"
done
