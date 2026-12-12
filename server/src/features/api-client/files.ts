import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { gitStr } from '../../services/gitops.js';
import { MAX_REQ_BYTES, REQ_DIR, REQ_EXT, REQ_NAME, SECRETS_FILE, VAR_NAME, parseRequest, varsOf, type RequestFile } from './format.js';

/**
 * The request files in a project. Every path part below the project's real folder is looked at with lstat and a link or a
 * non-plain file is refused; files are opened with O_NOFOLLOW; a new file is written whole to a temporary name and only then put in
 * place, and an existing one is replaced only when the person said so. Same rules as Flows (features/flows/files.ts).
 */

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const IGNORE_LINE = `${REQ_DIR}/${SECRETS_FILE}`;

export function requestsDir(project: string, create = false): string | null {
  const dir = path.join(project, REQ_DIR);
  let st: fs.Stats | null = null;
  try { st = fs.lstatSync(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw bad(400, 'The requests folder can\'t be read.'); }
  if (!st) {
    if (!create) return null;
    try { fs.mkdirSync(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; } // made meanwhile: it is judged below
    st = fs.lstatSync(dir);
  }
  if (st.isSymbolicLink() || !st.isDirectory()) throw bad(400, 'The project\'s requests is a link or not a folder, so CodeWorks does not use it.');
  if (fs.realpathSync(dir) !== dir) throw bad(400, 'The requests folder is not inside the project.');
  return dir;
}

function readPlain(file: string, max: number): string {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw bad(400, 'Not a plain file.');
    if (st.size > max) throw bad(400, 'The file is too large.');
    return fs.readFileSync(fd, 'utf8');
  } finally { if (fd !== null) fs.closeSync(fd); }
}

export interface RequestInfo { name: string; method: string; url: string; sha?: string; problem?: string }

export function listRequests(project: string): RequestInfo[] {
  const dir = requestsDir(project);
  if (!dir) return [];
  const out: RequestInfo[] = [];
  for (const f of fs.readdirSync(dir).sort().slice(0, 200)) {
    if (!f.endsWith(REQ_EXT)) continue;
    const name = f.slice(0, -REQ_EXT.length);
    if (!REQ_NAME.test(name)) continue;
    try {
      if (!fs.lstatSync(path.join(dir, f)).isFile()) continue;
      const text = readPlain(path.join(dir, f), MAX_REQ_BYTES);
      const r = parseRequest(text, name);
      out.push({ name, method: r.method, url: r.url.slice(0, 200), sha: shaOf(text) });
    } catch (e) { out.push({ name, method: '', url: '', problem: (e as Error).message.slice(0, 200) }); }
  }
  return out;
}

export function readRequest(project: string, name: string): { request: RequestFile; text: string } {
  if (!REQ_NAME.test(name)) throw bad(400, 'name must be lower-case letters, digits and hyphens');
  const dir = requestsDir(project);
  if (!dir) throw bad(404, 'This project has no requests folder.');
  let text: string;
  try { text = readPlain(path.join(dir, name + REQ_EXT), MAX_REQ_BYTES); } catch (e) {
    const c = (e as NodeJS.ErrnoException).code;
    if (c === 'ENOENT') throw bad(404, `There is no request called ${name}.`);
    if (c === 'ELOOP') throw bad(400, 'That request file is a link, so CodeWorks does not open it.');
    throw e;
  }
  try { return { request: parseRequest(text, name), text }; } catch (e) { throw bad(400, `The request file ${name}${REQ_EXT} can't be used: ${(e as Error).message}`); }
}

export function writeRequest(project: string, name: string, text: string, overwrite: boolean): string {
  if (!REQ_NAME.test(name)) throw bad(400, 'name must be lower-case letters, digits and hyphens');
  const dir = requestsDir(project, true)!;
  const dirStat = fs.lstatSync(dir);
  const final = path.join(dir, name + REQ_EXT);
  let existing: fs.Stats | null = null;
  try { existing = fs.lstatSync(final); } catch { /* new */ }
  if (existing && (existing.isSymbolicLink() || !existing.isFile())) throw bad(400, 'A link or folder is already there under that name.');
  if (existing && !overwrite) throw bad(409, `There is already a request called ${name}. Choose another name, or replace it on purpose.`);
  const tmp = path.join(dir, `.${name}.${randomBytes(6).toString('hex')}.tmp`);
  const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o644);
  let open = true;
  try {
    fs.writeFileSync(fd, text);
    open = false;
    fs.closeSync(fd);
    // The folder must still be the one that was checked (not swapped for a link while the file was written).
    const again = fs.lstatSync(dir);
    if (again.isSymbolicLink() || again.ino !== dirStat.ino || again.dev !== dirStat.dev || fs.realpathSync(dir) !== dir) throw bad(409, 'The requests folder changed while the file was written, so nothing was saved.');
    if (overwrite) fs.renameSync(tmp, final);
    else { fs.linkSync(tmp, final); fs.unlinkSync(tmp); }
  } catch (e) {
    if (open) { try { fs.closeSync(fd); } catch { /* already closed */ } } // a failed write (a full disk) must not keep the file open
    try { fs.unlinkSync(tmp); } catch { /* gone */ }
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw bad(409, `There is already a request called ${name}.`);
    throw e;
  }
  return final;
}

