import fs from 'node:fs';
import type { Ctx } from '../../ctx.js';
import type { CwEvent } from '../../lib/events.js';
import { profile } from '../../profile/index.js';
import { isAutomaticFolder } from '../../services/lastUsed.js';
import { scanRootsOf } from '../../services/projects.js';
import { projectFolderOf } from '../../services/sessions.js';
import { tokenUsage } from '../../services/tokenUsage.js';
import { eventDrafts } from './record.js';
import { settingsNow } from './settings.js';
import { append, projectRows, projectState, setRecording } from './store.js';

/**
 * The journal's recorder: a listener on CodeWorks' event bus, the way the Error inbox and the To-do window listen,
 * running while the feature is on. For each hook event of a session in a project that records, it adds that event's masked
 * lines (record.ts) to the project's journal (store.ts). It never slows or stops the event's own handling: everything is
 * caught, and the one lookup that waits (a turn's tokens) runs in the project's own queue, so lines still go in the order
 * their events came.
 *
 * Left out: events from sessions on other boxes; sessions in no project folder; sessions hidden from CodeWorks' lists;
 * automatic sessions nobody types in (the profile's automatic folders and session names, workflow helpers' worktrees);
 * projects that don't record.
 */

/** The event kinds that can add lines (record.ts eventDrafts); the rest are passed by at once. */
const KINDS = new Set(['session_start', 'session_end', 'prompt', 'stop', 'guard_refused', 'permission_request', 'tool_failure', 'post_tool_use', 'cw_learning_level']);

/** What the recorder looks up outside the database; tests change these. */
export const journalDeps = {
  /** The session's tokens so far, or null when they aren't known (no log found yet counts as not known, never as 0). */
  tokens: async (project: string, sessionId: string): Promise<number | null> => {
    const r = await tokenUsage.forProject(project, sessionId);
    return r.session && r.session.messages > 0 ? r.session.total : null;
  },
  tokensTimeoutMs: 3000,
  now: () => Date.now(),
};

/** Sessions whose project was looked up (by session id), at most this many kept. */
const PROJECTS_KEPT = 2000;

/**
 * The project folder a folder belongs to, as the journal keys it, or null: the recorder and the routes use this one rule,
 * so every project the recorder follows can be opened in the dialog and the other way round. A project folder inside the
 * project roots (an Android app folder counts), and a path the file routes would also accept.
 */
export function journalProject(ctx: Ctx, dir: string): string | null {
  const p = projectFolderOf(dir, scanRootsOf(ctx.settings.get()))?.path;
  if (!p) return null;
  try { if (ctx.sessions.resolveProjectDir(p) !== fs.realpathSync(p)) return null; } catch { return null; }
  return p;
}

export interface Recorder {
  onEvent(e: CwEvent): Promise<void>;
  /** The project folder an event belongs to, or null (not recorded). */
  projectOf(e: CwEvent): string | null;
  /** Every line written so far has gone in (tests). */
  idle(): Promise<void>;
}

