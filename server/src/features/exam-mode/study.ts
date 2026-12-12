import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MAIN, SECOND, type AccountId } from '../../services/accounts.js';
import { applyInstall } from '../../services/hookInstaller.js';
import type { StudyLaunch } from '../../services/sessions.js';
import { readExamFlag, type ExamState, type ReadOpts } from './flag.js';
import { studyHeld } from './hold.js';

/**
 * The read-only study start: while this server's exam flag says an exam is on (flag.ts) and the hold is lifted
 * (hold.ts), a new or restarted session starts with Claude Code's --restricted flag and a short --tools list: Claude's
 * built-in tools for commands, edits and the web are off, and it keeps Read, Grep and Glob. --tools limits built-in tools
 * only, so the start also loads no Mods and no feature plugin folders, skips every MCP server from settings files
 * (--strict-mcp-config) and refuses every tool of the bridge mod but its read-only ones (--disallowedTools); the run on the
 * real test server (hold.ts) found nothing else reachable. Sessions already running when the exam starts keep what they
 * had until they are restarted.
 *
 * --restricted reads no user, project or local settings file, and CodeWorks' hooks live in the account's user settings, so
 * the account's whole `hooks` block (CodeWorks' own entries made current, and any other hook the person has there, a
 * safety hook included) goes into the launch's --settings file instead. Only `hooks` is copied: never `env` (it holds the
 * shared hook key), and nothing else.
 *
 * Two more parts, from the run on the real test server (2026-11-11):
 *  - The person's own `!` shell commands: --restricted and --tools leave them running. Claude Code runs every shell command
 *    (the `!` ones and every command hook alike) through CLAUDE_CODE_SHELL_PREFIX, one argument, the command as written.
 *    So a study start sets it to a small script of its own (studyShellGuard) that runs only the exact commands of the
 *    launch's settings (its hooks and status line, matched by their sha256) and refuses everything else.
 *  - The prompt editor (Ctrl+G, and /memory's files): with EDITOR and VISUAL unset Claude Code opens vi, which runs
 *    the editor outside the shell prefix, and vi's `:!` ran any command. So a study start also sets EDITOR and VISUAL
 *    to the guard (Sessions.studyGuardEnv): it gets a file name, refuses it (exit 126), and no editor opens.
 *
 * A study start is fail closed (Sessions.startHere): one whose study launch can't be made, or whose shell guard can't be
 * written, is refused. It never starts as a coordinator, and carries no --remote-control, no feature environment and no
 * feature extra folders.
 *  - The system prompt: Claude Code records a conversation's system prompt on its first request and reuses it on every
 *    resume (--system-prompt-snapshot, on by default), so a resumed conversation kept the study note after the exam, or
 *    missed it during one. A study start passes --system-prompt-snapshot off (Sessions.startHere): its prompt is made fresh
 *    and never recorded, so a later normal resume records the normal prompt (or keeps the one recorded before the exam).
 */

/** The tools a study session keeps (read, search, list). One place, so a teacher's answer can change it in one edit. */
export const STUDY_TOOLS: readonly string[] = ['Read', 'Grep', 'Glob'];

/** The bridge mod's MCP server name, as its tools are named (mcp__<server>__<tool>). */
export const BRIDGE_SERVER = 'codeworks-bridge';
/** The bridge's tools a study session keeps: they only read CodeWorks' own lists and the editor's state. */
export const BRIDGE_READ_ONLY: readonly string[] = ['editor_state', 'error_inbox_list', 'waiting_on_you_list'];
/**
 * Every other bridge tool, refused in a study session (they change CodeWorks' lists, drive the console browser on the web,
 * hand work to other sessions, or have Gemini make a picture or watch a video). exam-mode.test.ts reads the bridge's source and fails when a tool is in neither list.
 */
export const BRIDGE_REFUSED: readonly string[] = [
  'ask_claude_answer', 'ask_claude_helper', 'console_change', 'console_do', 'console_finish', 'console_key', 'console_look',
  'console_note', 'console_request', 'console_sites', 'error_inbox_mark', 'handoff_request', 'make_image', 'report_findings',
  'security_finding_add', 'waiting_on_you_add', 'waiting_on_you_update', 'watch_video',
];
/** The --disallowedTools list of a study start. */
export function studyDisallowed(): string[] {
  return BRIDGE_REFUSED.map((t) => `mcp__${BRIDGE_SERVER}__${t}`);
}

