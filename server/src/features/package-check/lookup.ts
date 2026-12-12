import type { Ctx } from '../../ctx.js';
import { parts } from '../dep-updates/semver.js';
import { refKey, type PackageRef } from './names.js';

/**
 * The New-package check's registry readers: npm's registry, PyPI's JSON pages, Packagist's metadata and advisory
 * lookup, and OSV.dev for npm advisories. Only a package's name (and an exact version, when the command pinned one) leaves
 * this server: no project name, path, file or key. CodeWorks runs nothing to look a package up: these are plain HTTPS reads
 * of public metadata, each with a time limit and a size limit, and nothing is installed or downloaded but that metadata.
 *
 * A reply can say a package exists (with when it was first published and the advisories for the version looked at), that it
 * doesn't, or that it couldn't be checked. "Couldn't check" is never "fine": the caller says so, and the owner decides what
 * it does (let it go with a line, or ask).
 */

export type Lookup =
  | {
    state: 'found'; createdAt: number | null; version: string | null; advisories: string[]; notes: string[];
    /** Packagist only: the highest plain release (1.2.3, no pre-release) in its list, for Dependency updates' "newest"; `version` stays
     *  the list's first entry (what an install gets). Null when it lists no plain release. */
    newestRelease?: string | null;
  }
  | { state: 'missing'; why: string }
  | { state: 'error'; why: string };

export interface FetchReply { status: number; text: string | null; tooBig?: boolean }
/** How the readers fetch (a test gives canned replies; nothing in the tests reaches the network). */
export type Fetcher = (url: string, init?: { method?: 'GET' | 'POST'; body?: string; signal?: AbortSignal }) => Promise<FetchReply>;

/** One fetch's time limit. */
export const FETCH_MS = 6_000;
/** The most of a reply read; a bigger record is not read whole (with an exact version it is checked by that version alone;
 * without one it can't be checked, except that Dependency updates reads an npm package's newest version from its small
 * /latest record: see LookupOptions). */
export const MAX_REPLY_BYTES = 2 * 1024 * 1024;
const USER_AGENT = 'CodeWorks-package-check/1 (looks up package names only)';

/** The real fetcher: HTTPS GET or POST, with a time limit and a size limit (the rest of a too-big reply is never read). */
export const httpFetcher: Fetcher = async (url, init = {}) => {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), FETCH_MS);
  const stop = () => ac.abort();
  if (init.signal?.aborted) ac.abort();
  init.signal?.addEventListener('abort', stop, { once: true });
  try {
    // No redirects: a registry that sends this request elsewhere is not followed (it counts as "could not check").
    const r = await fetch(url, {
      method: init.method ?? 'GET', signal: ac.signal, redirect: 'error',
      headers: { 'user-agent': USER_AGENT, accept: 'application/json', ...(init.body ? { 'content-type': 'application/json' } : {}) },
      ...(init.body ? { body: init.body } : {}),
    });
    if (!r.body) return { status: r.status, text: '' };
    const reader = r.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_REPLY_BYTES) { await reader.cancel().catch(() => undefined); return { status: r.status, text: null, tooBig: true }; }
      chunks.push(value);
    }
    return { status: r.status, text: Buffer.concat(chunks).toString('utf8') };
  } finally { clearTimeout(timer); init.signal?.removeEventListener('abort', stop); }
};

const json = (t: string | null): Record<string, unknown> | null => {
  if (t === null) return null;
  try { const v = JSON.parse(t); return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null; } catch { return null; }
};
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const time = (v: unknown): number | null => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : null; };
const ids = (list: unknown, max = 10): string[] => (Array.isArray(list) ? list : []).map((v) => obj(v).id).filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 40)).slice(0, max);
const errWhy = (e: unknown): string => ((e as Error)?.name === 'AbortError' ? 'the registry did not answer in time' : 'the registry could not be reached');

/** How a caller wants a lookup read. */
export interface LookupOptions {
  /** npm only, with no exact version: when the full record is too large to read, take the newest version from npm's small
   * /latest record (age not read). Dependency updates only wants the newest version, so it sets this. The New-package check
   * never does: a made-up package pushed over the size limit would then pass with its age unread instead of going through
   * the owner's could-not-check setting. */
  newestWhenTooBig?: boolean;
  /** Skip a kept answer and ask the registry again (Dependency updates' check, which promises the newest release now); the
   * answer is still kept. */
  fresh?: boolean;
}

