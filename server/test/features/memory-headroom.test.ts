import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WebSocket } from 'ws';
import { BrowserHub } from '../../src/services/browser.js';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { featureOn, loadFeatures, stopFeatures, startFeatureServices } from '../../src/features/loader.js';
import { feature } from '../../src/features/memory-headroom/index.js';
import { browserNote, headroom, headroomOn, languageServerNote, setHeadroomOn } from '../../src/lib/headroom.js';
import { memoryReading } from '../../src/lib/memoryReading.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { browserHeaders, setFeature, viaTestHeader } from '../helpers/featureSwitch.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// The Memory headroom check: the arithmetic and words, the hooks the Browser and Mods window use, and the off state.
const meminfo = (totalMb: number, availMb: number, swapTotalMb = 0, swapFreeMb = 0) =>
  `MemTotal: ${totalMb * 1024} kB\nMemAvailable: ${availMb * 1024} kB\nSwapTotal: ${swapTotalMb * 1024} kB\nSwapFree: ${swapFreeMb * 1024} kB\n`;
const reading = (totalMb: number, availMb: number, swapTotalMb = 0, swapFreeMb = 0) =>
  memoryReading((f) => (f === '/proc/meminfo' ? meminfo(totalMb, availMb, swapTotalMb, swapFreeMb) : ''), 1000);

describe('headroom', () => {
  it('short when free is below the need, and the words say about how much is free, what Chrome needs, and what to do', () => {
    const h = headroom('browser', reading(4096, 700));
    expect(h).toMatchObject({ verdict: 'short', freeMb: 700, needMb: 1000 });
    expect(h.sentence).toBe('About 0.7 GB is free right now and Chrome needs about 1 GB. It may slow the server to a crawl. If it does, close this window or a session.');
  });
  it('tight when it fits but leaves under a tenth of the total; ok (and silent) with room', () => {
    const tight = headroom('browser', reading(4096, 1300));
    expect(tight.verdict).toBe('tight');
    expect(tight.sentence).toMatch(/leaves little room/);
    expect(headroom('browser', reading(4096, 2000))).toMatchObject({ verdict: 'ok', sentence: null });
    expect(headroom('browser', reading(4096, 1000))).toMatchObject({ verdict: 'tight' }); // exactly the need: fits, no room left
  });
  it('a busy swap gets a second sentence; a quiet one does not', () => {
    expect(headroom('browser', reading(4096, 700, 2048, 512)).sentence).toMatch(/already using a lot of its swap space/);
    expect(headroom('browser', reading(4096, 700, 2048, 2000)).sentence).not.toMatch(/swap/);
  });
  it('says nothing when memory cannot be read (zero total), and never throws', () => {
    expect(headroom('browser', reading(0, 0))).toMatchObject({ verdict: 'unknown', sentence: null });
    expect(headroom('browser', memoryReading(() => '', 1))).toMatchObject({ verdict: 'unknown', sentence: null });
  });
  it('a language server\'s need is "not measured", with the free memory', () => {
    const h = headroom('languageServer', reading(4096, 3000));
    expect(h).toMatchObject({ verdict: 'unknown', needMb: null });
    expect(h.sentence).toBe('A language server comes with this. How much memory it needs is not measured yet. About 2.9 GB is free right now.');
  });
});

describe('figures that would read the same', () => {
  it('are given in MB when the tenths of a GB match, and in GB otherwise', () => {
    const s = headroom('browser', reading(4096, 1020)).sentence;
    expect(s).toBe('About 1020 MB is free right now and Chrome needs about 1000 MB, which leaves little room. The server may slow down if a build starts. If it does, close this window or a session.');
    expect(headroom('browser', reading(4096, 700)).sentence).toMatch(/^About 0\.7 GB is free right now and Chrome needs about 1 GB\./);
  });
});

