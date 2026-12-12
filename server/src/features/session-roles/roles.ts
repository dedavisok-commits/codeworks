import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hasUnsafeChar } from '../../lib/promptData.js';
import { STARTERS, type StarterRole } from './starters.js';

/**
 * Session roles: a role is one plain Markdown file, `~/.claude/roles/<name>.md` (the person's) or
 * `<project>/.claude/roles/<name>.md` (the project's, which wins over a person's role of the same name). Its front matter may
 * hold only description, model, mode, effort and skills; the text after it is the first message. CodeWorks reads it (not
 * Claude Code's --agent) and the New session dialog fills its own boxes from it. A role never starts anything by itself: what
 * the dialog sends is the same body it always sends, checked by POST /api/sessions as always. So nothing here can carry
 * settings, hooks, tools, environment or folders into a session, and a key that tries is a refusal, not an ignored word.
 *
 * A project's .claude/roles file is someone else's text after a clone, so it is read as strictly as launch parts are:
 * every part of the path is checked for links, the file is opened without following a link, it is size-capped before it is
 * read, and nothing here runs a regex over uncut text.
 */
export const ROLE_LIMITS = {
  /** A whole file, in bytes. */
  fileBytes: 16 * 1024,
  /** The first message, in characters. */
  messageChars: 8000,
  descriptionChars: 200,
  /** Skills named by one role. */
  skills: 10,
  skillChars: 60,
  /** Role files read from one folder. */
  filesPerFolder: 100,
} as const;
export const ROLE_MODELS = ['opus', 'sonnet', 'haiku'] as const;
export const ROLE_MODES = ['manual', 'acceptEdits', 'auto', 'plan'] as const;
export const ROLE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export const ROLE_KEYS = ['description', 'model', 'mode', 'effort', 'skills'] as const;
const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SKILL = /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,59}$/;

export interface RoleView {
  name: string; source: 'project' | 'user'; description: string;
  model?: string; mode?: string; effort?: string; skills: string[]; message: string;
  /** False when the file broke a rule that makes it unsafe or unreadable: it is listed with why, and cannot be picked. */
  usable: boolean;
  problems: string[];
  /** A user role of this name exists too and this project's role is the one used. */
  shadows?: boolean;
}

const home = () => process.env.CODEWORKS_TEST_CLAUDE_HOME || os.homedir();
export const userRolesDir = () => path.join(home(), '.claude', 'roles');
export const projectRolesDir = (projectReal: string) => path.join(projectReal, '.claude', 'roles');

const O_READ = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | (fs.constants.O_NONBLOCK ?? 0);

/** True when every part of `dir` below `base` is a real folder (not a link). `base` itself is trusted (the real project or home folder). */
function plainFolderBelow(base: string, dir: string): string | null {
  const rel = path.relative(base, dir);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return 'the roles folder is not inside its base folder';
  let at = base;
  for (const part of rel.split(path.sep)) {
    at = path.join(at, part);
    let st: fs.Stats;
    try { st = fs.lstatSync(at); } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable'; }
    if (st.isSymbolicLink()) return `${part} is a link`;
    if (!st.isDirectory()) return `${part} is not a folder`;
  }
  return null;
}

/** After the lstat walk: the folder's real path must be exactly where the walk led (nothing resolved elsewhere on the way). */
function realDirProblem(base: string, dir: string): string | null {
  try {
    const expected = path.join(fs.realpathSync(base), path.relative(base, dir));
    return fs.realpathSync(dir) === expected ? null : 'the roles folder leads somewhere else';
  } catch { return 'unreadable'; }
}

