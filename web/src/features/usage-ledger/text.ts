import type { LedgerReport } from './types';

export const PERIODS = [7, 30, 90] as const;

/** A report shaped like one (a server that answers something else is not drawn as one). */
export const isReport = (r: unknown): r is LedgerReport => {
  const d = r as Partial<LedgerReport> | null;
  return !!d && typeof d === 'object' && typeof d.newTokens === 'number' && Array.isArray(d.byProject) && Array.isArray(d.bySession) && Array.isArray(d.byModel) && Array.isArray(d.skills) && !!d.edits && typeof d.edits === 'object';
};

/** "123,456 tokens". */
export const tokensText = (n: number): string => `${Math.round(n).toLocaleString('en-US')} tokens`;
/** "42%" or "0.4%" (one decimal under 10). */
export const shareText = (n: number): string => `${n < 10 && n > 0 ? Math.round(n * 10) / 10 : Math.round(n)}%`;

/** The last folder of a project path, for a row (the whole path is its tooltip). */
export const baseName = (p: string): string => (p.split('/').filter(Boolean).pop() ?? p) || p;

/** What to say when nothing has been recorded: the usual reasons, in order. */
export const NO_DATA = 'No usage recorded in this period. Only sessions started after the switch was turned on send anything; open sessions send nothing until they are restarted.';

/** Edits accepted as a share of all decisions, or '' with none. */
export const acceptText = (e: LedgerReport['edits']): string => {
  const all = e.accept + e.reject;
  return all > 0 ? `${e.accept} accepted, ${e.reject} rejected (${shareText((e.accept / all) * 100)} accepted)` : '';
};

/**
 * When the ledger's days begin: "Recording started <day>" only while nothing was removed; once the keep setting has removed old
 * days, the oldest day kept and that older ones are gone (and, when the period reaches back past it, that its totals leave them out).
 */
export const keptText = (r: Pick<LedgerReport, 'firstDay' | 'sinceDay'> & { removedBefore?: string | null } | null): string => {
  if (!r?.removedBefore) return `Recording started ${r?.firstDay ?? 'when the first export arrives'}.`;
  const oldest = r.firstDay ?? r.removedBefore;
  return `Oldest day kept: ${oldest}. Days before ${r.removedBefore} were removed by the Keep daily totals setting${r.sinceDay < r.removedBefore ? ", so this period's totals leave them out" : ''}.`;
};
