/**
 * Helper usage tracker (which model each helper ran on, and what it cost). Pure-ish functions behind scripts/helper-usage.ts: read
 * Claude Code's own transcripts (~/.claude/projects/<project-key>/<sessionId>.jsonl, and the helpers' under
 * <sessionId>/subagents/ and <sessionId>/subagents/workflows/<wf_runId>/) and add up what each helper and workflow run
 * used, per model.
 *
 * It counts raw tokens only. There is deliberately no price or "weighted" figure: a guessed price table would be a
 * guess dressed as a measure. The real cost of a run against the owner's limits is what the account meters show before
 * and after it, with nothing else running (the script's --meter).
 *
 * It reads metadata only (model, token counts, timestamps, ids, labels) and never keeps or prints message text.
 */
import fs from 'node:fs';
import path from 'node:path';

export interface Totals { replies: number; input: number; output: number; cacheRead: number; cacheWrite: number }

/** One API reply, counted once however many transcript lines it was written as. */
export interface Reply {
  id: string;
  model: string;
  /** Epoch ms the reply started (its earliest line); NaN when no line had a usable timestamp. */
  at: number;
  /** Epoch ms the reply finished streaming (its latest line); NaN when unknown. */
  end: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface HelperRow {
  /** The agent id (or 'main' for the session's own replies). */
  id: string;
  label: string;
  phase: string;
  /** Usage by short model name. */
  byModel: Record<string, Totals>;
  total: Totals;
  first: number | null;
  last: number | null;
  durationMs: number;
}

export interface Group {
  /** "Direct helpers" or "Workflow wf_…". */
  title: string;
  kind: 'direct' | 'workflow';
  runId?: string;
  helpers: HelperRow[];
  byModel: Record<string, Totals>;
  total: Totals;
  first: number | null;
  last: number | null;
  /** Wall-clock span of the whole group, first line of the earliest helper to the end of the last reply. */
  spanMs: number;
}

export interface Report {
  /** What was asked for, e.g. "workflow wf_abc" or "session 1234". */
  title: string;
  main?: HelperRow;
  groups: Group[];
  byModel: Record<string, Totals>;
  total: Totals;
  first: number | null;
  last: number | null;
  spanMs: number;
  /** Things that went wrong without stopping the run: unreadable files, malformed lines. */
  warnings: string[];
}

export const emptyTotals = (): Totals => ({ replies: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

export function addTotals(a: Totals, b: Totals): Totals {
  return { replies: a.replies + b.replies, input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite };
}

/** Every kind of token added together (a raw count, not a cost). */
export const allTokens = (t: Totals): number => t.input + t.output + t.cacheRead + t.cacheWrite;

/** claude-opus-5-5 -> opus-5.5; claude-haiku-4-5-20251001 -> haiku-4.5; claude-3-5-sonnet-20241022 -> sonnet-3.5. */
export function shortModel(model: string): string {
  const m = model.trim().replace(/\[[^\]]*\]$/, '').replace(/^claude-/, '').replace(/-\d{8}$/, '');
  const old = /^(\d+)(?:-(\d+))?-(opus|sonnet|haiku)$/.exec(m);
  if (old) return `${old[3]}-${old[2] ? `${old[1]}.${old[2]}` : old[1]}`;
  const cur = /^(opus|sonnet|haiku)-(\d+)(?:-(\d+))?(.*)$/.exec(m);
  if (cur) return `${cur[1]}-${cur[3] ? `${cur[2]}.${cur[3]}` : cur[2]}${cur[4]}`;
  return m || model;
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/**
 * The replies in one transcript's text. A reply written as several lines with the same message.id is counted once (the
 * line with the most output tokens, which is the finished one; it starts at the earliest of its lines and ends at the
 * latest). Lines that aren't JSON are counted in `malformed`; lines that aren't an assistant reply with usage are
 * skipped. `startedAt` is the time of the transcript's first timestamped line (for a helper, its prompt), NaN if none.
 */
export function parseTranscript(text: string): { replies: Reply[]; malformed: number; startedAt: number } {
  const byId = new Map<string, Reply>();
  let malformed = 0;
  let n = 0;
  let startedAt = NaN;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    n++;
    // Most lines (attachments, request blobs) have no usage: skip them before the cost of parsing.
    if (!line.includes('"usage"')) {
      if (Number.isNaN(startedAt)) {
        try { const t = (JSON.parse(line) as { timestamp?: unknown }).timestamp; if (typeof t === 'string') startedAt = Date.parse(t); } catch { /* not a record */ }
      }
      continue;
    }
    let o: unknown;
    try { o = JSON.parse(line); } catch { malformed++; continue; }
    if (!o || typeof o !== 'object') continue;
    const rec = o as { type?: unknown; timestamp?: unknown; uuid?: unknown; message?: unknown };
    if (rec.type !== 'assistant' || !rec.message || typeof rec.message !== 'object') continue;
    const msg = rec.message as { id?: unknown; model?: unknown; usage?: unknown };
    if (typeof msg.model !== 'string' || !msg.usage || typeof msg.usage !== 'object') continue;
    if (msg.model.startsWith('<')) continue; // "<synthetic>": a line Claude Code wrote itself, not a model reply
    const u = msg.usage as Record<string, unknown>;
    const id = typeof msg.id === 'string' && msg.id ? msg.id : `line-${n}`;
    const at = typeof rec.timestamp === 'string' ? Date.parse(rec.timestamp) : NaN;
    if (Number.isNaN(startedAt)) startedAt = at;
    const r: Reply = {
      id, model: shortModel(msg.model), at, end: at,
      input: num(u.input_tokens), output: num(u.output_tokens), cacheRead: num(u.cache_read_input_tokens), cacheWrite: num(u.cache_creation_input_tokens),
    };
    const was = byId.get(id);
    if (!was) { byId.set(id, r); continue; }
    // Same reply again: keep the most complete line, the earliest time it started and the latest time it was written.
    const keep = r.output >= was.output ? r : was;
    const ts = [was.at, r.at].filter((t) => !Number.isNaN(t));
    byId.set(id, { ...keep, at: ts.length ? Math.min(...ts) : NaN, end: ts.length ? Math.max(...ts) : NaN });
  }
  return { replies: [...byId.values()], malformed, startedAt };
}

/** Turn --since into epoch ms: an ISO time, or HH:MM (today, local time). Null when it is neither. */
export function parseSince(s: string, now = new Date()): number | null {
  const hm = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (hm) {
    const h = Number(hm[1]); const m = Number(hm[2]);
    if (h > 23 || m > 59) return null;
    const d = new Date(now); d.setHours(h, m, 0, 0);
    return d.getTime();
  }
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
}

/**
 * One helper's row from its replies (only those at or after `since`, when given). It runs from `startedAt` (when its
 * prompt arrived; used only if it is not before `since`, and never later than its first reply) to the end of its last
 * reply, so the wait for the first reply and the streaming of the last one both count.
 */
export function summarize(id: string, label: string, phase: string, replies: Reply[], since?: number | null, startedAt?: number | null): HelperRow {
  const byModel: Record<string, Totals> = {};
  let total = emptyTotals();
  let first: number | null = null;
  let last: number | null = null;
  for (const r of replies) {
    if (since != null && !(r.at >= since)) continue;
    const t = addTotals(byModel[r.model] ?? emptyTotals(), { replies: 1, input: r.input, output: r.output, cacheRead: r.cacheRead, cacheWrite: r.cacheWrite });
    byModel[r.model] = t;
    total = addTotals(total, { replies: 1, input: r.input, output: r.output, cacheRead: r.cacheRead, cacheWrite: r.cacheWrite });
    if (!Number.isNaN(r.at)) {
      if (first == null || r.at < first) first = r.at;
      const e = Number.isNaN(r.end) ? r.at : r.end;
      if (last == null || e > last) last = e;
    }
  }
  if (first != null && startedAt != null && Number.isFinite(startedAt) && startedAt < first && (since == null || startedAt >= since)) first = startedAt;
  return { id, label, phase, byModel, total, first, last, durationMs: first != null && last != null ? last - first : 0 };
}

function mergeByModel(rows: Array<Record<string, Totals>>): Record<string, Totals> {
  const out: Record<string, Totals> = {};
  for (const bm of rows) for (const [m, t] of Object.entries(bm)) out[m] = addTotals(out[m] ?? emptyTotals(), t);
  return out;
}

function span(rows: Array<{ first: number | null; last: number | null }>): { first: number | null; last: number | null; spanMs: number } {
  const f = rows.map((r) => r.first).filter((t): t is number => t != null);
  const l = rows.map((r) => r.last).filter((t): t is number => t != null);
  const first = f.length ? Math.min(...f) : null;
  const last = l.length ? Math.max(...l) : null;
  return { first, last, spanMs: first != null && last != null ? last - first : 0 };
}

/** A group (direct helpers or one workflow run) from its helper rows; helpers with no replies in range are left out. */
export function makeGroup(title: string, kind: Group['kind'], rows: HelperRow[], runId?: string): Group {
  const helpers = rows.filter((r) => r.total.replies > 0).sort((a, b) => (a.first ?? Infinity) - (b.first ?? Infinity));
  return {
    title, kind, runId, helpers, byModel: mergeByModel(helpers.map((h) => h.byModel)),
    total: helpers.reduce((t, h) => addTotals(t, h.total), emptyTotals()), ...span(helpers),
  };
}

export function makeReport(title: string, main: HelperRow | undefined, groups: Group[], warnings: string[]): Report {
  const mainRows = main && main.total.replies > 0 ? [main] : [];
  const rows = [...mainRows, ...groups.flatMap((g) => g.helpers)];
  return {
    title, main: mainRows[0], groups: groups.filter((g) => g.helpers.length > 0), warnings,
    byModel: mergeByModel(rows.map((r) => r.byModel)),
    total: rows.reduce((t, r) => addTotals(t, r.total), emptyTotals()), ...span(rows),
  };
}

// ---------- reading the log folders ----------

function readText(file: string, warnings: string[]): string | null {
  try { return fs.readFileSync(file, 'utf8'); } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') warnings.push(`could not read ${path.basename(file)}: ${(e as Error).message}`);
    return null;
  }
}

function readJson(file: string): Record<string, unknown> | null {
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown; return j && typeof j === 'object' ? (j as Record<string, unknown>) : null; } catch { return null; }
}

