import type { Ctx } from '../../ctx.js';
import type { SessionView } from '../../lib/state.js';
import { readMaskedSession } from '../../lib/maskedSession.js';
import { momentFor } from '../../lib/moments.js';
import { launchFolder } from '../../services/bridgeCaller.js';
import { maskSecrets } from '../../services/control/box.js';
import { gitStr, topLevel } from '../../services/gitops.js';
import { scanRootsOf } from '../../services/projects.js';
import { restorePoints, type ListedPoint, type SamePrompt } from '../../services/restorePoints.js';
import { restoreKeepMs } from '../../lib/retention.js';
import { projectFolderOf } from '../../services/sessions.js';
import { redact } from '../../services/stepDetail.js';

/**
 * The Rewind rail (the files part): one list, newest first, of a session's own messages, the restore points
 * its prompts and ticked steps took, and the project's commits, so "back to before that message" is one pick instead of
 * reading two lists. Built on request from what exists (the session's log, services/restorePoints.ts, git); it keeps
 * nothing and asks Claude nothing.
 *
 * Matching a message to its point: a prompt's point is taken as the prompt is sent, with the prompt as its text
 * (spaces folded, maskSecrets, the first 300 characters: restorePoints.ts takeNow). Only a point of the same session taken
 * within MATCH_MS of the message (plus the point's own lateness) can be its point; the closest pairs go first, matching
 * text before text that can't be compared (an image, a changed form). A message without one has no point ("no copy was
 * taken"), and a neighbour's point is never used, even for a message with the same words. Commits and ticked-step points are placed under the message that was in force
 * (lib/moments.ts momentFor), the same answer Replay and Blame give.
 *
 * Everything sent to the browser is masked whole (redact, line by line) before it is folded and cut.
 */

/** A point taken this close to a message (either side) is that message's when the texts can't be compared. */
export const MATCH_MS = 3000;
/** Messages read from the session's log, newest kept. */
const MESSAGES = 2000;
/** Commits read from git. */
const COMMITS = 200;
const TEXT_MAX = 300;

export interface RailPoint { id: string; at: number; changed: number | null; lateMs?: number }
export interface RailMoment {
  kind: 'message' | 'commit' | 'step';
  at: number;
  /** A message: where it is counted from the newest of the owner's messages (1: the newest), as Claude Code's /rewind list can be read. */
  fromNewest?: number;
  /** Masked, one line, at most 300 characters. */
  text: string;
  /** A message: its number among the owner's messages in this session (from 1). A commit or step: the message in force then (0: before the first). */
  n: number;
  /** The copy of the files taken just before this message (or at this step), when there is one. */
  point?: RailPoint;
  /** A message whose copy was skipped: why (the store was full, too much changed). */
  skipped?: string;
  /** A commit's hash. */
  hash?: string;
}
export interface Rail {
  session: string;
  /** The project folder the rail's files are in (null: the session isn't in one CodeWorks can keep copies of). */
  folder: string | null;
  /** Restore points are on for the folder. */
  enabled: boolean;
  /** Why the folder can never have points. */
  refused?: string;
  /** Something to say above the rail (another box, no log). */
  note?: string;
  /** The session is working now: its files can't be put back until it stops. */
  working: boolean;
  /** Other sessions running in the same project folder (their names), which a rewind would also affect. */
  others: string[];
  /** How many of the owner's messages the session has (slash commands left out), or null when its log is longer than CodeWorks read. */
  messages: number | null;
  /** How long points are kept. */
  keepMs: number;
  moments: RailMoment[];
}

