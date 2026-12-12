import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { launchFolder } from '../../services/bridgeCaller.js';
import { projectFolderOf } from '../../services/sessions.js';
import { scanRootsOf } from '../../services/projects.js';
import { boxOfView } from '../../services/remote/sessionBox.js';
import { restorePoints, type PointHook, type PointReason } from '../../services/restorePoints.js';
import {
  DUMP_MS, MAX_DUMP_BYTES, SYSTEM_DBS, checkScratchLogin, copyFilesThere, dumpDatabase, objectsFile, scratchLoginOf, scratchNameOf, scratchNameTime, readDeclarations, restoreLoginFor, sqlAs, tableInfo, type Declaration,
} from '../../services/databases.js';

/**
 * Database restore points: a copy of each MariaDB database a project declares (.codeworks/databases.json,
 * the Database window's declaration), taken with a restore point and kept with it, so code and data can be put back
 * together. The copies are secrets (real data, password hashes): kept in CodeWorks' own restore store, never in the
 * project, mode 600, never shown, never sent to a session.
 *
 * Where: `dbDirOf(project)` beside the project's git store (`<sha1>.db/`, private), one `<point id>-<db id>.sql.gz` (the
 * mariadb-dump output, gzip) and `<point id>-<db id>.json` (what the window shows: the database, size, exact row counts
 * per table, MyISAM tables, or why it was skipped). They count toward the store's caps, and go with their point (kept as
 * long as Data and retention says, 48 hours unless changed, or when the store makes room): services/restorePoints.ts
 * deletePoints removes "<id>-*".
 *
 * When: every point taken through take() while the feature is on (restorePoints' point hook, inside the folder's queue):
 *  - before a database change (`migration`, held by the bridge part until the copy is made), by hand, and before a
 *    put-back: always;
 *  - with a prompt's or a ticked step's point (the backstop for a change the bridge part can't see): only when the
 *    database is at most BACKSTOP_BYTES and changed since its newest copy (its tables' row estimates, sizes and times).
 * Only declared MariaDB databases, never MariaDB's own.
 */

/** The prompt-time backstop copies a database only up to this size (its tables' data and indexes, as the server says). */
export const BACKSTOP_BYTES = 50 * 1024 ** 2;

export interface CopyMeta {
  point: string;
  db: string;
  database: string;
  at: number;
  /** Bytes on disk (gzip). */
  bytes?: number;
  /** Exact rows per table at the copy. */
  tables?: Record<string, number>;
  /** Tables whose engine isn't InnoDB: their copy may not be consistent (--single-transaction covers InnoDB only). */
  notInnodb?: string[];
  /** The tables' signature at the copy (to skip an unchanged backstop copy). */
  sig?: string;
  /** Why no copy was made. */
  skipped?: string;
  /** The database was unchanged since that point's copy: this point holds the same files (hard links). */
  sameAs?: string;
  /** Something the window says about the copy's triggers, procedures or events. */
  objectsNote?: string;
  /** Why the copy was taken (its point's reason): only one by hand, before a change or before a restore is reused. */
  reason?: PointReason;
  /** The views the database had (a put-back refuses when one is a table now). */
  views?: string[];
  /** A table changed in the same or the previous whole second as the copy (the server's times are whole seconds): never reused as "unchanged". */
  recent?: boolean;
}

const lstatOr = (p: string): fs.Stats | null => { try { return fs.lstatSync(p); } catch { return null; } };
const ID = /^\d{1,16}$/;

/** The project's copies folder, private (made when `create`); never a link. */
export function copiesDir(ctx: Ctx, real: string, create: boolean): string | null {
  const dir = restorePoints(ctx).dbDirOf(real);
  let st = lstatOr(dir);
  if (!st && create) { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); st = lstatOr(dir); }
  if (!st) return null;
  if (st.isSymbolicLink() || !st.isDirectory()) throw Object.assign(new Error("The database copies folder isn't a plain folder."), { statusCode: 500 });
  return dir;
}

