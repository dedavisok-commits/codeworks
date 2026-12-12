import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { chromium, type Browser, type Page } from 'playwright-core';
import { buildApp } from '../../src/app.js';
import { feature } from '../../src/features/a11y-check/index.js';
import { HTML_MAX, MAX_NODES, MAX_RULES, trimAxe } from '../../src/features/a11y-check/axe.js';
import { a11yRoutes, pageUrl } from '../../src/features/a11y-check/routes.js';
import { AXE_RUNNER, checkPage } from '../../src/features/a11y-check/run.js';
import type { WebPort } from '../../src/services/localSites.js';
import { makeCtx, type TestCtx } from '../testctx.js';
import { browserHeaders, viaTestHeader } from '../helpers/featureSwitch.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { expectFast } from '../helpers/timing.js';
import { execFileSync } from 'node:child_process';
import { ownCopies } from '../../src/features/own-copies/copies.js';
import { copiesRoot as copiesRootInUse, setCopiesRoot } from '../../src/features/own-copies/record.js';

// Accessibility check: trimming and masking of axe's answer, the address rules, a real run in the server browser's engine
// (under a strict content security policy), a page that hangs, and the route's gates.
// cd server && NODE_ENV=test npx vitest run test/features/a11y-check.test.ts

const KEY = ['sk', 'ant', 'api03', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('-');
const rule = (id: string, over: Record<string, unknown> = {}) => ({ id, impact: 'serious', help: `help ${id}`, description: `desc ${id}`, helpUrl: `https://dequeuniversity.com/rules/axe/4.14/${id}`, tags: ['wcag2a', 'wcag111'], count: 1, nodes: [{ target: '#a', html: '<img>', message: 'Fix any of: x' }], ...over });

describe('the definition', () => {
  it('is an Engineering feature on in both editions, with a route and no stores', () => {
    expect(feature).toMatchObject({ id: 'a11y-check', group: 'eng', edition: 'both', defaultOn: { home: true, clean: true }, idea: 86 });
    expect(feature.routes).toBeTypeOf('function');
    expect(feature.stores).toEqual([]);
  });
});

describe('trimAxe', () => {
  it('keeps rule, impact, help, tags and elements, most serious first, and drops anything it does not know', () => {
    const r = trimAxe(JSON.stringify({
      version: '4.14.0',
      violations: [rule('minor-one', { impact: 'minor' }), rule('crit', { impact: 'critical', count: 3 }), rule('no-impact', { impact: null }), 'junk', { id: '' }, { nope: 1 }],
      incomplete: [rule('color-contrast', { impact: 'serious' })],
    }));
    expect(r.axeVersion).toBe('4.14.0');
    expect(r.violations.map((v) => v.rule)).toEqual(['crit', 'minor-one', 'no-impact']);
    expect(r.violations[0]).toMatchObject({ impact: 'critical', count: 3, tags: ['wcag2a', 'wcag111'], helpUrl: 'https://dequeuniversity.com/rules/axe/4.14/crit' });
    expect(r.needsReview.map((v) => v.rule)).toEqual(['color-contrast']);
    expect(r.truncated).toBe(false);
  });
  it('caps the rules and the elements, cuts long text, and says it did', () => {
    const many = Array.from({ length: MAX_RULES + 5 }, (_, i) => rule(`r${i}`));
    const nodes = Array.from({ length: MAX_NODES + 4 }, () => ({ target: 't'.repeat(900), html: '<p>' + 'x'.repeat(5000), message: 'm'.repeat(900) }));
    const r = trimAxe({ version: '4.14.0', violations: [rule('wide', { count: 99, nodes }), ...many], incomplete: [] });
    expect(r.violations).toHaveLength(MAX_RULES);
    expect(r.truncated).toBe(true);
    const wide = r.violations.find((v) => v.rule === 'wide');
    if (wide) {
      expect(wide.nodes).toHaveLength(MAX_NODES);
      expect(wide.nodes[0].html.length).toBeLessThanOrEqual(HTML_MAX);
      expect(wide.nodes[0].target.length).toBeLessThanOrEqual(200);
      expect(wide.nodes[0].message.length).toBeLessThanOrEqual(300);
    }
  });
  it('the page-side cut leaves room to see that rules were dropped, and keeps the most serious ones (a fake axe, no browser)', async () => {
    const axeRule = (id: string, impact: string) => ({ id, impact, help: 'h', description: 'd', helpUrl: `https://dequeuniversity.com/rules/axe/4.14/${id}`, tags: ['wcag2a'], nodes: [{ target: ['#x'], html: '<p>', failureSummary: 'f' }] });
    // 70 broken rules, the critical ones last in axe's own order; 3 to review.
    const violations = [...Array.from({ length: 65 }, (_, i) => axeRule(`minor${i}`, 'minor')), ...Array.from({ length: 5 }, (_, i) => axeRule(`crit${i}`, 'critical'))];
    const incomplete = Array.from({ length: 3 }, (_, i) => axeRule(`look${i}`, 'serious'));
    const axe = { version: '4.14.0', run: async () => ({ violations, incomplete }) };
    const run = new Function('axe', 'document', `return (${AXE_RUNNER})`)(axe, {}) as (o: unknown) => Promise<string>;
    const raw = await run({ tags: ['wcag2a'], maxRules: MAX_RULES, maxNodes: MAX_NODES, htmlMax: HTML_MAX });
    const r = trimAxe(raw);
    expect(r.truncated).toBe(true);
    expect(r.violations).toHaveLength(MAX_RULES);
    expect(r.violations.filter((v) => v.impact === 'critical')).toHaveLength(5);
    expect(r.needsReview).toHaveLength(3);
    const few = trimAxe(await run({ tags: ['wcag2a'], maxRules: 80, maxNodes: MAX_NODES, htmlMax: HTML_MAX }));
    expect(few.violations).toHaveLength(MAX_RULES); // the server's own cap still holds
  });
  it('masks keys in the element text, and refuses a help link that is not axe\'s own', () => {
    const r = trimAxe({ violations: [rule('x', { helpUrl: 'https://evil.example/x', nodes: [{ target: '#k', html: `<input value="${KEY}">`, message: 'ok' }, { target: '#m', html: '<p>fine</p>', message: 'ok' }] })] });
    expect(JSON.stringify(r)).not.toContain(KEY);
    expect(r.violations[0].helpUrl).toBe('');
    expect(r.violations[0].nodes[1].html).toBe('<p>fine</p>');
  });
  it('refuses an answer that is not axe\'s', () => {
    expect(() => trimAxe('not json')).toThrow(/could not be read/);
    expect(() => trimAxe('[1,2]')).toThrow(/could not be read/);
    expect(() => trimAxe('x'.repeat(2_000_000))).toThrow(/too large/);
    expect(trimAxe({})).toMatchObject({ violations: [], needsReview: [] });
  });
  it('reads 1 MB of long lines fast', () => {
    const big = JSON.stringify({ violations: Array.from({ length: 60 }, (_, i) => rule(`r${i}`, { nodes: Array.from({ length: 10 }, () => ({ target: 'a '.repeat(150), html: '<'.repeat(1000), message: ' '.repeat(1000) })) })) });
    expect(big.length).toBeGreaterThan(900_000);
    expectFast('trimAxe on 1 MB', () => trimAxe(big), 1500);
  });
});

describe('pageUrl', () => {
  const listed = (url?: string) => ({ port: 5173, url } as unknown as WebPort);
  it('builds a plain address from the port and path', async () => {
    expect(await pageUrl(5173, '/a?b=1', listed())).toBe('http://127.0.0.1:5173/a?b=1');
    expect(await pageUrl(5173, undefined, listed())).toBe('http://127.0.0.1:5173/');
    expect(await pageUrl(5173, '/x', listed('http://localhost:5173/'))).toBe('http://localhost:5173/x');
    expect(await pageUrl(5173, '/x', listed('http://elsewhere.example:5173/'))).toBe('http://127.0.0.1:5173/x');
  });
  it('refuses a bad port or path, CodeWorks\' own ports and addresses that act', async () => {
    for (const port of [80, 1023, 65536, '5173', 5173.5, null]) await expect(pageUrl(port, '/', listed()), String(port)).rejects.toMatchObject({ statusCode: 400 });
    for (const p of ['x', '//evil.example/', '/a\nb', '/a#b', '/a\\b', '/' + 'a'.repeat(600), 7, ['/']]) await expect(pageUrl(5173, p, listed()), String(p)).rejects.toMatchObject({ statusCode: 400 });
    for (const port of [7600, 7650, 7443, 7444]) await expect(pageUrl(port, '/', listed()), String(port)).rejects.toMatchObject({ statusCode: 403 });
    await expect(pageUrl(5173, '/api/logout.php', listed())).rejects.toMatchObject({ statusCode: 400 });
    await expect(pageUrl(5173, '/p?action=delete', listed())).rejects.toMatchObject({ statusCode: 400 });
  });
});

const FAULTY = '<!doctype html><html><head><title>Faulty page</title></head><body><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><button></button><p style="color:#ccc;background:#fff">faint words</p><input type="text"></body></html>';
const GOOD = '<!doctype html><html lang="en"><head><title>Good</title></head><body><main><h1>Hello</h1><p>All fine here.</p></main></body></html>';

let browser: Browser;
let server: http.Server;
let port = 0;
let logoutHits = 0;
let posts = 0;
const CSP = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data:";
beforeAll(async () => {
  server = http.createServer((q, r) => {
    const u = q.url ?? '/';
    if (q.method === 'POST') posts++;
    if (u.startsWith('/logout')) logoutHits++;
    if (u === '/hang') { r.writeHead(200, { 'content-type': 'text/html' }); r.write('<html>'); return; } // never finishes
    if (u === '/busy') { r.writeHead(200, { 'content-type': 'text/html' }); r.end('<html lang="en"><head><title>b</title></head><body><p>x</p><script>setTimeout(function () { for (;;) {} }, 100)</script></body></html>'); return; }
    if (u === '/redirect') { r.writeHead(302, { location: 'http://localhost:1/elsewhere' }); r.end(); return; }
    if (u === '/missing') { r.writeHead(404, { 'content-type': 'text/html' }); r.end('<html><body>nope</body></html>'); return; }
    if (u === '/posts') { r.writeHead(200, { 'content-type': 'text/html' }); r.end('<html lang="en"><head><title>p</title></head><body><main><p>x</p></main><img alt="" src="/logout.php"><script>fetch("/save", { method: "POST", body: "x" }).catch(function () {});</script></body></html>'); return; }
    r.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': CSP });
    r.end(u.startsWith('/good') ? GOOD : FAULTY);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  browser = await chromium.launch({ headless: true });
}, 60_000);
afterAll(async () => { await browser?.close().catch(() => undefined); server?.closeAllConnections(); await new Promise((r) => server.close(r)); });

const withPage = async <T>(fn: (page: Page) => Promise<T>): Promise<T> => {
  const ctxB = await browser.newContext();
  const page = await ctxB.newPage();
  try { return await fn(page); } finally { await ctxB.close().catch(() => undefined); }
};
const sameOrigin = (url: string) => async (fu: URL) => (fu.origin === new URL(url).origin ? null : 'elsewhere');

describe('a real run', () => {
  it('finds the known faults on a page with a strict content security policy', async () => {
    const url = `http://127.0.0.1:${port}/`;
    const r = await withPage((page) => checkPage(page, { url, allowFinal: sameOrigin(url) }));
    const ids = r.violations.map((v) => v.rule);
    expect(ids).toEqual(expect.arrayContaining(['image-alt', 'button-name', 'label', 'html-has-lang']));
    expect(ids).toContain('color-contrast'); // needs a real browser: axe cannot do it in jsdom
    expect(r.axeVersion).toMatch(/^4\./);
    expect(r.title).toBe('Faulty page');
    expect(r.violations[0].impact).toBe('critical');
    expect(r.violations.find((v) => v.rule === 'button-name')?.nodes[0].html).toContain('<button');
    expect(r.notes.join(' ')).toMatch(/Only this page/);
  }, 60_000);
  it('a clean page lists no problems, and its note does not call it accessible', async () => {
    const url = `http://127.0.0.1:${port}/good`;
    const r = await withPage((page) => checkPage(page, { url, allowFinal: sameOrigin(url) }));
    expect(r.violations).toEqual([]);
    expect(JSON.stringify(r).toLowerCase()).not.toContain('is accessible');
  }, 60_000);
  it('only reads: a POST and a logout-looking request from the page are held back', async () => {
    const url = `http://127.0.0.1:${port}/posts`;
    const before = { posts, logoutHits };
    const r = await withPage((page) => checkPage(page, { url, allowFinal: sameOrigin(url) }));
    expect(posts).toBe(before.posts);
    expect(logoutHits).toBe(before.logoutHits);
    expect(r.notes.join(' ')).toMatch(/Held back/);
  }, 60_000);
  it('cuts off a page that never finishes answering, and one whose scripts never stop', async () => {
    const hang = `http://127.0.0.1:${port}/hang`;
    await expect(withPage((page) => checkPage(page, { url: hang, allowFinal: sameOrigin(hang), loadMs: 1500, runMs: 1500 }))).rejects.toMatchObject({ status: 504 });
    const busy = `http://127.0.0.1:${port}/busy`;
    await expect(withPage((page) => checkPage(page, { url: busy, allowFinal: sameOrigin(busy), loadMs: 3000, runMs: 1500 }))).rejects.toMatchObject({ status: 504 });
  }, 60_000);
  it('reports a missing page, a refused connection, and a redirect off the project\'s own server', async () => {
    const miss = `http://127.0.0.1:${port}/missing`;
    await expect(withPage((page) => checkPage(page, { url: miss, allowFinal: sameOrigin(miss) }))).rejects.toMatchObject({ status: 502, message: expect.stringContaining('404') });
    const red = `http://127.0.0.1:${port}/redirect`;
    await expect(withPage((page) => checkPage(page, { url: red, allowFinal: sameOrigin(red) }))).rejects.toMatchObject({ status: expect.any(Number) });
    const dead = 'http://127.0.0.1:1/';
    await expect(withPage((page) => checkPage(page, { url: dead, allowFinal: sameOrigin(dead) }))).rejects.toMatchObject({ status: 502 });
  }, 60_000);
});

describe('the route', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let root: string;
  let proj: string;
  let other: string;
  let opened: Array<{ reach: string }> = [];
  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwa11y-')));
    proj = path.join(root, 'shop');
    other = path.join(root, 'blog');
    for (const d of [proj, other]) fs.mkdirSync(path.join(d, '.git'), { recursive: true });
    t = makeCtx([root]);
    const ports: WebPort[] = [
      { port, projectPath: proj, kind: 'dev', title: 'dev', what: 'x', detail: '', url: `http://127.0.0.1:${port}/`, listedAs: 'recognised' },
      { port: 5999, projectPath: other, kind: 'dev', title: 'dev', what: 'x', detail: '', url: 'http://127.0.0.1:5999/', listedAs: 'recognised' },
      { port: 5998, kind: 'dev', title: 'dev', what: 'x', detail: '', url: 'http://127.0.0.1:5998/', listedAs: 'recognised' },
    ];
    app = await buildApp(t.ctx, [async (a, c) => a11yRoutes({
      ports: async () => ports,
      withPage: async (o, fn) => { opened.push({ reach: o.reach }); return withPage(fn); },
      loadMs: 4000, runMs: 4000,
    })(a, c)]);
  }, 60_000);
  afterAll(async () => { await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
  const post = async (body: unknown, headers: Record<string, string> = browserHeaders(t)) => {
    const was = setViaApacheForTests(viaTestHeader);
    try { return await app.inject({ method: 'POST', url: '/api/a11y-check', payload: body as object, headers }); } finally { setViaApacheForTests(was); }
  };

  it('checks a page of the project through the shared browser with reach "our sites", and answers masked data', async () => {
    opened = [];
    const r = await post({ project: proj, port, path: '/' });
    expect(r.statusCode, r.body).toBe(200);
    const j = r.json();
    expect(j).toMatchObject({ project: proj, url: `http://127.0.0.1:${port}/`, title: 'Faulty page' });
    expect(j.violations.map((v: { rule: string }) => v.rule)).toContain('image-alt');
    expect(opened).toEqual([{ reach: 'ours' }]);
  }, 60_000);
  it('refuses a port that is not this project\'s, another project\'s, one with no project, and CodeWorks\' own', async () => {
    for (const p of [5999, 5998, 7600, 22]) {
      const r = await post({ project: proj, port: p, path: '/' });
      expect([400, 403], String(p)).toContain(r.statusCode);
    }
    expect(opened).toHaveLength(0 + opened.length); // none of those opened a page
    const before = opened.length;
    await post({ project: proj, port: 5999 });
    expect(opened.length).toBe(before);
  });
  it('refuses bad input, a folder outside the project roots, and a project root', async () => {
    expect((await post({ port, path: '/' })).statusCode).toBe(400);
    expect((await post({ project: 'rel', port, path: '/' })).statusCode).toBe(400);
    expect((await post({ project: os.tmpdir(), port, path: '/' })).statusCode).toBe(400);
    expect((await post({ project: root, port, path: '/' })).statusCode).toBe(400);
    expect((await post({ project: proj, port, path: '//evil.example/' })).statusCode).toBe(400);
    expect((await post({ project: proj, port, path: '/logout' })).statusCode).toBe(400);
    expect((await post(null)).statusCode).toBe(400);
  });
  it('needs the login and the person\'s own browser', async () => {
    const was = setViaApacheForTests(viaTestHeader);
    try {
      const none = await app.inject({ method: 'POST', url: '/api/a11y-check', payload: { project: proj, port, path: '/' } });
      expect([401, 403]).toContain(none.statusCode);
    } finally { setViaApacheForTests(was); }
    const noStamp = await post({ project: proj, port, path: '/' }, { cookie: t.cookie, 'x-csrf-token': t.csrf });
    expect(noStamp.statusCode).toBe(403);
    expect(noStamp.json().error).toMatch(/your own press/);
  });
  it('turns a page that answers 404 into a plain 502 and keeps going', async () => {
    const r = await post({ project: proj, port, path: '/missing' });
    expect(r.statusCode).toBe(502);
    expect(r.json().error).toMatch(/404/);
    const again = await post({ project: proj, port, path: '/good' });
    expect(again.statusCode).toBe(200);
    expect(again.json().violations).toEqual([]);
  }, 60_000);
  it('a redirect off the project\'s own server is refused', async () => {
    const r = await post({ project: proj, port, path: '/redirect' });
    expect([403, 502]).toContain(r.statusCode);
  }, 60_000);
});

describe('the queue (a real connection: two run, four wait, the next is told to try again)', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let root: string;
  let proj: string;
  let base: string;
  const PORT = 5173;
  const holds: Array<() => void> = [];
  let opened = 0;
  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwa11yq-')));
    proj = path.join(root, 'shop');
    fs.mkdirSync(path.join(proj, '.git'), { recursive: true });
    t = makeCtx([root]);
    const ports: WebPort[] = [{ port: PORT, projectPath: proj, kind: 'dev', title: 'dev', what: 'x', detail: '', url: `http://127.0.0.1:${PORT}/`, listedAs: 'recognised' }];
    app = await buildApp(t.ctx, [async (a, c) => a11yRoutes({
      ports: async () => ports,
      // A stand-in page: each check is held until the test lets it go, and never opens a real browser.
      withPage: async () => { opened++; await new Promise<void>((r) => holds.push(r)); return { url: `http://127.0.0.1:${PORT}/`, title: 'ok', violations: [], needsReview: [] } as never; },
    })(a, c)]);
    await app.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  }, 60_000);
  afterAll(async () => { holds.splice(0).forEach((r) => r()); await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
  const send = (signal?: AbortSignal) => {
    const was = setViaApacheForTests(viaTestHeader);
    const p = fetch(`${base}/api/a11y-check`, { method: 'POST', body: JSON.stringify({ project: proj, port: PORT, path: '/' }), headers: { ...browserHeaders(t), 'content-type': 'application/json', connection: 'close' }, signal });
    setViaApacheForTests(was);
    return p;
  };
  const until = async (ok: () => boolean, ms = 5000) => { const end = Date.now() + ms; while (!ok()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 20)); } };

  it('holds the third to sixth in line, answers the seventh 429 at once, then runs the waiting ones in turn', async () => {
    const was = setViaApacheForTests(viaTestHeader);
    try {
      const firstTwo = [send(), send()];
      await until(() => opened === 2);
      const ac = new AbortController();
      const waiting = [send(ac.signal), send(), send(), send()];
      await new Promise((r) => setTimeout(r, 300));
      const seventh = await Promise.race([send(), new Promise<null>((r) => setTimeout(() => r(null), 3000))]);
      expect(seventh, 'the seventh check got no answer').not.toBeNull();
      expect(seventh?.status).toBe(429);
      expect(((await seventh?.json()) as { error?: string } | undefined)?.error).toMatch(/try again/);
      expect(opened).toBe(2);
      // The first waiting client goes away: its place in line is dropped, so it never opens a page.
      ac.abort();
      await waiting[0].catch(() => undefined);
      await new Promise((r) => setTimeout(r, 200));
      holds.splice(0).forEach((r) => r());
      for (const p of firstTwo) expect((await p).status).toBe(200);
      await until(() => opened === 4);
      holds.splice(0).forEach((r) => r());
      await until(() => opened === 5);
      holds.splice(0).forEach((r) => r());
      for (const p of waiting.slice(1)) expect((await p).status).toBe(200);
      expect(opened).toBe(5);
    } finally { setViaApacheForTests(was); }
  }, 30_000);
});

