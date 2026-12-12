import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { CLAUDE_DIR } from '../../config.js';
import { BOXES_DIR } from './boxes.js';
import { hostKeyFingerprint, publicKey } from './keys.js';
import { claudeFoundDetail, preparedFile, readPrepared, targetOf, type PreparedRecord } from './manager.js';
import { BoxOffLimits, HostUnreachable, RemoteCommandError, type SshBox, type SshTarget } from './ssh.js';
import { boxName, owner, ownerPossessive } from '../../lib/owner.js';
import { isClean } from '../../profile/index.js';

/**
 * Prepare box (as changed by the one-way revision): checks a box step by step and
 * copies the owner's standing rules to it, and only then lets CodeWorks connect to it by itself (prepared.json, read by
 * remote/manager.ts). Every step is recorded as passed or failed with what it found in plain words, and how to fix a
 * failure. One-way: every command goes through SshBox.run (quoted argv; the rules text on stdin to a fixed script), and
 * nothing is set up on the box that could reach this server: no hooks, no report port, no forward.
 */

export type StepState = 'passed' | 'failed' | 'skipped' | 'note';

export interface PrepareStep {
  /** Stable name: connect, user, shell, tmux, claude, clock, linger, rules (and listChanged, added by the route). */
  id: StepId;
  /** What the step checks, as shown in Settings. */
  title: string;
  state: StepState;
  /** What was found, in plain words, and how to fix it when it failed. */
  detail: string;
}

export type StepId = 'connect' | 'user' | 'shell' | 'tmux' | 'claude' | 'clock' | 'linger' | 'rules' | 'listChanged';

export interface PrepareResult {
  /** Steps connect, user, shell, tmux and rules passed, so prepared.json was written. */
  prepared: boolean;
  /** When it finished (ms). */
  at: number;
  /**
   * Not prepared by this run, but the box stays prepared from an earlier run at the same target (finish): this run
   * failed only because the box couldn't be reached, or the rules file changed on the box while it was written, or
   * CodeWorks sessions are running on the box (sessionsKept).
   */
  kept: boolean;
  /**
   * How many CodeWorks sessions were running on the box when a required step failed for a reason other than reaching
   * it: the connection (and prepared.json, if there was one) were kept so as not to cut them off. Absent otherwise.
   */
  sessionsKept?: number;
  /** user@address:sshPort it ran against. */
  target: string;
  steps: PrepareStep[];
}

/** The steps that must pass for the box to count as prepared; the others are reported but don't hold it back. */
export const REQUIRED_STEPS: readonly StepId[] = ['connect', 'user', 'shell', 'tmux', 'rules'];

/**
 * The required steps of this edition: the same in both. The clean edition's owner may have no Lanes section (or no
 * ~/.claude/CLAUDE.md at all), but the copy then still writes the one-way note, the only safety text a clean box gets, so
 * a box whose copy failed (a link on the box, a write that failed, an unreadable file here) isn't prepared.
 */
export function requiredSteps(): readonly StepId[] {
  return REQUIRED_STEPS;
}

const titles = (): Record<StepId, string> => ({
  connect: 'Connect to the box',
  user: 'The account isn\'t root',
  shell: 'The account\'s login shell is a POSIX shell',
  tmux: 'tmux 3.2 or newer',
  claude: 'Claude Code is installed',
  clock: `The clock matches ${boxName()}'s`,
  linger: 'Sessions keep running with nobody signed in (linger)',
  rules: isClean() ? 'Your standing rules copied to the box' : `${ownerPossessive()} standing rules copied to the box`,
  listChanged: 'The box stayed as it was in Settings while this ran',
});

/** The oldest tmux CodeWorks' commands work with (control mode and the format fields it reads). */
const MIN_TMUX: [number, number] = [3, 2];
/** How far the box's clock may be from this server's. */
export const MAX_CLOCK_SKEW_S = 30;

/**
 * The login shells CodeWorks' commands are written for. SSH hands every command to the account's login shell, and shJoin
 * (remote/quote.ts) quotes each word for a POSIX shell; fish or tcsh read those quotes differently.
 */
export const POSIX_SHELLS: readonly string[] = ['sh', 'bash', 'dash', 'zsh', 'ksh'];

/** Around the copy of the rules in the box user's ~/.claude/CLAUDE.md; a later Prepare box replaces what is between. */
export const rulesBegin = (): string => `<!-- codeworks: ${ownerPossessive()} standing rules (copied from ${boxName()} by Prepare box) -->`;
export const RULES_END = '<!-- codeworks: end of rules -->';
/** The headings of the sections copied from the file, by how they start (the full headings are read at run time). */
export const RULE_HEADINGS: readonly string[] = ['## Lanes'];

