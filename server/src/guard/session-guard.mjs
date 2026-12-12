#!/usr/bin/env node
// @ts-check
/**
 * The CodeWorks session guard: a safety net against accidents in the owner's own Claude Code sessions. It is a Claude Code
 * "PreToolUse" hook that looks at each shell command a session is about to run and refuses the few that would end other
 * sessions by mistake. It is NOT a sandbox: it reads command text, so a session set on getting round it can (a script
 * file it can't see, a program it doesn't know). Its job is to stop the slip, and to send Claude to ask the owner.
 *
 * What it refuses:
 *   - tmux kill-server, on any tmux server (every CodeWorks session lives in one tmux server, so this ends them all);
 *   - ending a CodeWorks tmux session other than the session's own (kill-session, kill-window, kill-pane, or
 *     respawn -k aimed at another one, or kill-session -a, which ends all the others), also when tmux runs it for
 *     the command (if-shell, confirm-before, run-shell, or the program of new-window, split-window and the like);
 *   - on CodeWorks' server, the settings that end it or its sessions at once (exit-unattached, destroy-unattached, by
 *     any start of the name tmux takes; 'off' still runs), and moving, swapping or killing (-k) windows and panes of
 *     another CodeWorks session (move-window, join-pane, move-pane, break-pane, swap-*, unlink/link-window -k): moving
 *     a session's last window or pane away ends it;
 *   - tmux commands it can't read on CodeWorks' server: source-file of standard input, a <(...), a glob or a file it
 *     can't open (a file already there is read and checked), and tmux -C fed text it can't see;
 *   - pkill or killall aimed at tmux, Claude or adb (or one that would hit every program, like pkill -u owner);
 *   - adb kill-server (one adb server is shared by every session that works with phones);
 *   - kill aimed at -1, as in 'kill -9 -1' or 'kill -- -1' (every program the user may signal; a bare 'kill -1' is only
 *     signal 1 with nothing to send it to), and kill of the numbers pgrep or pidof gives for tmux, Claude or adb;
 *   - kill, pkill -P, killall or fuser -k aimed at CodeWorks' tmux server by its number, or at a number the guard
 *     can't see on a command line that reads tmux's own numbers (#{pid}, #{pane_pid}, $TMUX, tmux's socket file, tmux's
 *     line in the process list);
 *   - tmux commands that would run kill-server later or by another name: a key binding, a hook, a prompt or menu, an
 *     alias ('command-alias[9] x=kill-server', also by a short option name like 'command-a'), a tmux file this line
 *     wrote, text tmux fills in only when it runs (#{...} formats, backslash codes, $NAME); a shell command in a #(...) format;
 *     and on CodeWorks' own server, any change to command-alias: it holds the server's kill-server lock
 *     (services/tmuxServerLock.ts), and an alias whose text is kill-server goes round that lock; also a shell command
 *     tmux runs (pipe-pane, copy-pipe), a template (choose-tree, display-panes), a hook or a running setting set with
 *     set-option (pane-exited, after-*, default-command, default-shell ...), and keys typed into a terminal (send-keys,
 *     paste-buffer) that enter a refused command, or that it can't read when they go into another CodeWorks session;
 *     CodeWorks' server is also known under another name (a symbolic or hard link to its socket);
 *   - a script this command line writes and then runs, or text it pipes into a shell, when that text would be refused
 *     or the guard can't tell what it is; code in another language (python -c, perl -e, awk ...) with tmux and
 *     kill-server close together in it;
 *   - commands it can't tell apart from those: the program, tmux command, tmux server, session or pkill pattern only
 *     appears when the command runs ($CMD, $(...), what xargs adds, a variable set twice or by a loop or read), or the
 *     command is too long or too deeply nested to check in time. A safety net prefers asking: Claude is told to ask
 *     the owner with a question card.
 *
 * It reads the command the way a shell would split it: quotes, backslashes, ';' '&&' '||' '|' chains, newlines and
 * line continuations, $(...) and `...` inside a command (also in a file name after > or <, a <<< word, ${...}, $((...))
 * and the body of a here-document whose end word isn't quoted, where the shell runs them too), sh -c '...', eval,
 * env/sudo/nohup/timeout/nice/stdbuf/exec and the like in front, full paths like /usr/bin/tmux, tmux's short command
 * names, and a few more. A variable set earlier on the line is filled in, also inside quotes handed to another shell
 * (CMD=kill-server; sh -c "tmux $CMD"), where it stays one word.
 *
 * It is the first of two layers: CodeWorks also makes its own tmux server refuse the command kill-server and its short
 * names (services/tmuxServerLock.ts). That lock has one way round it that only this guard can stop: tmux reads an
 * alias's text without aliases, so an alias added with kill-server as its text (or the lock's entries removed first)
 * still ends the server. So the guard refuses every command-alias change on CodeWorks' server, and an alias whose text
 * would be kill-server, or can't be known, on any server.
 *
 * Time: Claude Code gives up on a hook after 10 seconds and then runs the command anyway, so the guard must always
 * answer fast. It refuses a command longer than MAX_COMMAND characters, stops reading after MAX_TOTAL characters
 * (counting text it reads again inside sh -c and eval), after MAX_MS milliseconds, or deeper than MAX_NEST, and never
 * tries a pattern from a command as a regular expression when it could take long (riskyPattern). Its own regular
 * expressions have no repeats inside repeats.
 *
 * Installed by CodeWorks (Settings › Claude Code hooks › Session guard): CodeWorks copies this file into its data
 * folder and adds one PreToolUse entry to ~/.claude/settings.json that runs
 *   node session-guard.mjs --socket <CodeWorks' tmux socket name> --port <CodeWorks' port> --auth <hook key file>
 * Claude Code passes the tool call as JSON on standard input. To refuse, the guard writes why on standard error and
 * exits with code 2, which Claude Code turns into a refusal Claude reads. Anything else (exit 0) lets the command run.
 * A refusal is also reported to CodeWorks, so it shows in Activity.
 *
 * Plain JavaScript with no packages, so the copy runs on its own. If the guard itself fails (a bug), it lets the
 * command run rather than block normal work.
 */
/* global fetch, AbortSignal */
import fs from 'node:fs';
import process from 'node:process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { FALLBACK_OWNER } from './homeFallback.mjs';
import { KEYWORDS, MARK, Parser, TOO_DEEP, Unclear, assignment, base, isAssign, nameChar, nameStart, opaque, parse, shortFlags, skipOptions } from './kit/bashWords.mjs';

/**
 * The owner's first name for what Claude is told: CodeWorks keeps DATA_DIR/owner.json ({"name": "..."}) current, and this
 * script runs inside Claude Code with no server to ask. Read at each refusal; the home edition's name (homeFallback.mjs; "the owner" in the clean package) when it can't be read.
 */
function ownerName() {
  try {
    const dir = process.env.CODEWORKS_DATA_DIR || path.join(os.homedir(), '.codeworks');
    const j = JSON.parse(fs.readFileSync(path.join(dir, 'owner.json'), 'utf8'));
    const n = typeof j.name === 'string' ? j.name.trim().slice(0, 60) : '';
    return n || FALLBACK_OWNER;
  } catch { return FALLBACK_OWNER; }
}

/** The programs pkill and killall may not be aimed at. */
const PROTECTED = ['tmux', 'claude', 'adb'];
/** What those programs look like in the process list (names and full command lines), for testing a pkill pattern. */
const SAMPLES = [
  'tmux', 'tmux: server', 'tmux: client', 'claude', 'claude.exe', 'adb',
  '/usr/bin/tmux -L codeworks new-session -d -s cw-project-1 claude',
  '/home/user/.local/bin/claude --resume 0f3c2a --permission-mode auto',
  'adb -L tcp:5037 fork-server server --reply-fd 4',
];
/** The start of the key under which the variables map remembers a tmux session this command line made. */
const MADE = '\0made:';
/** The start of the key under which the variables map remembers a shell function this command line defined. */
const FUNC = '\0func:';
/**
 * The start of the key under which the variables map remembers a file this command line writes ('> f', '>> f', tee f):
 * what goes in it when the guard can tell (echo, printf, cat <<EOF), SEEN when it is text the guard can't see but that
 * isn't made here (curl, cat of an existing file: like any script file), or MARK when it is made here in a way the
 * guard can't follow (a script written and then run in the same command is checked like the command itself).
 */
const FILE = '\0file:';
/**
 * The start of the key under which the variables map remembers a program copied or linked under another name on this
 * command line ('ln -s "$(command -v tmux)" ./t', 'cp /usr/bin/tmux x'): the value is the program's name.
 */
const PROG = '\0prog:';
/**
 * The start of the key under which the variables map remembers where a file this command line made with ln, cp, mv,
 * install or rsync came from (its source path, or MARK when the guard can't know it): a tmux socket under another name.
 */
const LINK = '\0link:';
/** The key under which the variables map keeps the text of programs on this line that write files it can't name (python, sed ...). */
const WROTE = '\0wrote';
/** Programs besides the interpreters that write files the guard can't name. */
const WRITERS = new Set(['sed', 'gsed', 'ed', 'ex', 'vi', 'vim', 'nvim', 'patch']);
/** The start of the key under which the variables map remembers a tmux paste buffer this command line filled (server:name). */
const BUF = '\0buf:';
/** The key under which the variables map remembers that this command line changes folder (cd, pushd, popd). */
const CD = '\0cd';
/** The start of the key under which the variables map remembers an alias this command line defined (alias t=tmux). */
const ALIAS = '\0alias:';
/** A file's or a feed's text that comes from somewhere the guard can't see, like a script file that already exists. */
const SEEN = '\0seen';
/** How deep sh -c '...' inside $(...) inside eval may go before the guard stops looking (and refuses). */
const MAX_DEPTH = 8;
/** The longest command the guard checks, in characters; a longer one is refused as too long to check in time. */
export const MAX_COMMAND = 100_000;
/** All the text the guard reads for one command, counting text it reads again (sh -c, eval, here-documents fed to a shell). */
const MAX_TOTAL = 4 * MAX_COMMAND;
/** How long the guard may spend on one command before it refuses it (Claude Code gives up after 10 seconds). */
const MAX_MS = 2000;
/** The command reader is kit/bashWords.mjs (shared with other guards and the bridge mod); its parse stays exported here. */
export { parse };

/**
 * @typedef {import('./kit/bashWords.mjs').Word} Word
 * @typedef {import('./kit/bashWords.mjs').Cmd} Cmd
 * @typedef {{ own: string, ownPane: string, tmuxEnv: string, socket: string, cwd?: string }} GuardSetup
 *   own: this session's CodeWorks tmux session (CODEWORKS_TMUX); ownPane: its tmux pane (TMUX_PANE); tmuxEnv: the TMUX
 *   variable (the tmux server it runs in); socket: the name of CodeWorks' tmux socket; cwd: the folder the command runs
 *   in (Claude Code's cwd), for a relative tmux -S path.
 * @typedef {GuardSetup & { limits: { left: number, deadline: number } }} GuardEnv
 *   limits: how much text the guard may still read, and the time by which it must have answered.
 * @typedef {{ refused: false } | { refused: true, rule: string, reason: string }} Verdict
 */

// ---- small helpers ---------------------------------------------------------------------------------------------------

const SHELLS = new Set(['sh', 'bash', 'dash', 'zsh', 'ksh', 'mksh', 'ash', 'fish', 'rbash', 'yash', 'busybox-sh']);
/** Programs whose output is shell text people commonly eval to set up their shell ('eval "$(ssh-agent -s)"'). */
const SETUP_TOOLS = new Set(['ssh-agent', 'direnv', 'dircolors', 'conda', 'pyenv', 'rbenv', 'nodenv', 'fnm', 'zoxide', 'starship', 'brew', 'mise', 'keychain', 'opam', 'luarocks', 'gpg-agent']);

/** "$@", "$*", "$1", "${2}": the arguments a shell function was called with (its calls are checked instead). @param {string} t */
const positional = (t) => t.length >= 2 && t[0] === '$' && ('@*0123456789'.includes(t[1]) || (t[1] === '{' && '@*0123456789'.includes(t[2] ?? '')));

/** How a word reads in a reason: the output of $(...) shown as $(…). @param {string} t */
const shown = (t) => (t.length > 80 ? t.slice(0, 77) + '...' : t).split(MARK).join('$(…)');

/** @param {string} rule @param {string} reason @returns {Verdict} */
const refuse = (rule, reason) => ({ refused: true, rule, reason });
/** @type {Verdict} */
const OK = { refused: false };

/** Stop when the guard has spent its time: Claude Code would give up on it and run the command. @param {GuardEnv} env */
function tick(env) {
  if (Date.now() > env.limits.deadline) throw new Unclear('too-slow', 'This command took the guard too long to check, so it could not tell whether it is safe.');
}

/** The longest pattern the guard tries as a regular expression; a longer one gets the plain text check. */
const MAX_PATTERN = 200;
/** The most unbounded repeats (*, + and {n,}) a pattern may have before the guard stops trying it as a regular expression. */
const MAX_REPEATS = 4;

/**
 * Whether a pattern could take JavaScript's regular expressions a very long time to try (Claude Code gives up on the guard
 * after 10 seconds and then runs the command anyway): a very long one, a repeated group that holds a repeat or a choice
 * ('(.*.*)*', '(a|aa)+', '(a+)+$'), a back-reference, or many unbounded repeats one after another.
 * @param {string} p
 */
export function riskyPattern(p) {
  if (p.length > MAX_PATTERN) return true;
  /** @type {Array<{ rep: boolean, alt: boolean }>} */
  const groups = [{ rep: false, alt: false }];
  let unbounded = 0;
  /** @param {number} j */
  const digitsFrom = (j) => { while (j < p.length && p[j] >= '0' && p[j] <= '9') j++; return j; };
  /** The repeat that starts at p[i], if any: its length and whether it has no upper limit. @param {number} i */
  const repeatAt = (i) => {
    const c = p[i];
    if (c === '*' || c === '+') return { len: 1, open: true };
    if (c === '?') return { len: 1, open: false };
    if (c === '{') {
      // {n}, {n,} or {n,m}
      const lo = digitsFrom(i + 1);
      if (lo === i + 1) return null;
      if (p[lo] === '}') return { len: lo - i + 1, open: false };
      if (p[lo] !== ',') return null;
      const hi = digitsFrom(lo + 1);
      if (p[hi] !== '}') return null;
      const max = p.slice(lo + 1, hi);
      return { len: hi - i + 1, open: max === '' || Number(max) > 50 };
    }
    return null;
  };
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '\\') {
      if (/[1-9k]/.test(p[i + 1] ?? '')) return true;
      i++;
      continue;
    }
    if (c === '[') {
      i++;
      if (p[i] === '^') i++;
      if (p[i] === ']') i++;
      while (i < p.length && p[i] !== ']') { if (p[i] === '\\') i++; i++; }
      continue;
    }
    if (c === '(') {
      groups.push({ rep: false, alt: false });
      if (p[i + 1] === '?') { const end = p.slice(i + 2).search(/[:=!>]/); i += end < 0 ? 1 : end + 2; }
      continue;
    }
    if (c === '|') { groups[groups.length - 1].alt = true; continue; }
    if (c === ')') {
      const g = groups.length > 1 ? groups.pop() : { rep: false, alt: false };
      const r = repeatAt(i + 1);
      if (r && (g?.rep || g?.alt)) return true;
      if (g?.rep || r) groups[groups.length - 1].rep = true;
      if (r) { if (r.open) unbounded++; i += r.len; if (p[i + 1] === '?') i++; }
      continue;
    }
    const r = repeatAt(i);
    if (r) {
      groups[groups.length - 1].rep = true;
      if (r.open) unbounded++;
      i += r.len - 1;
      if (p[i + 1] === '?') i++;
    }
  }
  return unbounded > MAX_REPEATS;
}

/**
 * A pattern with what the guard can't know (MARK, $NAME, ${...}) turned into '.*', since it could be anything. With
 * exact set, the rest is taken as plain text and the whole is anchored (for killall's plain names).
 * @param {string} p @param {boolean} [exact]
 */
function wild(p, exact = false) {
  let out = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === MARK) { out += '.*'; continue; }
    if (c === '$' && i + 1 < p.length) {
      const n = p[i + 1];
      if (n === '{') { const end = p.indexOf('}', i); i = end < 0 ? p.length : end; out += '.*'; continue; }
      if (nameStart(n)) { i++; while (i + 1 < p.length && nameChar(p[i + 1])) i++; out += '.*'; continue; }
      if ('@*#?!$-0123456789'.includes(n)) { i++; out += '.*'; continue; }
    }
    out += exact && /[.*+?^${}()|[\]\\/]/.test(c) ? '\\' + c : c;
  }
  return exact ? `^${out}$` : out;
}

/**
 * Whether a pkill or pgrep pattern would pick out tmux, Claude or adb (it is a regular expression). A pattern that could
 * take too long to try as one (see riskyPattern), or isn't one at all, gets a plain text check for those names instead.
 * What the guard can't know (a $NAME, the output of $(...)) counts as "could be anything".
 * @param {string} pattern @param {boolean} ignoreCase
 */
function patternHits(pattern, ignoreCase) {
  const p = opaque(pattern) ? wild(pattern) : pattern;
  // The plain check also reads the pattern with its symbols taken out, so '(t+)+mux' still reads as tmux.
  const plain = () => {
    const lp = p.toLowerCase();
    let letters = '';
    for (const ch of lp) if (!'()[]{}|*+?.^$\\'.includes(ch)) letters += ch;
    return opaque(pattern) || PROTECTED.some((t) => lp.includes(t) || letters.includes(t));
  };
  if (riskyPattern(p)) return plain();
  try {
    const re = new RegExp(p, ignoreCase ? 'i' : '');
    return SAMPLES.some((s) => re.test(s));
  } catch {
    return plain();
  }
}