const metaName = (point: string, db: string) => `${point}-${db}.json`;
export const copyName = (point: string, db: string) => `${point}-${db}.sql.gz`;

function writeMeta(dir: string, m: CopyMeta): void {
  const tmp = path.join(dir, `.${crypto.randomBytes(6).toString('hex')}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(m) + '\n', { mode: 0o600, flag: 'wx' });
  fs.renameSync(tmp, path.join(dir, metaName(m.point, m.db)));
}

/** Every copy's record in this project's folder, by point id. */
export function copiesOf(ctx: Ctx, real: string): Record<string, CopyMeta[]> {
  const dir = copiesDir(ctx, real, false);
  const out: Record<string, CopyMeta[]> = {};
  if (!dir) return out;
  for (const n of fs.readdirSync(dir)) {
    const m = /^(\d{1,16})-([a-z0-9][a-z0-9_-]{0,39})\.json$/.exec(n);
    if (!m) continue;
    try {
      const v = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')) as CopyMeta;
      if (v.point !== m[1] || v.db !== m[2]) continue;
      (out[m[1]] ??= []).push(v);
    } catch { /* unreadable: left out */ }
  }
  return out;
}

/** One copy's record and its file, or null. */
export function copyOf(ctx: Ctx, real: string, point: string, db: string): { meta: CopyMeta; file: string | null } | null {
  if (!ID.test(point)) return null;
  const dir = copiesDir(ctx, real, false);
  if (!dir) return null;
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, metaName(point, db)), 'utf8')) as CopyMeta;
    if (meta.point !== point || meta.db !== db) return null;
    // A copy counts only when both its files are there (its rows, and its triggers, procedures and events).
    const f = path.join(dir, copyName(point, db));
    return { meta, file: copyFilesThere(f) ? f : null };
  } catch { return null; }
}

/** The declared databases a copy may be made of: MariaDB, not MariaDB's own. */
export function copyable(_ctx: Ctx, real: string): Declaration[] {
  return readDeclarations(real).declarations.filter((d) => d.engine === 'mariadb' && d.database
    && !SYSTEM_DBS.has(d.database.toLowerCase()));
}

const ALWAYS: ReadonlySet<PointReason> = new Set<PointReason>(['migration', 'manual', 'before-restore']);
const BACKSTOP: ReadonlySet<PointReason> = new Set<PointReason>(['prompt', 'step']);

/** Copy one declared database for a point; the record says what happened (a copy, or why not). Never throws. */
export async function copyFor(ctx: Ctx, real: string, point: { id: string; at: number; reason: PointReason }, d: Declaration): Promise<CopyMeta | null> {
  const base: CopyMeta = { point: point.id, db: d.id, database: d.database!, at: point.at };
  const backstop = BACKSTOP.has(point.reason);
  if (!ALWAYS.has(point.reason) && !backstop) return null;
  let dir: string;
  try { dir = copiesDir(ctx, real, true)!; } catch { return null; }
  cleanLeftovers(dir);
  const say = (skipped: string, extra: Partial<CopyMeta> = {}) => { const m = { ...base, ...extra, skipped }; try { writeMeta(dir, m); } catch { /* the point stands */ } return m; };
  const login = restoreLoginFor(real, d);
  if (!login) return backstop ? null : say('No restore login is set up for this database (Restore points tab › Database copies).');
  try {
    const info = await tableInfo(real, d, login, d.database!);
    // The signature: each table's rows, size and times, and the database's shape (columns, indexes, views, triggers,
    // procedures and events), which a change of shape alone doesn't show in the tables' times.
    const db = d.database!;
    const shape = await sqlAs(real, d, login, [
      `SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, IFNULL(COLUMN_DEFAULT, '-'), COLUMN_KEY, EXTRA FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = '${db}' ORDER BY TABLE_NAME, ORDINAL_POSITION`,
      `SELECT TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX, COLUMN_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = '${db}' ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`,
      `SELECT TABLE_NAME, MD5(VIEW_DEFINITION) FROM information_schema.VIEWS WHERE TABLE_SCHEMA = '${db}' ORDER BY TABLE_NAME`,
      `SELECT TRIGGER_NAME, MD5(ACTION_STATEMENT) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = '${db}' ORDER BY TRIGGER_NAME`,
      `SELECT ROUTINE_NAME, LAST_ALTERED FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = '${db}' ORDER BY ROUTINE_NAME`,
      `SELECT EVENT_NAME, LAST_ALTERED FROM information_schema.EVENTS WHERE EVENT_SCHEMA = '${db}' ORDER BY EVENT_NAME`,
      `SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = '${db}' AND UPDATE_TIME >= NOW() - INTERVAL 1 SECOND`,
    ].join(';\n'), null);
    const recent = Number(shape[shape.length - 1]?.rows[0]?.[0] ?? 1) > 0;
    const sig = crypto.createHash('sha256').update(JSON.stringify([info.map((t) => [t.name, t.type, t.engine, t.sig]), shape.slice(0, -1).map((x) => x.rows)])).digest('hex');
    const views = info.filter((t) => t.type === 'view').map((t) => t.name);
    const size = info.reduce((n, t) => n + t.bytes, 0);
    if (backstop && size > BACKSTOP_BYTES) return null;
    // Unchanged since its newest copy (only when the server knows when every table last changed: UPDATE_TIME): the
    // backstop makes nothing; a point by hand or before a change records which copy still holds the database, so a run of
    // held commands never fills the store. The undo copy before a put-back is always made.
    // Only a copy taken by hand, before a change or before a restore is reused (making room never removes those), never one
    // taken when a table had changed in the same or previous second, nor when one did just now: the times are whole seconds.
    if (point.reason !== 'before-restore' && !recent) {
      const newest = Object.values(copiesOf(ctx, real)).flat().filter((m) => m.db === d.id && m.database === d.database && !m.skipped && m.tables).sort((a, b) => b.at - a.at)[0];
      const known = info.filter((t) => t.type === 'table').every((t) => t.sig.split('/')[3]);
      const from = newest ? fileOf(dir, newest) : null;
      if (newest && from && newest.sig === sig && known && !newest.recent) {
        if (backstop) return null; // nothing new to keep
        // The same files, linked to this point too (a hard link: they stay this point's whatever happens to that one's),
        // so a run of held commands never fills the store with copies of an unchanged database.
        if (newest.reason && ALWAYS.has(newest.reason)) {
          const to = path.join(dir, copyName(point.id, d.id));
          try {
            fs.linkSync(from, to);
            fs.linkSync(objectsFile(from), objectsFile(to));
            const meta: CopyMeta = { ...newest, ...base, reason: point.reason, sameAs: newest.point };
            delete meta.skipped;
            writeMeta(dir, meta);
            restorePoints(ctx).recount(real);
            return meta;
          } catch { for (const f of [to, objectsFile(to)]) { try { fs.unlinkSync(f); } catch { /* none */ } } }
        }
      }
    }
    const room = restorePoints(ctx).roomFor(real);
    if (size > room) return say(`Not copied: the database takes about ${Math.ceil(size / 1024 ** 2)} MB and the restore points store has ${Math.floor(room / 1024 ** 2)} MB left.`);
    // Before compression a copy may be at most the room left, so its file can never be more.
    const made = await dumpDatabase(real, d, login, path.join(dir, copyName(point.id, d.id)), Math.max(1, Math.min(MAX_DUMP_BYTES, room)));
    const notInnodb = info.filter((t) => t.type === 'table' && t.engine && t.engine !== 'InnoDB').map((t) => t.name);
    // The rows and the triggers are taken by two runs: a trigger made or dropped between them is said plainly.
    const triggersBefore = shape[3]?.rows.length ?? 0;
    const objectsNote = made.triggers !== triggersBefore
      ? `The database's triggers changed while it was being copied (${triggersBefore} before, ${made.triggers} in the copy): check them after a put-back.` : undefined;
    const meta: CopyMeta = { ...base, reason: point.reason, bytes: made.bytes, tables: made.tables, sig, views, ...(recent ? { recent } : {}), ...(notInnodb.length ? { notInnodb } : {}), ...(objectsNote ? { objectsNote } : {}) };
    writeMeta(dir, meta);
    restorePoints(ctx).recount(real);
    return meta;
  } catch (e) { return say(`Not copied: ${(e as Error).message}`); }
}