/**
 * The clean edition's one-way note, always copied there: CodeWorks reaches into the box, never the other way, and a Claude
 * on the box keeps it so. Generic: it names no place.
 */
export function oneWayNote(): string {
  return [
    '## One way: this box never reaches back (copied by CodeWorks\' Prepare box)',
    '',
    'CodeWorks runs on another server and reaches into this box over SSH. Nothing on this box connects back to it.',
    '',
    `- Never connect from this box to the CodeWorks server, or to any other machine on the network or tailnet (SSH, web,`,
    `  databases, file shares), unless ${owner()} names it in the current conversation.`,
    `- Never set up a tunnel, a port forward or a key that would let this box reach the CodeWorks server.`,
    `- If a task seems to need another machine, stop and tell ${owner()} in one line.`,
  ].join('\n');
}

export interface PrepareDeps {
  /** The box's SshBox (remote/connections.ts). */
  ssh: Pick<SshBox, 'ensureConnected' | 'run'> & Partial<Pick<SshBox, 'disconnect'>>;
  /** Where prepared.json goes (DATA_DIR/boxes). */
  boxesDir?: string;
  /** This server's ~/.claude/CLAUDE.md (tests pass invented text). */
  readRules?: () => Promise<string>;
  /** The host key CodeWorks learned for the box (keys.ts hostKeyFingerprint; tests pass a fake). */
  fingerprint?: (box: SshTarget) => Promise<string | null>;
  now?: () => number;
  /** Called after each step, so Settings can show the steps as they come in. */
  onStep?: (steps: PrepareStep[]) => void;
  /**
   * How many CodeWorks sessions run on this box now (the route counts Sessions' names mapped to it). With any, a failed
   * re-run keeps the connection and prepared.json rather than cut them off (finish). Absent: none.
   */
  sessionsOnBox?: () => number;
}