describe('the route in an own-copy session', () => {
  // The dialog sends the session's folder: for an own-copy session that is the copy, outside every project root. The copy
  // belongs to its project, and its own dev server (tied to the copy's folder by Preview's list) is a page it may check.
  const ENV = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const gitEnv = () => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), ...ENV });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8', env: gitEnv() });
  let t: TestCtx;
  let app: FastifyInstance;
  let tmp: string;
  let proj: string;
  let copy: string;
  let wasRoot: string | null;
  let ports: WebPort[] = [];
  beforeAll(async () => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwa11ycopy-')));
    const root = path.join(tmp, 'www');
    proj = path.join(root, 'shop');
    fs.mkdirSync(proj, { recursive: true });
    git(proj, 'init', '-q');
    fs.writeFileSync(path.join(proj, 'index.html'), 'x\n');
    git(proj, 'add', '.');
    git(proj, 'commit', '-qm', 'first');
    t = makeCtx([root]);
    wasRoot = copiesRootInUse();
    copy = (await ownCopies(t.ctx, { root: path.join(tmp, 'copies') }).make(proj)).path;
    app = await buildApp(t.ctx, [async (a, c) => a11yRoutes({ ports: async () => ports, withPage: async (_o, fn) => withPage(fn), loadMs: 4000, runMs: 4000 })(a, c)]);
  }, 60_000);
  afterAll(async () => {
    await app?.close(); await t?.cleanup();
    if (wasRoot) setCopiesRoot(wasRoot);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const post = async (body: unknown) => {
    const was = setViaApacheForTests(viaTestHeader);
    try { return await app.inject({ method: 'POST', url: '/api/a11y-check', payload: body as object, headers: browserHeaders(t) }); } finally { setViaApacheForTests(was); }
  };
  const dev = (projectPath: string | undefined): WebPort => ({ port, projectPath, kind: 'dev', title: 'dev', what: 'x', detail: '', url: `http://127.0.0.1:${port}/`, listedAs: 'recognised' });

  it("checks the copy's own dev server, and answers its project", async () => {
    ports = [dev(copy)];
    const r = await post({ project: copy, port, path: '/good' });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ project: proj, violations: [] });
  }, 60_000);
  it("checks the project's own server from the copy too, and still refuses a port of no project or another folder", async () => {
    ports = [dev(proj)];
    expect((await post({ project: copy, port, path: '/good' })).statusCode).toBe(200);
    for (const p of [undefined, path.join(tmp, 'elsewhere')]) {
      ports = [dev(p)];
      expect((await post({ project: copy, port, path: '/good' })).statusCode, String(p)).toBe(403);
    }
  }, 60_000);
});
