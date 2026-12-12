import type { LedgerRow } from './store.js';

/**
 * The ledger's report: totals of new tokens (input, cache writes and output; the figure the credits pill counts) by project,
 * session and model as a share of the period's total, cache re-reads as a share of what was read, skills started, and edits
 * accepted or rejected. Tokens and shares only: no dollar figure is kept or shown. A share here is a share of what the ledger
 * recorded in the period, not of the plan's limit, which CodeWorks cannot split by project.
 */
export interface Share { name: string; tokens: number; share: number }
export interface LedgerReport {
  days: number;
  sinceDay: string;
  firstDay: string | null;
  /** Every day before this one was removed by the keep setting (null: none removed), so the oldest day kept isn't the start. */
  removedBefore: string | null;
  sessions: number;
  newTokens: number;
  input: number; output: number; cacheCreation: number; cacheRead: number;
  /** Cache re-reads as a share of everything read (input + cache writes + re-reads), 0 to 100; null with nothing read. */
  cacheHit: number | null;
  byProject: Share[];
  bySession: Array<Share & { sessionId: string; project: string }>;
  byModel: Share[];
  skills: Array<{ name: string; plugin: string; count: number }>;
  edits: { accept: number; reject: number; byTool: Array<{ name: string; accept: number; reject: number }> };
}

const pct = (n: number, total: number) => (total > 0 ? Math.round((n / total) * 1000) / 10 : 0);

export function buildReport(rows: LedgerRow[], days: number, sinceDay: string, firstDay: string | null, removedBefore: string | null = null): LedgerReport {
  let input = 0, output = 0, cacheCreation = 0, cacheRead = 0, accept = 0, reject = 0;
  const proj = new Map<string, number>(), model = new Map<string, number>(), sess = new Map<string, { project: string; tokens: number }>();
  const skills = new Map<string, { name: string; plugin: string; count: number }>();
  const tools = new Map<string, { accept: number; reject: number }>();
  const sessions = new Set<string>();
  for (const r of rows) {
    sessions.add(r.session);
    if (r.metric.startsWith('tokens:')) {
      const kind = r.metric.slice(7);
      if (kind === 'cacheRead') { cacheRead += r.value; continue; }
      if (kind === 'input') input += r.value; else if (kind === 'output') output += r.value; else cacheCreation += r.value;
      proj.set(r.project || 'unknown', (proj.get(r.project || 'unknown') ?? 0) + r.value);
      model.set(r.name, (model.get(r.name) ?? 0) + r.value);
      const s = sess.get(r.session) ?? { project: r.project, tokens: 0 };
      s.tokens += r.value; sess.set(r.session, s);
    } else if (r.metric === 'skill') {
      const k = `${r.plugin}\n${r.name}`;
      const s = skills.get(k) ?? { name: r.name, plugin: r.plugin, count: 0 };
      s.count += r.value; skills.set(k, s);
    } else if (r.metric === 'edits:accept' || r.metric === 'edits:reject') {
      const t = tools.get(r.name) ?? { accept: 0, reject: 0 };
      if (r.metric === 'edits:accept') { accept += r.value; t.accept += r.value; } else { reject += r.value; t.reject += r.value; }
      tools.set(r.name, t);
    }
  }
  const newTokens = input + output + cacheCreation;
  const list = (m: Map<string, number>) => [...m].map(([name, tokens]) => ({ name, tokens, share: pct(tokens, newTokens) })).sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));
  const read = input + cacheCreation + cacheRead;
  return {
    days, sinceDay, firstDay, removedBefore, sessions: sessions.size, newTokens, input, output, cacheCreation, cacheRead,
    cacheHit: read > 0 ? pct(cacheRead, read) : null,
    byProject: list(proj).slice(0, 30),
    bySession: [...sess].map(([sessionId, s]) => ({ sessionId, project: s.project, name: sessionId, tokens: s.tokens, share: pct(s.tokens, newTokens) })).sort((a, b) => b.tokens - a.tokens || a.sessionId.localeCompare(b.sessionId)).slice(0, 30),
    byModel: list(model).slice(0, 20),
    skills: [...skills.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 40),
    edits: { accept, reject, byTool: [...tools].map(([name, t]) => ({ name, ...t })).sort((a, b) => b.accept + b.reject - a.accept - a.reject || a.name.localeCompare(b.name)).slice(0, 20) },
  };
}
