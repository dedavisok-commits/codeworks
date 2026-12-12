# ---- SSH: keys only, no forwarding of any kind ----
begin ssh
cat > /etc/ssh/sshd_config.d/00-codeworks-dos.conf <<'CW_SSHD'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
AllowTcpForwarding no
AllowAgentForwarding no
AllowStreamLocalForwarding no
X11Forwarding no
PermitTunnel no
GatewayPorts no
CW_SSHD
chmod 0644 /etc/ssh/sshd_config.d/00-codeworks-dos.conf
mkdir -p /run/sshd
sshd -t
systemctl reload ssh || systemctl restart ssh
# The admin's key (and only that one) goes into root's authorized keys. codeworks-dos-finish uses the saved copy to take it away again.
install -d -m 0700 /root/.ssh
touch /root/.ssh/authorized_keys
chmod 0600 /root/.ssh/authorized_keys
grep -qxF -- "$CW_ADMIN_KEY" /root/.ssh/authorized_keys || printf '%s\n' "$CW_ADMIN_KEY" >> /root/.ssh/authorized_keys
mkdir -p "$CW_STATE_DIR"
printf '%s\n' "$CW_ADMIN_KEY" > "$CW_STATE_DIR/admin-key"
chmod 0600 "$CW_STATE_DIR/admin-key"