function listDir(dir: string): string[] {
  try { return fs.readdirSync(dir); } catch { return []; }
}

/** Replies in one transcript file, and when it started; a missing or unreadable file gives none (a warning for the unreadable). */
export function readTranscript(file: string, warnings: string[]): { replies: Reply[]; startedAt: number } {
  const text = readText(file, warnings);
  if (text == null) return { replies: [], startedAt: NaN };
  const { replies, malformed, startedAt } = parseTranscript(text);
  if (malformed) warnings.push(`${path.basename(file)}: ${malformed} unreadable line${malformed === 1 ? '' : 's'} skipped`);
  return { replies, startedAt };
}

/** The label and phase of each agent in a workflow folder's journal.jsonl (the first "started" line of each agent). */
export function readJournal(dir: string): Map<string, { label: string; phase: string }> {
  const out = new Map<string, { label: string; phase: string }>();
  let text: string;
  try { text = fs.readFileSync(path.join(dir, 'journal.jsonl'), 'utf8'); } catch { return out; }
  for (const line of text.split('\n')) {
    if (!line.includes('"started"')) continue;
    try {
      const o = JSON.parse(line) as { type?: unknown; agentId?: unknown; label?: unknown; phase?: unknown };
      if (o.type === 'started' && typeof o.agentId === 'string' && !out.has(o.agentId)) {
        out.set(o.agentId, { label: typeof o.label === 'string' ? o.label : '', phase: typeof o.phase === 'string' ? o.phase : '' });
      }
    } catch { /* a half-written line */ }
  }
  return out;
}

