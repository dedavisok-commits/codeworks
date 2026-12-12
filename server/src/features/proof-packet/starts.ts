import fs from 'node:fs';
import type { Ctx } from '../../ctx.js';
import type { CwEvent } from '../../lib/events.js';
import { safeGitFor } from '../../lib/safeGit.js';
import { replayFolder, sessionCwd } from '../replay/replay.js';
import { journalProject } from '../work-journal/service.js';

/**
 * Where "since the session began" starts: the commit HEAD was at when CodeWorks first saw the session start, noted
 * then in CodeWorks' own store (kv). Commit dates can be set back, so they are only the fallback for sessions from before.
 */

const KV = 'proof-packet:starts';
const KEPT = 1000;
/** How close to the session's start (as CodeWorks saw it) HEAD must be read to count as where it began. */
const START_WINDOW_MS = 60_000;
type Starts = Record<string, { head: string; at: number }>;

const read = (ctx: Ctx): Starts => {
  const v = ctx.kv.get<unknown>(KV, {});
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Starts : {};
};

export function startHeadOf(ctx: Ctx, session: string): string | undefined {
  const h = read(ctx)[session]?.head;
  return typeof h === 'string' && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(h) ? h : undefined;
}

/** A session started: note HEAD of its project's own repository, once (a resume or /clear keeps the first). */
export async function noteStart(ctx: Ctx, e: CwEvent, now = Date.now()): Promise<void> {
  if (e.kind !== 'session_start' || e.host || !e.session_id || read(ctx)[e.session_id]) return;
  // Only a session CodeWorks saw start just now: HEAD later on isn't where it began.
  const v = ctx.sessions.get(e.session_id);
  if (!v || Math.abs(now - v.startedAt) > START_WINDOW_MS) return;
  const folder = replayFolder(ctx, sessionCwd(ctx, e.session_id));
  if (!folder || journalProject(ctx, folder) !== folder) return;
  const git = await safeGitFor(folder);
  if (!git) return;
  const top = (await git(['rev-parse', '--show-toplevel'])).stdout.trim();
  const same = ((): boolean => { try { return !!top && fs.realpathSync(top) === fs.realpathSync(folder); } catch { return false; } })();
  if (!same) return;
  const head = (await git(['rev-parse', '--verify', '--quiet', 'HEAD'])).stdout.trim();
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(head)) return;
  const all = read(ctx);
  if (all[e.session_id]) return;
  all[e.session_id] = { head, at: now };
  const keys = Object.keys(all);
  if (keys.length > KEPT) for (const k of keys.sort((a, b) => all[a].at - all[b].at).slice(0, keys.length - KEPT)) delete all[k];
  ctx.kv.set(KV, all);
}

/** Listens for session starts while the feature is on; the function it returns stops it. */
export function startNoting(ctx: Ctx): () => void {
  const listener = (e: CwEvent) => { if (e.kind === 'session_start') void noteStart(ctx, e).catch(() => undefined); };
  ctx.bus.on('event', listener);
  return () => { ctx.bus.off('event', listener); };
}
