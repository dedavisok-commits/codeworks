/**
 * Security scan: the answers of /api/security-scan/... read field by field (a reply from an older or newer CodeWorks never
 * throws), and the words the dialog shows. A finding's text is data from the scanned code: it is shown as plain text, never as markup.
 */

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info' | 'unknown';
const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'low', 'info', 'unknown'];

export interface ScanStatus {
  project: string; name: string; plugin: boolean;
  git: { repo: boolean; branch: string | null; base: string | null; ahead: number | null; dirty: number };
  usage: { fiveHourPercent: number | null; weekPercent: number | null; fuel: string | null };
  last: { at: number | null; scope: string | null; effort: string | null; running: boolean; folder: string | null; readAt: number | null; count: number | null };
  reports: string[];
  sessions: Array<{ id: string; name: string }>;
}
export interface ScanFinding { id: string | null; severity: Severity; title: string; file: string | null; line: number | null; pickable: boolean }
export interface ScanRead {
  folder: string; at: number; older: boolean; findings: ScanFinding[]; more: boolean; unreadable: boolean; markdown: string | null; recorded: number; notRecorded: number;
}

const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const str = (x: unknown) => (typeof x === 'string' ? x : null);
const obj = (x: unknown): Record<string, unknown> => (x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : {});
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);

export function cleanStatus(v: unknown): ScanStatus | null {
  const o = obj(v);
  if (typeof o.project !== 'string') return null;
  const g = obj(o.git), u = obj(o.usage), l = obj(o.last);
  return {
    project: o.project, name: str(o.name) ?? '', plugin: o.plugin === true,
    git: { repo: g.repo === true, branch: str(g.branch), base: str(g.base), ahead: num(g.ahead), dirty: num(g.dirty) ?? 0 },
    usage: { fiveHourPercent: num(u.fiveHourPercent), weekPercent: num(u.weekPercent), fuel: str(u.fuel) },
    last: { at: num(l.at), scope: str(l.scope), effort: str(l.effort), running: l.running === true, folder: str(l.folder), readAt: num(l.readAt), count: num(l.count) },
    reports: list(o.reports).filter((x): x is string => typeof x === 'string'),
    sessions: list(o.sessions).map(obj).filter((s) => typeof s.id === 'string').map((s) => ({ id: s.id as string, name: str(s.name) ?? String(s.id) })),
  };
}

export function cleanRead(v: unknown): ScanRead | null {
  const o = obj(v);
  if (typeof o.folder !== 'string') return null;
  return {
    folder: o.folder, at: num(o.at) ?? 0, older: o.older === true, more: o.more === true, unreadable: o.unreadable === true, markdown: str(o.markdown),
    recorded: num(o.recorded) ?? 0, notRecorded: num(o.notRecorded) ?? 0,
    findings: list(o.findings).map(obj).map((f) => ({
      id: str(f.id), severity: SEVERITIES.find((s) => s === f.severity) ?? 'unknown', title: str(f.title) ?? '', file: str(f.file), line: num(f.line), pickable: f.pickable === true && typeof f.id === 'string',
    })),
  };
}

/** Why "this branch's changes" can't be scanned, or '' when it can. */
export function changesWhy(s: ScanStatus): string {
  if (!s.git.repo) return "This project isn't a git repository, so there are no branch changes.";
  const branch = s.git.branch ? ` (${s.git.branch})` : '';
  if (!s.git.base) return `There is no base branch to compare with (no origin default branch, no main or master), so this branch${branch} can't be scanned as changes. Scan the whole repository.`;
  if (s.git.ahead === null) return `Nothing to compare: this branch${branch} has no commits yet. Commit your work on a branch, or scan the whole repository.`;
  if (!s.git.ahead) return `Nothing to compare: this branch${s.git.branch ? ` (${s.git.branch})` : ''} has no commits that ${s.git.base ?? 'its base'} lacks. Commit your work on a branch, or scan the whole repository.`;
  return '';
}

/** The line after Read the results: the Error inbox is named only when findings were filed there, and the unfiled count reads right for one. */
export function readLine(r: Pick<ScanRead, 'findings' | 'more' | 'recorded' | 'notRecorded'>): string {
  const n = r.findings.length;
  const parts = [`${n} ${n === 1 ? 'finding' : 'findings'} read${r.more ? ' (there are more than are listed)' : ''}.`];
  if (r.recorded > 0) parts.push(`They are in the Error inbox under Security (${r.recorded} filed).`);
  const k = r.notRecorded;
  if (k > 0) {
    const was = k === 1 ? 'was' : 'were';
    parts.push(r.recorded > 0 ? `${k} ${was} not filed: the Security list is full.` : `${n === 1 && k === 1 ? 'It' : k} ${was} not filed in the Error inbox: the Security list is full.`);
  }
  return parts.join(' ');
}

/** The line about usage, with the fuel stop's word when it is holding work. */
export function usageLine(s: ScanStatus): string {
  const u = s.usage;
  const parts = [u.fiveHourPercent === null ? "Your 5-hour usage isn't known right now." : `Your 5-hour usage is at ${u.fiveHourPercent}%.`];
  if (u.weekPercent !== null) parts.push(`This week: ${u.weekPercent}%.`);
  return parts.join(' ');
}

export const COST_WARNING = "A scan can use a lot of your Claude allowance, and the plugin gives no figure for how much. It runs in a new session, may take a while, and needs that session left open. The branch's changes cost less than the whole repository, and low effort costs less than high.";
export const NOT_SAFE = 'No findings does not mean the code is safe: scans are not exact and can miss things.';
export const SEVERITY_WORD: Record<Severity, string> = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low', info: 'Info', unknown: 'Unrated' };
