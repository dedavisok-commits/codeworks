import type { Ctx } from '../../ctx.js';
import { launchFolder } from '../../services/bridgeCaller.js';
import { projectFolderOf } from '../../services/sessions.js';
import { scanRootsOf } from '../../services/projects.js';
import { restorePoints } from '../../services/restorePoints.js';
import { checkPrivateCopy, closePrivateCopy, loadPrivate, newScratchName, privateCopy, type PrivateCopy, restoreGrantsProblem, restoreLoginFor, rowCounts, scratchLoginReady, sqlAs, tableInfo, type Declaration } from '../../services/databases.js';
import { copyOf, copyable, type CopyMeta } from './copies.js';

/**
 * Putting a database back from a restore point's copy, in this order (write-up):
 *  1. refuse while a session working in the project is busy (Claude working or waiting on a question or permission part-way
 *     through a turn, or background work running): a change could
 *     land half before and half after;
 *  2. the person has seen the row counts then and now (the window's compare) and pressed Put back;
 *  3. a fresh point with a copy of the database as it is now ("before a restore"); if that copy can't be made, stop;
 *  4. the copy is put into a scratch database first (`cw_restore_<random>`, made new: one that exists is never used), and
 *     its row counts must match what the copy recorded, table by table: that proves the copy can be put back;
 *  5. then into the real database (each table the copy holds is replaced; tables new since the point stay), and the
 *     scratch database is dropped whatever happened;
 *  6. tables new since the point are dropped only when the person ticked them (they are not in the copy).
 * All of it in the project's restore points queue, so no point, copy or file put-back of this project runs meanwhile.
 */

const err = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const TABLE = /^[A-Za-z0-9_$-]{1,64}$/;

/** Why the project's sessions keep a put-back from starting now, or null. */
export function busyWhy(ctx: Ctx, real: string): string | null {
  const roots = scanRootsOf(ctx.settings.get());
  for (const v of ctx.sessions.list()) {
    const where = launchFolder(v) || v.cwd;
    if (!where || projectFolderOf(where, roots)?.path !== real) continue;
    if (v.status === 'working') return `Claude is working in this project (${v.name || v.id.slice(0, 8)}). Put the database back when it is idle (or press Stop first).`;
    // Paused at a question or permission part-way through a turn: answering it carries the turn on (Rewind counts it as working too).
    if (v.status === 'needs_input') return `Claude is waiting on a question or a permission in this project (${v.name || v.id.slice(0, 8)}), part-way through its work. Answer it and put the database back when Claude is idle (or press Stop first).`;
    if (ctx.sessions.backgroundWork(v.id).length) return `A session in this project (${v.name || v.id.slice(0, 8)}) still has background work running. Put the database back when it has finished.`;
  }
  return null;
}

/** The declared database `id` that may be put back here, and its restore login. */
function target(ctx: Ctx, real: string, id: unknown): { d: Declaration; login: 'own' | 'restore' } {
  const d = copyable(ctx, real).find((x) => x.id === id);
  if (!d) throw err(404, 'This project declares no MariaDB database by that name that CodeWorks may put back.');
  const login = restoreLoginFor(real, d);
  if (!login) throw err(409, 'No restore login is set up for this database.');
  return { d, login };
}

/**
 * The point's copy of the declared database `d`, refused when it is of another database: a declaration's name (`shop`)
 * that now names another database than when the copy was taken must never load one database's copy into another.
 */
