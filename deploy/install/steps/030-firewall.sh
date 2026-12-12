# ---- Firewall: nothing comes in from the internet; SSH is let in over Tailscale ----
# The Tunnel program dials out, so web visits need no open port. The Tailscale rule is there even if admin access is not
# kept, because the CodeWorks package is pushed over it; codeworks-dos-finish closes it again in that case.
# Be plain about what this rule does: it is NOT what keeps other Tailscale machines away. Tailscale's own program adds a
# rule that accepts everything arriving on tailscale0 ahead of this firewall's rules, so in practice every port of this server
# is reachable from any machine Tailscale lets reach it. The real filter is the tailnet's access policy (only the admin's
# machine may reach this server's tag), which CodeWorks checks before it rents the server. The rule below documents the
# intent and covers the case where that Tailscale rule is not there.
begin firewall
ufw default deny incoming
ufw default allow outgoing
ufw allow in on tailscale0 to any port 22 proto tcp comment 'admin SSH over Tailscale only'
ufw --force enable
