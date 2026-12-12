import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { FLOW_DIR, FLOW_EXT, FLOW_NAME, MAX_FLOW_BYTES, SECRETS_FILE, SECRET_NAME, checksOf, parseFlow, type Flow } from './format.js';

/**
 * The flow files in a project. Every path part below the project's real folder is looked at with lstat and a link or a
 * non-plain file is refused; files are opened with O_NOFOLLOW; a new file is written whole to a temporary name and only then put in
 * place (never half a file), and an existing one is replaced only when the person said so.
 */

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/** The flows folder of a project (real path of the project in): null when there is none; refuses a link or a non-folder. */
export function flowsDir(project: string, create = false): string | null {
  const dir = path.join(project, FLOW_DIR);
  let st: fs.Stats | null = null;
  try { st = fs.lstatSync(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw bad(400, 'The flows folder can\'t be read.'); }
  if (!st) {
    if (!create) return null;
    fs.mkdirSync(dir);
    st = fs.lstatSync(dir);
  }
  if (st.isSymbolicLink() || !st.isDirectory()) throw bad(400, 'The project\'s flows is a link or not a folder, so CodeWorks does not use it.');
  if (fs.realpathSync(dir) !== dir) throw bad(400, 'The flows folder is not inside the project.');
  return dir;
}

function readPlain(file: string, max: number): string {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw bad(400, 'Not a plain file.');
    if (st.size > max) throw Object.assign(bad(400, 'The file is too large.'), { tooLarge: true });
    return fs.readFileSync(fd, 'utf8');
  } finally { if (fd !== null) fs.closeSync(fd); }
}

export interface FlowInfo { name: string; steps: number; checks: number; problem?: string }

/** The project's flows with a one-line summary each; a file that doesn't parse is listed with its problem. */
export function listFlows(project: string): FlowInfo[] {
  const dir = flowsDir(project);
  if (!dir) return [];
  const out: FlowInfo[] = [];
  for (const f of fs.readdirSync(dir).sort().slice(0, 200)) {
    if (!f.endsWith(FLOW_EXT)) continue;
    const name = f.slice(0, -FLOW_EXT.length);
    if (!FLOW_NAME.test(name)) continue;
    try {
      const st = fs.lstatSync(path.join(dir, f));
      if (!st.isFile()) continue; // a link or a folder is not a flow
      const flow = parseFlow(readPlain(path.join(dir, f), MAX_FLOW_BYTES), name);
      out.push({ name, steps: flow.steps.length, checks: checksOf(flow).length });
    } catch (e) { out.push({ name, steps: 0, checks: 0, problem: (e as Error).message.slice(0, 200) }); }
  }
  return out;
}

export function readFlow(project: string, name: string): { flow: Flow; text: string } {
  if (!FLOW_NAME.test(name)) throw bad(400, 'name must be lower-case letters, digits and hyphens');
  const dir = flowsDir(project);
  if (!dir) throw bad(404, 'This project has no flows folder.');
  let text: string;
  try { text = readPlain(path.join(dir, name + FLOW_EXT), MAX_FLOW_BYTES); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw bad(404, `There is no flow called ${name}.`);
    if ((e as NodeJS.ErrnoException).code === 'ELOOP') throw bad(400, 'That flow file is a link, so CodeWorks does not open it.');
    throw e;
  }
  try { return { flow: parseFlow(text, name), text }; } catch (e) { throw bad(400, `The flow file ${name}${FLOW_EXT} can't be used: ${(e as Error).message}`); }
}

/** Writes the flow's text as flows/<name>.flow.json. An existing file is replaced only with `overwrite`. */
export function writeFlow(project: string, name: string, text: string, overwrite: boolean): string {
  if (!FLOW_NAME.test(name)) throw bad(400, 'name must be lower-case letters, digits and hyphens');
  const dir = flowsDir(project, true)!;
  const final = path.join(dir, name + FLOW_EXT);
  let existing: fs.Stats | null = null;
  try { existing = fs.lstatSync(final); } catch { /* new */ }
  if (existing && (existing.isSymbolicLink() || !existing.isFile())) throw bad(400, 'A link or folder is already there under that name.');
  if (existing && !overwrite) throw bad(409, `There is already a flow called ${name}. Choose another name, or replace it on purpose.`);
  const tmp = path.join(dir, `.${name}.${randomBytes(6).toString('hex')}.tmp`);
  const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o644);
  try {
    fs.writeFileSync(fd, text);
    fs.closeSync(fd);
    if (overwrite) fs.renameSync(tmp, final);
    else { fs.linkSync(tmp, final); fs.unlinkSync(tmp); } // link fails when the name appeared meanwhile: never replaces
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* gone */ }
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw bad(409, `There is already a flow called ${name}.`);
    throw e;
  }
  return final;
}

const MAX_SECRETS_BYTES = 8192;

/** flows/.secrets.env: KEY=VALUE lines (names in capitals); nothing else is read. Missing file: none. Every line is read
 *  whole (a value is never cut); a file over 8 KB is refused by name rather than read as holding no secrets. */
export function readSecrets(project: string): Record<string, string> {
  const dir = flowsDir(project);
  if (!dir) return {};
  let text: string;
  try { text = readPlain(path.join(dir, SECRETS_FILE), MAX_SECRETS_BYTES); } catch (e) {
    const c = (e as NodeJS.ErrnoException).code;
    if (c === 'ENOENT' || c === 'ELOOP') return {};
    if ((e as { tooLarge?: boolean }).tooLarge) {
      throw bad(400, `flows/${SECRETS_FILE} is too large (over 8 KB), so no secret is read from it. Keep only the KEY=VALUE lines the flows need.`);
    }
    if ((e as { statusCode?: number }).statusCode) return {}; // not a plain file
    throw e;
  }
  const out: Record<string, string> = {};
  // Windows line endings too: a line's \r is never part of its value.
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Z][A-Z0-9_]{0,40})\s*=(.*)$/.exec(line);
    if (!m || !SECRET_NAME.test(m[1])) continue;
    out[m[1]] = m[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}