/** Run Prepare box against one box. Never throws for anything the box does; each problem is a failed step. */
export async function prepareBox(box: SshTarget, deps: PrepareDeps): Promise<PrepareResult> {
  const now = deps.now ?? Date.now;
  const steps: PrepareStep[] = [];
  /** Failed steps that failed only because the box couldn't be reached, or the rules file changed under the copy. */
  const reachOnly = new Set<StepId>();
  const record = (id: StepId, state: StepState, detail: string, onlyReaching = false) => {
    steps.push({ id, title: titles()[id], state, detail });
    if (state === 'failed' && onlyReaching) reachOnly.add(id);
    deps.onStep?.(steps.map((s) => ({ ...s })));
  };
  const skipRest = (ids: StepId[], why: string) => { for (const id of ids) record(id, 'skipped', why); };

  // 1. Connect. The first connect learns the box's host key (StrictHostKeyChecking=accept-new, ssh.ts masterArgs).
  try {
    await deps.ssh.ensureConnected();
    const fp = await (deps.fingerprint ?? ((b: SshTarget) => hostKeyFingerprint(b)))(box).catch(() => null);
    record('connect', 'passed', `Connected as ${box.user}@${box.address}${box.sshPort !== 22 ? ` (SSH port ${box.sshPort})` : ''}. `
      + (fp
        ? `The box's host key is ${fp}. To be sure it is the right box, run "ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub" on the box: it should print the same SHA256 text.`
        : 'CodeWorks couldn\'t read the host key it learned for the box.'));
  } catch (e) {
    record('connect', 'failed', connectFailure(box, e), onlyUnreachable(e));
    skipRest(['user', 'shell', 'tmux', 'claude', 'clock', 'linger', 'rules'], 'Not checked: CodeWorks couldn\'t connect to the box.');
    return finish(box, steps, reachOnly, deps, now());
  }

  // 2. Not root.
  let isRoot = false;
  try {
    const uid = (await deps.ssh.run(['id', '-u'])).trim();
    const name = (await deps.ssh.run(['id', '-u', '-n']).catch(() => '')).trim();
    isRoot = uid === '0';
    if (isRoot) record('user', 'failed', `CodeWorks is signed in as root (user id 0). Use a normal account on the box: change User in this box's settings and put the key line in that account's ~/.ssh/authorized_keys instead.`);
    else if (!/^\d+$/.test(uid)) record('user', 'failed', `The box didn't answer with a user id ("${short(uid)}").`);
    else record('user', 'passed', `Signed in as ${name || box.user} (user id ${uid}), a normal account.`);
  } catch (e) { record('user', 'failed', commandFailure('id', e), e instanceof HostUnreachable); }

  // 3. The login shell: SSH hands each command to it, quoted for a POSIX shell (remote/quote.ts).
  let shellOk = false;
  try {
    const out = (await deps.ssh.run(['sh', '-c', 'getent passwd "$(id -un)" | cut -d: -f7'])).trim();
    const name = path.posix.basename(out);
    shellOk = !!out && POSIX_SHELLS.includes(name);
    if (shellOk) record('shell', 'passed', `The account's login shell is ${out}.`);
    else if (!out) record('shell', 'failed', `The box didn't say which login shell ${box.user} has (getent passwd gave nothing). CodeWorks needs it to be sh, bash, dash, zsh or ksh. Check it on the box with: getent passwd ${box.user}`);
    else record('shell', 'failed', shellWrong(box, short(out)));
  } catch (e) { record('shell', 'failed', commandFailure('the login shell (getent)', e), e instanceof HostUnreachable); }

  // 4. tmux.
  try {
    const out = (await deps.ssh.run(['tmux', '-V'])).trim();
    const v = tmuxVersion(out);
    if (v === 'unknown') record('tmux', 'failed', `The box's tmux answered "${short(out)}", which isn't a version CodeWorks can read. Install tmux ${MIN_TMUX.join('.')} or newer.`);
    else if (v === 'dev' || v[0] > MIN_TMUX[0] || (v[0] === MIN_TMUX[0] && v[1] >= MIN_TMUX[1])) record('tmux', 'passed', `${out}.`);
    else record('tmux', 'failed', `The box has ${out}; CodeWorks needs ${MIN_TMUX.join('.')} or newer. Update it with the box's package manager (on Ubuntu or Debian: sudo apt install tmux), or upgrade the box.`);
  } catch (e) { record('tmux', 'failed', commandFailure('tmux', e, 'tmux isn\'t installed on the box. Install it (on Ubuntu or Debian: sudo apt install tmux), then press Prepare box again.'), e instanceof HostUnreachable); }

  // 5. Claude Code, found the way CodeWorks will start it (the PATH of a command run over SSH). Reported, never blocking:
  //    The owner signs Claude in on the box himself, and may do it after preparing.
  try {
    const out = (await deps.ssh.run(['sh', '-c', 'command -v claude && claude --version'])).trim().split('\n').map((l) => l.trim()).filter(Boolean);
    record('claude', 'passed', claudeFoundDetail(out[0] ?? 'claude', out[1]));
  } catch (e) {
    record('claude', 'failed', commandFailure('claude', e, claudeMissing(box)), e instanceof HostUnreachable);
  }

  // 6. The clock: the box's time against this server's at the middle of the round trip.
  try {
    const sent = now();
    const out = (await deps.ssh.run(['date', '+%s'])).trim();
    const mid = (sent + now()) / 2 / 1000;
    if (!/^\d+$/.test(out)) record('clock', 'failed', `The box's date command answered "${short(out)}" instead of a time.`);
    else {
      const skew = Math.round(Number(out) - mid);
      const said = skew === 0 ? `the same as ${boxName()}'s` : `${Math.abs(skew)} seconds ${skew > 0 ? 'ahead of' : 'behind'} ${boxName()}'s`;
      if (Math.abs(skew) <= MAX_CLOCK_SKEW_S) record('clock', 'passed', `The box's clock is ${said}.`);
      else record('clock', 'failed', `The box's clock is ${said} (at most ${MAX_CLOCK_SKEW_S} seconds is fine). Turn on time sync on the box: sudo timedatectl set-ntp true.`);
    }
  } catch (e) { record('clock', 'failed', commandFailure('date', e)); }

  // 7. Linger: without it, the box's systemd ends the user's tmux (and the Claude sessions in it) when the last login ends.
  try {
    const out = (await deps.ssh.run(['sh', '-c', 'loginctl show-user "$(id -un)" -p Linger'])).trim();
    if (/^Linger=yes$/m.test(out)) record('linger', 'passed', 'Linger is on: the box keeps the sessions running when nobody is signed in.');
    else record('linger', 'failed', lingerOff(box));
  } catch (e) {
    // loginctl says the user "is not logged in or lingering" when linger is off and it sees no login.
    if (e instanceof RemoteCommandError && /not logged in|lingering/i.test(e.stderr)) record('linger', 'failed', lingerOff(box));
    else record('linger', 'failed', commandFailure('loginctl', e, 'The box has no loginctl (it may not use systemd), so CodeWorks can\'t tell whether its sessions keep running after the last sign-in ends.'));
  }

  // 8. The owner's standing rules into the box user's ~/.claude/CLAUDE.md, between the markers.
  if (isRoot) record('rules', 'skipped', 'Not copied: CodeWorks changes nothing on a box it is signed in to as root.');
  else if (!shellOk) record('rules', 'skipped', 'Not copied: CodeWorks writes nothing on the box until its login shell is one its commands are written for (see the login shell step).');
  else {
    try { record('rules', 'passed', await copyRules(deps)); } catch (e) { record('rules', 'failed', (e as Error).message, e instanceof RulesFailure && e.onlyReaching); }
  }

  return finish(box, steps, reachOnly, deps, now());
}