/** A copy record's file, when it is there. */
const fileOf = (dir: string, m: CopyMeta): string | null => { const f = path.join(dir, copyName(m.point, m.db)); return copyFilesThere(f) ? f : null; };

/** Leftovers of a copy or a record that stopped half way (CodeWorks restarted): never a real copy or record. */
export function cleanLeftovers(dir: string): void {
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return; }
  // Only ones untouched for longer than a copy may take: never the file a copy is writing now.
  const old = Date.now() - 2 * DUMP_MS;
  for (const n of names) {
    if (!/^\..*\.tmp$/.test(n) && !/\.sql\.gz\.[0-9a-f]{12}\.part$/.test(n)) continue;
    const st = lstatOr(path.join(dir, n));
    if (st && st.mtimeMs < old) { try { fs.unlinkSync(path.join(dir, n)); } catch { /* gone */ } }
  }
}

/** The point hook (registered while the feature is on): every declared database, for each point taken. */
export function pointHook(ctx: Ctx): PointHook {
  return {
    async afterTake(real, point) {
      for (const d of copyable(ctx, real)) await copyFor(ctx, real, point, d);
    },
    // A point that wasn't taken (the store is full, the files are too big): its databases weren't copied either.
    skipNote(real, reason) {
      if (!ALWAYS.has(reason)) return null;
      const dbs = copyable(ctx, real).map((d) => d.database);
      return dbs.length ? `The database${dbs.length > 1 ? 's' : ''} ${dbs.join(', ')} wasn't copied either.` : null;
    },
  };
}

