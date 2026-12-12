import type { Portfolio, PortfolioRow, SortKey } from './types';

export const isPortfolio = (r: unknown): r is Portfolio => {
  const d = r as Partial<Portfolio> | null;
  return !!d && typeof d === 'object' && Array.isArray(d.rows) && typeof d.quietDays === 'number';
};

export const SORT_LABELS: Record<SortKey, string> = { name: 'Project', phase: 'Phase', open: 'Open items', commit: 'Last commit', activity: 'Last activity', tokens: 'Tokens this week' };

const open = (r: PortfolioRow) => (r.openSteps ?? 0) + (r.planned ?? 0) + (r.building ?? 0);

/** Rows in the order a column asks for. Rows with nothing in that column go last, whichever way it sorts. Ties by name. */
export function sortRows(rows: PortfolioRow[], key: SortKey, desc: boolean): PortfolioRow[] {
  const val = (r: PortfolioRow): number | string | null =>
    key === 'name' ? r.name.toLowerCase() : key === 'phase' ? (r.phase ? r.phase.toLowerCase() : null)
      : key === 'open' ? (r.openSteps === null && r.planned === null && r.building === null ? null : open(r))
        : key === 'commit' ? r.lastCommit : key === 'activity' ? r.lastActivity : r.weekTokens;
  return [...rows].sort((a, b) => {
    const x = val(a), y = val(b);
    if (x === null && y !== null) return 1;
    if (y === null && x !== null) return -1;
    if (x !== null && y !== null && x !== y) return (x < y ? -1 : 1) * (desc ? -1 : 1);
    return a.name.localeCompare(b.name);
  });
}

/** "5 steps", "2 planned, 1 building", joined; "no plan" with neither. */
export function openText(r: PortfolioRow): string {
  const parts: string[] = [];
  if (r.openSteps !== null) parts.push(`${r.openSteps} step${r.openSteps === 1 ? '' : 's'}`);
  if (r.planned !== null || r.building !== null) parts.push(`${r.planned ?? 0} planned, ${r.building ?? 0} building`);
  if (!parts.length) return r.boardNote === 'unreadable' ? 'board unreadable' : 'no plan';
  return parts.join('; ');
}

/** "3 days ago", "today", or "none". */
export function agoText(ts: number | null, now: number): string {
  if (!ts) return 'none';
  const d = Math.floor((now - ts) / 86_400_000);
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`;
}

export const tokensText = (n: number): string => (n <= 0 ? '0' : n >= 1_000_000 ? `${Math.round(n / 100_000) / 10}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
