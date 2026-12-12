import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import type { Ctx } from '../../ctx.js';
import { dayOf } from '../../lib/ideasFile.js';
import { redactThenCut } from '../../lib/redactCut.js';
import { SECOND } from '../../services/accounts.js';
import { makePrivateDir } from '../../services/sessions.js';
import { transcriptsDirOf } from '../../services/transcripts.js';
import { featureStores } from '../loader.js';
import { includedProjects, type Included, type Left } from './included.js';
import { liveExports, removeOwnTree } from './backup.js';
import { workDir, type Outcome } from './store.js';

/**
 * Take everything with me: one .tar.gz to keep when the server goes away, built from an allow-list only:
 *  - projects/<name>/: each chosen project's folder as it is (links stored as links, never followed; another drive mounted
 *    inside is left out: --one-file-system);
 *  - conversations/<Claude Code's folder for it>/ (and conversations/claude2/<…>/ for the second account): that project's
 *    own conversations from each account's Claude Code projects folder (the folder named after that project's path, and
 *    each folder named after a subfolder of it whose conversations say they ran inside the project: sessions started in a
 *    subfolder; never a walk into other folders; two projects whose names come out the same there: neither's);
 *  - codeworks-records/<name>/<feature>/: what each feature keeps about the project (its store's exportProject);
 *  - README.md: what is inside, what isn't, and the plain commands to restore a backup without CodeWorks.
 * Never Claude Code's sign-in files, the browser profile, CodeWorks' keys, password or database. The archive is not encrypted (the card and Help say so: projects and conversations can hold keys).
 * GNU tar runs straight (no shell) with its file list made here; it is stopped when the download is cancelled, and a tar
 * that fails makes the download fail.
 */

/** Names the archive's own top folders use: a project with one of these names can't be told apart, so it is left out. */
const RESERVED = new Set(['README.md', 'projects', 'conversations', 'codeworks-records']);

/** Claude Code's folder name for a project path (its own rule: every character but a letter or digit becomes '-'). */
export const conversationsName = (projectPath: string): string => projectPath.replace(/[^a-zA-Z0-9]/g, '-');

const esc = (s: string) => s.replace(/[\\^$.*+?()[\]{}|,]/g, '\\$&');

/** A store's file path, made safe: relative, no '..', no empty or hidden-dot parts that leave the folder. */
const safeRel = (p: string): string | null => {
  const parts = p.split('/').filter((x) => x && x !== '.');
  return parts.length && parts.every((x) => x !== '..' && !x.includes('\0')) ? parts.join('/') : null;
};

export function readme(projects: Included[], left: Left[], conversations: string[], at: Date): string {
  return [
    '# Everything from CodeWorks',
    '',
    `Made ${at.toISOString()} by CodeWorks' Take everything with me.`,
    '',
    '## What is inside',
    '',
    '- `projects/`: each project folder as it was, git history included.',
    ...projects.map((p) => `  - \`projects/${p.name}/\` (was ${p.path})`),
    '- `conversations/`: Claude Code\'s own records of the conversations in those projects (one `.jsonl` file per conversation).',
    ...(conversations.length ? conversations.map((c) => `  - \`conversations/${c}/\``) : ['  - none were found']),
    '- `codeworks-records/`: what CodeWorks kept about each project (work journal lines, saved moments and the like).',
    '',
    '## Not inside',
    '',
    "- Claude Code's sign-in, CodeWorks' password, keys and database, and the browser's saved logins.",
    '- Databases: dump them yourself (for MariaDB: `mariadb-dump --single-transaction <database> > <database>.sql`).',
    ...(left.length ? ['- Projects left out:', ...left.map((l) => `  - ${l.name}: ${l.why}`)] : []),
    '',
    '## Careful',
    '',
    'This archive is not encrypted. Project files (such as `.env`) and conversations can hold passwords and keys: keep it',
    'somewhere private.',
    '',
    '## Restoring a backup without CodeWorks',
    '',
    'If CodeWorks also made backups with restic, they can be read with restic alone (https://restic.net):',
    '',
    '```',
    'export RESTIC_REPOSITORY=<the place for the copies, as shown in CodeWorks>',
    'export RESTIC_PASSWORD_FILE=<a file holding your recovery password>',
    '# for an S3 bucket: export AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=...',
    'restic snapshots',
    'restic restore latest --target ./restored',
    '```',
    '',
  ].join('\n');
}

export interface Archive { stream: Readable; name: string; done: Promise<{ code: number; stderr: string; stopped?: boolean }>; stop: () => void }

/** What the card's Last archive line keeps for a finished tar; null for one stopped because its download was cancelled. */
export function archiveOutcome(at: number, { code, stderr, stopped }: { code: number; stderr: string; stopped?: boolean }): Outcome & { warn?: string } | null {
  // A download the person cancelled: Last archive keeps what it said before.
  if (stopped) return null;
  return code === 0 ? { at, ok: true } : code === 1 ? { at, ok: true, warn: `tar: ${stderr || 'some files changed while they were read'}` } : { at, ok: false, why: `The archive failed (tar ${code}): ${stderr || 'no reason given'}` };
}