/** Rows for every agent-*.jsonl in a folder (the helpers of a session, or of one workflow run). */
export function readAgents(dir: string, since: number | null, warnings: string[], journal?: Map<string, { label: string; phase: string }>): HelperRow[] {
  const rows: HelperRow[] = [];
  for (const f of listDir(dir).sort()) {
    const m = /^agent-(.+)\.jsonl$/.exec(f);
    if (!m) continue;
    const id = m[1];
    const meta = readJson(path.join(dir, `agent-${id}.meta.json`));
    const j = journal?.get(id);
    const label = j?.label || (typeof meta?.description === 'string' ? meta.description : '') || (typeof meta?.agentType === 'string' ? meta.agentType : '') || id;
    const phase = j?.phase || (typeof meta?.workflowPhase === 'string' ? meta.workflowPhase : '');
    const t = readTranscript(path.join(dir, f), warnings);
    rows.push(summarize(id, label, phase, t.replies, since, t.startedAt));
  }
  return rows;
}

/** A workflow run's report from its folder (.../subagents/workflows/<wf_runId>). */
export function workflowReport(dir: string, since: number | null = null): Report {
  const warnings: string[] = [];
  const runId = path.basename(dir);
  if (!fs.existsSync(dir)) warnings.push(`no folder ${dir}`);
  const g = makeGroup(`Workflow ${runId}`, 'workflow', readAgents(dir, since, warnings, readJournal(dir)), runId);
  return makeReport(`workflow ${runId}`, undefined, [g], warnings);
}