/** What the session is told at its start. */
export function studyNote(until: number): string {
  return `This is a read-only study session: an exam is on until ${hhmm(until)} on this server. Your built-in tools for `
    + 'commands, edits and the web are off, and so are the person\'s own ! shell commands and the prompt editor (Ctrl+G, '
    + '/memory; do not suggest them); you can '
    + 'read, search and list files in this project to explain them. Help the person understand; do not write their answers '
    + 'for them.';
}

/** What a refused shell command says (the person sees it under their `!` command). */
export function studyShellRefusal(until: number): string {
  return `CodeWorks: shell commands are off in this study session (an exam is on until ${hhmm(until)}).`;
}

/**
 * Every shell command a launch's settings run: each command hook's command (any event, any matcher) and the status
 * line's. These are what the study session's shell guard lets through, exactly as written.
 */
export function settingsCommands(settings: Record<string, unknown>): string[] {
  const out = new Set<string>();
  const hooks = settings.hooks;
  if (hooks && typeof hooks === 'object' && !Array.isArray(hooks)) {
    for (const groups of Object.values(hooks as Record<string, unknown>)) {
      if (!Array.isArray(groups)) continue;
      for (const g of groups) {
        const list = g && typeof g === 'object' ? (g as { hooks?: unknown }).hooks : undefined;
        if (!Array.isArray(list)) continue;
        for (const h of list) {
          if (!h || typeof h !== 'object') continue;
          const { type, command } = h as { type?: unknown; command?: unknown };
          if ((type === undefined || type === 'command') && typeof command === 'string' && command) out.add(command);
        }
      }
    }
  }
  const line = settings.statusLine;
  if (line && typeof line === 'object' && typeof (line as { command?: unknown }).command === 'string' && (line as { command: string }).command) out.add((line as { command: string }).command);
  return [...out];
}

/**
 * The study session's shell guard: a bash script Claude Code runs every shell command through (CLAUDE_CODE_SHELL_PREFIX
 * gives it the command as its one argument). It runs a command only when it is, byte for byte, one of `settings`'
 * commands (settingsCommands, compared by sha256), and refuses anything else with studyShellRefusal: the person's own
 * `!` commands come wrapped in Claude Code's own setup lines, so they never match. It is the study session's prompt
 * editor too (EDITOR and VISUAL), which it refuses the same way: an editor gets a file name. Written per launch beside its
 * settings file (features/launchFiles.ts). It runs as `bash -p` (no BASH_ENV, no functions from the environment) and calls
 * sha256sum by its full path, so nothing in the environment can change what it checks.
 */
export function studyShellGuard(settings: Record<string, unknown>, until: number): string {
  const sums = [...new Set(settingsCommands(settings).map((c) => crypto.createHash('sha256').update(c, 'utf8').digest('hex')))].sort();
  return [
    // -p: bash reads no BASH_ENV and takes no functions from the environment, so an exported function named like a
    // command below (printf, sha256sum) can't stand in for it; sha256sum by its full path for the same reason. The hook
    // it lets through runs under bash -p too, so the environment can't change what that runs either.
    '#!/bin/bash -p',
    '# CodeWorks exam mode: the shell guard of one read-only study session (server/src/features/exam-mode/study.ts).',
    "# It runs only this session's own hooks; the person's own ! commands and the prompt editor (EDITOR, VISUAL) are refused.",
    'if [ "$#" -eq 1 ]; then',
    '  sum=$(printf \'%s\' "$1" | /usr/bin/sha256sum)',
    '  case "${sum%% *}" in',
    ...(sums.length ? [`    ${sums.join('|')}) exec /bin/bash -p -c "$1" ;;`] : []),
    '  esac',
    'fi',
    `printf '%s\\n' '${studyShellRefusal(until)}' >&2`,
    'exit 126',
    '',
  ].join('\n');
}

