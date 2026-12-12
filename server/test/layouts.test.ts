import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import v2Routes, { MAX_SCREEN, layoutKey, screenParam } from '../src/routes/v2.js';
import { makeCtx, type TestCtx } from './testctx.js';

// Worksheet layouts per screen: main keeps its `layout:<folder>` row, extra screen N has `layout@N:<folder>`.
let t: TestCtx;
let app: FastifyInstance;
const call = (method: 'GET' | 'PUT', url: string, payload?: unknown, login = true) =>
  app.inject({ method, url, payload: payload as object, headers: login ? { cookie: t.cookie, 'x-csrf-token': t.csrf } : {} });
const q = (folder: string, extra = '') => `/api/layouts?folder=${encodeURIComponent(folder)}${extra}`;
const put = (folder: string, layout: unknown, screen?: unknown) => call('PUT', '/api/layouts', { folder, layout, ...(screen !== undefined ? { screen } : {}) });
/** A kv row as stored ('no row' when it was never written). */
const row = (key: string) => t.ctx.kv.get<unknown>(key, 'no row');
/** A layout of the shape the worksheet saves (web/src/win/workbook.ts Layout): one column of these windows. */
const L = (...views: string[]) => ({ cols: [{ id: 'c1', size: 100, windows: views.map((view, i) => ({ id: `w${i}`, view, size: 100 / views.length, scale: 1 })) }] });
const label = (x: unknown) => `${typeof x} ${Object.is(x, -0) ? '-0' : String(x)}`;

beforeAll(async () => {
  t = makeCtx();
  app = await buildApp(t.ctx, [v2Routes]);
});
afterAll(async () => { await app.close(); await t.cleanup(); });

describe('screenParam and layoutKey', () => {
  it('main is absent, 1 or "1"; screens 2 and 3 as a number or exactly its digit; anything else is refused', () => {
    for (const x of [undefined, 1, '1']) expect(screenParam(x), label(x)).toBeUndefined();
    expect([2, '2', 3, '3'].map((x) => screenParam(x))).toEqual([2, 2, 3, 3]);
    for (const x of [0, 4, 'x', 2.5, '02', '0', '4', '2.5', '', ' 2', '2 ', '0x2', '2e0', '-0', -1, -0, NaN, Infinity, 'Infinity', null, true, [2], {}]) {
      expect(screenParam(x), label(x)).toBeNull();
    }
    expect(MAX_SCREEN).toBe(3);
  });

  it("keys main's row as before and each screen's apart", () => {
    expect([layoutKey('/p'), layoutKey('/p', 1), layoutKey('/p', 2), layoutKey('/p', 3)]).toEqual(['layout:/p', 'layout:/p', 'layout@2:/p', 'layout@3:/p']);
  });
});

