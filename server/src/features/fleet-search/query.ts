import type { Ctx } from '../../ctx.js';
import { boxOfSession } from '../../services/remote/boxOfSession.js';
import { maskLabel } from '../work-journal/record.js';
import { keepDays, ROWS, STEP_KINDS, TEXT, type StepKind } from './store.js';

/**
 * Searching Fleet search's index. The words are matched as one piece of text anywhere in a step's masked text (FTS5's
 * trigram tokenizer: three characters or more, any case). Newest first. Kind, project, session, time and hidden rows are
 * filtered inside the query, before its limit. Every result is checked again on the way out:
 *  - its event must still be in CodeWorks' event record (a step the record's prune took is never shown);
 *  - a hidden session or folder is left out and counted (`hidden`), unless the person asked to see hidden ones;
 *  - the label is masked again (work-journal maskLabel), and so is the session's name.
 */

export const MIN_CHARS = 3;
export const MAX_CHARS = 64;
export const MAX_RESULTS = 100;
/** The most matches read for one search, after its filters (newest first); a few more than shown, for the last checks. */
const READ_MAX = 300;
/** Hidden matches are counted up to this many. */
const HIDDEN_COUNT_MAX = 10_000;

export interface SearchInput {
  q: string;
  kind?: StepKind;
  project?: string;
  session?: string;
  days?: number;
  showHidden?: boolean;
}

export interface SearchHit {
  eventId: number;
  at: number;
  session: string;
  sessionName: string;
  project: string;
  folder: string;
  kind: StepKind;
  tool: string;
  label: string;
  failed: boolean;
  hidden?: true;
}

export interface SearchAnswer {
  hits: SearchHit[];
  /** Matches left out because their session or folder is hidden (0 when shown). */
  hidden: number;
  /** More matches than were shown: the card asks to narrow the search. */
  more: boolean;
  days: number;
}

/** The words as one FTS5 phrase: quotes doubled, so nothing in them is read as search syntax. */
export const phrase = (q: string) => `"${q.replace(/"/g, '""')}"`;

export function parseInput(raw: Record<string, unknown>): SearchInput {
  const q = typeof raw.q === 'string' ? raw.q.replace(/[\u0000-\u001f]/g, ' ').trim() : '';
  if (q.length < MIN_CHARS) throw Object.assign(new Error(`Type at least ${MIN_CHARS} characters to search.`), { statusCode: 400 });
  if (q.length > MAX_CHARS) throw Object.assign(new Error(`Search for at most ${MAX_CHARS} characters.`), { statusCode: 400 });
  const kind = typeof raw.kind === 'string' && raw.kind ? raw.kind : undefined;
  if (kind && !STEP_KINDS.includes(kind as StepKind)) throw Object.assign(new Error('kind must be command, file, search, web or other'), { statusCode: 400 });
  const most = keepDays();
  const asked = raw.days === undefined || raw.days === '' ? most : Number(raw.days);
  if (!Number.isInteger(asked) || asked < 1) throw Object.assign(new Error('days must be a whole number, 1 or more'), { statusCode: 400 });
  // A choice longer than the activity record's keeping time (the card's fixed 30/7/1) searches as far back as kept: nothing older exists.
  const days = Math.min(asked, most);
  const project = typeof raw.project === 'string' && raw.project ? raw.project : undefined;
  if (project && (project.length > 4096 || !project.startsWith('/'))) throw Object.assign(new Error('project must be a project folder'), { statusCode: 400 });
  const session = typeof raw.session === 'string' && raw.session ? raw.session : undefined;
  if (session && !/^[\w-]{1,128}$/.test(session)) throw Object.assign(new Error('session must be a session id'), { statusCode: 400 });
  return { q, ...(kind ? { kind: kind as StepKind } : {}), ...(project ? { project } : {}), ...(session ? { session } : {}), days, showHidden: raw.showHidden === '1' || raw.showHidden === true };
}

export function search(ctx: Ctx, input: SearchInput, now = Date.now()): SearchAnswer {
  const days = input.days ?? keepDays();
  // Every filter is inside the windowed query, before its LIMIT: a filtered search reads only the steps it can show.
  const where = [`${TEXT} MATCH ?`, 'r.ts >= ?', 'EXISTS (SELECT 1 FROM events e WHERE e.id = r.event_id)'];
  const args: unknown[] = [phrase(input.q), now - days * 86_400_000];
  if (input.kind) { where.push('r.kind = ?'); args.push(input.kind); }
  if (input.project) { where.push('r.project = ?'); args.push(input.project); }
  if (input.session) { where.push('r.session_id = ?'); args.push(input.session); }
  // Hidden sessions and folders (Sessions' own lists; the index holds no other box's steps, so a hidden folder always covers).
  const hiddenIds = JSON.stringify(ctx.sessions.hiddenSessionIds());
  const hiddenDirs = JSON.stringify(ctx.sessions.hiddenFolders().map((h) => ({ p: h.path, b: h.below ? 1 : 0 })));
  const isHiddenSql = `(r.session_id IN (SELECT value FROM json_each(?)) OR EXISTS (SELECT 1 FROM json_each(?) h WHERE r.folder = json_extract(h.value, '$.p')
    OR (json_extract(h.value, '$.b') = 1 AND substr(r.folder, 1, length(json_extract(h.value, '$.p')) + 1) = json_extract(h.value, '$.p') || '/')))`;
  const from = `FROM ${TEXT} JOIN ${ROWS} r ON r.event_id = ${TEXT}.rowid WHERE ${where.join(' AND ')}`;
  const shownWhere = input.showHidden ? '' : ` AND NOT ${isHiddenSql}`;
  const shownArgs = input.showHidden ? args : [...args, hiddenIds, hiddenDirs];
  const rows = ctx.db.prepare(`SELECT r.* ${from}${shownWhere} ORDER BY r.event_id DESC LIMIT ${READ_MAX}`)
    .all(...shownArgs) as Array<{ event_id: number; ts: number; session_id: string; project: string; folder: string; kind: StepKind; tool: string; label: string; failed: number }>;
  let hidden = input.showHidden ? 0
    : (ctx.db.prepare(`SELECT COUNT(*) AS n FROM (SELECT 1 ${from} AND ${isHiddenSql} LIMIT ${HIDDEN_COUNT_MAX})`).get(...args, hiddenIds, hiddenDirs) as { n: number }).n;
  const hits: SearchHit[] = [];
  let more = rows.length >= READ_MAX;
  for (const r of rows) {
    // Checked again the way Home checks a row (the SQL above is the fast path; this is the rule).
    const isHidden = ctx.sessions.isHiddenRow(r.session_id, r.folder, () => boxOfSession(ctx, r.session_id));
    if (isHidden && !input.showHidden) { hidden++; continue; }
    if (hits.length >= MAX_RESULTS) { more = true; break; }
    const label = maskLabel(r.label);
    const name = maskLabel(ctx.sessions.nameOf(r.session_id) ?? ctx.sessions.get(r.session_id)?.name ?? '', 80);
    hits.push({
      eventId: r.event_id, at: r.ts, session: r.session_id, sessionName: name,
      project: r.project, folder: r.folder, kind: r.kind, tool: r.tool,
      label, failed: r.failed === 1, ...(isHidden ? { hidden: true as const } : {}),
    });
  }
  return { hits, hidden, more, days };
}
