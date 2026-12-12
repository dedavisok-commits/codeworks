import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Ctx } from '../ctx.js';
import { HttpError, languageFor, looksBinary, resolveInside, touchesGitDir } from '../lib/fsafe.js';
import { HASH_RE, gitBuf, gitStr, parseStatus, relToProject, topLevel } from '../services/gitops.js';

export const MAX_READ = 2 * 1024 * 1024;
const MAX_WRITE = 8 * 1024 * 1024;
const HIDDEN = new Set(['.git', 'node_modules']);

type Q = Record<string, string | undefined>;

export default async function fileRoutes(app: FastifyInstance, ctx: Ctx) {
  /** Validate the `project` param against the configured roots; returns its realpath. */
  const project = (p: unknown): string => {
    if (typeof p !== 'string' || !p.startsWith('/')) throw new HttpError(400, 'project must be an absolute folder');
    try { return ctx.sessions.resolveProjectDir(p); } catch (e) {
      const m = (e as Error).message;
      throw new HttpError((e as NodeJS.ErrnoException).code === 'ENOENT' ? 404 : 403, m.startsWith('ENOENT') ? 'Project folder not found' : m);
    }
  };

  // ---------- files ----------
  app.get('/api/files/tree', async (req) => {
    const q = req.query as Q;
    const root = project(q.project);
    const dir = resolveInside(root, q.path || '.');
    const all = q.all === '1';
    let names: fs.Dirent[];
    try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { throw new HttpError(400, 'Not a readable folder'); }
    const entries = [];
    for (const d of names.slice(0, 5000)) {
      if (!all && HIDDEN.has(d.name)) continue;
      const full = path.join(dir, d.name);
      try {
        const l = fs.lstatSync(full);
        const link = l.isSymbolicLink();
        const st = link ? fs.statSync(full) : l;
        entries.push({ name: d.name, type: st.isDirectory() ? 'dir' : 'file', size: st.size, mtime: st.mtimeMs, ...(link ? { link: true } : {}) });
      } catch { entries.push({ name: d.name, type: 'file', size: 0, mtime: 0, link: true }); }
    }
    entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
    return { path: path.relative(root, dir), entries };
  });

  app.get('/api/files/read', async (req) => {
    const q = req.query as Q;
    const root = project(q.project);
    if (!q.path) throw new HttpError(400, 'path is required');
    const file = resolveInside(root, q.path);
    let st: fs.Stats;
    try { st = fs.statSync(file); } catch { throw new HttpError(404, 'File not found'); }
    if (!st.isFile()) throw new HttpError(400, 'Not a file');
    const base = { path: path.relative(root, file), mtime: st.mtimeMs, size: st.size, language: languageFor(file) };
    if (st.size > MAX_READ) return { ...base, content: '', binary: false, tooLarge: true };
    const buf = fs.readFileSync(file);
    if (looksBinary(buf)) return { ...base, content: '', binary: true, tooLarge: false };
    return { ...base, content: buf.toString('utf8'), binary: false, tooLarge: false };
  });

  app.put('/api/files/write', async (req, reply) => {
    const b = (req.body ?? {}) as { project?: string; path?: string; content?: unknown; baseMtime?: number | null; force?: boolean };
    const root = project(b.project);
    if (!b.path || typeof b.content !== 'string') throw new HttpError(400, 'path and content are required');
    if (Buffer.byteLength(b.content) > MAX_WRITE) throw new HttpError(413, 'File too large to save from the browser');
    const file = resolveInside(root, b.path);
    if (touchesGitDir(root, file)) throw new HttpError(403, 'Writing inside .git is not allowed');
    let st: fs.Stats | null = null;
    try { st = fs.statSync(file); } catch { /* new file */ }
    if (st && !st.isFile()) throw new HttpError(400, 'Not a file');
    if (!b.force) {
      if (st && (typeof b.baseMtime !== 'number' || Math.abs(st.mtimeMs - b.baseMtime) > 1)) {
        return reply.code(409).send({ error: 'File changed on disk since you opened it', mtime: st.mtimeMs, size: st.size });
      }
      if (!st && typeof b.baseMtime === 'number') return reply.code(409).send({ error: 'File was deleted since you opened it', mtime: null });
    }
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) throw new HttpError(404, 'Folder does not exist');
    // Write via temp file + rename so a reader (Claude, a dev server) never sees a half-written file.
    const tmp = path.join(dir, `.cw-tmp-${crypto.randomBytes(6).toString('hex')}`);
    try {
      fs.writeFileSync(tmp, b.content, { mode: st ? st.mode & 0o7777 : 0o644 });
      fs.chmodSync(tmp, st ? st.mode & 0o7777 : 0o644);
      fs.renameSync(tmp, file);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch { /* gone */ }
      throw new HttpError(500, `Could not save: ${(e as Error).message}`);
    }
    const after = fs.statSync(file);
    return { ok: true, mtime: after.mtimeMs, size: after.size };
  });

  // ---------- git ----------
  const repo = async (root: string) => {
    const top = await topLevel(root);
    if (!top) throw new HttpError(400, 'Not a git repository');
    return top;
  };

  app.get('/api/git/status', async (req) => {
    const root = project((req.query as Q).project);
    const top = await topLevel(root);
    if (!top) return { repo: false, branch: null, upstream: null, ahead: 0, behind: 0, detached: false, files: [] };
    const s = parseStatus((await gitBuf(root, ['status', '--porcelain=v1', '-z', '-b', '-uall'])).toString('utf8'));
    const files = [];
    for (const f of s.files) {
      const p = relToProject(top, root, f.path);
      if (p === null) continue;
      files.push({ ...f, path: p, ...(f.from ? { from: relToProject(top, root, f.from) ?? f.from } : {}) });
    }
    return { repo: true, ...s, files };
  });

  /** Read a blob by rev-spec, or null when it does not exist. */
  const blob = async (root: string, spec: string): Promise<Buffer | null> => {
    try { return await gitBuf(root, ['show', '--no-textconv', spec, '--'], MAX_READ + 1024 * 1024); } catch { return null; }
  };

  app.get('/api/git/diff', async (req) => {
    const q = req.query as Q;
    const root = project(q.project);
    await repo(root);
    if (!q.path) throw new HttpError(400, 'path is required');
    const file = resolveInside(root, q.path);
    const rel = path.relative(root, file);
    let fromRel = rel;
    if (q.from) fromRel = path.relative(root, resolveInside(root, q.from));
    const spec = (rev: string, p: string) => `${rev}:./${p.split(path.sep).join('/')}`;
    let original: Buffer | null, modified: Buffer | null;
    if (q.hash) {
      if (!HASH_RE.test(q.hash)) throw new HttpError(400, 'Bad commit hash');
      original = await blob(root, spec(`${q.hash}^`, fromRel));
      modified = await blob(root, spec(q.hash, rel));
    } else if (q.staged === '1') {
      original = await blob(root, spec('HEAD', fromRel));
      modified = await blob(root, spec('', rel));
    } else {
      original = await blob(root, spec('', rel));
      try { modified = fs.statSync(file).isFile() ? fs.readFileSync(file) : null; } catch { modified = null; }
      if (modified && modified.length > MAX_READ) return { original: '', modified: '', binary: false, tooLarge: true, language: languageFor(rel) };
    }
    const tooLarge = (original?.length ?? 0) > MAX_READ || (modified?.length ?? 0) > MAX_READ;
    const binary = (original ? looksBinary(original) : false) || (modified ? looksBinary(modified) : false);
    if (tooLarge || binary) return { original: '', modified: '', binary, tooLarge, language: languageFor(rel) };
    return { original: original?.toString('utf8') ?? '', modified: modified?.toString('utf8') ?? '', binary: false, tooLarge: false, language: languageFor(rel) };
  });

  app.get('/api/git/log', async (req) => {
    const q = req.query as Q;
    const root = project(q.project);
    const top = await topLevel(root);
    if (!top) return { commits: [] };
    const limit = Math.min(200, Math.max(1, Number(q.limit) || 50));
    let out: string;
    try { out = await gitStr(root, ['log', `-n${limit}`, '--format=%H%x1f%an%x1f%ar%x1f%ct%x1f%s%x1e']); } catch { return { commits: [] }; }
    const commits = out.split('\x1e').map((r) => r.trim()).filter(Boolean).map((r) => {
      const [hash, author, date, ct, subject] = r.split('\x1f');
      return { hash, short: hash.slice(0, 7), author, date, ts: Number(ct) * 1000, subject };
    });
    return { commits };
  });

  app.get('/api/git/show', async (req) => {
    const q = req.query as Q;
    const root = project(q.project);
    await repo(root);
    if (!q.hash || !HASH_RE.test(q.hash)) throw new HttpError(400, 'Bad commit hash');
    let meta: string, names: string;
    try {
      meta = await gitStr(root, ['show', '-s', '--format=%H%x1f%an%x1f%ar%x1f%s%x1f%b', q.hash, '--']);
      names = await gitStr(root, ['diff-tree', '--root', '--no-commit-id', '--name-status', '-r', '-z', '-M', '--relative', q.hash, '--']);
    } catch { throw new HttpError(404, 'No such commit'); }
    const [hash, author, date, subject, body] = meta.split('\x1f');
    const tok = names.split('\0');
    const files: Array<{ status: string; path: string; from?: string }> = [];
    for (let i = 0; i < tok.length && tok[i]; ) {
      const st = tok[i++];
      if (st[0] === 'R' || st[0] === 'C') { const from = tok[i++]; files.push({ status: st[0], from, path: tok[i++] }); } else files.push({ status: st[0], path: tok[i++] });
    }
    return { hash, author, date, subject, body: (body ?? '').trim(), files };
  });

  app.get('/api/git/branches', async (req) => {
    const root = project((req.query as Q).project);
    const top = await topLevel(root);
    if (!top) return { current: null, branches: [] };
    let out: string;
    try { out = await gitStr(root, ['branch', '-a', '--format=%(HEAD)\x1f%(refname:short)\x1f%(refname)']); } catch { return { current: null, branches: [] }; }
    const branches = out.split('\n').filter(Boolean).map((l) => {
      const [h, name, ref] = l.split('\x1f');
      return { name, current: h === '*', remote: ref.startsWith('refs/remotes/') };
    }).filter((b) => !/\/HEAD$/.test(b.name) && !b.name.startsWith('(HEAD'));
    return { current: branches.find((b) => b.current)?.name ?? null, branches };
  });
}