export function makeRecorder(ctx: Ctx, isStopped: () => boolean = () => false): Recorder {
  const projects = new Map<string, string | null>();
  const queues = new Map<string, Promise<void>>();

  const projectOf = (e: CwEvent): string | null => {
    if (e.host || !e.session_id) return null;
    const v = ctx.sessions.get(e.session_id);
    if (v && (v.hidden || ctx.sessions.isHidden(v))) return null;
    const prefix = profile().automaticSessionPrefix;
    const name = ctx.sessions.nameOf(e.session_id) ?? v?.name ?? '';
    if (prefix && name.startsWith(prefix)) return null;
    let p = projects.get(e.session_id);
    if (p === undefined) {
      const payload = (e.payload && typeof e.payload === 'object' ? e.payload : {}) as { cwd?: unknown };
      // The folder the session started in wins over where its shell is now: a `cd` elsewhere doesn't move it to another project.
      const dir = v?.cwd || (typeof payload.cwd === 'string' ? payload.cwd : '');
      p = dir && !isAutomaticFolder(dir) ? journalProject(ctx, dir) : null;
      if (projects.size >= PROJECTS_KEPT) projects.clear();
      projects.set(e.session_id, p);
    }
    return p;
  };

  /** Does this project record now? A project with no row starts when "Record new projects" is on (with its notice). */
  const recording = (project: string, now: number): boolean => {
    const recordNew = settingsNow(ctx).recordNewProjects;
    const st = projectState(ctx.db, project, recordNew);
    if (st.state !== 'recording') return false;
    if (st.started === null) setRecording(ctx.db, project, true, now, false);
    return true;
  };

  const write = async (e: CwEvent, project: string): Promise<void> => {
    if (isStopped() || !recording(project, journalDeps.now())) return;
    let tokens: number | null = null;
    if (e.kind === 'stop') {
      let timer: NodeJS.Timeout | undefined;
      try {
        tokens = await Promise.race([
          journalDeps.tokens(project, e.session_id),
          new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), journalDeps.tokensTimeoutMs); }),
        ]);
      } catch { tokens = null; } finally { if (timer) clearTimeout(timer); }
      if (isStopped() || !recording(project, journalDeps.now())) return;
    }
    append(ctx.db, project, e.session_id, e.ts, eventDrafts(e, { tokens, helperSession: !!ctx.sessions.get(e.session_id)?.helper }));
  };

  const onEvent = (e: CwEvent): Promise<void> => {
    if (!KINDS.has(e.kind)) return Promise.resolve();
    const project = projectOf(e);
    if (!project) return Promise.resolve();
    // One queue per project: a turn's tokens are looked up before its line goes in, and later events wait their turn.
    const next = (queues.get(project) ?? Promise.resolve()).then(() => write(e, project));
    const kept = next.catch((err: Error) => { console.error(`CodeWorks work journal: a line wasn't kept: ${err.message}`); });
    queues.set(project, kept);
    void kept.then(() => { if (queues.get(project) === kept) queues.delete(project); });
    return next;
  };

  const idle = async () => { while (queues.size) await Promise.all([...queues.values()]); };
  return { onEvent, projectOf, idle };
}

/**
 * A note in every recording project's journal that recording stopped or started again: nothing is kept while the feature
 * is off or CodeWorks isn't running, and the packet should show that gap rather than hide it.
 */
function gapNotes(ctx: Ctx, starting: boolean): void {
  const now = journalDeps.now();
  for (const r of projectRows(ctx.db)) {
    if (r.state !== 'recording') continue;
    const last = ctx.db.prepare("SELECT ts FROM f_work_journal__entries WHERE project = ? AND (wanted_by IS NULL OR wanted_by = 'work-journal') ORDER BY id DESC LIMIT 1").get(r.project) as { ts: number } | undefined;
    if (!last) continue;
    append(ctx.db, r.project, '', now, [{ kind: 'note', detail: { gap: starting ? 'start' : 'stop' }, text: starting
      ? `Recording started again. Nothing was kept since ${new Date(last.ts).toISOString()} while the journal was off or CodeWorks wasn't running.`
      : 'Recording stopped: the Work journal was turned off or CodeWorks is shutting down. Nothing is kept until it runs again.' }]);
  }
}

/** The feature's service: listens while on; the function it returns stops listening. */
export function startJournal(ctx: Ctx): () => void {
  try { gapNotes(ctx, true); } catch (err) { console.error(`CodeWorks work journal: ${(err as Error).message}`); }
  let stopped = false;
  const r = makeRecorder(ctx, () => stopped);
  const listener = (e: CwEvent) => { if (!stopped) void r.onEvent(e).catch(() => undefined); };
  ctx.bus.on('event', listener);
  return () => {
    stopped = true;
    ctx.bus.off('event', listener);
    try { gapNotes(ctx, false); } catch (err) { console.error(`CodeWorks work journal: ${(err as Error).message}`); }
  };
}