describe('GET and PUT /api/layouts per screen', () => {
  it('keeps main and each screen in rows of their own', async () => {
    const f = '/srv/www/rows';
    expect((await put(f, L('conversation', 'terminal'))).json()).toEqual({ ok: true });
    expect((await put(f, L('activity'), 2)).statusCode).toBe(200);
    expect((await put(f, L('timeline'), '3')).statusCode).toBe(200);
    expect([row(`layout:${f}`), row(`layout@2:${f}`), row(`layout@3:${f}`)]).toEqual([L('conversation', 'terminal'), L('activity'), L('timeline')]);
    // Saving one screen leaves main and the other screen alone.
    await put(f, L('files'), 2);
    expect([row(`layout:${f}`), row(`layout@2:${f}`), row(`layout@3:${f}`)]).toEqual([L('conversation', 'terminal'), L('files'), L('timeline')]);
  });

  it("GET: `layout` is main's row without a screen and the asked screen's with one; `screens` holds every extra screen's row", async () => {
    const f = '/srv/www/get';
    await put(f, L('conversation'));
    await put(f, L('activity'), 2);
    const main = (await call('GET', q(f))).json();
    expect(Object.keys(main).sort()).toEqual(['defaultName', 'layout', 'screens', 'templates']);
    expect(main.layout).toEqual(L('conversation'));
    expect(main.screens).toEqual({ 2: L('activity'), 3: null });
    const two = (await call('GET', q(f, '&screen=2'))).json();
    expect([two.layout, two.screens]).toEqual([L('activity'), { 2: L('activity'), 3: null }]);
    const three = (await call('GET', q(f, '&screen=3'))).json();
    expect([three.layout, three.screens]).toEqual([null, { 2: L('activity'), 3: null }]);
    // No folder (how the worksheet lists templates): no row and an empty `screens`, even with a screen.
    for (const url of ['/api/layouts', '/api/layouts?screen=2', '/api/layouts?folder=']) {
      const r = await call('GET', url);
      expect([r.statusCode, r.json().layout, r.json().screens], url).toEqual([200, null, {}]);
    }
  });

  it('1 and "1" mean main', async () => {
    const f = '/srv/www/one';
    await put(f, L('conversation'), 1);
    expect(row(`layout:${f}`)).toEqual(L('conversation'));
    await put(f, L('activity'), '1');
    expect(row(`layout:${f}`)).toEqual(L('activity'));
    expect(row(`layout@1:${f}`)).toBe('no row');
    expect((await call('GET', q(f, '&screen=1'))).json().layout).toEqual(L('activity'));
  });

  it('refuses any other screen with 400 on GET and PUT, and saves nothing', async () => {
    const f = '/srv/www/bad';
    for (const s of [0, 4, 'x', 2.5, '02']) {
      const g = await call('GET', q(f, `&screen=${encodeURIComponent(String(s))}`));
      expect([g.statusCode, g.json()], `GET screen=${s}`).toEqual([400, { error: 'Bad screen' }]);
      const p = await put(f, L('conversation'), s);
      expect([p.statusCode, p.json()], `PUT screen: ${JSON.stringify(s)}`).toEqual([400, { error: 'Bad screen' }]);
    }
    // Nor null, an empty value, a list, true, or a repeated query parameter.
    for (const s of [null, '', [2], true]) expect((await put(f, L('conversation'), s)).statusCode, JSON.stringify(s)).toBe(400);
    for (const extra of ['&screen=', '&screen=2&screen=3']) expect((await call('GET', q(f, extra))).statusCode, extra).toBe(400);
    for (const k of [`layout:${f}`, `layout@2:${f}`, `layout@3:${f}`]) expect(row(k), k).toBe('no row');
  });

  it("layout: null forgets a row, main's (the e2e specs' reset) and a screen's alike", async () => {
    const f = '/srv/www/forget';
    await put(f, L('conversation'));
    await put(f, L('activity'), 2);
    await put(f, L('timeline'), 3);
    expect((await put(f, null, 2)).json()).toEqual({ ok: true });
    const r = (await call('GET', q(f, '&screen=2'))).json();
    expect([r.layout, r.screens]).toEqual([null, { 2: null, 3: L('timeline') }]);
    expect((await call('GET', q(f))).json().layout).toEqual(L('conversation'));
    await put(f, null);
    expect((await call('GET', q(f))).json().layout).toBeNull();
    expect(row(`layout@3:${f}`)).toEqual(L('timeline'));
  });

  it("caps a screen row at 64 KB like main's, and still wants an absolute folder", async () => {
    const f = '/srv/www/cap';
    const CAP = 64 * 1024;
    /** A layout whose JSON is exactly `chars` long. */
    const sized = (chars: number) => ({ cols: [], pad: 'x'.repeat(chars - JSON.stringify({ cols: [], pad: '' }).length) });
    expect(JSON.stringify(sized(CAP)).length).toBe(CAP);
    expect((await put(f, sized(CAP), 2)).statusCode).toBe(200);
    for (const s of [2, 3]) {
      const r = await put(f, sized(CAP + 1), s);
      expect([r.statusCode, r.json()], `screen ${s}`).toEqual([400, { error: 'Bad layout' }]);
    }
    expect(row(`layout@2:${f}`)).toEqual(sized(CAP)); // the refused save changed nothing
    expect(row(`layout@3:${f}`)).toBe('no row');
    expect((await put('data/www/cap', L('conversation'), 2)).statusCode).toBe(400);
    expect((await call('PUT', '/api/layouts', { layout: L('conversation'), screen: 2 })).statusCode).toBe(400);
  });

  it('stores a template carrying screens as it comes and returns it; remove still works', async () => {
    const name = 'Two screens';
    const tpl = { ...L('conversation', 'terminal'), floats: [{ id: 'w9', view: 'notepad', size: 100, scale: 1, x: 40, y: 30, w: 480, h: 320 }], screens: { 2: L('activity'), 3: L('timeline', 'todo') } };
    const saved = await call('PUT', '/api/layout-templates', { name, layout: tpl, makeDefault: true });
    expect(saved.statusCode).toBe(200);
    expect([saved.json().templates[name], saved.json().defaultName]).toEqual([tpl, name]);
    const listed = (await call('GET', '/api/layouts')).json();
    expect([listed.templates[name], listed.defaultName]).toEqual([tpl, name]);
    const removed = await call('PUT', '/api/layout-templates', { name, remove: true });
    expect([removed.statusCode, name in removed.json().templates, removed.json().defaultName]).toEqual([200, false, null]);
    expect(name in (await call('GET', '/api/layouts')).json().templates).toBe(false);
  });

  it('never makes the Projector template (present: true) the startup default, and never hands one out as the default', async () => {
    const pres = { ...L('conversation', 'changes', 'preview'), present: true };
    expect((await call('PUT', '/api/layout-templates', { name: 'Projector', layout: pres })).statusCode).toBe(200);
    const refused = await call('PUT', '/api/layout-templates', { name: 'Projector', makeDefault: true });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toContain('Projector');
    expect((await call('GET', '/api/layouts')).json().defaultName).toBeNull();
    // A default saved before this check (or a normal default replaced by a present one) is not handed out either.
    t.ctx.kv.set('layoutTemplates', { templates: { Projector: pres }, defaultName: 'Projector' });
    expect((await call('GET', q('/srv/projects/nolayout'))).json()).toMatchObject({ layout: null, defaultName: null });
    expect((await call('PUT', '/api/layout-templates', { name: 'Projector', layout: pres })).json().defaultName).toBeNull();
    expect((await call('PUT', '/api/layout-templates', { name: 'Projector', remove: true })).statusCode).toBe(200);
  });

  it('needs a login, and the CSRF token to save', async () => {
    const f = '/srv/www/auth';
    expect((await call('GET', q(f, '&screen=2'), undefined, false)).statusCode).toBe(401);
    expect((await call('PUT', '/api/layouts', { folder: f, layout: L('conversation'), screen: 2 }, false)).statusCode).toBe(401);
    expect((await app.inject({ method: 'PUT', url: '/api/layouts', payload: { folder: f, layout: L('conversation'), screen: 2 }, headers: { cookie: t.cookie } })).statusCode).toBe(403);
    expect(row(`layout@2:${f}`)).toBe('no row');
  });
});
