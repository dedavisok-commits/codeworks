/**
 * Box Doctor's checks, as one pure function over what was read, so each is tested with made-up readings. Every row says
 * what was checked, in plain words, and what to do; a green row means that one check passed, not that the server is fine. Nothing
 * here runs a command: the readings are files (/sys, /var/lib, /etc/systemd), statfs, and what CodeWorks already knows.
 */
export type CheckState = 'ok' | 'look' | 'broken' | 'unknown' | 'na';
export interface Row { id: string; title: string; state: CheckState; what: string; fix: string }

export interface Reading {
  /** Hooks: the hearing state in brief. */
  hearing: { ok: boolean; problems: string[]; found: number } | null;
  /** Disks by path: percent full. */
  disks: Array<{ path: string; percent: number }>;
  tmux: { installed: boolean; sessions: number };
  /** `claude --version` text (cached) and the compatibility state ('tested' | 'newer' | 'older' | 'unknown'). */
  /** version: the cached answer of `claude --version`, or null (not read yet, or failed). found: the program is on this server. */
  claude: { version: string | null; found: boolean; state: string; tested: string | null };
  chrome: { chrome: boolean; screen: boolean };
  /** Per service: 'running', 'stopped', or null when this server reports none; with whether its unit file exists. */
  services: Record<string, { state: 'running' | 'stopped' | null; installed: boolean; enabled?: boolean }>;
  tunnel: { state: 'running' | 'stopped' | null; installed: boolean };
  /** /var/lib/update-notifier/updates-available text, or null when the file isn't there. */
  updatesText: string | null;
  rebootRequired: boolean;
  /** Which of the tools the advice names this server has. */
  tools?: { apt: boolean; systemctl: boolean };
}

const pct = (n: number): string => `${Math.round(n)}%`;

export function updatesIn(text: string | null): { pending: number; security: number } | null {
  if (text === null) return null;
  const t = text.slice(0, 4096);
  const all = /(\d{1,5}) (?:updates?|packages?) can be (?:applied|updated)/.exec(t);
  const sec = /(\d{1,5}) of these updates (?:is|are) (?:a )?(?:standard )?security/.exec(t);
  if (!all) return /(?:^|\n)\s*0 (?:updates?|packages?)\b/.test(t) ? { pending: 0, security: 0 } : null;
  return { pending: Number(all[1]), security: sec ? Number(sec[1]) : 0 };
}

