import type { Ctx } from '../../ctx.js';
import type { CwEvent } from '../../lib/events.js';
import { ownCopyProjectFolder } from '../../lib/featureProject.js';
import { isTestFolder } from '../../lib/testRuns.js';
import { launchFolder } from '../../services/bridgeCaller.js';
import { scanRootsOf } from '../../services/projects.js';
import { boxOfView } from '../../services/remote/sessionBox.js';
import { projectFolderOf } from '../../services/sessions.js';
import { Tracker, type SessionInfo } from './tracker.js';
import { addSamples, keepFrom } from './store.js';

/**
 * Work health's background work. While the feature is on it listens to the event bus and folds each hook event into
 * samples (tracker.ts). When it starts it also reads the stored events (30 days at most, only those it has not read: where the
 * last start stopped) so the first view is not empty. A restore reports itself on the bus's `restore` topic (services/restorePoints.ts; a topic
 * only server code hears, never sent to a browser), which counts as one piece of rework; undoing a restore is a restore too. The place it had read up to is saved every 30 s (a restart loses
 * a moment at most).
 */

export const CURSOR_KEY = 'work-health:cursor';
export const FILL_DAYS = 30;
const SAVE_MS = 30_000;
/** Rows read at a time: small, so a chunk of long payloads is never much to hold (and ingest is held up for a moment at most). */
const CHUNK = 500;
/** Events that arrive during the fill wait their turn (most held). */
const MAX_HELD = 50_000;

/**
 * The stored events, only what the tracker looks at (json_extract, as services/catchUp.ts does): never a whole payload, a prompt's
 * text beyond its first 40 characters, or a file's content. A non-Bash tool result is left out: it is the next tool call's start
 * that keeps the working-time clock going, and the tests only come from Bash. (Working time in the fill can therefore differ a little
 * from what the live events give.) Each field is read only for the kinds that use it, so most rows are parsed for one or two.
 */
const FILL_SQL = `
  SELECT id, ts, session_id, project, agent, kind,
    CASE WHEN kind IN ('session_start', 'prompt') THEN json_extract(payload, '$.cwd') END AS cwd,
    CASE WHEN kind IN ('pre_tool_use', 'post_tool_use', 'tool_failure') THEN json_extract(payload, '$.tool_name') END AS tool_name,
    CASE WHEN kind = 'prompt' THEN substr(coalesce(json_extract(payload, '$.prompt'), ''), 1, 40) END AS prompt,
    CASE WHEN kind IN ('post_tool_use', 'tool_failure') AND json_extract(payload, '$.tool_name') = 'Bash' THEN substr(coalesce(json_extract(payload, '$.tool_input.command'), ''), 1, 2000) END AS command,
    CASE WHEN kind IN ('post_tool_use', 'tool_failure') AND json_extract(payload, '$.tool_name') = 'Bash' THEN json_extract(payload, '$.tool_input.run_in_background') END AS background,
    CASE WHEN kind = 'tool_failure' THEN substr(coalesce(json_extract(payload, '$.error'), ''), 1, 4000) END AS error,
    CASE WHEN kind IN ('stop', 'stop_failure') THEN json_extract(payload, '$.background_tasks') END AS bg,
    CASE WHEN kind = 'session_start' THEN json_extract(payload, '$.source') END AS source,
    CASE WHEN kind IN ('subagent_start', 'subagent_stop') THEN json_extract(payload, '$.agent_id') END AS agent_id,
    CASE WHEN kind = 'notification' THEN json_extract(payload, '$.notification_type') END AS notification_type,
    CASE WHEN kind = 'notification' THEN substr(coalesce(json_extract(payload, '$.message'), ''), 1, 300) END AS message
  FROM events
  WHERE id > ? AND ts >= ? AND host IS NULL AND json_valid(payload)
    AND (kind <> 'post_tool_use' OR json_extract(payload, '$.tool_name') = 'Bash')
  ORDER BY id LIMIT ?`;

interface FillRow {
  id: number; ts: number; session_id: string; project: string; agent: string; kind: string;
  cwd: string | null; tool_name: string | null; prompt: string | null; command: string | null; background: number | null; error: string | null;
  bg: string | null; source: string | null; agent_id: string | null; notification_type: string | null; message: string | null;
}

/** A stored row as the event the tracker reads: a payload with only the fields it looks at. */
function eventOf(r: FillRow): CwEvent {
  const payload: Record<string, unknown> = {};
  if (r.cwd) payload.cwd = r.cwd;
  if (r.tool_name) payload.tool_name = r.tool_name;
  if (r.prompt !== null) payload.prompt = r.prompt;
  if (r.command !== null) payload.tool_input = { command: r.command, ...(r.background ? { run_in_background: true } : {}) };
  if (r.error !== null) payload.error = r.error;
  if (r.bg) { try { payload.background_tasks = JSON.parse(r.bg); } catch { /* none */ } }
  if (r.source) payload.source = r.source;
  if (r.agent_id) payload.agent_id = r.agent_id;
  if (r.notification_type) payload.notification_type = r.notification_type;
  if (r.message) payload.message = r.message;
  return { id: r.id, ts: r.ts, session_id: r.session_id, project: r.project, agent: r.agent, kind: r.kind, summary: '', payload };
}

