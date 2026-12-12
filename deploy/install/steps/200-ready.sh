# ---- Is the door shut to everything but its own way in? Then the first account, on this command line ----
begin ready
/usr/local/sbin/codeworks-door check || fail "The door check failed (above). CodeWorks is installed, but stays closed (every visit gets 503) until that is fixed."
CW_ADDR="$(/usr/local/sbin/codeworks-door address)"
echo "CodeWorks is installed. Its address: $CW_ADDR"
case "$CW_DOOR" in
  ssh) echo "From your own computer, open the tunnel first:  ssh -L 7443:127.0.0.1:743 -L 7444:127.0.0.1:744 $CW_SSH_USER@<this server>   (then open http://localhost:7443; keep these port numbers)" ;;
  tailscale) echo "Open it from a device signed in to the same tailnet." ;;
esac
if [ "$CW_ASK_PASSWORD" = true ] && [ -t 0 ] && [ ! -s /home/dev/.codeworks/password.hash ]; then
  echo "Now pick your CodeWorks password (your first account; it is made here, never on a web page)."
  /usr/local/sbin/codeworks-setup password < /dev/tty || echo "The password was not set. Set it later with:  sudo codeworks-setup password"
else
  echo "Next, make your first account here on the server:  sudo codeworks-setup password"
fi