/* ---------------------------------------------- the hold before a change ---------------------------------------------- */

/** The project folder a session works in when it may have database copies now, or null (then the bridge part lets go). */
export function holdFolder(ctx: Ctx, sessionId: unknown): string | null {
  if (typeof sessionId !== 'string') return null;
  const v = ctx.sessions.get(sessionId);
  if (!v || boxOfView(v)) return null;
  const where = launchFolder(v) || v.cwd;
  if (!where || !path.isAbsolute(where)) return null;
  const pf = projectFolderOf(where, scanRootsOf(ctx.settings.get()));
  if (!pf) return null;
  const rp = restorePoints(ctx);
  if (!rp.isEnabled(pf.path) || rp.refusedWhy(pf.path)) return null;
  return copyable(ctx, pf.path).length ? pf.path : null;
}

interface Hold { at: number; done: boolean; wait: Promise<void> }
const holds = new Map<string, Hold>();
/** How long one call holds while the copy runs (under the bridge's 30 s fetch). */
export const HOLD_CALL_MS = 25_000;

/** A copy taken before a database change less than this long ago stands for the next change too (no new point). */
export const HOLD_REUSE_MS = 60_000;
/** Whether a copy of every declared database was taken before a change in the last HOLD_REUSE_MS: then the hold lets go. */
export function recentHold(ctx: Ctx, real: string, now = Date.now()): boolean {
  const all = Object.values(copiesOf(ctx, real)).flat();
  const dbs = copyable(ctx, real);
  return dbs.length > 0 && dbs.every((d) => all.some((m) => m.db === d.id && m.database === d.database && m.reason === 'migration' && !m.skipped && now - m.at < HOLD_REUSE_MS));
}