/** A session's report: its own replies, its direct helpers, and each workflow run it started. */
export function sessionReport(projectDir: string, sessionId: string, since: number | null = null): Report {
  const warnings: string[] = [];
  const own = path.join(projectDir, `${sessionId}.jsonl`);
  if (!fs.existsSync(own)) warnings.push(`no transcript ${sessionId}.jsonl in ${projectDir}`);
  // The main session's first line is the owner's first message, not a wait for a reply: it runs from its first reply.
  const main = summarize('main', 'main session', '', readTranscript(own, warnings).replies, since);
  const sub = path.join(projectDir, sessionId, 'subagents');
  const groups: Group[] = [makeGroup('Direct helpers', 'direct', readAgents(sub, since, warnings))];
  const wfRoot = path.join(sub, 'workflows');
  for (const run of listDir(wfRoot).sort()) {
    const dir = path.join(wfRoot, run);
    try { if (!fs.statSync(dir).isDirectory()) continue; } catch { continue; }
    groups.push(makeGroup(`Workflow ${run}`, 'workflow', readAgents(dir, since, warnings, readJournal(dir)), run));
  }
  groups.sort((a, b) => (a.kind === b.kind ? (a.first ?? Infinity) - (b.first ?? Infinity) : a.kind === 'direct' ? -1 : 1));
  return makeReport(`session ${sessionId}`, main, groups, warnings);
}

/** Claude Code's project key for a folder: every character that isn't a letter or digit becomes a dash. */
export function projectKey(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-');
}

/** The newest session transcript (by modified time) in a project folder; null when there is none. */
export function newestSession(projectDir: string): string | null {
  let best: { id: string; at: number } | null = null;
  for (const f of listDir(projectDir)) {
    const m = /^(.+)\.jsonl$/.exec(f);
    if (!m) continue;
    try {
      const at = fs.statSync(path.join(projectDir, f)).mtimeMs;
      if (!best || at > best.at) best = { id: m[1], at };
    } catch { /* gone */ }
  }
  return best?.id ?? null;
}

/**
 * Find a workflow run's folder from what the owner typed: a folder path, or a run id (wf_…) looked for in this project
 * first, then in every project. Newest wins if several sessions hold the same id.
 */
