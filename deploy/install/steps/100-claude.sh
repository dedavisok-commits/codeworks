# ---- Claude Code: installed, not signed in (the person using the server signs in with their own account) ----
begin claude
#@if CLAUDE_PINNED
# Held at exactly the version this CodeWorks was tested with (deploy/install/claude-code.json), with Claude Code's own updating
# switched off, so a release nobody tested can't reach it. Only its owner moves it.
retry as_dev npm install -g @anthropic-ai/claude-code@{{CLAUDE_VERSION}}
CW_CLAUDE_GOT="$(as_dev claude --version | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -n 1)"
[ "$CW_CLAUDE_GOT" = "{{CLAUDE_VERSION}}" ] || fail "Claude Code {{CLAUDE_VERSION}} was asked for, but the server has ${CW_CLAUDE_GOT:-no Claude Code}."
# Updating off in the working user's own settings (the "env" key, merged with what is there), and for what the CodeWorks
# service starts (a second Claude account has its own settings file).
as_dev node -e 'const fs=require("fs"),p="/home/dev/.claude/settings.json";fs.mkdirSync("/home/dev/.claude",{recursive:true});let j={};try{j=JSON.parse(fs.readFileSync(p,"utf8"))}catch(e){if(e.code!=="ENOENT")throw e}j.env=Object.assign({},j.env,{DISABLE_UPDATES:"1"});fs.writeFileSync(p,JSON.stringify(j,null,2)+"\n")'
mkdir -p /etc/systemd/system/codeworks.service.d
printf '[Service]\nEnvironment=DISABLE_UPDATES=1\n' > /etc/systemd/system/codeworks.service.d/claude-pin.conf
systemctl daemon-reload || true
#@else
# Follows Anthropic's own channel (stable: about a week behind the newest, skipping releases with major regressions).
# CodeWorks shows which version it was tested with and warns when the installed one is newer.
retry as_dev npm install -g @anthropic-ai/claude-code@{{CLAUDE_CHANNEL}}
#@end
as_dev claude --version