/** Parses a role file's text. `name` is the file's name without .md. Pure: no file access. */
export function parseRole(name: string, text: string, source: 'project' | 'user'): RoleView {
  const role: RoleView = { name, source, description: '', skills: [], message: '', usable: true, problems: [] };
  const refuse = (why: string) => { role.usable = false; role.problems.push(why); };
  if (!NAME.test(name)) refuse(`the file name "${name.slice(0, 40)}" must be lowercase letters, digits and hyphens, up to 40 characters`);
  let body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  // Control, invisible and direction-changing characters (the list the prompt-data quoting uses) could hide an instruction the textarea does not show.
  if (hasUnsafeChar(body)) { refuse('the file has control, invisible or direction-changing characters'); return role; }
  if (/^---[ \t]*\r?\n/.test(body)) {
    // The front matter ends at the first line that is exactly ---. Read line by line (no regex over the whole text).
    const lines = body.split('\n');
    let end = -1;
    for (let i = 1; i < lines.length; i++) if (lines[i].replace(/\r$/, '').trimEnd() === '---') { end = i; break; }
    if (end < 0) { refuse('the front matter starts with --- but never ends'); return role; }
    const seen = new Set<string>();
    for (const raw of lines.slice(1, end)) {
      const line = raw.replace(/\r$/, '');
      if (!line.trim() || line.trimStart().startsWith('#')) continue;
      const kv = /^([A-Za-z][A-Za-z0-9_-]{0,39}):[ \t]*(.{0,2000})$/.exec(line);
      if (!kv) { refuse(`a front matter line is not "key: value": ${JSON.stringify(line.slice(0, 40))}`); continue; }
      const key = kv[1];
      const val = kv[2].trim().replace(/^(["'])(.*)\1$/, '$2');
      if (!(ROLE_KEYS as readonly string[]).includes(key)) { refuse(`"${key}" is not a role key. A role fills in description, model, mode, effort and skills only; it cannot set tools, settings, hooks or environment`); continue; }
      if (seen.has(key)) { refuse(`"${key}" is given twice`); continue; }
      seen.add(key);
      if (key === 'description') role.description = val.slice(0, ROLE_LIMITS.descriptionChars);
      else if (key === 'model') { if ((ROLE_MODELS as readonly string[]).includes(val)) role.model = val; else role.problems.push(`model "${val.slice(0, 30)}" is not one of ${ROLE_MODELS.join(', ')}; left as it was`); }
      else if (key === 'effort') { if ((ROLE_EFFORTS as readonly string[]).includes(val)) role.effort = val; else role.problems.push(`effort "${val.slice(0, 30)}" is not one of ${ROLE_EFFORTS.join(', ')}; left as it was`); }
      else if (key === 'mode') {
        if ((ROLE_MODES as readonly string[]).includes(val)) role.mode = val;
        else if (val === 'bypassPermissions') role.problems.push('mode bypassPermissions is not allowed in a role file; the mode is left as it was. Pick Bypass by hand in the dialog if you want it');
        else role.problems.push(`mode "${val.slice(0, 30)}" is not one of ${ROLE_MODES.join(', ')}; left as it was`);
      } else if (key === 'skills') {
        const list = val.replace(/^\[(.*)\]$/, '$1').split(',').map((s) => s.trim().replace(/^(["'])(.*)\1$/, '$2')).filter(Boolean);
        if (list.length > ROLE_LIMITS.skills) { refuse(`more than ${ROLE_LIMITS.skills} skills are named`); continue; }
        const badSkill = list.find((s) => !SKILL.test(s));
        if (badSkill !== undefined) { refuse(`skill name ${JSON.stringify(badSkill.slice(0, 40))} is not a plain name`); continue; }
        role.skills = list;
      }
    }
    body = lines.slice(end + 1).join('\n');
  }
  const message = body.replace(/^\s*\n/, '').trimEnd();
  if (message.length > ROLE_LIMITS.messageChars) { refuse(`the first message is longer than ${ROLE_LIMITS.messageChars} characters`); }
  else role.message = message;
  return role;
}

/** The role files of one folder. `base` is the real project or home folder the roles folder must sit under. */
export function readRolesFolder(base: string, dir: string, source: 'project' | 'user'): RoleView[] {
  const bad = plainFolderBelow(base, dir) ?? realDirProblem(base, dir);
  if (bad) {
    // A missing folder is normal. A link or a plain file where the folder should be is listed, never followed.
    return bad === 'missing' || bad === 'unreadable' ? [] : [{ name: '(roles folder)', source, description: '', skills: [], message: '', usable: false, problems: [`the roles folder was not read: ${bad}`] }];
  }
  let names: string[];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.md')).sort(); } catch { return []; }
  const out: RoleView[] = [];
  for (const file of names.slice(0, ROLE_LIMITS.filesPerFolder)) {
    const name = file.slice(0, -3);
    const full = path.join(dir, file);
    const fail = (why: string): RoleView => ({ name, source, description: '', skills: [], message: '', usable: false, problems: [why] });
    let st: fs.Stats;
    try { st = fs.lstatSync(full); } catch { out.push(fail('the file could not be read')); continue; }
    if (st.isSymbolicLink()) { out.push(fail('the file is a link, so it was not read')); continue; }
    if (!st.isFile()) { out.push(fail('this is not a plain file')); continue; }
    if (st.size > ROLE_LIMITS.fileBytes) { out.push(fail(`the file is larger than ${ROLE_LIMITS.fileBytes / 1024} KB`)); continue; }
    let text: string;
    let fd: number | undefined;
    try {
      fd = fs.openSync(full, O_READ);
      const fst = fs.fstatSync(fd);
      if (!fst.isFile() || fst.size > ROLE_LIMITS.fileBytes) { out.push(fail('the file changed while it was read')); continue; }
      const buf = Buffer.alloc(fst.size);
      const n = fs.readSync(fd, buf, 0, fst.size, 0);
      text = buf.subarray(0, n).toString('utf8');
    } catch (e) {
      out.push(fail((e as NodeJS.ErrnoException).code === 'ELOOP' ? 'the file is a link, so it was not read' : 'the file could not be read')); continue;
    } finally { if (fd !== undefined) fs.closeSync(fd); }
    out.push(parseRole(name, text, source));
  }
  if (names.length > ROLE_LIMITS.filesPerFolder) out.push({ name: '(more files)', source, description: '', skills: [], message: '', usable: false, problems: [`only the first ${ROLE_LIMITS.filesPerFolder} role files were read`] });
  return out;
}

/** All roles for a project folder (null: only the person's), a project role winning over a person's of the same name. A to Z. */
export function listRoles(projectReal: string | null): RoleView[] {
  const user = readRolesFolder(home(), userRolesDir(), 'user');
  const project = projectReal ? readRolesFolder(projectReal, projectRolesDir(projectReal), 'project') : [];
  const byName = new Map<string, RoleView>();
  const extra: RoleView[] = [];
  for (const r of user) byName.set(r.name, r);
  for (const r of project) {
    const was = byName.get(r.name);
    // A project file that can't be used never hides a usable role of the person's; it is listed beside it with its reason.
    if (was && was.usable && !r.usable) { extra.push({ ...r, name: `${r.name} (this project)` }); continue; }
    byName.set(r.name, was && was.usable ? { ...r, shadows: true } : r);
  }
  return [...byName.values(), ...extra].sort((a, b) => a.name.localeCompare(b.name));
}

/** A starter as the file text a person would write (what "Copy to my roles" saves). */
export function starterFile(s: StarterRole): string {
  return `---\ndescription: ${s.description}\nmodel: ${s.model}\nmode: ${s.mode}\neffort: ${s.effort}\n---\n${s.message}\n`;
}

export function starterView(s: StarterRole): RoleView {
  return { name: s.name, source: 'user', description: s.description, model: s.model, mode: s.mode, effort: s.effort, skills: [], message: s.message, usable: true, problems: [] };
}

/**
 * Saves a starter as ~/.claude/roles/<name>.md for the person. The roles folder is made if it is not there (a plain mkdir, never
 * through a link); the file is made exclusively and without following a link, so nothing is overwritten. Returns the path.
 */
export function copyStarter(name: string): string {
  const s = STARTERS.find((x) => x.name === name);
  if (!s) throw Object.assign(new Error('No such starter role'), { statusCode: 404 });
  const claude = path.join(home(), '.claude');
  const dir = userRolesDir();
  for (const d of [claude, dir]) {
    let st: fs.Stats | null = null;
    try { st = fs.lstatSync(d); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    if (!st) fs.mkdirSync(d, { mode: d === claude ? 0o700 : 0o755 });
    else if (st.isSymbolicLink() || !st.isDirectory()) throw Object.assign(new Error(`${d} is a link or not a folder, so nothing was written`), { statusCode: 409 });
  }
  const file = path.join(dir, `${s.name}.md`);
  let fd: number;
  try { fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o644); } catch (e) {
    const c = (e as NodeJS.ErrnoException).code;
    if (c === 'EEXIST' || c === 'ELOOP') throw Object.assign(new Error(`${s.name}.md is already in your roles folder; nothing was overwritten`), { statusCode: 409 });
    throw e;
  }
  try { fs.writeSync(fd, starterFile(s)); } finally { fs.closeSync(fd); }
  return file;
}
