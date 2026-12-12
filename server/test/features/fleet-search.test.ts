import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { featureOn, loadFeatures, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { BODY_MAX, kindOf, stepBody } from '../../src/features/fleet-search/build.js';
import { catchUp, indexerIdle, indexerState } from '../../src/features/fleet-search/indexer.js';
import { parseInput, phrase } from '../../src/features/fleet-search/query.js';
import { setRetentionSource } from '../../src/lib/retention.js';
import { DONE_KEY, ERASED_KEY, ROWS, TEXT, addRows, eraseProjectRows, migrate, pruneErased, pruneIndex, rowCount } from '../../src/features/fleet-search/store.js';
import { feature } from '../../src/features/fleet-search/index.js';
import { makeCtx, type TestCtx } from '../testctx.js';
import { browserHeaders, setFeature, viaTestHeader } from '../helpers/featureSwitch.js';

// Fleet search: a masked full-text index of the steps sessions took (commands, files, searches), kept from CodeWorks'
// own event record. What is indexed and what never is (secrets, key files, other boxes, sessions outside a
// project); the person-only route; hidden rows counted; the backfill carries on after a restart; prune and erase take both
// tables; off: the marked 404 and nothing indexed; a 1 MB command is handled quickly.

const KEY = 'sk-ant-api03-' + 'Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb7cDe0fGh3iJk6lMn9oPq2rSt5uVw8xYz';

describe('the masked text', () => {
  it('keeps the tool and the fields that say what a step acted on, masks keys, strips address queries, never keeps file text', () => {
    const b = stepBody('Bash', { command: `curl -H "x-api-key: ${KEY}" https://example.com/api?token=abc123`, description: 'Call the API', content: 'never' });
    expect(b).toMatch(/^Bash\n/);
    expect(b).toContain('Call the API');
    expect(b).toContain('https://example.com/api');
    expect(b).not.toContain('token=abc123');
    expect(b).not.toContain('sk-ant-a');
    expect(stepBody('Write', { file_path: '/p/a.txt', content: 'SECRET TEXT' })).not.toContain('SECRET TEXT');
  });

  it('is cut to whole lines', () => {
    const b = stepBody('Bash', { command: Array.from({ length: 400 }, (_, i) => `echo line ${i}`).join('\n') });
    expect(b.length).toBeLessThanOrEqual(BODY_MAX + 2);
    expect(b.split('\n').every((l) => l === '…' || /^(Bash|echo line \d+)$/.test(l))).toBe(true);
  });

  it('kinds', () => {
    expect([kindOf('Bash'), kindOf('Edit'), kindOf('Grep'), kindOf('WebFetch'), kindOf('mcp__x__y')]).toEqual(['command', 'file', 'search', 'web', 'other']);
  });

  it('reads a 1 MB command quickly (nothing runs a regex over the whole of it)', () => {
    const huge = 'x'.repeat(500_000) + '\n' + 'y '.repeat(250_000);
    const started = Date.now();
    stepBody('Bash', { command: huge, description: huge });
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it('search words are one phrase: quotes cannot change the search', () => {
    expect(phrase('a "b" OR c')).toBe('"a ""b"" OR c"');
  });
});

describe('store', () => {
  it('prune: past the keeping time, events the record no longer has, and the oldest past the cap; erase by project', () => {
    const t = makeCtx();
    migrate(t.ctx.db);
    migrate(t.ctx.db); // twice is fine
    const now = Date.now();
    const ids = [1, 2, 3, 4, 5].map((i) => t.ctx.events.add({ ts: now - (i === 1 ? 40 * 86_400_000 : 0), session_id: 'S', project: 'p', agent: 'main', kind: 'post_tool_use', summary: '', payload: {} }).id);
    const row = (id: number, project: string) => ({ eventId: id, ts: id === ids[0] ? now - 40 * 86_400_000 : now, session: 'S', project, folder: project, kind: 'command' as const, tool: 'Bash', label: 'l', failed: false, body: `Bash\nnpm run build ${id}` });
    expect(addRows(t.ctx.db, ids.map((id, i) => row(id, i === 4 ? '/srv/other' : '/srv/demo')))).toBe(5);
    expect(addRows(t.ctx.db, [row(ids[1], '/srv/demo')])).toBe(0);
    expect(pruneIndex(t.ctx.db, now)).toBe(1);
    t.ctx.db.prepare('DELETE FROM events WHERE id = ?').run(ids[1]);
    t.ctx.db.prepare('DELETE FROM events WHERE id < ?').run(ids[2]);
    expect(pruneIndex(t.ctx.db, now)).toBe(1);
    expect(pruneIndex(t.ctx.db, now, 30, 2)).toBe(1);
    expect(rowCount(t.ctx.db)).toBe(2);
    expect(eraseProjectRows(t.ctx.db, '/srv/demo')).toBe(1);
    expect(rowCount(t.ctx.db)).toBe(1);
    expect((t.ctx.db.prepare(`SELECT COUNT(*) AS n FROM ${TEXT}`).get() as { n: number }).n).toBe(1);
    void t.cleanup();
  });

  it('declares its store per project, with an erase and an (empty) export', async () => {
    const st = feature.stores![0];
    expect(st.perProject).toBe(true);
    if (!st.perProject) return;
    const t = makeCtx();
    migrate(t.ctx.db);
    expect(await st.exportProject(t.ctx, '/srv/demo')).toEqual([]);
    await st.eraseProject(t.ctx, '/srv/demo');
    await t.cleanup();
  });
});

describe('the feature, end to end', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let restore: () => void;
  let tmp: string;
  let proj: string;
  let outside: string;
  const sid = crypto.randomUUID();
  const hiddenSid = crypto.randomUUID();
  const q = (s: string) => encodeURIComponent(s);
  const ask = (url: string) => app.inject({ method: 'GET', url, headers: browserHeaders(t) });
  const ev = (session: string, cwd: string, tool: string, input: Record<string, unknown>, kind = 'post_tool_use', host?: string) =>
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: session, project: 'demo', agent: 'main', kind, summary: '', payload: { cwd, tool_name: tool, tool_input: input }, ...(host ? { host } : {}) });
  const find = async (words: string, extra = '') => (await ask(`/api/fleet-search?q=${q(words)}${extra}`)).json() as { hits: Array<{ label: string; session: string; kind: string; project: string; hidden?: boolean }>; hidden: number; error?: string };
  const settle = async () => { await new Promise((r) => setTimeout(r, 30)); await indexerIdle(); await catchUp(t.ctx); };

  beforeAll(async () => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwfleet-')));
    const root = path.join(tmp, 'www');
    proj = path.join(root, 'demo');
    outside = path.join(tmp, 'elsewhere');
    for (const d of [proj, outside]) fs.mkdirSync(path.join(d, '.git'), { recursive: true });
    t = makeCtx([root]);
    restore = setEditionForTests('home');
    setViaApacheForTests(viaTestHeader);
    const f = await loadFeatures(t.ctx);
    expect(f.problems).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
  });
  afterAll(async () => { setViaApacheForTests(null); await stopFeatures(); restore(); await app.close(); await t.cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });

  it('off: the marked 404, and nothing is indexed', async () => {
    expect(featureOn('fleet-search')).toBe(true); // on by default at home
    expect((await setFeature(app, t, 'fleet-search', false)).statusCode).toBe(200);
    const r = await ask(`/api/fleet-search?q=${q('mysqldump')}`);
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('fleet-search');
    ev(sid, proj, 'Bash', { command: 'mysqldump shop > backup.sql' });
    await new Promise((r) => setTimeout(r, 30));
    expect(rowCount(t.ctx.db)).toBe(0);
  });

  it('on: the backfill indexes the steps already in the record, and new steps follow', async () => {
    expect((await setFeature(app, t, 'fleet-search', true)).statusCode).toBe(200);
    await startFeatureServices(t.ctx);
    await settle();
    let a = await find('MYSQLDUMP');
    expect(a.hits).toHaveLength(1);
    expect(a.hits[0]).toMatchObject({ session: sid, kind: 'command', project: proj });
    ev(sid, proj, 'Edit', { file_path: path.join(proj, 'config.php'), old_string: 'a', new_string: 'b' });
    ev(sid, proj, 'Grep', { pattern: 'nginx.conf' }, 'tool_failure');
    await settle();
    a = await find('config.php');
    expect(a.hits[0]).toMatchObject({ kind: 'file' });
    expect((await find('nginx.conf', '&kind=search')).hits).toHaveLength(1);
    expect((await find('nginx.conf', '&kind=command')).hits).toHaveLength(0);
    expect((await find('nginx.conf', `&project=${q('/srv/nope')}`)).hits).toHaveLength(0);
  });

  it('never indexes a secret, a key file, another box, or a session outside a project', async () => {
    ev(sid, proj, 'Bash', { command: `export ANTHROPIC_API_KEY=${KEY} && deploy-now` });
    ev(sid, proj, 'Bash', { command: 'cat .env.production | grep zebrafish' });
    ev(sid, proj, 'Read', { file_path: path.join(proj, 'certs', 'server.key') });
    ev(crypto.randomUUID(), proj, 'Bash', { command: 'echo giraffe-four' }, 'post_tool_use', 'otherbox');
    ev(crypto.randomUUID(), outside, 'Bash', { command: 'echo giraffe-five' });
    await settle();
    expect((await find('sk-ant')).hits).toHaveLength(0);
    expect((await find('Ab3dEf6h')).hits).toHaveLength(0);
    const deploy = await find('deploy-now');
    for (const h of deploy.hits) expect(h.label).not.toMatch(/sk-ant/);
    expect((await find('zebrafish')).hits).toHaveLength(0);
    expect((await find('server.key')).hits).toHaveLength(0);
    expect((await find('giraffe')).hits).toHaveLength(0);
    // The index itself (contentless: only its search terms are kept) finds none of them either.
    for (const w of ['sk-ant', 'giraffe', 'zebrafish']) {
      expect(t.ctx.db.prepare(`SELECT rowid FROM ${TEXT} WHERE ${TEXT} MATCH ?`).all(phrase(w))).toEqual([]);
    }
  });

  it('hidden sessions are left out and counted, unless asked for', async () => {
    // Hidden before its step comes in: still indexed, so showing hidden sessions finds it.
    t.ctx.sessions.setHidden(hiddenSid, true);
    ev(hiddenSid, proj, 'Bash', { command: 'make kangaroo' });
    await settle();
    let a = await find('kangaroo');
    expect(a.hits).toHaveLength(0);
    expect(a.hidden).toBe(1);
    a = await find('kangaroo', '&showHidden=1');
    expect(a.hits[0]).toMatchObject({ session: hiddenSid, hidden: true });
  });

  it("is the person's only: a call without the browser's proof is refused", async () => {
    const r = await app.inject({ method: 'GET', url: `/api/fleet-search?q=${q('mysqldump')}`, headers: { cookie: t.cookie } });
    expect(r.statusCode).toBe(403);
    const s = await app.inject({ method: 'GET', url: '/api/fleet-search/status', headers: { cookie: t.cookie } });
    expect(s.statusCode).toBe(403);
  });

  it('refuses short or bad searches', async () => {
    expect((await ask('/api/fleet-search?q=ab')).statusCode).toBe(400);
    expect((await ask(`/api/fleet-search?q=${'x'.repeat(65)}`)).statusCode).toBe(400);
    expect((await ask('/api/fleet-search?q=abc&kind=bogus')).statusCode).toBe(400);
    expect((await ask('/api/fleet-search?q=abc&days=0')).statusCode).toBe(400);
    expect((await ask('/api/fleet-search?q=abc&days=1.5')).statusCode).toBe(400);
    expect((await ask(`/api/fleet-search?q=${q('a"b OR c*')}`)).statusCode).toBe(200);
  });

  it('a choice longer than the keeping time searches as far back as kept, never a refusal', async () => {
    const r = await ask('/api/fleet-search?q=abc&days=31');
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().days).toBe(30);
    setRetentionSource(() => ({ eventsDays: 7 }));
    try {
      expect(parseInput({ q: 'abc', days: '30' }).days).toBe(7);
      expect(parseInput({ q: 'abc', days: '7' }).days).toBe(7);
      expect(parseInput({ q: 'abc', days: '1' }).days).toBe(1);
    } finally { setRetentionSource(null); }
  });

  it('carries on from where it was after a restart, never indexing an event twice', async () => {
    const before = rowCount(t.ctx.db);
    const to = t.ctx.kv.get<number>(DONE_KEY, 0);
    expect(to).toBeGreaterThan(0);
    await stopFeatures();
    ev(sid, proj, 'Bash', { command: 'npm run wombat' });
    await startFeatureServices(t.ctx);
    await settle();
    expect(rowCount(t.ctx.db)).toBe(before + 1);
    expect((await find('wombat')).hits).toHaveLength(1);
  });

  it('"to go" counts the finished and failed steps still to read, not every kind of event in the record', async () => {
    await stopFeatures();
    for (let i = 0; i < 5; i++) ev(sid, proj, 'Bash', { command: `echo other ${i}` }, 'pre_tool_use');
    ev(sid, proj, 'Bash', { command: 'npm run koala' });
    ev(sid, proj, 'Grep', { pattern: 'koala' }, 'tool_failure');
    const st = indexerState(t.ctx);
    expect(st.latest - st.indexedTo).toBeGreaterThanOrEqual(7);
    expect(st.toGo).toBe(2);
    await startFeatureServices(t.ctx);
    await settle();
    expect(indexerState(t.ctx).toGo).toBe(0);
  });

  it('filters before the window: 2,001 matches in one project never hide the one in another', async () => {
    const other = path.join(path.dirname(proj), 'other');
    fs.mkdirSync(path.join(other, '.git'), { recursive: true });
    const now = Date.now();
    const insert = t.ctx.db.transaction(() => {
      for (let i = 0; i < 2001; i++) {
        const id = t.ctx.events.add({ ts: now, session_id: sid, project: 'demo', agent: 'main', kind: 'note', summary: '', payload: {} }).id;
        addRows(t.ctx.db, [{ eventId: id, ts: now, session: sid, project: proj, folder: proj, kind: 'command', tool: 'Bash', label: `Running: platypus ${i}`, failed: false, body: `Bash\nplatypus ${i}` }]);
      }
    });
    insert();
    const otherSid = crypto.randomUUID();
    ev(otherSid, other, 'Bash', { command: 'echo platypus in b' });
    await settle();
    const a = await find('platypus', `&project=${q(other)}`);
    expect(a.hits).toHaveLength(1);
    expect(a.hits[0]).toMatchObject({ session: otherSid, project: other });
    const all = (await ask(`/api/fleet-search?q=platypus`)).json() as { hits: unknown[]; more: boolean };
    expect(all.hits).toHaveLength(100);
    expect(all.more).toBe(true);
    // A hidden session's many matches don't push the shown ones out of the window either.
    t.ctx.sessions.setHidden(sid, true);
    const b = await find('platypus');
    expect(b.hits).toHaveLength(1);
    expect(b.hidden).toBeGreaterThanOrEqual(2001);
    t.ctx.sessions.setHidden(sid, false);
    expect((await find('platypus', '&kind=file')).hits).toHaveLength(0);
  });

  it('an erased project is not indexed again by a backfill that is still behind', async () => {
    const before = t.ctx.kv.get<number>(DONE_KEY, 0);
    ev(sid, proj, 'Bash', { command: 'echo quokka' });
    await settle();
    expect((await find('quokka')).hits).toHaveLength(1);
    const st = feature.stores![0];
    if (!st.perProject) throw new Error('per project');
    await st.eraseProject(t.ctx, proj);
    expect((await find('quokka')).hits).toHaveLength(0);
    expect(Object.keys(t.ctx.kv.get<Record<string, unknown>>(ERASED_KEY, {}))).toContain(proj);
    // As if the backfill had not reached these events yet: reading them again adds nothing of that project.
    await stopFeatures();
    t.ctx.kv.set(DONE_KEY, before);
    await startFeatureServices(t.ctx);
    await settle();
    expect((await find('quokka')).hits).toHaveLength(0);
    pruneErased(t.ctx.kv, Date.now() + 31 * 86_400_000);
    expect(t.ctx.kv.get<Record<string, unknown>>(ERASED_KEY, {})).toEqual({});
  });

  it("a step whose event the record's prune took is never shown, and the feature's prune takes it from both tables", async () => {
    const id = (t.ctx.db.prepare(`SELECT event_id FROM ${ROWS} ORDER BY event_id LIMIT 1`).get() as { event_id: number }).event_id;
    t.ctx.db.prepare('DELETE FROM events WHERE id <= ?').run(id);
    expect((await find('mysqldump')).hits).toHaveLength(0);
    expect(pruneIndex(t.ctx.db)).toBeGreaterThanOrEqual(1);
    expect(t.ctx.db.prepare(`SELECT 1 FROM ${TEXT} WHERE rowid = ?`).get(id)).toBeUndefined();
  });
});
