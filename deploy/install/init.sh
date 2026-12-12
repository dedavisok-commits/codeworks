# ---- helpers: the log, the progress file, retrying ----
CW_STATE_DIR="${CW_DOS_STATE_DIR:-/var/lib/codeworks-dos}"
CW_LOG="${CW_DOS_LOG:-/var/log/codeworks-dos-install.log}"
CW_STATUS="$CW_STATE_DIR/status.json"
mkdir -p "$CW_STATE_DIR"
chmod 0755 "$CW_STATE_DIR"
# Where the admin box puts the CodeWorks package over SSH (codeworks-dos-install reads it from here): root's only.
mkdir -p "$CW_STATE_DIR/incoming"
chmod 0700 "$CW_STATE_DIR/incoming"
# This server's own id: the admin box reads it back before it sends anything, so nothing meant for this server goes to another.
printf '%s\n' "$CW_SERVER_ID" > "$CW_STATE_DIR/server-id"
chmod 0644 "$CW_STATE_DIR/server-id"
# The log is added to, never emptied: when Try again runs this script once more on the same server, the first run's lines stay.
[ -e "$CW_LOG" ] || install -m 0600 /dev/null "$CW_LOG"
chmod 0600 "$CW_LOG"
exec > >(tee -a "$CW_LOG") 2>&1
echo "== $(date -u '+%Y-%m-%d %H:%M:%S') UTC: the first-start script starts"
declare -A CW_STATE=()
CW_CURRENT=""

