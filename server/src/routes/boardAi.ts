import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Ctx } from '../ctx.js';
import { BOARD_NAME_RE } from './boards.js';

/**
 * "Claude draws with you": the drawing inbox of a design board.
 *
 * Claude writes <project>/docs/design/<name>.add.json (a Mermaid diagram, Excalidraw element skeletons and/or note
 * updates). The open board claims it with GET /api/boards/inbox, adds it to the scene, then confirms with
 * POST /api/boards/inbox/done. A claim is an atomic rename to a hidden name, so two windows can never both apply one
 * drawing; a claim that is never confirmed (tab closed mid-apply) is handed out again after CLAIM_STALE_MS, at most
 * MAX_ATTEMPTS times. Anything unusable is consumed and explained in <name>.add.error.txt, which Claude is told to
 * check, so it can fix the file and try again.
 */

export const MAX_INBOX_BYTES = 2 * 1024 * 1024;
/** Mermaid's own maxTextSize in @excalidraw/mermaid-to-excalidraw. */
export const MAX_MERMAID_CHARS = 50_000;
export const MAX_INBOX_ELEMENTS = 5000;
export const MAX_NOTE_UPDATES = 500;
export const CLAIM_STALE_MS = 20_000;
export const MAX_ATTEMPTS = 3;
const MAX_COORD = 1_000_000;
const MAX_SIZE = 100_000;
const ERROR_SOURCE_BYTES = 100 * 1024;
const ELEMENT_TYPES = ['rectangle', 'ellipse', 'diamond', 'text', 'arrow', 'line', 'frame'] as const;
const TOP_KEYS = ['mermaid', 'elements', 'notes', 'replace', 'frame', 'position', 'note'] as const;
const POSITIONS = ['right', 'below', 'keep'] as const;
const TOKEN_RE = /^(\d{13})-(\d)-([0-9a-f]{12})$/;

export type InboxPosition = (typeof POSITIONS)[number];
export interface InboxNoteUpdate { id: string; status?: 'done' | 'open'; reply?: string }
export interface InboxItem {
  mermaid?: string;
  elements?: Array<Record<string, unknown>>;
  notes?: InboxNoteUpdate[];
  replace?: boolean;
  frame?: string;
  position?: InboxPosition;
  note?: string;
}

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const q = (s: string) => JSON.stringify(s);

/** Mermaid text as Claude may write it: a string or an array of lines, possibly still wrapped in a ``` fence. */
export function normalizeMermaid(v: unknown): string | null {
  const text = Array.isArray(v) && v.every((l) => typeof l === 'string') ? v.join('\n') : v;
  if (typeof text !== 'string') return null;
  return text.replace(/^\uFEFF/, '').trim().replace(/^```[ \t]*(?:mermaid)?[ \t]*\r?\n([\s\S]*?)\r?\n?```$/i, '$1').trim();
}