/** Added to a failed step when the box stays prepared from an earlier run (finish). */
export const KEPT_NOTE = 'Nothing on the box was found wrong, so it stays prepared from its earlier run and CodeWorks keeps its connection to it. Press Prepare box again to finish this run\'s checks.';

/** The steps without KEPT_NOTE: the route takes it off when the list changed under the run, so nothing was kept. */
export function withoutKeptNote(steps: PrepareStep[]): PrepareStep[] {
  return steps.map((s) => (s.detail.includes(KEPT_NOTE) ? { ...s, detail: s.detail.replace(` ${KEPT_NOTE}`, '').replace(KEPT_NOTE, '').trim() } : s));
}

/** The note the route adds when the box was edited in Settings, or taken off the list, while Prepare box ran. */
export function listChangedStep(removed: boolean): PrepareStep {
  return {
    id: 'listChanged',
    title: titles().listChanged,
    state: 'note',
    detail: removed
      ? 'The box was taken off the list in Settings while Prepare box ran, so it isn\'t prepared, and nothing was kept for it.'
      : 'The box\'s address, user or SSH port was changed in Settings while Prepare box ran, so this run doesn\'t count for it: it isn\'t prepared. Press Prepare box again to check the box as it is now.',
  };
}

function shellWrong(box: SshTarget, shell: string): string {
  return `${box.user}'s login shell on the box is ${shell}. CodeWorks sends its commands quoted for a POSIX shell (sh, bash, dash, zsh or ksh), and this one reads those quotes differently, so a command could do something other than what was sent. `
    + `Change the account's login shell to bash on the box: sudo chsh -s /bin/bash ${box.user} (your own terminal can still start ${shell.split('/').pop()} from ~/.bashrc). Then press Prepare box again.`;
}

/** Added to each failed required step when CodeWorks sessions on the box kept the connection (finish). */
export function sessionsKeptNote(n: number, stillPrepared: boolean): string {
  return `Kept: ${n} CodeWorks session${n === 1 ? ' is' : 's are'} running there, so CodeWorks keeps its connection to the box${stillPrepared ? ' and it stays prepared from its earlier run' : ''} rather than cut ${n === 1 ? 'it' : 'them'} off. Fix the step and prepare again.`;
}

/**
 * Write prepared.json when the required steps passed. Otherwise remove it and end the connection, unless the box was
 * already prepared at this same target and this run found nothing wrong on it: every required step that didn't pass
 * failed only because the box couldn't be reached (or the rules file changed on the box while it was being written).
 * A box that is down for a moment, or a re-run that raced an edit on the box, then stays prepared and connected, and
 * the failed steps say so. And a re-run never cuts off running sessions: when the connect passed and CodeWorks sessions
 * run on the box (deps.sessionsOnBox), a failed step still counts as failed, but the connection and prepared.json stay,
 * and the failed steps say so (sessionsKeptNote).
 */
