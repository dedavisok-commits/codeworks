import type { FastifyInstance, FastifyRequest } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Ctx } from '../ctx.js';
import { TEMPLATES } from '../lib/boardTemplates.js';
import * as history from '../lib/boardHistory.js';
import { hashBytes, noteOwnWrite, forgetOwnWrite, requestWatcherRefresh } from '../services/boardWatcher.js';

export const BOARD_NAME_RE = /^[a-z0-9][a-z0-9 _-]{0,60}$/i;
export const MAX_SCENE_BYTES = 20 * 1024 * 1024;
const MAX_PNG_BYTES = 25 * 1024 * 1024;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

export default async function boardRoutes(app: FastifyInstance, ctx: Ctx) {
  const projectDir = (project: unknown): string => {
    if (typeof project !== 'string' || !path.isAbsolute(project)) throw bad(400, 'project must be an absolute folder path');
    try { return ctx.sessions.resolveProjectDir(project); } catch (e) { throw bad(400, (e as Error).message); }
  };
  const boardName = (name: unknown): string => {
    if (typeof name !== 'string' || !BOARD_NAME_RE.test(name)) throw bad(400, 'Board names use letters, digits, spaces, "-" and "_" (max 61 characters)');
    return name;
  };
  /** <project>/docs/design, refusing a docs or design folder that is a symlink pointing outside the project. */
  const designDir = (project: string, create: boolean): string => {
    const dir = path.join(project, 'docs', 'design');
    if (create) { fs.mkdirSync(dir, { recursive: true }); requestWatcherRefresh(); }
    if (fs.existsSync(dir)) {
      const real = fs.realpathSync(dir);
      if (real !== path.join(project, 'docs', 'design') && !real.startsWith(project + path.sep)) throw bad(400, 'docs/design resolves outside the project');
    }
    return dir;
  };
  const fileOf = (dir: string, name: string, ext = 'excalidraw') => path.join(dir, `${name}.${ext}`);
  const readBoard = (file: string): { scene: unknown; hash: string; mtime: number; size: number } | null => {
    let buf: Buffer;
    try {
      const st = fs.lstatSync(file);
      if (!st.isFile()) return null;
      buf = fs.readFileSync(file);
    } catch { return null; }
    let scene: unknown;
    try { scene = JSON.parse(buf.toString('utf8')); } catch { throw bad(422, 'Board file is not valid JSON'); }
    return { scene, hash: hashBytes(buf), mtime: fs.statSync(file).mtimeMs, size: buf.length };
  };
  const checkScene = (scene: unknown): string => {
    if (!scene || typeof scene !== 'object' || Array.isArray(scene) || !Array.isArray((scene as { elements?: unknown }).elements)) throw bad(400, 'scene must be an Excalidraw object with an elements array');
    const text = JSON.stringify(scene, null, 2);
    if (Buffer.byteLength(text) > MAX_SCENE_BYTES) throw bad(413, 'Board is larger than 20 MB');
    return text;
  };
  /** Atomic write: temp file in the same folder, fsync, rename over the target. */
  const writeAtomic = (file: string, data: Buffer | string) => {
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    const fd = fs.openSync(tmp, 'w', 0o644);
    try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    try { fs.renameSync(tmp, file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  };
  /** Raw bytes of the board file now on disk, or null (missing, or not a regular file). */
  const rawOf = (file: string): Buffer | null => {
    try { return fs.lstatSync(file).isFile() ? fs.readFileSync(file) : null; } catch { return null; }
  };
  /**
   * Keep the content about to be replaced in version history. strict: refuse the operation if history cannot be kept
   * (delete, restore); otherwise a history problem is logged and never blocks saving the board itself.
   */
  const lastAutosaveVersion = new Map<string, number>();
  const lastWritten = new Map<string, string>(); // hash of the last content this route wrote, per board file
  const historyThrottleMs = () => Number(process.env.CW_HISTORY_THROTTLE_MS ?? 120_000);
  const keepVersion = (req: FastifyRequest, project: string, name: string, content: Buffer | string | null, strict = false) => {
    if (content === null) return;
    try { history.record(project, name, content); } catch (e) {
      if (strict) throw bad((e as { statusCode?: number }).statusCode ?? 500, `Could not keep a history version: ${(e as Error).message}`);
      req.log.warn({ err: e, project, name }, 'board history: could not record version');
    }
  };
  const save = (file: string, text: string): string => {
    const hash = hashBytes(text);
    lastWritten.set(file, hash);
    noteOwnWrite(file, hash);
    writeAtomic(file, text);
    return hash;
  };

  app.get('/api/boards', async (req) => {
    const project = projectDir((req.query as { project?: string }).project);
    const dir = designDir(project, false);
    let names: string[] = [];
    try { names = fs.readdirSync(dir); } catch { /* no boards yet */ }
    const boards = names.filter((f) => f.endsWith('.excalidraw') && BOARD_NAME_RE.test(f.slice(0, -'.excalidraw'.length))).flatMap((f) => {
      const name = f.slice(0, -'.excalidraw'.length);
      try {
        const st = fs.statSync(path.join(dir, f));
        return [{ name, mtime: st.mtimeMs, size: st.size, hasPng: fs.existsSync(fileOf(dir, name, 'png')) }];
      } catch { return []; }
    }).sort((a, b) => b.mtime - a.mtime);
    return { boards };
  });

  app.get('/api/boards/templates', async () => ({
    templates: TEMPLATES.map((t) => ({ id: t.id, name: t.name, description: t.description, category: t.category, scene: t.scene() })),
  }));

  app.get('/api/boards/read', async (req) => {
    const q = req.query as { project?: string; name?: string };
    const project = projectDir(q.project);
    const name = boardName(q.name);
    const b = readBoard(fileOf(designDir(project, false), name));
    if (!b) throw bad(404, 'No such board');
    return b;
  });

  app.put('/api/boards/write', async (req, reply) => {
    const b = (req.body ?? {}) as { project?: string; name?: string; scene?: unknown; baseHash?: string };
    const project = projectDir(b.project);
    const name = boardName(b.name);
    const text = checkScene(b.scene);
    const dir = designDir(project, true);
    const file = fileOf(dir, name);
    if (typeof b.baseHash === 'string') {
      const cur = readBoard(file);
      if (cur && cur.hash !== b.baseHash) return reply.code(409).send({ error: 'Board changed on disk', ...cur });
    }
    const prev = rawOf(file);
    // Autosaves come every second or so while drawing: keep at most one version per board every 2 minutes from them
    // (renames, deletes, restores and outside edits are always kept).
    if (prev && hashBytes(prev) !== hashBytes(text)) {
      const ours = lastWritten.get(file) === hashBytes(prev); // our own previous autosave, vs content someone else wrote
      if (!ours || Date.now() - (lastAutosaveVersion.get(file) ?? 0) >= historyThrottleMs()) {
        lastAutosaveVersion.set(file, Date.now());
        keepVersion(req, project, name, prev);
      }
    }
    const hash = save(file, text);
    return { ok: true, hash, mtime: fs.statSync(file).mtimeMs };
  });

  app.post('/api/boards/create', async (req, reply) => {
    const b = (req.body ?? {}) as { project?: string; name?: string; template?: string };
    const project = projectDir(b.project);
    const name = boardName(b.name);
    const tpl = TEMPLATES.find((t) => t.id === (b.template ?? 'blank'));
    if (!tpl) throw bad(400, 'Unknown template');
    const dir = designDir(project, true);
    const file = fileOf(dir, name);
    if (fs.existsSync(file)) return reply.code(409).send({ error: 'A board with that name already exists' });
    const scene = tpl.scene();
    const text = JSON.stringify(scene, null, 2);
    const hash = save(file, text);
    keepVersion(req, project, name, text);
    return { ok: true, name, hash, scene };
  });

  app.post('/api/boards/rename', async (req, reply) => {
    const b = (req.body ?? {}) as { project?: string; name?: string; to?: string };
    const project = projectDir(b.project);
    const from = boardName(b.name);
    const to = boardName(b.to);
    const dir = designDir(project, false);
    if (!fs.existsSync(fileOf(dir, from))) throw bad(404, 'No such board');
    if (from.toLowerCase() !== to.toLowerCase() && fs.existsSync(fileOf(dir, to))) return reply.code(409).send({ error: 'A board with that name already exists' });
    keepVersion(req, project, from, rawOf(fileOf(dir, from)));
    for (const ext of ['excalidraw', 'png']) if (fs.existsSync(fileOf(dir, from, ext))) fs.renameSync(fileOf(dir, from, ext), fileOf(dir, to, ext));
    forgetOwnWrite(fileOf(dir, from));
    try { history.renameHistory(project, from, to); } catch (e) { req.log.warn({ err: e, project, from, to }, 'board history: could not move history on rename'); }
    return { ok: true, name: to };
  });

  app.post('/api/boards/png', async (req) => {
    const b = (req.body ?? {}) as { project?: string; name?: string; png?: string };
    const project = projectDir(b.project);
    const name = boardName(b.name);
    if (typeof b.png !== 'string') throw bad(400, 'png (base64) is required');
    const buf = Buffer.from(b.png.replace(/^data:image\/png;base64,/, ''), 'base64');
    if (buf.length > MAX_PNG_BYTES) throw bad(413, 'PNG is larger than 25 MB');
    if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_MAGIC)) throw bad(400, 'Not a PNG image');
    const dir = designDir(project, true);
    const file = fileOf(dir, name, 'png');
    writeAtomic(file, buf);
    return { ok: true, path: `docs/design/${name}.png`, bytes: buf.length };
  });

  app.delete('/api/boards', async (req) => {
    const q = req.query as { project?: string; name?: string };
    const project = projectDir(q.project);
    const name = boardName(q.name);
    const dir = designDir(project, false);
    const file = fileOf(dir, name);
    if (!fs.existsSync(file)) throw bad(404, 'No such board');
    keepVersion(req, project, name, rawOf(file), true); // history outlives the board, so a delete can be undone
    fs.rmSync(file);
    fs.rmSync(fileOf(dir, name, 'png'), { force: true });
    forgetOwnWrite(file);
    return { ok: true };
  });

  // Version history (<project>/.codeworks/board-history/<name>/). Kept after a board is deleted, so it can be restored.
  app.get('/api/boards/history', async (req) => {
    const q = req.query as { project?: string; name?: string };
    const project = projectDir(q.project);
    const name = boardName(q.name);
    return { versions: await history.listAsync(project, name) };
  });

  app.get('/api/boards/history/version', async (req) => {
    const q = req.query as { project?: string; name?: string; id?: string };
    const project = projectDir(q.project);
    const name = boardName(q.name);
    const v = history.read(project, name, q.id ?? '');
    let scene: unknown;
    try { scene = JSON.parse(v.content.toString('utf8')); } catch { throw bad(422, 'That version is not valid JSON'); }
    return { scene, hash: v.hash };
  });

  /** Make a stored version the current board. The current content is kept in history first, so a restore is undoable. */
  app.post('/api/boards/restore', async (req) => {
    const b = (req.body ?? {}) as { project?: string; name?: string; id?: string };
    const project = projectDir(b.project);
    const name = boardName(b.name);
    const v = history.read(project, name, b.id ?? '');
    const text = v.content.toString('utf8');
    let scene: unknown;
    try { scene = JSON.parse(text); } catch { throw bad(422, 'That version is not valid JSON'); }
    checkScene(scene);
    const file = fileOf(designDir(project, true), name);
    const cur = rawOf(file);
    if (cur && hashBytes(cur) !== v.hash) keepVersion(req, project, name, cur, true);
    const hash = save(file, text);
    return { ok: true, hash, scene, mtime: fs.statSync(file).mtimeMs };
  });
}
