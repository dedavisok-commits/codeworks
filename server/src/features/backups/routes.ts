import crypto from 'node:crypto';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { nextRun, parseSchedule } from '../../lib/schedule.js';
import type { FeatureHandle } from '../types.js';
import { archiveOutcome, buildArchive } from './archive.js';
import { backupNow, busyNow, confirmKey, drill, setUp } from './backup.js';
import { includedProjects } from './included.js';
import { resticDeps } from './restic.js';
import { bucketKey, passwordName, readPrivate, readState, writeState, type BackupSettings } from './store.js';

/**
 * Backups' routes (behind the login; never cached). All are the person's only (lib/personCheck.ts personRefusal): they
 * read and copy every project, and hold the keys to the copies.
 *
 * GET  /api/backups              where things stand: set up, the last backup and drill, what is in a copy, late or not
 * POST /api/backups/setup        { keyId?, secret? }: make the recovery password (shown once) and start the repository
 * POST /api/backups/confirm      { last4 }: the person typed the password's last four characters back
 * POST /api/backups/run          one backup now
 * POST /api/backups/drill        the Restore drill now
 * POST /api/backups/accept-smaller  the last copy was held (under half the files): take it as the new normal, so the next
 *                                   backup clears the older copies again
 * POST /api/backups/export-ticket  { projects?: [path] }: a one-time ticket for the download (no projects: all of them)
 * GET  /api/backups/export?ticket   Take everything with me: one .tar.gz. A browser download can't carry the CSRF header,
 *                                   so the ticket stands for it: made by the person's own call, for this login only, good
 *                                   for 2 minutes and once; the download is still checked to be the person's (not a
 *                                   session's programs, through Apache or the door).
 */

/** A backup is late when the time after the last good one (or after the setup) has passed by more than this. */
export const LATE_GRACE_MS = 6 * 3600_000;

export function lateness(s: BackupSettings, st: ReturnType<typeof readState>, now = Date.now()): { late: boolean; due: number | null } {
  if (!st.confirmedAt || !s.repository) return { late: false, due: null };
  const sch = parseSchedule(s.schedule);
  const from = st.lastGood?.at ?? st.confirmedAt;
  const due = sch.ok ? nextRun(sch, new Date(from))?.getTime() ?? null : null;
  return { late: due !== null && now > due + LATE_GRACE_MS, due };
}

/** Download tickets: one use, this long. */
const TICKET_MS = 2 * 60_000;
const tickets = new Map<string, { login: string; at: number; only: string[] }>();

