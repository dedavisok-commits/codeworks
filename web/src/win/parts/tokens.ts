import { useEffect, useState } from 'react';
import { api } from '../../lib/api';

export interface TokenTotals { input: number; cacheWrite: number; cacheRead: number; output: number; total: number; messages: number }
export interface ProjectTokens { project: TokenTotals; last24h: number; sessions: number; firstAt: number; session?: TokenTotals; computedAt: number }

/** 1234 → "1.2K", 580_012_345 → "580M", 2_128_000_000 → "2.13B". */
export function fmtTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n < 1_000) return String(Math.round(n));
  if (n < 1_000_000) return `${(n / 1_000).toFixed(n < 10_000 ? 1 : 0)}K`;
  if (n < 1_000_000_000) return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0)}M`;
  return `${(n / 1_000_000_000).toFixed(2)}B`;
}

/** "in 47m", "in 5h 12m", "in 5d 7h" (or "now"). */
export function fmtUntil(ms: number): string {
  if (ms <= 30_000) return 'now';
  const m = Math.round(ms / 60_000);
  if (m < 60) return `in ${m}m`;
  const h = Math.floor(m / 60), mm = m % 60;
  if (h < 24) return mm ? `in ${h}h ${mm}m` : `in ${h}h`;
  const d = Math.floor(h / 24), hh = h % 24;
  return hh ? `in ${d}d ${hh}h` : `in ${d}d`;
}

/** "1:10 PM" today, "Tomorrow 1:10 PM", "Wed Oct 15, 9:00 PM" later. */
export function fmtResetAt(at: Date, now = new Date()): string {
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((day(at) - day(now)) / 86_400_000);
  if (diff === 0) return time;
  if (diff === 1) return `Tomorrow ${time}`;
  return `${at.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}, ${time}`;
}

/** Tokens used on a project (and one session), refreshed every minute. */
export function useProjectTokens(project?: string, sessionId?: string): ProjectTokens | null {
  const [t, setT] = useState<ProjectTokens | null>(null);
  useEffect(() => {
    setT(null);
    if (!project) return;
    let live = true;
    const load = () => api<ProjectTokens>(`/api/tokens?project=${encodeURIComponent(project)}${sessionId ? `&session=${encodeURIComponent(sessionId)}` : ''}`)
      .then((r) => live && setT(r)).catch(() => undefined);
    void load();
    const h = setInterval(load, 60_000);
    return () => { live = false; clearInterval(h); };
  }, [project, sessionId]);
  return t;
}
