import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { HOOK_TOKEN } from '../../src/config.js';
import featureRoutes from '../../src/routes/features.js';
import { browserHeaders, setFeature, viaTestHeader } from '../helpers/featureSwitch.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { featureOn, featureStores, loadFeatures, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { upNext, type UpNext } from '../../src/services/upNext.js';
import { waiting } from '../../src/services/waiting.js';
import { deskStore, DeskStore as DeskStoreClass, parseDeskFile, EXPIRE_MS, MAX_PER_SESSION, MAX_PROMPT, type DeskStore } from '../../src/features/handoff-desk/store.js';
import { cleanPrompt, cleanTitle, plainText } from '../../src/features/handoff-desk/checks.js';
import { sentHeader } from '../../src/features/handoff-desk/routes.js';
import { makeCtx, type TestCtx } from '../testctx.js';
import { TEST_FOLDER } from '../../src/lib/testRuns.js';
import { expectFast } from '../helpers/timing.js';

// The Handoff Desk: a session drops a request for another project with the bridge's handoff_request; the owner
// reads it on the Desk and presses Send, which puts it in a session of that project's Up next. Checked: the private store,
// that no place is refused by name any more (the off-limits rule is gone, 2026-12-05), hands-off targets, masking, sizes
// and caps, person-only routes, the Send's second check, Needs you, expiry, the off state.

// A made-up key, built in pieces so no scanner takes this file for a leak.
const GOOGLE_KEY = 'AIza' + 'SyA1b2C3d4E5f6G7h8I9j0KlMnOpQrStUvW';
/** A made-up place that an old-style off-limits section names in the test's own CLAUDE.md: the Desk no longer reads it. */
const FORBIDDEN = 'zzforbiddenplace';

