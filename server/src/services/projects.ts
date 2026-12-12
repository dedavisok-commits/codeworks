import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parsePlan, parseStatus, type PlanSummary } from '../lib/plan.js';
import type { Ctx } from '../ctx.js';
import type { ProjectRoots } from '../lib/normalize.js';
import type { Settings } from './settings.js';
import { isAllowedRoot } from '../routes/projects.js';

const run = promisify(execFile);

export interface ProjectInfo {
  name: string; path: string; root: string;
  branch?: string; dirty?: number; lastActivity?: number; lastCommit?: { hash: string; subject: string; ts: number };
  phase?: string; focus?: string; blockers?: string;
  plan?: PlanSummary & { file: string };
}

/**
 * The Android apps folder (Settings › androidRoot) is usable when it is an absolute path to a real folder (not a link)
 * strictly inside one of the allowed project roots. root is its real path; otherwise why says, in plain words, what's
 * wrong (New project shows it and keeps the Android app type off).
 */
export function androidRootStatus(s: Pick<Settings, 'projectRoots' | 'androidRoot'>): { root: string | null; why?: string } {
  const r = s.androidRoot;
  const no = (why: string) => ({ root: null, why });
  if (typeof r !== 'string' || !r.trim()) return no('No Android apps folder is set in Settings.');
  if (!path.isAbsolute(r) || r.includes('\0')) return no(`The Android apps folder in Settings (${r}) is not an absolute path.`);
  let st: fs.Stats;
  try { st = fs.lstatSync(r); } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return no(code === 'ENOENT' ? `The Android apps folder ${r} doesn't exist yet. Make it, or pick another in Settings.` : `The Android apps folder ${r} can't be looked at (${code ?? (e as Error).message}).`);
  }
  if (st.isSymbolicLink()) return no(`The Android apps folder ${r} is a link; CodeWorks only uses real folders there. Point Settings at the folder itself.`);
  if (!st.isDirectory()) return no(`The Android apps folder ${r} is not a folder.`);
  let real: string;
  try { real = fs.realpathSync(r); } catch (e) { return no(`The Android apps folder ${r} can't be resolved (${(e as Error).message}).`); }
  const roots = s.projectRoots.filter((x) => isAllowedRoot(x)).flatMap((x) => { try { return [fs.realpathSync(x)]; } catch { return []; } });
  if (!isAllowedRoot(real) || !roots.some((x) => real.startsWith(x + path.sep))) {
    return no(`The Android apps folder ${r} is not inside one of the project folders in Settings (${s.projectRoots.join(', ') || 'none'}). Move it there, or change Settings.`);
  }
  return { root: real };
}

export interface ProjectDir { name: string; path: string; root: string }

const SKIP = new Set(['node_modules', 'vendor', 'lost+found']);

const MAX_MARKER_READ = 256 * 1024;

/** The first bytes of a plain file, opened without following a link; null when it's missing, a link or not a file. */
function headOf(file: string): string | null {
  let fd: number;
  // O_NONBLOCK: a FIFO named CLAUDE.md must not hang the scan (fstat then says it isn't a file).
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch { return null; }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return null;
    const buf = Buffer.alloc(Math.min(st.size, MAX_MARKER_READ));
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, n).toString('utf8');
  } catch { return null; } finally { fs.closeSync(fd); }
}

/**
 * The apps in the Android apps folder: its real child folders (not hidden, not links) that New project › Android app
 * made. One is an app when its CLAUDE.md has the "## This app" section with its "Package id" line, or when it is its own
 * git repo that the folder's .gitignore lists as /<name>/. Anything else there (docs/ from a board, an interview or the
 * style guide, scripts/) belongs to the Android apps folder's own project, never a project of its own.
 */
export function androidAppDirs(androidRoot: string): ProjectDir[] {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(androidRoot, { withFileTypes: true }); } catch { return []; }
  const ignored = new Set((headOf(path.join(androidRoot, '.gitignore')) ?? '').split(/\r?\n/).map((l) => /^\/([^/\s]+)\/$/.exec(l.trim())?.[1]).filter((n): n is string => !!n));
  const out: ProjectDir[] = [];
  for (const e of entries.slice(0, 1000)) {
    if (!e.isDirectory() || e.name.startsWith('.') || SKIP.has(e.name)) continue;
    const dir = path.join(androidRoot, e.name);
    const md = headOf(path.join(dir, 'CLAUDE.md')) ?? '';
    const isApp = (/^## This app[ \t]*$/m.test(md) && /^\s*-\s*Package id:\s*[a-z]/m.test(md)) || (ignored.has(e.name) && fs.existsSync(path.join(dir, '.git')));
    if (isApp) out.push({ name: e.name, path: dir, root: androidRoot });
  }
  return out;
}

/**
 * The folders whose children are projects (the project roots), plus, as roots.apps, the apps in the Android apps folder
 * when it is usable (androidAppDirs). Only those app folders are projects of their own; the Android apps folder stays one
 * project, as a child of its root, and its other folders stay part of it. Every project scan and project lookup uses this
 * (listProjectDirs, projectOf, projectForCwd read roots.apps).
 */