/** Structural checks for one element skeleton; returns a problem description or null. */
function elementProblem(el: unknown, at: string): string | null {
  if (!isObj(el)) return `${at} must be an object like {"type": "rectangle", "x": 0, "y": 0}`;
  const type = el.type;
  if (typeof type !== 'string' || !(ELEMENT_TYPES as readonly string[]).includes(type)) {
    return `${at}: type ${type === undefined ? 'is missing' : `${q(String(type))} is not supported`} (use ${ELEMENT_TYPES.join(', ')})`;
  }
  if (el.id !== undefined && (typeof el.id !== 'string' || !el.id || el.id.length > 100)) return `${at}: "id" must be a non-empty string (max 100 characters)`;
  const where = `${at} (${type}${typeof el.id === 'string' ? ` ${q(el.id)}` : ''})`;
  for (const k of ['x', 'y'] as const) {
    if (el[k] !== undefined && (!isNum(el[k]) || Math.abs(el[k] as number) > MAX_COORD)) return `${where}: "${k}" must be a number between -${MAX_COORD} and ${MAX_COORD}`;
  }
  const linear = type === 'arrow' || type === 'line';
  for (const k of ['width', 'height'] as const) {
    const v = el[k];
    if (v === undefined) continue;
    if (!isNum(v) || Math.abs(v) > MAX_SIZE || (!linear && v < 0)) return `${where}: "${k}" must be a ${linear ? '' : 'positive '}number up to ${MAX_SIZE}`;
  }
  const start = el.start, end = el.end;
  const boundBothEnds = type === 'arrow' && isObj(start) && typeof start.id === 'string' && isObj(end) && typeof end.id === 'string';
  const needsXY = type !== 'frame' && !boundBothEnds;
  if (needsXY && (el.x === undefined || el.y === undefined)) {
    return `${where}: needs "x" and "y"${type === 'arrow' ? ' (or "start": {"id": ...} and "end": {"id": ...} to connect two elements)' : ''}`;
  }
  if (type === 'text' && (typeof el.text !== 'string' || !el.text.trim() || el.text.length > 20_000)) return `${where}: needs "text" (a non-empty string, max 20000 characters)`;
  if (el.label !== undefined) {
    const t = typeof el.label === 'string' ? el.label : isObj(el.label) ? el.label.text : undefined;
    if (typeof t !== 'string' || t.length > 5000) return `${where}: "label" must be {"text": "..."} or a string (max 5000 characters)`;
    if (type === 'text' || type === 'line' || type === 'frame') return `${where}: a ${type} cannot have a "label"${type === 'text' ? ' (use "text")' : ''}`;
  }
  for (const [k, v] of [['start', start], ['end', end]] as const) {
    if (v === undefined) continue;
    if (type !== 'arrow') return `${where}: only arrows can have "${k}"`;
    if (!isObj(v)) return `${where}: "${k}" must be an object like {"id": "box1"}`;
    if (v.id !== undefined && (typeof v.id !== 'string' || !v.id)) return `${where}: "${k}.id" must be a non-empty string`;
    if (v.id === undefined && v.type === undefined) return `${where}: "${k}" needs an "id" (an element to connect to)`;
  }
  if (el.points !== undefined) {
    const p = el.points;
    if (!linear) return `${where}: only arrows and lines can have "points"`;
    if (!Array.isArray(p) || p.length < 2 || p.length > 1000 || !p.every((pt) => Array.isArray(pt) && pt.length === 2 && pt.every((n) => isNum(n) && Math.abs(n) <= MAX_COORD))) {
      return `${where}: "points" must be 2 to 1000 [x, y] pairs relative to x/y, like [[0, 0], [120, 40]]`;
    }
  }
  if (type === 'frame') {
    const ch = el.children;
    if (ch === undefined && (el.x === undefined || el.width === undefined)) return `${where}: needs "children" (the ids of the elements inside it)`;
    if (ch !== undefined && (!Array.isArray(ch) || ch.length > MAX_INBOX_ELEMENTS || !ch.every((c) => typeof c === 'string' && c))) return `${where}: "children" must be an array of element ids`;
    if (Array.isArray(ch) && !ch.length && (!isNum(el.x) || !isNum(el.y) || !isNum(el.width) || !isNum(el.height))) return `${where}: an empty frame needs x, y, width and height`;
    if (el.name !== undefined && typeof el.name !== 'string') return `${where}: "name" must be a string`;
  }
  for (const k of ['strokeColor', 'backgroundColor', 'fillStyle', 'strokeStyle', 'textAlign', 'verticalAlign', 'link']) {
    if (el[k] !== undefined && el[k] !== null && (typeof el[k] !== 'string' || (el[k] as string).length > (k === 'link' ? 2000 : 64))) return `${where}: "${k}" must be a short string`;
  }
  for (const k of ['fontSize', 'strokeWidth', 'roughness', 'opacity', 'angle']) {
    if (el[k] !== undefined && !isNum(el[k])) return `${where}: "${k}" must be a number`;
  }
  if (el.fontSize !== undefined && ((el.fontSize as number) < 1 || (el.fontSize as number) > 500)) return `${where}: "fontSize" must be between 1 and 500`;
  return null;
}

