import type { Ctx } from '../../ctx.js';
import type { CwEvent } from '../../lib/events.js';
import { redactThenCut } from '../../lib/redactCut.js';
import { profile } from '../../profile/index.js';
import { launchFolder } from '../../services/bridgeCaller.js';
import { isAutomaticFolder } from '../../services/lastUsed.js';
import { dropCutLine, stepLabel, stepTouchesSecret, stripQueries } from '../work-journal/record.js';
import { journalProject } from '../work-journal/service.js';
import type { Erased, IndexRow, StepKind } from './store.js';
import { normFolder } from '../../services/sessions.js';

/**
 * What one event adds to Fleet search's index, or null for nothing. Only a step Claude finished (post_tool_use) or
 * that failed (tool_failure) is indexed: the step's tool, its kind, and the fields of its input that say what it acted on
 * (the command, its description, the file, folder, pattern, address or search words). Never the tool's output, a file's new
 * text, a helper's instructions or the raw payload.
 *
 * Left out whole (dropped when indexed, so it is never in the index and never shown):
 *  - a step from another box (its folder names a folder there, which this server can't check against the project list), a
 *    session with no id, an automatic session nobody types in (lib/lastUsed.ts isAutomaticFolder, the
 *    profile's automatic-session prefix);
 *  - a session whose folder isn't inside a project CodeWorks knows (work-journal journalProject: a project folder in the
 *    project roots);
 *  - a step that names a file that can hold keys or passwords, or is too big to vouch for (work-journal stepTouchesSecret).
 * Everything kept is masked whole line by line (redactThenCut: addresses lose their query and login part, keys and secret
 * lines are masked, a line over 1000 characters is hidden whole), then cut on a line boundary to BODY_MAX.
 */

/** The most text one step adds to the index. */
export const BODY_MAX = 2000;
/** The most of one input field read before masking: whole lines, the rest left out (a key is never cut in half). */
const FIELD_MAX = 8000;
/** The input fields that say what a step acted on, in the order they are written. */
const FIELDS = ['command', 'description', 'file_path', 'notebook_path', 'path', 'pattern', 'glob', 'url', 'query', 'skill', 'subagent_type'] as const;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export function kindOf(tool: string): StepKind {
  if (tool === 'Bash' || tool === 'BashOutput' || tool === 'KillShell') return 'command';
  if (['Read', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'NotebookRead'].includes(tool)) return 'file';
  if (tool === 'Grep' || tool === 'Glob' || tool === 'WebSearch') return 'search';
  if (tool === 'WebFetch') return 'web';
  return 'other';
}

/** A field's text with only whole lines kept up to FIELD_MAX (the line past it goes whole), so no regex reads more than that. */
function wholeLines(text: string): string {
  const t = dropCutLine(text);
  if (t.length <= FIELD_MAX) return t;
  const i = t.lastIndexOf('\n', FIELD_MAX);
  return i > 0 ? t.slice(0, i) : '';
}

/** The masked text a step adds (its tool name, then each field it has), or '' when nothing is left. */
export function stepBody(tool: string, input: Record<string, unknown>): string {
  const lines = [tool];
  for (const k of FIELDS) {
    const v = str(input[k]);
    if (v.trim()) lines.push(wholeLines(v));
  }
  const r = redactThenCut(lines.join('\n'), BODY_MAX, { pre: stripQueries, lineCut: 'drop' });
  // Still looks secret after masking: the step is dropped, not indexed half masked.
  return r.stillSecret ? '' : r.text;
}

/**
 * The project and folder an event belongs to, or null (not indexed). Session blame's exclusions, except hidden sessions: they
 * are indexed and left out when searched (query.ts), so the person can still ask to see them.
 */
export function stepPlace(ctx: Ctx, e: CwEvent, projects?: Map<string, string | null>): { project: string; folder: string } | null {
  if (e.host || !e.session_id) return null;
  const v = ctx.sessions.get(e.session_id);
  const prefix = profile().automaticSessionPrefix;
  const name = ctx.sessions.nameOf(e.session_id) ?? v?.name ?? '';
  if (prefix && name.startsWith(prefix)) return null;
  const payload = (e.payload && typeof e.payload === 'object' ? e.payload : {}) as { cwd?: unknown };
  const ran = str(payload.cwd);
  const folder = (v ? launchFolder(v) || v.cwd : '') || ran;
  if (!folder || isAutomaticFolder(folder) || (ran && isAutomaticFolder(ran))) return null;
  // One indexing run looks each folder up once (journalProject reads the folder's real path and the project list).
  let project = projects?.get(folder);
  if (project === undefined) { project = journalProject(ctx, folder); projects?.set(folder, project); }
  return project ? { project, folder: normFolder(folder) || folder } : null;
}

/** What one indexing run knows already: each folder's project, and the projects erased (Delete project) up to which event. */
export interface RunCache { projects: Map<string, string | null>; erased: Erased }

/** The index row one event gives, or null. */
export function rowOf(ctx: Ctx, e: CwEvent, cache?: RunCache): (IndexRow & { body: string }) | null {
  if (e.kind !== 'post_tool_use' && e.kind !== 'tool_failure') return null;
  const p = (e.payload && typeof e.payload === 'object' ? e.payload : null) as Record<string, unknown> | null;
  if (!p || p.truncated === true) return null;
  const tool = str(p.tool_name);
  if (!tool || tool.length > 200) return null;
  const input = (p.tool_input && typeof p.tool_input === 'object' && !Array.isArray(p.tool_input) ? p.tool_input : {}) as Record<string, unknown>;
  const cwd = str(p.cwd);
  // The cheap checks first: where it ran (and whether that project was erased since), then the input's names.
  const place = stepPlace(ctx, e, cache?.projects);
  if (!place) return null;
  const erased = cache?.erased[place.project];
  if (erased && e.id <= erased.to) return null;
  if (stepTouchesSecret(input, cwd)) return null;
  const body = stepBody(tool, input);
  const label = stepLabel(tool, input, cwd);
  if (!body.trim()) return null;
  return { eventId: e.id, ts: e.ts, session: e.session_id, project: place.project, folder: place.folder, kind: kindOf(tool), tool, label, failed: e.kind === 'tool_failure', body };
}
