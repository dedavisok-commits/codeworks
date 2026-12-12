import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { PROXY_SECRET } from '../../src/config.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { normalizeHook } from '../../src/lib/normalize.js';
import { applyEvent, newSession } from '../../src/lib/state.js';
import { featureOn, loadFeatures, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { MAX_BYTES, STATUS_URL, failureKind, fetchStatus, parseSummary, readCapped, type FetchFn, type FetchResponse } from '../../src/features/claude-status/status.js';
import { KEEP_MS, RECENT_MS, StatusReader, reasons, statusReader } from '../../src/features/claude-status/service.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// Is it me or the service?: what a failure points at, the shape of Anthropic's public status page, the one cached
// read, and the feature end to end through the loader. A test never reaches the real page: fetch is always a fake.

const comp = (name: string, status = 'operational', id = name.toLowerCase().replace(/\W+/g, '')) => ({ id, name, status });
/** A summary as Statuspage draws it (the fields this reads, plus ones it ignores). */
const summary = (o: { components?: unknown[]; incidents?: unknown[] } = {}) => ({
  page: { id: 'x', name: 'Claude' }, status: { indicator: 'none', description: 'All Systems Operational' },
  components: o.components ?? [comp('claude.ai'), comp('Claude API (api.anthropic.com)'), comp('Claude Code')],
  incidents: o.incidents ?? [],
});
const incident = (o: Record<string, unknown> = {}) => ({
  name: 'Elevated errors on Claude Code', status: 'investigating', impact: 'minor', started_at: '2026-11-02T14:02:00.000Z',
  components: [{ id: 'claudecode', name: 'Claude Code' }], ...o,
});
const NOW = Date.UTC(2026, 10, 2, 15, 0);
const textOf = (body: unknown) => (typeof body === 'string' ? body : JSON.stringify(body));
const response = (body: unknown, o: { ok?: boolean } = {}): FetchResponse => ({ ok: o.ok ?? true, status: o.ok === false ? 503 : 200, headers: { get: () => null }, arrayBuffer: async () => Buffer.from(textOf(body)) });
const fake = (body: unknown, o: { ok?: boolean } = {}): FetchFn => async () => response(body, o);
/** A response that streams `chunks` (counting how many were pulled, and whether it was cancelled). */
const streamed = (chunks: Uint8Array[], headers: Record<string, string> = {}) => {
  const state = { pulled: 0, cancelled: false };
  const res: FetchResponse = {
    ok: true, status: 200, headers: { get: (n) => headers[n.toLowerCase()] ?? null },
    body: { getReader: () => ({ read: async () => (state.pulled < chunks.length ? { done: false, value: chunks[state.pulled++] } : { done: true }), cancel: async () => { state.cancelled = true; } }) },
  };
  return { res, state };
};

describe('what a failure points at', () => {
  it('the service for overloaded, server_error, unknown, an unlisted name or no name; the account for plan, billing and sign-in; neither for the rest', () => {
    for (const t of ['overloaded', 'server_error', 'unknown', 'a_new_kind', undefined]) expect(failureKind(t), String(t)).toBe('service');
    for (const t of ['rate_limit', 'billing_error', 'authentication_failed', 'oauth_org_not_allowed', 'account_on_hold']) expect(failureKind(t), t).toBe('account');
    for (const t of ['invalid_request', 'model_not_found', 'max_output_tokens', 'cloud_credential_error']) expect(failureKind(t), t).toBe('none');
  });
});

describe('Anthropic\'s status page', () => {
  it('nothing wrong: ok', () => {
    expect(parseSummary(summary(), NOW)).toEqual({ state: 'ok', title: '', since: null, checkedAt: NOW });
  });

  it('an open incident that lists Claude Code or the Claude API: a problem, with the incident\'s own title and start', () => {
    const a = parseSummary(summary({ incidents: [incident()] }), NOW);
    expect(a).toEqual({ state: 'problem', title: 'Elevated errors on Claude Code', since: Date.parse('2026-11-02T14:02:00.000Z'), checkedAt: NOW });
    const api = parseSummary(summary({ incidents: [incident({ name: 'API timeouts', components: [{ id: 'x', name: 'Claude API (api.anthropic.com)' }] })] }), NOW);
    expect(api).toMatchObject({ state: 'problem', title: 'API timeouts' });
  });

  it('an incident about another product, or one already resolved, is not a problem for this', () => {
    expect(parseSummary(summary({ incidents: [incident({ components: [{ id: 'c', name: 'claude.ai' }] })] }), NOW).state).toBe('ok');
    expect(parseSummary(summary({ incidents: [incident({ status: 'resolved' })] }), NOW).state).toBe('ok');
    expect(parseSummary(summary({ incidents: [incident({ status: 'postmortem' })] }), NOW).state).toBe('ok');
  });

  it('a Claude Code component that is not operational, with no incident listed: a problem, named by the component', () => {
    const a = parseSummary(summary({ components: [comp('claude.ai'), comp('Claude API (api.anthropic.com)'), comp('Claude Code', 'degraded_performance')] }), NOW);
    expect(a).toEqual({ state: 'problem', title: 'Claude Code: degraded performance', since: null, checkedAt: NOW });
    expect(parseSummary(summary({ components: [comp('claude.ai', 'major_outage'), comp('Claude API (api.anthropic.com)'), comp('Claude Code')] }), NOW).state).toBe('ok');
  });

  it('a renamed or removed component is unknown, never ok: both Claude Code and the Claude API must be listed', () => {
    expect(parseSummary(summary({ components: [comp('claude.ai')] }), NOW).state).toBe('unknown');
    expect(parseSummary(summary({ components: [comp('claude.ai'), comp('Claude Code')] }), NOW).state).toBe('unknown');
    expect(parseSummary(summary({ components: [comp('claude.ai'), comp('Claude API (api.anthropic.com)')] }), NOW).state).toBe('unknown');
    expect(parseSummary(summary({ components: [comp('claude.ai'), comp('Claude Agent'), comp('Anthropic API')] }), NOW).state).toBe('unknown');
    expect(parseSummary(summary({ components: [comp('Claude Code'), comp('Claude API')] }), NOW).state).toBe('ok');
  });

  it('a changed shape is unknown, never ok', () => {
    for (const bad of [null, 'html', [], {}, { components: [] }, { incidents: [] }, summary({ components: ['x'] }), summary({ components: [{ name: 'Claude Code' }] }),
      summary({ incidents: [5] }), summary({ incidents: [{ status: 'investigating' }] }), { components: {}, incidents: {} }]) {
      expect(parseSummary(bad, NOW).state, JSON.stringify(bad)).toBe('unknown');
    }
  });

  it('the incident\'s text is cut and stripped of control characters; a bad start time is no time', () => {
    const a = parseSummary(summary({ incidents: [incident({ name: `Bad\u0000\u001b[31m ${'x'.repeat(300)}`, started_at: 'soon' })] }), NOW);
    expect(a.title.length).toBeLessThanOrEqual(140);
    expect(a.title).not.toMatch(/[\u0000-\u001f]/);
    expect(a.since).toBeNull();
  });
});

describe('the one read', () => {
  it('a plain GET of the one address: only an Accept header, a time limit, no redirect followed', async () => {
    let seen: { url: string; init: Parameters<FetchFn>[1] } | null = null;
    const f: FetchFn = async (url, init) => { seen = { url, init }; return response(summary()); };
    expect((await fetchStatus(f, NOW)).state).toBe('ok');
    expect(seen!.url).toBe(STATUS_URL);
    expect(STATUS_URL).toBe('https://status.claude.com/api/v2/summary.json');
    expect(Object.keys(seen!.init.headers)).toEqual(['accept']); // the library adds its own defaults (a user agent); nothing else of ours
    expect(seen!.init.redirect).toBe('error');
    expect(seen!.init.signal).toBeInstanceOf(AbortSignal);
  });

  it('a failure of any kind is unknown: an error status, an exception, text that is not JSON, a page too large', async () => {
    expect((await fetchStatus(fake(summary(), { ok: false }), NOW)).state).toBe('unknown');
    expect((await fetchStatus(async () => { throw new Error('ECONNRESET'); }, NOW)).state).toBe('unknown');
    expect((await fetchStatus(fake('<html>maintenance</html>'), NOW)).state).toBe('unknown');
    expect((await fetchStatus(fake('x'.repeat(MAX_BYTES + 1)), NOW)).state).toBe('unknown');
  });

  it('the size cap is counted in bytes as they arrive: a declared length over it is refused unread, a stream is cancelled past it', async () => {
    const big = streamed([new Uint8Array(100)], { 'content-length': String(MAX_BYTES + 1) });
    await expect(readCapped(big.res)).rejects.toThrow('too big');
    expect(big.state.pulled).toBe(0);
    // no length declared, many chunks: stops at the cap, never reads on, and cancels
    const chunks = Array.from({ length: 50 }, () => new Uint8Array(100 * 1024));
    const stream = streamed(chunks);
    await expect(readCapped(stream.res)).rejects.toThrow('too big');
    expect(stream.state.pulled).toBe(11); // 11 x 100 KB passes 1 MB
    expect(stream.state.cancelled).toBe(true);
    // multi-byte text: the cap counts bytes, not characters
    const wide = streamed([new TextEncoder().encode('é'.repeat(MAX_BYTES / 2 + 1))]);
    await expect(readCapped(wide.res)).rejects.toThrow('too big');
    // a good small streamed body is read whole
    const ok = streamed([new TextEncoder().encode('{"a":'), new TextEncoder().encode('1}')]);
    expect(await readCapped(ok.res)).toBe('{"a":1}');
    expect((await fetchStatus(async () => streamed(chunks).res, NOW)).state).toBe('unknown');
  });

  it('under test the real page is never read', async () => {
    expect((await fetchStatus(undefined, NOW)).state).toBe('unknown');
  });

  it('is kept a minute (failures too), and two askers at once share one request', async () => {
    let n = 0;
    let t = 0;
    const r = new StatusReader(async () => { n++; return response(summary()); }, () => t);
    await Promise.all([r.read(), r.read(), r.read()]);
    expect(n).toBe(1);
    t = KEEP_MS - 1;
    await r.read();
    expect(n).toBe(1);
    t = KEEP_MS;
    await r.read();
    expect(n).toBe(2);
    let m = 0;
    const bad = new StatusReader(async () => { m++; throw new Error('down'); }, () => t);
    await bad.read(); await bad.read();
    expect(m).toBe(1);
  });
});

describe('which failures count', () => {
  const fail = (type: string | undefined) => {
    const s = newSession('s', {}, 0);
    applyEvent(s, { ...normalizeHook({ hook_event_name: 'StopFailure', session_id: 's', ...(type !== undefined ? { error: type } : {}) }, [], 1000), id: 1 });
    return s;
  };

  it('a StopFailure keeps Claude Code\'s typed name; a message (a box session) or nothing keeps none', () => {
    expect(fail('overloaded').lastError).toMatchObject({ type: 'overloaded' });
    expect(fail('rate_limit').lastError?.type).toBe('rate_limit');
    expect(fail('API Error: 529 {"type":"overloaded_error"}').lastError?.type).toBeUndefined();
    expect(fail(undefined).lastError?.type).toBeUndefined();
    // a failed tool is no typed error
    const s = newSession('s', {}, 0);
    applyEvent(s, { ...normalizeHook({ hook_event_name: 'PostToolUseFailure', session_id: 's', tool_name: 'Bash', error: 'overloaded' }, [], 1000), id: 1 });
    expect(s.lastError?.type).toBeUndefined();
  });

  it('reasons: a failed session by its name, a retrying sign as the service, test and down sessions left out, one session when asked', () => {
    const view = (id: string, status: string, extra: Record<string, unknown> = {}) => ({ id, status, since: 100, ...extra });
    const now = 10_000_000;
    const err = (type: string | undefined, at = now - 1000) => ({ message: 'x', at, ...(type ? { type } : {}) });
    const sessions = [
      view('a', 'failed', { lastError: err('overloaded') }),
      view('b', 'failed', { lastError: err('rate_limit') }),
      view('c', 'working'),
      view('d', 'failed', { lastError: err(undefined), test: true }),
      view('e', 'failed', { lastError: err(undefined), hostDown: true }),
      view('f', 'idle'),
    ];
    const ctx = { sessions: { list: () => sessions }, snapshot: { stuck: { sessions: { c: [{ kind: 'retrying', since: 7 }], f: [{ kind: 'quiet' }] } } } } as never;
    expect(reasons(ctx, undefined, now).map((w) => `${w.session}:${w.kind}:${w.why}`)).toEqual(['a:service:failed', 'b:account:failed', 'c:service:retrying']);
    expect(reasons(ctx, 'b', now)).toEqual([{ session: 'b', kind: 'account', why: 'failed', at: now - 1000, type: 'rate_limit' }]);
    expect(reasons(ctx, 'c', now)[0]).toMatchObject({ at: 7 });
    expect(reasons(ctx, 'zzz', now)).toEqual([]);
  });

  it('a stale error never decides the line for a different failure (a crash, a failed restart, an agent list) and an old one counts for nothing', () => {
    const now = 10_000_000;
    const failed = (lastError: unknown, since: number) => ({ sessions: { list: () => [{ id: 'a', status: 'failed', since, lastError }] }, snapshot: {} }) as never;
    // the session failed again at 5000 for another reason; its lastError (overloaded) is from before that
    expect(reasons(failed({ message: 'x', at: 4000, type: 'overloaded' }, 5000), undefined, now)).toEqual([]);
    // the error is what ended it (at or after the status change)
    expect(reasons(failed({ message: 'x', at: now - 100, type: 'overloaded' }, now - 100), undefined, now)).toHaveLength(1);
    // older than 30 minutes: nothing to look up
    expect(reasons(failed({ message: 'x', at: now - RECENT_MS - 1, type: 'overloaded' }, now - RECENT_MS - 1), undefined, now)).toEqual([]);
    expect(reasons(failed({ message: 'x', at: now - RECENT_MS, type: 'overloaded' }, now - RECENT_MS), undefined, now)).toHaveLength(1);
  });
});

describe('the feature, end to end', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let restore: () => void;
  const reads = vi.fn();
  const auth = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' });
  const get = (url: string) => app.inject({ method: 'GET', url, headers: auth() });
  const ids = { ok: crypto.randomUUID(), over: crypto.randomUUID(), limit: crypto.randomUUID(), retry: crypto.randomUUID() };
  let body: unknown = summary();

  beforeAll(async () => {
    t = makeCtx();
    restore = setEditionForTests('home');
    setViaApacheForTests((r) => (r as unknown as { headers?: Record<string, string> }).headers?.['x-test-via'] === 'apache');
    statusReader(t.ctx, async (url, init) => { reads(url, init); return response(body); });
    const f = await loadFeatures(t.ctx);
    expect(f.problems).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    await startFeatureServices(t.ctx);
    const start = (id: string) => t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: '/tmp' } });
    for (const id of Object.values(ids)) start(id);
    const fail = (id: string, error: string) => t.ctx.sessions.ingest(normalizeHook({ hook_event_name: 'StopFailure', session_id: id, cwd: '/tmp', error }, [], Date.now()));
    fail(ids.over, 'overloaded');
    fail(ids.limit, 'rate_limit');
  });
  afterAll(async () => { setViaApacheForTests(null); await stopFeatures(); restore(); await app.close(); await t.cleanup(); });

  it('is on at home and in clean (a plain read, after a failure only)', () => { expect(featureOn('claude-status')).toBe(true); });

  it('a session that did not fail: nothing to say, and nothing read', async () => {
    const r = await get(`/api/claude-status?session=${ids.ok}`);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ kind: 'none', status: null, failedAt: null, errorType: null });
    expect(reads).not.toHaveBeenCalled();
  });

  it('a failure about the account says so and never asks the page', async () => {
    expect((await get(`/api/claude-status?session=${ids.limit}`)).json()).toEqual({ kind: 'account', status: null, failedAt: expect.any(Number), errorType: 'rate_limit' });
    expect(reads).not.toHaveBeenCalled();
  });

  it('an overloaded failure asks the page once, whoever asks, and says what it reports', async () => {
    body = summary({ incidents: [incident()] });
    const r = (await get(`/api/claude-status?session=${ids.over}`)).json();
    expect(r).toMatchObject({ kind: 'service', status: { state: 'problem', title: 'Elevated errors on Claude Code' } });
    await get('/api/claude-status');
    await get(`/api/claude-status?session=${ids.over}`);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(reads.mock.calls[0][0]).toBe(STATUS_URL);
  });

  it('all sessions at once: the service wins over the account; a retrying sign counts as the service', async () => {
    expect((await get('/api/claude-status')).json().kind).toBe('service');
    (t.ctx.snapshot as { stuck?: unknown }).stuck = { at: 1, sessions: { [ids.retry]: [{ kind: 'retrying', text: 'x', since: 1, key: 'k' }] } };
    t.ctx.sessions.get(ids.retry)!.status = 'working';
    expect((await get(`/api/claude-status?session=${ids.retry}`)).json().kind).toBe('service');
  });

  it('has settings (none to set), so Settings › Features can show its card: read and saved without a complaint', async () => {
    const put = (payload: unknown) => app.inject({ method: 'PUT', url: '/api/features/claude-status/settings', headers: auth(), payload: payload as object });
    const r = await get('/api/features/claude-status/settings');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ value: {} });
    expect((await put({})).statusCode).toBe(200);
  });

  it('a session id that is not text is refused', async () => {
    expect((await get('/api/claude-status?session=a&session=b')).statusCode).toBe(400);
    expect((await get(`/api/claude-status?session=${'x'.repeat(100)}`)).statusCode).toBe(400);
  });

  it('is behind the login', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/claude-status', headers: { 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' } })).statusCode).toBe(401);
  });

  it('off: its route answers the marked 404 and nothing is read', async () => {
    expect((await app.inject({ method: 'PUT', url: '/api/features', headers: auth(), payload: { id: 'claude-status', on: false } })).statusCode).toBe(200);
    const before = reads.mock.calls.length;
    const r = await get(`/api/claude-status?session=${ids.over}`);
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('claude-status');
    expect(reads.mock.calls.length).toBe(before);
    await app.inject({ method: 'PUT', url: '/api/features', headers: auth(), payload: { id: 'claude-status', on: true } });
  });
});