async function finish(box: SshTarget, steps: PrepareStep[], reachOnly: ReadonlySet<StepId>, deps: PrepareDeps, at: number): Promise<PrepareResult> {
  const stateOf = (id: StepId) => steps.find((s) => s.id === id)?.state;
  const required = requiredSteps();
  const prepared = required.every((id) => stateOf(id) === 'passed');
  const boxesDir = deps.boxesDir ?? BOXES_DIR;
  const file = preparedFile(box.id, boxesDir);
  const target = targetOf(box);
  const inconclusive = !prepared && required.every((id) => stateOf(id) !== 'failed' || reachOnly.has(id));
  if (inconclusive && readPrepared(box.id, boxesDir)?.target === target) {
    for (const s of steps) if (s.state === 'failed' && reachOnly.has(s.id) && required.includes(s.id)) s.detail += ` ${KEPT_NOTE}`;
    return { prepared, kept: true, at, target, steps };
  }
  const sessions = !prepared && stateOf('connect') === 'passed' ? (deps.sessionsOnBox?.() ?? 0) : 0;
  if (sessions > 0) {
    const stillPrepared = readPrepared(box.id, boxesDir)?.target === target;
    const note = sessionsKeptNote(sessions, stillPrepared);
    for (const s of steps) if (s.state === 'failed' && required.includes(s.id)) s.detail += ` ${note}`;
    return { prepared, kept: stillPrepared, sessionsKept: sessions, at, target, steps };
  }
  if (prepared) {
    const rec: PreparedRecord = { target, at, steps };
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.chmodSync(path.dirname(file), 0o700);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(rec, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, file);
  } else {
    fs.rmSync(file, { force: true });
    // Not prepared: CodeWorks doesn't hold a connection to it (remote/manager.ts connects prepared boxes only).
    await deps.ssh.disconnect?.().catch(() => undefined);
  }
  return { prepared, kept: false, at, target, steps };
}

/** tmux -V: "tmux 3.4", "tmux 3.3a", "tmux next-3.6", "tmux master" (a build from tmux's own source: taken as new). */
export function tmuxVersion(out: string): [number, number] | 'dev' | 'unknown' {
  const m = /^tmux\s+(?:next-)?(\d+)\.(\d+)/.exec(out.trim());
  if (m) return [Number(m[1]), Number(m[2])];
  return /^tmux\s+(master|next)\b/.test(out.trim()) ? 'dev' : 'unknown';
}

/**
 * Claude Code's installer puts it in ~/.local/bin, which is often on the PATH of a terminal only. A command run over SSH
 * (as CodeWorks starts Claude) reads neither ~/.profile nor the part of ~/.bashrc after its "not interactive: stop" line,
 * but bash does read the top of ~/.bashrc for it.
 */
function claudeMissing(box: SshTarget): string {
  return `Claude Code wasn't found on the PATH that commands run over SSH get. Install it on the box as ${box.user} and sign it in there yourself. `
    + 'If it is installed in ~/.local/bin (where its installer puts it), that folder is probably only on your terminal\'s PATH. '
    + 'You can add ~/.local/bin to the PATH for commands run over SSH: put the line export PATH="$HOME/.local/bin:$PATH" at the very top of ~/.bashrc on the box (a line in ~/.profile alone isn\'t enough, since commands run over SSH don\'t read that file). '
    + 'That works when the account\'s shell is bash, as it is by default on Debian and Ubuntu boxes. '
    + `Or link it in system-wide, which works whatever the account's shell: sudo ln -s /home/${box.user}/.local/bin/claude /usr/local/bin/claude. Then press Prepare box again.`;
}

/** A connect that failed only because the box couldn't be reached: not a refused key, a changed host key or a refused box. */
function onlyUnreachable(e: unknown): boolean {
  if (!(e instanceof HostUnreachable)) return false;
  return !/Permission denied|publickey|IDENTIFICATION HAS CHANGED|Host key verification failed|host key .* changed/i.test(e.detail);
}

function lingerOff(box: SshTarget): string {
  return `Linger is off for ${box.user}: when nobody is signed in to the box, it may end that account's tmux and the Claude sessions in it. Turn it on by running this on the box once: sudo loginctl enable-linger ${box.user}`;
}

function short(s: string): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > 80 ? `${one.slice(0, 80)}…` : one;
}

/** Why the connect failed, in plain words, with what to do about it. */
function connectFailure(box: SshTarget, e: unknown): string {
  if (e instanceof BoxOffLimits) return e.message;
  const raw = e instanceof HostUnreachable ? e.detail : (e as Error)?.message ?? String(e);
  if (/Permission denied|publickey/i.test(raw)) {
    return `The box refused CodeWorks' key ("${short(raw)}"). Put the key line shown above in ${box.user}'s ~/.ssh/authorized_keys on the box (one line, exactly as shown), then press Prepare box again.`;
  }
  if (/IDENTIFICATION HAS CHANGED|Host key verification failed|host key .* changed/i.test(raw)) {
    return `The box answered with a different host key than the one CodeWorks learned the first time ("${short(raw)}"). That happens when the box was reinstalled, or when something else answers at that address. CodeWorks refuses to connect until the old key is removed from its list on ${boxName()}.`;
  }
  if (/Connection refused/i.test(raw)) return `Nothing answered SSH at ${box.address} port ${box.sshPort} ("${short(raw)}"). Check that the SSH server runs on the box (sudo systemctl status ssh) and that the port is right.`;
  if (/timed out|No route|unreachable|Could not resolve/i.test(raw)) return `CodeWorks couldn't reach ${box.address} ("${short(raw)}"). Check that the box is on and on the network, and that the address is right.`;
  return `CodeWorks couldn't connect: ${short(raw) || 'no reason given'}.`;
}

