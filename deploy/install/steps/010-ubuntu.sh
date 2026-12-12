# ---- Ubuntu ----
[ "$(id -u)" = 0 ] || { echo "This script must run as root."; exit 1; }
begin ubuntu
apt_update
apt_get install ca-certificates curl gnupg unattended-upgrades fail2ban ufw
printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' > /etc/apt/apt.conf.d/20auto-upgrades
[ -f "/usr/share/zoneinfo/$CW_TZ" ] || fail "The time zone $CW_TZ is not known to this server."
timedatectl set-timezone "$CW_TZ" || { ln -sf "/usr/share/zoneinfo/$CW_TZ" /etc/localtime; echo "$CW_TZ" > /etc/timezone; }
# Swap (spare memory on the disk): 2 GB, or 4 GB on a server of 8 GB and up. Skipped when there is one already.
if [ -z "$(swapon --show --noheadings)" ] && [ ! -e /swapfile ]; then
  fallocate -l "${CW_SWAP_MB}M" /swapfile
  chmod 0600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  echo 'vm.swappiness=10' > /etc/sysctl.d/99-codeworks-swap.conf
  sysctl -q -p /etc/sysctl.d/99-codeworks-swap.conf
fi
# Guard against password guessing (SSH takes keys only, so this is a second wall).
systemctl enable --now fail2ban