/** Start the point (and its copies) a change waits for; one per project at a time (a second joins the first). */
export function startHold(ctx: Ctx, real: string, command: string): string {
  for (const [id, h] of holds) if (!h.done && id.startsWith(`${crypto.createHash('sha1').update(real).digest('hex').slice(0, 12)}-`)) return id;
  const id = `${crypto.createHash('sha1').update(real).digest('hex').slice(0, 12)}-${crypto.randomBytes(8).toString('hex')}`;
  const h: Hold = { at: Date.now(), done: false, wait: Promise.resolve() };
  h.wait = restorePoints(ctx).take(real, { reason: 'migration', text: command }, { force: true }).then(() => undefined, () => undefined).finally(() => { h.done = true; });
  holds.set(id, h);
  for (const [k, v] of holds) if (v.done && Date.now() - v.at > 3600_000) holds.delete(k);
  return id;
}

/**
 * Wait up to `ms` for a hold: 'go' once its copy is made (or failed: the point lists why), 'wait' while it runs, and
 * 'unknown' for a hold this CodeWorks doesn't have (it restarted meanwhile): the bridge part then asks for a new one.
 */
export async function waitHold(holdId: unknown, ms = HOLD_CALL_MS): Promise<'go' | 'wait' | 'unknown'> {
  const h = typeof holdId === 'string' ? holds.get(holdId) : undefined;
  if (!h) return 'unknown';
  if (!h.done) await Promise.race([h.wait, new Promise((r) => setTimeout(r, ms).unref())]);
  return h.done ? 'go' : 'wait';
}

/**
 * Scratch databases a put-back left behind (CodeWorks stopped half way): dropped at start-up, for every project with
 * restore points on and a declared database, with its restore login. Only names CodeWorks makes (cw_restore_ and 10 hex
 * digits), looked up by that pattern alone; never another database. Never throws.
 */
/** When this CodeWorks started: scratch databases and private copies made before it are leftovers, never newer ones. */
export const PROCESS_START = Date.now() - Math.round(process.uptime() * 1000);

export async function dropLeftoverScratch(ctx: Ctx, startedAt = PROCESS_START): Promise<string[]> {
  const dropped: string[] = [];
  const rp = restorePoints(ctx);
  // Private copies a put-back left (CodeWorks stopped half way): only ones made before this start.
  try {
    for (const n of fs.readdirSync(rp.dir)) {
      const m = /^putback-([0-9a-f]+)-[0-9a-f]{12}$/.exec(n);
      if (m && parseInt(m[1], 16) < startedAt) fs.rmSync(path.join(rp.dir, n), { recursive: true, force: true });
    }
  } catch { /* no store yet */ }
  for (const real of rp.enabledFolders()) {
    try {
      if (rp.refusedWhy(real)) continue;
      const dir = copiesDir(ctx, real, false);
      if (dir) cleanLeftovers(dir);
      const d = copyable(ctx, real)[0];
      const who = scratchLoginOf(real);
      if (!d || !who) continue;
      // With this project's scratch login (its rights are on its own scratch databases alone, checked first), and only
      // names made before this start (a put-back of another CodeWorks on this server may be using a newer one).
      await checkScratchLogin(real, d, who.user);
      const [set] = await sqlAs(real, d, 'scratch', 'SHOW DATABASES', null);
      for (const r of set?.rows ?? []) {
        const name = String(r[0]);
        if (!scratchNameOf(real).test(name) || !(scratchNameTime(name) < startedAt)) continue;
        await sqlAs(real, d, 'scratch', `DROP DATABASE IF EXISTS \`${name}\``, null).then(() => dropped.push(name), () => undefined);
      }
    } catch { /* that project is skipped */ }
  }
  return dropped;
}
