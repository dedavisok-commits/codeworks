import type { FastifyInstance, FastifyReply } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Ctx } from '../ctx.js';
import { hashBytes, readRegularFile } from '../services/boardWatcher.js';
import { BadChange, MAX_IDEAS_BYTES, MAX_IDEAS_TEXT, StaleIdea, changeIdeas, readIdeas, type IdeaAt, type IdeaChange } from '../lib/ideasFile.js';
import { keepCodeworksPrivate } from '../lib/privateFolder.js';
import { renameFeatureLinks } from '../services/plan.js';

/**
 * The Future ideas window: a project's list of ideas in <project>/.codeworks/ideas.md,
 * read and changed by lib/ideasFile.ts. Only that file, of a folder under the project roots, and never through a link.
 * Each change is an operation applied to the file as it is on disk at that moment (a Claude session may be editing it
 * too), so an edit made meanwhile is never lost; one aimed at an idea that changed or moved meanwhile is refused with
 * 409 and the list as it is now, and one that wouldn't read back as intended (say, it would hide other ideas behind a
 * block opened by hand and never closed) with 400, naming that block when one is to blame. Neither writes anything, so
 * neither leaves anything to undo. Writes go to a temp file renamed over ideas.md, and the version a write replaces is
 * kept first in .codeworks/ideas-history (the newest KEEP_VERSIONS), so a Remove or Drop can be undone, and what a
 * write replaced can be found again (all but a Claude save landing in the instant between the last check and the rename).
 */

/** Earlier versions of the list kept in .codeworks/ideas-history, newest first. */
export const KEEP_VERSIONS = 20;
/** A change is applied again to the newer text this many times when the file changes while it is being written. */
const RETRIES = 3;
/** A version's id: when it was replaced (UTC, to the millisecond, so ids sort by time) and the start of its hash. */
const VERSION = /^\d{8}T\d{9}Z-[0-9a-f]{8}$/;
/** No change needs more than a few times the list's own size (the app's own limit, for uploads, is 32 MB). */
const bodyLimit = 4 * MAX_IDEAS_BYTES;

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

