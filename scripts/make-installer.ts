// Writes the standalone installer: one bash script that puts a clean CodeWorks on the person's own Ubuntu server, behind a
// door of their choosing (server/src/lib/door.ts): a private network (Tailscale or an SSH tunnel) or their own Cloudflare
// Access. Usage, from the repo's top folder:
//   npx tsx scripts/make-installer.ts --out <file> [--install-dir <deploy/install folder>]
// scripts/pack-clean.sh runs it on the package's own copy of deploy/install, so the clean package carries `codeworks-install`
// beside its top folder's files. It is generated from the same step files and by the same code (server/src/lib/installSteps.ts
// readInstallSteps, renderStep) as a rented server's install script, so there is no second reader of the step files that
// could drift. What the script does, step by step, is in deploy/install/steps/ (the steps with runner=both or standalone,
// edition both); the options a person picks (--with) turn the optional ones on.
//
// The script never makes a web login: the first account is made on the server's command line at its end (codeworks-setup).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_INSTALL_DIR, NODE_VARS, readInstallFunctions, readInstallSteps, renderStep, stepLabel, type InstallStep,
} from '../server/src/lib/installSteps.ts';

const unended = (t: string) => (t.endsWith('\n') ? t.slice(0, -1) : t);

/** A word for bash, in single quotes. */
export const sq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** The options a person may pick (--with), from the steps themselves: each optional step's option. */
export function standaloneOptions(steps: InstallStep[]): string[] {
  return [...new Set(steps.map((s) => s.option).filter((o): o is string => !!o))].sort();
}
/** Picked unless the person says otherwise (--with replaces the list). */
export const DEFAULT_PICKS: readonly string[] = ['claude', 'codeserver'];
/** The doors (server/src/lib/door.ts). */
export const DOORS: readonly string[] = ['tailscale', 'ssh', 'cloudflare'];

