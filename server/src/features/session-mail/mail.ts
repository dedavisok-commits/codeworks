import type { Ctx } from '../../ctx.js';
import type { DB } from '../../lib/db.js';
import type { SessionView } from '../../lib/state.js';
import type { CwEvent } from '../../lib/events.js';
import { redactThenCut } from '../../lib/redactCut.js';
import { launchFolder } from '../../services/bridgeCaller.js';
import { boxOfView } from '../../services/remote/sessionBox.js';
import type { LaunchInfo } from '../../services/sessions.js';
import { waitingOnYou } from '../../services/waitingOnYou.js';

/**
 * Session mail: the record of the notes Claude sessions send each other with Claude Code's own cross-session
 * messaging (the SendMessage tool). Read from the sending session's own tool calls as CodeWorks already receives them
 * (post_tool_use and tool_failure events): one row per call whose `to` names another session CodeWorks runs (its name
 * as Claude Code knows it, `--name`). SendMessage also talks to a session's own subagents and teammates; a `to` that is
 * no CodeWorks session's name is one of those, and is not recorded.
 *
 * What is kept: who sent it, to which session, the first line of the message (masked whole-line first, then cut, by
 * lib/redactCut.ts), when, and whether the call went through or failed. Never the rest of the message. In CodeWorks'
 * own database, never a project folder; kept 30 days (the store's prune). Whether the receiving session took it, held it or refused it is not known here (that is shown
 * only on the receiving session's own screen).
 */

export const TABLE = 'f_session_mail__messages';
/** How long a row is kept. */
export const KEEP_MS = 30 * 24 * 3600_000;
/** The most of a first line kept, in characters. */
export const MAX_LINE = 200;
/** The most of a message read to find its first line. */
const MAX_READ = 4000;
/** The most rows listed for one session. */
export const MAX_LISTED = 50;

export interface MailRow {
  id: number;
  at: number;
  fromSession: string;
  fromName: string;
  fromProject: string;
  toSession: string;
  toName: string;
  toProject: string;
  line: string;
  status: 'sent' | 'failed';
}

export function migrate(db: DB): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tool_use_id TEXT NOT NULL UNIQUE,
    at INTEGER NOT NULL,
    from_session TEXT NOT NULL,
    from_name TEXT NOT NULL,
    from_project TEXT NOT NULL,
    from_path TEXT NOT NULL,
    to_session TEXT NOT NULL,
    to_name TEXT NOT NULL,
    to_project TEXT NOT NULL,
    to_path TEXT NOT NULL,
    line TEXT NOT NULL,
    status TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS ${TABLE}_from ON ${TABLE} (from_session, at)`);
  db.exec(`CREATE INDEX IF NOT EXISTS ${TABLE}_to ON ${TABLE} (to_session, at)`);
}

const obj = (x: unknown): Record<string, unknown> => (x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : {});

/** The name Claude Code knows a session by (`--name`): its `to` with any " [ref]" after it taken off. */
export function targetName(to: unknown): string {
  if (typeof to !== 'string') return '';
  return to.slice(0, 300).replace(/\s*\[[0-9a-z]{1,16}\]\s*$/i, '').trim();
}

/** The first non-empty line of a message, masked and then cut to MAX_LINE. */
export function firstLine(message: unknown): string {
  if (typeof message !== 'string') return '';
  const line = message.slice(0, MAX_READ).split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  return line ? redactThenCut(line, MAX_LINE, { lineCut: 'ellipsis' }).text : '';
}

/** A session's project and folder, for the record. */
function placeOf(ctx: Ctx, v: SessionView): { project: string; path: string } {
  const p = waitingOnYou(ctx).projectOf(v);
  return p ? { project: p.name, path: p.path } : { project: v.project || '', path: launchFolder(v) ?? v.cwd ?? '' };
}

/** The CodeWorks session a `to` names, other than the sender: one running session with that exact name, or none. */
export function recipientOf(ctx: Ctx, from: SessionView, to: string): SessionView | null {
  if (!to || to === 'main') return null;
  const live = ctx.sessions.list().filter((v) => v.id !== from.id && v.status !== 'done' && !!v.tmux && !boxOfView(v));
  // The name it was started with (--name, LaunchInfo.display) first; then the name CodeWorks shows.
  const byDisplay = live.filter((v) => (v as SessionView & { launch?: LaunchInfo }).launch?.display === to);
  const hits = byDisplay.length ? byDisplay : live.filter((v) => v.name === to);
  return hits.length === 1 ? hits[0] : null;
}

/** Records one SendMessage call to another session, from its event. Returns whether a row was added. Never throws. */
export function recordEvent(ctx: Ctx, e: CwEvent): boolean {
  try {
    if (e.kind !== 'post_tool_use' && e.kind !== 'tool_failure') return false;
    if (e.host) return false;
    const p = obj(e.payload);
    if (p.tool_name !== 'SendMessage') return false;
    const input = obj(p.tool_input);
    const toolUseId = typeof p.tool_use_id === 'string' && p.tool_use_id ? p.tool_use_id.slice(0, 120) : `${e.session_id}:${e.ts}`;
    const from = ctx.sessions.get(e.session_id);
    if (!from) return false;
    const to = recipientOf(ctx, from, targetName(input.to));
    if (!to) return false;
    const a = placeOf(ctx, from);
    const b = placeOf(ctx, to);
    const nameOf = (v: SessionView) => ((v as SessionView & { launch?: LaunchInfo }).launch?.display || v.name || '').slice(0, 120);
    const line = firstLine(typeof input.message === 'string' ? input.message : '');
    const r = ctx.db.prepare(`INSERT OR IGNORE INTO ${TABLE} (tool_use_id, at, from_session, from_name, from_project, from_path, to_session, to_name, to_project, to_path, line, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      toolUseId, e.ts, from.id, nameOf(from), a.project.slice(0, 255), a.path.slice(0, 4096),
      to.id, nameOf(to), b.project.slice(0, 255), b.path.slice(0, 4096),
      line, e.kind === 'tool_failure' ? 'failed' : 'sent');
    return r.changes > 0;
  } catch { return false; }
}

