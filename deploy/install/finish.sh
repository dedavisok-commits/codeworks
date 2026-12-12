# ---- Done: the base is installed; the CodeWorks package and the Tunnel key come next, pushed over SSH ----
CW_STATE[$CW_CURRENT]=done
CW_CURRENT=""
touch "$CW_STATE_DIR/base-installed"
write_status waiting-for-package true ""
echo "== base install finished; waiting for the CodeWorks package"