/** HH:MM in this server's own time zone. */
export function hhmm(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** The account's user settings file (Main: ~/.claude/settings.json; claude2: ~/.claude2/settings.json). */
export function accountSettingsFile(account: AccountId): string {
  return path.join(account === '2' ? SECOND.dir : MAIN.dir, 'settings.json');
}

/**
 * The hooks block for a study session: the account's own `hooks` (when the file has an object there) with CodeWorks'
 * entries put in their current form; CodeWorks' entries alone when the file is missing or can't be read.
 *
 * One event the person wrote wrong (a value that isn't a list) never costs them the rest: that event alone is left out,
 * and every other one, a safety hook included, still goes in. Each thing left out is said in `skipped` (plain words, a
 * cw_launch_skip event each, through StudyLaunch.skipped), so a study session never quietly runs without a hook the
 * person had. A missing file says nothing: there was nothing to carry.
 */
export function studyHooks(settingsFile: string, skipped: string[] = []): Record<string, unknown> {
  let hooks: Record<string, unknown> = {};
  let text: string | null = null;
  try { text = fs.readFileSync(settingsFile, 'utf8'); } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') skipped.push(`the account's settings file (${settingsFile}) could not be read, so its own hooks are not in the study session: ${String((e as Error)?.message ?? e).split('\n')[0].slice(0, 160)}`);
  }
  if (text !== null) {
    let j: unknown;
    try { j = JSON.parse(text); } catch {
      skipped.push(`the account's settings file (${settingsFile}) isn't valid JSON, so its own hooks are not in the study session`);
    }
    const h = j && typeof j === 'object' ? (j as { hooks?: unknown }).hooks : undefined;
    if (h && typeof h === 'object' && !Array.isArray(h)) hooks = { ...(h as Record<string, unknown>) };
    else if (h !== undefined) skipped.push(`"hooks" in the account's settings file (${settingsFile}) isn't an object, so its own hooks are not in the study session`);
  }
  // An event whose value isn't a list: applyInstall refuses the whole block for it (CodeWorks' events), and Claude Code
  // could not run it either. Left out alone, said by name.
  for (const [ev, v] of Object.entries(hooks)) {
    if (Array.isArray(v)) continue;
    delete hooks[ev];
    skipped.push(`"hooks.${ev}" in the account's settings file (${settingsFile}) isn't a list, so that event's hooks are not in the study session (its other hooks are)`);
  }
  try { return applyInstall({ hooks } as never, 'study-session', {}).hooks as Record<string, unknown>; } catch (e) {
    skipped.push(`the account's own hooks could not be carried into the study session, so only CodeWorks' own go in: ${String((e as Error)?.message ?? e).split('\n')[0].slice(0, 160)}`);
    return applyInstall({} as never, 'study-session', {}).hooks as Record<string, unknown>;
  }
}

export interface StudyOpts extends ReadOpts { settingsFile?: (account: AccountId) => string }

/** Tests only: where the flag and settings are read (a scratch file, the test's own user as its owner). */
let testOpts: StudyOpts = {};
export function setExamOptsForTests(o: StudyOpts): StudyOpts {
  if (!process.env.VITEST || process.env.NODE_ENV !== 'test') throw new Error('setExamOptsForTests is for tests only');
  const was = testOpts;
  testOpts = o;
  return was;
}

/** This server's exam now, as the banner and the start read it: the flag, and whether the hold is on. */
export function examNow(o: ReadOpts = testOpts): ExamState & { held: boolean } {
  return { ...readExamFlag(o), held: studyHeld() };
}

/**
 * The start a session gets now: a study start while an exam is on and the hold is lifted, else null (as usual). It throws
 * only when an exam is on and its study start could not be made (the hold and the flag are read without ever throwing):
 * Sessions then refuses the start, never starting a session with every tool during an exam.
 */
export function studyStart(account: AccountId, o: StudyOpts = testOpts): StudyLaunch | null {
  if (studyHeld()) return null;
  const exam = readExamFlag(o);
  if (!exam.on) return null;
  const until = exam.until;
  try {
    const skipped: string[] = [];
    const hooks = studyHooks((o.settingsFile ?? accountSettingsFile)(account), skipped);
    return { tools: [...STUDY_TOOLS], disallowed: studyDisallowed(), hooks, note: studyNote(until), shellGuard: (settings) => studyShellGuard(settings, until), until, ...(skipped.length ? { skipped } : {}) };
  } catch (e) {
    throw new Error(`an exam is on until ${hhmm(until)}, but its read-only study start could not be made: ${String((e as Error)?.message ?? e).split('\n')[0]!.slice(0, 160)}`, { cause: e });
  }
}
