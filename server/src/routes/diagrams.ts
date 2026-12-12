import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Ctx } from '../ctx.js';
import { DIAGRAM_NAME_RE, TEMPLATES, diagramKindOf } from '../lib/diagramTemplates.js';
import { keepCodeworksPrivate } from '../lib/privateFolder.js';
import { hashBytes, readRegularFile } from '../services/boardWatcher.js';
import { requestDiagramWatcherRefresh } from '../services/diagramWatcher.js';

/** A diagram's Mermaid text may be at most 512 KB (UTF-8). */
export const MAX_DIAGRAM_BYTES = 512 * 1024;
/** A layout holds at most this many boxes, every position within +-LAYOUT_LIMIT, every id at most 200 characters. */
export const MAX_LAYOUT_NODES = 5000;
const LAYOUT_LIMIT = 1_000_000;
const MAX_ID_CHARS = 200;
const MAX_LAYOUT_READ_BYTES = 4 * 1024 * 1024;

export interface DiagramLayout { version: 1; nodes: Record<string, { x: number; y: number }> }

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/** Check a layout from a client and return a clean copy (version 1, x and y only), or throw a 400. */
export function checkLayout(layout: unknown): DiagramLayout {
  if (!layout || typeof layout !== 'object' || Array.isArray(layout)) throw bad(400, 'layout must be an object like {"version":1,"nodes":{}}');
  const l = layout as { version?: unknown; nodes?: unknown };
  if (l.version !== 1) throw bad(400, 'layout.version must be 1');
  if (!l.nodes || typeof l.nodes !== 'object' || Array.isArray(l.nodes)) throw bad(400, 'layout.nodes must be an object');
  const entries = Object.entries(l.nodes as Record<string, unknown>);
  if (entries.length > MAX_LAYOUT_NODES) throw bad(400, `A layout holds at most ${MAX_LAYOUT_NODES} boxes`);
  const nodes: Array<[string, { x: number; y: number }]> = [];
  for (const [id, pos] of entries) {
    if (!id || id.length > MAX_ID_CHARS) throw bad(400, `Box ids must be 1 to ${MAX_ID_CHARS} characters`);
    const p = pos as { x?: unknown; y?: unknown } | null;
    if (!p || typeof p !== 'object' || typeof p.x !== 'number' || typeof p.y !== 'number' || !Number.isFinite(p.x) || !Number.isFinite(p.y)
      || Math.abs(p.x) > LAYOUT_LIMIT || Math.abs(p.y) > LAYOUT_LIMIT) throw bad(400, `Each position needs finite x and y within ${LAYOUT_LIMIT}`);
    nodes.push([id, { x: p.x, y: p.y }]);
  }
  return { version: 1, nodes: Object.fromEntries(nodes) }; // fromEntries defines own properties, so an id like "__proto__" is safe
}

const stamp = () => new Date().toISOString().replace(/[-:.]/g, ''); // 20261030T153012123Z

