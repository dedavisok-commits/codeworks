# ---- code-server for the Code window: the pinned release from its official page, checksum checked, on a private socket with no port ----
begin codeserver
/usr/local/sbin/codeworks-code-install --user dev --pins /usr/local/share/codeworks/code-server-pins.json{{xdebug}} || fail "code-server did not install. Its own messages are in $CW_LOG on the server; once the cause is fixed, press Try again."