function copyFor(ctx: Ctx, real: string, point: string, d: Declaration): { meta: CopyMeta & { tables: Record<string, number> }; file: string } {
  const c = copyOf(ctx, real, point, d.id);
  if (!c || c.meta.skipped || !c.file || !c.meta.tables) throw err(404, 'That point has no copy of this database.');
  if (c.meta.database !== d.database) throw err(409, `That copy is of the database ${c.meta.database}, but "${d.id}" now names ${d.database}: CodeWorks never puts one database's copy into another.`);
  return { meta: c.meta as CopyMeta & { tables: Record<string, number> }, file: c.file };
}
const at = (ms: number) => new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** Row counts then (the copy) and now, table by table: what the window shows before anything is put back. */
export async function compare(ctx: Ctx, folder: unknown, point: unknown, id: unknown) {
  const rp = restorePoints(ctx);
  const real = rp.folderOf(folder);
  const { d, login } = target(ctx, real, id);
  if (typeof point !== 'string') throw err(404, 'That point has no copy of this database.');
  const c = copyFor(ctx, real, point, d);
  const now = await rowCounts(real, d, login, d.database!);
  const then = c.meta.tables ?? {};
  return {
    database: d.database, then, now,
    added: Object.keys(now).filter((t) => !(t in then)).sort(),
    gone: Object.keys(then).filter((t) => !(t in now)).sort(),
    notInnodb: c.meta.notInnodb ?? [],
  };
}

export interface DbPutBack {
  database: string;
  /** The point taken (with its copy) just before: putting it back undoes this; and when it was taken. */
  undoId: string;
  undoAt: number;
  tables: Record<string, number>;
  dropped: string[];
}

/** Put the database back from `point`'s copy (see the header). `dropNew`: tables new since the point the person ticked. */
export async function putBackDatabase(ctx: Ctx, folder: unknown, point: unknown, id: unknown, dropNew: unknown): Promise<DbPutBack> {
  const ticked = Array.isArray(dropNew) ? dropNew.filter((t): t is string => typeof t === 'string' && TABLE.test(t)) : [];
  if (Array.isArray(dropNew) && ticked.length !== dropNew.length) throw err(400, 'dropNew must be a list of table names.');
  return restorePoints(ctx).inQueue(folder, async (q) => {
    const real = q.real;
    const busy = busyWhy(ctx, real);
    if (busy) throw err(409, busy);
    const { d, login } = target(ctx, real, id);
    const p = await q.point(point);
    const c = copyFor(ctx, real, p.id, d);
    // At home the restore login's rights are read again: reaching beyond the declared database refuses it (objects it
    // loads would run with its rights).
    if (login === 'restore') { const no = await restoreGrantsProblem(real, d); if (no) throw err(409, `Nothing was put back. ${no}`); }
    // The copy's own counts (what its INSERT lines hold), never counts taken apart from it.
    const then = c.meta.tables;
    // A table the copy holds that is a view now: loading would fail half way (DROP TABLE can't drop a view). Refused first.
    const nowInfo = await tableInfo(real, d, login, d.database!);
    const views = nowInfo.filter((t) => t.type === 'view' && t.name in then).map((t) => t.name);
    if (views.length) throw err(409, `Nothing was put back: ${views.join(', ')} ${views.length > 1 ? 'are views' : 'is a view'} now, where the copy has a table. Remove ${views.length > 1 ? 'them' : 'it'} first if the copy's table should come back.`);
    // ...and a view of the copy's that is a table now (DROP VIEW can't drop a table either).
    const tablesNow = nowInfo.filter((t) => t.type === 'table' && (c.meta.views ?? []).includes(t.name)).map((t) => t.name);
    if (tablesNow.length) throw err(409, `Nothing was put back: ${tablesNow.join(', ')} ${tablesNow.length > 1 ? 'are tables' : 'is a table'} now, where the copy has a view. Remove ${tablesNow.length > 1 ? 'them' : 'it'} first if the copy's view should come back.`);
    // 3. A copy of the database as it is now, first.
    const before = await q.take({ reason: 'before-restore', text: `Before putting back the database ${d.database} from the point of ${at(p.at)}` }, { force: true });
    if (!('id' in before)) throw err(409, `The database wasn't touched: CodeWorks couldn't first take a point (${before.skipped.replace(/^Skipped: /, '')}).`);
    const undo = copyOf(ctx, real, before.id, d.id);
    if (!undo || undo.meta.skipped || !undo.file || undo.meta.database !== d.database) {
      throw err(409, `The database wasn't touched: CodeWorks couldn't first copy it as it is now, so the put-back couldn't be undone. ${undo?.meta.skipped ?? ''}`.trim());
    }
    const undoNote = `The point "Before a restore" of ${at(before.at)} (${before.id}) holds the database as it was: put its database back to undo this.`;
    // 4. Into a scratch database first, with the scratch login (its only rights are on the scratch databases, checked
    // before use): both files, the database's name swapped for the scratch one's (statements split exactly as in the real
    // load: a copy with another DELIMITER or the client's \C command isn't proved). The counts must match. This proves the copy's bytes load and give its rows; it doesn't prove a copy changed
    // on purpose is harmless (one can ask which database it is in). The real database's guard is the loading login's own
    // rights (home: checked to reach this database only; clean: this server account's login, an accepted limit: only a
    // program running as this account could change a copy, and it could use that login anyway).
    await scratchLoginReady(real, d);
    // The copy, copied once (with its sha256) and kept only as open handles whose names are already gone: the scratch
    // proof and the real load both read those, and they are hashed again right before the real load.
    const own = await privateCopy(c.file, restorePoints(ctx).dir);
    try {
      return await provedThenLoaded(ctx, real, d, login, own, then, ticked, before, undoNote);
    } finally { closePrivateCopy(own); }
  });
}

