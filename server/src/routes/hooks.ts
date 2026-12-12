import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import { HOOK_TOKEN, RAW_HOOK_LOG } from '../config.js';
import { safeEqual } from '../lib/auth.js';
import { normalizeHook, projectOf, type HookPayload } from '../lib/normalize.js';
import { isLocalSocket } from '../app.js';
import type { Ctx } from '../ctx.js';
import { scanRootsOf } from '../services/projects.js';
import { hearing, type HeardFrom } from '../services/hearing.js';
import { restorePoints } from '../services/restorePoints.js';
import { FileChangeMerger, InstructionBatcher } from '../lib/hearEvents.js';
import { ownWriteWithin } from '../services/hookInstaller.js';

/** A ConfigChange this soon after CodeWorks wrote Claude Code's settings is taken as CodeWorks' own write. */
const OWN_WRITE_MS = 15_000;

/**
 * Why an ingest request is refused, or null when it is let in. 'not-local': it didn't come from a process on this box
 * (or Apache relayed it); 'no-key' / 'wrong-key': it came from this box without a key CodeWorks knows, or with another
 * one; 'not-yours': its key is good but the session it names isn't the caller's;
 * 'ended-key': a pane's key that died a moment ago, or the shared key for a session closed a moment ago (the last hook
 * of a Claude being closed or restarted). Only 'no-key',
 * 'wrong-key' and 'not-yours' are counted as refused calls (services/hearing.ts).
 */
export type IngestRefusal = 'not-local' | 'no-key' | 'wrong-key' | 'not-yours' | 'ended-key';

/** Who holds the key a call came with: one pane's own key (CodeWorks started that pane), or the shared hook key. */
export type KeyHolder = { pane: string } | { shared: true };

type IngestReq = { socket: { remoteAddress?: string }; headers: Record<string, unknown> };

/** The caller's key, checked against the panes' own keys and the shared key; a refusal when it is neither. */
export function keyHolder(req: IngestReq, keys?: { paneOf(key: string): string | null; justEnded?(key: string): boolean }): KeyHolder | IngestRefusal {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  if (!isLocalSocket(req as any)) return 'not-local';
  // Requests relayed by Apache also arrive from 127.0.0.1; they always carry X-Forwarded-For. Ingest is for local processes only.
  if (req.headers['x-forwarded-for'] !== undefined || req.headers['x-forwarded-host'] !== undefined) return 'not-local';
  const auth = String(req.headers.authorization ?? '');
  if (!auth.startsWith('Bearer ') || auth.length === 7) return 'no-key';
  const key = auth.slice(7);
  const pane = keys?.paneOf(key) ?? null;
  if (pane) return { pane };
  if (safeEqual(key, HOOK_TOKEN)) return { shared: true };
  return keys?.justEnded?.(key) ? 'ended-key' : 'wrong-key';
}

/** The sessions part the check needs (services/sessions.ts). */
export interface ClaimSessions {
  paneFor(id: string): { name: string; box: boolean } | undefined;
  /** True when the session `id` is one CodeWorks knows in another project than the conversation pane `pane` runs now. */
  otherProject?(pane: string, id: string): boolean;
  /** True when CodeWorks started the session `id` (on this box or a box), whether or not a pane runs it now. */
  startedHere?(id: string): boolean;
  /** True when the session `id` was closed from CodeWorks a moment ago (its last hooks are still on their way). */
  justClosed?(id: string): boolean;
  keys: { paneOf(key: string): string | null; justEnded?(key: string): boolean; isLegacy(pane: string): boolean };
}

/**
 * Whether the key holder may speak for the session it names (`claimed`: the session id from the body, '' when the call
 * names none). A pane's own key speaks for whatever conversation that pane runs, and for a conversation no pane runs
 * (one it just started with /clear or /resume, before CodeWorks has moved its pane over), never for one another pane
 * runs. The shared key speaks for sessions no CodeWorks pane runs (Claude started outside CodeWorks: a terminal, an assistant's
 * mail desk), and for a pane that ran before session keys came, during the compatibility period
 * (services/sessionKeys.ts isLegacy).
 */
export function claimRefusal(sessions: ClaimSessions, holder: KeyHolder, claimed: string): 'not-yours' | 'ended-key' | null {
  if (!claimed) return null;
  const pane = sessions.paneFor(claimed);
  // No pane runs it: a pane's new conversation (after /clear or /resume), one that ended, or Claude started outside
  // CodeWorks. A pane's key never speaks for a session CodeWorks knows in another project (it would file events there),
  // and the shared key, which every process of this user can read, never for any session CodeWorks started.
  if (!pane) {
    if ('pane' in holder) return sessions.otherProject?.(holder.pane, claimed) ? 'not-yours' : null;
    // The last hooks of a session from before session keys, closed a moment ago, come with the shared key: still refused,
    // but nothing is wrong, so they don't count as refused calls (they once raised a false alarm).
    if (sessions.startedHere?.(claimed)) return sessions.justClosed?.(claimed) ? 'ended-key' : 'not-yours';
    return null;
  }
  if ('pane' in holder) return holder.pane === pane.name ? null : 'not-yours';
  return !pane.box && sessions.keys.isLegacy(pane.name) ? null : 'not-yours';
}

/** The whole check: local, a key CodeWorks knows, and the session the call names is the caller's. */
export function ingestRefusal(req: IngestReq, sessions?: ClaimSessions, claimed = ''): IngestRefusal | null {
  const holder = keyHolder(req, sessions?.keys);
  if (typeof holder === 'string') return holder;
  return sessions ? claimRefusal(sessions, holder, claimed) : null;
}

