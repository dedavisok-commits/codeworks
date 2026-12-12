import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import type { FeatureHandle } from '../types.js';
import { JOURNAL_KINDS, KIND_LABELS, type JournalKind } from './record.js';
import { packet, packetName, type PacketFormat } from './packet.js';
import { journalProject } from './service.js';
import type { JournalSettings } from './settings.js';
import {
  STEPS_PER_MONTH, checkChain, entries, eraseLines, markNoticed, projectRows, setRecording, stats, summary, tokensBySession,
} from './store.js';

/**
 * The journal's routes (behind the login; the web side is the Work journal dialog on Home's project rows). Every route
 * that names a project takes the project folder's absolute path and answers only for a folder the recorder would follow
 * (service.ts journalProject: the same rule both ways). Nothing here lets a session write a line: lines come only from
 * the recorder, and from the owner's own switches here.
 *
 * GET    /api/work-journal?project            what the journal holds and whether it records
 * GET    /api/work-journal/projects           every project's recording state, and "Record new projects" (Home's buttons)
 * GET    /api/work-journal/packet?project&format=md|html|jsonl&kinds=a,b&from&to[&preview=1]
 *                                             the hand-in packet as a download; with preview=1, its start as JSON
 * GET    /api/work-journal/check?project      every fingerprint worked out again
 * PUT    /api/work-journal/recording          { project, on } start, pause or resume this project's journal
 * PUT    /api/work-journal/noticed            { project } the one-time "recording started" notice was seen
 * DELETE /api/work-journal?project            delete this project's lines (really deleted); its switch stays as it was
 *
 * The three that change the journal (recording, noticed, DELETE) are the owner's only (lib/personCheck.ts personRefusal,
 * the Done gate's check: the login and its CSRF token, Apache's device stamp on a connection Apache owns, or the Access
 * pass on a clean server, and not a Claude session's programs): a session could otherwise pause or erase its own record,
 * since the login and the token are readable by its programs. "Can't tell" is a 403 and nothing changes. Honest limit
 * (as for the Done gate): a session that can use sudo, or run code as www-data, can get past it.
 */

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/** Lines of the journal a preview reads (the packet's heading still counts all of them). */
export const PREVIEW_ENTRIES = 60;

function kindsOf(v: unknown): JournalKind[] {
  if (v === undefined || v === '') return [...JOURNAL_KINDS];
  if (typeof v !== 'string') throw bad(400, 'kinds must be a comma-separated list');
  const asked = v.split(',').map((s) => s.trim()).filter(Boolean);
  const unknown = asked.filter((k) => !(JOURNAL_KINDS as readonly string[]).includes(k));
  if (unknown.length) throw bad(400, `kinds can only name ${JOURNAL_KINDS.join(', ')}`);
  return JOURNAL_KINDS.filter((k) => asked.includes(k));
}

function timeOf(v: unknown, what: string): number | undefined {
  if (v === undefined || v === '') return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw bad(400, `${what} must be a time in milliseconds`);
  return Math.floor(n);
}

const formatOf = (v: unknown): PacketFormat => {
  if (v === undefined || v === '' || v === 'md') return 'md';
  if (v === 'html' || v === 'jsonl') return v;
  throw bad(400, 'format must be md, html or jsonl');
};

export default async function journalRoutes(app: FastifyInstance, ctx: Ctx, f: FeatureHandle<JournalSettings>): Promise<void> {
  const recordNew = () => f.settings().recordNewProjects;
  /** The project folder asked about, as the recorder keys it, or an error in plain words. */
  const projectOf = (v: unknown): string => {
    if (typeof v !== 'string' || !path.isAbsolute(v)) throw bad(400, 'project must be an absolute folder path');
    let real: string;
    try { real = fs.realpathSync(v); } catch { throw bad(400, 'That folder does not exist'); }
    const p = journalProject(ctx, real);
    if (!p || p !== real) throw bad(400, 'That folder is not a project folder the work journal can follow');
    return p;
  };
  /** The refusal (403) for a change that isn't the owner's own, from their browser; true when it was refused. */
  const notPerson = async (req: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
    const no = await personRefusal(ctx, req);
    if (no) { reply.code(403).send({ error: `Only you can change the work journal, from your browser. ${no}` }); return true; }
    return false;
  };
  const summaryOf = (project: string) => ({ name: path.basename(project), stepsPerMonth: STEPS_PER_MONTH, labels: KIND_LABELS, kinds: JOURNAL_KINDS, keepDays: f.settings().keepDays, ...summary(ctx.db, project, recordNew()) });

  app.get('/api/work-journal', async (req) => summaryOf(projectOf((req.query as { project?: unknown }).project)));

  app.get('/api/work-journal/projects', async () => ({
    recordNew: recordNew(),
    projects: Object.fromEntries(projectRows(ctx.db).map((r) => [r.project, { state: r.state, noticed: r.noticed }])),
  }));

  app.get('/api/work-journal/packet', async (req, reply) => {
    const q = req.query as Record<string, unknown>;
    const project = projectOf(q.project);
    const kinds = kindsOf(q.kinds);
    const from = timeOf(q.from, 'from');
    const to = timeOf(q.to, 'to');
    const format = formatOf(q.format);
    const preview = q.preview === '1';
    const now = Date.now();
    const filter = { kinds, from, to };
    const input = {
      project, kinds, from, to, now,
      stats: stats(ctx.db, project, filter),
      tokens: tokensBySession(ctx.db, project, filter),
      entries: entries(ctx.db, project, preview ? { ...filter, limit: PREVIEW_ENTRIES } : filter),
      // A preview reads only its first lines and never checks the fingerprints: that is done once, when the file is made.
      check: preview ? null : checkChain(ctx.db, project),
    };
    const made = packet(format, input);
    if (preview) return { text: made.text, shown: input.entries.length, total: input.stats.entries };
    return reply.header('content-type', made.type).header('content-disposition', `attachment; filename="${packetName(project, format, now)}"`)
      .header('cache-control', 'no-store').send(made.text);
  });

  app.get('/api/work-journal/check', async (req) => checkChain(ctx.db, projectOf((req.query as { project?: unknown }).project)));

  app.put('/api/work-journal/recording', async (req, reply) => {
    if (await notPerson(req, reply)) return reply;
    const b = (req.body ?? {}) as { project?: unknown; on?: unknown };
    const project = projectOf(b.project);
    if (typeof b.on !== 'boolean') throw bad(400, 'on must be true or false');
    setRecording(ctx.db, project, b.on, Date.now(), true);
    return summaryOf(project);
  });

  app.put('/api/work-journal/noticed', async (req, reply) => {
    if (await notPerson(req, reply)) return reply;
    const project = projectOf(((req.body ?? {}) as { project?: unknown }).project);
    markNoticed(ctx.db, project);
    return summaryOf(project);
  });

  app.delete('/api/work-journal', async (req, reply) => {
    if (await notPerson(req, reply)) return reply;
    const project = projectOf((req.query as { project?: unknown }).project);
    const r = await eraseLines(ctx.db, project);
    return { ...r, ...summaryOf(project) };
  });
}
