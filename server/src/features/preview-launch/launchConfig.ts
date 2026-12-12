import fs from 'node:fs';
import path from 'node:path';
import { resolveInside } from '../../lib/fsafe.js';
import { FolderProbe } from '../../lib/folderSafety.js';
import { looksSecret } from '../../lib/secretish.js';
import { hasUnsafeChar } from '../../lib/promptData.js';
import { validatePort } from '../../services/previewProxy.js';
import { readUnder } from '../rule-budget/budget.js';
import { envNameProblem } from '../rules.js';

/**
 * Reads `.claude/launch.json` (second half): the file Claude's desktop app keeps for how to start a project's dev servers
 * (name, runtimeExecutable, runtimeArgs, port, autoPort, cwd, env, program, args, url; a top-level version and autoVerify). Its
 * format is the desktop app's, read from its documentation, so unknown fields are ignored and a failed read says what could not be
 * read. Comments are allowed in it. Nothing here runs anything: an entry becomes a plain description (what would be run, where, on
 * which port) or a problem in plain words. The command is a program and a list of arguments, never a shell line.
 */

export const MAX_FILE = 128 * 1024;
const MAX_ENTRIES = 30;
const MAX_ARGS = 50;
const MAX_ARG = 500;

/** Remove // and block comments outside strings (a // inside a string, such as a URL, stays). Linear in the text. */
export function stripComments(text: string): string {
  let out = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < n && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, Math.min(j + 1, n));
      i = j + 1;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < n && text[i] !== '\n') i++;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end < 0 ? n : end + 2;
      out += ' ' + text.slice(i, stop).replace(/[^\n]+/g, ''); // newlines stay, so a line number still points at the right line
      i = stop;
    } else { out += c; i++; }
  }
  return out;
}

export interface LaunchEntry {
  name: string;
  /** The program and its arguments, as they would be run (no shell). */
  exec: string;
  args: string[];
  /** The folder it runs in, as a project-relative path ('.' for the project). */
  cwdRel: string;
  cwd: string;
  port: number | null;
  url: string | null;
  autoPort: boolean;
  envNames: string[];
  /** Why it cannot be started, in plain words. */
  problem?: string;
  /** Fields in the entry that are not read. */
  ignored: string[];
}
export interface LaunchFile { state: 'missing' | 'ok' | 'problem'; why?: string; version: string | null; entries: LaunchEntry[]; /** Entries past MAX_ENTRIES that are not read. */ more: number }

/**
 * Characters that make what is shown differ from what is run: every format character (\p{Cf}: zero-width, bidi controls, the
 * Arabic and other number signs), every control (C0, DEL, C1), the line and paragraph separators, private-use and unassigned
 * code points, and every space but the plain one (a no-break or wide space reads as a gap between two arguments). Checked on
 * the whole string, on top of hasUnsafeChar's list.
 */
const MISLEADING = /[\p{Cf}\p{Cc}\p{Zl}\p{Zp}\p{Co}\p{Cn}\p{Cs}]|(?! )\p{Zs}/u;
export const misleading = (x: string): boolean => MISLEADING.test(x) || hasUnsafeChar(x, '');

const KNOWN = new Set(['name', 'runtimeExecutable', 'runtimeArgs', 'port', 'autoPort', 'cwd', 'env', 'program', 'args', 'url']);
const plainStr = (x: unknown, max: number): x is string => typeof x === 'string' && x.length > 0 && x.length <= max && !x.includes('\0') && !/[\x00-\x1f]/.test(x);
const argList = (x: unknown): string[] | null => (x === undefined ? [] : Array.isArray(x) && x.length <= MAX_ARGS && x.every((a) => typeof a === 'string' && a.length <= MAX_ARG && !a.includes('\0')) ? (x as string[]) : null);

/**
 * Where JSON.parse gave up, as a character position, or null. Newer Node versions name it in the message; older ones do not, so the
 * first prefix that fails for a reason other than "the text ended" is found by halving (a prefix of valid JSON-so-far only ever fails by
 * ending too soon). The message itself is never passed on: it can quote the file.
 */