/** The standalone installer's text, from the install folder's step files. */
export function buildStandaloneInstaller(installDir: string = DEFAULT_INSTALL_DIR): string {
  const steps = readInstallSteps('clean', installDir, 'standalone');
  const options = standaloneOptions(steps);
  const unknownPick = DEFAULT_PICKS.find((p) => !options.includes(p));
  if (unknownPick) throw new Error(`make-installer: the default pick "${unknownPick}" is no step's option.`);
  // {{xdebug}} is decided when the script runs (with lamp picked): a bash word, not text filled in now.
  // Claude Code follows Anthropic's stable channel on a standalone install: nobody there moves a pinned version, so the 100-claude step's pinned branch is dropped and its version word never read.
  const vars: Record<string, string | number | boolean> = { ...NODE_VARS, xdebug: '${CW_XDEBUG}', CLAUDE_PINNED: false, CLAUDE_CHANNEL: 'stable' };
  const homeCheck = unended(fs.readFileSync(path.join(installDir, 'standalone', 'home-check.sh'), 'utf8'));
  const out: string[] = [];
  out.push(`#!/usr/bin/env bash
# CodeWorks standalone installer: puts a clean CodeWorks on this Ubuntu server, behind a door you pick.
# Made by scripts/make-installer.ts from deploy/install/ (don't edit this file: edit the steps there and make it again).
#
#   sudo bash codeworks-install --door tailscale|ssh|cloudflare --package <codeworks-clean-...tar.gz> [more below]
#
# --door tailscale   CodeWorks is reached only from your own tailnet (https://<this server's tailnet name>:743)
# --door ssh         only through an SSH tunnel from your own computer (http://localhost:7443 once the tunnel is open);
#                    --ssh-user NAME: the account you open the tunnel with (default: the one that ran sudo);
#                    the tunnel: ssh -L 7443:127.0.0.1:743 -L 7444:127.0.0.1:744 <you>@<this server>
# For a fresh Ubuntu server only: it refuses one that already serves websites or runs the home edition of CodeWorks.
# --door cloudflare  through your own Cloudflare Tunnel and Access (you set those up in your Cloudflare account first)
# --package FILE     the clean CodeWorks package; --sha256 HEX checks it first
# --with LIST        what else to install, comma-separated, from: ${options.join(', ')} (default: ${DEFAULT_PICKS.join(',')})
# --timezone ZONE    the server's time zone (default: the one it has); --git-name / --git-email: git's name for commits
# --no-password-prompt   don't ask for your CodeWorks password at the end (run: sudo codeworks-setup password)
# Cloudflare door: --cf-team <team>.cloudflareaccess.com --cf-email <you> --cf-app-host <name.example.com>
#   --cf-app-aud <AUD> --cf-preview-host <name-preview.example.com> --cf-preview-aud <AUD> --cf-tunnel-token-file <file>
#
# Nothing on the internet reaches CodeWorks except through the door, the first account is made here on the command line
# (never on a web page), and the log is /var/log/codeworks-install.log. Safe to run again with the same door.
set -Eeuo pipefail
# Programs' words in English, whatever the server's language: the steps read some of them (ufw status says "Status: active").
export LC_ALL=C
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a
umask 022

${homeCheck}
cw_usage() { awk 'NR > 1 && /^#/ { print; next } NR > 1 { exit }' "$0" >&2; exit 2; }
cw_die() { printf 'codeworks-install: %s\\n' "$*" >&2; exit 2; }

CW_DOOR="" CW_PACKAGE="" CW_PACKAGE_SHA256="" CW_WITH=${sq(DEFAULT_PICKS.join(','))} CW_TZ="" CW_GIT_NAME="" CW_GIT_EMAIL=""
CW_ASK_PASSWORD=true CW_SSH_USER="\${SUDO_USER:-}"
CW_CF_TEAM="" CW_CF_EMAIL="" CW_CF_APP_HOST="" CW_CF_APP_AUD="" CW_CF_PREVIEW_HOST="" CW_CF_PREVIEW_AUD="" CW_CF_TOKEN_FILE=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --door) CW_DOOR="\${2:-}"; shift 2 ;;
    --package) CW_PACKAGE="\${2:-}"; shift 2 ;;
    --sha256) CW_PACKAGE_SHA256="\${2:-}"; shift 2 ;;
    --with) CW_WITH="\${2:-}"; shift 2 ;;
    --timezone) CW_TZ="\${2:-}"; shift 2 ;;
    --git-name) CW_GIT_NAME="\${2:-}"; shift 2 ;;
    --git-email) CW_GIT_EMAIL="\${2:-}"; shift 2 ;;
    --no-password-prompt) CW_ASK_PASSWORD=false; shift ;;
    --ssh-user) CW_SSH_USER="\${2:-}"; shift 2 ;;
    --cf-team) CW_CF_TEAM="\${2:-}"; shift 2 ;;
    --cf-email) CW_CF_EMAIL="\${2:-}"; shift 2 ;;
    --cf-app-host) CW_CF_APP_HOST="\${2:-}"; shift 2 ;;
    --cf-app-aud) CW_CF_APP_AUD="\${2:-}"; shift 2 ;;
    --cf-preview-host) CW_CF_PREVIEW_HOST="\${2:-}"; shift 2 ;;
    --cf-preview-aud) CW_CF_PREVIEW_AUD="\${2:-}"; shift 2 ;;
    --cf-tunnel-token-file) CW_CF_TOKEN_FILE="\${2:-}"; shift 2 ;;
    -h|--help) cw_usage ;;
    *) cw_die "I don't know \\"$1\\" (--help lists what I take)." ;;
  esac
done
[ "$(id -u)" = 0 ] || cw_die "run me as root: sudo bash codeworks-install ..."
# Never on a server that runs the home edition of CodeWorks: asked before anything is written (deploy/install/standalone/home-check.sh).
CW_HOME_REASON="$(cw_home_reason)"
[ -z "$CW_HOME_REASON" ] || cw_die "$CW_HOME_REASON"
case "$CW_DOOR" in ${DOORS.join('|')}) ;; *) cw_die "pick a door: --door ${DOORS.join(', --door ')} (--help says what each is)." ;; esac
[ -n "$CW_PACKAGE" ] || cw_die "give the CodeWorks package: --package <file>"
CW_PACKAGE="$(readlink -f -- "$CW_PACKAGE")" || cw_die "the package file can't be found."
[ -z "$CW_PACKAGE_SHA256" ] || printf '%s' "$CW_PACKAGE_SHA256" | grep -Eqx '[0-9a-f]{64}' || cw_die "--sha256 takes the package's sha256 as 64 lower-case hex digits."
declare -A CW_OPT=(${options.map((o) => `[${o}]=false`).join(' ')})
IFS=, read -r -a CW_PICKS <<< "$CW_WITH"
for CW_PICK in "\${CW_PICKS[@]}"; do
  [ -n "$CW_PICK" ] || continue
  [ -n "\${CW_OPT[$CW_PICK]+set}" ] || cw_die "--with: I don't know \\"$CW_PICK\\" (I know: ${options.join(', ')})."
  CW_OPT[$CW_PICK]=true
done
cw_opt() { [ "\${CW_OPT[$1]:-false}" = true ]; }
CW_XDEBUG=""
if cw_opt lamp; then CW_XDEBUG=" --php-xdebug"; fi
if [ "$CW_DOOR" = ssh ]; then
  printf '%s' "$CW_SSH_USER" | grep -Eqx '[a-z_][a-z0-9_-]{0,31}' || cw_die "the ssh door needs the account you open the tunnel with: --ssh-user <name> (a plain account name)."
fi
if [ "$CW_DOOR" = cloudflare ]; then
  for CW_NEED in CW_CF_TEAM CW_CF_EMAIL CW_CF_APP_HOST CW_CF_APP_AUD CW_CF_PREVIEW_HOST CW_CF_PREVIEW_AUD CW_CF_TOKEN_FILE; do
    [ -n "\${!CW_NEED}" ] || cw_die "the cloudflare door needs all of --cf-team, --cf-email, --cf-app-host, --cf-app-aud, --cf-preview-host, --cf-preview-aud and --cf-tunnel-token-file."
  done
  CW_CF_TOKEN_FILE="$(readlink -f -- "$CW_CF_TOKEN_FILE")" || cw_die "the Tunnel key file can't be found."
fi
[ -n "$CW_TZ" ] || CW_TZ="$(timedatectl show -p Timezone --value 2>/dev/null || cat /etc/timezone 2>/dev/null || echo UTC)"
printf '%s' "$CW_TZ" | grep -Eqx '[A-Za-z0-9_+/-]{1,64}' || cw_die "--timezone takes a zone like Europe/Paris or America/New_York."
[ -n "$CW_GIT_NAME" ] || CW_GIT_NAME="CodeWorks"
[ -n "$CW_GIT_EMAIL" ] || CW_GIT_EMAIL="dev@$(hostname -s 2>/dev/null || echo localhost).local"
printf '%s' "$CW_GIT_NAME" | grep -Eqx "[^<>[:cntrl:]]{1,100}" || cw_die "--git-name: 1 to 100 characters, no < > or control characters."
printf '%s' "$CW_GIT_EMAIL" | grep -Eqx '[^[:space:]<>@]{1,64}@[A-Za-z0-9.-]{1,190}' || cw_die "--git-email doesn't look like an email address."
# Swap: 2 GB, or 4 GB on a server of 8 GB and up (the 010-ubuntu step makes it when there is none).
CW_MEM_MB="$(awk '/^MemTotal:/ {print int($2 / 1024)}' /proc/meminfo)"
if [ "\${CW_MEM_MB:-0}" -ge 7000 ]; then CW_SWAP_MB=4096; else CW_SWAP_MB=2048; fi

# The steps this run takes, for the progress file.
CW_STEPS=()`);
  for (const s of steps) {
    const item = sq(`${s.id}|${stepLabel(s, () => true)}`);
    out.push(s.option ? `if cw_opt ${s.option}; then CW_STEPS+=(${item}); fi` : `CW_STEPS+=(${item})`);
  }
  out.push(`
# ---- the opening: this installer's own state folder and log ----
CW_STATE_DIR=/var/lib/codeworks-install
CW_LOG=/var/log/codeworks-install.log
CW_STATUS="$CW_STATE_DIR/status.json"
install -d -m 0755 "$CW_STATE_DIR"
[ -e "$CW_LOG" ] || install -m 0600 /dev/null "$CW_LOG"
chmod 0600 "$CW_LOG"
exec > >(tee -a "$CW_LOG") 2>&1
echo "== $(date -u '+%Y-%m-%d %H:%M:%S') UTC: the CodeWorks installer starts ($CW_DOOR door)"
declare -A CW_STATE=()
CW_CURRENT=""
`);
  out.push(readInstallFunctions(installDir));
  out.push('\n# ---- the steps start here ----');
  for (const s of steps) {
    const body = renderStep(s.script, vars, `the step "${s.id}"`);
    out.push(s.option ? `if cw_opt ${s.option}; then\n${body}\nfi` : body);
  }
  out.push(`
# ---- Done ----
CW_STATE[$CW_CURRENT]=done
CW_CURRENT=""
write_status done true ""
echo "== $(date -u '+%Y-%m-%d %H:%M:%S') UTC: the CodeWorks installer finished"`);
  return `${out.join('\n')}\n`;
}

function main(argv: string[]): number {
  let outFile = '';
  let dir = DEFAULT_INSTALL_DIR;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') outFile = argv[++i] ?? '';
    else if (argv[i] === '--install-dir') dir = path.resolve(argv[++i] ?? '');
    else { console.error(`make-installer: I don't know "${argv[i]}" (usage: --out <file> [--install-dir <folder>])`); return 2; }
  }
  if (!outFile) { console.error('make-installer: usage: --out <file> [--install-dir <folder>]'); return 2; }
  const text = buildStandaloneInstaller(dir);
  fs.writeFileSync(outFile, text, { mode: 0o755 });
  console.log(`make-installer: wrote ${outFile} (${Buffer.byteLength(text)} bytes, ${readInstallSteps('clean', dir, 'standalone').length} steps)`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