describe('texts (checks.ts)', () => {
  it('takes out control characters and the marks that reorder text; never cuts, refuses over the limit', () => {
    expect(plainText('a\u0007b\u202ec\r\nd\u200be')).toBe('abc\nde');
    expect(cleanTitle('  Fix\nthe   header ')).toBe('Fix the header');
    expect(() => cleanTitle('')).toThrow(/short title/);
    expect(() => cleanTitle('x'.repeat(201))).toThrow(/over 200/);
    expect(() => cleanPrompt('x'.repeat(MAX_PROMPT + 1))).toThrow(/over 19,500/);
    const atLimit = `${'a short line of the prompt\n'.repeat(MAX_PROMPT / 25)}`.slice(0, MAX_PROMPT);
    expect(cleanPrompt(atLimit).prompt).toBe(atLimit.trim());
    // The masking's own rule: a single line over 1000 characters is hidden whole.
    expect(cleanPrompt('x'.repeat(1200)).prompt).toMatch(/^\[hidden: /);
  });
  it('masks a key before anything is kept', () => {
    const r = cleanPrompt(`Use this key:\nMAPS_KEY=${GOOGLE_KEY}\nthen test.`);
    expect(r.masked).toBe(true);
    expect(r.prompt).not.toContain(GOOGLE_KEY.slice(6));
    expect(cleanTitle(`Key ${GOOGLE_KEY}`)).not.toContain(GOOGLE_KEY.slice(6));
  });
  it('a prompt that masking makes longer than the limit is refused, never cut; what is kept always passes again at Send', () => {
    // Each "DB_PASS=a" masks to "DB_PASS=••••" (3 characters longer), so this 19,239-character prompt is over 19,500 once masked.
    const lines: string[] = [];
    for (let i = 0; i < 1040; i++) lines.push(i % 2 ? 'Set these in the env file:' : 'DB_PASS=a');
    const grows = lines.join('\n');
    expect(grows.length).toBeLessThanOrEqual(MAX_PROMPT);
    expect(() => cleanPrompt(grows)).toThrow(/over 19,500 characters once keys and passwords are masked/);
    // Anything it does keep can be cleaned a second time (Send runs cleanPrompt again on the saved text).
    for (const n of [200, 600, 900]) {
      const kept = cleanPrompt(lines.slice(0, n).join('\n')).prompt;
      expect(kept.length).toBeLessThanOrEqual(MAX_PROMPT);
      expect(cleanPrompt(kept).prompt).toBe(kept);
    }
  });
  it('a 1 MB input is refused quickly, before any regex runs over it', () => {
    const big = `${'a'.repeat(1024 * 1024)}`;
    expectFast('a 1 MB prompt and title', () => { expect(() => cleanPrompt(big)).toThrow(/over/); expect(() => cleanTitle(big)).toThrow(/over/); }, 200);
    const near = `${'word '.repeat(3900)}\n`.slice(0, MAX_PROMPT);
    expectFast('a prompt at the limit', () => cleanPrompt(near), 500);
  });
  it('a file changed by hand is read back with only the requests that pass every check', () => {
    const good = { id: 'h2', from: { sessionId: 's1', project: 'a', projectPath: '/p/a' }, to: { project: 'b', projectPath: '/p/b' }, title: 'T', prompt: 'P', masked: false, addedAt: 1, expiresAt: 2 };
    const f = parseDeskFile(JSON.stringify({ v: 1, next: 1, requests: [good, { ...good, id: 'x' }, { ...good, id: 'h3', to: { project: 'b', projectPath: 'relative' } }, good] }));
    expect(f.requests.map((r) => r.id)).toEqual(['h2']);
    expect(f.next).toBe(3);
    expect(parseDeskFile('not json').requests).toEqual([]);
  });
  it('a desk file that is there but cannot be read is never saved over: add and put back refuse, the requests stay', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-unreadable-'));
    try {
      const s = new DeskStoreClass({ dir });
      const from = { sessionId: 's1', project: 'a', projectPath: '/p/a' };
      const to = { project: 'b', projectPath: '/p/b' };
      const first = s.add({ from, to, title: 'One', prompt: 'P', masked: false });
      s.add({ from, to, title: 'Two', prompt: 'P', masked: false });
      const saved = fs.readFileSync(s.file, 'utf8');
      // A second hard link (a backup made by hard links) makes the file unreadable for the Desk.
      fs.linkSync(s.file, path.join(dir, 'backup.json'));
      // A lasting problem is said as one, not "try again in a moment".
      expect(() => s.add({ from, to, title: 'Three', prompt: 'P', masked: false })).toThrow(/second name \(a hard link/);
      expect(() => s.putBack(first)).toThrow(/until the file is put right/);
      expect(fs.readFileSync(s.file, 'utf8')).toBe(saved);
      fs.unlinkSync(path.join(dir, 'backup.json'));
      // A body that doesn't parse is not "no desk" either.
      fs.writeFileSync(s.file, '{"v":1,"next":3,"requests":[', { mode: 0o600 });
      expect(() => s.add({ from, to, title: 'Three', prompt: 'P', masked: false })).toThrow(/couldn't read/);
      // Delete project's erase fails too (listed as not removed), never reads as nothing to remove.
      expect(() => s.eraseProject('/p/a')).toThrow(/couldn't read/);
      expect(fs.readFileSync(s.file, 'utf8')).toBe('{"v":1,"next":3,"requests":[');
      // Over 8 MB: lasting too, and the file is left as it was.
      fs.writeFileSync(s.file, 'x'.repeat(8 * 1024 * 1024 + 1), { mode: 0o600 });
      expect(() => s.add({ from, to, title: 'Three', prompt: 'P', masked: false })).toThrow(/over 8 MB/);
      expect(fs.statSync(s.file).size).toBe(8 * 1024 * 1024 + 1);
      // A request that can't be kept as it was is never silently left out of a put-back.
      fs.unlinkSync(s.file);
      expect(() => s.putBack({ ...first, title: '' })).toThrow(/not put back/);
      expect(fs.existsSync(s.file)).toBe(false);
      // No file at all is an empty Desk.
      expect(s.add({ from, to, title: 'Three', prompt: 'P', masked: false }).id).toBe('h1');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('the Handoff Desk through its routes', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let root: string;
  let state: string;
  let desk: DeskStore;
  let u: UpNext;
  const proj = (name: string) => path.join(root, name);
  /**
   * The owner's call. Edit, dismiss and send name the request as the window does: its id, and the addedAt and editedAt it
   * was shown (each filled in here unless the payload gives that key).
   */
  const owner = (url: string, payload: unknown, headers: Record<string, string> = browserHeaders(t)) => {
    const b = payload as Record<string, unknown>;
    const named = /\/(edit|dismiss|send)$/.test(url) && !!b;
    const r = named ? desk.list().find((x) => x.id === b.id) : undefined;
    const fill = r ? { ...(b.addedAt === undefined ? { addedAt: r.addedAt } : {}), ...(!('editedAt' in b) && r.editedAt !== undefined ? { editedAt: r.editedAt } : {}) } : {};
    return app.inject({ method: 'POST', url, headers, payload: { ...b, ...fill } as object });
  };
  const drop = (body: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: '/api/mod/handoff-desk/add', payload: body, headers: { authorization: `Bearer ${HOOK_TOKEN}` }, remoteAddress: '127.0.0.1' });
  let panes = 0;
  function session(project: string): string {
    const id = crypto.randomUUID();
    fs.mkdirSync(path.join(proj(project), '.codeworks'), { recursive: true });
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project, agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj(project) } });
    const v = t.ctx.sessions.get(id)!;
    v.taskFile = path.join(proj(project), '.codeworks', `task-${id.slice(0, 8)}.md`);
    v.tmux = `cw-hdesk-test-${process.pid}-${++panes}`;
    v.status = 'idle';
    return id;
  }
  const REQ = { project: 'beta', title: 'Fix the header colour', prompt: 'The header is unreadable in dark mode.\nFix theme.css and check both themes.' };

  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwdesk-')));
    state = path.join(root, '.state');
    for (const p of ['alpha', 'beta', FORBIDDEN]) fs.mkdirSync(proj(p), { recursive: true });
    t = makeCtx([root]);
    // An old-style off-limits section in the project root's CLAUDE.md, naming one folder: nothing reads it any more.
    fs.writeFileSync(path.join(root, 'CLAUDE.md'), `# Rules\n\n## HARD RULE: off limits\n\n**Off limits:**\n- \`${proj(FORBIDDEN)}\`, all of it.\n`);
    setViaApacheForTests(viaTestHeader);
    const f = await loadFeatures(t.ctx);
    expect(f.problems.filter((p) => /handoff-desk/.test(p))).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    await startFeatureServices(t.ctx);
    desk = deskStore(t.ctx);
    desk.dir = path.join(state, 'handoff-desk');
    u = upNext(t.ctx, { dir: path.join(state, 'up-next'), termOf: () => ({ screen: async () => '', paste: async () => undefined, sendKeys: async () => undefined }), sleep: async () => undefined });
  });
  afterAll(async () => { setCallingPane(null); setViaApacheForTests(null); await stopFeatures(); await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
  beforeEach(() => { fs.rmSync(state, { recursive: true, force: true }); setCallingPane(null); });

  it('is on in both editions by default, and off answers the marked 404 with nothing kept', async () => {
    expect(featureOn('handoff-desk')).toBe(true);
    expect((await setFeature(app, t, 'handoff-desk', false)).statusCode).toBe(200);
    const off = await drop({ sessionId: session('alpha'), ...REQ });
    expect(off.statusCode).toBe(404);
    expect(off.headers['x-codeworks-feature-off']).toBe('handoff-desk');
    expect((await owner('/api/handoff-desk/list', {})).json()).toEqual({ error: 'Not found', featureOff: 'handoff-desk' });
    expect(fs.existsSync(desk.file)).toBe(false);
    expect((await setFeature(app, t, 'handoff-desk', true)).statusCode).toBe(200);
  });

  it('a dropped request is kept privately, from the session\'s own project; the owner sees it with the sessions that can take it', async () => {
    const a = session('alpha');
    const b = session('beta');
    const r = await drop({ sessionId: a, ...REQ, from: 'beta' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ ok: true, id: 'h1' });
    expect(r.json().text).toMatch(/^Put on the Handoff Desk as h1, for beta\..*nothing goes to that project until they press Send/);
    expect(fs.statSync(desk.dir).mode & 0o777).toBe(0o700);
    expect(fs.statSync(desk.file).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(proj('alpha')).filter((e) => e !== '.codeworks')).toEqual([]);
    const list = (await owner('/api/handoff-desk/list', {})).json();
    expect(list.requests).toHaveLength(1);
    expect(list.requests[0]).toMatchObject({ id: 'h1', from: { sessionId: a, project: 'alpha', projectPath: proj('alpha') }, to: { project: 'beta', projectPath: proj('beta') }, title: REQ.title, prompt: REQ.prompt, masked: false, fromRunning: true });
    expect(list.requests[0].sessions.map((s: { id: string }) => s.id)).toEqual([b]);
    // By folder works too.
    expect((await drop({ sessionId: a, ...REQ, project: proj('beta'), title: 'Second' })).json().id).toBe('h2');
  });

  it('refuses its own project, an unknown project, a folder that is no project, empty fields, and the same title twice', async () => {
    const a = session('alpha');
    expect((await drop({ sessionId: a, ...REQ, project: 'alpha' })).json().error).toMatch(/this session's own project/);
    expect((await drop({ sessionId: a, ...REQ, project: 'nowhere' })).statusCode).toBe(404);
    expect((await drop({ sessionId: a, ...REQ, project: root })).statusCode).toBe(400);
    expect((await drop({ sessionId: a, ...REQ, title: ' ' })).statusCode).toBe(400);
    expect((await drop({ sessionId: a, ...REQ, prompt: '' })).statusCode).toBe(400);
    expect((await drop({ sessionId: a, ...REQ })).statusCode).toBe(200);
    expect((await drop({ sessionId: a, ...REQ })).json().error).toMatch(/already on the Handoff Desk \(h1\)/);
    // The loader's own checks: no hook key, a session CodeWorks doesn't know.
    expect((await app.inject({ method: 'POST', url: '/api/mod/handoff-desk/add', payload: { sessionId: a, ...REQ } })).statusCode).toBe(401);
    expect((await drop({ sessionId: crypto.randomUUID(), ...REQ })).statusCode).toBe(403);
    expect(desk.list()).toHaveLength(1);
  });

  it('no place is refused by name: a target and texts naming the place an old off-limits section names all go through', async () => {
    const a = session('alpha');
    const bodies = [{ ...REQ, project: FORBIDDEN, title: 'One' }, { ...REQ, project: proj(FORBIDDEN), title: 'Two' },
      { ...REQ, title: 'Three', prompt: `Also look in ${proj('beta')} and ${proj(FORBIDDEN)}/x` }, { ...REQ, title: `About ${FORBIDDEN.toUpperCase()}` }];
    for (const body of bodies) {
      const r = await drop({ sessionId: a, ...body });
      expect(r.statusCode, r.body).toBe(200);
    }
    expect(desk.list().map((r) => [r.to.project, r.title])).toEqual([[FORBIDDEN, 'One'], [FORBIDDEN, 'Two'], ['beta', 'Three'], ['beta', `About ${FORBIDDEN.toUpperCase()}`]]);
    const list = (await owner('/api/handoff-desk/list', {})).json();
    expect(list.requests).toHaveLength(4);
  });

  it("a session in any project is passed on by its project's own name, on the Desk, Home and the other session", async () => {
    const f = session(FORBIDDEN);
    const b = session('beta');
    const r = await drop({ sessionId: f, ...REQ });
    expect(r.statusCode).toBe(200);
    const list = (await owner('/api/handoff-desk/list', {})).json();
    expect(list.requests[0].from).toMatchObject({ sessionId: f, project: FORBIDDEN, projectPath: proj(FORBIDDEN) });
    const rows = waiting(t.ctx).list().items.filter((i) => i.kind === 'desk');
    expect(rows.map((i) => i.text)).toEqual([`From ${FORBIDDEN}: ${REQ.title}`]);
    expect((await owner('/api/handoff-desk/send', { id: 'h1', session: b })).statusCode).toBe(200);
    const job = u.list(t.ctx.sessions.get(b)!).list![0];
    expect(job.text).toMatch(new RegExp(`^\\[Handoff Desk h1: a request from a session in the ${FORBIDDEN} project, titled`));
  });

  it('masks a key in the prompt before it is kept or shown', async () => {
    const r = await drop({ sessionId: session('alpha'), ...REQ, prompt: `Set this:\nMAPS_KEY=${GOOGLE_KEY}\nthen deploy.` });
    expect(r.json().text).toMatch(/masked/);
    expect(fs.readFileSync(desk.file, 'utf8')).not.toContain(GOOGLE_KEY.slice(6));
    expect(JSON.stringify((await owner('/api/handoff-desk/list', {})).json())).not.toContain(GOOGLE_KEY.slice(6));
  });

  it('caps: a session may have MAX_PER_SESSION waiting; requests expire and the prune drops them', async () => {
    const a = session('alpha');
    for (let i = 0; i < MAX_PER_SESSION; i++) expect((await drop({ sessionId: a, ...REQ, title: `T${i}` })).statusCode).toBe(200);
    const over = await drop({ sessionId: a, ...REQ, title: 'one more' });
    expect(over.statusCode).toBe(429);
    expect(over.json().error).toMatch(/already has 10 requests waiting/);
    const later = Date.now() + EXPIRE_MS + 1000;
    expect(desk.list(later)).toEqual([]);
    const store = featureStores().find((s) => s.feature === 'handoff-desk')!.store;
    expect(await store.prune!(t.ctx, later)).toBe(MAX_PER_SESSION);
    expect(desk.list()).toEqual([]);
  });

  it('a request the Desk hides (its target has since become hands off) never blocks a new one: no cap counted against it, and it leaves the file', async () => {
    const a = session('alpha');
    // Requests already waiting for a project that is hands off now (CodeWorks' own test project): put in the store
    // directly, since the add route refuses such a target today.
    const from = { sessionId: a, project: 'alpha', projectPath: proj('alpha') };
    const gone = { project: path.basename(TEST_FOLDER), projectPath: TEST_FOLDER };
    for (let i = 0; i < MAX_PER_SESSION; i++) desk.add({ from, to: gone, title: `Hidden ${i}`, prompt: `Part ${i}.`, masked: false });
    expect(desk.list()).toHaveLength(MAX_PER_SESSION);
    // The owner's Desk and its count show none of them.
    expect((await owner('/api/handoff-desk/list', {})).json().requests).toEqual([]);
    expect((await owner('/api/handoff-desk/count', {})).json().count).toBe(0);
    // A new request from the same session is taken, not refused as over the per-session limit.
    const again = await drop({ sessionId: a, ...REQ, title: 'Fix login' });
    expect(again.statusCode, again.body).toBe(200);
    expect(desk.list().map((r) => r.title)).toEqual(['Fix login']);
    expect((await owner('/api/handoff-desk/list', {})).json().requests.map((r: { title: string }) => r.title)).toEqual(['Fix login']);
  });

  it('only the person reads, edits, dismisses or sends: a Claude session, no Apache, no stamp, no CSRF are refused', async () => {
    session('beta');
    await drop({ sessionId: session('alpha'), ...REQ });
    const bodies: Array<[string, Record<string, unknown>]> = [['/api/handoff-desk/list', {}], ['/api/handoff-desk/edit', { id: 'h1', title: 'x' }], ['/api/handoff-desk/dismiss', { id: 'h1' }], ['/api/handoff-desk/send', { id: 'h1', session: 'x' }]];
    for (const [url, body] of bodies) {
      setCallingPane(async () => ({ tmux: 'cw-alpha-1', id: 'whoever' }));
      const fromSession = await owner(url, body);
      expect(fromSession.statusCode).toBe(403);
      expect(fromSession.json().error).toMatch(/^Only you can read, change or send Handoff Desk requests.*came from a Claude session/);
      setCallingPane(null);
      const h = browserHeaders(t);
      expect((await owner(url, body, { cookie: h.cookie, 'x-csrf-token': h['x-csrf-token'], 'x-cw-device': h['x-cw-device'] })).statusCode).toBe(403);
      expect((await owner(url, body, { cookie: h.cookie, 'x-csrf-token': h['x-csrf-token'], 'x-test-via': 'apache' })).statusCode).toBe(403);
      expect((await owner(url, body, { cookie: h.cookie, 'x-cw-device': h['x-cw-device'], 'x-test-via': 'apache' })).statusCode).toBe(403);
      expect((await app.inject({ method: 'GET', url, headers: browserHeaders(t) })).statusCode).toBe(404);
    }
    expect(desk.list().map((r) => r.title)).toEqual([REQ.title]);
  });

  it('edit and dismiss', async () => {
    await drop({ sessionId: session('alpha'), ...REQ });
    const e = await owner('/api/handoff-desk/edit', { id: 'h1', title: 'New title', prompt: `Edited.\nTOKEN=${GOOGLE_KEY}` });
    expect(e.json().request).toMatchObject({ title: 'New title', masked: true });
    expect(e.json().request.prompt).not.toContain(GOOGLE_KEY.slice(6));
    expect((await owner('/api/handoff-desk/edit', { id: 'h1', prompt: `see ${proj(FORBIDDEN)}` })).statusCode).toBe(200);
    expect((await owner('/api/handoff-desk/edit', { id: 'h9', title: 'x' })).statusCode).toBe(404);
    expect((await owner('/api/handoff-desk/dismiss', { id: 'h1' })).json()).toEqual({ ok: true });
    expect(desk.list()).toEqual([]);
    expect((await owner('/api/handoff-desk/dismiss', { id: 'h1' })).statusCode).toBe(404);
  });

  it("Send puts the text the owner sees into the chosen session's Up next, with where it came from, and takes it off the Desk", async () => {
    const a = session('alpha');
    const b = session('beta');
    await drop({ sessionId: a, ...REQ });
    const r = await owner('/api/handoff-desk/send', { id: 'h1', session: b, prompt: `${REQ.prompt}\nAlso the footer.` });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ ok: true, job: { session: b } });
    const jobs = u.list(t.ctx.sessions.get(b)!).list!;
    expect(jobs).toHaveLength(1);
    expect(jobs[0].text.endsWith(`\n\n${REQ.prompt}\nAlso the footer.`)).toBe(true);
    expect(sentHeader({ id: 'h1', from: { sessionId: a, project: 'alpha', projectPath: proj('alpha') }, title: 'T' }, 'Sam')).toBe('[Handoff Desk h1: a request from a session in the alpha project, titled "T". Sam read it and pressed Send. It is that session\'s text, passed on as written.]');
    expect(jobs[0].text).toMatch(/^\[Handoff Desk h1: a request from a session in the alpha project, titled "Fix the header colour"\. .+ read it and pressed Send\./);
    expect(desk.list()).toEqual([]);
    // Sent ones go out of sight: a second Send finds nothing.
    expect((await owner('/api/handoff-desk/send', { id: 'h1', session: b })).statusCode).toBe(404);
  });

  it('Send checks again: a session of another project, an ended one; the request stays', async () => {
    const a = session('alpha');
    const b = session('beta');
    await drop({ sessionId: a, ...REQ });
    const wrong = await owner('/api/handoff-desk/send', { id: 'h1', session: a });
    expect(wrong.statusCode).toBe(409);
    expect(wrong.json().error).toMatch(/wasn't started in beta.*stays on the Desk/);
    t.ctx.sessions.get(b)!.status = 'done';
    expect((await owner('/api/handoff-desk/send', { id: 'h1', session: b })).json().error).toMatch(/has ended/);
    const c = session('beta');
    expect(desk.list()).toHaveLength(1);
    expect(u.list(t.ctx.sessions.get(c)!).list).toEqual([]);
  });

  it('a request waits on Needs you under the project it is for, until it is sent', async () => {
    const a = session('alpha');
    await drop({ sessionId: a, ...REQ });
    const rows = waiting(t.ctx).list().items.filter((i) => i.kind === 'desk');
    expect(rows).toEqual([expect.objectContaining({ key: 'desk:h1', kind: 'desk', text: `From alpha: ${REQ.title}`, project: 'beta', projectPath: proj('beta'), deskId: 'h1', basis: 'added' })]);
    expect(rows[0].sessionId).toBeUndefined();
    expect((await owner('/api/handoff-desk/count', {})).json()).toEqual({ count: 1 });
    expect(JSON.stringify(rows)).not.toContain('dark mode');
    await owner('/api/handoff-desk/dismiss', { id: 'h1' });
    expect(waiting(t.ctx).list().items.filter((i) => i.kind === 'desk')).toEqual([]);
  });

  it('Delete project and the export see the requests from or to a project', async () => {
    await drop({ sessionId: session('alpha'), ...REQ });
    const store = featureStores().find((s) => s.feature === 'handoff-desk')!.store;
    if (!store.perProject) throw new Error('per project');
    const files = await store.exportProject(t.ctx, proj('beta'));
    expect(files.map((f) => f.path)).toEqual(['requests.json']);
    await store.eraseProject(t.ctx, proj('alpha'));
    expect(desk.list()).toEqual([]);
  });

  it('each press names the request as shown: a different addedAt is refused and nothing changes', async () => {
    const b = session('beta');
    await drop({ sessionId: session('alpha'), ...REQ });
    const at = desk.list()[0].addedAt;
    for (const [url, body] of [['/api/handoff-desk/edit', { title: 'x' }], ['/api/handoff-desk/dismiss', {}], ['/api/handoff-desk/send', { session: b }]] as const) {
      const r = await owner(url, { id: 'h1', addedAt: at - 1, ...body });
      expect(r.statusCode).toBe(409);
      expect(r.json().error).toMatch(/changed since the Desk showed it/);
      expect((await owner(url, { id: 'h1', ...body, addedAt: 'x' })).statusCode).toBe(409);
    }
    expect(desk.list().map((r) => r.title)).toEqual([REQ.title]);
    expect(u.list(t.ctx.sessions.get(b)!).list).toEqual([]);
  });

  it('a press made on the request as it was before an edit in another window is refused, and nothing changes', async () => {
    const b = session('beta');
    await drop({ sessionId: session('alpha'), ...REQ });
    // The other window: shown the request before any edit (no editedAt), it saves an edit.
    expect((await owner('/api/handoff-desk/edit', { id: 'h1', prompt: 'Edited in window B.' })).statusCode).toBe(200);
    const after = desk.list();
    expect(after[0].editedAt).toEqual(expect.any(Number));
    // This window still shows the request as it was before that edit (no editedAt).
    for (const [url, body] of [['/api/handoff-desk/edit', { prompt: 'Old text from window A.' }], ['/api/handoff-desk/dismiss', {}], ['/api/handoff-desk/send', { session: b }]] as const) {
      for (const stale of [null, after[0].editedAt! - 1]) {
        const r = await owner(url, { id: 'h1', ...body, editedAt: stale });
        expect(r.statusCode).toBe(409);
        expect(r.json().error).toMatch(/changed since the Desk showed it/);
      }
    }
    expect(desk.list()).toEqual(after);
    expect(u.list(t.ctx.sessions.get(b)!).list).toEqual([]);
    // Shown as it is now, the press goes.
    expect((await owner('/api/handoff-desk/dismiss', { id: 'h1' })).statusCode).toBe(200);
  });

  it("Send puts the request back as it was when Up next refuses the job; the count route is person-only", async () => {
    const b = session('beta');
    await drop({ sessionId: session('alpha'), ...REQ });
    const before = desk.list();
    const v = t.ctx.sessions.get(b)!;
    for (let i = 0; i < 50; i++) u.add(v, { text: `job ${i}`, paused: true });
    const r = await owner('/api/handoff-desk/send', { id: 'h1', session: b });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/50 jobs are already waiting/);
    expect(desk.list()).toEqual(before);
    setCallingPane(async () => ({ tmux: 'cw-alpha-1', id: 'whoever' }));
    expect((await owner('/api/handoff-desk/count', {})).statusCode).toBe(403);
    setCallingPane(null);
  });

  it('Send says plainly when the request could not be put back after Up next refused it', async () => {
    const b = session('beta');
    await drop({ sessionId: session('alpha'), ...REQ });
    const v = t.ctx.sessions.get(b)!;
    for (let i = 0; i < 50; i++) u.add(v, { text: `job ${i}`, paused: true });
    const spy = vi.spyOn(desk, 'putBack').mockImplementation(() => { throw new Error('the Handoff Desk is full'); });
    try {
      const r = await owner('/api/handoff-desk/send', { id: 'h1', session: b });
      expect(r.statusCode).toBe(409);
      expect(r.json().error).toMatch(/50 jobs are already waiting.*could not be put back on the Handoff Desk \(the Handoff Desk is full\), so it is no longer there\. Ask alpha's session to add "Fix the header colour" again\./);
    } finally { spy.mockRestore(); }
  });
});