export function findWorkflow(arg: string, projectsDir: string, preferKey?: string): string | null {
  if (arg.includes('/') || arg.includes(path.sep)) {
    const dir = path.resolve(arg);
    return fs.existsSync(dir) ? dir : null;
  }
  const keys = [...(preferKey ? [preferKey] : []), ...listDir(projectsDir).filter((k) => k !== preferKey)];
  for (const key of keys) {
    const found: Array<{ dir: string; at: number }> = [];
    for (const s of listDir(path.join(projectsDir, key))) {
      const dir = path.join(projectsDir, key, s, 'subagents', 'workflows', arg);
      try { const st = fs.statSync(dir); if (st.isDirectory()) found.push({ dir, at: st.mtimeMs }); } catch { /* not here */ }
    }
    if (found.length) return found.sort((a, b) => b.at - a.at)[0].dir;
  }
  return null;
}

// ---------- compare ----------

export interface CompareRow { metric: string; a: number | null; b: number | null; diffPct: number | null; kind: 'count' | 'time' }

/** (b - a) / a in percent; null when a is 0 or either is missing. */
export function diffPercent(a: number | null, b: number | null): number | null {
  if (a == null || b == null || a === 0) return null;
  return ((b - a) / a) * 100;
}

/** Side-by-side numbers of two reports: per model replies, output and all tokens, then the totals and the wall clock. */
export function compareReports(a: Report, b: Report): CompareRow[] {
  const rows: CompareRow[] = [];
  const row = (metric: string, x: number | null, y: number | null, kind: CompareRow['kind'] = 'count') => rows.push({ metric, a: x, b: y, diffPct: diffPercent(x, y), kind });
  for (const m of [...new Set([...Object.keys(a.byModel), ...Object.keys(b.byModel)])].sort()) {
    const x = a.byModel[m]; const y = b.byModel[m];
    row(`${m} replies`, x?.replies ?? 0, y?.replies ?? 0);
    row(`${m} output tokens`, x?.output ?? 0, y?.output ?? 0);
    row(`${m} all tokens`, x ? allTokens(x) : 0, y ? allTokens(y) : 0);
  }
  row('TOTAL replies', a.total.replies, b.total.replies);
  row('TOTAL output tokens', a.total.output, b.total.output);
  row('TOTAL all tokens', allTokens(a.total), allTokens(b.total));
  row('wall clock', a.spanMs, b.spanMs, 'time');
  return rows;
}

// ---------- formatting ----------

export const fmtInt = (n: number): string => Math.round(n).toLocaleString('en-US');

export function fmtDuration(ms: number): string {
  if (!(ms > 0)) return '0s';
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const r = s % 60;
  return h ? `${h}h${String(m).padStart(2, '0')}m` : m ? `${m}m${String(r).padStart(2, '0')}s` : `${r}s`;
}

/** A local clock time (HH:MM:SS) for a table cell. */
export function fmtClock(at: number | null): string {
  if (at == null) return '-';
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function fmtPct(p: number | null): string {
  if (p == null) return 'n/a';
  return `${p > 0 ? '+' : ''}${p.toFixed(1)}%`;
}

export type Align = 'l' | 'r';

/** A column-aligned plain table: a header, a rule, the rows. */
export function table(head: string[], rows: string[][], align: Align[] = []): string {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)));
  const cell = (s: string, i: number) => (align[i] === 'r' ? s.padStart(w[i]) : s.padEnd(w[i]));
  const line = (r: string[]) => r.map((c, i) => cell(c ?? '', i)).join('  ').trimEnd();
  return [line(head), w.map((n) => '-'.repeat(n)).join('  '), ...rows.map(line)].join('\n');
}

const HEAD = ['label', 'phase', 'model', 'replies', 'input', 'output', 'cache read', 'cache written', 'first', 'last', 'duration'];
const ALIGN: Align[] = ['l', 'l', 'l', 'r', 'r', 'r', 'r', 'r', 'r', 'r', 'r'];

