import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { holdsFor } from '../risk-approvals/holds.js';
import type { FeatureHandle } from '../types.js';
import { accept, acceptedCount, checkAll, forgetAccepted, type Finding, type PackageSettings } from './check.js';
import { runCommand } from '../../lib/commandRunner.js';
import { httpFetcher, type Fetcher } from './lookup.js';
import { addedInCommit } from './manifests.js';
import { MAX_PACKAGES, cleanRef, refText, type PackageRef } from './names.js';

/**
 * The New-package check's routes.
 *
 * Bridge routes (the loader adds the hook-key and running-session check): `check` before a command that adds packages (an
 * install the bridge read, or a commit, whose dependency lists CodeWorks reads itself): it looks each new package up and
 * answers 'go' (with the lines for Activity) or holds the command for the person's typed approval, through Risk-tiered
 * approvals' hold store (features/risk-approvals/holds.ts: the same card, the same checks of who answers and what was shown);
 * `wait`, held up to 25 s. Only the person's answer lets a held command run.
 *
 * Window routes, all person-only (lib/personCheck.ts): this feature's held commands (with the raw command, for the card),
 * the answer, and forgetting approved packages.
 */
let fetcher: Fetcher = httpFetcher;
/** One check's whole budget (git, every lookup, and placing the hold), under the bridge's own 30 s per call. */
export const DEADLINE_MS = 20_000;
let deadlineMs = DEADLINE_MS;
/** Tests shorten the budget. */
export function setDeadlineForTests(ms: number | null): void { deadlineMs = ms ?? DEADLINE_MS; }
/** Tests give canned registry replies (nothing in the tests reaches the network). */
export function setFetcherForTests(f: Fetcher | null): void { fetcher = f ?? httpFetcher; }

export async function packageRoutes(app: FastifyInstance, ctx: Ctx, f: FeatureHandle<PackageSettings>): Promise<void> {
  const b = (req: { body: unknown }) => (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const person = async (req: FastifyRequest) => {
    const why = await personRefusal(ctx, req);
    if (why) throw Object.assign(new Error(`Only you can do that, from your own browser: ${why}`), { statusCode: 403 });
  };
  const holds = () => holdsFor(ctx);

  app.post('/api/mod/package-check/check', async (req) => {
    const { sessionId, command, packages, commit, all, unreadable } = b(req);
    const sid = String(sessionId);
    // One deadline and one signal for the whole check: git, every lookup, and the hold. Past it, the command is refused.
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), deadlineMs);
    try { return await checkCommand(sid, command, packages, commit, all, unreadable, ac.signal); } finally { clearTimeout(timer); }
  });

  async function checkCommand(sid: string, command: unknown, packages: unknown, commit: unknown, all: unknown, unreadable: unknown, signal: AbortSignal) {
    const s = f.settings();
    const projectPath = holds().projectOf(sid)?.path ?? '';
    const lines: string[] = [];
    const asks: string[] = [];
    const refs: PackageRef[] = [];
    for (const p of Array.isArray(packages) ? packages.slice(0, MAX_PACKAGES + 1) : []) {
      const r = cleanRef(p);
      if (r) refs.push(r);
      else asks.push(`${String((p as { name?: unknown })?.name ?? '?').slice(0, 80)}: not a name its package registry could have, so it was not looked up.`);
    }
    if (unreadable === true) asks.push("CodeWorks couldn't read the whole command to find the packages it adds.");
    if (commit === true) {
      if (!projectPath) lines.push('The commit is in no project CodeWorks knows, so its dependency lists were not read.');
      else {
        const added = await addedInCommit(projectPath, all === true, runCommand, signal);
        if (added.ok) refs.push(...added.refs);
        else (s.whenUnchecked === 'ask' ? asks : lines).push(`The commit's dependency lists could not be read: ${added.why}.`);
      }
    }
    if (refs.length > MAX_PACKAGES) asks.push(`This adds more than ${MAX_PACKAGES} packages at once, more than one check looks up; the first ${MAX_PACKAGES} are listed.`);
    const findings: Finding[] = await checkAll(ctx, refs.slice(0, MAX_PACKAGES), s, projectPath, fetcher, Date.now(), signal);
    const asking = findings.filter((x) => x.asks);
    // Past the deadline the command is refused, whatever the could-not-check setting says: lookups the deadline cut off are
    // "could not check", and letting those go would let the slowness itself wave a package through.
    if (signal.aborted) return { action: 'deny', why: 'The New-package check ran out of time before it finished looking the packages up, so the command was refused. Try it again, with fewer packages at once.' };
    if (!asking.length && !asks.length) {
      if (findings.length || lines.length) event(ctx, sid, `Checked ${findings.length} new ${findings.length === 1 ? 'package' : 'packages'}: ${[...lines, ...findings.map((x) => x.line)].join(' ')}`);
      return { action: 'go', lines: [...lines, ...findings.map((x) => x.line)] };
    }
    const reasons = [...asks, ...asking.map((x) => x.line), ...lines, ...findings.filter((x) => !x.asks).map((x) => x.line)];
    const r = holds().place({
      sessionId: sid, command, classes: ['new-package'], waitMinutes: s.waitMinutes, feature: 'package-check', reasons,
      onAllowed: () => accept(ctx, projectPath, asking.flatMap((x) => x.approves)),
    });
    return r.action === 'deny' ? { action: 'deny', why: `${r.why} (New-package check: ${asking.map((x) => refText(x.ref)).join(', ') || 'see the reasons'}.)` } : r;
  }

  app.post('/api/mod/package-check/wait', async (req) => {
    const { sessionId, holdId, command } = b(req);
    return { ...(await holds().wait(sessionId, holdId, command, undefined, 'package-check')), holdId };
  });

  /** This feature's held commands, for the card: `?session=<id>`. Person-only: each carries the raw command. */
  app.get('/api/package-check', async (req) => {
    await person(req);
    const q = (req.query ?? {}) as Record<string, unknown>;
    const session = typeof q.session === 'string' && q.session ? q.session : undefined;
    return { holds: holds().list(session, 'package-check'), classes: [], waitMinutes: f.settings().waitMinutes, approved: acceptedCount(ctx) };
  });

  /** The person's answer: `{ id, answer: 'approve' | 'refuse', typed, hash }`. Approving also approves its packages for the project. */
  app.post('/api/package-check/answer', async (req, reply) => {
    await person(req);
    const { id, answer, typed, hash } = b(req);
    const r = holds().answer(id, answer, typed, hash, 'package-check');
    if (!r.ok) return reply.code(r.status).send({ error: r.error });
    return { hold: r.hold };
  });

  /** How many packages are approved, and forgetting them all (Settings). */
  app.get('/api/package-check/approved', async (req) => { await person(req); return { approved: acceptedCount(ctx) }; });
  app.post('/api/package-check/forget', async (req) => { await person(req); return { forgotten: forgetAccepted(ctx, null) }; });
}

function event(ctx: Ctx, sessionId: string, summary: string): void {
  try {
    const v = ctx.sessions.get(sessionId);
    ctx.sessions.ingest({ ts: Date.now(), session_id: sessionId, project: v?.project ?? '', agent: 'main', kind: 'cw_package', summary: summary.slice(0, 600), payload: {} });
  } catch { /* a record, not the gate */ }
}
