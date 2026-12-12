import type { CwEvent } from '../../lib/types';
import { PROFILE } from '../../profile';

/** A local address in Claude's output: its port, then the path and query after it, if any ("localhost:53682/auth?state=x"). */
const MENTION_RE = /(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(\d{2,5})(\/[^\s"'`<>\\\x00-\x1f\x7f]*)?/g;
/** The path a mention gave, without the punctuation of the sentence around it ("…:5173/." → "/"), '/' when it gave none. */
const pathOf = (raw: string | undefined) => (raw ?? '/').replace(/[.,;:!?)\]}]+$/, '').replace(/^\/+/, '/') || '/';
/**
 * Services Preview never connects to, and what each one is (server/src/services/previewProxy.ts DENY_PORTS keeps the
 * same list, and says why). Port 8000 is allowed since 2026-10-13: a project's web app runs there.
 */
export const BLOCKED: ReadonlyMap<number, string> = new Map([
  [22, 'SSH'],
  [25, 'mail (SMTP)'],
  [3306, 'MariaDB, the database'],
  ...PROFILE.previewDeniedPorts,
]);
export const RESERVED = (n: number) => n < 1024 || n > 65535 || (n >= 7600 && n <= 7699) || BLOCKED.has(n);

/** Why Preview won't show what was typed as a port, in plain words; null when it will. */
export function refusal(text: string): string | null {
  const s = text.trim();
  if (!s) return 'Type a port number first (from 1024 up), or pick one in Detected ports.';
  if (!/^\d{1,5}$/.test(s)) return `"${s}" isn't a port number.`;
  const n = Number(s);
  if (n === 80 || n === 443) return `Port ${n} is Apache's: its sites don't show in Preview, which only shows apps on ports from 1024 up.`;
  if (n < 1024) return `Port ${n} is below 1024: those ports belong to the system's own services, and Preview only shows apps on ports from 1024 up.`;
  if (n > 65535) return `There is no port ${n}: ports go up to 65535.`;
  if (n >= 7600 && n <= 7699) return `Port ${n} is CodeWorks' own (7600-7699): CodeWorks can't show itself in Preview.`;
  const what = BLOCKED.get(n);
  if (what) return `Port ${n} is ${what}, a service Preview never connects to.`;
  return null;
}

/** A port Claude mentioned, and the path (with its query) of its newest mention: "/auth?state=x", or "/" when it gave none. */
export interface Mention { port: number; path: string }

/**
 * Ports mentioned in Bash output of finished tool calls (newest output first, then in the order an output mentions them;
 * de-duplicated), each with the path its newest mention gave, so the window can put exactly that address in its boxes
 * (rclone's sign-in page answers /auth?state=… and quits on a request for /).
 */
export function detectMentions(events: CwEvent[]): Mention[] {
  const seen = new Map<number, string>();
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.kind !== 'post_tool_use') continue;
    const p = e.payload as { tool_name?: string; tool_response?: { stdout?: unknown } | string } | null;
    if (p?.tool_name !== 'Bash') continue;
    const out = typeof p.tool_response === 'string' ? p.tool_response : typeof p.tool_response?.stdout === 'string' ? p.tool_response.stdout : '';
    const here = new Map<number, string>(); // a port keeps its first place in this output and the path of its last mention there
    for (const m of out.matchAll(MENTION_RE)) {
      const n = Number(m[1]);
      if (!RESERVED(n)) here.set(n, pathOf(m[2]));
    }
    for (const [n, path] of here) if (!seen.has(n)) seen.set(n, path);
  }
  return [...seen].map(([port, path]) => ({ port, path }));
}

/** Ports mentioned in Bash output of finished tool calls (newest first, de-duplicated). */
export function detectPorts(events: CwEvent[]): number[] {
  return detectMentions(events).map((m) => m.port);
}
