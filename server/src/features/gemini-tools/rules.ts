import fs from 'node:fs';
import path from 'node:path';

/**
 * Gemini tools: the stricter rules each agy run gets.
 * Made fresh for every run in the run's own folder (never bound writable into the sandbox), and shown to agy read-only
 * inside the sandbox (run.ts sandboxArgs) in place of agy's own settings file, plus two files in its customization folder.
 * The owner's own files are only read, never changed.
 *
 *  - settings.json: every deny rule of the owner's own agy settings, plus `read_url(*)` (no fetching web pages) and
 *    `download_url(*)`.
 *  - config/hooks.json and config/cw-gate.mjs: a PreToolUse hook on every tool, its helpers' tools included (agy's hook
 *    runner was checked on 2026-12-06: it sees the image helper's own generate_image and send_message calls). It allows a
 *    call only when its tool and its exact arguments are on the job's list, and denies everything else (web search, web
 *    pages, the browser, commands, writing, any other tool):
 *      picture: invoke_subagent of agy's own image-generator helper { Prompt, Role, TypeName }, generate_image
 *               { AspectRatio, ImageName, Prompt } (no reference pictures), and the helper's send_message
 *               { Message, Recipient } back to the job;
 *      video:   read_file { Path } of a file inside the job's work folder (an absolute path or a file: address with no
 *               host, resolved through links), so not agy's sign-in either.
 *    agy lets a tool call through when its hook fails (checked on 2026-12-06: a gate that exits 1 without an answer let a
 *    web search through), so the hook's command answers "deny" itself whenever the gate fails or takes over 30 s:
 *    `timeout -k 5 30 node <gate> || printf <deny>`, inside agy's own 60 s limit for the hook. The gate writes its one short
 *    answer synchronously (a half-written answer with exit 0 would get past the fallback).
 */

export type JobKind = 'image' | 'video';

/** The deny rules added to the owner's own. */
export const EXTRA_DENY = ['read_url(*)', 'download_url(*)'] as const;

/**
 * The calls each job may make: per tool, its argument names (every one a text) and which must be there. agy's real
 * argument names, as its hook runner passed them on 2026-12-06.
 */
export const GATE: Readonly<Record<JobKind, Readonly<Record<string, { keys: readonly string[]; required: readonly string[]; plain?: readonly string[] }>>>> = {
  image: {
    invoke_subagent: { keys: ['Prompt', 'Role', 'TypeName'], required: ['TypeName'] },
    // ImageName is a plain name (letters, digits, - and _), never a path.
    generate_image: { keys: ['AspectRatio', 'ImageName', 'Prompt'], required: ['Prompt'], plain: ['ImageName'] },
    send_message: { keys: ['Message', 'Recipient'], required: ['Message'] },
  },
  video: {
    read_file: { keys: ['Path'], required: ['Path'] },
  },
};

/** The hook's answer when the gate itself fails (single-quoted for sh: no apostrophe in it). */
export const FAIL_DENY = JSON.stringify({ decision: 'deny', reason: 'The CodeWorks gate did not answer, so this tool call is refused.' });
/** The gate's own time limit (seconds), inside the hook's. */
export const GATE_SECONDS = 30;
export const HOOK_SECONDS = 60;

/** A path the hook command may name: plain characters only, since sh reads it. */
const PLAIN = /^\/[A-Za-z0-9/._-]+$/;

/**
 * The owner's own deny rules, from agy's settings file (a plain file, at most 64 KB, of JSON, with a non-empty
 * permissions.deny list of words); throws otherwise, so his rules are never dropped without a word.
 */
export function ownerDenyRules(settingsFile: string): string[] {
  const st = fs.lstatSync(settingsFile);
  if (!st.isFile() || st.size > 65_536) throw new Error("agy's settings file is not a plain file of at most 64 KB");
  const j = JSON.parse(fs.readFileSync(settingsFile, 'utf8')) as Record<string, unknown> & { permissions?: { deny?: unknown } };
  if (!j || typeof j !== 'object' || 'deny' in j) throw new Error("agy's settings file is not in the shape CodeWorks knows");
  const deny = j.permissions?.deny;
  if (!Array.isArray(deny) || !deny.length || deny.some((x) => typeof x !== 'string' || !x)) throw new Error("agy's settings file has no deny rules CodeWorks can keep");
  return deny as string[];
}