export function scanRootsOf(s: Pick<Settings, 'projectRoots' | 'androidRoot'>): ProjectRoots {
  const roots: ProjectRoots = [...s.projectRoots];
  const a = androidRootStatus(s).root;
  if (!a) return roots;
  // The Android apps folder is itself a project root: every child of it is a project already.
  const same = s.projectRoots.some((x) => { try { return path.resolve(x) === a || fs.realpathSync(x) === a; } catch { return path.resolve(x) === a; } });
  if (!same) roots.apps = androidAppDirs(a);
  return roots;
}

/**
 * Project folders = direct children of each existing root (hidden folders and dependency dirs skipped), plus the
 * Android apps in roots.apps (scanRootsOf).
 */
export function listProjectDirs(roots: ProjectRoots): ProjectDir[] {
  const out: ProjectDir[] = [];
  for (const root of roots) {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.') || SKIP.has(e.name)) continue;
      out.push({ name: e.name, path: path.join(root, e.name), root });
    }
  }
  for (const a of roots.apps ?? []) if (!out.some((p) => p.path === a.path)) out.push({ ...a });
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The project, other than `dir`, that already uses this folder name, or undefined. CodeWorks tells projects apart by
 * folder name (sessions, tmux names, events, Home), so New project refuses a name in use, for plain projects and apps alike.
 */
export function projectNamed(s: Pick<Settings, 'projectRoots' | 'androidRoot'>, name: string, dir: string): ProjectDir | undefined {
  return listProjectDirs(scanRootsOf(s)).find((p) => p.name === name && path.resolve(p.path) !== path.resolve(dir));
}

/** Repo-local config must never execute code when CodeWorks merely reads status (fsmonitor, hooks, pagers). */
export const SAFE_GIT = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.pager=cat', '-c', 'diff.external=', '-c', 'core.attributesFile=/dev/null', '--no-pager'];

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await run('git', [...SAFE_GIT, '-C', cwd, ...args], { timeout: 8000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } });
  return stdout;
}

function readIf(file: string): string | null {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

export async function projectInfo(p: { name: string; path: string; root: string }): Promise<ProjectInfo> {
  const info: ProjectInfo = { ...p };
  for (const rel of ['PLAN.md', 'docs/PLAN.md']) {
    const md = readIf(path.join(p.path, rel));
    if (md !== null) { info.plan = { ...parsePlan(md), file: rel }; break; }
  }
  const status = readIf(path.join(p.path, 'STATUS.md'));
  if (status) {
    const s = parseStatus(status);
    info.phase = s.phase; info.focus = s.focus ?? s['current focus']; info.blockers = s.blockers;
  }
  try {
    info.branch = (await git(p.path, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
    info.dirty = (await git(p.path, ['status', '--porcelain'])).split('\n').filter(Boolean).length;
    const log = (await git(p.path, ['log', '-1', '--format=%h%x09%ct%x09%s'])).trim();
    if (log) { const [hash, ct, subject] = log.split('\t'); info.lastCommit = { hash, ts: Number(ct) * 1000, subject }; }
  } catch { /* not a git repo, or no commits */ }
  try {
    info.lastActivity = Math.max(fs.statSync(p.path).mtimeMs, info.lastCommit?.ts ?? 0);
  } catch { /* gone */ }
  return info;
}

export async function scanProjects(roots: string[]): Promise<ProjectInfo[]> {
  return await Promise.all(listProjectDirs(roots).map(projectInfo));
}

/** Rescan every 30s (git state changes without file events we watch) and push when something changed. */
export function startProjectScanner(ctx: Ctx, intervalMs = 30_000): { refresh: () => Promise<void> } {
  let prev = '';
  let busy = false;
  const lastHash = new Map<string, string>(); // project path → last seen commit 
  const refresh = async () => {
    if (busy) return;
    busy = true;
    try {
      const projects = await scanProjects(scanRootsOf(ctx.settings.get()));
      ctx.snapshot.projects = projects;
      for (const p of projects) {
        const h = p.lastCommit?.hash;
        if (!h) continue;
        const old = lastHash.get(p.path);
        lastHash.set(p.path, h);
        if (old === undefined || old === h) continue; // first sighting only seeds
        ctx.sessions.ingest({
          ts: Date.now(), session_id: '', project: p.name, agent: 'main', kind: 'commit',
          summary: `Commit ${h} in ${p.name}: ${p.lastCommit!.subject}`,
          payload: { hash: h, subject: p.lastCommit!.subject, path: p.path },
        });
      }
      const sig = JSON.stringify(projects);
      if (sig !== prev) { prev = sig; ctx.bus.broadcast({ t: 'projects', projects }); }
    } finally { busy = false; }
  };
  void refresh();
  setInterval(() => void refresh(), intervalMs).unref();
  return { refresh };
}