async function npm(ref: PackageRef, get: Fetcher, opts: LookupOptions): Promise<Lookup> {
  const path = ref.name.startsWith('@') ? `@${encodeURIComponent(ref.name.slice(1))}` : encodeURIComponent(ref.name);
  const r = await get(`https://registry.npmjs.org/${path}`);
  if (r.status === 404) return { state: 'missing', why: 'npm has no package by that name' };
  if (r.status !== 200) return { state: 'error', why: `npm answered ${r.status}` };
  let createdAt: number | null = null;
  let latest: string | null = null;
  const notes: string[] = [];
  if (r.tooBig) {
    if (!ref.version) {
      if (!opts.newestWhenTooBig) return { state: 'error', why: 'its npm record is too large to read, and no exact version is named to check instead' };
      // Popular packages (typescript, react, @types/node) have records over the size limit: their newest release is read from
      // npm's small record of the latest version instead.
      const l = await get(`https://registry.npmjs.org/${path}/latest`);
      const v = l.status === 200 ? json(l.text)?.version : undefined;
      if (typeof v !== 'string' || !v) return { state: 'error', why: 'its npm record is too large to read, and its newest version could not be read on its own either' };
      latest = v.slice(0, 60);
    }
    notes.push('its registry record is too large to read whole: its age was not read');
  } else {
    const doc = json(r.text);
    if (!doc) return { state: 'error', why: 'npm answered something that is not a package record' };
    const t = obj(doc.time);
    if (t.unpublished) return { state: 'missing', why: 'it was unpublished from npm' };
    createdAt = time(t.created);
    const tag = obj(doc['dist-tags']).latest;
    latest = typeof tag === 'string' ? tag.slice(0, 60) : null;
  }
  const version = ref.version ?? latest;
  let advisories: string[] = [];
  if (version) {
    const q = await get('https://api.osv.dev/v1/query', { method: 'POST', body: JSON.stringify({ version, package: { name: ref.name, ecosystem: 'npm' } }) });
    if (q.status === 200) advisories = ids(json(q.text)?.vulns);
    else notes.push('its advisories could not be checked (OSV.dev did not answer)');
  } else notes.push('its advisories were not checked (no version to check)');
  return { state: 'found', createdAt, version, advisories, notes };
}

async function pypi(ref: PackageRef, get: Fetcher): Promise<Lookup> {
  const r = await get(`https://pypi.org/pypi/${encodeURIComponent(ref.name)}/json`);
  if (r.status === 404) return { state: 'missing', why: 'PyPI has no package by that name' };
  if (r.status !== 200) return { state: 'error', why: `PyPI answered ${r.status}` };
  const notes: string[] = [];
  let createdAt: number | null = null;
  let latest: string | null = null;
  let advisories: string[] = [];
  if (r.tooBig) {
    if (!ref.version) return { state: 'error', why: 'its PyPI record is too large to read, and the command names no exact version to check instead' };
    notes.push('its registry record is too large to read whole: its age was not read');
  } else {
    const doc = json(r.text);
    if (!doc) return { state: 'error', why: 'PyPI answered something that is not a package record' };
    for (const files of Object.values(obj(doc.releases))) {
      for (const f of Array.isArray(files) ? files : []) {
        const t = time(obj(f).upload_time_iso_8601);
        if (t !== null && (createdAt === null || t < createdAt)) createdAt = t;
      }
    }
    const v = obj(doc.info).version;
    latest = typeof v === 'string' ? v.slice(0, 60) : null;
    advisories = ids(doc.vulnerabilities);
  }
  if (ref.version && ref.version !== latest) {
    const q = await get(`https://pypi.org/pypi/${encodeURIComponent(ref.name)}/${encodeURIComponent(ref.version)}/json`);
    if (q.status === 200) advisories = ids(json(q.text)?.vulnerabilities);
    else if (q.status === 404) notes.push(`PyPI has no version ${ref.version} of it`);
    else notes.push('its advisories could not be checked for that version');
  }
  return { state: 'found', createdAt, version: ref.version ?? latest, advisories, notes };
}