/** requests/.secrets.env: KEY=VALUE lines (names in capitals). A missing file, a link or a bad file means no values. */
export function readValues(project: string): Record<string, string> {
  const dir = requestsDir(project);
  if (!dir) return {};
  let t: string;
  try { t = readPlain(path.join(dir, SECRETS_FILE), 8192); } catch { return {}; }
  const out: Record<string, string> = {};
  for (const line of t.split('\n').slice(0, 100)) {
    const m = /^\s*([A-Z][A-Z0-9_]{0,40})\s*=\s*(.*?)\s*$/.exec(line.slice(0, 600));
    if (!m || !VAR_NAME.test(m[1])) continue;
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

/**
 * Makes sure the project's .gitignore keeps requests/.secrets.env out of git, once a request uses {{NAME}} values. Appends one line to
 * a plain .gitignore (made if there is none); a link or a non-file is left alone and reported. Returns what happened.
 */
export function ensureIgnored(project: string): 'added' | 'already' | 'refused' {
  const file = path.join(project, '.gitignore');
  let st: fs.Stats | null = null;
  try { st = fs.lstatSync(file); } catch { /* none */ }
  if (st && (st.isSymbolicLink() || !st.isFile())) return 'refused';
  let current = '';
  if (st) { try { current = readPlain(file, 64 * 1024); } catch { return 'refused'; } }
  const lines = current.split('\n').map((l) => l.trim().replace(/^\//, ''));
  if (lines.includes(IGNORE_LINE) || lines.includes(`${REQ_DIR}/`) || lines.includes(REQ_DIR) || lines.includes(SECRETS_FILE) || lines.includes('.secrets.env')) return 'already';
  const add = `${current && !current.endsWith('\n') ? '\n' : ''}${IGNORE_LINE}\n`;
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o644);
  try { fs.writeSync(fd, add); } finally { fs.closeSync(fd); }
  return 'added';
}

/** Does git track requests/.secrets.env (its values would be in the history)? Asked of git, through the hardened run the other features use (no hooks, no fsmonitor, no filters). */
export async function secretsTracked(project: string): Promise<boolean> {
  try { await gitStr(project, ['--literal-pathspecs', 'ls-files', '--error-unmatch', '--', `${REQ_DIR}/${SECRETS_FILE}`]); return true; } catch { return false; }
}

/** The short fingerprint of a request file's text: what the person was shown. */
export const shaOf = (text: string): string => createHash('sha256').update(text).digest('hex');

export const usesValues = (r: RequestFile): boolean => varsOf(r).length > 0;