export function errorPosition(text: string, message: string): number | null {
  const at = /position (\d+)/.exec(message.slice(0, 300));
  if (at) return Math.min(Number(at[1]), text.length);
  const early = (k: number) => { try { JSON.parse(text.slice(0, k)); return false; } catch (x) { return /end of JSON input|Unterminated string|Unexpected end/i.test((x as Error).message.slice(0, 200)); } };
  if (early(text.length)) return null;
  let lo = 0; let hi = text.length; // lo is a prefix that is not yet wrong, hi one that is
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (early(mid)) lo = mid; else hi = mid; }
  return hi;
}

export function readLaunchFile(projectReal: string): LaunchFile {
  const none = (state: LaunchFile['state'], why?: string): LaunchFile => ({ state, ...(why ? { why } : {}), version: null, entries: [], more: 0 });
  const r = readUnder(projectReal, ['.claude', 'launch.json'], MAX_FILE);
  if (!r) return none('missing');
  if ('why' in r) return none('problem', `.claude/launch.json ${r.why}.`);
  let j: unknown;
  const stripped = stripComments(r.text);
  try { j = JSON.parse(stripped); } catch (e) {
    // Only the place is reported (line and column), never the parser's message, which can quote the file's text.
    const pos = errorPosition(stripped, (e as Error).message);
    let where = '';
    if (pos !== null) { const pre = stripped.slice(0, pos); where = ` near line ${pre.split('\n').length}, column ${pre.length - pre.lastIndexOf('\n')}`; }
    return none('problem', `.claude/launch.json could not be read as JSON${where}.`);
  }
  const cfgs = (j as { configurations?: unknown } | null)?.configurations;
  if (!j || typeof j !== 'object' || !Array.isArray(cfgs)) return none('problem', '.claude/launch.json has no "configurations" list.');
  const version = typeof (j as { version?: unknown }).version === 'string' ? (j as { version: string }).version.slice(0, 20) : null;
  const probe = new FolderProbe();
  const entries: LaunchEntry[] = [];
  const names = new Set<string>();
  for (const raw of cfgs.slice(0, MAX_ENTRIES)) {
    const c = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    // Names of fields that are not read: cut, and anything invisible or odd shown as a question mark.
    const ignored = Object.keys(c).filter((k) => !KNOWN.has(k)).slice(0, 10).map((k) => (hasUnsafeChar(k, '') ? '?' : k.slice(0, 40)));
    const e: LaunchEntry = { name: '', exec: '', args: [], cwdRel: '.', cwd: projectReal, port: null, url: typeof c.url === 'string' && !hasUnsafeChar(c.url.slice(0, 200), '') ? c.url.slice(0, 200) : null, autoPort: c.autoPort !== false, envNames: [], ignored };
    const fail = (why: string) => { e.problem ??= why; };
    // Hidden characters (controls, zero-width, direction changers) in anything that is shown or run: the entry is not usable.
    const strs: unknown[] = [c.name, c.runtimeExecutable, c.program, c.cwd, ...(Array.isArray(c.runtimeArgs) ? c.runtimeArgs : []), ...(Array.isArray(c.args) ? c.args : []),
      ...(c.env && typeof c.env === 'object' && !Array.isArray(c.env) ? Object.entries(c.env as Record<string, unknown>).slice(0, 40).flat() : [])];
    const hidden = strs.some((x) => typeof x === 'string' && misleading(x));
    if (hidden) fail('It holds hidden characters.');
    const ws = (x: string) => x.split('${workspaceFolder}').join(projectReal);
    if (!plainStr(c.name, 80) || hasUnsafeChar(c.name, '')) { e.name = '(no name)'; fail('It has no usable name.'); } else { e.name = c.name; if (names.has(c.name)) fail('Another entry has the same name.'); names.add(c.name); }
    // cwd: ${workspaceFolder} is the project; the folder must stay inside it, be a real folder, and not be .git or a locked one.
    if (c.cwd !== undefined) {
      if (typeof c.cwd !== 'string' || c.cwd.length > 300) fail('Its cwd is not a plain path.');
      else {
        try {
          const real = resolveInside(projectReal, ws(c.cwd));
          if (!fs.statSync(real).isDirectory()) fail('Its cwd is not a folder.');
          else if (path.relative(projectReal, real).split(path.sep).includes('.git')) fail('Its cwd is inside .git.');
          else if (probe.lockedWhy(real)) fail('Its cwd is a folder CodeWorks keeps locked.');
          else { e.cwd = real; e.cwdRel = path.relative(projectReal, real) || '.'; }
        } catch (x) { fail((x as { statusCode?: number }).statusCode === 403 ? 'Its cwd is outside the project.' : 'Its cwd is not there.'); }
      }
    }
    const rargs = argList(c.runtimeArgs)?.map(ws) ?? null; const pargs = argList(c.args)?.map(ws) ?? null;
    if (!rargs || !pargs) fail('Its arguments must be a list of short strings.');
    if (c.runtimeExecutable !== undefined && c.program !== undefined) fail('It has both runtimeExecutable and program.');
    else if (c.runtimeExecutable !== undefined) {
      if (!plainStr(c.runtimeExecutable, 200) || /\s/.test(c.runtimeExecutable)) fail('Its runtimeExecutable is not a plain program name or path.');
      else {
        e.exec = c.runtimeExecutable;
        // A relative path to a program inside the project (./node_modules/.bin/vite) must stay in the project.
        if (e.exec.includes('/') && !path.isAbsolute(e.exec)) { try { resolveInside(projectReal, path.join(e.cwd, e.exec)); } catch { fail('Its runtimeExecutable is outside the project.'); } }
        e.args = rargs ?? [];
        if (pargs) e.args = [...e.args, ...pargs];
      }
    } else if (c.program !== undefined) {
      if (!plainStr(c.program, 300)) fail('Its program is not a plain path.');
      else { try { const p = resolveInside(projectReal, ws(c.program)); if (!fs.statSync(p).isFile()) fail('Its program is not a file.'); else { e.exec = 'node'; e.args = [...(rargs ?? []), p, ...(pargs ?? [])]; } } catch (x) { fail((x as { statusCode?: number }).statusCode === 403 ? 'Its program is outside the project.' : 'Its program is not there.'); } }
    } else fail('It has neither runtimeExecutable nor program.');
    if (c.port === undefined) fail('It has no port, so Preview could not show it.');
    else if (typeof c.port !== 'number' || !Number.isInteger(c.port)) fail('Its port is not a whole number.');
    else if (validatePort(c.port) === null) fail(`Port ${c.port} is one Preview does not use (below 1024, CodeWorks' own, or a service's).`);
    else e.port = c.port;
    if (c.env !== undefined) {
      if (!c.env || typeof c.env !== 'object' || Array.isArray(c.env)) fail('Its env is not a list of names and values.');
      else for (const [k, v] of Object.entries(c.env as Record<string, unknown>).slice(0, 40)) {
        const bad = !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k) ? `${k.slice(0, 40)}: not a plain environment name` : envNameProblem(k);
        if (bad) { fail(`Its env has a name CodeWorks does not pass on (${bad}).`); continue; }
        if (typeof v !== 'string' || v.length > 500 || v.includes('\0')) { fail(`Its env value for ${k} is not a short string.`); continue; }
        if (looksSecret(v)) { fail(`Its env value for ${k} looks like a key or password; the file is committed, so keep it out of there.`); continue; }
        e.envNames.push(k); // the value was checked and is dropped: it stays in the file
      }
    }
    entries.push(e);
  }
  return { state: 'ok', version, entries, more: Math.max(0, cfgs.length - MAX_ENTRIES) };
}

/**
 * A program and its arguments as one line to paste into a POSIX shell: a word that isn't plain goes in single quotes (a quote inside
 * becomes '\''), so nothing in it ($(...), backticks, ${...}, !, *) is expanded and the shell gives the program back exactly the
 * arguments listed. A plain word (letters, digits and . / _ - + = : , @ %) stays as it is, except a program holding "=": bare, the
 * shell would read it as a variable to set (NAME=value) and run the next word instead, so it is always quoted.
 */
export function showCommand(exec: string, args: string[]): string {
  const q = (w: string) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(w) ? w : `'${w.split("'").join("'\\''")}'`);
  return [exec.includes('=') ? `'${exec.split("'").join("'\\''")}'` : q(exec), ...args.map(q)].join(' ');
}

/** The same with the folder first, to paste anywhere: `cd <folder> && <command>` (the folder quoted the same way). */
export function copyLine(cwd: string, exec: string, args: string[]): string {
  return `cd ${showCommand(cwd, [])} && ${showCommand(exec, args)}`;
}
