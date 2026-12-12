# ---- bubblewrap: the sandbox the Done gate (and every feature that runs a project's commands) runs them in ----
# No network, none of the server's folders but the system programs, the project read-only. Without it those features
# refuse to run a command, so a new server gets it with the rest.
begin sandbox
apt_get install bubblewrap
command -v bwrap >/dev/null 2>&1 || fail "bubblewrap did not install."
echo "bubblewrap $(bwrap --version 2>/dev/null | head -1) is in place."
# Installed is not the same as working: Ubuntu's AppArmor can stop an ordinary user from making the sandbox (it limits unprivileged
# user namespaces, and a program needs a profile that allows them). Try it once as the working user, the one CodeWorks runs as.
if ! as_dev bwrap --unshare-all --die-with-parent --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 --proc /proc --dev /dev /bin/true >/dev/null 2>&1; then
  fail "bubblewrap is installed, but the working user cannot start a sandbox with it. On Ubuntu this is usually AppArmor limiting user namespaces (kernel.apparmor_restrict_unprivileged_userns=1) with no profile for /usr/bin/bwrap: install apparmor-profiles or add a profile that allows it, or set that setting to 0, then run this again. Until it works, features that run a project's commands refuse to."
fi
echo "bubblewrap starts a sandbox for the working user."