/** A line as the browser may see it: masked line by line first, then folded and cut. */
export function shown(text: string, max = TEXT_MAX): string {
  const one = redact(text).replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/** A slash command (/clear, /rewind…) or what Claude Code logs for one: not a message the rail or /rewind's list counts. */
export const isCommand = (text: string) => /^\s*\/[\w:.-]+(?:\s|$)/.test(text) || /<command-name>|<local-command-stdout>/.test(text);

/** A message's text as a prompt point keeps it (restorePoints.ts takeNow). */
export const pointTextOf = (text: string) => maskSecrets(text.replace(/\s+/g, ' ').trim()).slice(0, TEXT_MAX);

/** The project folder a session's files are in, as restore points key it, or null. */
export function railFolder(ctx: Ctx, v: SessionView): string | null {
  if (v.host) return null;
  const where = launchFolder(v) || v.cwd;
  if (!where) return null;
  return projectFolderOf(where, scanRootsOf(ctx.settings.get()))?.path ?? null;
}

/** Is a session working on its files now (a turn under way, or waiting on a question in the middle of one)? */
export const isWorking = (v: SessionView) => v.status === 'working' || v.status === 'needs_input';

/**
 * Pair each of the owner's messages with its prompt point. Only a point of the same session taken within MATCH_MS of the
 * message (plus however late the point says it started) can be its point. Of all such pairs, the closest in time go
 * first, those whose text matches before those whose text can't be compared; each message and each point is used once.
 * So a message never takes another message's point, even when both say the same thing ("continue" twice).
 * A skipped prompt (listed with its session) pairs the same way, so its message says why it has no copy. A message left
 * over that was sent while nothing had changed (`same`, paired the same way) takes the point that holds its files.
 */
export function matchPoints(messages: ReadonlyArray<{ ts: number; text: string }>, points: ReadonlyArray<ListedPoint>, session: string, same: ReadonlyArray<SamePrompt> = []): Map<number, ListedPoint> {
  const mine = points.filter((p) => p.reason === 'prompt' && p.sessionId === session);
  const pairs: Array<{ i: number; p: ListedPoint; d: number; same: boolean }> = [];
  messages.forEach((m, i) => {
    const t = pointTextOf(m.text);
    for (const p of mine) {
      const d = Math.abs(p.at - m.ts);
      if (d <= MATCH_MS + (p.lateMs ?? 0)) pairs.push({ i, p, d, same: !!t && p.text === t });
    }
  });
  pairs.sort((a, b) => Number(b.same) - Number(a.same) || a.d - b.d);
  const out = new Map<number, ListedPoint>();
  const used = new Set<string>();
  for (const x of pairs) {
    if (out.has(x.i) || used.has(x.p.id)) continue;
    out.set(x.i, x.p);
    used.add(x.p.id);
  }
  const kept = new Map(points.filter((p) => !p.skipped).map((p) => [p.id, p]));
  const links: Array<{ i: number; p: ListedPoint; d: number; same: boolean; k: number }> = [];
  messages.forEach((m, i) => {
    if (out.has(i)) return;
    const t = pointTextOf(m.text);
    same.forEach((x, k) => {
      const p = kept.get(x.point);
      const d = Math.abs(x.at - m.ts);
      if (p && x.sessionId === session && d <= MATCH_MS) links.push({ i, p, d, same: !!t && x.text === t, k });
    });
  });
  links.sort((a, b) => Number(b.same) - Number(a.same) || a.d - b.d);
  const usedLink = new Set<number>();
  for (const x of links) {
    if (out.has(x.i) || usedLink.has(x.k)) continue;
    // The earlier point's own lateness (taken a while after its own message) says nothing about this message.
    out.set(x.i, { ...x.p, lateMs: undefined });
    usedLink.add(x.k);
  }
  return out;
}

const railPoint = (p: ListedPoint): RailPoint => ({ id: p.id, at: p.at, changed: p.changed, ...(p.lateMs ? { lateMs: p.lateMs } : {}) });

/** The project's commits since `since` (ms), newest first. */
async function commitsSince(folder: string, since: number): Promise<Array<{ hash: string; ts: number; subject: string }>> {
  if (!(await topLevel(folder))) return [];
  let out: string;
  try { out = await gitStr(folder, ['log', `-n${COMMITS}`, `--since=@${Math.floor(since / 1000)}`, '--format=%H%x1f%ct%x1f%s%x1e']); } catch { return []; }
  return out.split('\x1e').map((r) => r.trim()).filter(Boolean).map((r) => {
    const [hash, ct, subject] = r.split('\x1f');
    return { hash, ts: Number(ct) * 1000, subject: subject ?? '' };
  }).filter((c) => /^[0-9a-f]{40}$/.test(c.hash) && Number.isFinite(c.ts));
}

/** The rail for one session CodeWorks knows. */
export async function buildRail(ctx: Ctx, v: SessionView): Promise<Rail> {
  const folder = railFolder(ctx, v);
  const rail: Rail = { session: v.id, folder, enabled: false, working: isWorking(v), others: [], messages: 0, keepMs: restoreKeepMs(), moments: [] };
  if (v.host) rail.note = 'This session runs on another computer: CodeWorks keeps no copies of its files here, so the rail shows its messages only.';
  else if (!folder) rail.note = "This session isn't in a project folder, so CodeWorks keeps no copies of its files.";

  // The owner's own messages, read unmasked only to compare with the points' text; what goes out is masked (shown).
  const s = await readMaskedSession(ctx, v.id, { limit: MESSAGES, maskText: false });
  const msgs = (s?.messages ?? []).filter((m) => m.role === 'user' && m.text.trim() && !isCommand(m.text));
  if (!s) rail.note = rail.note ?? "CodeWorks can't find this session's conversation log (Claude Code deletes old ones), so only commits show.";
  // The whole log was read when it holds no more messages than came back; else the oldest are missing and "N of M" can't be said.
  rail.messages = s && s.total <= s.messages.length ? msgs.length : null;

  let points: ListedPoint[] = [];
  let same: SamePrompt[] = [];
  if (folder) {
    const l = await restorePoints(ctx).list(folder);
    rail.enabled = l.enabled;
    if (l.refused) rail.refused = l.refused;
    points = l.points;
    same = l.same ?? [];
    rail.others = ctx.sessions.list()
      .filter((o) => o.id !== v.id && !o.host && o.status !== 'done' && o.status !== 'failed' && railFolder(ctx, o) === folder)
      .map((o) => o.name || o.id.slice(0, 8));
  }

  const byMsg = matchPoints(msgs, points, v.id, same);
  msgs.forEach((m, i) => {
    const p = byMsg.get(i);
    rail.moments.push({ kind: 'message', at: m.ts, text: shown(m.text), n: i + 1, fromNewest: msgs.length - i, ...(p?.skipped ? { skipped: shown(p.skipped, 600) } : p ? { point: railPoint(p) } : {}) });
  });
  const inForce = (at: number) => momentFor(msgs, at, { skewMs: MATCH_MS }) + 1;
  for (const p of points) {
    if (p.reason !== 'step' || p.sessionId !== v.id || p.skipped) continue;
    rail.moments.push({ kind: 'step', at: p.at, text: shown(p.text), n: inForce(p.at), point: railPoint(p) });
  }
  let gitDir: string | null = null;
  if (folder) { try { gitDir = ctx.sessions.resolveProjectDir(folder); } catch { gitDir = null; } }
  if (gitDir) {
    const since = msgs.length ? msgs[0].ts : v.startedAt;
    for (const c of await commitsSince(gitDir, since)) rail.moments.push({ kind: 'commit', at: c.ts, text: shown(c.subject), n: inForce(c.ts), hash: c.hash });
  }
  rail.moments.sort((a, b) => b.at - a.at);
  // Read last: the session may have started or finished a turn while the rail was being read.
  rail.working = isWorking(ctx.sessions.get(v.id) ?? v);
  return rail;
}