export function runChecks(r: Reading): Row[] {
  const rows: Row[] = [];
  const apt = r.tools?.apt !== false;
  const sysctl = r.tools?.systemctl !== false;

  // Claude's hooks: can CodeWorks hear Claude.
  if (!r.hearing) rows.push({ id: 'hooks', title: "Claude's hooks", state: 'unknown', what: "Couldn't read whether CodeWorks hears Claude.", fix: 'Open Settings › Claude Code hooks.' });
  else if (r.hearing.ok) rows.push({ id: 'hooks', title: "Claude's hooks", state: 'ok', what: `CodeWorks hears Claude: ${r.hearing.found} hooks are in place and the keys match.`, fix: '' });
  else rows.push({ id: 'hooks', title: "Claude's hooks", state: 'broken', what: `CodeWorks can't hear Claude: ${r.hearing.problems.join('; ')}.`, fix: 'Open Settings › Claude Code hooks and press Reinstall, then restart the sessions that were running.' });

  // Disk space.
  if (!r.disks.length) rows.push({ id: 'disk', title: 'Disk space', state: 'unknown', what: "Couldn't read how full the disks are.", fix: '' });
  else {
    const worst = r.disks.reduce((a, b) => (b.percent > a.percent ? b : a));
    const list = r.disks.map((d) => `${d.path} ${pct(d.percent)}`).join(', ');
    // The state follows the whole percent shown, so a disk shown at 95% is never only "worth a look".
    const shown = Math.round(worst.percent);
    if (shown >= 95) rows.push({ id: 'disk', title: 'Disk space', state: 'broken', what: `A disk is almost full: ${list}.`, fix: 'Free space now: databases and sessions fail when a disk fills. Remove old files or builds you no longer need.' });
    else if (shown >= 85) rows.push({ id: 'disk', title: 'Disk space', state: 'look', what: `A disk is getting full: ${list}.`, fix: 'Plan to free space soon.' });
    else rows.push({ id: 'disk', title: 'Disk space', state: 'ok', what: `Disks have room: ${list}.`, fix: '' });
  }

  // tmux, the program that keeps sessions alive.
  rows.push(r.tmux.installed
    ? { id: 'tmux', title: 'tmux (keeps sessions alive)', state: 'ok', what: `tmux is installed; CodeWorks lists ${r.tmux.sessions} session${r.tmux.sessions === 1 ? '' : 's'}.`, fix: '' }
    : { id: 'tmux', title: 'tmux (keeps sessions alive)', state: 'broken', what: 'tmux is not installed, so sessions cannot start.', fix: apt ? 'Install tmux (for example: sudo apt install tmux).' : "Install tmux with this server's package manager." });

  // Claude Code. The version is the one CodeWorks already read; this check runs no command, so a missing answer is "can't tell"
  // unless the program is really not on this server.
  if (!r.claude.version && !r.claude.found) rows.push({ id: 'claude', title: 'Claude Code', state: 'broken', what: 'Claude Code was not found on this server.', fix: "Install Claude Code, or check that the claude program is on this server's path." });
  else if (!r.claude.version) rows.push({ id: 'claude', title: 'Claude Code', state: 'unknown', what: "Claude Code is installed, but its version hasn't been read yet (CodeWorks reads it now and then).", fix: 'Press Check again in a minute.' });
  else if (r.claude.state === 'newer') rows.push({ id: 'claude', title: 'Claude Code', state: 'look', what: `Claude Code ${r.claude.version} is newer than the ${r.claude.tested ?? 'tested'} version this CodeWorks was tested with.`, fix: 'Most things keep working; if something in CodeWorks looks wrong after a Claude Code update, say so when you ask for help.' });
  else rows.push({ id: 'claude', title: 'Claude Code', state: 'ok', what: `Claude Code ${r.claude.version} is installed${r.claude.state === 'tested' ? ', the version this CodeWorks was tested with' : ''}.`, fix: '' });

  // Chrome for the Browser window.
  if (r.chrome.chrome && r.chrome.screen) rows.push({ id: 'chrome', title: 'Chrome (Browser window)', state: 'ok', what: 'Chrome and the invisible screen are installed.', fix: '' });
  else if (!r.chrome.chrome) rows.push({ id: 'chrome', title: 'Chrome (Browser window)', state: 'look', what: "Chrome isn't installed, so the Browser window can't open.", fix: 'Only needed for the Browser window. Install it if you want that window.' });
  else rows.push({ id: 'chrome', title: 'Chrome (Browser window)', state: 'look', what: 'Chrome is installed but the invisible screen program (Xvfb) is not; Chrome will run without a screen.', fix: 'Install xvfb if some sites refuse the Browser window.' });

  // Services.
  const stopped = Object.entries(r.services).filter(([, s]) => s.installed && s.state === 'stopped');
  const down = stopped.filter(([, s]) => s.enabled !== false).map(([n]) => n);
  const off = stopped.filter(([, s]) => s.enabled === false).map(([n]) => n);
  const unknownAll = Object.values(r.services).every((s) => s.state === null);
  if (unknownAll) rows.push({ id: 'services', title: 'Services', state: 'unknown', what: "This server doesn't report which services run.", fix: '' });
  else if (down.length) rows.push({ id: 'services', title: 'Services', state: 'broken', what: `Installed and set to run, but not running: ${down.join(', ')}.${off.length ? ` Also installed but not enabled: ${off.join(', ')}.` : ''}`, fix: sysctl ? 'Start them (for example: sudo systemctl start <name>) and look at their logs if they stop again.' : "Start them with this server's service manager and look at their logs if they stop again." });
  else if (off.length) rows.push({ id: 'services', title: 'Services', state: 'look', what: `Installed but not enabled, and not running: ${off.join(', ')}.`, fix: 'Fine if you turned them off on purpose; otherwise enable and start them.' });
  else rows.push({ id: 'services', title: 'Services', state: 'ok', what: `Running: ${Object.entries(r.services).filter(([, s]) => s.state === 'running').map(([n]) => n).join(', ') || 'none of the watched ones are installed'}.`, fix: '' });

  // The tunnel (how a client reaches a rented server).
  if (!r.tunnel.installed) rows.push({ id: 'tunnel', title: 'Cloudflare tunnel', state: 'na', what: 'This server has no tunnel service, so there is nothing to check.', fix: '' });
  else if (r.tunnel.state === 'running') rows.push({ id: 'tunnel', title: 'Cloudflare tunnel', state: 'ok', what: 'The tunnel service is running.', fix: '' });
  else if (r.tunnel.state === 'stopped') rows.push({ id: 'tunnel', title: 'Cloudflare tunnel', state: 'broken', what: 'The tunnel service is not running, so this server cannot be reached from outside.', fix: sysctl ? 'Start it (sudo systemctl start codeworks-cloudflared) and tell whoever runs the server if it stops again.' : "Start the tunnel service with this server's service manager and tell whoever runs the server if it stops again." });
  else rows.push({ id: 'tunnel', title: 'Cloudflare tunnel', state: 'unknown', what: "Couldn't tell whether the tunnel service runs.", fix: '' });

  // Security updates.
  const u = updatesIn(r.updatesText);
  const secWords = u && u.security > 0 ? `; ${u.security} of them security` : '';
  const applyIt = apt ? 'Apply them (sudo apt update && sudo apt upgrade) at a quiet time.' : "Apply them with this server's package manager at a quiet time.";
  if (r.rebootRequired) rows.push({ id: 'updates', title: 'Security updates', state: 'look', what: `A restart of the server is waiting for updates${u ? `; ${u.pending} update${u.pending === 1 ? '' : 's'} pending${secWords.replace('; ', ', ')}` : ''}.`, fix: 'Restart the server at a quiet time.' });
  else if (!u) rows.push({ id: 'updates', title: 'Security updates', state: 'unknown', what: "Couldn't read whether updates are waiting (this server doesn't keep that note).", fix: '' });
  else if (u.security > 0) rows.push({ id: 'updates', title: 'Security updates', state: 'look', what: `${u.security} security update${u.security === 1 ? ' is' : 's are'} waiting (${u.pending} updates in all).`, fix: applyIt });
  else rows.push({ id: 'updates', title: 'Security updates', state: 'ok', what: `No security update is waiting (${u.pending} other update${u.pending === 1 ? '' : 's'}).`, fix: '' });

  // Backups: the server can't see them.
  rows.push({ id: 'backups', title: 'Backups', state: 'unknown', what: "Backups can't be seen from inside this server.", fix: 'Ask whoever runs this server whether backups are on and when the last one was made.' });
  return rows;
}

/** What the page says is not checked, so a green row is not read as "all is well". */
export const NOT_CHECKED = [
  'whether the sites and databases on this server work, only that their services run',
  'anything outside this server: its network, the tunnel on the far side, backups',
  'whether Claude is signed in, or any account or usage matter',
  'what is inside any project',
];
