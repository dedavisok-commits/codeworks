import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { buildApp } from '../src/app.js';
import { BrowserHub, type WindowShot } from '../src/services/browser.js';
import { Compares, KEEP_PER_FOLDER, KEEP_PER_WINDOW, fileStamp, pngSize, previewTarget, pruneFolder, saveShot, summary, type Snap } from '../src/services/beforeAfter.js';
import { comparePlugin, type CompareDeps } from '../src/routes/compare.js';
import { CaptureError } from '../src/services/pageCapture.js';
import { pickMessage } from '../src/services/pick.js';
import { makeCtx, type TestCtx } from './testctx.js';

// Before / after (services/beforeAfter.ts, routes/compare.ts, BrowserHub.windowShot / afterShot).

/** A real 1x1 PNG header followed by a marker, enough for pngSize and to tell pictures apart. */
const png = (w: number, h: number, mark: string) => {
  const b = Buffer.alloc(24);
  b.writeUInt32BE(0x89504e47, 0); b.writeUInt32BE(0x0d0a1a0a, 4); b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return Buffer.concat([b, Buffer.from(mark)]);
};
const snap = (p: string): Snap => ({ path: p, url: 'http://localhost:5173/', title: 'T', at: 1, width: 800, height: 600, scroll: { x: 0, y: 0 } });