/** Tests change these: other accounts' Claude Code projects folders (claude2's), each with its label in the archive. */
export const archiveDeps = {
  otherConversations: (ctx: Ctx): Array<{ dir: string; label: string }> => (ctx.transcriptsDir ? [] : [{ dir: path.join(SECOND.dir, 'projects'), label: 'claude2' }]),
};

const plainDir = (p: string) => { try { const st = fs.lstatSync(p); return st.isDirectory() && !st.isSymbolicLink(); } catch { return false; } };

/**
 * Whether one conversation ran inside `root`: every `cwd` Claude Code wrote on the lines in the first 64 KB of the file,
 * taken as a whole path, is `root` or inside it. A file with no cwd in that part (a first line too long to read whole, say)
 * is not: it can't be told whose it is.
 */
function ranInside(file: string, root: string): boolean {
  let head: string;
  try {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      if (!fs.fstatSync(fd).isFile()) return false;
      const b = Buffer.alloc(64 * 1024);
      head = b.subarray(0, fs.readSync(fd, b, 0, b.length, 0)).toString('utf8');
    } finally { fs.closeSync(fd); }
  } catch { return false; }
  let seen = 0;
  for (const line of head.split('\n')) {
    let v: unknown;
    try { v = JSON.parse(line); } catch { continue; /* a cut or other line */ }
    const cwd = v && typeof v === 'object' ? (v as { cwd?: unknown }).cwd : undefined;
    if (cwd === undefined) continue;
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return false;
    const at = path.resolve(cwd);
    if (at !== root && !at.startsWith(`${root}/`)) return false;
    seen++;
  }
  return seen > 0;
}

/**
 * The conversations in one account's Claude Code projects folder for these projects, as paths inside that folder for tar:
 * each project's own folder whole, and from each folder named after a subfolder of a project (sessions started there) only
 * the conversations that ran inside the project, one by one (each `<id>.jsonl` with its `<id>/` folder): two places can
 * come out as the same folder name, so the folder's other files are never taken. A folder named after a subfolder of two
 * chosen projects alike (`demo/web-api` and `demo-web/api`) gets each one's own checked conversations; a folder that is a
 * chosen project's own is taken whole once, never also looked into as another's subfolder.
 */
function conversationsIn(base: string, projects: readonly Included[], wanted: readonly string[]): Array<{ name: string; members: string[] }> {
  const out = new Map<string, string[]>();
  for (const c of wanted) if (plainDir(path.join(base, c))) out.set(c, [c]);
  const own = new Set(wanted);
  let names: string[];
  try { names = fs.readdirSync(base); } catch { return [...out].map(([name, members]) => ({ name, members })); }
  for (const p of projects) {
    const mine = conversationsName(p.path);
    if (!own.has(mine)) continue;
    for (const n of names) {
      if (own.has(n) || !n.startsWith(`${mine}-`) || !/^-[\w-]{1,255}$/.test(n) || !plainDir(path.join(base, n))) continue;
      let files: string[];
      try { files = fs.readdirSync(path.join(base, n)); } catch { continue; }
      const members: string[] = [];
      for (const f of files) {
        const id = /^([\w-]{1,200})\.jsonl$/.exec(f)?.[1];
        if (!id || !ranInside(path.join(base, n, f), p.path)) continue;
        members.push(`${n}/${f}`);
        if (plainDir(path.join(base, n, id))) members.push(`${n}/${id}`);
      }
      if (members.length) out.set(n, [...new Set([...(out.get(n) ?? []), ...members])]);
    }
  }
  return [...out].map(([name, members]) => ({ name, members }));
}

/**
 * Build the archive's small files, then start tar. The caller sends `stream` and calls `stop` if the download ends early.
 * The stream ends only once tar has exited cleanly (0, or 1: a file changed while it was read); any worse exit destroys
 * the stream, so the download fails rather than looking whole. `done` gives tar's exit and its masked messages.
 */