/** A command's failure, in plain words. `missing`: what to say when the program isn't on the box (exit 127). */
function commandFailure(what: string, e: unknown, missing?: string): string {
  if (e instanceof HostUnreachable) return `The connection dropped while checking ${what} (${short(e.detail)}). Press Prepare box again.`;
  if (e instanceof RemoteCommandError) {
    if (e.exitCode === 127 && missing) return missing;
    return `${what} failed on the box (exit ${e.exitCode})${e.stderr.trim() ? `: ${short(e.stderr)}` : ''}.`;
  }
  return `${what}: ${short((e as Error)?.message ?? String(e))}`;
}

/**
 * What Prepare box copies to a box: every section of the CLAUDE.md whose heading starts with one of RULE_HEADINGS
 * ("## Lanes"), each from its heading up to the next "## " heading, in the order they come in the file, as they are (the
 * clean edition puts the one-way note first). Throws, in plain words, when the home edition's file has none.
 */
export function standingRules(claudeMd: string): string {
  const lines = claudeMd.replace(/\r\n/g, '\n').split('\n');
  const parts: string[] = [];
  const found = new Set<string>();
  lines.forEach((l, start) => {
    const prefix = RULE_HEADINGS.find((p) => l.startsWith(p));
    if (!prefix) return;
    found.add(prefix);
    let end = lines.findIndex((x, i) => i > start && x.startsWith('## '));
    if (end < 0) end = lines.length;
    parts.push(lines.slice(start, end).join('\n').trim());
  });
  // The clean edition copies what the file has: a Lanes section is the home edition's own rule, not a clean owner's.
  if (!isClean()) {
    for (const prefix of RULE_HEADINGS) {
      if (!found.has(prefix)) throw new Error(`The "${prefix}" section wasn't found in ~/.claude/CLAUDE.md on ${boxName()}, so nothing was copied. Its heading must start with "${prefix}".`);
    }
  }
  const text = (isClean() ? [oneWayNote(), ...parts] : parts).join('\n\n');
  if (text.includes(rulesBegin()) || text.includes(RULES_END)) throw new Error(`The rules in ~/.claude/CLAUDE.md on ${boxName()} contain CodeWorks' own copy markers, so they weren't copied.`);
  return text;
}

/**
 * The box's CLAUDE.md with the rules put between the markers: an earlier copy between the same markers is replaced (and
 * any further copies dropped), everything else stays as it was; with no copy yet the block goes at the end. Throws when
 * the start marker is there without an end marker after it, or an end marker stands anywhere outside a start/end pair
 * (before the first copy, between copies or after the last), since replacing then could swallow the owner's own text.
 */
export function mergeRules(existing: string | null, rules: string): string {
  const block = `${rulesBegin()}\n${rules.trim()}\n${RULES_END}`;
  const text = existing ?? '';
  const first = text.indexOf(rulesBegin());
  if (first < 0) {
    if (text.includes(RULES_END)) throw new Error(`~/.claude/CLAUDE.md on the box has CodeWorks' end-of-rules marker without its start marker. Remove the line "${RULES_END}" there, then press Prepare box again.`);
    if (!text) return `${block}\n`;
    return `${text}${text.endsWith('\n') ? '' : '\n'}\n${block}\n`;
  }
  const stray = `~/.claude/CLAUDE.md on the box has an extra end-of-rules marker. Remove the stray line "${RULES_END}" there, then press Prepare box again.`;
  let out = text.slice(0, first);
  if (out.includes(RULES_END)) throw new Error(stray);
  let rest = text.slice(first);
  let placed = false;
  while (rest.startsWith(rulesBegin())) {
    const end = rest.indexOf(RULES_END);
    if (end < 0) throw new Error(`~/.claude/CLAUDE.md on the box has CodeWorks' start-of-rules marker without its end marker, so CodeWorks can't tell where its copy ends. Fix it by hand (add the line "${RULES_END}" where the copy ends, or remove the start marker), then press Prepare box again.`);
    rest = rest.slice(end + RULES_END.length);
    if (!placed) { out += block; placed = true; } else rest = rest.replace(/^\n/, '');
    const next = rest.indexOf(rulesBegin());
    if (next < 0) break;
    const between = rest.slice(0, next);
    if (between.includes(RULES_END)) throw new Error(stray);
    out += between;
    rest = rest.slice(next);
  }
  if (rest.includes(RULES_END)) throw new Error(stray);
  return out + rest;
}

