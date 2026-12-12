import type { WhereRow } from './types';

/** "about 9,000 tokens", rounded the way the server rounds. */
export const tokensText = (n: number): string => `about ${(n >= 10_000 ? Math.round(n / 1000) * 1000 : n >= 1000 ? Math.round(n / 100) * 100 : Math.round(n / 10) * 10).toLocaleString('en-US')} tokens`;

/** "about 12% of what is in the context window now", or nothing when the row has no share. */
export const shareText = (r: WhereRow): string => (r.share === null ? '' : `about ${Math.round(r.share)}% of ${r.basis}`);

/** The version line under the list: the Claude Code version this server has now (not necessarily the session's own); the figures are approximate. */
export const versionText = (v: string | null): string => `Approximate figures${v ? `, read with this server's current Claude Code, ${v.replace(/\s*\(.*$/, '')}` : ''}. Shares can overlap.`;

export const isReport = (r: unknown): boolean => !!r && typeof r === 'object' && Array.isArray((r as { rows?: unknown }).rows);
export const isAll = (r: unknown): boolean => !!r && typeof r === 'object' && Array.isArray((r as { sessions?: unknown }).sessions);