export async function buildArchive(ctx: Ctx, only?: readonly string[], now = new Date()): Promise<Archive> {
  const { included: all, left } = includedProjects(ctx, { projects: [] }, only);
  const projects: Included[] = [];
  for (const p of all) {
    if (RESERVED.has(p.name) || !/^[\w.][\w.-]{0,254}$/.test(p.name) || !/^[\w.][\w.-]{0,254}$/.test(path.basename(p.path))) left.push({ ...p, why: 'Its folder name is one the archive uses for itself, or starts in a way tar would misread.' });
    else if (projects.some((x) => x.name === p.name || path.basename(x.path) === path.basename(p.path))) left.push({ ...p, why: 'Another project has the same folder name.' });
    else projects.push(p);
  }
  const stage = makePrivateDir(path.join(makePrivateDir(workDir()), `export-${crypto.randomBytes(6).toString('hex')}`));
  liveExports.add(stage);
  try {
    const records = path.join(stage, 'codeworks-records');
    for (const p of projects) {
      for (const { feature, store } of featureStores()) {
        if (!store.perProject) continue;
        let files: Awaited<ReturnType<typeof store.exportProject>>;
        try { files = await store.exportProject(ctx, p.path); } catch { continue; }
        for (const f of files) {
          const rel = safeRel(f.path);
          if (!rel) continue;
          const dest = path.join(records, p.name, feature, rel);
          fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
          fs.writeFileSync(dest, f.data, { mode: 0o600, flag: 'wx' });
        }
      }
    }
    if (!fs.existsSync(records)) fs.mkdirSync(records, { mode: 0o700 });
    // Claude Code's folder name for each project; two projects that come out the same can't be told apart: neither's goes.
    const slugs = new Map<string, number>();
    for (const p of projects) { const c = conversationsName(p.path); slugs.set(c, (slugs.get(c) ?? 0) + 1); }
    const wanted = projects.map((p) => conversationsName(p.path)).filter((c) => slugs.get(c) === 1);
    const main = transcriptsDirOf(ctx);
    const mainHas = conversationsIn(main, projects, wanted);
    const others = archiveDeps.otherConversations(ctx).filter((x) => path.basename(x.dir) === 'projects' && plainDir(x.dir) && /^[a-z0-9-]{1,40}$/.test(x.label))
      .map((x) => ({ ...x, has: conversationsIn(x.dir, projects, wanted) })).filter((x) => x.has.length);
    const listed = [...mainHas.map((c) => c.name), ...others.flatMap((x) => x.has.map((c) => `${x.label}/${c.name}`))];
    fs.writeFileSync(path.join(stage, 'README.md'), readme(projects, left, listed, now), { mode: 0o600 });

    // The conversations go to tar through a list file, never its command line: a project with many sessions started in
    // subfolders (one entry per conversation) could pass the system's limit on a command's length. One NUL-ended entry
    // each; `-C<folder>` entries change folder (read as options: --no-verbatim-files-from), every other entry is a member
    // name that starts with './' or 'projects/', so none is read as an option.
    const list: string[] = [];
    if (mainHas.length) { list.push(`-C${main}`); for (const c of mainHas) for (const m of c.members) list.push(`./${m}`); }
    // Another account's: from its projects folder's parent, as projects/<folder> (renamed before any project is).
    for (const x of others) { list.push(`-C${path.dirname(x.dir)}`); for (const c of x.has) for (const m of c.members) list.push(`projects/${m}`); }
    const listFile = path.join(stage, 'conversations.list');
    fs.writeFileSync(listFile, list.map((e) => `${e}\0`).join(''), { mode: 0o600 });
    const args = ['-czf', '-', '--one-file-system', '--no-wildcards', '-C', stage, 'README.md', 'codeworks-records', '--null', '--no-verbatim-files-from', '-T', listFile];
    for (const p of projects) args.push('-C', path.dirname(p.path), path.basename(p.path));
    // Rename on the way in, member names only, never a link's target (flags=rh): the main account's conversations, each other
    // account's (only the exact folders named above), then each project to projects/<name>.
    args.push('--transform=flags=rh;s,^\\./\\(-[^/]*\\),conversations/\\1,');
    for (const x of others) args.push(`--transform=flags=rh;s,^projects/\\(${x.has.map((c) => esc(c.name)).join('\\|')}\\)\\(/\\|$\\),conversations/${x.label}/\\1\\2,`);
    for (const p of projects) { const b = esc(path.basename(p.path)); args.push(`--transform=flags=rh;s,^${b}\\(/\\|$\\),projects/${esc(p.name)}\\1,`); }

    const child: ChildProcess = spawn('tar', args, { env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = new PassThrough();
    let stderr = '';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (d: string) => { if (stderr.length < 64 * 1024) stderr += d; });
    child.stdout?.pipe(out, { end: false });
    let stopped = false;
    const done = new Promise<{ code: number; stderr: string; stopped?: boolean }>((resolve) => {
      const finish = (code: number) => {
        removeOwnTree(stage);
        liveExports.delete(stage);
        const msg = redactThenCut(stderr.trim(), 600, { lineCut: 'ellipsis' }).text;
        if (code <= 1) out.end(); else out.destroy(new Error(`tar stopped with exit ${code}`));
        resolve({ code, stderr: msg, ...(stopped ? { stopped } : {}) });
      };
      child.on('close', (code) => finish(code ?? 2));
      child.on('error', () => finish(2));
    });
    return {
      stream: out,
      name: `codeworks-everything-${dayOf(now)}.tar.gz`,
      done,
      // Stopped by CodeWorks (the download was cancelled) while tar still ran: not a failed archive.
      stop: () => { if (child.exitCode === null && child.signalCode === null) stopped = true; try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* gone */ } },
    };
  } catch (e) {
    removeOwnTree(stage);
    liveExports.delete(stage);
    throw e;
  }
}