// ---- the rules ---------------------------------------------------------------------------------------------------------

const KILL_SERVER = "'tmux kill-server' ends a whole tmux server and every session in it. Every CodeWorks session runs inside one tmux server, so this would end all of them at once.";

/**
 * Why no session changes command-alias on CodeWorks' own tmux server: CodeWorks keeps its kill-server lock there
 * (server/src/services/tmuxServerLock.ts, entries 900 to 903), and an alias a session adds whose text is kill-server would
 * go round that lock (tmux reads an alias's text without aliases).
 */
const LOCK_CHANGE = "This would change the tmux setting command-alias on CodeWorks' tmux server. That setting holds what makes the server refuse 'kill-server', and a new alias whose text is kill-server would go round it, ending every CodeWorks session at once. The server is shared by every session, so no session changes its aliases.";

/**
 * tmux 3.6's option names (show-options -A -s, -g, -gw, -gp and show-hooks -g, -gw, -gp, on a throwaway server), so a
 * short option name is read the way tmux reads it: the exact name, else the one option it is the start of.
 */
const TMUX_OPTIONS = new Set(('activity-action aggressive-resize alert-activity alert-bell alert-silence allow-passthrough allow-rename ' +
  'allow-set-title alternate-screen assume-paste-time automatic-rename automatic-rename-format backspace base-index bell-action ' +
  'buffer-limit client-active client-attached client-dark-theme client-detached client-focus-in client-focus-out client-light-theme ' +
  'client-resized client-session-changed clock-mode-colour clock-mode-style codepoint-widths command-alias command-error ' +
  'copy-command copy-mode-current-match-style copy-mode-mark-style copy-mode-match-style copy-mode-position-format ' +
  'copy-mode-position-style copy-mode-selection-style cursor-colour cursor-style default-client-command default-command ' +
  'default-shell default-size default-terminal destroy-unattached detach-on-destroy display-panes-active-colour ' +
  'display-panes-colour display-panes-time display-time editor escape-time exit-empty exit-unattached extended-keys ' +
  'extended-keys-format fill-character focus-events history-file history-limit initial-repeat-time input-buffer-size key-table ' +
  'lock-after-time lock-command main-pane-height main-pane-width menu-border-lines menu-border-style menu-selected-style ' +
  'menu-style message-command-style message-limit message-line message-style mode-keys mode-style monitor-activity monitor-bell ' +
  'monitor-silence mouse other-pane-height other-pane-width pane-active-border-style pane-base-index pane-border-format ' +
  'pane-border-indicators pane-border-lines pane-border-status pane-border-style pane-colours pane-died pane-exited ' +
  'pane-focus-in pane-focus-out pane-mode-changed pane-scrollbars pane-scrollbars-position pane-scrollbars-style ' +
  'pane-set-clipboard pane-status-current-style pane-status-style pane-title-changed popup-border-lines popup-border-style ' +
  'popup-style prefix prefix-timeout prefix2 prompt-cursor-colour prompt-cursor-style prompt-history-limit remain-on-exit ' +
  'remain-on-exit-format renumber-windows repeat-time scroll-on-clear session-closed session-created session-renamed ' +
  'session-status-current-style session-status-style session-window-changed set-clipboard set-titles set-titles-string ' +
  'silence-action status status-bg status-fg status-format status-interval status-justify status-keys status-left ' +
  'status-left-length status-left-style status-position status-right status-right-length status-right-style status-style ' +
  'synchronize-panes terminal-features terminal-overrides tiled-layout-max-columns update-environment user-keys ' +
  'variation-selector-always-wide visual-activity visual-bell visual-silence window-active-style window-layout-changed ' +
  'window-linked window-pane-changed window-renamed window-resized window-size window-status-activity-style ' +
  'window-status-bell-style window-status-current-format window-status-current-style window-status-format ' +
  'window-status-last-style window-status-separator window-status-style window-style window-unlinked word-separators ' +
  'wrap-search xterm-keys').split(' '));

/** tmux's hooks (set-hook, or set-option under the hook's name): tmux commands run when something happens. after-<command> too. */
const TMUX_HOOKS = new Set(['alert-activity', 'alert-bell', 'alert-silence', 'client-active', 'client-attached', 'client-dark-theme',
  'client-detached', 'client-focus-in', 'client-focus-out', 'client-light-theme', 'client-resized', 'client-session-changed',
  'command-error', 'pane-died', 'pane-exited', 'pane-focus-in', 'pane-focus-out', 'pane-mode-changed', 'pane-set-clipboard',
  'pane-title-changed', 'session-closed', 'session-created', 'session-renamed', 'session-window-changed', 'window-layout-changed',
  'window-linked', 'window-pane-changed', 'window-renamed', 'window-resized', 'window-unlinked']);

/**
 * What a tmux option's value is, for the options whose value runs something: 'alias' (command-alias), 'tmux' (tmux
 * commands: a hook, default-client-command), 'shell' (a shell command: default-command, lock-command, copy-command,
 * editor) or 'program' (default-shell, the program new panes start).
 * @type {Record<string, 'alias' | 'tmux' | 'shell' | 'program'>}
 */
const RUNNING_OPTIONS = {
  'command-alias': 'alias', 'default-client-command': 'tmux', 'default-command': 'shell', 'lock-command': 'shell',
  'copy-command': 'shell', editor: 'shell', 'default-shell': 'program',
};
for (const h of TMUX_HOOKS) RUNNING_OPTIONS[h] = 'tmux';

/** What a hook-or-option name is when it is the exact name of one: its kind, else null. @param {string} n */
const runningKind = (n) => RUNNING_OPTIONS[n] ?? (n.startsWith('after-') && n.length > 6 ? 'tmux' : null);

/**
 * The kinds a set-option name may mean, as tmux reads it (with or without [index]): the exact option, else every
 * option that runs something and starts with it (tmux takes a start that only one option has; a tmux of another
 * version may have other options, so every match counts). An '@name' is the user's own and runs nothing.
 * @param {string} opt @returns {Array<'alias' | 'tmux' | 'shell' | 'program'>}
 */
function optionKinds(opt) {
  const name = opt.split('[')[0];
  if (!name || name.startsWith('@')) return [];
  const exact = runningKind(name);
  if (exact) return [exact];
  if (TMUX_OPTIONS.has(name)) return [];
  /** @type {Set<'alias' | 'tmux' | 'shell' | 'program'>} */ const kinds = new Set();
  for (const [n, k] of Object.entries(RUNNING_OPTIONS)) if (n.startsWith(name)) kinds.add(k);
  if ('after-'.startsWith(name) || name.startsWith('after-')) kinds.add('tmux');
  return [...kinds];
}


/** tmux's commands and their short names (tmux 3.6, 'tmux list-commands'), to read abbreviations the way tmux does. */
const TMUX_COMMANDS = {
  'attach-session': 'attach', 'bind-key': 'bind', 'break-pane': 'breakp', 'capture-pane': 'capturep', 'choose-buffer': '',
  'choose-client': '', 'choose-tree': '', 'clear-history': 'clearhist', 'clear-prompt-history': 'clearphist',
  'clock-mode': '', 'command-prompt': '', 'confirm-before': 'confirm', 'copy-mode': '', 'customize-mode': '',
  'delete-buffer': 'deleteb', 'detach-client': 'detach', 'display-menu': 'menu', 'display-message': 'display',
  'display-popup': 'popup', 'display-panes': 'displayp', 'find-window': 'findw', 'has-session': 'has', 'if-shell': 'if',
  'join-pane': 'joinp', 'kill-pane': 'killp', 'kill-server': '', 'kill-session': '', 'kill-window': 'killw',
  'last-pane': 'lastp', 'last-window': 'last', 'link-window': 'linkw', 'list-buffers': 'lsb', 'list-clients': 'lsc',
  'list-commands': 'lscm', 'list-keys': 'lsk', 'list-panes': 'lsp', 'list-sessions': 'ls', 'list-windows': 'lsw',
  'load-buffer': 'loadb', 'lock-client': 'lockc', 'lock-server': 'lock', 'lock-session': 'locks', 'move-pane': 'movep',
  'move-window': 'movew', 'new-session': 'new', 'new-window': 'neww', 'next-layout': 'nextl', 'next-window': 'next',
  'paste-buffer': 'pasteb', 'pipe-pane': 'pipep', 'previous-layout': 'prevl', 'previous-window': 'prev',
  'refresh-client': 'refresh', 'rename-session': 'rename', 'rename-window': 'renamew', 'resize-pane': 'resizep',
  'resize-window': 'resizew', 'respawn-pane': 'respawnp', 'respawn-window': 'respawnw', 'rotate-window': 'rotatew',
  'run-shell': 'run', 'save-buffer': 'saveb', 'select-layout': 'selectl', 'select-pane': 'selectp',
  'select-window': 'selectw', 'send-keys': 'send', 'send-prefix': '', 'server-access': '', 'set-buffer': 'setb',
  'set-environment': 'setenv', 'set-hook': '', 'set-option': 'set', 'set-window-option': 'setw', 'show-buffer': 'showb',
  'show-environment': 'showenv', 'show-hooks': '', 'show-messages': 'showmsgs', 'show-options': 'show',
  'show-prompt-history': 'showphist', 'show-window-options': 'showw', 'source-file': 'source', 'split-window': 'splitw',
  'start-server': 'start', 'suspend-client': 'suspendc', 'swap-pane': 'swapp', 'swap-window': 'swapw',
  'switch-client': 'switchc', 'unbind-key': 'unbind', 'unlink-window': 'unlinkw', 'wait-for': 'wait',
};

/**
 * The tmux commands that start a program of their own (the words after their options), and their options that take
 * a value: the program they start is checked like any other command.
 * @type {Record<string, string>}
 */
const TMUX_STARTS = {
  'new-session': 'cefFnstxy', 'new-window': 'ceFnt', 'split-window': 'ceFlpt', 'respawn-pane': 'cet',
  'respawn-window': 'cet', 'display-popup': 'bcdehsStTwxy',
};

/** The full tmux command a word means: its exact name, its short name, or the one command it is the start of. @param {string} w */
export function tmuxCommand(w) {
  if (!w) return '';
  const all = Object.entries(TMUX_COMMANDS);
  const alias = all.find(([, a]) => a === w);
  if (alias) return alias[0];
  if (w in TMUX_COMMANDS) return w;
  const starts = all.filter(([name]) => name.startsWith(w));
  return w && starts.length === 1 ? starts[0][0] : '';
}

/**
 * Read a tmux command's options the way tmux does (getopt): one-letter flags, and the ones in withArg take a value.
 * @param {string[]} a @param {string} withArg
 */
function tmuxOptions(a, withArg) {
  /** @type {Record<string, string | true>} */ const opts = {};
  let i = 0;
  for (; i < a.length; i++) {
    const w = a[i];
    if (w === '--') { i++; break; }
    if (!w.startsWith('-') || w === '-') break;
    for (let j = 1; j < w.length; j++) {
      const f = w[j];
      if (withArg.includes(f)) { opts[f] = j + 1 < w.length ? w.slice(j + 1) : (a[++i] ?? ''); break; }
      opts[f] = true;
    }
  }
  return { opts, rest: a.slice(i) };
}

/**
 * Which session a tmux target means, and whether it is this session's own.
 * @param {string | true | undefined} target the -t value
 * @param {'session' | 'window' | 'pane'} kind what the command's target names
 * @param {{ cwSocket: boolean, defaultSocket: boolean, current: boolean }} where which tmux server the command talks to
 * @param {GuardEnv} env
 */
function tmuxTarget(target, kind, where, env) {
  const t = typeof target === 'string' ? target : '';
  /** @type {string | null} null when the guard can't tell which session it is */
  let name;
  /** A target that names something, but not in a way the guard can turn into a session name. */
  let unknown = false;
  const currentName = where.current && env.own ? env.own : null;
  if (!t) name = currentName;
  else if (opaque(t)) { name = null; unknown = true; }
  else if (t.startsWith('%')) {
    name = where.current && env.ownPane && t.split(/[:.]/)[0] === env.ownPane ? currentName : null;
    unknown = name === null;
  } else if (t.startsWith('@')) { name = null; unknown = true; }
  else if (t.includes(':')) {
    const s = t.slice(0, t.indexOf(':')).replace(/^=/, '');
    name = s ? s : currentName;
  } else if (kind === 'session') name = t.replace(/^=/, '');
  else name = t.replace(/^=/, '').startsWith('cw-') ? t.replace(/^=/, '').split('.')[0] : currentName;
  const own = !!env.own && name === env.own;
  // On the default tmux server, a cw- name is CodeWorks', and so may be one the guard can't make out.
  const codeworks = where.cwSocket || (where.defaultSocket && (name === null ? unknown : name.startsWith('cw-')));
  return { name, own, codeworks };
}

/** @param {string} t */
const FORMAT_TEXT = (t) => `tmux fills in the #{...} formats in '${shown(t)}' only when it runs it, and what they hold becomes part of the command, so the guard can't tell what it will run: it could be kill-server.`;

/**
 * The shell commands in a tmux word's #(...) formats, which tmux runs when it fills the format in.
 * @param {string} t @returns {string[]}
 */
function formatShells(t) {
  /** @type {string[]} */ const out = [];
  for (let i = t.indexOf('#('); i >= 0; i = t.indexOf('#(', i + 2)) {
    let depth = 0, j = i + 1;
    for (; j < t.length; j++) { if (t[j] === '(') depth++; else if (t[j] === ')' && --depth === 0) break; }
    out.push(t.slice(i + 2, j));
    // A #(...) inside this one is in its text, which is refused (a shell command tmux fills in itself), so the search
    // goes on after it: once through the text, however many there are.
    i = j - 1;
  }
  return out;
}

/**
 * The words of a tmux command string (as if-shell and confirm-before take them), with ';' between its commands.
 * @param {string} text @returns {string[]}
 */
function tmuxWords(text) {
  /** @type {string[]} */ const out = [];
  // tmux's own codes for a letter (backslash 162 for r, backslash u0072) are read as that letter first, where the shell
  // would only drop the backslash.
  const letters = text.replace(/\\([0-7]{3}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8})/g, (m, code) => {
    const n = code[0] === 'u' || code[0] === 'U' ? parseInt(code.slice(1), 16) : parseInt(code, 8);
    const ch = n <= 0x10ffff ? String.fromCodePoint(n) : '';
    return /^[A-Za-z0-9_-]$/.test(ch) ? ch : m;
  });
  for (const c of parse(letters)) { if (out.length) out.push(';'); out.push(...c.words.map((w) => w.text)); }
  return out;
}

