/**
 * Free-licence code check: the words beside the Code check button. A scan that did not run, or did not read
 * everything, never reads as a pass, and a scan with no findings says it means "none of these rules matched".
 */

/** The last scan of a project, as GET /api/code-check/status sends it. */
export interface Summary { state: 'complete' | 'partial' | 'not-checked'; at: number; rules: number; files: number; findings: number; more: number; fixed: number; reason: string }
export interface CheckStatus { project: string; installed: boolean; sandbox: boolean; rules: number; running: boolean; busyWith: string | null; last: Summary | null }

const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.floor(x) : 0);

export function cleanSummary(v: unknown): Summary | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (o.state !== 'complete' && o.state !== 'partial' && o.state !== 'not-checked') return null;
  return { state: o.state, at: num(o.at), rules: num(o.rules), files: num(o.files), findings: num(o.findings), more: num(o.more), fixed: num(o.fixed), reason: typeof o.reason === 'string' ? o.reason : '' };
}

/** Reads the reply field by field (an older or newer CodeWorks never throws). */
export function cleanStatus(v: unknown): CheckStatus | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (typeof o.project !== 'string') return null;
  return { project: o.project, installed: o.installed === true, sandbox: o.sandbox === true, rules: num(o.rules), running: o.running === true, busyWith: typeof o.busyWith === 'string' ? o.busyWith : null, last: cleanSummary(o.last) };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What the last scan came to, in plain words. `ago` turns a time into words. */
export function summaryLine(s: Summary, ago: (t: number) => string): string {
  const when = ago(s.at);
  if (s.state === 'not-checked') return `Last code check ${when}: ${s.reason || 'nothing was checked.'}`;
  const none = s.findings === 0 && s.more === 0;
  const found = none ? 'none matched' : `${plural(s.findings, 'finding', 'findings')}${s.more ? `, ${s.more} more not recorded` : ''}`;
  const base = `Last code check ${when}: ${plural(s.rules, 'rule', 'rules')} ran on ${plural(s.files, 'file', 'files')}; ${found}.`;
  if (s.state === 'partial') return `${base} Not everything was checked: ${s.reason}`;
  // Only a scan that matched nothing says so; one with findings has already said what it found.
  return none ? `${base} That means none of these rules matched, not that the code is secure.` : base;
}

/** Lines saying what can't run now, before the first press. */
export function notReady(s: CheckStatus | null): string {
  if (!s) return '';
  if (!s.installed) return 'Opengrep is not installed on this server, so the code check cannot run yet.';
  if (!s.sandbox) return 'The sandbox (bubblewrap) is not installed on this server, so the code check cannot run.';
  return '';
}
