import { looksSecret } from '../../lib/secretish.js';

/**
 * Reads Claude Code's OpenTelemetry export (the http/json form) into the few numbers the usage ledger keeps. Pure: no files,
 * no clock. It takes only what it is looking for and nothing else: a count of tokens by kind and model, edits accepted or
 * rejected, and a skill or plugin's name when a skill was started. Names (model, skill, plugin, tool) are cut to 80 characters
 * and must be plain words; anything that reads like a secret or holds odd characters becomes "other". Prompt text, tool
 * content and every other attribute are never looked at. Field names follow the monitoring page of Claude Code's documentation
 * and are tolerated when missing: a point it doesn't understand is counted as skipped, never guessed at (not yet checked
 * against a real session's export).
 */

export const MAX_POINTS = 5000;
export const MAX_NAME = 80;
/** Distinct names one session may add in a day; the rest are counted under "other". */
export const MAX_NAMES_PER_DAY = 200;

export type LedgerMetric = 'tokens:input' | 'tokens:output' | 'tokens:cacheRead' | 'tokens:cacheCreation' | 'edits:accept' | 'edits:reject' | 'skill';
export interface Delta { session: string; ts: number; metric: LedgerMetric; name: string; plugin: string; value: number }
export interface Parsed { deltas: Delta[]; skipped: number }

type Attr = { key?: unknown; value?: Record<string, unknown> };
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** An attribute list as a plain map of the strings and numbers in it (other kinds of value are left out). */
export function attrMap(list: unknown): Map<string, string | number> {
  const m = new Map<string, string | number>();
  if (!Array.isArray(list)) return m;
  for (const a of list.slice(0, 200) as Attr[]) {
    if (!isObj(a) || typeof a.key !== 'string' || !isObj(a.value)) continue;
    const v = a.value;
    if (typeof v.stringValue === 'string') m.set(a.key, v.stringValue.slice(0, 200));
    else if (typeof v.intValue === 'string' || typeof v.intValue === 'number') { const n = Number(v.intValue); if (Number.isFinite(n)) m.set(a.key, n); }
    else if (typeof v.doubleValue === 'number' && Number.isFinite(v.doubleValue)) m.set(a.key, v.doubleValue);
  }
  return m;
}

/** A name that may be stored: plain words, at most MAX_NAME long; otherwise "other". Secrets never pass. */
export function cleanName(v: unknown): string {
  if (typeof v !== 'string') return '';
  const s = v.trim().slice(0, MAX_NAME + 1);
  if (!s) return '';
  if (s.length > MAX_NAME || !/^[A-Za-z0-9][\w .:@/+-]*$/.test(s) || looksSecret(s)) return 'other';
  return s;
}

const num = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n < 1e12 ? n : null;
};

/** The ms of a point's time (nanoseconds as a string or number), or `fallback`. */
const msOf = (t: unknown, fallback: number): number => {
  const n = typeof t === 'string' ? Number(t) : t;
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return fallback;
  const ms = Math.floor(n / 1e6);
  // A time outside [two days ago, five minutes ahead] is not trusted: the point counts as now (an export can't file into a past or
  // future day). store.ts record clamps again to the same window (PAST_MS, AHEAD_MS).
  return ms >= fallback - 2 * 86_400_000 && ms <= fallback + 5 * 60_000 ? ms : fallback;
};

const TOKEN_TYPES: Record<string, LedgerMetric> = {
  input: 'tokens:input', output: 'tokens:output', cacheread: 'tokens:cacheRead', cache_read: 'tokens:cacheRead',
  cachecreation: 'tokens:cacheCreation', cache_creation: 'tokens:cacheCreation', cachewrite: 'tokens:cacheCreation',
};

/**
 * The session an export names: the first `session.id` found on its resource or in its first points. '' for none. Only a
 * claim: the loader checks it against the pane's key (ServerFeature.modClaimedSession).
 */
export function claimedSession(body: unknown): string {
  if (!isObj(body)) return '';
  const find = (m: Map<string, string | number>) => { const v = m.get('session.id') ?? m.get('session_id'); return typeof v === 'string' ? v.slice(0, 64) : ''; };
  for (const rm of (Array.isArray(body.resourceMetrics) ? body.resourceMetrics : []).slice(0, 4) as unknown[]) {
    if (!isObj(rm)) continue;
    const r = find(attrMap(isObj(rm.resource) ? rm.resource.attributes : undefined));
    if (r) return r;
    for (const sm of (Array.isArray(rm.scopeMetrics) ? rm.scopeMetrics : []).slice(0, 4) as unknown[]) {
      for (const m of (isObj(sm) && Array.isArray(sm.metrics) ? sm.metrics : []).slice(0, 20) as unknown[]) {
        const dps = isObj(m) ? (isObj(m.sum) ? m.sum.dataPoints : isObj(m.gauge) ? m.gauge.dataPoints : undefined) : undefined;
        for (const dp of (Array.isArray(dps) ? dps : []).slice(0, 5) as unknown[]) { const s = find(attrMap(isObj(dp) ? dp.attributes : undefined)); if (s) return s; }
      }
    }
  }
  for (const rl of (Array.isArray(body.resourceLogs) ? body.resourceLogs : []).slice(0, 4) as unknown[]) {
    if (!isObj(rl)) continue;
    const r = find(attrMap(isObj(rl.resource) ? rl.resource.attributes : undefined));
    if (r) return r;
    for (const sl of (Array.isArray(rl.scopeLogs) ? rl.scopeLogs : []).slice(0, 4) as unknown[]) {
      for (const lr of (isObj(sl) && Array.isArray(sl.logRecords) ? sl.logRecords : []).slice(0, 5) as unknown[]) { const s = find(attrMap(isObj(lr) ? lr.attributes : undefined)); if (s) return s; }
    }
  }
  return '';
}