describe('what a connecting Browser window is told (BrowserHub.attach)', () => {
  let dir = '';
  let hub: BrowserHub | undefined;
  afterEach(async () => { await hub?.close(); hub = undefined; if (dir) fs.rmSync(dir, { recursive: true, force: true }); });
  const WARN = 'About 0.7 GB is free right now and Chrome needs about 1 GB. It may slow the server to a crawl. If it does, close this window or a session.';
  const SAND = "Running without Chrome's sandbox";
  /** A hub whose tab is a stand-in (no Chrome): attach() is the real one. `note` is what the Chrome start kept. */
  const hubWith = (o: { sandboxed: boolean; note: { text: string; forWindow: boolean } | null; noteAgeMs?: number }) => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwhr-'));
    hub = new BrowserHub(path.join(dir, 'profile'));
    const h = hub as unknown as Record<string, unknown>;
    h.sandboxed = o.sandboxed;
    h.headroomNote = o.note ? { ...o.note, at: Date.now() - (o.noteAgeMs ?? 0) } : null;
    const sent: Array<Record<string, unknown>> = [];
    const ws = Object.assign(new EventEmitter(), { readyState: 1, send: (m: string) => { sent.push(JSON.parse(m)); }, close: () => undefined, terminate: () => undefined });
    const tab = { viewers: new Set<unknown>(), idle: undefined, casting: true, con: false, picking: false, picks: new Map(), pending: new Map(), page: {} };
    h.tab = async () => tab;
    h.cast = async () => undefined;
    h.sendNav = async () => undefined;
    h.sendPicks = () => undefined;
    h.setPicking = async () => undefined;
    return { hub, ws, sent, h };
  };
  const notices = (sent: Array<Record<string, unknown>>) => sent.filter((m) => m.t === 'notice');

  it('sends the memory warning alone (warning level) when Chrome has its sandbox', async () => {
    const { hub: b, ws, sent } = hubWith({ sandboxed: true, note: { text: WARN, forWindow: true } });
    await b.attach(ws as unknown as WebSocket, 's:win1');
    expect(notices(sent)).toEqual([{ t: 'notice', text: WARN, level: 'warning' }]);
  });
  it('sends one notice with both texts (error level) when Chrome runs without its sandbox: neither hides the other', async () => {
    const { hub: b, ws, sent } = hubWith({ sandboxed: false, note: { text: WARN, forWindow: true } });
    await b.attach(ws as unknown as WebSocket, 's:win1');
    const n = notices(sent);
    expect(n).toHaveLength(1);
    expect(String(n[0].text)).toContain(WARN);
    expect(String(n[0].text)).toContain(SAND);
    expect(n[0].level).toBeUndefined();
  });
  it('no sandbox and no memory warning: only the sandbox notice, as before', async () => {
    const { hub: b, ws, sent } = hubWith({ sandboxed: false, note: null });
    await b.attach(ws as unknown as WebSocket, 's:win1');
    expect(notices(sent).map((m) => String(m.text).startsWith(SAND))).toEqual([true]);
  });
  it('a warning is shown once, and not when it is old or came from a start that was not a window\'s', async () => {
    const a = hubWith({ sandboxed: true, note: { text: WARN, forWindow: true } });
    await a.hub.attach(a.ws as unknown as WebSocket, 's:win1');
    const again = Object.assign(new EventEmitter(), { readyState: 1, send: () => { throw new Error('nothing more to send'); }, close: () => undefined, terminate: () => undefined });
    await a.hub.attach(again as unknown as WebSocket, 's:win2');
    await a.hub.close(); hub = undefined;
    const old = hubWith({ sandboxed: true, note: { text: WARN, forWindow: true }, noteAgeMs: 3 * 60_000 });
    await old.hub.attach(old.ws as unknown as WebSocket, 's:win1');
    expect(notices(old.sent)).toEqual([]);
    await old.hub.close(); hub = undefined;
    const other = hubWith({ sandboxed: true, note: { text: WARN, forWindow: false } });
    await other.hub.attach(other.ws as unknown as WebSocket, 's:win1');
    expect(notices(other.sent)).toEqual([]); // a console job or a design-board import started Chrome
  });
  it('a Dev Console attach never uses the warning up for the owner\'s next window', async () => {
    const { hub: b, ws, sent, h } = hubWith({ sandboxed: true, note: { text: WARN, forWindow: true } });
    (h.tabs as Map<string, unknown>).set('s:console-k1', {});
    await b.attach(ws as unknown as WebSocket, 's:console-k1');
    expect(notices(sent)).toEqual([]);
    expect((h.headroomNote as { text: string }).text).toBe(WARN);
  });
});

describe('the hooks', () => {
  it('give nothing while the feature is off, and the sentence while it is on (and never throw)', () => {
    setHeadroomOn(false);
    expect(browserNote(() => reading(4096, 300))).toBeNull();
    expect(languageServerNote(() => reading(4096, 300))).toBeNull();
    setHeadroomOn(true);
    try {
      expect(browserNote(() => reading(4096, 300))).toMatch(/Chrome needs about 1 GB/);
      expect(browserNote(() => reading(4096, 3000))).toBeNull();
      expect(languageServerNote(() => reading(4096, 3000))).toMatch(/not measured yet/);
      expect(browserNote(() => { throw new Error('no /proc'); })).toBeNull();
    } finally { setHeadroomOn(false); }
  });
});

describe('through the loader and the route', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let restore: (() => void) | null = null;
  const get = (url: string) => app.inject({ method: 'GET', url, headers: browserHeaders(t) });
  beforeAll(async () => {
    t = makeCtx([]);
    restore = setEditionForTests('home');
    setViaApacheForTests(viaTestHeader);
    const f = await loadFeatures(t.ctx);
    expect(f.problems.filter((p) => /memory-headroom/.test(p))).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    await startFeatureServices(t.ctx);
  });
  afterAll(async () => { setViaApacheForTests(null); await stopFeatures(); restore?.(); await app.close(); await t.cleanup(); });

  it('is declared as the contract asks, and its service turns the check on', () => {
    expect(feature).toMatchObject({ id: 'memory-headroom', group: 'serv', edition: 'both', defaultOn: { home: true, clean: true }, idea: 80 });
    expect(featureOn('memory-headroom')).toBe(true);
    expect(headroomOn()).toBe(true);
  });
  it('the route needs the login and reports the memory and the verdicts', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/memory-headroom' })).statusCode).toBe(401);
    const r = (await get('/api/memory-headroom')).json();
    expect(r).toMatchObject({ ok: true });
    expect(r.items.map((i: { what: string }) => i.what)).toEqual(['browser', 'languageServer']);
  });
  it('off: the route answers the marked 404 and the hooks go quiet at once; on again brings them back', async () => {
    expect((await setFeature(app, t, 'memory-headroom', false)).statusCode).toBe(200);
    const r = await get('/api/memory-headroom');
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('memory-headroom');
    expect(headroomOn()).toBe(false);
    expect(browserNote(() => reading(4096, 300))).toBeNull();
    expect((await setFeature(app, t, 'memory-headroom', true)).statusCode).toBe(200);
    expect(headroomOn()).toBe(true);
  });
});
