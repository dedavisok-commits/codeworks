import type { CwEvent } from '../../lib/types';

/** Pure helpers for the Activity feed: tool pairing, icons, filters, diffs. */

export interface FeedRow {
  /** The pre_tool_use event, or the event itself for non-tool kinds. */
  e: CwEvent;
  /** The matching post_tool_use / tool_failure event, the session guard's refusal (guard_refused) or auto mode's (permission_denied), when it has arrived. */
  post?: CwEvent;
}

type P = Record<string, unknown>;
export const payloadOf = (e: CwEvent): P => (e.payload && typeof e.payload === 'object' ? (e.payload as P) : {});
export const toolOf = (e: CwEvent): string => {
  const t = payloadOf(e).tool_name;
  return typeof t === 'string' ? t : '';
};
const useId = (e: CwEvent): string => {
  const t = payloadOf(e).tool_use_id;
  return typeof t === 'string' ? t : '';
};

/**
 * Fold each post_tool_use / tool_failure, and each refusal by the session guard (guard_refused) or by auto mode (permission_denied), into the pre_tool_use with
 * the same tool_use_id. Unmatched ones stay as their own rows.
 *
 * The guard and CodeWorks' reporting hook run side by side before a tool call, so the guard's refusal can arrive before
 * the pre_tool_use it refused: it is then held by its tool_use_id and folded in when that pre_tool_use comes.
 */
export function pairEvents(events: CwEvent[]): FeedRow[] {
  const rows: FeedRow[] = [];
  const pending = new Map<string, FeedRow>();
  /** Refusals that came before their pre_tool_use, by tool_use_id (each is also its own row until that comes). */
  const early = new Map<string, FeedRow>();
  const folded = new Set<FeedRow>();
  for (const e of events) {
    if (e.kind === 'pre_tool_use') {
      const row: FeedRow = { e };
      rows.push(row);
      const id = useId(e);
      const refusal = id ? early.get(id) : undefined;
      if (refusal) { row.post = refusal.e; folded.add(refusal); early.delete(id); } else if (id) pending.set(id, row);
    } else if (e.kind === 'post_tool_use' || e.kind === 'tool_failure' || e.kind === 'guard_refused' || e.kind === 'permission_denied') {
      const id = useId(e);
      const row = id ? pending.get(id) : undefined;
      if (row && !row.post) { row.post = e; pending.delete(id); } else {
        const own: FeedRow = { e };
        rows.push(own);
        if (e.kind === 'guard_refused' && id && !early.has(id)) early.set(id, own);
      }
    } else rows.push({ e });
  }
  return folded.size ? rows.filter((r) => !folded.has(r)) : rows;
}

export interface IconInfo { icon: string; label: string; tone: 'ok' | 'warn' | 'err' | 'info' | 'muted' }

export function iconFor(e: CwEvent): IconInfo {
  if (e.kind === 'guard_refused') return { icon: '⛔', label: 'Refused by the session guard', tone: 'err' };
  // Names the tool it refused, but is about the refusal, not the tool.
  if (e.kind === 'permission_denied') return { icon: '⛔', label: 'Auto mode refused', tone: 'err' };
  const tool = toolOf(e);
  if (tool) {
    if (tool.startsWith('mcp__')) return { icon: '⚙', label: 'MCP', tone: 'info' };
    switch (tool) {
      case 'Read': return { icon: '📄', label: 'Read', tone: 'muted' };
      case 'Edit': case 'MultiEdit': case 'NotebookEdit': return { icon: '✎', label: 'Edit', tone: 'warn' };
      case 'Write': return { icon: '✚', label: 'Write', tone: 'warn' };
      case 'Bash': return { icon: '$', label: 'Bash', tone: 'info' };
      case 'Grep': case 'Glob': return { icon: '⌕', label: tool, tone: 'muted' };
      case 'Agent': case 'Task': return { icon: '◈', label: 'Agent', tone: 'info' };
      case 'WebFetch': case 'WebSearch': return { icon: '🌐', label: 'Web', tone: 'info' };
      case 'TodoWrite': case 'TaskCreate': case 'TaskUpdate': return { icon: '☑', label: 'Tasks', tone: 'muted' };
      default: return { icon: '•', label: tool, tone: 'muted' };
    }
  }
  switch (e.kind) {
    case 'prompt': return { icon: '❯', label: 'Prompt', tone: 'ok' };
    case 'notification': case 'permission_request': return { icon: '🔔', label: e.kind === 'notification' ? 'Notice' : 'Permission', tone: 'warn' };
    case 'elicitation': return { icon: '❓', label: 'MCP question', tone: 'warn' };
    case 'instructions_loaded': return { icon: '📜', label: 'Rules loaded', tone: 'muted' };
    case 'config_change': return { icon: '⚙', label: 'Settings changed', tone: 'warn' };
    case 'file_changed': return { icon: '✎', label: 'Watched file', tone: 'muted' };
    case 'tool_failure': case 'stop_failure': case 'cw_error': return { icon: '✖', label: 'Error', tone: 'err' };
    case 'subagent_start': return { icon: '▶', label: 'Subagent start', tone: 'info' };
    case 'subagent_stop': return { icon: '■', label: 'Subagent stop', tone: 'info' };
    case 'pre_compact': case 'post_compact': return { icon: '⇲', label: 'Compact', tone: 'muted' };
    case 'stop': return { icon: '✓', label: 'Finished', tone: 'ok' };
    case 'session_start': case 'session_end': case 'cw_session_launch': case 'cw_helper_closed': return { icon: '◉', label: 'Session', tone: 'muted' };
    case 'cw_session_failed': return { icon: '✖', label: 'Crashed', tone: 'err' };
    case 'commit': return { icon: '⎇', label: 'Commit', tone: 'ok' };
    case 'note': return { icon: '✍', label: 'Note', tone: 'info' };
    case 'task_created': case 'task_completed': return { icon: '☑', label: 'Task', tone: 'muted' };
    default: return { icon: '·', label: e.kind, tone: 'muted' };
  }
}

