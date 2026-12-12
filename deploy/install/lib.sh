# Writes the progress file in one piece: {"stage","steps":[{id,label,state}],"done","failed","updatedAt"}.
write_status() { # stage, done (true|false), reason for failing (empty for none)
  local stage="$1" is_done="$2" reason="${3:-}" item id label state out sep="" sq="'"
  out="{\"stage\":\"$stage\",\"steps\":["
  for item in "${CW_STEPS[@]}"; do
    id="${item%%|*}"; label="${item#*|}"; state="${CW_STATE[$id]:-waiting}"
    out+="$sep{\"id\":\"$id\",\"label\":\"$label\",\"state\":\"$state\"}"
    sep=","
  done
  out+="],\"done\":$is_done,\"failed\":"
  if [ -n "$reason" ]; then
    # JSON strings can't hold a raw tab, line break or other control character, so each one becomes a space.
    reason="${reason//\\/ }"; reason="${reason//\"/$sq}"; reason="${reason//[[:cntrl:]]/ }"
    out+="\"$reason\""
  else
    out+="null"
  fi
  out+=",\"updatedAt\":$(date +%s)}"
  printf '%s\n' "$out" > "$CW_STATUS.tmp"
  chmod 0644 "$CW_STATUS.tmp"
  mv -f "$CW_STATUS.tmp" "$CW_STATUS"
}

# Starts a step: the one before it is done.
begin() {
  if [ -n "$CW_CURRENT" ]; then CW_STATE[$CW_CURRENT]=done; fi
  CW_CURRENT="$1"
  CW_STATE[$1]=running
  write_status "$1" false ""
  echo "== $(date -u +%H:%M:%S) step: $1"
}

label_of() {
  local item
  for item in "${CW_STEPS[@]}"; do
    if [ "${item%%|*}" = "$1" ]; then printf '%s' "${item#*|}"; return 0; fi
  done
  printf '%s' "$1"
}

# Stops with a plain reason that the progress file carries.
fail() {
  trap - ERR
  if [ -n "$CW_CURRENT" ]; then CW_STATE[$CW_CURRENT]=failed; fi
  echo "FAILED: $*"
  write_status "${CW_CURRENT:-start}" false "$*"
  exit 1
}

# Any command that fails on its own lands here.
on_error() {
  local line="$1"
  fail "The step '$(label_of "${CW_CURRENT:-start}")' failed (script line $line). Details are in $CW_LOG on the server."
}
trap 'on_error $LINENO' ERR

# Tries a command up to 5 times, waiting longer each time (package servers and networks hiccup at first start).
retry() {
  local n
  for n in 1 2 3 4 5; do
    if "$@"; then return 0; fi
    echo "(that failed; trying again in $((n * 5)) s)"
    sleep $((n * 5))
  done
  return 1
}

# A fresh Ubuntu server often starts its own updater (unattended-upgrades) at the same moment this script starts, and that
# holds apt's lock. DPkg::Lock::Timeout makes apt wait for the lock (up to 15 minutes) instead of failing at once; it covers
# the lock "apt-get update" needs too.
apt_update() { retry apt-get -o DPkg::Lock::Timeout=900 update; }
apt_get() { retry apt-get -o DPkg::Lock::Timeout=900 -o Dpkg::Options::=--force-confold -y "$@"; }

# Runs a command as the working user, from its home, with the search path it will have.
as_dev() {
  (cd /home/dev && sudo -H -u dev env "PATH=/home/dev/.npm-global/bin:/usr/local/bin:/usr/bin:/bin" "$@")
}

# npm install -g as the working user, its words also kept in a file (the first argument) to read after a failure.
npm_global_logged() { # output file, package...
  local out="$1"
  shift
  as_dev npm install -g "$@" 2>&1 | tee -a "$out"
}

# Downloads a repository's signing key (plain or armored) to a keyring file.
add_key() { # url, destination
  local tmp
  tmp="$(mktemp)"
  retry curl -fsSL "$1" -o "$tmp"
  if grep -q 'BEGIN PGP' "$tmp"; then gpg --dearmor --yes -o "$2" < "$tmp"; else install -m 0644 "$tmp" "$2"; fi
  chmod 0644 "$2"
  rm -f "$tmp"
}