describe('the comparisons kept per window', () => {
  it('a new before picture starts again; an after picture needs a before one; the oldest window goes first', () => {
    const s = new Compares(2);
    expect(s.setAfter('a:1', snap('/x/after.png'))).toBeNull();
    s.start({ key: 'a:1', sessionId: 'a', kind: 'browser', from: 'snap', before: snap('/x/b1.png') });
    expect(s.setAfter('a:1', snap('/x/a1.png'))?.after?.path).toBe('/x/a1.png');
    s.start({ key: 'a:1', sessionId: 'a', kind: 'browser', from: 'pick', before: snap('/x/b2.png') });
    expect(s.get('a:1')).toMatchObject({ from: 'pick', before: { path: '/x/b2.png' }, after: null });
    s.start({ key: 'b:1', sessionId: 'b', kind: 'browser', from: 'snap', before: snap('/x/b3.png') });
    s.setAfter('a:1', snap('/x/a2.png')); // used last: b:1 is now the oldest
    s.start({ key: 'c:1', sessionId: 'c', kind: 'preview', from: 'snap', before: snap('/x/b4.png') });
    expect([s.get('a:1') && 'a', s.get('b:1') && 'b', s.get('c:1') && 'c'].filter(Boolean)).toEqual(['a', 'c']);
    expect(summary(s.get('c:1'))).not.toHaveProperty('key');
    expect(s.clear('c:1')).toBe(true);
    expect(summary(s.get('c:1'))).toBeNull();
  });

  it('reads a PNG size; a Preview page must be a port from 1024 up that is not CodeWorks, with a plain path', () => {
    expect(pngSize(png(1280, 720, 'x'))).toEqual({ width: 1280, height: 720 });
    expect(pngSize(Buffer.from('GIF89a not a png at all...'))).toBeNull();
    expect(previewTarget({ port: 5173, path: '/orders?x=1', width: 900.4, height: 99999 })).toEqual({ port: 5173, path: '/orders?x=1', width: 900, height: 4000 });
    expect(previewTarget({ port: '8000' })).toEqual({ port: 8000, path: '/', width: 1280, height: 800 });
    for (const bad of [{ port: 80 }, { port: 7600 }, { port: 7444 }, { port: 7443 }, { port: 3306 }, { port: 18789 }, { port: '18789' }, { port: 22 }, { port: 5173.5 }, { port: 70000 }, { port: 5173, path: 'x' }, { port: 5173, path: '//evil.example/' }, { port: 5173, path: '/a\nb' }, { port: 5173, path: '/a b' }])
      expect(previewTarget(bad), JSON.stringify(bad)).toBeNull();
  });

  it('pictures are saved as before-/after- with the time, never over another file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwba-save-'));
    try {
      const at = Date.UTC(2026, 9, 13, 14, 5, 9);
      const a = saveShot(dir, 'before', png(1, 1, 'a'), at);
      const b = saveShot(dir, 'before', png(1, 1, 'b'), at);
      expect(path.basename(a)).toBe('before-2026-10-13-14-05-09.png');
      expect(path.basename(b)).toBe('before-2026-10-13-14-05-09-1.png');
      expect(fs.readFileSync(a).subarray(24).toString()).toBe('a');
      fs.symlinkSync('/etc/hostname', path.join(dir, 'after-2026-10-13-14-05-09.png'));
      expect(path.basename(saveShot(dir, 'after', png(1, 1, 'c'), at))).toBe('after-2026-10-13-14-05-09-1.png');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it("each window keeps only its newest few before and after pictures; one a comparison shows is never deleted", () => {
    // Every Pick takes a whole-window picture: without a limit the uploads folder fills with full-screen PNGs.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwba-keep-'));
    try {
      const s = new Compares();
      const at0 = Date.UTC(2026, 9, 13, 14, 0, 0);
      const befores: string[] = [];
      const afters: string[] = [];
      for (let i = 0; i < KEEP_PER_WINDOW + 3; i++) {
        const b = saveShot(dir, 'before', png(1, 1, `b${i}`), at0 + i * 60_000, s);
        befores.push(b);
        s.start({ key: 'a:1', sessionId: 'a', kind: 'browser', from: 'pick', before: snap(b) });
        const a = saveShot(dir, 'after', png(1, 1, `a${i}`), at0 + i * 60_000 + 30_000, s);
        afters.push(a);
        s.setAfter('a:1', snap(a));
      }
      // Another window of the same session keeps its own.
      const other = saveShot(dir, 'before', png(1, 1, 'o'), at0 - 3600_000, s);
      s.start({ key: 'a:2', sessionId: 'a', kind: 'browser', from: 'snap', before: snap(other) });
      const left = fs.readdirSync(dir).sort();
      expect(left).toEqual([...afters.slice(-KEEP_PER_WINDOW), other, ...befores.slice(-KEEP_PER_WINDOW)].map((f) => path.basename(f)).sort());
      // Looks right / Discard end a comparison; its pictures still count toward the window's few, and go as newer come.
      s.clear('a:1');
      const b = saveShot(dir, 'before', png(1, 1, 'new'), at0 + 3600_000, s);
      s.start({ key: 'a:1', sessionId: 'a', kind: 'browser', from: 'pick', before: snap(b) });
      expect(fs.existsSync(befores[befores.length - KEEP_PER_WINDOW])).toBe(false);
      expect(fs.existsSync(b)).toBe(true);
      // A comparison still showing an old picture keeps it, however many come after it in another window.
      for (let i = 0; i < KEEP_PER_WINDOW + 2; i++) s.start({ key: 'a:3', sessionId: 'a', kind: 'browser', from: 'snap', before: snap(saveShot(dir, 'before', png(1, 1, 'x'), at0 + 7200_000 + i * 1000, s)) });
      expect(fs.existsSync(other)).toBe(true);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it("an uploads folder keeps at most its newest pictures of each kind, and only touches the files CodeWorks named", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwba-folder-'));
    try {
      const at0 = Date.UTC(2026, 9, 13, 14, 0, 0);
      // Left by a CodeWorks that restarted since (no window remembers them).
      const old = Array.from({ length: KEEP_PER_FOLDER + 4 }, (_, i) => {
        const f = path.join(dir, `before-${fileStamp(at0 + i * 1000)}.png`);
        fs.writeFileSync(f, png(1, 1, `${i}`));
        return f;
      });
      const shown = old[0];
      const mine = ['before-notes.png', 'screenshot.png', 'after-2026-10-13-14-00-00.jpg'];
      for (const n of mine) fs.writeFileSync(path.join(dir, n), 'the owner’s own');
      fs.symlinkSync('/etc/hostname', path.join(dir, 'before-2000-01-01-00-00-00.png'));
      expect(pruneFolder(dir, 'before', new Set([shown]))).toBe(3); // the four oldest, but the one shown
      const left = new Set(fs.readdirSync(dir));
      for (const f of old.slice(-KEEP_PER_FOLDER)) expect(left.has(path.basename(f))).toBe(true);
      expect(left.has(path.basename(shown))).toBe(true); // a comparison shows it
      for (const f of old.slice(1, 4)) expect(left.has(path.basename(f))).toBe(false);
      for (const n of [...mine, 'before-2000-01-01-00-00-00.png']) expect(left.has(n)).toBe(true);
      // Saving one more keeps the folder at its limit by itself.
      const next = saveShot(dir, 'before', png(1, 1, 'next'), at0 + 3600_000, new Compares());
      expect(fs.existsSync(next)).toBe(true);
      expect(fs.readdirSync(dir).filter((n) => /^before-\d.*\.png$/.test(n) && !n.startsWith('before-2000'))).toHaveLength(KEEP_PER_FOLDER);
      // A second picture in the same second is the newer one.
      const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'cwba-same-'));
      try {
        const a = saveShot(d2, 'after', png(1, 1, 'a'), at0, new Compares());
        const b = saveShot(d2, 'after', png(1, 1, 'b'), at0, new Compares());
        expect(pruneFolder(d2, 'after', new Set(), 1)).toBe(1);
        expect([fs.existsSync(a), fs.existsSync(b)]).toEqual([false, true]);
      } finally { fs.rmSync(d2, { recursive: true, force: true }); }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('the pick message names the whole-window picture when there is one', () => {
    const item = { n: 1, info: { tag: 'h1', classes: [], selector: 'h1', html: '<h1>Hi</h1>' }, shot: null, sources: [], note: 'bigger', pageUrl: 'http://localhost:5173/' };
    expect(pickMessage([item], { url: 'http://localhost:5173/', windowShot: '/p/.codeworks/uploads/before-1.png' })).toContain('\n\nThe whole window before the change: /p/.codeworks/uploads/before-1.png\n\n');
    expect(pickMessage([item], { url: 'http://localhost:5173/' })).not.toContain('whole window');
  });
});

describe('pictures of a Browser window (real Chromium)', () => {
  let browser: Browser;
  let page: Page;
  let served = 0;
  let profile = '';
  beforeAll(async () => {
    profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cwba-prof-'));
    browser = await chromium.launch({ headless: true });
    page = await browser.newPage({ viewport: { width: 400, height: 300 } });
    // A tall page that is red the first time and blue every time after: what a change by Claude looks like.
    await page.route('http://cw-before-after.test/**', (route) => {
      if (route.request().url().endsWith('/elsewhere')) return route.fulfill({ contentType: 'text/html', body: '<p>somewhere else</p>' });
      const colour = served++ === 0 ? '#ff0000' : '#0000ff';
      return route.fulfill({ contentType: 'text/html', body: `<html><body style="margin:0"><div style="height:2000px;background:${colour}"></div><p id="x">x</p></body></html>` });
    });
  }, 60_000);
  afterAll(async () => { await browser?.close(); fs.rmSync(profile, { recursive: true, force: true }); });

  /** The hub with one tab around this real page (the parts windowShot and afterShot use). */
  const hubWith = async () => {
    const hub = new BrowserHub(profile); // never launched: the tab is this test's own page
    const cdp = await page.context().newCDPSession(page);
    const tab = { key: 's:w', page, cdp, viewers: new Set(), size: { w: 400, h: 300, dpr: 1 }, casting: false, reach: 'ours', picking: false, picks: new Map(), pending: new Set(), pickSeq: 0, input: Promise.resolve() };
    (hub as unknown as { tabs: Map<string, unknown> }).tabs.set('s:w', tab);
    return hub;
  };
  const colourAt = async (shot: WindowShot, x: number, y: number) => {
    const p = await browser.newPage();
    try {
      await p.setContent(`<img id="i" src="data:image/png;base64,${shot.png.toString('base64')}">`);
      return await p.evaluate(([px, py]) => {
        const img = document.getElementById('i') as HTMLImageElement;
        const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
        const g = c.getContext('2d')!; g.drawImage(img, 0, 0);
        return Array.from(g.getImageData(px, py, 1, 1).data.slice(0, 3));
      }, [x, y]);
    } finally { await p.close(); }
  };

  it('the before picture is what the window shows, with its scroll; the after one reloads, scrolls back and shows the change', async () => {
    served = 0;
    await page.goto('http://cw-before-after.test/orders');
    await page.evaluate(() => window.scrollTo(0, 500));
    const hub = await hubWith();
    expect(await hub.windowShot('nope:w')).toBeNull();
    const before = (await hub.windowShot('s:w'))!;
    expect(before).toMatchObject({ url: 'http://cw-before-after.test/orders', scroll: { x: 0, y: 500 }, width: 400, height: 300 });
    expect(pngSize(before.png)).toEqual({ width: 400, height: 300 });
    expect(await colourAt(before, 10, 10)).toEqual([255, 0, 0]);
    // The owner scrolled back up meanwhile: the after picture is still taken where the before one was.
    await page.evaluate(() => window.scrollTo(0, 0));
    const after = (await hub.afterShot('s:w', before, 0))!;
    expect(after.scroll).toEqual({ x: 0, y: 500 });
    expect(await colourAt(after, 10, 10)).toEqual([0, 0, 255]);
    expect(served).toBe(2); // reloaded once
  });

  it('a tab that went to another page opens the before page again for the after picture', async () => {
    served = 1;
    await page.goto('http://cw-before-after.test/orders');
    const hub = await hubWith();
    const before = (await hub.windowShot('s:w'))!;
    await page.goto('http://cw-before-after.test/elsewhere');
    const after = (await hub.afterShot('s:w', before, 0))!;
    expect(after.url).toBe('http://cw-before-after.test/orders');
    expect(await colourAt(after, 10, 10)).toEqual([0, 0, 255]);
    expect(await hub.afterShot('s:w', { url: 'about:blank', scroll: { x: 0, y: 0 } }, 0)).toBeNull();
  });
});

describe('routes', () => {
  let t: TestCtx;
  let root: string;
  let proj: string;
  let app: Awaited<ReturnType<typeof buildApp>>;
  const SID = '11111111-2222-3333-4444-555555555555';
  const H = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf });
  const calls: string[] = [];
  let shots = 0;
  let tabOpen = true;
  let previewFails: Error | null = null;
  let hold: Promise<void> | null = null;
  const shot = (url: string, w = 800, h = 600): WindowShot => ({ png: png(w, h, `shot${++shots}`), url, title: 'Orders', scroll: { x: 0, y: 120 }, width: w, height: h });
  const deps: CompareDeps = {
    windowShot: async (key) => { calls.push(`window ${key}`); if (hold) await hold; return tabOpen ? shot('http://localhost:5173/orders') : null; },
    afterShot: async (key, before) => { calls.push(`after ${key} ${before.url} y=${before.scroll.y}`); return tabOpen ? shot(before.url) : null; },
    capture: async (url, size) => { calls.push(`capture ${url} ${size.width}x${size.height}`); if (previewFails) throw previewFails; return { ...shot(url, size.width, size.height) }; },
    store: new Compares(),
  };
  const post = (url: string, payload: object) => app.inject({ method: 'POST', url, headers: H(), payload });
  const get = (url: string) => app.inject({ method: 'GET', url, headers: H() });

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cwba-root-'));
    proj = path.join(root, 'demo');
    fs.mkdirSync(proj);
    t = makeCtx([root]);
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: SID, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj } });
    app = await buildApp(t.ctx, [comparePlugin(deps)]);
  });
  afterAll(async () => { await app.close(); fs.rmSync(root, { recursive: true, force: true }); await t.cleanup(); });

  it('needs a login', async () => {
    expect((await app.inject({ method: 'GET', url: `/api/compare?session=${SID}&win=w1` })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/compare/before', headers: { cookie: t.cookie }, payload: {} })).statusCode).toBe(403);
  });

  it("Snap before, then after: both saved in the project's uploads, both served, and Looks right ends it", async () => {
    calls.length = 0;
    const uploads = fs.realpathSync(proj) + '/.codeworks/uploads';
    expect((await get(`/api/compare?session=${SID}&win=w1`)).json()).toEqual({ compare: null });
    const noBefore = await post('/api/compare/after', { session: SID, win: 'w1' });
    expect([noBefore.statusCode, noBefore.json().error]).toEqual([409, 'This window has no before picture: press Snap before first.']);
    const b = await post('/api/compare/before', { session: SID, win: 'w1', kind: 'browser' });
    expect(b.statusCode, b.body).toBe(200);
    const c = b.json().compare;
    expect(c).toMatchObject({ sessionId: SID, kind: 'browser', from: 'snap', after: null, before: { url: 'http://localhost:5173/orders', width: 800, height: 600, scroll: { x: 0, y: 120 } } });
    expect(path.dirname(c.before.path)).toBe(uploads);
    expect(path.basename(c.before.path)).toMatch(/^before-\d{4}-\d\d-\d\d-\d\d-\d\d-\d\d\.png$/);
    const a = await post('/api/compare/after', { session: SID, win: 'w1' });
    expect(a.statusCode, a.body).toBe(200);
    expect(path.basename(a.json().compare.after.path)).toMatch(/^after-.*\.png$/);
    expect(calls).toEqual([`window ${SID}:w1`, `after ${SID}:w1 http://localhost:5173/orders y=120`]);
    const img = await get(`/api/compare/image?session=${SID}&win=w1&which=before`);
    expect([img.statusCode, img.headers['content-type'], img.headers['cache-control']]).toEqual([200, 'image/png', 'no-store']);
    expect(img.rawPayload.subarray(24).toString()).toBe('shot1');
    expect((await get(`/api/compare/image?session=${SID}&win=w1&which=after`)).rawPayload.subarray(24).toString()).toBe('shot2');
    expect((await get(`/api/compare/image?session=${SID}&win=w1&which=../x`)).statusCode).toBe(400);
    expect((await get(`/api/compare/image?session=${SID}&win=w2&which=before`)).statusCode).toBe(404); // another window's
    expect((await post('/api/compare/clear', { session: SID, win: 'w1' })).json()).toEqual({ ok: true });
    expect((await get(`/api/compare?session=${SID}&win=w1`)).json()).toEqual({ compare: null });
    expect((await get(`/api/compare/image?session=${SID}&win=w1&which=before`)).statusCode).toBe(404);
    expect(fs.existsSync(c.before.path)).toBe(true); // the files stay for Claude
  });

  it('a picture replaced by a link is not served', async () => {
    const b = (await post('/api/compare/before', { session: SID, win: 'w3', kind: 'browser' })).json().compare;
    fs.rmSync(b.before.path);
    fs.symlinkSync('/etc/hostname', b.before.path);
    expect((await get(`/api/compare/image?session=${SID}&win=w3&which=before`)).statusCode).toBe(404);
  });

  it('a Preview window: its page is opened at its size, at both pictures; bad ports and failures are said plainly', async () => {
    calls.length = 0;
    expect((await post('/api/compare/before', { session: SID, win: 'pv', kind: 'preview', port: 7600 })).json().error).toBe("Open a page in the Preview first (on a port it can show: from 1024 up, not CodeWorks' own or a blocked service).");
    for (const port of [3306, 18789]) expect((await post('/api/compare/before', { session: SID, win: 'pv', kind: 'preview', port })).statusCode).toBe(400);
    expect(calls).toEqual([]);
    const b = await post('/api/compare/before', { session: SID, win: 'pv', kind: 'preview', port: 5173, path: '/orders', width: 1000, height: 640 });
    expect(b.statusCode, b.body).toBe(200);
    expect(b.json().compare).toMatchObject({ kind: 'preview', target: { port: 5173, path: '/orders', width: 1000, height: 640 }, before: { width: 1000, height: 640 } });
    expect((await post('/api/compare/after', { session: SID, win: 'pv' })).statusCode).toBe(200);
    expect(calls).toEqual(['capture http://localhost:5173/orders 1000x640', 'capture http://localhost:5173/orders 1000x640']);
    previewFails = new CaptureError(502, 'Nothing answered on localhost:5173.');
    const f = await post('/api/compare/after', { session: SID, win: 'pv' });
    expect([f.statusCode, f.json().error]).toEqual([502, 'Nothing answered on localhost:5173.']);
    previewFails = new Error('Target closed\nstack');
    expect((await post('/api/compare/after', { session: SID, win: 'pv' })).json().error).toBe("The page couldn't be photographed: Target closed");
    previewFails = null;
  });

  it('a window with nothing open, a closed tab, an unknown session and a picture already being taken', async () => {
    tabOpen = false;
    expect((await post('/api/compare/before', { session: SID, win: 'w4', kind: 'browser' })).json().error).toBe('This browser window has nothing open yet.');
    tabOpen = true;
    expect((await post('/api/compare/before', { session: SID, win: 'w4', kind: 'browser' })).statusCode).toBe(200);
    tabOpen = false;
    expect((await post('/api/compare/after', { session: SID, win: 'w4' })).statusCode).toBe(409);
    tabOpen = true;
    expect((await post('/api/compare/before', { session: '99999999-2222-3333-4444-555555555555', win: 'w4', kind: 'browser' })).statusCode).toBe(404);
    expect((await post('/api/compare/before', { session: SID, win: 'a b', kind: 'browser' })).statusCode).toBe(400);
    let release = () => undefined as void;
    hold = new Promise<void>((r) => { release = r; });
    const first = post('/api/compare/before', { session: SID, win: 'w5', kind: 'browser' });
    await new Promise((r) => setTimeout(r, 20));
    const second = await post('/api/compare/before', { session: SID, win: 'w5', kind: 'browser' });
    expect([second.statusCode, second.json().error]).toEqual([429, 'A picture is already being taken for this window; wait a moment.']);
    hold = null; release();
    expect((await first).statusCode).toBe(200);
  });
});