/** The gate hook's script: plain JavaScript, no imports but Node's own, reading the call on stdin and printing its decision. */
export function gateScript(work: string, kind: JobKind): string {
  return `// CodeWorks' gate for one Gemini tools run (${kind}): made for this run only; see server/src/features/gemini-tools/rules.ts.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const WORK = ${JSON.stringify(work)};
const KIND = ${JSON.stringify(kind)};
const GATE = ${JSON.stringify(GATE[kind])};
// One short answer, written synchronously before the exit (a pipe write can still be pending at process.exit). Reasons are
// fixed words: nothing the call sent is repeated.
const say = (decision, reason) => { fs.writeSync(1, JSON.stringify(reason ? { decision, reason } : { decision })); process.exit(0); };
const no = (reason) => say('deny', reason);
/**
 * A file the job may read: an absolute path, or a file:/// address with nothing in it to decode, that starts with the work
 * folder, has no empty, . or .. part, and is still inside the work folder once the kernel resolves its links.
 */
function inside(x) {
  if (typeof x !== 'string' || !x || /[\\u0000-\\u001f\\u007f]/.test(x)) return false;
  let p = x;
  if (/^[a-z][a-z0-9+.-]*:/i.test(x)) {
    if (!x.startsWith('file:///') || /[%\\\\?#]/.test(x)) return false;
    let u;
    try { u = new URL(x); } catch { return false; }
    if (u.protocol !== 'file:' || u.host !== '') return false;
    try { p = fileURLToPath(u); } catch { return false; }
    if (p !== x.slice('file://'.length)) return false;
  }
  if (!p.startsWith(WORK + '/')) return false;
  if (p.slice(WORK.length + 1).split('/').some((part) => part === '' || part === '.' || part === '..')) return false;
  let real;
  let top;
  try { real = fs.realpathSync.native(p); top = fs.realpathSync.native(WORK); } catch { return false; }
  return real.startsWith(top + '/');
}
try {
  let input;
  try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { no('CodeWorks could not read this tool call, so it is refused.'); }
  const call = input && typeof input === 'object' ? input.toolCall : null;
  if (!call || typeof call !== 'object') no('CodeWorks could not read this tool call, so it is refused.');
  const name = typeof call.name === 'string' ? call.name : '';
  const args = call.args === undefined ? {} : call.args;
  const rule = Object.prototype.hasOwnProperty.call(GATE, name) ? GATE[name] : null;
  if (!rule) no('CodeWorks allows only the tools this ' + KIND + ' job needs; that tool is not one of them (no web search, web pages, browser, commands or writing).');
  if (!args || typeof args !== 'object' || Array.isArray(args)) no('CodeWorks could not read this tool call, so it is refused.');
  for (const [k, v] of Object.entries(args)) {
    if (!rule.keys.includes(k)) no('CodeWorks does not allow that argument for this job.');
    if (typeof v !== 'string') no('CodeWorks allows only plain text in these arguments.');
    if ((rule.plain || []).includes(k) && !/^[A-Za-z0-9_-]{1,64}$/.test(v)) no('A name here may hold only letters, digits, - and _.');
  }
  for (const k of rule.required) if (typeof args[k] !== 'string' || !args[k]) no('That call is missing something it needs.');
  if (name === 'invoke_subagent' && args.TypeName !== 'image-generator') no("Only agy's own image-generator helper may be started for this job.");
  if (name === 'read_file' && !inside(args.Path)) no('This job may read only the files in its own folder.');
  say('allow');
} catch { no('The CodeWorks gate failed, so this tool call is refused.'); }
`;
}

/** The hook's shell command: the gate, with a deny of its own when the gate fails or runs over its time (killed 5 s later). */
export function hookCommand(node: string, gate: string, seconds = GATE_SECONDS): string {
  if (!PLAIN.test(node) || !PLAIN.test(gate)) throw new Error('the Node program or the gate is not at a plain path');
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > GATE_SECONDS) throw new Error('the gate time is not a whole number of seconds up to 30');
  return `/usr/bin/timeout -k 5 ${seconds} ${node} ${gate} || printf '%s' '${FAIL_DENY}'`;
}

/**
 * Writes the run's rules into `dir` (a folder of the run's own, made by the caller, never bound writable into the
 * sandbox): settings.json, and config/ with hooks.json and the gate script. `home` is the home folder's path inside the
 * sandbox (the gate is named there by its absolute path); `node` is the Node program the hook runs.
 */
export function writeRules(dir: string, ownerSettings: string, work: string, home: string, kind: JobKind, node: string): void {
  const deny = [...new Set([...ownerDenyRules(ownerSettings), ...EXTRA_DENY])];
  const command = hookCommand(node, path.join(home, '.gemini', 'config', 'cw-gate.mjs'));
  fs.mkdirSync(path.join(dir, 'config'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dir, 'settings.json'), `${JSON.stringify({ permissions: { deny } }, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  fs.writeFileSync(path.join(dir, 'config', 'cw-gate.mjs'), gateScript(work, kind), { mode: 0o600, flag: 'wx' });
  const hooks = { 'codeworks-gate': { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command, timeout: HOOK_SECONDS }] }] } };
  fs.writeFileSync(path.join(dir, 'config', 'hooks.json'), `${JSON.stringify(hooks, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
}
