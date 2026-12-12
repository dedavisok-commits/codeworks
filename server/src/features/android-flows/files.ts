import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { FLOW_NAME_RE, FLOW_SUFFIX, MAX_FLOW_BYTES, SECRET_NAME_RE } from './format.js';

/**
 * The files of mobile flows, with the same file rules as browser flows: every part of a path is
 * looked at with lstat and a link is refused, the folder's real path must stay under the project's real root, a file is
 * opened with O_NOFOLLOW, a new file is written to a temp name and then linked into place (so it never replaces one), and
 * a file is replaced only when the caller says so. `project` is always a real, checked project folder.
 */

const bad = (msg: string, statusCode = 400) => Object.assign(new Error(msg), { statusCode });
export const FLOWS_DIR = 'flows';
export const SECRETS_FILE = '.secrets.env';
const MAX_SECRETS_BYTES = 16 * 1024;
const MAX_FLOWS = 200;

export const fileOf = (name: string) => `${name}${FLOW_SUFFIX}`;
export const nameOk = (name: unknown): name is string => typeof name === 'string' && FLOW_NAME_RE.test(name);

/** The project's flows folder if it is a plain folder under the project (null when there is none); a link is refused. */
export function flowsDir(project: string): string | null {
  const dir = path.join(project, FLOWS_DIR);
  let st: fs.Stats;
  try { st = fs.lstatSync(dir); } catch { return null; }
  if (!st.isDirectory()) throw bad('The project\'s flows folder is a link or not a folder, so CodeWorks will not use it.', 409);
  const real = fs.realpathSync(dir);
  if (path.dirname(real) !== project) throw bad('The project\'s flows folder is not inside the project.', 409);
  return dir;
}

/** The mobile flow files in the folder: only plain files with the right name and a sane size. */
export function listFlowNames(project: string): Array<{ name: string; bytes: number; tooBig: boolean }> {
  const dir = flowsDir(project);
  if (!dir) return [];
  const out: Array<{ name: string; bytes: number; tooBig: boolean }> = [];
  for (const f of fs.readdirSync(dir).sort()) {
    if (!f.endsWith(FLOW_SUFFIX)) continue;
    const name = f.slice(0, -FLOW_SUFFIX.length);
    if (!FLOW_NAME_RE.test(name)) continue;
    let st: fs.Stats;
    try { st = fs.lstatSync(path.join(dir, f)); } catch { continue; }
    if (!st.isFile()) continue;
    out.push({ name, bytes: st.size, tooBig: st.size > MAX_FLOW_BYTES });
    if (out.length >= MAX_FLOWS) break;
  }
  return out;
}

/** Read a regular file without following a link, at most `max` bytes (null when missing). A link or other kind is refused. */
function readPlain(file: string, max: number, what: string): string | null {
  let st: fs.Stats;
  try { st = fs.lstatSync(file); } catch { return null; }
  if (!st.isFile()) throw bad(`${what} is a link or not a plain file, so CodeWorks will not read it.`, 409);
  if (st.size > max) throw bad(`${what} is larger than ${Math.round(max / 1024)} KB.`, 413);
  let fd: number;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); } catch { throw bad(`${what} cannot be opened (a link?).`, 409); }
  try {
    if (!fs.fstatSync(fd).isFile()) throw bad(`${what} is not a plain file.`, 409);
    const buf = Buffer.alloc(Math.min(st.size, max));
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, n).toString('utf8');
  } finally { fs.closeSync(fd); }
}

/** The text of one flow file, or null when it is not there. */
export function readFlowText(project: string, name: string): string | null {
  if (!nameOk(name)) throw bad('Bad flow name');
  const dir = flowsDir(project);
  return dir ? readPlain(path.join(dir, fileOf(name)), MAX_FLOW_BYTES, `flows/${fileOf(name)}`) : null;
}

/**
 * Save a flow: a temp file in the same folder (O_EXCL, O_NOFOLLOW), then linked into place. With replace false a file
 * already there is never touched (409). With replace true only a plain file is replaced (renamed over).
 */
export function writeFlowText(project: string, name: string, text: string, replace: boolean): void {
  if (!nameOk(name)) throw bad('Bad flow name');
  // The size counts the final newline added below, so a save that succeeds always gives a file the reads accept.
  const body = text.endsWith('\n') ? text : `${text}\n`;
  if (Buffer.byteLength(body, 'utf8') > MAX_FLOW_BYTES) throw bad(`A flow is up to ${MAX_FLOW_BYTES / 1024} KB.`, 413);
  let dir = flowsDir(project);
  if (!dir) { dir = path.join(project, FLOWS_DIR); fs.mkdirSync(dir, { mode: 0o755 }); flowsDir(project); }
  const dest = path.join(dir, fileOf(name));
  let exists = false;
  try { const st = fs.lstatSync(dest); exists = true; if (!st.isFile()) throw bad(`flows/${fileOf(name)} is a link or not a plain file, so CodeWorks will not replace it.`, 409); } catch (e) { if ((e as { statusCode?: number }).statusCode) throw e; }
  if (exists && !replace) throw bad(`flows/${fileOf(name)} already exists. Choose Replace to overwrite it.`, 409);
  const tmp = path.join(dir, `.${fileOf(name)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o644);
  try {
    try { fs.writeSync(fd, body); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    if (replace) fs.renameSync(tmp, dest);
    else { try { fs.linkSync(tmp, dest); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw bad(`flows/${fileOf(name)} already exists.`, 409); throw e; } fs.unlinkSync(tmp); }
  } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}

/** `.secrets.env` in the project: NAME=value lines. Only names matching SECRET_NAME_RE are kept; a missing file is an empty map. */
export function readSecrets(project: string): Map<string, string> {
  const text = readPlain(path.join(project, SECRETS_FILE), MAX_SECRETS_BYTES, SECRETS_FILE);
  const out = new Map<string, string>();
  if (!text) return out;
  for (const line of text.slice(0, MAX_SECRETS_BYTES).split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]{0,39})=(.*)$/.exec(line.slice(0, 600));
    if (!m || !SECRET_NAME_RE.test(m[1])) continue;
    let v = m[2].trim();
    if (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v.endsWith(v[0])) v = v.slice(1, -1);
    out.set(m[1], v);
  }
  return out;
}

/**
 * A warning when `.secrets.env` exists but git would commit it: tracked, or in a git folder and not ignored. Null when
 * there is no such file, no git folder, or git cannot say. Reads nothing from the file.
 */
export async function secretsGitWarning(project: string): Promise<string | null> {
  try { if (!fs.lstatSync(path.join(project, SECRETS_FILE)).isFile()) return null; } catch { return null; }
  const git = (args: string[]) => new Promise<number | null>((resolve) => {
    execFile('git', ['-C', project, ...args], { timeout: 3000 }, (err) => resolve(!err ? 0 : typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : null));
  });
  if ((await git(['rev-parse', '--git-dir'])) !== 0) return null;
  if ((await git(['ls-files', '--error-unmatch', '--', SECRETS_FILE])) === 0) return `${SECRETS_FILE} is tracked by git, so its secrets are in the project's history. Remove it from git and add it to .gitignore.`;
  if ((await git(['check-ignore', '-q', '--', SECRETS_FILE])) === 1) return `${SECRETS_FILE} is not in .gitignore, so a commit could include it. Add it to .gitignore.`;
  return null;
}