export interface FeedFilter { session: string; agent: string; tool: string; text: string }
export const NO_FILTER: FeedFilter = { session: '', agent: '', tool: '', text: '' };

/** The tool name a row is filtered by: the tool, or the kind for non-tool events. */
export const toolKey = (e: CwEvent): string => toolOf(e) || e.kind;

export function filterRows(rows: FeedRow[], f: FeedFilter): FeedRow[] {
  const q = f.text.trim().toLowerCase();
  return rows.filter(({ e }) => {
    if (f.session && e.session_id !== f.session) return false;
    if (f.agent && e.agent !== f.agent) return false;
    if (f.tool && toolKey(e) !== f.tool) return false;
    if (q && !(`${e.summary} ${e.agent} ${e.project} ${toolKey(e)}`.toLowerCase().includes(q))) return false;
    return true;
  });
}

// ---- diff ----
export interface DiffLine { t: '+' | '-' | ' '; text: string }

/** Line diff (LCS). Falls back to remove-all/add-all for very large inputs. */
export function buildDiff(oldStr: string, newStr: string): DiffLine[] {
  const a = oldStr === '' ? [] : oldStr.split('\n');
  const b = newStr === '' ? [] : newStr.split('\n');
  // Trim common prefix/suffix so the LCS table stays small.
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length, eb = b.length;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  const am = a.slice(s, ea), bm = b.slice(s, eb);
  const out: DiffLine[] = a.slice(0, s).map((text) => ({ t: ' ', text }));
  if (am.length * bm.length > 4_000_000) {
    out.push(...am.map((text): DiffLine => ({ t: '-', text })), ...bm.map((text): DiffLine => ({ t: '+', text })));
  } else {
    const n = am.length, m = bm.length;
    const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = am[i] === bm[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (am[i] === bm[j]) { out.push({ t: ' ', text: am[i] }); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ t: '-', text: am[i++] });
      else out.push({ t: '+', text: bm[j++] });
    }
    while (i < n) out.push({ t: '-', text: am[i++] });
    while (j < m) out.push({ t: '+', text: bm[j++] });
  }
  out.push(...a.slice(ea).map((text): DiffLine => ({ t: ' ', text })));
  return out;
}

/** Diffs for Edit / MultiEdit tool input; empty for anything else. */
export function editDiffs(tool: string, input: unknown): Array<{ file: string; lines: DiffLine[] }> {
  const i = (input && typeof input === 'object' ? input : {}) as P;
  const file = typeof i.file_path === 'string' ? i.file_path : '';
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  if (tool === 'Edit') return [{ file, lines: buildDiff(str(i.old_string), str(i.new_string)) }];
  if (tool === 'MultiEdit' && Array.isArray(i.edits)) {
    return (i.edits as P[]).map((x) => ({ file, lines: buildDiff(str(x.old_string), str(x.new_string)) }));
  }
  return [];
}

/** stdout / stderr from a Bash tool_response (which may also be a plain string). */
export function bashOutput(resp: unknown): { stdout: string; stderr: string } {
  if (typeof resp === 'string') return { stdout: resp, stderr: '' };
  const r = (resp && typeof resp === 'object' ? resp : {}) as P;
  return { stdout: typeof r.stdout === 'string' ? r.stdout : '', stderr: typeof r.stderr === 'string' ? r.stderr : '' };
}

export function durationMs(row: FeedRow): number | undefined {
  const d = row.post ? payloadOf(row.post).duration_ms : undefined;
  if (typeof d === 'number') return d;
  return row.post ? Math.max(0, row.post.ts - row.e.ts) : undefined;
}