/**
 * Reads the box user's ~/.claude/CLAUDE.md: "none" when there is none, "other" when it is something other than a plain
 * file (a link, a folder), else "file" on the first line and the file's text after it.
 */
export const READ_SCRIPT = [
  'f="$HOME/.claude/CLAUDE.md"',
  'if [ -L "$f" ]; then echo other',
  'elif [ -f "$f" ]; then echo file; cat -- "$f"',
  'elif [ -e "$f" ]; then echo other',
  'else echo none; fi',
].join('\n');

/**
 * Writes stdin as the box user's ~/.claude/CLAUDE.md, atomically (a temporary file in the same folder, then mv), making
 * ~/.claude 0700 when it is new. $1 is the SHA-256 of the file CodeWorks read (or "none"): if the file changed since,
 * nothing is written, so an edit made on the box in between is never lost. A file that was there keeps its mode.
 */
export const WRITE_SCRIPT = [
  'set -eu',
  'umask 077',
  'd="$HOME/.claude"; f="$d/CLAUDE.md"',
  '[ -d "$d" ] || mkdir -m 700 -- "$d"',
  'if [ -L "$f" ] || { [ -e "$f" ] && [ ! -f "$f" ]; }; then echo "~/.claude/CLAUDE.md is not a plain file" >&2; exit 3; fi',
  'if [ -f "$f" ]; then now=$(sha256sum < "$f" | cut -d " " -f 1); else now=none; fi',
  'if [ "$now" != "$1" ]; then echo "~/.claude/CLAUDE.md changed on the box while CodeWorks was copying the rules" >&2; exit 4; fi',
  't=$(mktemp "$d/.CLAUDE.md.codeworks.XXXXXX")',
  'trap \'rm -f -- "$t"\' EXIT',
  'cat > "$t"',
  'if [ -f "$f" ]; then chmod "$(stat -c %a -- "$f")" "$t"; fi',
  'mv -f -- "$t" "$f"',
  'trap - EXIT',
].join('\n');

async function defaultReadRules(): Promise<string> {
  return await fs.promises.readFile(path.join(CLAUDE_DIR, 'CLAUDE.md'), 'utf8');
}

/** Step 7's failure. `onlyReaching`: the box couldn't be reached, or its file changed while the copy was written. */
class RulesFailure extends Error {
  constructor(message: string, readonly onlyReaching: boolean, cause: unknown) { super(message, { cause }); }
}