export default async function diagramRoutes(app: FastifyInstance, ctx: Ctx) {
  const projectDir = (project: unknown): string => {
    if (typeof project !== 'string' || !path.isAbsolute(project)) throw bad(400, 'project must be an absolute folder path');
    try { return ctx.sessions.resolveProjectDir(project); } catch (e) { throw bad(400, (e as Error).message); }
  };
  const diagramName = (name: unknown): string => {
    if (typeof name !== 'string' || !DIAGRAM_NAME_RE.test(name)) throw bad(400, 'Diagram names use letters, digits, spaces, "-" and "_" (max 61 characters)');
    return name;
  };
  /** <project>/docs/diagrams, refusing a docs or diagrams folder that resolves outside the project. */
  const diagramsDir = (project: string, create: boolean): string => {
    const dir = path.join(project, 'docs', 'diagrams');
    // A symlinked docs or docs/diagrams is checked before anything is created through it.
    for (const d of [path.join(project, 'docs'), dir]) {
      let real: string | null = null;
      try { real = fs.realpathSync(d); } catch { /* not there yet */ }
      if (real !== null && real !== d && !real.startsWith(project + path.sep)) throw bad(400, `${path.relative(project, d)} resolves outside the project`);
    }
    if (create) { fs.mkdirSync(dir, { recursive: true }); requestDiagramWatcherRefresh(); }
    if (fs.existsSync(dir)) {
      const real = fs.realpathSync(dir);
      if (real !== dir && !real.startsWith(project + path.sep)) throw bad(400, 'docs/diagrams resolves outside the project');
    }
    return dir;
  };
  const textFile = (dir: string, name: string) => path.join(dir, `${name}.mmd`);
  const layoutFile = (dir: string, name: string) => path.join(dir, `${name}.layout.json`);
  const isRegular = (file: string): boolean => { try { return fs.lstatSync(file).isFile(); } catch { return false; } };
  const exists = (file: string): boolean => { try { fs.lstatSync(file); return true; } catch { return false; } };

  /** The diagram's text on disk, or null when there is no such file. A link, a device or a too-big file is a plain 422. */
  const readText = (file: string): { text: string; hash: string; mtime: number; size: number } | null => {
    if (!exists(file)) return null;
    const buf = readRegularFile(file, MAX_DIAGRAM_BYTES);
    if (!buf) throw bad(422, 'That diagram file is not an ordinary file under 512 KB, so it cannot be opened here');
    // Bytes that aren't UTF-8 would come back as replacement marks, and the first save would write those over the real ones.
    const text = buf.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(buf)) throw bad(422, "This file isn't UTF-8 text, so it can't be opened here: saving it would damage it");
    return { text, hash: hashBytes(buf), mtime: fs.statSync(file).mtimeMs, size: buf.length };
  };
  const readLayout = (file: string): DiagramLayout | null => {
    const buf = readRegularFile(file, MAX_LAYOUT_READ_BYTES);
    if (!buf) return null;
    try { return checkLayout(JSON.parse(buf.toString('utf8'))); } catch { return null; }
  };
  const checkText = (text: unknown): string => {
    if (typeof text !== 'string') throw bad(400, 'text must be a string');
    if (Buffer.byteLength(text) > MAX_DIAGRAM_BYTES) throw bad(413, 'A diagram is at most 512 KB');
    return text;
  };
  /**
   * Atomic write: temp file in the same folder, fsync, rename over the target. A regular file keeps its permissions, less any
   * write for everyone. Anything else at that name (a link, a device, a folder) is refused: a rename would replace a link
   * and lose what it points at, and a link's own mode is 0777.
   */
  const writeAtomic = (file: string, data: string) => {
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    let mode = 0o644;
    let st: fs.Stats | null = null;
    try { st = fs.lstatSync(file); } catch { /* a new file */ }
    if (st && !st.isFile()) throw bad(422, 'That diagram file is not an ordinary file, so it cannot be written here');
    if (st) mode = st.mode & 0o775;
    const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, mode);
    try { fs.fchmodSync(fd, mode); fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    try { fs.renameSync(tmp, file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  };
  /** Write the text; returns its hash. The watcher announces it too: another window on this diagram has to hear of it. */
  const saveText = (file: string, text: string): string => {
    writeAtomic(file, text);
    return hashBytes(text);
  };
  /** <project>/.codeworks/diagram-trash, made private. Refuses a symlink at either level or one resolving outside. */
  const trashDir = (project: string): string => {
    let dir = project;
    for (const seg of ['.codeworks', 'diagram-trash']) {
      dir = path.join(dir, seg);
      let st: fs.Stats | null = null;
      try { st = fs.lstatSync(dir); } catch { /* missing */ }
      if (st?.isSymbolicLink()) throw bad(400, `${path.relative(project, dir)} is a symlink; the trash refuses to follow it`);
      if (st && !st.isDirectory()) throw bad(400, `${path.relative(project, dir)} is not a folder`);
      if (!st) fs.mkdirSync(dir, { mode: 0o755 });
    }
    if (!fs.realpathSync(dir).startsWith(project + path.sep)) throw bad(400, 'The trash folder resolves outside the project');
    keepCodeworksPrivate(path.join(project, '.codeworks'), ['diagram-trash']);
    return dir;
  };
  /** Move a file; across filesystems copy and remove instead. */
  const moveFile = (from: string, to: string) => {
    try { fs.renameSync(from, to); } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
      fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
      fs.rmSync(from);
    }
  };

  app.get('/api/diagrams', async (req) => {
    const project = projectDir((req.query as { project?: string }).project);
    const dir = diagramsDir(project, false);
    let names: string[] = [];
    try { names = fs.readdirSync(dir); } catch { /* no diagrams yet */ }
    const diagrams = names.filter((f) => f.endsWith('.mmd') && DIAGRAM_NAME_RE.test(f.slice(0, -4))).flatMap((f) => {
      const name = f.slice(0, -4);
      try {
        const file = path.join(dir, f);
        const st = fs.lstatSync(file);
        if (!st.isFile()) return [];
        const buf = readRegularFile(file, MAX_DIAGRAM_BYTES);
        return [{ name, path: `docs/diagrams/${f}`, kind: buf ? diagramKindOf(buf.toString('utf8')) : 'other', mtime: st.mtimeMs, size: st.size }];
      } catch { return []; }
    }).sort((a, b) => b.mtime - a.mtime);
    return { diagrams };
  });

  app.get('/api/diagrams/templates', async () => ({
    templates: TEMPLATES.map((t) => ({ id: t.id, kind: t.kind, name: t.name, description: t.description, text: t.text })),
  }));

  app.get('/api/diagrams/read', async (req) => {
    const q = req.query as { project?: string; name?: string };
    const project = projectDir(q.project);
    const name = diagramName(q.name);
    const dir = diagramsDir(project, false);
    const d = readText(textFile(dir, name));
    if (!d) throw bad(404, 'No such diagram');
    return { name, path: `docs/diagrams/${name}.mmd`, text: d.text, hash: d.hash, mtime: d.mtime, layout: readLayout(layoutFile(dir, name)) };
  });

  app.put('/api/diagrams/write', async (req, reply) => {
    const b = (req.body ?? {}) as { project?: string; name?: string; text?: unknown; baseHash?: unknown; layout?: unknown };
    const project = projectDir(b.project);
    const name = diagramName(b.name);
    const hasText = b.text !== undefined, hasLayout = b.layout !== undefined;
    if (!hasText && !hasLayout) throw bad(400, 'Send text, layout or both');
    const text = hasText ? checkText(b.text) : null;
    const layout = hasLayout ? checkLayout(b.layout) : null;
    const dir = diagramsDir(project, true);
    const file = textFile(dir, name);
    if (text !== null && typeof b.baseHash === 'string') {
      const cur = readText(file);
      if (cur && cur.hash !== b.baseHash) return reply.code(409).send({ error: 'Diagram changed on disk', text: cur.text, hash: cur.hash, mtime: cur.mtime });
    }
    if (text === null && !isRegular(file)) throw bad(404, 'No such diagram');
    // Refused before anything is written: half a save is worse than none.
    for (const f of [...(text !== null ? [file] : []), ...(layout !== null ? [layoutFile(dir, name)] : [])]) if (exists(f) && !isRegular(f)) throw bad(422, 'That diagram file is not an ordinary file, so it cannot be written here');
    const saved = text !== null ? saveText(file, text) : null;
    if (layout !== null) writeAtomic(layoutFile(dir, name), JSON.stringify(layout, null, 2) + '\n');
    const cur = saved === null ? readText(file) : null;
    return { ok: true, hash: saved ?? cur?.hash ?? '', mtime: fs.statSync(file).mtimeMs };
  });

  app.post('/api/diagrams/create', async (req, reply) => {
    const b = (req.body ?? {}) as { project?: string; name?: string; template?: unknown; text?: unknown };
    const project = projectDir(b.project);
    const name = diagramName(b.name);
    let text: string;
    if (b.text !== undefined) text = checkText(b.text);
    else {
      const tpl = TEMPLATES.find((t) => t.id === (b.template ?? 'blank'));
      if (!tpl) throw bad(400, 'Unknown template');
      text = tpl.text;
    }
    const dir = diagramsDir(project, true);
    const file = textFile(dir, name);
    if (exists(file)) return reply.code(409).send({ error: 'A diagram with that name already exists' });
    const hash = saveText(file, text);
    // A leftover layout from an earlier diagram of this name must not move the new one's boxes.
    fs.rmSync(layoutFile(dir, name), { force: true });
    return { ok: true, name, path: `docs/diagrams/${name}.mmd`, text, hash };
  });

  app.post('/api/diagrams/rename', async (req, reply) => {
    const b = (req.body ?? {}) as { project?: string; name?: string; to?: string };
    const project = projectDir(b.project);
    const from = diagramName(b.name);
    const to = diagramName(b.to);
    const dir = diagramsDir(project, false);
    if (!isRegular(textFile(dir, from))) throw bad(404, 'No such diagram');
    if (from === to) return { ok: true, name: to, path: `docs/diagrams/${to}.mmd` };
    // A name differing only in case is another file here on Linux; on a disk that ignores case it is this same file.
    const sameFile = (): boolean => { try { return fs.lstatSync(textFile(dir, from)).ino === fs.lstatSync(textFile(dir, to)).ino; } catch { return false; } };
    if (exists(textFile(dir, to)) && !sameFile()) return reply.code(409).send({ error: 'A diagram with that name already exists' });
    if (isRegular(layoutFile(dir, from))) fs.renameSync(layoutFile(dir, from), layoutFile(dir, to));
    else fs.rmSync(layoutFile(dir, to), { force: true });
    fs.renameSync(textFile(dir, from), textFile(dir, to));
    return { ok: true, name: to, path: `docs/diagrams/${to}.mmd` };
  });

  app.delete('/api/diagrams', async (req) => {
    const q = req.query as { project?: string; name?: string };
    const project = projectDir(q.project);
    const name = diagramName(q.name);
    const dir = diagramsDir(project, false);
    const file = textFile(dir, name);
    if (!isRegular(file)) throw bad(404, 'No such diagram');
    const trash = trashDir(project);
    let base = `${name}-${stamp()}`;
    for (let n = 2; exists(path.join(trash, `${base}.mmd`)) || exists(path.join(trash, `${base}.layout.json`)); n++) base = `${name}-${stamp()}-${n}`;
    moveFile(file, path.join(trash, `${base}.mmd`));
    if (isRegular(layoutFile(dir, name))) moveFile(layoutFile(dir, name), path.join(trash, `${base}.layout.json`));
    return { ok: true, keptAt: `.codeworks/diagram-trash/${base}.mmd` };
  });
}