/**
 * Validate and normalise an inbox file as parsed JSON. Strict where a mistake would silently change the result (unknown
 * top-level keys, unsupported element types, frames listing unknown ids); style details are cleaned up on the board.
 */
export function validateInboxItem(raw: unknown): { ok: true; item: InboxItem } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error });
  if (!isObj(raw)) return fail('The file must hold one JSON object, like {"mermaid": "flowchart LR\\n  A --> B"} or {"elements": [...]}');
  const unknown = Object.keys(raw).filter((k) => !(TOP_KEYS as readonly string[]).includes(k));
  if (unknown.length) return fail(`Unknown key${unknown.length > 1 ? 's' : ''} ${unknown.map(q).join(', ')}. Allowed: ${TOP_KEYS.join(', ')}`);
  const item: InboxItem = {};

  if (raw.mermaid !== undefined) {
    const m = normalizeMermaid(raw.mermaid);
    if (m === null) return fail('"mermaid" must be a string (or an array of lines)');
    if (!m) return fail('"mermaid" is empty');
    if (m.length > MAX_MERMAID_CHARS) return fail(`"mermaid" is ${m.length} characters; the limit is ${MAX_MERMAID_CHARS}. Split it into several drawings.`);
    item.mermaid = m;
  }
  if (raw.elements !== undefined) {
    const els = raw.elements;
    if (!Array.isArray(els)) return fail('"elements" must be an array of element objects');
    if (!els.length) return fail('"elements" is empty');
    if (els.length > MAX_INBOX_ELEMENTS) return fail(`"elements" has ${els.length} entries; the limit is ${MAX_INBOX_ELEMENTS}`);
    const ids = new Map<string, number>();
    for (const [i, el] of els.entries()) {
      const p = elementProblem(el, `elements[${i}]`);
      if (p) return fail(p);
      const id = (el as Record<string, unknown>).id;
      if (typeof id === 'string') {
        if (ids.has(id)) return fail(`elements[${i}]: id ${q(id)} is already used by elements[${ids.get(id)}]; ids must be unique`);
        ids.set(id, i);
      }
    }
    const inFrame = new Map<string, string>();
    for (const [i, el] of (els as Array<Record<string, unknown>>).entries()) {
      if (el.type !== 'frame' || !Array.isArray(el.children)) continue;
      for (const c of el.children as string[]) {
        const j = ids.get(c);
        if (j === undefined) return fail(`elements[${i}] (frame): child ${q(c)} is not the id of an element in this file`);
        if ((els[j] as Record<string, unknown>).type === 'frame') return fail(`elements[${i}] (frame): child ${q(c)} is a frame; frames cannot be nested`);
        const other = inFrame.get(c);
        if (other !== undefined && other !== String(i)) return fail(`elements[${i}] (frame): child ${q(c)} is already in another frame`);
        inFrame.set(c, String(i));
      }
    }
    item.elements = els as Array<Record<string, unknown>>;
  }
  if (item.mermaid !== undefined && item.elements !== undefined) return fail('Use "mermaid" or "elements", not both (write two files, one after the other)');

  if (raw.notes !== undefined) {
    const notes = raw.notes;
    if (!Array.isArray(notes) || !notes.length) return fail('"notes" must be a non-empty array like [{"id": "<note id>", "status": "done"}]');
    if (notes.length > MAX_NOTE_UPDATES) return fail(`"notes" has ${notes.length} entries; the limit is ${MAX_NOTE_UPDATES}`);
    const out: InboxNoteUpdate[] = [];
    for (const [i, n] of notes.entries()) {
      if (!isObj(n) || typeof n.id !== 'string' || !n.id || n.id.length > 100) return fail(`notes[${i}] needs "id": the id of a note on the board`);
      if (n.status !== undefined && n.status !== 'done' && n.status !== 'open') return fail(`notes[${i}]: "status" must be "done" or "open"`);
      if (n.reply !== undefined && (typeof n.reply !== 'string' || n.reply.length > 2000)) return fail(`notes[${i}]: "reply" must be a string (max 2000 characters)`);
      const reply = typeof n.reply === 'string' ? n.reply.trim() : '';
      if (n.status === undefined && !reply) return fail(`notes[${i}] needs "status": "done" and/or a "reply"`);
      out.push({ id: n.id, ...(n.status ? { status: n.status } : {}), ...(reply ? { reply } : {}) });
    }
    item.notes = out;
  }
  if (item.mermaid === undefined && item.elements === undefined && item.notes === undefined) {
    return fail('Nothing to add: the file needs "mermaid", "elements" or "notes"');
  }

  if (raw.replace !== undefined) {
    if (typeof raw.replace !== 'boolean') return fail('"replace" must be true or false');
    if (raw.replace && item.mermaid === undefined && item.elements === undefined) return fail('"replace": true needs a drawing ("mermaid" or "elements") to replace the board with');
    if (raw.replace) item.replace = true;
  }
  if (raw.frame !== undefined) {
    if (typeof raw.frame !== 'string' || !raw.frame.trim()) return fail('"frame" must be the title of the frame to put the drawing in');
    if (item.mermaid === undefined && item.elements === undefined) return fail('"frame" needs a drawing ("mermaid" or "elements") to put in it');
    item.frame = raw.frame.trim().slice(0, 100);
  }
  if (raw.position !== undefined) {
    if (!(POSITIONS as readonly unknown[]).includes(raw.position)) return fail(`"position" must be ${POSITIONS.map(q).join(', ')}`);
    item.position = raw.position as InboxPosition;
  }
  if (raw.note !== undefined) {
    if (typeof raw.note !== 'string') return fail('"note" must be a string');
    const note = raw.note.replace(/\s+/g, ' ').trim().slice(0, 300);
    if (note) item.note = note;
  }
  return { ok: true, item };
}