/** What the copy holds, in words ("the one-way note and your Lanes sections as they are"). */
export function rulesCopied(source: string): string {
  if (!isClean()) return 'your Lanes sections as they are';
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const parts = ['the one-way note'];
  if (lines.some((l) => RULE_HEADINGS.some((p) => l.startsWith(p)))) parts.push('your Lanes sections as they are');
  return parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** Step 7: copy the rules; returns the passed detail, throws with the failed one. */
async function copyRules(deps: PrepareDeps): Promise<string> {
  let source: string;
  try { source = await (deps.readRules ?? defaultReadRules)(); } catch (e) {
    // The clean edition's owner may have no ~/.claude/CLAUDE.md at all: the box then gets the one-way note alone.
    if (isClean() && (e as NodeJS.ErrnoException)?.code === 'ENOENT') source = '';
    else throw new Error(`CodeWorks couldn't read ~/.claude/CLAUDE.md on ${boxName()} (${short((e as Error).message)}), so nothing was copied.`, { cause: e });
  }
  const rules = standingRules(source);
  let read: string;
  try { read = await deps.ssh.run(['sh', '-c', READ_SCRIPT]); } catch (e) { throw new RulesFailure(commandFailure('reading ~/.claude/CLAUDE.md', e), e instanceof HostUnreachable, e); }
  const nl = read.indexOf('\n');
  const kind = (nl < 0 ? read : read.slice(0, nl)).trim();
  if (kind === 'other') throw new Error('~/.claude/CLAUDE.md on the box is a link or a folder, not a plain file. CodeWorks won\'t replace it: make it a plain file, then press Prepare box again.');
  if (kind !== 'file' && kind !== 'none') throw new Error(`The box answered "${short(kind)}" when CodeWorks read ~/.claude/CLAUDE.md.`);
  const existing = kind === 'file' ? read.slice(nl + 1) : null;
  const next = mergeRules(existing, rules);
  if (existing === next) return `The copy of your rules (${rulesCopied(source)}) in ~/.claude/CLAUDE.md on the box is already up to date.`;
  const was = existing === null ? 'none' : createHash('sha256').update(existing, 'utf8').digest('hex');
  try { await deps.ssh.run(['sh', '-c', WRITE_SCRIPT, 'codeworks-prepare', was], { input: next }); } catch (e) {
    // Exit 4: WRITE_SCRIPT found the file changed since it was read, and wrote nothing.
    throw new RulesFailure(commandFailure('writing ~/.claude/CLAUDE.md', e), e instanceof HostUnreachable || (e instanceof RemoteCommandError && e.exitCode === 4), e);
  }
  const had = existing?.includes(rulesBegin());
  return `${had ? 'Replaced the earlier copy of' : 'Copied'} your rules ${had ? 'in' : 'into'} ~/.claude/CLAUDE.md on the box, between CodeWorks' markers: ${rulesCopied(source)}. The rest of that file was left as it was.`;
}

/* ---------------- the key line ---------------- */

export interface KeyLine {
  /** The line to put in the box user's ~/.ssh/authorized_keys. */
  line: string;
  /** This server's address toward the box (the from="..." part), or null when it couldn't be worked out. */
  from: string | null;
  /** Said with the line when `from` is a placeholder. */
  note: string | null;
}

/** Stands in for this server's address when the route toward the box couldn't be worked out. */
export const FROM_PLACEHOLDER = `${boxName().toUpperCase().replace(/\s+/g, '-')}-ADDRESS`;

export interface KeyLineDeps {
  publicKey?: () => Promise<string>;
  /** This server's own address on the way to this IP (`ip -o route get`'s src), or null. */
  sourceFor?: (ip: string) => Promise<string | null>;
  lookup?: (host: string) => Promise<string[]>;
}

/**
 * `restrict,from="<this server's address toward the box>" <CodeWorks' public key>`: restrict turns off every kind of
 * forwarding and the terminal for the key, and from="..." lets it in only from this server. The address is the one
 * this server sends from on its way to the box (`ip -o route get <box address>`, its src), since a box sees this server by
 * that address. With no route, it can't be guessed: the line carries FROM_PLACEHOLDER and says so.
 */
export async function keyLineFor(box: SshTarget, deps: KeyLineDeps = {}): Promise<KeyLine> {
  const key = (await (deps.publicKey ?? publicKey)()).trim();
  let from: string | null = null;
  try {
    const ip = net.isIP(box.address) ? box.address : (await (deps.lookup ?? defaultLookup)(box.address))[0];
    if (ip && net.isIP(ip)) from = await (deps.sourceFor ?? routeSource)(ip);
  } catch { from = null; }
  if (from && !net.isIP(from)) from = null;
  return {
    line: `restrict,from="${from ?? FROM_PLACEHOLDER}" ${key}`,
    from,
    note: from ? null : `CodeWorks couldn't work out which address ${boxName()} uses to reach ${box.address} (no route to it right now), so the line has ${FROM_PLACEHOLDER} where that address goes. Replace it with ${boxName()}'s address on the box's network before adding the line.`,
  };
}

async function defaultLookup(host: string): Promise<string[]> {
  return (await dns.lookup(host, { all: true })).map((r) => r.address);
}

/** This server's own address on its route to `ip` (ip -o route get), or null. Local only: nothing is sent to the box. */
export function routeSource(ip: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('ip', ['-o', 'route', 'get', ip], { timeout: 5000 }, (err, stdout) => {
      resolve(err ? null : parseRouteSource(String(stdout)));
    });
  });
}

/** The src of one `ip -o route get` line ("192.168.x.x dev eth0 src 192.168.x.x uid 1000 \\    cache"). */
export function parseRouteSource(out: string): string | null {
  const m = /\bsrc\s+(\S+)/.exec(out);
  return m && net.isIP(m[1]!) ? m[1]! : null;
}