function helperLine(h: HelperRow): string[] {
  return [h.label, h.phase || '-', Object.keys(h.byModel).sort().join(','), fmtInt(h.total.replies), fmtInt(h.total.input), fmtInt(h.total.output),
    fmtInt(h.total.cacheRead), fmtInt(h.total.cacheWrite), fmtClock(h.first), fmtClock(h.last), fmtDuration(h.durationMs)];
}

// A per-model total has no time of its own (its helpers may overlap or interleave): '-' rather than a made-up 0s.
function totalLine(label: string, model: string, t: Totals, first: number | null, last: number | null, ms: number | null): string[] {
  return [label, '', model, fmtInt(t.replies), fmtInt(t.input), fmtInt(t.output), fmtInt(t.cacheRead), fmtInt(t.cacheWrite), fmtClock(first), fmtClock(last), ms === null ? '-' : fmtDuration(ms)];
}

export const HEADER_NOTE =
  'Raw token counts from the transcripts, no prices and no weighting. The real cost against the limits is what the account meters show:\n' +
  'run with --meter before and after a trial run, with nothing else running.';

/** The whole report as readable text. */
export function formatReport(r: Report): string {
  const out: string[] = [`Helper usage: ${r.title}`, HEADER_NOTE, ''];
  const sinceNote = r.first != null ? `${new Date(r.first).toLocaleString()} to ${new Date(r.last ?? r.first).toLocaleString()}` : 'no replies';
  out.push(`Wall clock: ${fmtDuration(r.spanMs)} (${sinceNote})`, '');
  const block = (title: string, rows: HelperRow[], byModel: Record<string, Totals>, total: Totals, first: number | null, last: number | null, ms: number) => {
    const body = rows.map(helperLine);
    const foot: string[][] = Object.keys(byModel).length > 1 ? Object.keys(byModel).sort().map((m) => totalLine('total', m, byModel[m], null, null, null)) : [];
    foot.push(totalLine('TOTAL', 'all', total, first, last, ms));
    out.push(title, table(HEAD, [...body, ...foot], ALIGN), '');
  };
  if (r.main) block('Main session', [r.main], r.main.byModel, r.main.total, r.main.first, r.main.last, r.main.durationMs);
  for (const g of r.groups) block(g.title, g.helpers, g.byModel, g.total, g.first, g.last, g.spanMs);
  if (r.groups.length > 1 || r.main) {
    out.push('Everything', table(['model', 'replies', 'input', 'output', 'cache read', 'cache written'],
      [...Object.keys(r.byModel).sort().map((m) => modelLine(m, r.byModel[m])), modelLine('TOTAL', r.total)], ['l', 'r', 'r', 'r', 'r', 'r']), '');
  }
  for (const w of r.warnings) out.push(`warning: ${w}`);
  return out.join('\n').trimEnd();
}

function modelLine(m: string, t: Totals): string[] {
  return [m, fmtInt(t.replies), fmtInt(t.input), fmtInt(t.output), fmtInt(t.cacheRead), fmtInt(t.cacheWrite)];
}

export function formatCompare(aName: string, bName: string, rows: CompareRow[]): string {
  const f = (v: number | null, k: CompareRow['kind']) => (v == null ? '-' : k === 'time' ? fmtDuration(v) : fmtInt(v));
  return [`Compare: A = ${aName}, B = ${bName}`, HEADER_NOTE, '',
    table(['metric', 'A', 'B', 'B vs A'], rows.map((r) => [r.metric, f(r.a, r.kind), f(r.b, r.kind), fmtPct(r.diffPct)]), ['l', 'r', 'r', 'r'])].join('\n');
}

export function formatMeter(windows: Array<{ label: string; percent: number; resets: string }> | null): string {
  if (!windows || !windows.length) return 'Account meters: not available (Claude Code\'s /usage gave nothing).';
  return ['Account meters (Claude Code /usage, free):', ...windows.map((w) => `  ${w.label}: ${w.percent}% used, resets ${w.resets}`)].join('\n');
}