export default async function boardAiRoutes(app: FastifyInstance, ctx: Ctx) {
  const projectDir = (project: unknown): string => {
    if (typeof project !== 'string' || !path.isAbsolute(project)) throw bad(400, 'project must be an absolute folder path');
    try { return ctx.sessions.resolveProjectDir(project); } catch (e) { throw bad(400, (e as Error).message); }
  };
  const boardName = (name: unknown): string => {
    if (typeof name !== 'string' || !BOARD_NAME_RE.test(name)) throw bad(400, 'Board names use letters, digits, spaces, "-" and "_" (max 61 characters)');
    return name;
  };
  /** The real <project>/docs/design, or null if it does not exist; refuses one that resolves outside the project. */
  const designDir = (project: string): string | null => {
    const dir = path.join(project, 'docs', 'design');
    let real: string;
    try { real = fs.realpathSync(dir); } catch { return null; }
    if (!real.startsWith(project + path.sep)) throw bad(400, 'docs/design resolves outside the project');
    if (!fs.statSync(real).isDirectory()) return null;
    return real;
  };
  const inboxFile = (dir: string, name: string) => path.join(dir, `${name}.add.json`);
  const errorFile = (dir: string, name: string) => path.join(dir, `${name}.add.error.txt`);
  const claimPrefix = (name: string) => `.${name}.add.json.claim-`;
  const newToken = (attempt: number) => `${Date.now()}-${attempt}-${crypto.randomBytes(6).toString('hex')}`;

  /** Atomic write (temp file in the same folder, then rename): a reader never sees half a file. */
  const writeAtomic = (file: string, data: string) => {
    const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
    try { fs.writeFileSync(tmp, data, { flag: 'wx', mode: 0o644 }); fs.renameSync(tmp, file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  };
  const rmQuiet = (file: string) => { try { fs.rmSync(file, { force: true }); } catch { /* already gone */ } };

  /** Read a claimed file without following links; waits briefly if it is still being written (fresh and unparsable). */
  const readClaim = async (file: string): Promise<{ buf: Buffer; tooBig: boolean }> => {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      for (let attempt = 0; ; attempt++) {
        const st = fs.fstatSync(fd);
        if (!st.isFile()) throw bad(400, 'The drawing inbox is not a regular file');
        if (st.size > MAX_INBOX_BYTES) return { buf: Buffer.alloc(0), tooBig: true };
        const buf = Buffer.alloc(Math.min(st.size, MAX_INBOX_BYTES + 1));
        let n = 0;
        while (n < buf.length) { const r = fs.readSync(fd, buf, n, buf.length - n, n); if (!r) break; n += r; }
        const out = buf.subarray(0, n);
        const fresh = Date.now() - st.mtimeMs < 2000;
        if (attempt < 5 && fresh && !parses(out)) { await new Promise((r) => setTimeout(r, 250)); continue; }
        return { buf: out, tooBig: false };
      }
    } finally { fs.closeSync(fd); }
  };
  const parses = (buf: Buffer) => { try { JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, '')); return true; } catch { return false; } };

  const writeError = (dir: string, name: string, problem: string, source?: Buffer) => {
    const when = new Date().toLocaleString('sv-SE');
    const lines = [
      `CodeWorks could not add docs/design/${name}.add.json to the design board "${name}" (${when}).`,
      `Problem: ${problem.slice(0, 4000)}`,
      `Fix it and write the file again as docs/design/${name}.add.json. This note is removed when a drawing is added.`,
    ];
    if (source?.length) {
      const cut = source.length > ERROR_SOURCE_BYTES;
      lines.push('', `--- the file you wrote${cut ? ` (first ${ERROR_SOURCE_BYTES / 1024} KB)` : ''} ---`, source.subarray(0, ERROR_SOURCE_BYTES).toString('utf8'));
    }
    try { writeAtomic(errorFile(dir, name), lines.join('\n') + '\n'); } catch { /* the reply still says what went wrong */ }
  };

  /** Claim the next waiting drawing: an expired claim first (oldest work first), else <name>.add.json. */
  const claimNext = (dir: string, name: string): { file: string; token: string; attempt: number } | null => {
    const prefix = claimPrefix(name);
    const stale = fs.readdirSync(dir).filter((f) => f.startsWith(prefix)).map((f) => ({ f, m: TOKEN_RE.exec(f.slice(prefix.length)) }))
      .filter((x) => x.m && Date.now() - Number(x.m[1]) > CLAIM_STALE_MS).sort((a, b) => Number(a.m![1]) - Number(b.m![1]));
    for (const { f, m } of stale) {
      const attempt = Number(m![2]) + 1;
      const token = newToken(attempt);
      try { fs.renameSync(path.join(dir, f), path.join(dir, prefix + token)); } catch { continue; } // another window took it
      return { file: path.join(dir, prefix + token), token, attempt };
    }
    const src = inboxFile(dir, name);
    let st: fs.Stats;
    try { st = fs.lstatSync(src); } catch { return null; }
    if (st.isSymbolicLink()) throw bad(400, `docs/design/${name}.add.json is a symbolic link; refusing to read it`);
    if (!st.isFile()) throw bad(400, `docs/design/${name}.add.json is not a regular file`);
    if (st.nlink > 1) throw bad(400, `docs/design/${name}.add.json has other hard links; refusing to read it`);
    const token = newToken(1);
    try { fs.renameSync(src, path.join(dir, prefix + token)); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; // another window claimed it first
      throw e;
    }
    return { file: path.join(dir, prefix + token), token, attempt: 1 };
  };

  /**
   * Claim the drawing Claude left for this board. 200 {item, token, file}; 404 when there is none (200 {item: null}
   * with quiet=1). An unusable file is consumed, explained in <name>.add.error.txt, and answered with 413/422.
   */
  app.get('/api/boards/inbox', async (req, reply) => {
    const qs = req.query as { project?: string; name?: string; quiet?: string };
    const project = projectDir(qs.project);
    const name = boardName(qs.name);
    const none = () => (qs.quiet === '1' ? { item: null } : reply.code(404).send({ error: 'No drawing waiting for this board' }));
    const dir = designDir(project);
    if (!dir) return none();
    const claim = claimNext(dir, name);
    if (!claim) return none();
    let read: { buf: Buffer; tooBig: boolean };
    try { read = await readClaim(claim.file); } catch (e) {
      // A symlink or special file swapped in after the check: drop the claimed entry (only that name), never read through it.
      rmQuiet(claim.file);
      throw (e as { statusCode?: number }).statusCode ? e : bad(400, `Could not read docs/design/${name}.add.json: ${(e as Error).message}`);
    }
    const reject = (code: number, problem: string) => {
      writeError(dir, name, problem, read.tooBig ? undefined : read.buf);
      rmQuiet(claim.file);
      return reply.code(code).send({ error: `Claude's drawing for "${name}" was not added: ${problem}`, errorFile: `docs/design/${name}.add.error.txt` });
    };
    if (read.tooBig) return reject(413, `the file is larger than ${MAX_INBOX_BYTES / 1024 / 1024} MB`);
    if (claim.attempt > MAX_ATTEMPTS) return reject(422, `the board failed to add it ${MAX_ATTEMPTS} times in a row (the browser closed or crashed while adding it)`);
    let raw: unknown;
    try { raw = JSON.parse(read.buf.toString('utf8').replace(/^\uFEFF/, '')); } catch (e) { return reject(422, `not valid JSON (${(e as Error).message})`); }
    const v = validateInboxItem(raw);
    if (!v.ok) return reject(422, v.error);
    return { item: v.item, token: claim.token, file: `docs/design/${name}.add.json` };
  });

  /**
   * Finish a claim. ok: the drawing is on the board (the claim and any old error note are removed). Not ok: the board
   * could not add it (bad Mermaid, ...): the reason goes to <name>.add.error.txt for Claude, with the file it wrote.
   */
  app.post('/api/boards/inbox/done', async (req, reply) => {
    const b = (req.body ?? {}) as { project?: string; name?: string; token?: string; ok?: boolean; error?: string };
    const project = projectDir(b.project);
    const name = boardName(b.name);
    if (typeof b.token !== 'string' || !TOKEN_RE.test(b.token)) throw bad(400, 'token is required');
    if (typeof b.ok !== 'boolean') throw bad(400, 'ok (true or false) is required');
    const dir = designDir(project);
    if (!dir) return reply.code(404).send({ error: 'No such claim' });
    const file = path.join(dir, claimPrefix(name) + b.token);
    let st: fs.Stats;
    try { st = fs.lstatSync(file); } catch { return reply.code(404).send({ error: 'No such claim (already finished, or handed to another window)' }); }
    if (!st.isFile()) { rmQuiet(file); throw bad(400, 'The claim is not a regular file'); }
    if (b.ok) {
      rmQuiet(file);
      rmQuiet(errorFile(dir, name));
      return { ok: true };
    }
    const problem = typeof b.error === 'string' && b.error.trim() ? b.error.trim() : 'the board could not add it';
    let source: Buffer | undefined;
    try { source = (await readClaim(file)).buf; } catch { source = undefined; }
    writeError(dir, name, problem, source);
    rmQuiet(file);
    return { ok: true, errorFile: `docs/design/${name}.add.error.txt` };
  });
}