export default async function ideaRoutes(app: FastifyInstance, ctx: Ctx) {
  const projectDir = (project: unknown): string => {
    if (typeof project !== 'string' || !path.isAbsolute(project)) throw bad(400, 'project must be an absolute folder path');
    try { return ctx.sessions.resolveProjectDir(project); } catch (e) { throw bad(400, (e as Error).message); }
  };
  /**
   * <project>/.codeworks, refusing one that resolves outside the project or isn't a folder. Missing: made with `create`
   * (as the Notepad makes it), else null.
   */
  const codeworksDir = (project: string, create: boolean): string | null => {
    const dir = path.join(project, '.codeworks');
    if (!fs.existsSync(dir)) {
      if (!create) return null;
      try { fs.mkdirSync(dir); } catch (e) { throw bad(400, `Could not make ${dir}: ${(e as Error).message}`); }
    }
    const real = fs.realpathSync(dir);
    if (real !== dir && !real.startsWith(project + path.sep)) throw bad(400, '.codeworks resolves outside the project');
    if (!fs.statSync(real).isDirectory()) throw bad(400, '.codeworks in this project is not a folder');
    return dir;
  };
  const fileOf = (project: string) => path.join(project, '.codeworks', 'ideas.md');
  /** ideas.md's bytes (a plain file, never through a link), or null when there is none yet. */
  const readFile = (file: string): Buffer | null => {
    let st: fs.Stats;
    try { st = fs.lstatSync(file); } catch { return null; }
    if (!st.isFile()) throw bad(400, '.codeworks/ideas.md is a link or a folder, not a plain file');
    const buf = readRegularFile(file, MAX_IDEAS_BYTES);
    if (!buf) throw bad(413, `.codeworks/ideas.md is not readable here (over ${MAX_IDEAS_TEXT}, or a linked file)`);
    return buf;
  };
  /** What the window shows: the file's path, whether it exists, its hash (the window's change check) and the ideas. */
  const stateOf = (file: string, buf: Buffer | null) => ({ path: file, exists: !!buf, hash: buf ? hashBytes(buf) : null, ...readIdeas(buf ? buf.toString('utf8') : null) });
  const current = (project: string) => {
    const file = fileOf(project);
    return stateOf(file, codeworksDir(project, false) ? readFile(file) : null);
  };

  /** .codeworks/ideas-history (made when missing with `create`), refused when it is a link or not a folder. */
  const historyDir = (codeworks: string, create: boolean): string | null => {
    const dir = path.join(codeworks, 'ideas-history');
    let st: fs.Stats | null = null;
    try { st = fs.lstatSync(dir); } catch { /* missing */ }
    if (st && (st.isSymbolicLink() || !st.isDirectory())) throw bad(400, '.codeworks/ideas-history is a link or not a folder, so the list is not changed (its earlier versions are kept there)');
    if (!st) {
      if (!create) return null;
      fs.mkdirSync(dir, { mode: 0o755 });
    }
    if (create) keepCodeworksPrivate(codeworks, ['ideas-history']);
    return dir;
  };
  /**
   * Keep `buf`, the version a write is about to replace, as a file of its own (with the list's permissions), and let
   * only the newest KEEP_VERSIONS stay. Files there that aren't versions are never touched. Answers the version's id.
   */
  const keepVersion = (codeworks: string, buf: Buffer, mode: number): string => {
    const dir = historyDir(codeworks, true)!;
    const id = `${new Date().toISOString().replace(/[-:.]/g, '')}-${hashBytes(buf).slice(0, 8)}`;
    try {
      const fd = fs.openSync(path.join(dir, `${id}.md`), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, mode);
      try { fs.writeFileSync(fd, buf); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; } // the same bytes, kept this millisecond
    const ids = fs.readdirSync(dir).filter((f) => f.endsWith('.md') && VERSION.test(f.slice(0, -3))).sort();
    for (const f of ids.slice(0, Math.max(0, ids.length - KEEP_VERSIONS))) fs.rmSync(path.join(dir, f), { force: true });
    return id;
  };

  /**
   * Replace ideas.md, whose bytes were `cur` when it was read (null: there was none), with `next`. The version being
   * replaced is kept first; then a temp file (never through a link) is written, synced and renamed over it. Answers
   * the kept version's id (null when there was no file), or false when the file changed on disk meanwhile: then
   * nothing was replaced.
   */
  const replace = (codeworks: string, file: string, cur: Buffer | null, next: Buffer): { version: string | null } | false => {
    keepCodeworksPrivate(codeworks); // readable only by the owner's account (lib/privateFolder.ts)
    // An existing file keeps its permissions, and so do its kept versions (gone meanwhile: the check below sees that).
    let mode = 0o644;
    if (cur) { try { mode = fs.lstatSync(file).mode & 0o777; } catch { /* checked below */ } }
    const version = cur ? keepVersion(codeworks, cur, mode) : null;
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, mode);
    try {
      if (cur) fs.fchmodSync(fd, mode); // exactly the list's own, before a byte is written (the umask may have taken bits off)
      fs.writeFileSync(fd, next);
      fs.fsyncSync(fd);
    } catch (e) { fs.closeSync(fd); fs.rmSync(tmp, { force: true }); throw e; }
    fs.closeSync(fd);
    let now: Buffer | null;
    try { now = readFile(file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
    if ((now ? hashBytes(now) : null) !== (cur ? hashBytes(cur) : null)) { fs.rmSync(tmp, { force: true }); return false; }
    try { fs.renameSync(tmp, file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
    return { version };
  };

  /** The file's bytes, refused when they aren't UTF-8 text: written back, they would lose bytes. */
  const readText = (file: string): { cur: Buffer | null; text: string | null } => {
    const cur = readFile(file);
    const text = cur ? cur.toString('utf8') : null;
    if (cur && !Buffer.from(text!, 'utf8').equals(cur)) throw bad(400, ".codeworks/ideas.md isn't plain UTF-8 text, so the window doesn't change it");
    return { cur, text };
  };

  /**
   * Apply one change to the file as it is now and write it (replace). If the file changes on disk while that is
   * written (Claude saving it at that moment), the change is applied again to the newer text, so that edit is kept
   * too. Everything here is synchronous, so two changes from CodeWorks never interleave. The answer names the version
   * the change replaced (`undo`), which POST /api/ideas/undo puts back.
   */
  const change = (project: string, c: IdeaChange) => {
    const codeworks = codeworksDir(project, true)!;
    const file = path.join(codeworks, 'ideas.md');
    for (let tries = 0; ; tries++) {
      const { cur, text } = readText(file);
      const next = changeIdeas(text, c);
      if (cur && next === text) return stateOf(file, cur); // nothing to change (an edit that changed nothing)
      const bytes = Buffer.from(next, 'utf8');
      if (bytes.length > MAX_IDEAS_BYTES) throw bad(413, `The list would be over ${MAX_IDEAS_TEXT}`);
      const done = replace(codeworks, file, cur, bytes);
      if (done) return { ...stateOf(file, bytes), ...(done.version ? { undo: done.version } : {}) };
      if (tries >= RETRIES) throw new StaleIdea('The list kept changing on disk while it was being saved, so nothing was changed. Try again in a moment.');
    }
  };

  const text = (v: unknown, name: string): string | undefined => {
    if (v === undefined || v === null) return undefined;
    if (typeof v !== 'string') throw bad(400, `${name} must be text`);
    return v;
  };
  /** Which idea a change is for, as the window saw it: { group, index, key }. */
  const atOf = (v: unknown): IdeaAt => {
    const a = (v ?? {}) as Partial<IdeaAt>;
    if ((a.group !== 'mine' && a.group !== 'suggested') || !Number.isInteger(a.index) || a.index! < 0 || a.index! > 100_000 || typeof a.key !== 'string' || !/^[0-9a-f]{16}$/.test(a.key)) {
      throw bad(400, 'at must name the idea: { group: "mine" or "suggested", index, key }');
    }
    return { group: a.group, index: a.index!, key: a.key };
  };
  /** One change route: the body's project, the change it asks for; 409 with the list as it is now when it is stale. */
  const route = (op: IdeaChange['op'], make: (b: Record<string, unknown>) => IdeaChange) =>
    app.post(`/api/ideas/${op}`, { bodyLimit }, async (req, reply: FastifyReply) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      const project = projectDir(b.project);
      const c = make(b);
      try {
        if (c.op !== 'edit') return change(project, c);
        // A new title (a category picked is one) takes the requirements' links to the idea with it, as in the Plan window.
        const was = current(project)[c.at.group][c.at.index];
        const state = change(project, c);
        const note = was?.key === c.at.key ? renameFeatureLinks(project, was.title, c.title) : undefined;
        return note ? { ...state, note } : state;
      } catch (e) {
        if (e instanceof StaleIdea) return reply.code(409).send({ error: e.message, ...current(project) });
        if (e instanceof BadChange) throw bad(400, e.message);
        throw e;
      }
    });

  /**
   * POST {project, version, hash}: Undo. Puts back the version a change replaced (`version`, from that change's
   * answer), only while the list is still exactly as that change left it (`hash`); otherwise 409 with the list as it is
   * now, and nothing is changed (the version stays in ideas-history). The undo is itself a change: the version it
   * replaces is kept too.
   */
  app.post('/api/ideas/undo', { bodyLimit }, async (req, reply: FastifyReply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const project = projectDir(b.project);
    if (typeof b.version !== 'string' || !VERSION.test(b.version) || typeof b.hash !== 'string' || !/^[0-9a-f]{40}$/.test(b.hash)) throw bad(400, 'version and hash must name the change to undo');
    const codeworks = codeworksDir(project, false);
    const file = fileOf(project);
    const stale = (error: string) => reply.code(409).send({ error, ...current(project) });
    const { cur } = codeworks ? readText(file) : { cur: null };
    if (!cur || hashBytes(cur) !== b.hash) return stale("The list changed on disk since (Claude may have edited it), so that wasn't undone. This is the list as it is now.");
    const dir = historyDir(codeworks!, false);
    const old = dir ? readRegularFile(path.join(dir, `${b.version}.md`), MAX_IDEAS_BYTES) : null;
    if (!old) return stale("That earlier version of the list isn't kept any more, so nothing was undone.");
    const done = replace(codeworks!, file, cur, old);
    if (!done) return stale("The list changed on disk while it was being put back, so that wasn't undone. This is the list as it is now.");
    return { ...stateOf(file, old), ...(done.version ? { undo: done.version } : {}) };
  });

  /** GET ?project -> { path, exists, hash, mine, suggested, other, loose, stray }; with hashOnly=1 just { hash } (the window's change check). */
  app.get('/api/ideas', async (req) => {
    const q = req.query as { project?: string; hashOnly?: string };
    const project = projectDir(q.project);
    if (q.hashOnly === '1') {
      const buf = codeworksDir(project, false) ? readFile(fileOf(project)) : null;
      return { hash: buf ? hashBytes(buf) : null };
    }
    return current(project);
  });

  const fields = (b: Record<string, unknown>) => ({ title: text(b.title, 'title') ?? '', details: text(b.details, 'details'), size: text(b.size, 'size') });
  route('add', (b) => ({ op: 'add', ...fields(b) }));
  route('edit', (b) => ({ op: 'edit', at: atOf(b.at), ...fields(b) }));
  route('remove', (b) => ({ op: 'remove', at: atOf(b.at) }));
  route('move', (b) => {
    if (b.dir !== 'up' && b.dir !== 'down') throw bad(400, 'dir must be up or down');
    return { op: 'move', at: atOf(b.at), dir: b.dir };
  });
  route('keep', (b) => ({ op: 'keep', at: atOf(b.at) }));
  route('drop', (b) => ({ op: 'drop', at: atOf(b.at) }));
}