/** Metrics: token counts and edit decisions. `session` is the one the loader accepted: points of another session are skipped. */
export function parseMetrics(body: unknown, session: string, now: number): Parsed {
  const out: Parsed = { deltas: [], skipped: 0 };
  if (!isObj(body) || !Array.isArray(body.resourceMetrics)) return out;
  let seen = 0;
  for (const rm of body.resourceMetrics as unknown[]) {
    if (!isObj(rm)) continue;
    const res = attrMap(isObj(rm.resource) ? rm.resource.attributes : undefined);
    for (const sm of (Array.isArray(rm.scopeMetrics) ? rm.scopeMetrics : []) as unknown[]) {
      for (const m of (isObj(sm) && Array.isArray(sm.metrics) ? sm.metrics : []) as unknown[]) {
        if (!isObj(m) || typeof m.name !== 'string') continue;
        const name = m.name;
        const isTokens = name.endsWith('token.usage');
        const isEdit = name.endsWith('code_edit_tool.decision');
        if (!isTokens && !isEdit) continue;
        const dps = isObj(m.sum) ? m.sum.dataPoints : isObj(m.gauge) ? m.gauge.dataPoints : undefined;
        for (const dp of (Array.isArray(dps) ? dps : []) as unknown[]) {
          if (++seen > MAX_POINTS) { out.skipped++; continue; }
          if (!isObj(dp)) { out.skipped++; continue; }
          const at = new Map([...res, ...attrMap(dp.attributes)]);
          const sid = String(at.get('session.id') ?? at.get('session_id') ?? '');
          if (sid !== session) { out.skipped++; continue; }
          const value = num(dp.asInt ?? dp.asDouble);
          if (value === null || value === 0) { if (value === null) out.skipped++; continue; }
          const ts = msOf(dp.timeUnixNano, now);
          if (isTokens) {
            const metric = TOKEN_TYPES[String(at.get('type') ?? '').toLowerCase()];
            if (!metric) { out.skipped++; continue; }
            out.deltas.push({ session, ts, metric, name: cleanName(at.get('model')) || 'unknown', plugin: '', value });
          } else {
            const d = String(at.get('decision') ?? '').toLowerCase();
            const metric: LedgerMetric | null = d === 'accept' ? 'edits:accept' : d === 'reject' ? 'edits:reject' : null;
            if (!metric) { out.skipped++; continue; }
            out.deltas.push({ session, ts, metric, name: cleanName(at.get('tool_name')) || 'unknown', plugin: '', value });
          }
        }
      }
    }
  }
  return out;
}

/** Logs (events): a skill started, by name (and the plugin it comes from when Claude Code says). Nothing else is read. */
export function parseLogs(body: unknown, session: string, now: number): Parsed {
  const out: Parsed = { deltas: [], skipped: 0 };
  if (!isObj(body) || !Array.isArray(body.resourceLogs)) return out;
  let seen = 0;
  for (const rl of body.resourceLogs as unknown[]) {
    if (!isObj(rl)) continue;
    const res = attrMap(isObj(rl.resource) ? rl.resource.attributes : undefined);
    for (const sl of (Array.isArray(rl.scopeLogs) ? rl.scopeLogs : []) as unknown[]) {
      for (const lr of (isObj(sl) && Array.isArray(sl.logRecords) ? sl.logRecords : []) as unknown[]) {
        if (!isObj(lr)) continue;
        if (++seen > MAX_POINTS) { out.skipped++; continue; }
        const at = new Map([...res, ...attrMap(lr.attributes)]);
        const event = String(at.get('event.name') ?? '');
        if (!event.endsWith('skill_activated')) continue;
        const sid = String(at.get('session.id') ?? at.get('session_id') ?? '');
        if (sid !== session) { out.skipped++; continue; }
        const skill = cleanName(at.get('skill.name') ?? at.get('skill_name'));
        if (!skill) { out.skipped++; continue; }
        // A name that folded into "other" carries no plugin either: the pair would say more than the name does.
        out.deltas.push({ session, ts: msOf(lr.timeUnixNano, now), metric: 'skill', name: skill, plugin: skill === 'other' ? '' : cleanName(at.get('plugin.name') ?? at.get('plugin_name')), value: 1 });
      }
    }
  }
  return out;
}