const readyOf = new WeakMap<Ctx, Promise<void>>();
/** Resolves when this CodeWorks' Work health has read the stored events (for tests and for anything that must wait for the fill). */
export function workHealthReady(ctx: Ctx): Promise<void> { return readyOf.get(ctx) ?? Promise.resolve(); }

export interface WorkHealth { stop(): void; /** Resolves when the stored events have been read. */ ready: Promise<void> }

export function startWorkHealth(ctx: Ctx): WorkHealth {
  const infos = new Map<string, { info: SessionInfo }>();
  const infoOf = (e: CwEvent): SessionInfo => {
    const view = ctx.sessions.get(e.session_id);
    // A session CodeWorks knows is looked at again at each prompt and stop (a helper or an interview is marked after it starts); one
    // known only from its stored events (the fill) is worked out once.
    const cached = infos.get(e.session_id);
    if (cached && !view) return cached.info;
    let info: SessionInfo;
    if (view) {
      const launch = launchFolder(view);
      // A session working in an own copy of a project (outside every project) counts for its project.
      const folder = (launch ? projectFolderOf(launch, scanRootsOf(ctx.settings.get())) : null) ?? (boxOfView(view) ? null : ownCopyProjectFolder(ctx, launch));
      info = { project: folder?.path ?? null, skip: !!boxOfView(view) || !!view.test || !!view.helper || !!view.interview || isTestFolder(launch) || !folder };
    } else {
      const cwd = typeof (e.payload as { cwd?: unknown } | null)?.cwd === 'string' ? (e.payload as { cwd: string }).cwd : '';
      const folder = cwd ? projectFolderOf(cwd, scanRootsOf(ctx.settings.get())) ?? ownCopyProjectFolder(ctx, cwd) : null;
      info = { project: folder?.path ?? null, skip: !folder || isTestFolder(cwd) };
    }
    if (!view) infos.set(e.session_id, { info });
    return info;
  };
  const tracker = new Tracker(infoOf);
  let lastId = ctx.kv.get<number>(CURSOR_KEY, 0);
  let saved = lastId;
  let filled = false;
  let stopped = false;
  const held: CwEvent[] = [];

  const feed = (e: CwEvent) => {
    if (e.kind === 'session_end') infos.delete(e.session_id); // a session that ended is not remembered
    try { addSamples(ctx, tracker.note(e)); } catch { /* never disturb ingest */ }
    if (e.id > lastId) lastId = e.id;
  };
  const onEvent = (e: CwEvent) => { if (filled) feed(e); else if (held.length < MAX_HELD) held.push(e); };
  const onRestore = (m: { folder?: unknown }) => {
    if (typeof m?.folder !== 'string') return;
    try {
      const folder = projectFolderOf(m.folder, scanRootsOf(ctx.settings.get()));
      if (folder && !isTestFolder(folder.path)) { const at = Date.now(); addSamples(ctx, [{ project: folder.path, sample: { kind: 'restore', at, value: 1, ref: `restored:${at}` } }]); }
    } catch { /* never disturb a restore */ }
  };
  const save = () => { if (lastId !== saved) { saved = lastId; ctx.kv.set(CURSOR_KEY, lastId); } };

  ctx.bus.on('event', onEvent);
  ctx.bus.on('restore', onRestore);
  const timer = setInterval(save, SAVE_MS);
  timer.unref?.();

  let after = lastId;
  const ready = (async () => {
    // Not in this tick: the call that turned the feature on (a PUT, or the start of CodeWorks) goes on first.
    await new Promise<void>((res) => setImmediate(res));
    // Read the stored events the first time, and again from where the last start stopped, never older than FILL_DAYS.
    const since = Math.max(keepFrom(Date.now()), Date.now() - FILL_DAYS * 86_400_000);
    const q = ctx.db.prepare(FILL_SQL);
    for (;;) {
      if (stopped) return;
      const rows = q.all(after, since, CHUNK) as FillRow[];
      if (!rows.length) break;
      for (const r of rows) { feed(eventOf(r)); after = r.id; }
      await new Promise<void>((res) => setImmediate(res)); // a pause between chunks: ingest and the web are not held up
    }
  })().catch(() => undefined).finally(() => {
    // Turned off (or stopped) before the fill ended: the held events are dropped and the cursor stays where the fill stopped (stop()
    // saved it), so the stored events it had not read yet are read when it starts again. Feeding the held ones would move the
    // cursor past them for good.
    if (stopped) { held.length = 0; return; }
    // The events that came meanwhile, in order, skipping any the fill already read; also when the fill failed part way.
    for (const e of held.splice(0)) if (e.id > after) feed(e);
    filled = true;
    save();
  });

  readyOf.set(ctx, ready);
  return {
    ready,
    stop() { stopped = true; ctx.bus.off('event', onEvent); ctx.bus.off('restore', onRestore); clearInterval(timer); save(); },
  };
}