async function packagist(ref: PackageRef, get: Fetcher): Promise<Lookup> {
  const [vendor, name] = ref.name.split('/');
  const r = await get(`https://repo.packagist.org/p2/${encodeURIComponent(vendor)}/${encodeURIComponent(name)}.json`);
  if (r.status === 404) return { state: 'missing', why: 'Packagist has no package by that name' };
  if (r.status !== 200) return { state: 'error', why: `Packagist answered ${r.status}` };
  const doc = json(r.text);
  if (!doc) return { state: 'error', why: 'Packagist answered something that is not a package record' };
  let createdAt: number | null = null;
  const versions = obj(doc.packages)[ref.name];
  for (const v of Array.isArray(versions) ? versions : []) {
    const t = time(obj(v).time);
    if (t !== null && (createdAt === null || t < createdAt)) createdAt = t;
  }
  const first = Array.isArray(versions) ? obj(versions[0]).version : undefined;
  // The list is newest first with pre-releases included, so its first entry can be a 3.0.0-RC1 while 2.5.0 is the newest release.
  let newestRelease: string | null = null, best: [number, number, number] | null = null;
  for (const v of Array.isArray(versions) ? versions.slice(0, 2000) : []) {
    const ver = obj(v).version;
    const p = typeof ver === 'string' ? parts(ver) : null;
    if (p && (!best || (p[0] - best[0] || p[1] - best[1] || p[2] - best[2]) > 0)) { best = p; newestRelease = (ver as string).slice(0, 60); }
  }
  const notes: string[] = [];
  const a = await get(`https://packagist.org/api/security-advisories/?packages[]=${encodeURIComponent(ref.name)}`);
  if (a.status === 200) {
    const list = obj(obj(json(a.text)).advisories)[ref.name];
    const n = Array.isArray(list) ? list.length : 0;
    // Packagist lists advisories for some versions; which versions is a constraint this check doesn't read, so it is a note.
    notes.push(n ? `Packagist lists ${n} security ${n === 1 ? 'advisory' : 'advisories'} for some of its versions (not checked against the one you get)` : 'Packagist lists no security advisories for it');
  } else notes.push('its advisories could not be checked (Packagist did not answer)');
  return { state: 'found', createdAt, version: ref.version ?? (typeof first === 'string' ? first.slice(0, 60) : null), advisories: [], notes, newestRelease };
}

/** How long an answer is kept: a found package a day, a missing one an hour; a failed lookup is never kept. */
export const KEEP_FOUND_MS = 24 * 3600_000;
export const KEEP_MISSING_MS = 3600_000;
const CACHE_KEY = 'package-check:cache';
const CACHE_MAX = 2000;
/** The cache is kept in memory and written back to CodeWorks' store at most this often (one write, not one per lookup). */
const WRITE_BACK_MS = 60_000;

type CacheEntry = { at: number; result: Lookup };
const caches = new WeakMap<Ctx, { map: Map<string, CacheEntry>; timer: NodeJS.Timeout | null }>();
function cacheOf(ctx: Ctx) {
  let c = caches.get(ctx);
  if (!c) {
    const saved = ctx.kv.get<Record<string, CacheEntry>>(CACHE_KEY, {});
    const map = new Map<string, CacheEntry>();
    if (saved && typeof saved === 'object') for (const [k, v] of Object.entries(saved)) if (v && typeof v.at === 'number' && v.result) map.set(k, v);
    c = { map, timer: null };
    caches.set(ctx, c);
  }
  return c;
}
/** Write the cache back now (tests, and the timer). */
export function flushCache(ctx: Ctx): void {
  const c = caches.get(ctx);
  if (!c) return;
  if (c.timer) { clearTimeout(c.timer); c.timer = null; }
  ctx.kv.set(CACHE_KEY, Object.fromEntries(c.map));
}
/** Forget the cache (tests). */
export function clearCache(ctx: Ctx): void { caches.delete(ctx); ctx.kv.set(CACHE_KEY, {}); }

/** Look one package up (cached in CodeWorks' own memory and store, never in the project). Never throws. */
export async function lookup(ctx: Ctx, ref: PackageRef, get: Fetcher = httpFetcher, now = Date.now(), signal?: AbortSignal, opts: LookupOptions = {}): Promise<Lookup> {
  // A lookup read with newestWhenTooBig is cached apart, so its answer never reaches a caller that did not ask for it.
  const key = `${refKey(ref)}@${ref.version ?? ''}${opts.newestWhenTooBig ? '#newest' : ''}`;
  const c = cacheOf(ctx);
  const hit = c.map.get(key);
  if (!opts.fresh && hit && now - hit.at < (hit.result.state === 'found' ? KEEP_FOUND_MS : KEEP_MISSING_MS)) return hit.result;
  const fetchWith: Fetcher = (url, init = {}) => get(url, { ...init, ...(signal ? { signal } : {}) });
  let result: Lookup;
  try {
    if (signal?.aborted) throw Object.assign(new Error('late'), { name: 'AbortError' });
    result = ref.ecosystem === 'npm' ? await npm(ref, fetchWith, opts) : ref.ecosystem === 'pypi' ? await pypi(ref, fetchWith) : await packagist(ref, fetchWith);
  } catch (e) { result = { state: 'error', why: errWhy(e) }; }
  if (result.state !== 'error') {
    c.map.delete(key);
    c.map.set(key, { at: now, result });
    while (c.map.size > CACHE_MAX) c.map.delete(c.map.keys().next().value as string);
    if (!c.timer) { c.timer = setTimeout(() => flushCache(ctx), WRITE_BACK_MS); c.timer.unref?.(); }
  }
  return result;
}