/** Key check for ingest routes: local socket + a key CodeWorks knows (+ the claim, given the sessions). */
export function ingestAllowed(req: IngestReq, sessions?: ClaimSessions, claimed = ''): boolean {
  return ingestRefusal(req, sessions, claimed) === null;
}

/**
 * ingestAllowed, and a refused call (no key, a wrong key, or a session that isn't the caller's) is counted for "Can
 * CodeWorks hear Claude?" (services/hearing.ts). The session a refused call names is never tied to the refusal: without
 * the right key, its body is anyone's word, and tying it to a session let any program on this box make a healthy session
 * say "Restart this session". `claimed` is the session id the caller read from the body ('' for none).
 */
export function guardIngest(ctx: Ctx, req: IngestReq, from: HeardFrom, claimed = ''): boolean {
  return typeof checkIngest(ctx, req, from, claimed) !== 'string';
}

/** guardIngest, giving who holds the key when the call is let in (/api/hooks hands it on to Sessions.ingest), else why not. */
export function checkIngest(ctx: Ctx, req: IngestReq, from: HeardFrom, claimed = ''): KeyHolder | IngestRefusal {
  const holder = keyHolder(req, ctx.sessions.keys);
  const why = typeof holder === 'string' ? holder : claimRefusal(ctx.sessions, holder, claimed);
  if (why === 'no-key' || why === 'wrong-key' || why === 'not-yours') hearing(ctx).noteRefused(from);
  return why ?? (holder as KeyHolder);
}

export default async function hookRoutes(app: FastifyInstance, ctx: Ctx) {
  // Observe-only: always 2xx with an empty JSON body, never a decision. Bad auth is dropped silently (still 2xx) so a
  // misconfigured token can never change Claude Code's behaviour; it is counted in health instead.
  // One hook call in: stored as an event and folded into its session. A pane's key naming a conversation CodeWorks doesn't
  // know yet (its own after /clear or /resume) files it under the pane's own project, whatever folder the body names: a key
  // never files events into another project.
  const ingestBody = (body: HookPayload, holder: KeyHolder, sessionId: string, at = Date.now()) => {
    // A ConfigChange within seconds of CodeWorks' own write of Claude Code's settings is CodeWorks' own (Reinstall).
    const own = body.hook_event_name === 'ConfigChange' && ownWriteWithin(OWN_WRITE_MS);
    const roots = scanRootsOf(ctx.settings.get());
    // One edit of a project's CLAUDE.md reaches every session running in that folder: one row for the project, not one per session.
    if (body.hook_event_name === 'FileChanged' && !fileChanges.first(projectOf(typeof body.cwd === 'string' ? body.cwd : '', roots), String(body.file_path ?? ''), String(body.event ?? ''))) return;
    const ev = normalizeHook(body, roots, at, own);
    if ('pane' in holder && !ctx.sessions.get(sessionId)) { const own = ctx.sessions.projectOfPane(holder.pane); if (own !== undefined) ev.project = own; }
    ctx.sessions.ingest(ev, holder);
  };
  const fileChanges = new FileChangeMerger();
  const instructions = new InstructionBatcher<KeyHolder>((merged, holder, at) => {
    // The row is timed when the first file came, not when the short wait for the others ended.
    try { ingestBody(merged as HookPayload, holder, typeof merged.session_id === 'string' ? merged.session_id.slice(0, 64) : '', at); }
    catch (err) { ctx.health.lastError = { message: `hook ingest: ${(err as Error).message}`, at: Date.now() }; }
  });
  app.addHook('onClose', async () => { instructions.flushAll(); });
  app.post('/api/hooks', async (req, reply) => {
    reply.code(200).header('content-type', 'application/json');
    // The session the call is for, as the call says: used, once the key let the call in, to say which session's hooks
    // were heard. A refused call is counted without it (guardIngest).
    const sessionId = (() => { const b = req.body as { session_id?: unknown } | null; return b && typeof b === 'object' && typeof b.session_id === 'string' ? b.session_id.slice(0, 64) : ''; })();
    const holder = checkIngest(ctx, req, 'hooks', sessionId);
    if (typeof holder === 'string') {
      // The last hooks of a Claude being closed or restarted come with its key that just died: nothing wrong to report.
      if (holder !== 'ended-key') ctx.health.lastError = { message: 'Hook request rejected (not local, a bad key, or a session that is not the caller\'s)', at: Date.now() };
      return '{}';
    }
    try {
      const body = req.body as HookPayload;
      if (RAW_HOOK_LOG) fs.appendFileSync(RAW_HOOK_LOG, JSON.stringify(body) + '\n');
      if (body && typeof body === 'object' && body.hook_event_name) {
        ctx.health.hookEvents++;
        ctx.health.lastHookAt = Date.now();
        hearing(ctx).noteHeard('hooks', sessionId);
        // InstructionsLoaded comes once per rules file: merged into one row (lib/hearEvents.ts InstructionBatcher).
        if (body.hook_event_name === 'InstructionsLoaded') { instructions.add(body, holder); return '{}'; }
        ingestBody(body, holder, sessionId);
        // Restore points (services/restorePoints.ts): a prompt takes one before Claude acts on it. The answer waits for it
        // at most PROMPT_WAIT_MS (inside the hook's curl -m 1), so a slow disk never holds Claude up.
        // Only for a conversation the caller's own pane runs (or Claude started outside CodeWorks): a pane's key naming a new
        // conversation id must not snapshot a folder of its choosing.
        const own = 'pane' in holder ? ctx.sessions.paneFor(sessionId)?.name === holder.pane : true;
        if (body.hook_event_name === 'UserPromptSubmit' && own) await restorePoints(ctx).onPrompt(body);
      }
    } catch (err) {
      ctx.health.lastError = { message: `hook ingest: ${(err as Error).message}`, at: Date.now() };
    }
    return '{}';
  });
}