export default async function backupsRoutes(app: FastifyInstance, ctx: Ctx, f: FeatureHandle<BackupSettings>): Promise<void> {
  const person = async (req: Parameters<typeof personRefusal>[1]) => personRefusal(ctx, req);
  const refuse = (no: string) => ({ error: `Only you can do this, in your own browser. ${no}` });

  app.get('/api/backups', async (req, reply) => {
    const no = await person(req);
    if (no) return reply.code(403).send(refuse(no));
    reply.header('Cache-Control', 'no-store');
    const s = f.settings();
    const st = readState(ctx);
    // Every project a copy may take, each marked chosen or not (none chosen: all of them).
    const { included, left } = includedProjects(ctx, { projects: [] });
    const chosen = new Set(includedProjects(ctx, s).included.map((p) => p.path));
    return {
      restic: !!resticDeps.bin(),
      repository: s.repository,
      setUp: !!s.repository && st.setUpFor === s.repository && !!readPrivate(passwordName(s.repository)),
      confirmed: !!st.confirmedAt && st.setUpFor === s.repository,
      bucketKey: !!s.repository && !!bucketKey(s.repository),
      lastExport: st.lastExport ?? null,
      busy: busyNow(),
      held: !!st.held,
      lastBackup: st.lastBackup ?? null, lastGood: st.lastGood ?? null, lastDrill: st.lastDrill ?? null, lastGoodDrill: st.lastGoodDrill ?? null,
      ...lateness(s, st),
      projects: included.map((p) => ({ name: p.name, path: p.path, chosen: chosen.has(p.path) })),
      left: left.map((l) => ({ name: l.name, why: l.why })),
    };
  });

  app.post('/api/backups/setup', async (req, reply) => {
    const no = await person(req);
    if (no) return reply.code(403).send(refuse(no));
    reply.header('Cache-Control', 'no-store');
    const b = (req.body ?? {}) as { keyId?: unknown; secret?: unknown };
    return setUp(ctx, f.settings(), b);
  });

  app.post('/api/backups/confirm', async (req, reply) => {
    const no = await person(req);
    if (no) return reply.code(403).send(refuse(no));
    return confirmKey(ctx, f.settings().repository, (req.body as { last4?: unknown } | undefined)?.last4);
  });

  app.post('/api/backups/run', async (req, reply) => {
    const no = await person(req);
    if (no) return reply.code(403).send(refuse(no));
    return backupNow(ctx, f.settings());
  });

  app.post('/api/backups/accept-smaller', async (req, reply) => {
    const no = await person(req);
    if (no) return reply.code(403).send(refuse(no));
    const st = readState(ctx);
    if (!st.held) return { ok: true, held: false };
    // Accepted against the held copy's own count, never the newest try: a failed try has no file count, and a baseline of 0
    // would turn the shrink guard off. A held copy that left unreadable files out (restic exit 3) isn't lastGood, so its
    // count is kept with the hold; a hold recorded before that falls back to the last copy's count, then lastGood's.
    const files = st.heldFiles || st.lastBackup?.files || st.lastGood?.files;
    writeState(ctx, { ...st, held: false, ...(files ? { baselineFiles: files } : {}) });
    return { ok: true, held: false };
  });

  app.post('/api/backups/drill', async (req, reply) => {
    const no = await person(req);
    if (no) return reply.code(403).send(refuse(no));
    return drill(ctx, f.settings());
  });

  app.post('/api/backups/export-ticket', async (req, reply) => {
    const no = await person(req);
    if (no) return reply.code(403).send(refuse(no));
    const b = (req.body ?? {}) as { projects?: unknown };
    if (b.projects !== undefined && (!Array.isArray(b.projects) || b.projects.length > 500 || b.projects.some((p) => typeof p !== 'string' || !path.isAbsolute(p) || p.length > 4096))) {
      return reply.code(400).send({ error: 'projects must be a list of project folders' });
    }
    const only = (b.projects ?? []) as string[];
    const ticket = crypto.randomBytes(18).toString('base64url');
    const now = Date.now();
    for (const [k, v] of tickets) if (now - v.at > TICKET_MS) tickets.delete(k);
    tickets.set(ticket, { login: req.cwSession!.id, at: now, only });
    reply.header('Cache-Control', 'no-store');
    return { ticket };
  });

  // logLevel warn: the request's own log lines (its address, with the ticket) are not written.
  app.get('/api/backups/export', { logLevel: 'warn' }, async (req, reply) => {
    const ticket = String((req.query as { ticket?: unknown } | undefined)?.ticket ?? '');
    const tk = tickets.get(ticket);
    const sess = req.cwSession;
    // A refused download is kept for the card's Last archive too (the card says it will say why), in plain words with no
    // folder paths; only for a signed-in login, so a stray call with no login can't change what the card shows.
    const refused = (why: string) => { if (sess) writeState(ctx, { ...readState(ctx), lastExport: { at: Date.now(), ok: false, why } }); };
    if (!tk || !sess || tk.login !== sess.id || Date.now() - tk.at > TICKET_MS) {
      const why = 'That download link is used up or too old: press Take everything with me again.';
      refused(`The download was refused: ${why}`);
      return reply.code(403).send({ error: why });
    }
    tickets.delete(ticket);
    // The same proof as every other Backups route, the ticket standing for the CSRF header.
    const asCall = Object.create(req, { headers: { value: { ...req.headers, 'x-csrf-token': sess.csrf } } }) as typeof req;
    const no = await person(asCall);
    if (no) { refused(`The download was refused: only you can do this, in your own browser. ${no}`); return reply.code(403).send(refuse(no)); }
    const at = Date.now();
    let a: Awaited<ReturnType<typeof buildArchive>>;
    try { a = await buildArchive(ctx, tk.only); } catch (e) {
      // Before anything was sent: a plain reason (never the server's folder paths), kept for the card's Last archive.
      const code = (e as NodeJS.ErrnoException).code;
      const why = `The archive couldn't be made${code === 'ENOSPC' ? ': the server\'s disk is full' : code && /^E[A-Z]+$/.test(code) ? ` (${code})` : ''}. Nothing was downloaded.`;
      writeState(ctx, { ...readState(ctx), lastExport: { at, ok: false, why } });
      return reply.code(500).header('Cache-Control', 'no-store').send({ error: why });
    }
    // The browser may have gone while the archive's small files were made.
    if (req.raw.destroyed) { a.stop(); return reply; }
    req.raw.on('close', () => { if (!reply.raw.writableFinished) a.stop(); });
    void a.done.then((r) => {
      const out = archiveOutcome(at, r);
      if (out) writeState(ctx, { ...readState(ctx), lastExport: out });
    });
    reply.header('Content-Type', 'application/gzip')
      .header('Content-Disposition', `attachment; filename="${a.name}"`)
      .header('Cache-Control', 'no-store');
    return reply.send(a.stream);
  });
}