/** Test only: runs between the scratch proof and the real load (to change files there). */
let betweenForTests: ((own: PrivateCopy) => void) | null = null;
export function setBetweenForTests(f: ((own: PrivateCopy) => void) | null): void { betweenForTests = f; }

async function provedThenLoaded(ctx: Ctx, real: string, d: Declaration, login: 'own' | 'restore', own: PrivateCopy, then: Record<string, number>,
  ticked: string[], before: { id: string; at: number }, undoNote: string): Promise<DbPutBack> {
    const scratch = newScratchName(real);
    await sqlAs(real, d, 'scratch', `CREATE DATABASE \`${scratch}\``, null);
    try {
      // Its rows and its triggers, procedures and events (the scratch login may reach this scratch database alone).
      await loadPrivate(real, d, 'scratch', own, scratch);
      const proof = await rowCounts(real, d, 'scratch', scratch);
      const wrong = Object.keys(then).filter((t) => then[t] >= 0 && proof[t] !== then[t]);
      if (wrong.length) throw err(409, `The database itself wasn't loaded: the copy didn't give the same rows in a scratch database (${wrong.slice(0, 5).join(', ')}${wrong.length > 5 ? ' ...' : ''}). (That scratch load ran with the scratch login, which can reach only the scratch databases.)`);
    } finally {
      await sqlAs(real, d, 'scratch', `DROP DATABASE IF EXISTS \`${scratch}\``, null).catch(() => undefined);
    }
    betweenForTests?.(own);
    // 5. Into the real database, from the private copy, once it hashes as it did. A load that fails half way leaves it
    // partly put back: say so, and where the undo is.
    await checkPrivateCopy(own);
    try { await loadPrivate(real, d, login, own, 'real'); } catch (e) {
      throw err(500, `The database ${d.database} was only partly put back: ${(e as Error).message} ${undoNote}`);
    }
    // The real database must now hold the copy's rows, table by table (as the scratch one did).
    const nowCounts = await rowCounts(real, d, login, d.database!);
    const off = Object.keys(then).filter((t) => then[t] >= 0 && nowCounts[t] !== then[t]);
    if (off.length) throw err(500, `The database ${d.database} was put back, but ${off.slice(0, 5).join(', ')}${off.length > 5 ? ' ...' : ''} ${off.length > 1 ? "don't" : "doesn't"} hold the copy's rows (a site writing meanwhile, or a trigger). ${undoNote}`);
    // 6. Tables new since the point, only those ticked (and only ones that are new: never one the copy holds).
    const dropped: string[] = [];
    for (const t of ticked) {
      if (t in then || !(t in nowCounts)) continue;
      await sqlAs(real, d, login, `DROP TABLE \`${d.database}\`.\`${t}\``, null);
      dropped.push(t);
    }
    if (dropped.length) for (const t of dropped) delete nowCounts[t];
    restorePoints(ctx).recount(real);
    return { database: d.database!, undoId: before.id, undoAt: before.at, tables: nowCounts, dropped };
}

