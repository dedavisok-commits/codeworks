import { spawn } from 'node:child_process';
import os from 'node:os';
import { accountEnv, type AccountId } from './accounts.js';

/**
 * Claude Code's own /usage report (plan windows, what is driving usage), read headless at no cost: hooks off, user
 * settings only, no connectors, nothing saved, and an invalid model so nothing could ever bill. /usage is a local
 * command and answers without the model. Cached 10 minutes.
 */

export interface UsageReport {
  text: string;
  windows: Array<{ label: string; percent: number; resets: string; /** ISO time of the reset, when `resets` could be read */ resetsAt?: string }>;
  last24h?: { requests: number; sessions: number };
  contributors: string[];
  fetchedAt: number;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * "Oct 18, 7:39pm (Europe/Paris)" (or just "7:39pm (...)", minutes optional) as an ISO time, in this box's local time
 * zone. The year is this year, or next year when that would be more than a day in the past; a time with no
 * date is today, or tomorrow when already past. '' when it can't be read. Pure; exported for tests.
 */
export function parseResetTime(text: string, now = Date.now()): string {
  const m = /^(?:([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+)?(\d{1,2})(?::(\d{2}))?\s*([ap]m)\b/i.exec(text.trim());
  if (!m) return '';
  // Read in this box's own clock: a time /usage gives in another zone would be off by the difference, so it isn't read.
  const zone = /\(([^)]+)\)\s*$/.exec(text.trim())?.[1];
  if (zone && zone !== Intl.DateTimeFormat().resolvedOptions().timeZone) return '';
  let h = Number(m[3]);
  const min = m[4] ? Number(m[4]) : 0;
  if (h < 1 || h > 12 || min > 59) return '';
  h = (h % 12) + (m[5].toLowerCase() === 'pm' ? 12 : 0);
  const n = new Date(now);
  let at: Date;
  if (m[1]) {
    const mon = MONTHS.indexOf(m[1].toLowerCase());
    const day = Number(m[2]);
    if (mon < 0 || day < 1 || day > 31) return '';
    at = new Date(n.getFullYear(), mon, day, h, min);
    if (at.getTime() < now - 86_400_000) at = new Date(n.getFullYear() + 1, mon, day, h, min);
  } else {
    at = new Date(n.getFullYear(), n.getMonth(), n.getDate(), h, min);
    // Just passed (the reading is a little old) is still today; tomorrow only once it is more than an hour past.
    if (at.getTime() < now - 3_600_000) at = new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1, h, min);
  }
  return Number.isNaN(at.getTime()) ? '' : at.toISOString();
}

/** Parse /usage's text (pure; exported for tests). */
export function parseUsage(text: string, now = Date.now()): UsageReport {
  const windows: UsageReport['windows'] = [];
  for (const m of text.matchAll(/^(Current [^:\n]+):\s*(\d+(?:\.\d+)?)% used\s*·\s*resets\s+([^\n]+)$/gm)) {
    const resetsAt = parseResetTime(m[3], now);
    windows.push({ label: m[1].trim(), percent: Number(m[2]), resets: m[3].trim(), ...(resetsAt ? { resetsAt } : {}) });
  }
  const l = /Last 24h\s*·\s*(\d+)\s+requests\s*·\s*(\d+)\s+sessions/.exec(text);
  const contributors = [...text.matchAll(/^\s*(\d+% of your usage [^\n]+)$/gm)].map((m) => m[1].trim());
  return { text: text.trim(), windows, last24h: l ? { requests: Number(l[1]), sessions: Number(l[2]) } : undefined, contributors, fetchedAt: now };
}

/** One cache per account ('1', '2', or 'inherit' when no account is given). */
const caches = new Map<string, { at: number; report: Promise<UsageReport | null> }>();

/** `account` runs /usage as that Claude account (its own login); left out, it runs as CodeWorks' own environment. */
export function usageReport(force = false, bin = 'claude', account?: AccountId): Promise<UsageReport | null> {
  const key = account ?? 'inherit';
  const cache = caches.get(key);
  if (!force && cache && Date.now() - cache.at < 10 * 60_000) return cache.report;
  const report = new Promise<UsageReport | null>((resolve) => {
    let out = '';
    const child = spawn(bin, ['-p', '/usage', '--model', 'codeworks-usage-only', '--output-format', 'json', '--no-session-persistence',
      '--setting-sources', 'user', '--strict-mcp-config', '--settings', '{"disableAllHooks":true}'], { cwd: os.homedir(), stdio: ['ignore', 'pipe', 'ignore'], ...(account ? { env: accountEnv(account) } : {}) });
    const done = (v: UsageReport | null) => { resolve(v); try { child.kill('SIGTERM'); } catch { /* gone */ } };
    child.stdout.on('data', (d: Buffer) => { if (out.length < 200_000) out += d.toString('utf8'); });
    child.on('error', () => done(null));
    child.on('exit', () => {
      try {
        const j = JSON.parse(out) as { result?: unknown; is_error?: boolean; total_cost_usd?: number };
        // Belt and braces: a report that cost anything, or errored, is not used.
        if (j.is_error || (j.total_cost_usd ?? 0) > 0 || typeof j.result !== 'string') return done(null);
        done(parseUsage(j.result));
      } catch { done(null); }
    });
    setTimeout(() => done(null), 45_000).unref();
  });
  caches.set(key, { at: Date.now(), report });
  void report.then((r) => { if (!r && caches.get(key)?.report === report) caches.delete(key); });
  return report;
}