/** The folder tmux keeps its -L sockets in for this user ($TMUX_TMPDIR or /tmp, then tmux-<uid>). */
function tmuxDir() {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
  return path.join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${uid}`);
}

/** The most links the guard follows from one socket path (the kernel stops at 40). */
const MAX_LINKS = 40;

/**
 * Whether a tmux socket path is another name for CodeWorks' socket: a symbolic link to it (followed hop by hop, also when
 * it points at nothing yet), a hard link to it (the same file), or a link this command line makes with ln, cp, mv,
 * install or rsync. 'unknown' when the guard can't follow it: a relative path after a cd on this line, a file it isn't
 * allowed to look at, a link made from a name it can't know.
 * @param {string} p @param {GuardEnv} env @param {Map<string, string>} vars @returns {'yes' | 'no' | 'unknown'}
 */
function socketIsOurs(p, env, vars) {
  const envSocket = env.tmuxEnv ? env.tmuxEnv.split(',')[0] : '';
  /** @type {Set<string>} */ const ids = new Set();
  for (const c of [path.join(tmuxDir(), env.socket), base(envSocket) === env.socket ? envSocket : '']) {
    if (!c) continue;
    try { const st = fs.statSync(c); ids.add(`${st.dev}:${st.ino}`); } catch { /* not there */ }
  }
  const cwd = env.cwd || process.cwd();
  let cur = p;
  for (let hop = 0; hop <= MAX_LINKS; hop++) {
    if (opaque(cur)) return 'unknown';
    if (base(cur) === env.socket) return 'yes';
    // Made on this line: where it was made from.
    const made = vars.get(LINK + filePath(cur));
    if (made !== undefined) {
      if (made === MARK) return 'unknown';
      cur = path.isAbsolute(made) || path.isAbsolute(cur) ? path.resolve(path.dirname(cur), made) : made;
      continue;
    }
    if (!path.isAbsolute(cur) && vars.has(CD)) return 'unknown';
    const abs = path.resolve(cwd, cur);
    /** @type {fs.Stats} */ let st;
    try { st = fs.lstatSync(abs); } catch (err) {
      return /** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT' || /** @type {NodeJS.ErrnoException} */ (err).code === 'ENOTDIR' ? 'no' : 'unknown';
    }
    if (st.isSymbolicLink()) {
      let to;
      try { to = fs.readlinkSync(abs); } catch { return 'unknown'; }
      cur = path.resolve(path.dirname(abs), to);
      continue;
    }
    // A folder on the way may be a link too: the real path of the file itself.
    /** @type {string} */ let real;
    try { real = fs.realpathSync(abs); } catch { return 'unknown'; }
    if (base(real) === env.socket) return 'yes';
    return ids.has(`${st.dev}:${st.ino}`) ? 'yes' : 'no';
  }
  return 'unknown';
}

/** tmux key names that type text: Enter (a new line), Space, Tab (which also completes a word: see typedLines). Lower case, as tmux reads them in any case. */
const TYPED_KEYS = /** @type {Record<string, string>} */ ({ enter: '\n', kpenter: '\n', 'c-m': '\n', 'c-j': '\n', '^m': '\n', '^j': '\n', space: ' ', tab: '\t', 'c-i': '\t', '^i': '\t' });
/** Keys that rub out what was typed: one letter back, or the whole line (C-u, and C-c, which drops the line). */
const RUB_KEYS = new Set(['bspace', 'c-h', '^h', 'c-?', '^?']);
const CLEAR_KEYS = new Set(['c-u', '^u', 'c-c', '^c']);
/** Other tmux key names: they move the cursor, recall history or do something the guard doesn't follow. */
const OTHER_KEY_NAMES = /^(?:F\d{1,2}|IC|Insert|DC|Delete|Home|End|NPage|PageDown|PgDn|PPage|PageUp|PgUp|BTab|Escape|Up|Down|Left|Right|KP\S{1,8}|Any|Mouse\S{0,20}|Wheel\S{0,20}|Paste\S{0,10}|FocusIn|FocusOut)$/i;
/** Whether a send-keys word is a tmux key name other than those that type text: C-x, M-x, ^X, Up, F1 ... @param {string} k */
function otherKey(k) {
  if (k.length === 2 && k[0] === '^') return true;
  let rest = k;
  let mods = 0;
  while (mods < 3 && /^[CMScms]-./.test(rest)) { rest = rest.slice(2); mods++; }
  if (mods && rest.length <= 12 && !/\s/.test(rest)) return true;
  return OTHER_KEY_NAMES.test(rest);
}

/**
 * What keys type into a terminal, read the way a shell's line editor takes them: the lines they enter, the text left
 * typed at the end (also a line: another command can press Enter), and whether something in them can't be followed
 * (the output of $(...), a key that moves the cursor or recalls history, a control character).
 * @param {string[]} keys @param {{ literal: boolean, hex: boolean }} how
 * @returns {{ lines: string[], unreadable: boolean }}
 */
function typedLines(keys, how) {
  /** @type {string[]} */ const lines = [];
  let buf = '', unreadable = false;
  /** @param {string} ch */
  const put = (ch) => {
    const n = ch.charCodeAt(0);
    if (ch === '\n' || ch === '\r') { lines.push(buf); buf = ''; }
    else if (n === 0x7f || n === 0x08) buf = buf.slice(0, -1);
    else if (n === 0x15 || n === 0x03) buf = '';
    // Tab completes a word in the shell ('tm' Tab is tmux): what it becomes depends on the pane.
    else if (ch === '\t') { unreadable = true; buf += ch; }
    else if (n < 0x20) unreadable = true;
    else buf += ch;
  };
  for (const k of keys) {
    if (opaque(k)) { unreadable = true; continue; }
    if (how.hex) {
      const n = /^[0-9a-fA-F]{1,6}$/.test(k) ? parseInt(k, 16) : NaN;
      if (Number.isNaN(n) || n > 0x10ffff) unreadable = true; else put(String.fromCodePoint(n));
      continue;
    }
    const low = k.toLowerCase();
    if (!how.literal && low in TYPED_KEYS) { put(TYPED_KEYS[low]); continue; }
    if (!how.literal && RUB_KEYS.has(low)) { buf = buf.slice(0, -1); continue; }
    if (!how.literal && CLEAR_KEYS.has(low)) { buf = ''; continue; }
    if (!how.literal && otherKey(k)) { unreadable = true; continue; }
    for (const ch of k) put(ch);
  }
  lines.push(buf);
  return { lines, unreadable };
}

/**
 * Which tmux server a tmux command talks to: -S path, -L name, else the one this session is inside (TMUX), else the
 * default one. A server named by a variable could be CodeWorks' one, and so could another name for its socket file (a
 * link to it, or a path the guard can't follow): with strict, those count as CodeWorks' server.
 * @param {Record<string, string | true>} opts tmux's own options (before the command) @param {GuardEnv} env
 * @param {Map<string, string>} vars @param {boolean} strict
 * @returns {{ socketName: string, where: { cwSocket: boolean, defaultSocket: boolean, current: boolean } }}
 */
function tmuxServer(opts, env, vars, strict) {
  const envSocket = env.tmuxEnv ? env.tmuxEnv.split(',')[0] : '';
  let socketName, current, socketUnknown = false, socketPath;
  if (typeof opts.S === 'string') { socketName = base(opts.S); socketUnknown = opaque(opts.S); socketPath = opts.S; current = !!envSocket && path.resolve(opts.S) === path.resolve(envSocket); }
  else if (typeof opts.L === 'string') { socketName = opts.L; socketUnknown = opaque(opts.L); socketPath = path.join(tmuxDir(), opts.L); current = !!envSocket && base(envSocket) === opts.L; }
  else if (envSocket) { socketName = base(envSocket); socketPath = envSocket; current = true; }
  else { socketName = 'default'; socketPath = path.join(tmuxDir(), 'default'); current = false; }
  const ours = socketName === env.socket ? 'yes' : socketUnknown ? 'unknown' : socketIsOurs(socketPath, env, vars);
  return { socketName, where: { cwSocket: ours === 'yes' || (strict && ours === 'unknown'), defaultSocket: socketName === 'default', current } };
}

/** The names a file read from standard input goes by (tmux source-file -, /dev/stdin, /dev/fd/0, /proc/self/fd/0). */
const STDIN_FILE = /^(?:-|\/dev\/stdin|\/dev\/fd\/\d+|\/proc\/(?:self|thread-self|\d+)\/fd\/\d+)$/;
/** The biggest file the guard reads to check the tmux commands in it (a tmux.conf is a few kilobytes). */
const MAX_FILE = 256 * 1024;

/**
 * The text of a file that is already there, for the tmux commands in it (source-file, tmux -C < file), or null when the
 * guard can't read it: standard input, a #{...} format tmux fills in (-F), a glob, a relative path after a cd on this
 * line, a file that isn't there (yet: something on the line the guard doesn't follow could make it), isn't a plain
 * file, is too big or can't be opened.
 * @param {string} f @param {boolean} formats tmux fills in #{...} in the path (source-file -F) @param {GuardEnv} env
 * A file that is being read already further up (a tmux.conf with 'bind r source-file ~/.tmux.conf' in it) gives '':
 * its commands are checked there.
 * @param {Map<string, string>} vars @returns {{ text: string | null, abs: string }}
 */
function readTmuxFile(f, formats, env, vars) {
  if (!f || opaque(f) || STDIN_FILE.test(f) || (formats && f.includes('#')) || /[*?[]/.test(f)) return { text: null, abs: '' };
  let p = f;
  if (p === '~' || p.startsWith('~/')) p = path.join(os.homedir(), p.slice(1));
  if (!path.isAbsolute(p) && vars.has(CD)) return { text: null, abs: '' };
  const abs = path.resolve(env.cwd || process.cwd(), p);
  if (vars.has(READING + abs)) return { text: '', abs };
  try {
    const st = fs.statSync(abs);
    if (!st.isFile() || st.size > MAX_FILE) return { text: null, abs };
    const text = fs.readFileSync(abs, 'utf8');
    env.limits.left -= text.length;
    if (env.limits.left < 0) throw new Unclear('too-long', `This command makes the guard read more than ${MAX_TOTAL} characters (it reads the text inside sh -c, eval, tmux files and the like again), too much to check in time.`);
    return { text, abs };
  } catch (err) { if (err instanceof Unclear) throw err; return { text: null, abs }; }
}
/** The start of the key under which the variables map remembers a tmux file whose commands are being checked (its full path). */
const READING = '\0reading:';

/**
 * tmux 3.6 options whose value ends the server or sessions, and the values that don't. Tried on throwaway tmux 3.6
 * servers: 'set -s exit-unattached on' (or with no value, which turns a flag on) ends the server at once when no
 * client is attached, which is how CodeWorks' sessions mostly sit; 'set -g destroy-unattached on' (or keep-group) ends
 * every session no client is attached to at once.
 * @type {Record<string, string[]>}
 */
const ENDING_OPTIONS = { 'exit-unattached': ['off', 'no', '0'], 'destroy-unattached': ['off'] };

/** The ending option a set-option name may mean, read the way tmux reads it (exact, else one it is the start of), or ''. @param {string} opt */
function endingOption(opt) {
  const name = opt.split('[')[0];
  if (!name || name.startsWith('@')) return '';
  if (name in ENDING_OPTIONS) return name;
  if (TMUX_OPTIONS.has(name)) return '';
  return Object.keys(ENDING_OPTIONS).find((n) => n.startsWith(name)) ?? '';
}

/**
 * The tmux commands that move a window or pane from one session to another (or swap them, or kill a window a link
 * replaces), and their options that take a value. Moving a session's last window or pane away ends that session: tried
 * on throwaway tmux 3.6 servers for unlink-window -k, move-window, join-pane and break-pane.
 * @type {Record<string, string>}
 */
const MOVING = {
  'unlink-window': 't', 'link-window': 'st', 'move-window': 'st', 'join-pane': 'lst', 'move-pane': 'lst',
  'break-pane': 'Fnst', 'swap-pane': 'st', 'swap-window': 'st',
};

/**
 * tmux: kill-server anywhere, and ending another CodeWorks session. A session this same command line made with
 * new-session -s may be ended again (a throwaway session for a test, cleaned up at the end).
 * @param {string[]} a the words after "tmux" @param {GuardEnv} env @param {number} depth
 * @param {Map<string, string>} vars what the command line set so far (it also remembers the sessions it made)
 * @param {boolean} [strict] false when the program may not be tmux at all: only what is plainly dangerous counts
 * @returns {Verdict}
 */
function checkTmux(a, env, depth, vars, strict = true) {
  if (depth > MAX_DEPTH) throw new Unclear('unclear', TOO_DEEP);
  const { opts, rest } = tmuxOptions(a, 'cfLST');
  const global = a.slice(0, a.length - rest.length);
  if (typeof opts.c === 'string') {
    const v = checkScript(opts.c, env, depth + 1, vars);
    if (v.refused) return v;
  }
  const { socketName, where } = tmuxServer(opts, env, vars, strict);

  // Several tmux commands can be chained with ';' as its own word, or at the end of one ('kill-server;').
  /** @type {string[][]} */ const seqs = [[]];
  for (const w of rest) {
    if (w === ';') { seqs.push([]); continue; }
    if (w.endsWith('\\;')) { seqs[seqs.length - 1].push(w.slice(0, -2) + ';'); continue; }
    if (w.endsWith(';')) { seqs[seqs.length - 1].push(w.slice(0, -1)); seqs.push([]); continue; }
    seqs[seqs.length - 1].push(w);
  }
  /** Check tmux commands that tmux itself runs for this one (if-shell, confirm-before). @param {string} text */
  const inner = (text) => checkTmux([...global, ...tmuxWords(text)], env, depth + 1, vars, strict);
  /**
   * A shell command tmux runs (pipe-pane, copy-pipe, default-command and the like): tmux fills in its #{...} formats
   * first, and the shell may be another language (default-shell), so tmux and kill-server close together count too.
   * @param {string} text @returns {Verdict}
   */
  const shellText = (text) => {
    if (strict && text.includes('#{')) return refuse('unclear', FORMAT_TEXT(text));
    if (TMUX_KILL_TEXT.test(text)) return refuse('tmux-kill-server', `${KILL_SERVER} tmux would run it as a shell command.`);
    return checkScript(text, env, depth + 1, vars);
  };
  /**
   * Keys typed into a pane (send-keys, paste-buffer): each line they enter is checked like a command, as the shell in
   * that pane would run it, and with -K (keys a client reads, which can open tmux's command prompt) like tmux commands
   * too. tmux joins the keys with nothing between them ('tmux kill-' 'server'), so they are read joined both ways. Text
   * the guard can't read (a $NAME, keys that move the cursor or recall history, -F formats) is refused only when it goes
   * into another CodeWorks session.
   * @param {string[]} keys @param {{ literal: boolean, hex: boolean, formats: boolean, toClient: boolean }} how
   * @param {{ cwSocket: boolean, defaultSocket: boolean, current: boolean }} at @param {string | undefined} target
   * @returns {Verdict}
   */
  const checkTyped = (keys, how, at, target) => {
    for (const joined of [keys.join(''), keys.join(' ')]) {
      if (TMUX_KILL_TEXT.test(joined)) return refuse('tmux-kill-server', `${KILL_SERVER} This would type it into a terminal.`);
    }
    const typed = typedLines(keys, how);
    let unreadable = typed.unreadable || (how.formats && keys.some((k) => k.includes('#')));
    for (const line of typed.lines) {
      if (!line.trim()) continue;
      const v = checkScript(line, env, depth + 1, new Map());
      if (v.refused && v.rule !== 'unclear') return v;
      if (v.refused) unreadable = true;
      // Keys a client reads can open tmux's command prompt (the prefix key, then ':'): what follows is a tmux command.
      if (how.toClient) for (const t of [line, line.slice(line.indexOf(':') + 1)]) { const tv = inner(t); if (tv.refused) return tv; }
    }
    if (how.toClient) for (const k of keys) { const tv = inner(k); if (tv.refused) return tv; }
    if (!unreadable) return OK;
    // Keys it can't follow around kill-server could still make 'tmux kill-server' (Tab completion, history, the cursor).
    if (typed.lines.some((l) => l.includes('kill-ser'))) return refuse('tmux-kill-server', `${KILL_SERVER} These keys could type it into a terminal: the guard can't follow what keys like Tab, Up or Home make of the line.`);
    const tg = tmuxTarget(target, 'pane', at, env);
    const other = how.toClient ? at.cwSocket || tg.codeworks : tg.codeworks && !tg.own && !(tg.name && vars.has(MADE + socketName + ':' + tg.name));
    if (!other) return OK;
    return refuse('unclear', "This types text into another CodeWorks session's terminal, and the guard can't tell what it will run there (a $NAME, keys that move the cursor or recall history, a buffer it can't see): it could be a command that ends every session.");
  };
  for (const seq of seqs) {
    if (!seq.length) continue;
    if (opaque(seq[0])) {
      if (!strict) continue;
      return refuse('unclear', `The guard can't tell which tmux command '${shown(seq[0])}' will be when this runs: it could be 'kill-server' or 'kill-session'.`);
    }
    // tmux reads a command's name further in places (a #{...} format with -F or in run-shell -C, a backslash code inside
    // "...", $NAME): no tmux command has those in its name, so a name that does could turn into kill-server.
    if (strict && /[#\\$]/.test(seq[0])) return refuse('unclear', `The guard can't tell which tmux command '${shown(seq[0])}' will be when tmux reads it: tmux fills in its #{...}, backslash codes or $NAME first, so it could be 'kill-server'.`);
    // A #(...) in any of the words is a shell command tmux runs when it fills that format in (display -p, a status line).
    for (const w of seq) {
      for (const sh of formatShells(w)) {
        if (strict && /#[{(]/.test(sh)) return refuse('unclear', FORMAT_TEXT(sh));
        const v = checkScript(sh, env, depth + 1, vars);
        if (v.refused) return v;
      }
    }
    const cmd = tmuxCommand(seq[0]);
    const args = seq.slice(1);
    if (cmd === 'kill-server') return refuse('tmux-kill-server', KILL_SERVER);
    if (cmd === 'send-keys') {
      // send-keys [-FHKlMRX] [-c target-client] [-N repeat-count] [-t target-pane] key ...: what it types into a pane's
      // shell runs there. With -X, the keys are a copy-mode command, and the copy-pipe ones run a shell command.
      const { opts: ko, rest: kr } = tmuxOptions(args, 'cNt');
      if (ko.X) {
        const xc = kr[0] ?? '';
        if (opaque(xc)) { if (strict) return refuse('unclear', `The guard can't tell which copy-mode command '${shown(xc)}' will be: it could be copy-pipe, which runs a shell command.`); continue; }
        if (/pipe/.test(xc) && kr[1] !== undefined) { const v = shellText(kr[1]); if (v.refused) return v; }
        continue;
      }
      const v = checkTyped(kr, { literal: !!ko.l, hex: !!ko.H, formats: !!ko.F, toClient: !!ko.K }, where, typeof ko.t === 'string' ? ko.t : undefined);
      if (v.refused) return v;
      continue;
    }
    if (cmd === 'set-buffer' || cmd === 'load-buffer') {
      // set-buffer [-aw] [-b name] [-n new-name] [-t client] data; load-buffer [-w] [-b name] [-t client] path: what
      // paste-buffer types later on this line.
      const { opts: bo, rest: br } = tmuxOptions(args, 'bnt');
      const key = BUF + socketName + ':' + (typeof bo.b === 'string' ? bo.b : '');
      /** @type {string} */ let text;
      if (cmd === 'set-buffer') text = br[0] === undefined ? '' : opaque(br[0]) ? MARK : br[0];
      else {
        const f = br[0] ?? '';
        const t = f === '-' ? MARK : writtenFile(f, vars);
        text = t === null || t === SEEN ? SEEN : t;
      }
      const before = vars.get(key);
      if (bo.a) text = before === undefined || before === SEEN ? SEEN : before === MARK || text === MARK ? MARK : before + text;
      vars.set(key, text);
      vars.set(BUF + socketName + ':', text);
      continue;
    }
    if (cmd === 'paste-buffer') {
      // paste-buffer [-dprS] [-b name] [-s separator] [-t target-pane]: types the buffer into the pane, a newline as Enter.
      const { opts: po } = tmuxOptions(args, 'bst');
      const text = vars.get(BUF + socketName + ':' + (typeof po.b === 'string' ? po.b : ''));
      // A buffer this line didn't fill holds what something else put there: as unseen as a script file, except when it
      // goes into another CodeWorks session.
      const v = checkTyped(text === undefined || text === SEEN ? [MARK] : [text], { literal: true, hex: false, formats: false, toClient: false }, where, typeof po.t === 'string' ? po.t : undefined);
      if (v.refused) return v;
      continue;
    }
    if (cmd === 'pipe-pane') {
      // pipe-pane [-IOo] [-t target-pane] [shell-command]: the command runs at once, fed from (or into) the pane.
      const { rest: pp } = tmuxOptions(args, 't');
      if (pp[0] !== undefined) { const v = shellText(pp[0]); if (v.refused) return v; }
      continue;
    }
    if (cmd === 'choose-tree' || cmd === 'choose-client' || cmd === 'choose-buffer' || cmd === 'display-panes') {
      // The template: tmux commands run when an item (or a pane number) is picked.
      const { rest: cr } = tmuxOptions(args, cmd === 'display-panes' ? 'dt' : 'FfKOt');
      if (cr[0] !== undefined) { const v = inner(cr[0]); if (v.refused) return v; }
      continue;
    }
    if (cmd === 'if-shell') {
      // if-shell [-bF] [-t target] shell-command command [command]: the shell command, then tmux commands.
      const { opts: io, rest: ir } = tmuxOptions(args, 't');
      if (!io.F && ir[0] !== undefined) {
        // tmux fills in the shell command's #{...} formats first: their text could add a command.
        if (strict && ir[0].includes('#{')) return refuse('unclear', FORMAT_TEXT(ir[0]));
        const v = checkScript(ir[0], env, depth + 1, vars);
        if (v.refused) return v;
      }
      for (const t of ir.slice(1, 3)) { const v = inner(t); if (v.refused) return v; }
      continue;
    }
    if (cmd === 'confirm-before') {
      const { rest: cr } = tmuxOptions(args, 'cpt');
      if (cr[0] !== undefined) { const v = inner(cr[0]); if (v.refused) return v; }
      continue;
    }
    if (cmd === 'set-option' || cmd === 'set-window-option') {
      // command-alias turns one tmux command into another, and tmux reads an alias's own text without aliases, so an
      // alias such as 'x=kill-server' goes round the kill-server lock. tmux takes any unique start of an option's name
      // ('command-a', 'command-ali[6]'), so those count too.
      // Hooks (set-option -g pane-exited '...'), default-command, default-shell and the like run their value later, so
      // they are checked like set-hook, run-shell or a program. tmux fills in #{...} formats in the option's name too.
      const { opts: so, rest: sr } = tmuxOptions(args, 't');
      const opt = sr[0] ?? '';
      if (opaque(opt) || /[#\\]/.test(opt)) {
        if (!strict) continue;
        return refuse('unclear', `The guard can't tell which tmux option '${shown(opt)}' will be when this runs: it could be command-alias, which can turn a command into 'kill-server', or a hook or setting that runs a command.`);
      }
      // exit-unattached and destroy-unattached end CodeWorks' server or its sessions at once (no client is attached to
      // most of them): only switching them off (or unsetting them, -u / -U) is left to a session.
      const ends = endingOption(opt);
      if (ends && where.cwSocket && !so.u && !so.U) {
        const value = sr[1];
        if (value === undefined || opaque(value) || (so.F && value.includes('#')) || !ENDING_OPTIONS[ends].includes(value)) {
          return refuse('tmux-ends-sessions', `'set-option ${shown(opt)}${value === undefined ? '' : ' ' + shown(value)}' sets the tmux setting ${ends} on CodeWorks' tmux server. ${ends === 'exit-unattached' ? 'With it on, the server exits as soon as no terminal is attached to it, and most CodeWorks sessions run with none attached, so it would end every session at once.' : 'With it on, tmux ends every session no terminal is attached to, and most CodeWorks sessions run with none attached, so it would end them at once.'} Only 'off' is left to a session.`);
        }
      }
      const kinds = optionKinds(opt);
      if (!kinds.length) continue;
      // CodeWorks' server: its aliases hold the kill-server lock, and the server is shared by every session, so no
      // session changes them (set, append or unset, any entry).
      if (kinds.includes('alias') && where.cwSocket) return refuse('tmux-lock', LOCK_CHANGE);
      const value = sr[1] ?? '';
      if (!value) continue;
      // "$SHELL" (the user's own shell, as in many tmux.conf files) is the one unknown value read as plain: the line
      // didn't set it (a SHELL set on the line is filled in before this), and it is a shell, not a command.
      const userShell = /^\$\{?SHELL\}?$/.test(value) && kinds.every((k) => k === 'shell' || k === 'program');
      if (strict && !userShell && (opaque(value) || (so.F && /#/.test(value)))) {
        return refuse('unclear', `The guard can't tell what the tmux setting '${shown(opt)}' will run: its text '${shown(value)}' is only filled in when the command runs.`);
      }
      // -a adds to a text setting's old value (an array's entry, such as a hook's or an alias, is a new one): what it
      // makes depends on what was there.
      if (strict && so.a && !/\[/.test(opt) && kinds.some((k) => k === 'shell' || k === 'program' || (k === 'tmux' && !TMUX_HOOKS.has(opt) && !opt.startsWith('after-')))) {
        return refuse('unclear', `'set-option -a ${shown(opt)}' adds to what the setting already holds, so the guard can't tell what it will run.`);
      }
      for (const kind of kinds) {
        /** @type {Verdict} */ let v = OK;
        if (kind === 'alias') v = inner(value.slice(value.indexOf('=') + 1));
        else if (kind === 'tmux') v = inner(value);
        else if (userShell) v = OK;
        else if (kind === 'shell') v = shellText(value);
        else {
          // default-shell: a file this line wrote is checked like the command itself.
          const text = writtenFile(value, vars);
          if (text === MARK) v = strict ? refuse('unclear', MADE_HERE(value)) : OK;
          else if (text !== null && text !== SEEN) v = shellText(text);
        }
        if (v.refused) return v;
      }
      continue;
    }
    if (cmd === 'set-hook') {
      // set-hook [-agpRuw] [-t target] hook-name [command]: the command runs later, when the hook fires.
      const { rest: hr } = tmuxOptions(args, 't');
      if (hr[1] !== undefined) { const v = inner(hr[1]); if (v.refused) return v; }
      continue;
    }
    if (cmd === 'bind-key') {
      // bind-key [-nr] [-N note] [-T key-table] key command [arguments]: the command runs when the key is pressed.
      const { rest: br } = tmuxOptions(args, 'NT');
      if (br.length > 1) { const v = checkTmux([...global, ...br.slice(1)], env, depth + 1, vars, strict); if (v.refused) return v; }
      continue;
    }
    if (cmd === 'command-prompt' || cmd === 'display-menu') {
      // The command template of a prompt, the commands of a menu's items: each could be kill-server.
      const { rest: pr } = tmuxOptions(args, cmd === 'command-prompt' ? 'IpTt' : 'bcCHMsSOTtxy');
      for (const t of pr) { const v = inner(t); if (v.refused) return v; }
      continue;
    }
    if (cmd === 'source-file') {
      // source-file [-Fnqv] [-t target-pane] path ...: the tmux commands in each file run on this server. A file this
      // same command line wrote is read from what it wrote, one already there from disk. One the guard can't read
      // (standard input, a <(...), a glob, a file it can't open or that isn't there yet) is refused on CodeWorks'
      // server, where its commands could be kill-server; on another server it is left alone. -n only parses.
      const { opts: fo, rest: fr } = tmuxOptions(args, 't');
      if (fo.n) continue;
      for (const f of fr) {
        if (opaque(f) && !strict) continue;
        let text = writtenFile(f, vars);
        let abs = '';
        if (text === MARK) { if (strict) return refuse('unclear', MADE_HERE(f)); continue; }
        if (text === SEEN) text = null;
        else if (text === null) ({ text, abs } = readTmuxFile(f, !!fo.F, env, vars));
        if (text === null) {
          if (where.cwSocket) return refuse('unclear', `This runs the tmux commands in '${shown(f)}' on CodeWorks' tmux server ('source-file'), and the guard can't read them (standard input, a <(...), a glob, or a file it can't open or that isn't there yet): they could be kill-server.`);
          continue;
        }
        /** @type {Verdict} */ let v;
        if (abs) vars.set(READING + abs, '1');
        try { v = inner(text); } catch (err) {
          // A tmux file the command reader can't follow: as unreadable as one it can't open.
          if (!(err instanceof Unclear) || where.cwSocket) throw err;
          v = OK;
        } finally { if (abs) vars.delete(READING + abs); }
        if (v.refused) return v;
      }
      continue;
    }
    if (cmd === 'run-shell') {
      const { opts: ro, rest: rr } = tmuxOptions(args, 'cdt');
      if (rr[0]) {
        // run-shell fills in #{...} formats in its command (a shell's or, with -C, tmux's) before running it.
        if (strict && rr[0].includes('#{')) return refuse('unclear', FORMAT_TEXT(rr[0]));
        const v = ro.C ? inner(rr[0]) : checkScript(rr[0], env, depth + 1, vars);
        if (v.refused) return v;
      }
      continue;
    }
    if (cmd in TMUX_STARTS) {
      // The program a new session, window, pane or popup starts.
      const { opts: so, rest: sr } = tmuxOptions(args, TMUX_STARTS[cmd]);
      if (sr.length) { const v = checkScript(sr.join(' '), env, depth + 1, vars); if (v.refused) return v; }
      if (cmd === 'new-session') { if (typeof so.s === 'string' && so.s) vars.set(MADE + socketName + ':' + so.s, '1'); continue; }
    }
    if (cmd in MOVING) {
      // Moving a session's last window or pane into another session ends the one it came from, and -k kills a window
      // (unlink-window -k: its last link; link-window -k: the one it replaces): aimed at another CodeWorks session, or one
      // the guard can't tell apart, these are refused like kill-session. Without -s the window or pane is this
      // session's own; move-window -r only renumbers.
      const { opts: mo } = tmuxOptions(args, MOVING[cmd]);
      if ((cmd === 'unlink-window' || cmd === 'link-window') && !mo.k) continue;
      if (cmd === 'move-window' && mo.r && mo.s === undefined) continue;
      const kind = cmd.endsWith('-pane') ? 'pane' : 'window';
      for (const [flag, k] of /** @type {Array<['s' | 't', 'window' | 'pane']>} */ ([['s', kind], ['t', cmd === 'break-pane' ? 'window' : kind]])) {
        if (cmd === 'unlink-window' && flag === 's') continue;
        const tg = tmuxTarget(mo[flag], k, where, env);
        if (tg.codeworks && !tg.own && !(tg.name && vars.has(MADE + socketName + ':' + tg.name))) {
          const which = tg.name ? `the CodeWorks session '${tg.name}'` : 'a CodeWorks session the guard cannot tell apart from the others';
          const mine = env.own ? `this session is '${env.own}'` : 'this session is not one of them';
          return refuse('tmux-other-session', `'${cmd}' here moves, swaps or kills a window or pane of ${which}, which is not this session (${mine}). Moving a session's last window or pane away ends that session. Each CodeWorks session belongs to its own piece of work.`);
        }
      }
      continue;
    }
    /** @type {null | { withArg: string, kind: 'session' | 'window' | 'pane', what: string }} */
    let ending = null;
    if (cmd === 'kill-session') ending = { withArg: 't', kind: 'session', what: 'end' };
    else if (cmd === 'kill-window') ending = { withArg: 't', kind: 'window', what: 'close a window of' };
    else if (cmd === 'kill-pane') ending = { withArg: 't', kind: 'pane', what: 'close a pane of' };
    else if (cmd === 'respawn-pane' || cmd === 'respawn-window') ending = { withArg: 'cet', kind: cmd === 'respawn-pane' ? 'pane' : 'window', what: 'stop the program running in' };
    if (!ending) continue;
    const { opts: o } = tmuxOptions(args, ending.withArg);
    if (cmd.startsWith('respawn') && !o.k) continue;
    const tg = tmuxTarget(o.t, ending.kind, where, env);
    if (cmd === 'kill-session' && o.a && (where.cwSocket || tg.codeworks)) {
      return refuse('tmux-kill-others', "'tmux kill-session -a' ends every other session in that tmux server: here that is every other CodeWorks session.");
    }
    if (tg.codeworks && !tg.own && !(tg.name && vars.has(MADE + socketName + ':' + tg.name))) {
      const which = tg.name ? `the CodeWorks session '${tg.name}'` : 'a CodeWorks session the guard cannot tell apart from the others';
      const mine = env.own ? `this session is '${env.own}'` : 'this session is not one of them';
      return refuse('tmux-other-session', `This would ${ending.what} ${which}, which is not this session (${mine}). Each CodeWorks session belongs to its own piece of work.`);
    }
  }
  return OK;
}

/** pkill and pgrep options that take a value. */
const PGREP_WITH_ARG = 'dgGPstuUFOqr';
const PGREP_LONG_WITH_ARG = ['--signal', '--delimiter', '--pgroup', '--group', '--parent', '--session', '--terminal', '--euid', '--uid', '--pidfile', '--older', '--ns', '--nslist', '--queue', '--runstates', '--env', '--cgroup'];

/** The signal names procps knows (without SIG), as pkill takes them in any case ('-KILL', '-kill', '-SIGhup'). */
const SIGNALS = new Set(['abrt', 'alrm', 'bus', 'chld', 'cld', 'cont', 'fpe', 'hup', 'ill', 'int', 'io', 'iot', 'kill', 'pipe', 'poll',
  'prof', 'pwr', 'quit', 'segv', 'stkflt', 'stop', 'sys', 'term', 'trap', 'tstp', 'ttin', 'ttou', 'urg', 'usr1', 'usr2', 'vtalrm',
  'winch', 'xcpu', 'xfsz', 'emt', 'lost', 'unused']);

/**
 * Whether a word is pkill's signal: procps takes the first word that is '-' and a signal name (any case, SIG or not, or
 * RTMIN/RTMAX with +n/-n) or starts with a digit, wherever it stands; every other '-' word is an option. So '-U', '-G',
 * '-P' and '-F' are options with a value, not signal names, while '-int' is the signal INT, not -i -n -t.
 * @param {string} w
 */
function pkillSignal(w) {
  if (!w.startsWith('-') || w.length < 2 || w.startsWith('--')) return false;
  if (/^\d/.test(w.slice(1))) return true;
  const n = w.slice(1).toLowerCase().replace(/^sig/, '');
  return SIGNALS.has(n) || /^rtm(?:in|ax)$|^rtm(?:in|ax)[+-]\d+$/.test(n);
}

/**
 * Read pkill or pgrep: its patterns, and whether it picks every program (no pattern but -u and the like) or inverts.
 * @param {string[]} a @param {boolean} [signals] pkill: one word may be the signal to send
 */
function readPgrep(a, signals = false) {
  const patterns = [];
  let ignoreCase = false, invert = false, selectors = false, pidfile = false, signal = !signals;
  for (let i = 0; i < a.length; i++) {
    if (!signal && pkillSignal(a[i])) { signal = true; continue; }
    const w = a[i];
    if (w === '--') { patterns.push(...a.slice(i + 1)); break; }
    if (w.startsWith('--')) {
      const name = w.split('=')[0];
      if (name === '--ignore-case') ignoreCase = true;
      else if (name === '--inverse') invert = true;
      if (['--uid', '--euid', '--group', '--pgroup', '--parent', '--session', '--terminal', '--ns', '--cgroup', '--env'].includes(name)) selectors = true;
      if (name === '--pidfile') pidfile = true;
      if (!w.includes('=') && PGREP_LONG_WITH_ARG.includes(name)) i++;
      continue;
    }
    if (w.startsWith('-') && w.length > 1) {
      for (let j = 1; j < w.length; j++) {
        const f = w[j];
        if (f === 'i') ignoreCase = true;
        if (f === 'v') invert = true;
        if (PGREP_WITH_ARG.includes(f)) {
          if ('gGPstuU'.includes(f)) selectors = true;
          if (f === 'F') pidfile = true;
          if (j === w.length - 1) i++;
          break;
        }
      }
      continue;
    }
    patterns.push(w);
  }
  const hit = patterns.find((p) => patternHits(p, ignoreCase));
  return { patterns, hit, every: invert || (!patterns.length && selectors && !pidfile) };
}

/** Whether a plain program name (killall, pidof) is tmux, Claude or adb, or could be (a name the guard can't know). @param {string} n */
function nameHits(n) {
  if (opaque(n)) { const re = new RegExp(wild(base(n).toLowerCase(), true)); return PROTECTED.some((t) => re.test(t) || re.test(t + '.exe')); }
  return PROTECTED.includes(base(n).toLowerCase().replace(/\.exe$/, ''));
}

/**
 * The words the program picks programs by for pgrep/pidof: whether they pick tmux, Claude or adb.
 * @param {string[]} argv
 */
function findsProtected(argv) {
  const name = base(argv[0] ?? '');
  if (name === 'pgrep') { const r = readPgrep(argv.slice(1)); return !!r.hit || r.every; }
  if (name === 'pidof') return argv.slice(1).some((w) => !w.startsWith('-') && nameHits(w));
  return false;
}

const UNKNOWN_PATTERN = (/** @type {string} */ prog, /** @type {string} */ p) => `The guard can't tell what '${shown(p)}' will be when this runs, so this ${prog} could stop tmux, Claude or adb. Every CodeWorks session runs in tmux and Claude, and adb is shared by every session that works with phones.`;

/**
 * The key under which the variables map remembers that this command line reads the process numbers of tmux itself
 * (readsTmuxPids): then a kill, pkill or killall of a number the guard can't see could be aimed at the tmux server.
 */
const PIDS = '\0pids';
/** $TMUX or ${TMUX...}: the variable that holds the tmux server's socket and process number ('/tmp/tmux-1000/codeworks,4242,0'). */
const TMUX_VAR = /\$\{?TMUX(?![A-Za-z0-9_])/;
/** A tmux format that gives a process number: #{pid} (the server's), #{pane_pid}, #{client_pid}. */
const PID_FORMAT = /#\{[^}]{0,60}pid\}/;
/** A path in tmux's socket folder (/tmp/tmux-1000/...): lsof, fuser or ss on it give the tmux server's process number. */
const SOCKET_PATH = /\/tmux-\d+(?:\/|$)/;
/** Programs that pick lines by a pattern ('ps aux | grep tmux | awk ...'). */
const GREPS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack']);
/** tmux, Claude or adb named as a word (in an awk program or after ps -C). */
const NAMES_TEXT = /\b(?:tmux|claude|adb)\b/i;

/**
 * Whether one command reads the process numbers of tmux itself: a tmux command with #{pid}, #{pane_pid} or #{client_pid}
 * in it ('tmux display -p "#{pid}"', 'tmux list-panes -F "#{pane_pid}"'), anything that reads $TMUX, or names a path in
 * tmux's socket folder (lsof, fuser, ss on /tmp/tmux-1000/codeworks), or picks the lines of tmux, Claude or adb out of a
 * process list ('ps aux | grep tmux', awk '/tmux/ ...', 'ps -C tmux'). Its subcommands are looked at by linePids.
 * @param {Cmd} c @param {Map<string, string>} vars
 */
function readsTmuxPids(c, vars) {
  const t = textsOf(c);
  const all = [...t, ...c.heredocs, ...c.herestrings, ...(c.redirs ?? []).map((r) => r.target.text)];
  if (all.some((x) => TMUX_VAR.test(x) || SOCKET_PATH.test(x) || x.includes('/tmp/tmux-'))) return true;
  const name = base((c.words[0] && lookedUp(c.words[0])) || copiedProgram(t[0] ?? '', vars) || t[0] || '');
  if (name === 'tmux' && t.some((x) => PID_FORMAT.test(x))) return true;
  if (name === 'printenv' && t.includes('TMUX')) return true;
  if (GREPS.has(name) && t.slice(1).some((x) => !x.startsWith('-') && patternHits(x, true))) return true;
  if ((/awk$/.test(name) || name === 'ps') && t.slice(1).some((x) => NAMES_TEXT.test(x))) return true;
  return false;
}

/**
 * Whether any command of a piece of shell text, or inside its $(...), `...`, <(...) and the like, reads tmux's own process
 * numbers (readsTmuxPids). The whole command line counts, wherever the kill stands ('while read p; do kill $p; done <
 * <(tmux list-panes -F "#{pane_pid}")').
 * @param {Cmd[]} cmds @param {Map<string, string>} vars @param {number} d @returns {boolean}
 */
function linePids(cmds, vars, d) {
  if (d > MAX_NEST_SCAN) return true;
  return cmds.some((c) => readsTmuxPids(c, vars) || c.words.some((w) => w.subs.some((/** @type {Cmd[]} */ s) => linePids(s, vars, d + 1))) || (c.subs ?? []).some((/** @type {Cmd[]} */ s) => linePids(s, vars, d + 1)));
}
/** How deep linePids looks (the command reader stops at the same depth). */
const MAX_NEST_SCAN = 64;

/**
 * Whether a process number is CodeWorks' tmux server: the one in $TMUX when this session runs inside it, or a tmux
 * process started with -L <CodeWorks' socket> or -S <a path to it> (a tmux server's command line is that of the
 * client that started it).
 * @param {string} t @param {GuardEnv} env
 */
function isCodeWorksTmux(t, env) {
  if (!/^-?\d{1,9}$/.test(t)) return false;
  const n = String(Math.abs(Number(t)));
  const envPid = env.tmuxEnv ? env.tmuxEnv.split(',')[1] ?? '' : '';
  if (envPid && n === envPid && base(env.tmuxEnv.split(',')[0]) === env.socket) return true;
  try {
    const argv = fs.readFileSync(`/proc/${n}/cmdline`, 'utf8').split('\0');
    if (!base(argv[0] ?? '').startsWith('tmux')) return false;
    return argv.some((w, i) => (w === '-L' && argv[i + 1] === env.socket) || w === `-L${env.socket}` || (w === '-S' && base(argv[i + 1] ?? '') === env.socket));
  } catch { return false; }
}

const KILL_TMUX = (/** @type {string} */ prog) => `This command line reads the process numbers of tmux itself (#{pid}, #{pane_pid}, $TMUX, tmux's socket file, or tmux's line in the process list), and this ${prog} is aimed at a number the guard can't see: it could be CodeWorks' tmux server or the programs in its sessions, which would end every CodeWorks session at once.`;
const KILL_SERVER_PID = (/** @type {string} */ n) => `${n} is the process number of CodeWorks' tmux server. Stopping it ends every CodeWorks session at once.`;

/**
 * The checks every kill, pkill, killall and fuser -k share: a literal number that is CodeWorks' tmux server, and a number
 * the guard can't see on a command line that reads tmux's own process numbers.
 * @param {string[]} targets the words that name what is killed @param {string} prog @param {GuardEnv} env
 * @param {Map<string, string>} vars @returns {Verdict}
 */
function killsTmuxPid(targets, prog, env, vars) {
  for (const t of targets) for (const n of t.split(',')) if (isCodeWorksTmux(n, env)) return refuse('kill-tmux', KILL_SERVER_PID(n.replace(/^-/, '')));
  if (vars.has(PIDS) && targets.some((t) => opaque(t) || t.includes('$'))) return refuse('kill-tmux', KILL_TMUX(prog));
  return OK;
}

/** @param {string[]} a @param {GuardEnv} env @param {Map<string, string>} vars @returns {Verdict} */
function checkPkill(a, env, vars) {
  const r = readPgrep(a, true);
  if (r.hit && opaque(r.hit)) return refuse('unclear', UNKNOWN_PATTERN('pkill', r.hit));
  if (r.hit) return refuse('pkill', `'pkill ${r.hit}' would stop every program that matches '${r.hit}', and that includes tmux, Claude or adb. Every CodeWorks session runs in tmux and Claude, and adb is shared by every session that works with phones.`);
  if (r.every) return refuse('pkill', "This pkill would stop every program it picks (no name to match, or -v), and that includes tmux and Claude, which every CodeWorks session runs in.");
  // pkill -P <tmux server> stops the programs in its sessions.
  return killsTmuxPid(a.filter((w) => !w.startsWith('-')), 'pkill', env, vars);
}

/** psmisc killall's options that take a value. */
const KILLALL_WITH_ARG = 'oysuZn';
/**
 * Whether a word is killall's signal: psmisc reads an unknown option that starts with a capital letter or a digit as
 * one ('-KILL', '-9'); -I (ignore case), -V (version) and -Z (context) are options.
 * @param {string} w
 */
const killallSignal = (w) => /^-(\d+|[A-Z][A-Za-z0-9+-]*)$/.test(w) && !/^-[IVZ]$/.test(w) && !/^-Z/.test(w);
/** @param {string[]} a @param {GuardEnv} env @param {Map<string, string>} vars @returns {Verdict} */
function checkKillall(a, env, vars) {
  const names = [];
  let regex = false, ignoreCase = false, byUser = false;
  for (let i = 0; i < a.length; i++) {
    const w = a[i];
    if (w === '--') { names.push(...a.slice(i + 1)); break; }
    if (w.startsWith('--')) {
      const name = w.split('=')[0];
      if (name === '--regexp') regex = true;
      if (name === '--ignore-case') ignoreCase = true;
      if (name === '--user') byUser = true;
      if (!w.includes('=') && ['--older-than', '--younger-than', '--signal', '--user', '--context', '--ns'].includes(name)) i++;
      continue;
    }
    if (w.startsWith('-') && w.length > 1) {
      if (killallSignal(w)) continue;
      for (let j = 1; j < w.length; j++) {
        const f = w[j];
        if (f === 'r') regex = true;
        if (f === 'I') ignoreCase = true;
        if (KILLALL_WITH_ARG.includes(f)) { if (f === 'u') byUser = true; if (j === w.length - 1) i++; break; }
      }
      continue;
    }
    names.push(w);
  }
  const hit = names.find((n) => (regex ? patternHits(n, ignoreCase) : nameHits(n) || /^tmux: /i.test(n)));
  if (hit && opaque(hit)) return refuse('unclear', UNKNOWN_PATTERN('killall', hit));
  if (hit) return refuse('killall', `'killall ${hit}' would stop every ${hit} program. Every CodeWorks session runs in tmux and Claude, and adb is shared by every session that works with phones.`);
  if (!names.length && byUser) return refuse('killall', "'killall -u' with no program name stops every program of that user, and that includes every CodeWorks session.");
  return killsTmuxPid(names, 'killall', env, vars);
}

const KILL_FOUND = 'This would kill the programs that pgrep or pidof finds for tmux, Claude or adb. Every CodeWorks session runs in tmux and Claude, and adb is shared by every session that works with phones.';

/**
 * kill: -1 as the target means every program ('kill -9 -1', 'kill -- -1'; a first '-1' is the signal, so 'kill -1 123'
 * is fine); the numbers pgrep or pidof give for tmux, Claude or adb; CodeWorks' tmux server by its number; and a number
 * the guard can't see on a command line that reads tmux's own process numbers (killsTmuxPid). 'kill <a dev server's
 * number>' and 'kill $PID' on a line that doesn't read tmux's numbers still run.
 * @param {Word[]} words the words after "kill" @param {() => boolean} fedByFinder whether a pgrep or pidof for tmux,
 *   Claude or adb is piped into this command
 * @param {GuardEnv} env @param {Map<string, string>} vars
 * @returns {Verdict}
 */
function checkKill(words, fedByFinder, env, vars) {
  const a = words.map((w) => w.text);
  let i = 0;
  if (a[0] === '-l' || a[0] === '-L' || a[0] === '--list' || a[0] === '--table') return OK;
  if (a[0] === '-s' || a[0] === '-n' || a[0] === '--signal') i = 2;
  else if (a[0] && a[0].startsWith('-') && a[0] !== '--') i = 1;
  if (a[i] === '--') i++;
  if (a.slice(i).includes('-1')) return refuse('kill-all', "Sending a signal to -1 (as in 'kill -9 -1' or 'kill -- -1') sends it to every program you are allowed to signal, which would end every session.");
  // A pgrep or pidof for them anywhere in the $(...) that makes the numbers, also deeper in ('$(cat /proc/$(pgrep tmux)/stat)').
  /** @param {Cmd[]} cmds @param {number} d @returns {boolean} */
  const finds = (cmds, d) => d < MAX_DEPTH && cmds.some((c) => findsProtected(textsOf(c)) || c.words.some((w) => w.subs.some((s) => finds(s, d + 1))) || (c.subs ?? []).some((s) => finds(s, d + 1)));
  if (words.some((w) => w.subs.some((sub) => finds(sub, 0)))) return refuse('kill-found', KILL_FOUND);
  if (fedByFinder()) return refuse('kill-found', KILL_FOUND);
  return killsTmuxPid(a.slice(i), 'kill', env, vars);
}

/**
 * fuser -k kills every program that has a file open: on tmux's socket that is the tmux server.
 * @param {string[]} a @param {GuardEnv} env @param {Map<string, string>} vars @returns {Verdict}
 */
function checkFuser(a, env, vars) {
  if (!a.some((w) => w === '--kill' || (/^-[a-zA-Z]+$/.test(w) && w.includes('k')))) return OK;
  const files = a.filter((w) => !w.startsWith('-'));
  if (files.some((f) => SOCKET_PATH.test(f) || f.includes('/tmp/tmux-') || base(f) === env.socket || TMUX_VAR.test(f))) {
    return refuse('kill-tmux', "'fuser -k' on tmux's socket file kills the tmux server that has it open. On CodeWorks' socket that ends every CodeWorks session at once.");
  }
  return killsTmuxPid(files.filter((f) => opaque(f)), 'fuser -k', env, vars);
}

/** @param {string[]} a @param {boolean} [strict] @returns {Verdict} */
function checkAdb(a, strict = true) {
  const i = skipOptions(a, 'stHPL');
  if (a[i] === 'kill-server') return refuse('adb-kill-server', "'adb kill-server' stops the one adb server that every session uses to reach phones and emulators, so it cuts them all off.");
  if (strict && a[i] !== undefined && opaque(a[i])) return refuse('unclear', `The guard can't tell which adb command '${shown(a[i])}' will be when this runs: it could be 'adb kill-server', which cuts every session off from phones and emulators.`);
  return OK;
}

// ---- walking through a command line ------------------------------------------------------------------------------------

/** @param {Cmd} c */
const textsOf = (c) => c.words.map((w) => w.text);

/**
 * Put in the values of variables set earlier on the same command line (T=tmux; $T kill-server).
 * @param {string} t @param {Map<string, string>} vars
 */
function expand(t, vars) {
  if (!vars.size || !t.includes('$')) return t;
  return t.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (m, a, b) => vars.get(a ?? b) ?? m);
}

/**
 * Remember what a variable holds from here on. A variable given a different value than it already had becomes unknown:
 * the guard reads a command line in order and can't tell which of the two a later command sees when the setting is
 * inside an if, a loop or after '||' ('C=ls; [ -n "$x" ] || C=kill-server; tmux $C').
 * @param {Map<string, string>} vars @param {string} name @param {string} value
 */
function assign(vars, name, value) {
  const had = vars.get(name);
  vars.set(name, had !== undefined && had !== value ? MARK : value);
}

/** A file path as the guard compares it: './x' and 'x' are the same, and so are 'a//b' and 'a/b'. @param {string} p */
const filePath = (p) => p.replace(/\/{2,}/g, '/').replace(/^(\.\/)+/, '');

/**
 * What this command line wrote to a file before it is run (FILE), or null when it didn't write it (a file that already
 * exists: as unseen as any script file). The same file name in another folder counts too: the guard doesn't follow cd.
 * @param {string} p @param {Map<string, string>} vars @returns {string | null}
 */
function writtenFile(p, vars) {
  if (opaque(p)) return null;
  const want = filePath(p);
  const exact = vars.get(FILE + want);
  if (exact !== undefined) return exact;
  for (const [k, v] of vars) if (k.startsWith(FILE) && base(k.slice(FILE.length)) === base(want)) return v;
  // Named by a program that writes files the guard can't follow (python ... a.sh): it may have made it.
  const wrote = vars.get(WROTE);
  if (wrote && mentions(wrote, base(want))) return MARK;
  return null;
}

/** Whether text names a file: its name with no other file-name letter right before or after it. @param {string} text @param {string} name */
function mentions(text, name) {
  if (!name) return false;
  const letter = (/** @type {string | undefined} */ ch) => ch !== undefined && /[A-Za-z0-9._-]/.test(ch);
  for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + 1)) {
    if (!letter(text[i - 1]) && !letter(text[i + name.length])) return true;
  }
  return false;
}

/** @param {string} f */
const MADE_HERE = (f) => `This command writes '${shown(f)}' and then runs it, and the guard can't tell what will be in it, so it could hold a command that ends every session.`;
const UNKNOWN_FEED = "This command feeds a shell text that is only made when the command runs, so the guard can't tell what that shell will run: it could be a command that ends every session.";

/** printf's backslash codes (\n, \t, \\, \x41, \0101) in text. @param {string} t */
function unescapeText(t) {
  return t.replace(/\\(x[0-9a-fA-F]{1,2}|0[0-7]{0,3}|[0-7]{1,3}|.)/g, (_m, c) => {
    if (c[0] === 'x') return String.fromCharCode(parseInt(c.slice(1), 16));
    if (/^[0-7]+$/.test(c)) return String.fromCharCode(parseInt(c, 8));
    return /** @type {Record<string, string>} */ ({ n: '\n', t: '\t', r: '\r', a: '', b: '', f: '', v: '', e: '', '\\': '\\' })[c] ?? '\\' + c;
  });
}

/** What printf FORMAT ARGS... writes, its %s, %d, %b and the like filled in from ARGS (the format again while ARGS last). @param {string[]} a */
function printfText(a) {
  const fmt = a[0] ?? '';
  const args = a.slice(1);
  let out = '', k = 0;
  for (let round = 0; round < 100; round++) {
    let used = false;
    out += fmt.replace(/%(%|[-+ #0-9.]{0,12}[a-zA-Z])/g, (_m, spec) => { if (spec === '%') return '%'; used = true; return args[k++] ?? ''; });
    if (!used || k >= args.length) break;
  }
  return unescapeText(out);
}

/**
 * The text a command writes to its output, when the guard can tell: echo, printf, cat of a here-document, here-string
 * or a file written earlier on this line. SEEN for text that isn't made here (curl, wget, cat of an existing file),
 * null when the command makes it some way the guard can't follow (base64 -d, sed, a program it doesn't know).
 * @param {Cmd} c @param {Map<string, string>} vars @returns {string | null}
 */
function producedText(c, vars) {
  const a = c.words.map((w) => expand(w.text, vars));
  const name = base(a[0] ?? '');
  if (name === 'echo') {
    let i = 1;
    while (i < a.length && /^-[neE]+$/.test(a[i])) i++;
    return unescapeText(a.slice(i).join(' '));
  }
  if (name === 'printf') {
    let i = 1;
    if (a[i] === '--') i++;
    if (a[i] === '-v') return '';
    return printfText(a.slice(i));
  }
  if (name === 'cat') {
    const files = a.slice(1).filter((w) => !(w.startsWith('-') && w.length > 1));
    if (!files.length || files.every((f) => f === '-')) return c.heredocs.length || c.herestrings.length ? [...c.heredocs, ...c.herestrings].join('\n') : null;
    const parts = [];
    for (const f of files) {
      const t = writtenFile(f, vars);
      if (t === MARK) return null;
      if (t !== null && t !== SEEN) parts.push(t);
    }
    return parts.length ? parts.join('\n') : SEEN;
  }
  if (name === 'curl' || name === 'wget') return SEEN;
  return null;
}

/** The shells whose -n option reads commands without running any. */
const NOEXEC_SHELLS = new Set(['bash', 'sh', 'dash', 'rbash']);

/**
 * Whether a shell's options (the words before its file or -c text) make it only check syntax: -n in a short option
 * group, and nothing that could run something anyway or turn -n off again: no +n, no -i (an interactive shell ignores
 * -n), no -o, +o, -O or +O (set -o noexec could be undone, shopt options), no long options (--rcfile, --login, --init-file
 * read files), and the program is a shell known to honour -n.
 * @param {string} name @param {string[]} opts
 */
function syntaxOnly(name, opts) {
  if (!NOEXEC_SHELLS.has(name)) return false;
  let noexec = false;
  for (const w of opts) {
    if (!/^-[A-Za-z]+$/.test(w)) return false;
    if (/[ioO]/.test(w)) return false;
    if (w.includes('n')) noexec = true;
  }
  return noexec;
}

/** The output redirections a command writes a file with. */
const WRITES = new Set(['>', '>>', '>|', '&>', '&>>']);

/**
 * Remember the files a command writes (> f, >> f, tee f) and what goes in them, for a later 'bash f', '. f' or './f' on
 * the same command line.
 * @param {Cmd} c @param {Cmd | null} feeder the command piped into this one @param {Map<string, string>} vars
 */
function noteWrites(c, feeder, vars) {
  /** @param {string} f @param {string | null} text @param {boolean} append */
  const put = (f, text, append) => {
    if (opaque(f) || f === '/dev/null' || f.startsWith('/dev/std')) return;
    const key = FILE + filePath(f);
    const before = vars.get(key);
    let t = text ?? MARK;
    if (append && before !== undefined && before !== SEEN) t = before === MARK || t === MARK ? MARK : before + '\n' + t;
    vars.set(key, t);
  };
  for (const r of c.redirs ?? []) {
    if (!WRITES.has(r.op)) continue;
    put(expand(r.target.text, vars), producedText(c, vars), r.op.endsWith('>>'));
  }
  const a = c.words.map((w) => expand(w.text, vars));
  const prog = base(a[0] ?? '');
  if (prog === 'cp' || prog === 'mv' || prog === 'ln' || prog === 'install' || prog === 'dd' || prog === 'rsync') noteCopies(c, a, feeder, vars);
  // sed -i rewrites its files with what its script makes: the guard can't follow that.
  if ((prog === 'sed' || prog === 'gsed') && a.some((w) => (/^-[a-zA-Z]*i/.test(w) && !w.startsWith('--')) || w.startsWith('--in-place'))) {
    let script = !a.some((w) => w === '-e' || w === '-f' || w.startsWith('--expression') || w.startsWith('--file') || /^-[a-zA-Z]*[ef]/.test(w));
    for (let i = 1; i < a.length; i++) {
      const w = a[i];
      if (w === '-e' || w === '-f' || w === '-l' || w === '--expression' || w === '--file' || w === '--line-length') { i++; continue; }
      if (w.startsWith('-') && w.length > 1) continue;
      if (script) { script = false; continue; }
      put(w, null, false);
    }
  }
  // Programs that write files the guard can't name (python, perl -i, awk, sed's 'w' command, ed, vim, patch ...): their
  // text is kept, and a file it names that is run later on this line counts as made here in a way the guard can't follow.
  const writer = c.words.findIndex((w) => { const n = base(w.text); return interpreter(n) || WRITERS.has(n); });
  if (writer >= 0) {
    // Its own name ('/usr/bin/python3 -m pytest', './venv/bin/python -c ...') is the program running, not a file it
    // writes: left out, so the program isn't taken for a file this command made and then ran.
    const text = [...a.filter((_w, i) => i !== writer), ...c.heredocs, ...c.herestrings].join('\n');
    const had = vars.get(WROTE) ?? '';
    vars.set(WROTE, (had + '\n' + text).slice(-MAX_COMMAND));
  }
  if (prog === 'tee') {
    const append = a.some((w) => /^-[a-zA-Z]*a/.test(w) || w === '--append');
    const fed = [...c.heredocs, ...c.herestrings];
    const text = fed.length ? fed.join('\n') : feeder ? producedText(feeder, vars) : null;
    for (const f of a.slice(1)) if (!f.startsWith('-')) put(f, text, append);
  }
}

/** git settings whose value git runs as a shell command (core.pager, core.sshCommand, diff.x.textconv ...). */
const GIT_RUNS = /(pager|editor|sshcommand|external|textconv|helper|command|fsmonitor|program|cmd|clean|smudge|process|askpass)$/i;

/** cp, mv, ln and install options that take a value. */
const COPY_WITH_ARG = 'tSmog';
const COPY_LONG_WITH_ARG = ['--target-directory', '--suffix', '--mode', '--owner', '--group', '--context', '--backup', '--reflink', '--sparse', '--preserve', '--no-preserve'];

/** rsync's long options that take a value when written without '='. */
const RSYNC_LONG_WITH_ARG = ['--rsh', '--filter', '--exclude', '--include', '--exclude-from', '--include-from', '--files-from', '--temp-dir',
  '--partial-dir', '--compare-dest', '--copy-dest', '--link-dest', '--backup-dir', '--suffix', '--chmod', '--chown', '--log-file',
  '--out-format', '--password-file', '--bwlimit', '--timeout', '--port', '--max-size', '--min-size', '--usermap', '--groupmap',
  '--rsync-path', '--info', '--debug', '--log-file-format', '--contimeout', '--max-delete', '--modify-window', '--block-size'];

/**
 * cp, mv, ln, install, rsync and dd of= write a file too: what the source held when this line wrote it, what was fed in
 * (cp /dev/stdin x <<< ..., dd of=x), or a program under another name (ln -s /usr/bin/tmux t), so running it later is
 * read as running that program. A source the guard can't know makes the file unknown (running it is refused).
 * @param {Cmd} c @param {string[]} a the command's words, variables filled in @param {Cmd | null} feeder
 * @param {Map<string, string>} vars
 */
function noteCopies(c, a, feeder, vars) {
  const prog = base(a[0] ?? '');
  /** @type {Array<{ text: string, word: Word }>} */ const operands = [];
  let dir = '';
  if (prog === 'dd') {
    const src = a.find((w) => w.startsWith('if='))?.slice(3) ?? '-';
    const of = a.find((w) => w.startsWith('of='));
    if (of) copyTo(of.slice(3), { text: src, word: null }, c, feeder, vars);
    return;
  }
  const rsync = prog === 'rsync';
  for (let i = 1; i < a.length; i++) {
    const w = a[i];
    if (w === '--') { for (let k = i + 1; k < a.length; k++) operands.push({ text: a[k], word: c.words[k] }); break; }
    if (rsync && w.startsWith('-')) {
      // rsync's options: a few take a value (-e ssh, --exclude x); none names where the files go.
      if (w.startsWith('--')) { if (!w.includes('=') && RSYNC_LONG_WITH_ARG.includes(w)) i++; }
      else if (w.length > 1 && /[BefMT]$/.test(w) && !/[BefMT]./.test(w.slice(1))) i++;
      continue;
    }
    if (w.startsWith('--')) {
      if (w.startsWith('--target-directory=')) dir = w.slice(19);
      else if (w === '--target-directory') dir = a[++i] ?? '';
      else if (!w.includes('=') && COPY_LONG_WITH_ARG.includes(w) && !['--backup', '--reflink', '--sparse', '--preserve', '--no-preserve'].includes(w)) i++;
      continue;
    }
    if (w.startsWith('-') && w.length > 1) {
      for (let j = 1; j < w.length; j++) {
        if (!COPY_WITH_ARG.includes(w[j]) || (w[j] !== 't' && prog !== 'install' && 'mog'.includes(w[j]))) continue;
        const val = j + 1 < w.length ? w.slice(j + 1) : (a[++i] ?? '');
        if (w[j] === 't') dir = val;
        break;
      }
      continue;
    }
    operands.push({ text: w, word: c.words[i] });
  }
  if (!operands.length) return;
  if (dir) { for (const o of operands) copyTo(`${dir}/${base(o.text)}`, o, c, feeder, vars); return; }
  // 'ln -s /usr/bin/tmux' makes ./tmux; otherwise the last one is where the others go (a file, or a folder).
  if (operands.length === 1) { if (prog === 'ln') copyTo(base(operands[0].text), operands[0], c, feeder, vars); return; }
  const target = operands[operands.length - 1].text;
  for (const o of operands.slice(0, -1)) {
    copyTo(target, o, c, feeder, vars);
    copyTo(`${target}/${base(o.text)}`, o, c, feeder, vars);
  }
}

/**
 * Remember what a copy puts at target. @param {string} target @param {{ text: string, word: Word | null }} src
 * @param {Cmd} c @param {Cmd | null} feeder @param {Map<string, string>} vars
 */
function copyTo(target, src, c, feeder, vars) {
  if (opaque(target) || target === '/dev/null' || target.startsWith('/dev/std')) return;
  const key = filePath(target);
  // Where it came from, for a tmux socket under another name ('ln -s /tmp/tmux-1000/codeworks x; tmux -S x ...').
  vars.set(LINK + key, opaque(src.text) && !(src.word && lookedUp(src.word)) ? MARK : src.text);
  if (src.text === '-' || src.text === '/dev/stdin' || src.text === '/dev/fd/0') {
    const fed = [...c.heredocs, ...c.herestrings];
    const text = fed.length ? fed.join('\n') : feeder ? producedText(feeder, vars) : null;
    vars.set(FILE + key, text ?? MARK);
    return;
  }
  const looked = src.word ? lookedUp(src.word) : '';
  if (!looked && opaque(src.text)) { vars.set(FILE + key, MARK); return; }
  const written = looked ? null : writtenFile(src.text, vars);
  if (written !== null) { vars.set(FILE + key, written); const p = copiedProgram(src.text, vars); if (p) vars.set(PROG + key, p); return; }
  // A file that already exists: as unseen as any script file, but a program under another name is still that program.
  vars.set(FILE + key, SEEN);
  vars.set(PROG + key, base(looked || src.text));
}

/**
 * The program a path is a copy or link of, made on this command line, else ''. The same name in another folder counts
 * too, as for files (the guard doesn't follow cd or PATH).
 * @param {string} p @param {Map<string, string>} vars
 */
function copiedProgram(p, vars) {
  if (opaque(p)) return '';
  const want = filePath(p);
  const exact = vars.get(PROG + want);
  if (exact !== undefined) return exact;
  for (const [k, v] of vars) if (k.startsWith(PROG) && base(k.slice(PROG.length)) === base(want)) return v;
  return '';
}

/** Programs that run code given as text (python -c, perl -e, node -e, awk '...'): checked for tmux kill-server in it. */
const INTERPRETERS = new Set(['python', 'perl', 'ruby', 'node', 'nodejs', 'deno', 'bun', 'php', 'lua', 'luajit', 'tclsh', 'wish', 'rscript', 'osascript', 'awk', 'gawk', 'mawk', 'nawk', 'jshell', 'groovy', 'julia', 'swift', 'elixir', 'erl', 'escript', 'guile', 'racket', 'sbcl', 'ghci', 'runghc', 'expect']);
/** Whether a program name is one of those, with a version on the end or not (python3.12, perl5, tclsh8.6). @param {string} n */
const interpreter = (n) => {
  let end = n.length;
  while (end > 0 && '0123456789.'.includes(n[end - 1])) end--;
  return INTERPRETERS.has(n.slice(0, end).toLowerCase());
};
/** tmux and kill-server near each other in a program's text ('os.system("tmux kill-server")', ['tmux', '-L', 'x', 'kill-server']). */
const TMUX_KILL_TEXT = /tmux[^\n]{0,160}?kill-ser/;

/**
 * Whether a setting's value has a $(...) or `...` inside [...]: an array subscript, which bash runs when it reads the
 * value as a number. Plain string search, so it stays fast on any text.
 * @param {string} v
 */
function subscriptRuns(v) {
  for (let i = v.indexOf('['); i >= 0; ) {
    const end = v.indexOf(']', i);
    const part = v.slice(i, end < 0 ? v.length : end);
    if (part.includes('$(') || part.includes('`')) return true;
    if (end < 0) return false;
    i = v.indexOf('[', end);
  }
  return false;
}

/** A word that is only one $(...) or `...` holding one command: that command's words. @param {Word} w */
function onlySub(w) {
  if (w.lit || w.subs.length !== 1 || w.subs[0].length !== 1) return null;
  return textsOf(w.subs[0][0]);
}

/**
 * The program a word that is only $(which tmux) or `command -v tmux` names.
 * @param {Word} w
 */
function lookedUp(w) {
  const t = onlySub(w);
  if (!t) return '';
  const n = base(t[0] ?? '');
  if ((n === 'which' || n === 'whereis') && t[1]) return t[t.length - 1];
  if ((n === 'command' || n === 'type') && t.length >= 3 && /^-[vVpP]+$/.test(t[1])) return t[t.length - 1];
  return '';
}

/** Whether a word is only $(tmux display -p '#S'): this session's own name, when it is inside tmux. @param {Word} w */
function asksOwnSession(w) {
  const t = onlySub(w);
  if (!t || base(t[0] ?? '') !== 'tmux' || t.length < 3) return false;
  const cmd = tmuxCommand(t[1]);
  return cmd === 'display-message' && t.includes('-p') && !t.includes('-t') && ['#S', '#{session_name}'].includes(t[t.length - 1]);
}

/**
 * Check every command in a piece of shell text.
 * @param {string} src @param {GuardEnv} env @param {number} [depth] @param {Map<string, string>} [vars]
 * @returns {Verdict}
 */
export function checkScript(src, env, depth = 0, vars = new Map()) {
  if (depth > MAX_DEPTH) throw new Unclear('unclear', TOO_DEEP);
  env.limits.left -= src.length;
  if (env.limits.left < 0) throw new Unclear('too-long', `This command makes the guard read more than ${MAX_TOTAL} characters (it reads the text inside sh -c, eval and the like again), too much to check in time.`);
  tick(env);
  const p = new Parser(src);
  const cmds = p.list(null);
  for (const f of p.funcs) vars.set(FUNC + f, '1');
  // A command line that reads tmux's own process numbers anywhere: its kills of numbers the guard can't see are refused.
  if (!vars.has(PIDS) && linePids(cmds, vars, 0)) vars.set(PIDS, '1');
  return checkCmds(cmds, env, depth, vars);
}

/** @param {Cmd[]} cmds @param {GuardEnv} env @param {number} depth @param {Map<string, string>} vars @returns {Verdict} */
function checkCmds(cmds, env, depth, vars) {
  // The commands of each pipeline, and (worked out once, when a kill needs it) the first place in it where a pgrep or
  // pidof finds tmux, Claude or adb.
  /** @type {Map<number, Cmd[]>} */ const pipes = new Map();
  for (const c of cmds) { const g = pipes.get(c.pipe); if (g) g.push(c); else pipes.set(c.pipe, [c]); }
  /** @type {Map<number, number>} */ const finderAt = new Map();
  /** @param {Cmd} c */
  const fedByFinder = (c) => {
    if (!finderAt.has(c.pipe)) {
      let at = Infinity;
      for (const p of pipes.get(c.pipe) ?? []) if (p.pipeIndex < at && findsProtected(textsOf(p))) at = p.pipeIndex;
      finderAt.set(c.pipe, at);
    }
    return /** @type {number} */ (finderAt.get(c.pipe)) < c.pipeIndex;
  };
  /** The command piped into c, if any. @param {Cmd} c */
  const feederOf = (c) => (c.pipeIndex > 0 ? (pipes.get(c.pipe) ?? []).find((p) => p.pipeIndex === c.pipeIndex - 1) ?? null : null);
  for (const c of cmds) {
    tick(env);
    // What runs inside $(...) and `...` first: in its words, and in its file names, here-strings and here-documents.
    for (const w of c.words) for (const sub of w.subs) { const v = checkCmds(sub, env, depth + 1, vars); if (v.refused) return v; }
    for (const sub of c.subs ?? []) { const v = checkCmds(sub, env, depth + 1, vars); if (v.refused) return v; }
    const v = checkCmd(c, () => fedByFinder(c), env, depth, vars, feederOf(c));
    if (v.refused) return v;
  }
  return OK;
}

/**
 * A command whose program the guard can't know ($CMD, "$(get-tool)"): refused when it would be dangerous were the
 * program tmux, adb or kill, or a wrapper in front of the words after it, and when nothing about it can be known at all.
 * @param {Word[]} words @param {GuardEnv} env @param {number} depth @param {Map<string, string>} vars @returns {Verdict}
 */
function checkUnknown(words, env, depth, vars) {
  const prog = shown(words[0].text);
  const rest = words.slice(1);
  if (rest.every((w) => opaque(w.text))) {
    return refuse('unclear', `The guard can't tell what '${[prog, ...rest.map((w) => shown(w.text))].join(' ')}' runs: the program only appears when the command runs, so it could be one that ends every session.`);
  }
  const texts = rest.map((w) => w.text);
  /** @type {Array<[string, () => Verdict]>} */
  const tries = [
    ['tmux', () => checkTmux(texts, env, depth, new Map(vars), false)],
    ['adb', () => checkAdb(texts, false)],
    ['kill', () => checkKill(rest, () => false, env, vars)],
    ['a program like sudo or env that runs the words after it', () => checkCmd({ words: rest, heredocs: [], herestrings: [], pipe: -1, pipeIndex: 0 }, () => false, env, depth + 1, vars)],
  ];
  for (const [what, run] of tries) {
    const v = run();
    if (v.refused) return refuse('unclear', `The guard can't tell which program '${prog}' is. If it is ${what}: ${v.reason}`);
  }
  return OK;
}

/** The most words one word's brace expansion may give ('{a,b}{c,d}' gives 4) before the guard stops (and refuses). */
const MAX_BRACE = 1024;
/** Stand-ins for the '{', ',' and '}' the shell's brace expansion reads, while it is worked out. */
const OPEN = '\uE000', COMMA = '\uE001', CLOSE = '\uE002';
const TOO_MANY_BRACES = "This command's brace expansion ({a,b}, {1..9}) makes more words than the guard checks in the time it has, so it can't tell whether it is safe.";

/**
 * A sequence's words ('1..3', 'a..e', '0..10..2'), or null when the text isn't one (then the braces are plain letters).
 * @param {string} t @returns {string[] | null}
 */
function braceSequence(t) {
  const parts = t.split('..');
  if (parts.length < 2 || parts.length > 3) return null;
  const num = (/** @type {string} */ x) => /^-?\d{1,9}$/.test(x);
  const letter = (/** @type {string} */ x) => /^[A-Za-z]$/.test(x);
  const letters = letter(parts[0]) && letter(parts[1]);
  if (!letters && !(num(parts[0]) && num(parts[1]))) return null;
  if (parts[2] !== undefined && !num(parts[2])) return null;
  const a = letters ? parts[0].charCodeAt(0) : Number(parts[0]);
  const b = letters ? parts[1].charCodeAt(0) : Number(parts[1]);
  const step = Math.abs(Number(parts[2] ?? 1)) || 1;
  if (Math.abs(b - a) / step > MAX_BRACE) throw new Unclear('too-long', TOO_MANY_BRACES);
  /** @type {string[]} */ const out = [];
  for (let x = a; a <= b ? x <= b : x >= b; x += a <= b ? step : -step) out.push(letters ? String.fromCharCode(x) : String(x));
  return out;
}

/**
 * Bash's brace expansion of text whose readable braces are OPEN, COMMA and CLOSE.
 * @param {string} t @param {string[]} out @param {{ left: number }} work how many more letters it may look at
 */
function braceExpand(t, out, work) {
  if (out.length > MAX_BRACE) throw new Unclear('too-long', TOO_MANY_BRACES);
  for (let i = t.indexOf(OPEN); i >= 0; i = t.indexOf(OPEN, i + 1)) {
    let depth = 0, end = -1;
    /** @type {number[]} */ const commas = [];
    work.left -= t.length - i;
    if (work.left < 0) throw new Unclear('too-long', TOO_MANY_BRACES);
    for (let j = i; j < t.length; j++) {
      const ch = t[j];
      if (ch === OPEN) depth++;
      else if (ch === CLOSE) { if (--depth === 0) { end = j; break; } }
      else if (ch === COMMA && depth === 1) commas.push(j);
    }
    if (end < 0) continue;
    /** @type {string[] | null} */ let alts;
    if (commas.length) {
      alts = [];
      let from = i + 1;
      for (const k of commas) { alts.push(t.slice(from, k)); from = k + 1; }
      alts.push(t.slice(from, end));
    } else alts = braceSequence(t.slice(i + 1, end));
    if (!alts) continue;
    for (const a of alts) braceExpand(t.slice(0, i) + a + t.slice(end + 1), out, work);
    return;
  }
  out.push(t);
}

/**
 * The words the shell's brace expansion makes of one word: 'tmux {kill-server,}' runs 'tmux kill-server', and
 * '{tmux,kill-server}' is the same two words. Only braces the shell reads count (Word.bpos): quoted ones are letters.
 * A setting (X={a,b}) is not expanded.
 * @param {Word} w @returns {string[]}
 */
function braceWords(w) {
  if (!w.bpos?.length || isAssign(w.text)) return [w.text];
  const chars = w.text.split('');
  for (const p of w.bpos) chars[p] = chars[p] === '{' ? OPEN : chars[p] === ',' ? COMMA : CLOSE;
  /** @type {string[]} */ const out = [];
  braceExpand(chars.join(''), out, { left: MAX_TOTAL });
  /** @param {string} ch */
  const back = (ch) => (ch === OPEN ? '{' : ch === COMMA ? ',' : '}');
  return out.map((t) => t.replace(/[\uE000-\uE002]/g, back));
}

/**
 * The words of a command with the variables set earlier on the line put in. A variable that holds several words
 * (C="tmux kill-server"; $C) gives the command several words, but not inside quotes: sh -c "tmux $C" hands sh one word.
 * Brace expansion comes first, as in the shell. A variable is split where IFS says (a space, tab or newline unless the
 * line set IFS); when the line set IFS to something the guard can't know, a filled-in unquoted word is unknown.
 * @param {Cmd} c @param {Map<string, string>} vars @param {boolean} splitQuoted split quoted words too
 * @returns {{ words: Word[], split: boolean }} split: whether a quoted word would split differently
 */
function expandWords(c, vars, splitQuoted) {
  /** @type {Word[]} */ const words = [];
  let split = false;
  const ifs = vars.get('IFS');
  const seps = ifs === undefined ? ' \t\n' : ifs;
  /** @param {string} t */
  const hasSep = (t) => [...t].some((ch) => seps.includes(ch));
  for (const w of c.words) {
    braceWords(w).forEach((bt, k) => {
      const subs = k === 0 ? w.subs : [];
      const text = expand(bt, vars);
      const filled = text !== bt;
      if (filled && ifs === MARK && !w.quoted) { words.push({ ...w, subs, text: MARK }); return; }
      if (filled && hasSep(text) && (splitQuoted || !w.quoted)) {
        const parts = text.split(new RegExp(`[${seps.replace(/[\\\]^-]/g, '\\$&')}]`)).filter(Boolean);
        parts.forEach((p, i) => words.push({ text: p, subs: i === 0 ? subs : [], lit: true }));
      } else {
        if (filled && hasSep(text)) split = true;
        words.push({ ...w, subs, text });
      }
    });
  }
  return { words, split };
}

/**
 * One simple command. A quoted word is read as one word, the way the shell reads "tmux $C"; a word only partly quoted
 * ('$C""') may still be split by the shell, so when a variable with spaces sits in a quoted word, the command is also
 * read with that word split, and refused if either reading is.
 * @param {Cmd} c @param {() => boolean} fedByFinder @param {GuardEnv} env @param {number} depth @param {Map<string, string>} vars
 * @param {Cmd | null} [feeder] the command piped into this one
 * @returns {Verdict}
 */
function checkCmd(c, fedByFinder, env, depth, vars, feeder = null) {
  if (depth > MAX_DEPTH) throw new Unclear('unclear', TOO_DEEP);
  // X='a[$(cmd)]': bash runs the $(...) in an array subscript when it reads X as a number ($((X)), let, [[ X -eq 1 ]]),
  // even though the quotes kept it from running here.
  for (const w of c.words) {
    const as = assignment(w.text);
    if (!as || !subscriptRuns(as.value)) continue;
    for (const sub of new Parser(as.value).expandAll().subs) { const v = checkCmds(sub, env, depth + 1, vars); if (v.refused) return v; }
  }
  // Settings in front of a program (CMD=kill-server sh -c 'tmux $CMD') are in its environment, so a nested shell sees
  // them: they are taken before its words are read (also for the program's own words, which only errs towards refusing).
  const lead = c.words.findIndex((w) => !isAssign(w.text));
  for (const w of lead > 0 ? c.words.slice(0, lead) : []) { const as = assignment(expand(w.text, vars)); if (as) assign(vars, as.name, as.value); }
  const first = expandWords(c, vars, false);
  const v = checkWords(c, first.words, fedByFinder, env, depth, vars, feeder);
  if (v.refused || !first.split) return v;
  return checkWords(c, expandWords(c, vars, true).words, fedByFinder, env, depth, new Map(vars), feeder);
}

/**
 * One simple command's words: take away what only wraps the real program (env, sudo, nohup, timeout, sh -c ...), then
 * look at it.
 * @param {Cmd} c @param {Word[]} words @param {() => boolean} fedByFinder @param {GuardEnv} env @param {number} depth
 * @param {Map<string, string>} vars @param {Cmd | null} feeder
 * @returns {Verdict}
 */
function checkWords(c, words, fedByFinder, env, depth, vars, feeder) {
  noteWrites(c, feeder, vars);
  // Only assignments (T=tmux): remember them for later commands.
  if (words.length && words.every((w) => isAssign(w.text))) {
    for (const w of words) { const as = /** @type {{ name: string, value: string }} */ (assignment(w.text)); assign(vars, as.name, as.value); }
    return OK;
  }
  /** @param {string} s */
  const nested = (s) => checkScript(s, env, depth + 1, vars);
  /**
   * A file given to a shell to run ('bash f', '. f', './f'): one this command line wrote is checked like the command
   * itself; one it can't follow is refused; one that already exists is as unseen as any script file.
   * @param {Word} w @returns {Verdict}
   */
  const runFile = (w) => {
    if (w.text === '-' || w.text === '/dev/stdin') return fromInput();
    // <(...): what its last command writes.
    if (w.proc && w.subs.length) {
      const last = w.subs[w.subs.length - 1];
      const text = last.length ? producedText(last[last.length - 1], vars) : null;
      if (text === null) return refuse('unclear', UNKNOWN_FEED);
      return text === SEEN ? OK : nested(text);
    }
    const text = writtenFile(w.text, vars);
    if (text === null || text === SEEN) return OK;
    if (text === MARK) return refuse('unclear', MADE_HERE(w.text));
    return nested(text);
  };
  /** What a shell reads from its input: <<EOF and <<<, a file after <, or the command piped into it. @returns {Verdict} */
  const fromInput = () => {
    for (const s of [...c.heredocs, ...c.herestrings]) { const v = nested(s); if (v.refused) return v; }
    for (const r of c.redirs ?? []) {
      if (r.op !== '<' && r.op !== '<>') continue;
      const v = runFile({ ...r.target, text: expand(r.target.text, vars) });
      if (v.refused) return v;
    }
    if (feeder && !c.heredocs.length && !c.herestrings.length) {
      const text = producedText(feeder, vars);
      if (text === null) return refuse('unclear', UNKNOWN_FEED);
      if (text !== SEEN) return nested(text);
    }
    return OK;
  };
  for (let guard = 0; words.length; guard++) {
    if (guard >= 32) throw new Unclear('unclear', 'This command has more programs in front of the real one (sudo, env, nohup and the like) than the guard follows, so it can\'t tell what it would run.');
    const first = words[0].text;
    if (KEYWORDS.has(first) || isAssign(first)) {
      let k = 0;
      while (k < words.length && (KEYWORDS.has(words[k].text) || isAssign(words[k].text))) {
        // CMD=kill-server sh -c 'tmux $CMD': a setting in front of a program is in that program's environment.
        const as = assignment(words[k].text);
        if (as) assign(vars, as.name, as.value);
        k++;
      }
      words = words.slice(k);
      continue;
    }
    if ((first === 'for' || first === 'select') && words[1]) {
      // for c in ...; do: the loop's variable holds each value in turn, so the guard can't know it.
      vars.set(words[1].text, MARK);
      return OK;
    }
    if (first === 'function') {
      // function name { ...; }: the body is read as commands of its own.
      const fname = (words[1]?.text ?? '').replace(/\(\)$/, '');
      if (fname) vars.set(FUNC + fname, '1');
      words = words.slice(2);
      continue;
    }
    // An alias this command line defined (alias t=tmux): what it stands for, then the rest (bash doesn't expand an
    // alias again inside itself).
    if (!words[0].quoted && vars.has(ALIAS + first)) {
      const inner = new Map(vars);
      inner.delete(ALIAS + first);
      const quote = (/** @type {string} */ t) => `'${t.split("'").join("'\\''")}'`;
      // An alias whose text ends in a blank ('alias s="sudo "') makes bash read the next word as an alias too, and so on
      // while each one ends in a blank: 's t kill-server' with 'alias t=tmux' runs 'sudo tmux kill-server'.
      let text = /** @type {string} */ (vars.get(ALIAS + first));
      let k = 1;
      while (/[ \t\n]$/.test(text) && k < words.length && !words[k].quoted && vars.has(ALIAS + words[k].text)) {
        if (k > 32) throw new Unclear('unclear', 'This command chains more aliases than the guard follows, so it can\'t tell what it would run.');
        text += vars.get(ALIAS + words[k].text);
        k++;
      }
      return checkScript([text, ...words.slice(k).map((w) => quote(w.text))].join(' '), env, depth + 1, inner);
    }
    const name = base(lookedUp(words[0]) || copiedProgram(first, vars) || first);
    // "$@" and the like: a function's arguments, checked where the function is called.
    if (positional(first)) return OK;
    if (opaque(name)) return checkUnknown(words, env, depth, vars);
    const a = words.slice(1).map((w) => w.text);
    /** @param {number} i */
    const from = (i) => { words = words.slice(1 + i); };
    switch (name) {
      case 'export': case 'declare': case 'typeset': case 'local': case 'readonly': {
        // declare -n R=C makes R another name for C: what R holds follows C, so the guard counts it as unknown.
        const nameref = /n/.test(shortFlags(a));
        for (const w of a) {
          const as = assignment(w);
          if (as) assign(vars, as.name, nameref ? MARK : as.value);
          else if (nameref && nameStart(w[0] ?? '')) vars.set(w, MARK);
        }
        return OK;
      }
      case 'read': case 'mapfile': case 'readarray': case 'getopts': case 'printf': case 'unset': {
        // Variables these set (read x, printf -v x, mapfile x, getopts s x) hold what only appears when they run; unset empties one.
        if (name === 'printf') { const k = a.indexOf('-v'); if (k >= 0 && a[k + 1]) vars.set(a[k + 1], MARK); return OK; }
        for (const w of a) if (!w.startsWith('-') && nameStart(w[0] ?? '')) { if (name === 'unset') vars.delete(w); else vars.set(w.split('[')[0], MARK); }
        return OK;
      }
      case 'trap': {
        // trap 'cmd' EXIT: cmd runs later, when the shell gets that signal or ends.
        const i = skipOptions(a, '');
        if (a[i] !== undefined && a.length > i + 1) return nested(a[i]);
        return OK;
      }
      case 'alias': {
        // alias k='tmux kill-server': what an alias stands for runs wherever it is used.
        // It is also remembered, so a later 't kill-server' after 'alias t=tmux' is read as tmux.
        for (const w of a) {
          const as = /^([^=\s]+)=([\s\S]*)$/.exec(w);
          if (!as) continue;
          const v = nested(as[2]);
          if (v.refused) return v;
          vars.set(ALIAS + as[1], as[2]);
        }
        return OK;
      }
      case 'cd': case 'pushd': case 'popd':
        // A relative path after this means another place: the guard doesn't follow where (see socketIsOurs).
        vars.set(CD, '1');
        return OK;
      case 'source': case '.': {
        const i = skipOptions(a, '');
        return words[1 + i] ? runFile(words[1 + i]) : OK;
      }
      case 'at': case 'batch': {
        // at reads the commands it runs later from its input, or from the file after -f.
        for (let i = 0; i < a.length; i++) if (a[i] === '-f' && words[i + 2]) { const v = runFile(words[i + 2]); if (v.refused) return v; }
        return fromInput();
      }
      case 'sudo': case 'doas': from(skipOptions(a, 'ugpCDrtTURh', ['--user', '--group', '--prompt', '--close-from', '--chdir', '--role', '--type', '--command-timeout', '--other-user', '--chroot', '--host'])); continue;
      case 'pkexec': from(skipOptions(a, '', ['--user'])); continue;
      case 'env': {
        let i = 0;
        for (; i < a.length; i++) {
          const w = a[i];
          if (w === '--') { i++; break; }
          if (w === '-S' || w === '--split-string') return nested(a.slice(i + 1).join(' '));
          if (w.startsWith('-S') && w.length > 2) return nested([w.slice(2), ...a.slice(i + 1)].join(' '));
          if (w.startsWith('--split-string=')) return nested([w.slice(15), ...a.slice(i + 1)].join(' '));
          if (w === '-u' || w === '-C' || w === '--unset' || w === '--chdir') { i++; continue; }
          if (w.startsWith('-')) continue;
          const as = assignment(w);
          if (as) { assign(vars, as.name, as.value); continue; }
          break;
        }
        from(i); continue;
      }
      case 'nice': from(skipOptions(a, 'n', ['--adjustment'])); continue;
      case 'nohup': case 'builtin': case 'unbuffer': case 'busybox': case 'catchsegv': case 'chronic': case 'fakeroot': from(skipOptions(a, '')); continue;
      case 'setsid': from(skipOptions(a, '')); continue;
      case 'command': if (/[vV]/.test(shortFlags(a.slice(0, skipOptions(a, ''))))) return OK; from(skipOptions(a, '')); continue;
      case 'exec': from(skipOptions(a, 'a')); continue;
      case 'stdbuf': from(skipOptions(a, 'ioe', ['--input', '--output', '--error'])); continue;
      case 'ionice': from(skipOptions(a, 'cnpPu', ['--class', '--classdata', '--pid', '--pgid', '--uid'])); continue;
      case 'chrt': { const i = skipOptions(a, 'T', ['--sched-runtime', '--sched-period', '--sched-deadline']); from(i + 1); continue; }
      case 'taskset': { const i = skipOptions(a, ''); from(i + 1); continue; }
      case 'timeout': { const i = skipOptions(a, 'sk', ['--signal', '--kill-after']); from(i + 1); continue; }
      case 'time': from(skipOptions(a, 'fo', ['--format', '--output'])); continue;
      case 'strace': case 'ltrace': from(skipOptions(a, 'abeEIoOpPsSuUXnAD', ['--output', '--expr', '--attach', '--user', '--env', '--string-limit', '--trace', '--signal', '--status', '--trace-path'])); continue;
      case 'xargs': {
        const i = skipOptions(a, 'aEIdLnPs', ['--arg-file', '--eof', '--replace', '--delimiter', '--max-lines', '--max-args', '--max-procs', '--max-chars', '--process-slot-var']);
        // What xargs reads from its input becomes more words of the command: words the guard can't know.
        let replace = '';
        for (let k = 0; k < i; k++) {
          const w = a[k];
          if (w === '-I' || w === '--replace') replace = a[k + 1] ?? '{}';
          else if (w.startsWith('-I')) replace = w.slice(2);
          else if (w.startsWith('--replace=')) replace = w.slice(10) || '{}';
          else if (w === '-i') replace = '{}';
          else if (w.startsWith('-i') && !w.startsWith('--')) replace = w.slice(2) || '{}';
        }
        from(i);
        if (!words.length) return OK;
        if (replace) words = words.map((w) => (w.text.includes(replace) ? { ...w, text: w.text.split(replace).join(MARK) } : w));
        else words = [...words, { text: MARK, subs: [], lit: false }];
        continue;
      }
      case 'flock': {
        for (let i = 0; i < a.length; i++) {
          if (a[i] === '-c' || a[i] === '--command') return nested(a[i + 1] ?? '');
        }
        const i = skipOptions(a, 'wEc', ['--timeout', '--conflict-exit-code', '--command']);
        from(i + 1); continue;
      }
      case 'watch': {
        const i = skipOptions(a, 'nq', ['--interval', '--equexit', '--chgexit']);
        if (/x/.test(shortFlags(a.slice(0, i))) || a.slice(0, i).includes('--exec')) { from(i); continue; }
        return nested(a.slice(i).join(' '));
      }
      case 'systemd-run': from(skipOptions(a, 'pEuHMS', ['--property', '--setenv', '--unit', '--host', '--machine', '--description', '--slice', '--uid', '--gid', '--working-directory', '--nice', '--on-calendar', '--on-active', '--timer-property', '--path-property', '--socket-property', '--service-type', '--expand-environment'])); continue;
      case 'runuser': case 'su': {
        for (let i = 0; i < a.length; i++) {
          if (a[i] === '-c' || a[i] === '--command' || a[i] === '--session-command') return nested(a[i + 1] ?? '');
          if (a[i].startsWith('--command=')) return nested(a[i].slice(10));
        }
        const dd = a.indexOf('--');
        if (dd >= 0) { from(dd + 1); continue; }
        return OK;
      }
      case 'script': {
        // script -c CMD, also with other flags in front of the c ('-qc CMD', '-qcCMD').
        for (let i = 0; i < a.length; i++) {
          const w = a[i];
          if (w === '--command') return nested(a[i + 1] ?? '');
          if (w.startsWith('--command=')) return nested(w.slice(10));
          if (!w.startsWith('-') || w.startsWith('--')) continue;
          for (let j = 1; j < w.length; j++) {
            if (w[j] === 'c') return nested(j + 1 < w.length ? w.slice(j + 1) : (a[i + 1] ?? ''));
            if ('EIOBTm'.includes(w[j])) { if (j === w.length - 1) i++; break; }
          }
        }
        return OK;
      }
      case 'parallel': {
        // GNU parallel: 'parallel CMD ::: ARGS' runs CMD (through a shell) with each ARG put in at {} or added at the end;
        // with no CMD each ARG is a command; with no ::: the ARGS come from its input, which the guard can't know.
        const i = skipOptions(a, 'aAdEIjlLnNsSX', ['--jobs', '--arg-file', '--delimiter', '--colsep', '--load', '--max-args', '--max-replace-args', '--sshlogin', '--sshloginfile', '--tmpdir', '--timeout', '--joblog', '--results', '--workdir', '--env', '--basefile', '--return', '--transfer-file']);
        const sep = (/** @type {string} */ w) => /^:{3,4}\+?$/.test(w);
        const rest = a.slice(i);
        const at = rest.findIndex(sep);
        const cmdText = (at < 0 ? rest : rest.slice(0, at)).join(' ');
        const args = at < 0 ? [MARK] : rest.slice(at + 1).filter((w) => !sep(w)).slice(0, 32);
        const slot = /\{[^{}\s]{0,8}\}/g;
        for (const arg of args) {
          const text = !cmdText ? arg : slot.test(cmdText) ? cmdText.replace(slot, arg) : `${cmdText} ${arg}`;
          slot.lastIndex = 0;
          const v = nested(text);
          if (v.refused) return v;
        }
        return OK;
      }
      case 'git': {
        // git runs some settings as shell commands: an alias starting with '!', a pager, an editor, an ssh command and
        // the like, given with -c or set with git config.
        for (let i = 0; i < a.length; i++) {
          /** @type {string | null} */ let key = null, value = '';
          if (a[i] === '-c' && a[i + 1] !== undefined) { const kv = a[i + 1]; const eq = kv.indexOf('='); if (eq > 0) { key = kv.slice(0, eq); value = kv.slice(eq + 1); } i++; }
          else if (/^(alias\.|core\.|sequence\.|diff\.|merge|credential|gpg\.|ssh\.|filter\.|interactive\.)/i.test(a[i]) && a[i + 1] !== undefined && a.includes('config')) { key = a[i]; value = a[i + 1]; i++; }
          if (key === null) continue;
          const runs = /^alias\./i.test(key) ? value.startsWith('!') : GIT_RUNS.test(key);
          if (!runs) continue;
          const v = nested(value.replace(/^!/, ''));
          if (v.refused) return v;
        }
        return OK;
      }
      case 'eval': {
        // eval "$(ssh-agent -s)" and the like set up the shell; what the tool itself runs was checked above.
        const args = words.slice(1);
        if (args.length && args.every((w) => { const t = onlySub(w); return !!t && SETUP_TOOLS.has(base(t[0] ?? '')); })) return OK;
        return nested(a.join(' '));
      }
      case 'ssh': {
        // Everything after the computer's name runs there: ending sessions on another box is just as bad.
        const i = skipOptions(a, 'BbcDEeFIiJLlmOopQRSWw');
        if (i >= a.length) return OK;
        const remote = a.slice(i + 1).join(' ');
        if (remote) return nested(remote);
        return fromInput();
      }
      case 'find': {
        for (let i = 0; i < a.length; i++) {
          if (['-exec', '-execdir', '-ok', '-okdir'].includes(a[i])) {
            let j = i + 1;
            while (j < a.length && a[j] !== ';' && a[j] !== '+') j++;
            const inner = /** @type {Cmd} */ ({ words: words.slice(i + 2, j + 1), heredocs: [], herestrings: [], pipe: -1, pipeIndex: 0 });
            const v = checkCmd(inner, () => false, env, depth + 1, vars);
            if (v.refused) return v;
            i = j;
          }
        }
        return OK;
      }
      default: break;
    }
    if (SHELLS.has(name)) {
      // bash -c '...', sh -lc "...": check the text it runs. Without -c it reads <<EOF or <<< (or a script file).
      let i = 0, dashC = false;
      for (; i < a.length; i++) {
        const w = a[i];
        if (w === '--') { i++; break; }
        if (w === '-o' || w === '+o' || w === '-O' || w === '+O' || w === '--rcfile' || w === '--init-file') { i++; continue; }
        if (w.startsWith('--')) continue;
        if (/^[-+][A-Za-z]+$/.test(w)) { if (w.startsWith('-') && w.includes('c')) dashC = true; if (/[oO]$/.test(w)) i++; continue; }
        break;
      }
      // bash -n FILE, sh -n -c '...': a syntax check that reads the commands and runs none of them (not even BASH_ENV).
      // (Only with something to read, a file, -c text or input given on the line: with none it might be reading a
      // terminal, and an interactive shell ignores -n.)
      const reads = i < a.length || c.heredocs.length > 0 || c.herestrings.length > 0 || !!feeder || (c.redirs ?? []).some((r) => r.op === '<' || r.op === '<>');
      if (reads && syntaxOnly(name, a.slice(0, i))) return OK;
      if (dashC) return a[i] !== undefined ? nested(a[i]) : OK;
      if (i < a.length) return runFile(words[1 + i]);
      return fromInput();
    }
    const rest = words.slice(1);
    switch (name) {
      case 'tmux': {
        // "$(tmux display -p '#S')" is this session's own name.
        const texts = rest.map((w) => (env.own && asksOwnSession(w) ? env.own : w.text));
        const v = checkTmux(texts, env, depth, vars);
        if (v.refused) return v;
        // tmux -C (control mode) reads tmux commands from its input.
        const { opts: top, rest: tr } = tmuxOptions(texts, 'cfLST');
        if (!top.C) return OK;
        const global = texts.slice(0, texts.length - tr.length);
        // What it reads: a here-document or here-string, the command piped into it, a file after < or <> (one this line
        // wrote, else one already there that the guard reads). Text the guard can't see ('curl ... | tmux -C',
        // 'tmux -C < <(...)', a file it can't open) goes straight to the server: refused on CodeWorks' server, where it
        // could be kill-server, and left alone on another server.
        const { where: at } = tmuxServer(top, env, vars, true);
        const unseen = (/** @type {string} */ what) => refuse('unclear', `This feeds tmux control mode (tmux -C) on CodeWorks' tmux server the commands in ${what}, and the guard can't see what they are: they could be kill-server.`);
        const feeds = [...c.heredocs, ...c.herestrings];
        if (feeder) {
          const t = producedText(feeder, vars);
          if (t === null || t === SEEN) { if (at.cwSocket) return unseen(`what '${shown(textsOf(feeder).join(' '))}' writes`); }
          else feeds.push(t);
        }
        for (const r of c.redirs ?? []) {
          if (r.op !== '<' && r.op !== '<>') continue;
          const f = expand(r.target.text, vars);
          /** @type {string | null} */ let t;
          if (r.target.proc && r.target.subs.length) { const last = r.target.subs[r.target.subs.length - 1]; t = last.length ? producedText(last[last.length - 1], vars) : null; if (t === SEEN) t = null; }
          else {
            t = writtenFile(f, vars);
            if (t === null) t = readTmuxFile(f, false, env, vars).text;
            else if (t === SEEN || t === MARK) t = null;
          }
          if (t === null) { if (at.cwSocket) return unseen(`'${shown(f)}'`); continue; }
          feeds.push(t);
        }
        for (const t of feeds) { const fv = checkTmux([...global, ...tmuxWords(t)], env, depth + 1, vars); if (fv.refused) return fv; }
        return OK;
      }
      case 'pkill': return checkPkill(rest.map((w) => w.text), env, vars);
      case 'killall': return checkKillall(rest.map((w) => w.text), env, vars);
      case 'fuser': return checkFuser(rest.map((w) => w.text), env, vars);
      case 'killall5': return refuse('killall', "'killall5' stops every program on the computer, and that includes every CodeWorks session.");
      case 'kill': return checkKill(rest, fedByFinder, env, vars);
      case 'adb': return checkAdb(rest.map((w) => w.text));
      default:
        // A shell function this command line defined: what its arguments would run, as if it ran "$@".
        if (vars.has(FUNC + first)) { words = rest; continue; }
        // ./script.sh or /tmp/x.sh that this command line wrote.
        if (first.includes('/')) { const text = writtenFile(first, vars); if (text !== null) return runFile(words[0]); }
        if (interpreter(name)) {
          // python3 -c "os.system('tmux kill-server')": the guard doesn't read other languages, so tmux and kill-server
          // close together in the program's text (its words, its input, or a file this line wrote) count as kill-server.
          const texts = [...rest.map((w) => w.text), ...c.heredocs, ...c.herestrings];
          for (const w of rest) { const t = writtenFile(w.text, vars); if (t !== null && t !== SEEN && t !== MARK) texts.push(t); }
          if (feeder) { const t = producedText(feeder, vars); if (t !== null && t !== SEEN) texts.push(t); }
          if (texts.some((t) => TMUX_KILL_TEXT.test(t))) return refuse('tmux-kill-server', `${KILL_SERVER} This ${name} program runs tmux kill-server.`);
        }
        return OK;
    }
  }
  return OK;
}

/**
 * The guard's decision for one command line.
 * @param {string} command @param {Partial<GuardSetup>} [env] @param {{ timeLimitMs?: number }} [limits] (for tests)
 * @returns {Verdict}
 */
export function checkCommand(command, env = {}, limits = {}) {
  const text = String(command);
  if (text.length > MAX_COMMAND) {
    return refuse('too-long', `This command is ${text.length} characters long, more than the ${MAX_COMMAND} the guard checks in the time it has, so it can't tell whether it is safe. Split it into shorter commands (long text for a file can go through the Write tool).`);
  }
  /** @type {GuardEnv} */
  const e = {
    own: env.own ?? '', ownPane: env.ownPane ?? '', tmuxEnv: env.tmuxEnv ?? '', socket: env.socket || 'codeworks', cwd: env.cwd ?? '',
    limits: { left: MAX_TOTAL, deadline: Date.now() + (limits.timeLimitMs ?? MAX_MS) },
  };
  try { return checkScript(text, e); } catch (err) {
    if (err instanceof Unclear) return refuse(err.rule, err.reason);
    // Too deep for JavaScript itself: as unclear as a command gets.
    if (err instanceof RangeError) return refuse('unclear', TOO_DEEP);
    return OK;
  }
}

/** What Claude reads when a command is refused. @param {string} reason */
export function refusalText(reason) {
  return [
    'CodeWorks session guard: this command was not run.',
    reason,
    'Do not run it again, and do not write it another way to get round this guard.',
    `If it really has to run, ask ${ownerName()} first with a question card (the AskUserQuestion tool): say exactly what you want to run and why. If they agree, they can switch the session guard off in CodeWorks (Settings › Claude Code hooks › Session guard › Remove), and then it can run.`,
  ].join('\n');
}

// ---- running as the hook -------------------------------------------------------------------------------------------------

/** @param {string[]} argv @param {string} name */
const argOf = (argv, name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] ?? '' : ''; };

/** The value of an "Authorization: <value>" line (any case), else ''. @param {string} header */
function authValue(header) {
  const colon = header.indexOf(':');
  if (colon < 0 || header.slice(0, colon).toLowerCase() !== 'authorization') return '';
  const value = header.slice(colon + 1).trim();
  return value.includes('\n') ? '' : value;
}

/**
 * Tell CodeWorks, so the refusal shows in Activity. Uses the same key as CodeWorks' other hooks; skipped without it.
 * @param {Record<string, unknown>} input @param {{ rule: string, reason: string }} v @param {string[]} argv
 */
async function report(input, v, argv) {
  const port = Number(argOf(argv, '--port'));
  // A pane CodeWorks started has its own key file; the shared one is for anything else.
  const authFile = process.env.CODEWORKS_KEY_FILE || argOf(argv, '--auth');
  if (!port || !authFile) return;
  let header;
  try { header = fs.readFileSync(authFile, 'utf8').trim(); } catch { return; }
  const auth = authValue(header);
  if (!auth) return;
  const body = {
    hook_event_name: 'GuardRefused', session_id: input.session_id, cwd: input.cwd, agent_id: input.agent_id, agent_type: input.agent_type,
    tool_name: input.tool_name, tool_use_id: input.tool_use_id, tool_input: input.tool_input, rule: v.rule, reason: v.reason,
  };
  try {
    await fetch(`http://127.0.0.1:${port}/api/hooks`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: auth }, body: JSON.stringify(body), signal: AbortSignal.timeout(1500),
    });
  } catch { /* CodeWorks is down: the refusal still stands */ }
}

async function main() {
  const argv = process.argv.slice(2);
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  /** @type {Record<string, unknown>} */ let input;
  try { input = JSON.parse(raw); } catch { return 0; }
  const ti = /** @type {Record<string, unknown> | undefined} */ (input?.tool_input);
  const command = ti && typeof ti.command === 'string' ? ti.command : '';
  if (!command) return 0;
  const v = checkCommand(command, {
    own: process.env.CODEWORKS_TMUX ?? '', ownPane: process.env.TMUX_PANE ?? '', tmuxEnv: process.env.TMUX ?? '', socket: argOf(argv, '--socket') || 'codeworks',
    cwd: typeof input.cwd === 'string' ? input.cwd : '',
  });
  if (!v.refused) return 0;
  process.stderr.write(refusalText(v.reason) + '\n');
  await report(input, v, argv);
  return 2;
}

const self = fileURLToPath(import.meta.url);
let isMain;
try { isMain = !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(self); } catch { isMain = false; }
if (isMain) main().then((code) => process.exit(code), () => process.exit(0));