describe('Pick starts a comparison', () => {
  it('sending picks takes the whole window too: saved, named in the message, and kept as the before picture', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cwba-pick-'));
    const proj = path.join(root, 'demo');
    fs.mkdirSync(proj);
    const t = makeCtx([root]);
    const SID = '22222222-2222-3333-4444-555555555555';
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: SID, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj } });
    const { default: v2Routes } = await import('../src/routes/v2.js');
    const { browsers } = await import('../src/services/browser.js');
    const { compares } = await import('../src/services/beforeAfter.js');
    const app = await buildApp(t.ctx, [v2Routes]);
    const item = { id: 'p1', n: 1, backendNodeId: 1, png: null, pageUrl: 'http://localhost:5173/', title: 'Shop', rect: null, info: { tag: 'h1', classes: [], selector: 'h1', html: '<h1>Hi</h1>' } };
    const picksOf = vi.spyOn(browsers, 'picksOf').mockImplementation(() => [item] as never);
    const whole = vi.spyOn(browsers, 'windowShot').mockResolvedValue({ png: png(800, 600, 'whole'), url: 'http://localhost:5173/', title: 'Shop', scroll: { x: 0, y: 40 }, width: 800, height: 600 });
    try {
      const post = () => app.inject({ method: 'POST', url: '/api/browser/pick', headers: { cookie: t.cookie, 'x-csrf-token': t.csrf }, payload: { session: SID, win: 'w1', picks: [{ id: 'p1', note: 'bigger' }] } });
      const r = await post();
      expect(r.statusCode, r.body).toBe(200);
      const c = r.json().compare;
      expect(c).toMatchObject({ sessionId: SID, kind: 'browser', from: 'pick', after: null, before: { scroll: { x: 0, y: 40 } } });
      expect(path.dirname(c.before.path)).toBe(path.join(fs.realpathSync(proj), '.codeworks', 'uploads'));
      expect(fs.readFileSync(c.before.path).subarray(24).toString()).toBe('whole');
      expect(r.json().text).toContain(`The whole window before the change: ${c.before.path}`);
      expect(compares.get(`${SID}:w1`)?.before.path).toBe(c.before.path);
      // A window that can't be photographed still sends its picks, without the line.
      whole.mockResolvedValue(null);
      const r2 = await post();
      expect(r2.statusCode).toBe(200);
      expect(r2.json().compare).toBeNull();
      expect(r2.json().text).not.toContain('whole window');
    } finally {
      picksOf.mockRestore(); whole.mockRestore(); compares.clear(`${SID}:w1`);
      await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