type Raw = { id: number; at: number; from_session: string; from_name: string; from_project: string; to_session: string; to_name: string; to_project: string; line: string; status: string };
const toRow = (r: Raw): MailRow => ({
  id: r.id, at: r.at, fromSession: r.from_session, fromName: r.from_name, fromProject: r.from_project,
  toSession: r.to_session, toName: r.to_name, toProject: r.to_project, line: r.line, status: r.status === 'failed' ? 'failed' : 'sent',
});

/** A session's mail, sent and received, newest first, at most MAX_LISTED, within the keeping time. */
export function mailOf(ctx: Ctx, sessionId: string, now = Date.now()): MailRow[] {
  const rows = ctx.db.prepare(`SELECT id, at, from_session, from_name, from_project, to_session, to_name, to_project, line, status FROM ${TABLE}
    WHERE (from_session = ? OR to_session = ?) AND at >= ? ORDER BY at DESC, id DESC LIMIT ?`).all(sessionId, sessionId, now - KEEP_MS, MAX_LISTED) as Raw[];
  return rows.map(toRow);
}

export function prune(ctx: Ctx, now: number): number {
  return ctx.db.prepare(`DELETE FROM ${TABLE} WHERE at < ?`).run(now - KEEP_MS).changes;
}

/** Every row from or to a project folder (its real path), for Delete project and the export. */
export function rowsOfProject(ctx: Ctx, projectPath: string): MailRow[] {
  const like = `${projectPath.replace(/[\\%_]/g, (c) => `\\${c}`)}/%`;
  return (ctx.db.prepare(`SELECT id, at, from_session, from_name, from_project, to_session, to_name, to_project, line, status FROM ${TABLE}
    WHERE from_path = ? OR to_path = ? OR from_path LIKE ? ESCAPE '\\' OR to_path LIKE ? ESCAPE '\\' ORDER BY at`).all(projectPath, projectPath, like, like) as Raw[]).map(toRow);
}

export function eraseProject(ctx: Ctx, projectPath: string): void {
  const like = `${projectPath.replace(/[\\%_]/g, (c) => `\\${c}`)}/%`;
  ctx.db.prepare(`DELETE FROM ${TABLE} WHERE from_path = ? OR to_path = ? OR from_path LIKE ? ESCAPE '\\' OR to_path LIKE ? ESCAPE '\\'`).run(projectPath, projectPath, like, like);
}
