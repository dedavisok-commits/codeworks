import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { HOOK_TOKEN, PROXY_SECRET } from '../../src/config.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import consoleRoutes from '../../src/routes/console.js';
import { setFeature } from '../helpers/featureSwitch.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { featureOn, featureStores, loadFeatures, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { consoleJobs, type ConsoleBrowser, type ConsoleJobs } from '../../src/services/consoleJobs.js';
import { checkCard, cleanCard, cleanDay, cleanKeyInput, historyLine } from '../../src/features/key-ring/card.js';
import { cardHit } from '../../src/features/key-ring/secretCheck.js';
import { keyHit, lineHit, plain } from '../../src/lib/secretLine.js';
import { keyRing, MAX_CARDS, parseKeysFile, type KeyRing } from '../../src/features/key-ring/store.js';
import { makeCtx, type TestCtx } from '../testctx.js';
import { expectFast } from '../helpers/timing.js';
import { testSites } from '../consoleSites.js';

// The Key ring: the checks on a card (never a value), the private store, the bridge's console_key route through an
// approved console job, the owner's person-only list and edits, the History's own secret check, and the off state.

// Made-up keys, built in pieces so no scanner takes this file for a leak.
const GOOGLE_KEY = 'AIza' + 'SyA1b2C3d4E5f6G7h8I9j0KlMnOpQrStUvW';
const ANTHROPIC_KEY = 'sk-ant-api03-' + 'Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb7cDe0fGh3iJk6lMn9oPq2rSt5uVw8xYz';
const GOOD = { name: 'Maps API key', kind: 'api-key', where: '/srv/demo/.env (MAPS_KEY)', can: 'Calls the Maps API from the site only' };
const fail = (f: () => unknown): { code?: number; message: string } => {
  try { f(); } catch (e) { return { code: (e as { statusCode?: number }).statusCode, message: (e as Error).message }; }
  throw new Error('expected it to throw');
};

describe('the narrow check for History lines, notes and summaries (secretCheck.ts keyHit)', () => {
  it('lets everyday console words through', () => {
    for (const t of [
      'Turned on Basic authentication', 'Filled in Basic information', 'Token: refreshed', 'Bearer tokens are used by the API',
      'Made OAuth client 123456789012-abcdefgh1234ijkl5678mnop.apps.googleusercontent.com', 'Key id 3f2a9c1b8e7d6f5a4b3c2d1e0f9a8b7c6d5e4f3a',
      'Service account 6f1c2a3b-1234-4abc-9def-0123456789ab', 'commit 0123456789abcdef0123456789abcdef01234567',
      'Bucket my-app-assets-2026-11-02-production-eu-west1', 'Uploaded myappassets20261102prod.tar.gz', 'Created the MyProject2Admin role',
      'Turned on the Maps API in console project my-app-1234; key saved in /etc/my-app/maps-key', 'Set MAPS_KEY in .env', 'api_key=${MAPS_KEY}',
      'firebase-adminsdk-abc12@my-app-1234.iam.gserviceaccount.com', 'x'.repeat(1000), 'menu '.repeat(4000),
    ]) expect([t, keyHit(t)]).toEqual([t, null]);
  });
  it('catches key formats, NAME=value, a value after Bearer/Basic/Token, a login in an address and long random strings, and says which', () => {
    const cases: Array<[string, RegExp]> = [
      [GOOGLE_KEY, /known key format/], [`MAPS_KEY=${GOOGLE_KEY}`, /known key format/], ['GOCSPX-' + 'abcdefghij1234567890', /known key format/],
      ['token: a8Xk29LmQ0pz', /KEY= or token:/], ['Bearer abc123def456ghi', /after Bearer, Basic or Token/], ['Basic ' + 'dXNlcjpwYXNzd29yZA==', /after Bearer, Basic or Token/],
      ['https://user:pw@host.example/x', /user name and password in a web address/], ['Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z', /long random-looking string/],
      ['xk29lmq0pz73nb4v8c1dsa9', /long random-looking string/], [`${GOOGLE_KEY.slice(0, 10)}\u200b${GOOGLE_KEY.slice(10)}`, /known key format/],
    ];
    for (const [t, why] of cases) expect(keyHit(t)).toMatch(why);
    expect(plain('A\u200bB\u202eC\ufeffD')).toBe('ABCD');
    expect(cardHit(['Mailgun Basic', 'Dashboard'])).toBeNull();
  });
  it('lineHit is the broad check with a few narrow known-safe forms taken out: a real key in any of those shapes is still refused', () => {
    const line = (x: string) => lineHit(x, x);
    for (const x of ['Token: refreshed', 'Basic authentication on', 'Key id 3f2a9c1b8e7d6f5a4b3c2d1e0f9a8b7c6d5e4f3a', 'eu bucket my-app-assets-2026-11-02-production-eu-west1']) expect([x, line(x)]).toEqual([x, null]);
    for (const x of [
      'secret 3f2a9c1b8e7d6f5a4b3c2d1e0f9a8b7c6d5e4f3a', 'id 3f2a9c1b8e7d6f5a4b3c2d1e0f9a8b7c6d5e4f3a9', 'ab12-cd34-ef56-gh78-ij90-kl12-mn34x',
      'Bearer abcdefghijklmnopqrst', 'Ab3dEf6h-Ij9kLm2n-Op5qRs8t', 'api_key=${MAPS_KEY}x9', 'Hunter2!xq',
    ]) expect([x, line(x)]).not.toEqual([x, null]);
    // As sent it looks harmless (the key is split); as kept (control characters cleaned off) it is whole.
    const sent = `key ${GOOGLE_KEY.slice(0, 15)}\u0001${GOOGLE_KEY.slice(15)}`;
    expect(lineHit(sent, sent.replace(/\u0001/g, ''))).not.toBeNull();
    expect(lineHit(undefined, sent.replace(/\u0001/g, ''))).toMatch(/known key format/);
  });
  it('a UUID, a long hex id and "Key id" pass only when no secret\'s word is anywhere in the text; upper-case hex or label never', () => {
    const h40 = '3f2a9c1b8e7d6f5a4b3c2d1e0f9a8b7c6d5e4f3a';
    const h64 = `${h40}0123456789abcdef01234567`;
    const uuid = '6f1c2a3b-1234-4abc-9def-0123456789ab';
    const line = (x: string) => lineHit(x, x);
    for (const x of [
      `Key id ${h40}`, `Key id: ${h40}`, `commit ${h40}`, `Pushed it. sha256: ${h64}`, `Service account ${uuid}`, `Made service account ${uuid} for the site`,
      `Service account key id ${h40}`, 'Turned on Basic authentication', 'Token: refreshed',
    ]) expect([x, line(x)]).toEqual([x, null]);
    for (const x of [
      // The first re-check's.
      `Linode API key id: ${h64}`, `Datadog application key id ${h40}`, `webhook secret hash ${h64}`, `API key ID: ${h64.toUpperCase()}`,
      // This re-check's: a secret's word anywhere, even in another sentence, or before a colon.
      `Made the Linode token. Key id ${h64}`, `Made the Linode token. Key id ${h40}`, `The webhook secret for the new endpoint id ${h64}`, `New webhook secret. id ${h64}`,
      `Linode API: id ${h64}`, `access: id ${h40}`, `signing: hash ${h64}`, `the key's id ${h40}`, `Key id ${h64}`,
      `Postmark server token: ${uuid}`, `Heroku API key ${uuid}`, `The client secret is ${uuid}`,
      // And the shapes that never count as an id.
      `Key ID ${h40}`, `id ${h40.toUpperCase()}`, `Made the key ${h40}`, h64, `commit ${h64.slice(0, 50)}`,
      // Only a label's trailing ':', '#' or '=' is taken off: a leading bracket or quote makes it no label.
      `(commit ${h40}`, `"id ${h40}`, `(sha256: ${h64}`,
    ]) expect([x, line(x)]).not.toEqual([x, null]);
    for (const x of [`commit# ${h40}`, `id= ${h40}`, `sha256:: ${h64}`]) expect([x, line(x)]).toEqual([x, null]);
    // keyHit alone (as used on a card) judges them the same way.
    expect(keyHit(`webhook secret hash ${h64}`)).toMatch(/long random-looking string/);
    expect(keyHit(`Heroku API key ${uuid}`)).toMatch(/long random-looking string/);
    expect(keyHit(`commit ${h40}`)).toBeNull();
    expect(keyHit(`Service account ${uuid}`)).toBeNull();
  });
  it('stays fast on long and hostile input: over 64 KB or a run over 1,024 characters is refused before any regex runs', () => {
    const words = (unit: string, n = 20) => Array.from({ length: n }, () => unit).join(' ');
    const hostile = [
      words('a'.repeat(1000)), words('a.'.repeat(500)), words('eyJ'.repeat(333)), words(`${')'.repeat(999)}a`), words('a+'.repeat(500)),
      words('ab-'.repeat(333)), `-----BEGIN ${'A '.repeat(10_000)}`, words(`token${' '.repeat(900)}x`), words('ab'.repeat(400), 80),
      words('Token'.repeat(200) + ':'), words('Basic' + ' '.repeat(8) + 'x'.repeat(900)),
    ];
    // Each call takes a few to about 50 ms on a quiet box (most of it the shared looksSecret). Before the word-start anchors
    // and the size refusal, a 20 KB run took about 1.4 s on every run and 1 MB about an hour. A busy box (load 20 to 50) can
    // stall one run for 500 ms or more, so each call passes when any of up to 5 runs is under 400 ms (helpers/timing.ts):
    // load only adds time, a slow path is slow on every run.
    for (const x of hostile) {
      expect(x.length).toBeGreaterThan(18_000);
      expectFast('lineHit', () => lineHit(x, x), 400);
      expectFast('keyHit', () => keyHit(x), 400);
      expectFast('cardHit', () => cardHit([x]), 400);
    }
    for (const x of ['a '.repeat(500_000), 'a'.repeat(1 << 20), 'a'.repeat(1025), `ok ${'b'.repeat(2000)}`]) {
      expect(lineHit(x, x)).toMatch(/^text too long to check/);
      expect(keyHit(x)).toMatch(/^text too long to check/);
      expect(cardHit([x])).toMatch(/^text too long to check/);
      // The refusal is made before any regex runs; the best of up to 5 runs of all three, under 1 s (a busy box stalls one).
      expectFast('refusing a long text', () => { lineHit(x, x); keyHit(x); cardHit([x]); }, 1000);
    }
  });
  it('Basic/Bearer/Token let through only a lower-case word; plain() takes out every invisible character', () => {
    expect(lineHit('Token: refreshed', 'Token: refreshed')).toBeNull();
    for (const x of ['TOKEN: abcdefgh', 'Bearer Abcdefghijk', 'Bearer ABCDEFGHIJ', 'Basic Abcdefghij']) expect([x, lineHit(x, x)]).not.toEqual([x, null]);
    expect(plain('a\u00adb\ufe0fc\u2060d\u034fe\u200bf\ufeffg')).toBe('abcdefg');
    expect(lineHit(`${GOOGLE_KEY.slice(0, 20)}\u00ad${GOOGLE_KEY.slice(20)}`, '')).toMatch(/known key format/);
  });
});

describe('a card (card.ts)', () => {
  it('takes the listed fields, cleaned, with the kind written either way and the day checked', () => {
    expect(cleanKeyInput({ ...GOOD, kind: 'Service Account', site: ' Google  Cloud ', console_project: 'my-app-prod', rotate_by: '2027-05-01', rotate_why: 'Provider advises 90 days' })).toEqual({
      name: 'Maps API key', kind: 'service-account', site: 'Google Cloud', consoleProject: 'my-app-prod', where: GOOD.where, can: GOOD.can,
      rotateBy: '2027-05-01', rotateWhy: 'Provider advises 90 days',
    });
    expect(cleanKeyInput(GOOD)).toMatchObject({ site: '', consoleProject: '', rotateBy: null, rotateWhy: '' });
    expect(['2026-02-29', '2027-02-29', '1999-12-31', '2101-01-01', '2027-5-1', 'soon', 20270501].map(cleanDay)).toEqual([null, null, null, null, null, null, null]);
    expect(cleanDay('2028-02-29')).toBe('2028-02-29');
  });

  it("refuses a value in any field, as sent or as kept, split over two fields, and says so without repeating it", () => {
    for (const f of ['name', 'site', 'console_project', 'where', 'can', 'rotate_why']) {
      for (const v of [GOOGLE_KEY, `key ${ANTHROPIC_KEY.slice(0, 60)}`, `MAPS_KEY=${GOOGLE_KEY}`, 'Hunter2_x9']) {
        const extra = f === 'rotate_why' ? { rotate_by: '2027-01-01' } : {};
        const r = fail(() => cleanKeyInput({ ...GOOD, ...extra, [f]: v }));
        expect(r.code).toBe(400);
        expect(r.message).toMatch(/looks like it holds a key or a password \([^)]+\), so nothing was recorded/);
        expect(r.message).not.toContain(v.slice(4, 14));
      }
    }
    // A control character between the halves: the text as kept is the key again.
    expect(fail(() => cleanKeyInput({ ...GOOD, where: `${GOOGLE_KEY.slice(0, 20)}\u0000${GOOGLE_KEY.slice(20)}` })).code).toBe(400);
    // Zero-width and direction characters inside a key: taken out before the check (and out of what is kept).
    expect(fail(() => cleanKeyInput({ ...GOOD, where: `${GOOGLE_KEY.slice(0, 12)}\u200b${GOOGLE_KEY.slice(12, 24)}\u2066${GOOGLE_KEY.slice(24)}` })).code).toBe(400);
    expect(cleanKeyInput({ ...GOOD, name: 'Maps\u200b API\ufeff key' }).name).toBe('Maps API key');
    // Half a random string in one field and half in the next: each half passes alone, the card read as a whole does not.
    const name = 'Mailgun key xk29lmq0pz73';
    const site = 'nb4v8c1dsa9q dashboard';
    expect(cleanKeyInput({ ...GOOD, name }).name).toBe(name);
    expect(cleanKeyInput({ ...GOOD, site }).site).toBe(site);
    const split = cleanKeyInput({ ...GOOD, name, site });
    const whole = fail(() => checkCard(split));
    expect(whole.code).toBe(400);
    expect(whole.message).toMatch(/^The card, read as a whole, looks like it holds a key or a password \(a long random-looking string\)/);
    expect(cleanCard({ id: 'r1', jobId: 'k1', sessionId: 's', ...split, rotateBySetBy: null, state: 'active', createdAt: 1 })).toBeNull();
    // A short password, or a 16-character piece of a key, on its own word.
    expect(fail(() => cleanKeyInput({ ...GOOD, can: 'Signs in with Hunter2!xq' })).code).toBe(400);
    expect(fail(() => cleanKeyInput({ ...GOOD, can: 'Part one Ab3dEf6hIj9kLm2n' })).code).toBe(400);
    // Too long says so before any other check.
    expect(fail(() => cleanKeyInput({ ...GOOD, name: GOOGLE_KEY.repeat(3) })).message).toMatch(/^name is longer than 80 characters/);
  });

  it('refuses any other field (without naming it), a missing required field, a long field, an unknown kind and a reason without a day', () => {
    const extra = fail(() => cleanKeyInput({ ...GOOD, [GOOGLE_KEY]: 'x' }));
    expect(extra.code).toBe(400);
    expect(extra.message).not.toContain(GOOGLE_KEY);
    expect(extra.message).toMatch(/a field it was given is not one of them, so nothing was recorded/);
    expect(fail(() => cleanKeyInput({ ...GOOD, value: 'x' })).message).toMatch(/takes only name, kind, site, console_project, where, can, rotate_by, rotate_why/);
    for (const f of ['name', 'kind', 'where', 'can']) expect(fail(() => cleanKeyInput({ ...GOOD, [f]: '  ' })).message).toMatch(/^Give the key's/);
    expect(fail(() => cleanKeyInput({ ...GOOD, name: 'a '.repeat(60) })).message).toMatch(/name is longer than 80 characters/);
    expect(fail(() => cleanKeyInput({ ...GOOD, kind: 'password' })).message).toMatch(/^kind is one of api-key, service-account/);
    expect(fail(() => cleanKeyInput({ ...GOOD, name: 7 })).message).toMatch(/^name must be text/);
    expect(fail(() => cleanKeyInput({ ...GOOD, rotate_by: '2027-02-30' })).message).toMatch(/^rotate_by is a day written YYYY-MM-DD/);
    expect(fail(() => cleanKeyInput({ ...GOOD, rotate_why: 'because' })).message).toMatch(/^rotate_why says why/);
    expect(fail(() => cleanKeyInput(null)).code).toBe(400);
    expect(fail(() => cleanKeyInput([GOOD])).code).toBe(400);
  });

  it('a card that is accepted is always one cleanCard keeps (the same check, the same order)', () => {
    // A name ending in Basic and a site after it read as "Basic Dashboard" to the old joined check, which then hid the card.
    const input = cleanKeyInput({ ...GOOD, name: 'Mailgun Basic', site: 'Dashboard' });
    checkCard(input);
    expect(cleanCard({ id: 'r1', jobId: 'k1', sessionId: 's', ...input, rotateBySetBy: null, state: 'active', createdAt: 1 })).toMatchObject({ name: 'Mailgun Basic', site: 'Dashboard' });
  });

  it('the History line is built from the checked fields only', () => {
    expect(historyLine({ name: 'Maps API key', kind: 'api-key', where: '/srv/demo/.env' })).toBe('Key recorded in the Key ring: Maps API key (API key), kept in /srv/demo/.env.');
  });

  it('a card read back is checked again: a broken one, or one that now holds a value, is dropped', () => {
    const c = { id: 'r1', jobId: 'k1', sessionId: 's', name: 'n', kind: 'api-key', site: '', consoleProject: '', where: '/x', can: 'c', rotateBy: '2027-01-01', rotateWhy: '', rotateBySetBy: 'helper', state: 'active', createdAt: 1 };
    expect(cleanCard(c)).toMatchObject({ id: 'r1', rotateBy: '2027-01-01', rotateBySetBy: 'helper' });
    expect(cleanCard({ ...c, where: GOOGLE_KEY })).toBeNull();
    expect(cleanCard({ ...c, id: 'x1' })).toBeNull();
    expect(cleanCard({ ...c, state: 'gone' })).toBeNull();
    expect(cleanCard({ ...c, rotateBy: 'later' })).toMatchObject({ rotateBy: null, rotateBySetBy: null, rotateWhy: '' });
    expect(parseKeysFile(JSON.stringify({ v: 1, project: '/other', next: 2, cards: [c] }), '/p').cards).toEqual([]);
    expect(parseKeysFile(JSON.stringify({ v: 1, project: '/p', next: 1, cards: [c, c] }), '/p')).toMatchObject({ next: 2, cards: [expect.objectContaining({ id: 'r1' })] });
    expect(parseKeysFile('not json', '/p').cards).toEqual([]);
  });
});

/** A browser that opens a job's tab and nothing else (the console job's page is not what is tested here). */
class StubBrowser implements ConsoleBrowser {
  tabs = new Set<string>();
  async openConsoleTab(key: string) { this.tabs.add(key); }
  releaseConsoleTab(key: string) { this.tabs.delete(key); }
  hasConsoleTab(key: string) { return this.tabs.has(key); }
  async look() { return { url: '', title: '', snapshot: '', dialog: null, downloads: [] }; }
  /** What the next action says it did (a page can put anything in it). */
  did = 'nothing';
  fail = '';
  async act() { if (this.fail) throw new Error(this.fail); return { did: this.did }; }
  async googleSignedIn() { return false; }
}

describe('the feature, end to end', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let root: string;
  let state: string;
  let cj: ConsoleJobs;
  let ring: KeyRing;
  let restore: () => void;
  const proj = (name: string) => path.join(root, name);
  const auth = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' });
  const owner = (url: string, payload: unknown, headers: Record<string, string> = auth()) => app.inject({ method: 'POST', url, headers, payload: payload as object });
  const mod = (body: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: '/api/mod/key-ring/record', payload: body, headers: { authorization: `Bearer ${HOOK_TOKEN}` }, remoteAddress: '127.0.0.1' });
  let panes = 0;
  function session(project: string): string {
    const id = crypto.randomUUID();
    fs.mkdirSync(proj(project), { recursive: true });
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project, agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj(project) } });
    const v = t.ctx.sessions.get(id)!;
    v.taskFile = path.join(proj(project), '.codeworks', `task-${id.slice(0, 8)}.md`);
    v.tmux = `cw-${project}-${++panes}`;
    v.status = 'idle';
    return id;
  }
  /** A console job of this session, approved by the owner. */
  async function job(sid: string, project: string): Promise<string> {
    const j = cj.request(sid, { site: 'Google Cloud Console', title: 'Make a Maps key', steps: ['Open APIs', 'Make the key'] }).job;
    await cj.approve(proj(project), j.id);
    return j.id;
  }
  const historyOf = (project: string, id: string) => cj.list(proj(project)).jobs.find((j) => j.id === id)!.log.filter((l) => l.kind === 'change').map((l) => l.text);

  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwkeys-')));
    state = path.join(root, '.state');
    t = makeCtx([root]);
    restore = setEditionForTests('home');
    setViaApacheForTests((r) => (r as unknown as { headers?: Record<string, string> }).headers?.['x-test-via'] === 'apache');
    const f = await loadFeatures(t.ctx);
    expect(f.problems.filter((p) => /key-ring/.test(p))).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, consoleRoutes, f.routes]);
    await startFeatureServices(t.ctx);
    cj = consoleJobs(t.ctx);
    cj.dir = path.join(state, 'console-jobs');
    cj.notesDir = path.join(state, 'console-notes');
    cj.downloadsDir = path.join(state, 'console-downloads');
    cj.googleFile = path.join(state, 'google-login.json');
    cj.browser = new StubBrowser();
    ring = keyRing(t.ctx);
    ring.dir = path.join(state, 'console-keys');
  });
  afterAll(async () => { setCallingPane(null); setViaApacheForTests(null); await stopFeatures(); restore(); await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
  beforeEach(() => { fs.rmSync(state, { recursive: true, force: true }); setCallingPane(null); t.ctx.kv.set('consoleSites', testSites()); });

  it('is a Safety feature: off at home until the owner turns it on, and then answers', async () => {
    expect(featureOn('key-ring')).toBe(false);
    const off = await mod({ sessionId: session('alpha'), id: 'k1', key: GOOD });
    expect(off.statusCode).toBe(404);
    expect(off.headers['x-codeworks-feature-off']).toBe('key-ring');
    expect((await owner('/api/key-ring/list', { project: proj('alpha') })).json()).toEqual({ error: 'Not found', featureOff: 'key-ring' });
    expect((await setFeature(app, t, 'key-ring', true)).statusCode).toBe(200);
    expect(featureOn('key-ring')).toBe(true);
  });

  it("records a card through the session's approved job: one History line, a private file outside the project, no value anywhere", async () => {
    const sid = session('alpha');
    const id = await job(sid, 'alpha');
    const r = await mod({ sessionId: sid, id: id.toUpperCase(), step: 2, key: { ...GOOD, console_project: 'my-app', rotate_by: '2027-05-01', rotate_why: 'Provider advises 90 days' } });
    expect(r.statusCode).toBe(200);
    expect(r.json().text).toMatch(/^Recorded Maps API key in the Key ring \(r1\), with a line in k1's history\. Rotate by: 2027-05-01\./);
    expect(historyOf('alpha', id)).toEqual(['Key recorded in the Key ring: Maps API key (API key), kept in /srv/demo/.env (MAPS_KEY).']);
    expect(cj.list(proj('alpha')).jobs[0].stepNow).toBe(2);
    const list = (await owner('/api/key-ring/list', { project: proj('alpha') })).json();
    expect(list).toMatchObject({ project: proj('alpha'), cards: [{ id: 'r1', jobId: 'k1', sessionId: sid, name: 'Maps API key', kind: 'api-key', site: 'Google Cloud Console', consoleProject: 'my-app', rotateBy: '2027-05-01', rotateBySetBy: 'helper', state: 'active' }] });
    // The file: in CodeWorks' state folder, 0700 / 0600, named by a hash; nothing in the project.
    const file = ring.fileFor(proj('alpha'));
    expect(path.dirname(file)).toBe(ring.dir);
    expect(fs.statSync(ring.dir).mode & 0o777).toBe(0o700);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(proj('alpha')).filter((e) => e !== '.codeworks')).toEqual([]);
  });

  it('a value in the card refuses the whole call: no card and no History line', async () => {
    const sid = session('alpha');
    const id = await job(sid, 'alpha');
    for (const key of [{ ...GOOD, where: `/srv/demo/.env ${GOOGLE_KEY}` }, { ...GOOD, value: GOOGLE_KEY }, { ...GOOD, can: `token ${ANTHROPIC_KEY}` }]) {
      const r = await mod({ sessionId: sid, id, key });
      expect(r.statusCode).toBe(400);
      expect(r.body).not.toContain(GOOGLE_KEY.slice(4));
      expect(r.body).not.toContain(ANTHROPIC_KEY.slice(14));
    }
    expect(historyOf('alpha', id)).toEqual([]);
    expect(ring.list(proj('alpha'))).toEqual([]);
    expect(fs.existsSync(ring.fileFor(proj('alpha')))).toBe(false);
  });

  it("refuses another session's job, a job still waiting, a finished one, a bad step, a session that isn't ours: nothing saved", async () => {
    const a = session('alpha');
    const b = session('alpha');
    const id = await job(a, 'alpha');
    const theirs = await mod({ sessionId: b, id, key: GOOD });
    expect(theirs.statusCode).toBe(403);
    expect(theirs.json().error).toMatch(/belongs to another session/);
    const waiting = cj.request(b, { site: 'Google Cloud Console', title: 'Another', steps: ['One'] }).job;
    expect((await mod({ sessionId: b, id: waiting.id, key: GOOD })).json().error).toMatch(/still waiting/);
    expect((await mod({ sessionId: a, id: 'k99', key: GOOD })).statusCode).toBe(404);
    expect((await mod({ sessionId: a, id, step: 0, key: GOOD })).statusCode).toBe(400);
    cj.finish(a, { id, summary: 'Made the key; it is in /srv/demo/.env' });
    expect((await mod({ sessionId: a, id, key: GOOD })).json().error).toMatch(/is finished/);
    // The loader's own checks: no hook key, a session CodeWorks doesn't know.
    expect((await app.inject({ method: 'POST', url: '/api/mod/key-ring/record', payload: { sessionId: a, id, key: GOOD } })).statusCode).toBe(401);
    expect((await mod({ sessionId: crypto.randomUUID(), id, key: GOOD })).statusCode).toBe(403);
    expect(ring.list(proj('alpha'))).toEqual([]);
  });

  it("the owner's edits: a rotate-by day (or not set) and what became of the key; nothing else changes", async () => {
    const sid = session('beta');
    const id = await job(sid, 'beta');
    await mod({ sessionId: sid, id, key: GOOD });
    const edit = (b: Record<string, unknown>) => owner('/api/key-ring/edit', { project: proj('beta'), card: 'r1', ...b });
    expect((await edit({ rotateBy: '2026-12-01' })).json().card).toMatchObject({ rotateBy: '2026-12-01', rotateBySetBy: 'owner', state: 'active', name: 'Maps API key' });
    expect((await edit({ state: 'rotated' })).json().card).toMatchObject({ rotateBy: '2026-12-01', state: 'rotated' });
    expect((await edit({ rotateBy: null })).json().card).toMatchObject({ rotateBy: null, rotateBySetBy: null });
    expect((await edit({ name: 'something else' })).statusCode).toBe(400);
    expect((await edit({ rotateBy: '2026-13-01' })).statusCode).toBe(400);
    expect((await edit({ state: 'lost' })).statusCode).toBe(400);
    expect((await owner('/api/key-ring/edit', { project: proj('beta'), card: 'r9', state: 'deleted' })).statusCode).toBe(404);
    expect((await owner('/api/key-ring/list', { project: proj('beta') })).json().cards[0]).toMatchObject({ name: 'Maps API key', where: GOOD.where, state: 'rotated' });
    expect((await owner('/api/key-ring/list', { project: '/nowhere/at/all' })).statusCode).toBe(404);
    expect((await owner('/api/key-ring/list', { project: 'relative' })).statusCode).toBe(400);
  });

  it('only the person: the list and the edits refuse a Claude session, a call not through Apache, no stamp, no CSRF', async () => {
    const sid = session('beta');
    const id = await job(sid, 'beta');
    await mod({ sessionId: sid, id, key: GOOD });
    for (const [url, body] of [['/api/key-ring/list', { project: proj('beta') }], ['/api/key-ring/edit', { project: proj('beta'), card: 'r1', state: 'deleted' }]] as const) {
      setCallingPane(async () => ({ tmux: 'cw-beta-1', id: sid }));
      const fromSession = await owner(url, body);
      expect(fromSession.statusCode).toBe(403);
      expect(fromSession.json().error).toMatch(/^Only you can see or change the Key ring.*came from a Claude session/);
      setCallingPane(null);
      expect((await owner(url, body, { cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': PROXY_SECRET })).statusCode).toBe(403);
      expect((await owner(url, body, { cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-test-via': 'apache' })).statusCode).toBe(403);
      expect((await owner(url, body, { cookie: t.cookie, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' })).statusCode).toBe(403);
      expect((await app.inject({ method: 'GET', url, headers: auth() })).statusCode).toBe(404);
    }
    expect(ring.list(proj('beta'))[0].state).toBe('active');
  });

  it('keeps at most MAX_CARDS: the oldest rotated or deleted go first; all in use refuses before the History is touched', () => {
    const p = proj('gamma');
    const input = cleanKeyInput(GOOD);
    const data = { v: 1, project: p, next: MAX_CARDS + 1, cards: Array.from({ length: MAX_CARDS }, (_, i) => ({ id: `r${i + 1}`, jobId: 'k1', sessionId: 's', ...input, rotateBySetBy: null, state: i < 2 ? 'deleted' : 'active', createdAt: i })) };
    fs.mkdirSync(ring.dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(ring.fileFor(p), JSON.stringify(data), { mode: 0o600 });
    const c = ring.add(p, input, { jobId: 'k2', sessionId: 's' });
    expect(c.id).toBe(`r${MAX_CARDS + 1}`);
    const ids = ring.list(p).map((x) => x.id);
    expect(ids).toHaveLength(MAX_CARDS);
    expect(ids).not.toContain('r1');
    expect(ids).toContain('r2');
    ring.edit(p, 'r2', { state: 'active' });
    expect(fail(() => ring.mustHaveRoom(p))).toMatchObject({ code: 413 });
  });

  it("a link in place of the file or the folder is never followed; erase and export are the project's own file", async () => {
    const sid = session('delta');
    const id = await job(sid, 'delta');
    expect((await mod({ sessionId: sid, id, key: GOOD })).statusCode).toBe(200);
    const file = ring.fileFor(proj('delta'));
    const elsewhere = path.join(root, 'elsewhere.json');
    fs.renameSync(file, elsewhere);
    fs.symlinkSync(elsewhere, file);
    expect(ring.list(proj('delta'))).toEqual([]);
    fs.unlinkSync(file);
    fs.renameSync(elsewhere, file);
    const store = featureStores().find((s) => s.feature === 'key-ring')!.store;
    if (!store.perProject) throw new Error('per project');
    const out = await store.exportProject(t.ctx, proj('delta'));
    expect(out.map((o) => o.path)).toEqual(['keys.json']);
    expect(JSON.parse(String(out[0].data)).cards[0]).toMatchObject({ name: 'Maps API key' });
    await store.eraseProject(t.ctx, proj('delta'));
    expect(fs.existsSync(file)).toBe(false);
    expect(await store.exportProject(t.ctx, proj('delta'))).toEqual([]);
    // The folder made a link: nothing is written through it.
    const away = path.join(root, 'away');
    fs.mkdirSync(away);
    fs.rmSync(ring.dir, { recursive: true, force: true });
    fs.symlinkSync(away, ring.dir);
    const id2 = await job(session('delta'), 'delta');
    const sid2 = cj.list(proj('delta')).jobs.find((j) => j.id === id2)!.sessionId;
    expect((await mod({ sessionId: sid2, id: id2, key: GOOD })).statusCode).toBeGreaterThanOrEqual(400);
    expect(fs.readdirSync(away)).toEqual([]);
    // The card is written before the History line, so a card that couldn't be kept left no line saying it was.
    expect(historyOf('delta', id2)).toEqual([]);
    fs.unlinkSync(ring.dir);
  });

  it("the console job's own History, notes and summary refuse a line that reads like a key, on or off, saying what tripped; everyday lines pass", async () => {
    const sid = session('epsilon');
    const id = await job(sid, 'epsilon');
    const HARMLESS = [
      'Turned on Basic authentication', 'Filled in Basic information', 'Token: refreshed', 'Made OAuth client 123456789012-abcdefgh1234ijkl5678mnop.apps.googleusercontent.com',
      'Key id 3f2a9c1b8e7d6f5a4b3c2d1e0f9a8b7c6d5e4f3a', 'Service account 6f1c2a3b-1234-4abc-9def-0123456789ab', 'commit 0123456789abcdef0123456789abcdef01234567',
      'Made bucket my-app-assets-2026-11-02-production-eu-west1', 'Turned on the Maps API in console project my-app; key saved in /srv/demo/.env',
    ];
    // A key split by control characters: the text as kept (control characters cleaned off) holds it whole.
    const split = `Made the key ${GOOGLE_KEY.slice(0, 15)}\u0001${GOOGLE_KEY.slice(15, 30)}\u0007${GOOGLE_KEY.slice(30)} and saved it`;
    for (const on of [true, false]) {
      expect((await setFeature(app, t, 'key-ring', on)).statusCode).toBe(200);
      try {
        const r = fail(() => cj.change(sid, { id, text: `Made the key ${GOOGLE_KEY} and saved it` }));
        expect(r).toMatchObject({ code: 400 });
        expect(r.message).toMatch(/^That line looks like it holds a key or a password \(a known key format, such as AIza…, sk-…, GOCSPX-… or a private key block\), so it was not recorded/);
        expect(r.message).not.toContain(GOOGLE_KEY.slice(4));
        expect(fail(() => cj.change(sid, { id, text: split })).code).toBe(400);
        for (const ok of HARMLESS) expect(cj.change(sid, { id, text: ok }).text).toMatch(/^Recorded/);
        cj.note(sid, { site: 'Google Cloud Console', notes: 'APIs are under the menu.' });
        const notes = fail(() => cj.note(sid, { site: 'Google Cloud Console', notes: `APIs page; the key is ${ANTHROPIC_KEY}` }));
        expect(notes.message).toMatch(/the notes saved before for Google Cloud Console stay as they were/);
        expect(fail(() => cj.note(sid, { site: 'Google Cloud Console', notes: split })).code).toBe(400);
        expect(fs.readFileSync(path.join(cj.notesDir, 'google-cloud-console.md'), 'utf8')).toBe('APIs are under the menu.');
        expect(fail(() => cj.finish(sid, { id, summary: `Done. MAPS_KEY=${GOOGLE_KEY}` })).message).toMatch(/so the job is still open/);
        expect(fail(() => cj.finish(sid, { id, summary: split })).code).toBe(400);
        expect(cj.list(proj('epsilon')).jobs.find((j) => j.id === id)).toMatchObject({ status: 'approved' });
      } finally { await setFeature(app, t, 'key-ring', true); }
    }
    expect(JSON.stringify(cj.list(proj('epsilon')))).not.toContain(GOOGLE_KEY.slice(20));
  });

  it("a card that couldn't be shown is never saved, and a hidden entry in the file is kept through later saves", async () => {
    const sid = session('zeta');
    const id = await job(sid, 'zeta');
    // The repro of the review: accepted, never shown, then erased by the next save.
    const ok = await mod({ sessionId: sid, id, key: { ...GOOD, name: 'Mailgun Basic', site: 'Dashboard' } });
    expect(ok.statusCode).toBe(200);
    expect(ring.list(proj('zeta')).map((c) => c.name)).toEqual(['Mailgun Basic']);
    await mod({ sessionId: sid, id, key: GOOD });
    ring.edit(proj('zeta'), 'r2', { state: 'rotated' });
    expect(ring.list(proj('zeta')).map((c) => c.id).sort()).toEqual(['r1', 'r2']);
    // An entry in the file that fails the read-back check (changed by hand): not listed, kept as it is, its id never reused.
    const file = ring.fileFor(proj('zeta'));
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    raw.cards.push({ ...raw.cards[0], id: 'r7', where: GOOGLE_KEY });
    fs.writeFileSync(file, JSON.stringify(raw));
    expect(ring.list(proj('zeta')).map((c) => c.id)).not.toContain('r7');
    ring.edit(proj('zeta'), 'r1', { state: 'deleted' });
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).cards.map((c: { id: string }) => c.id)).toContain('r7');
    const c = await mod({ sessionId: sid, id, key: { ...GOOD, name: 'Third key' } });
    expect(c.json().text).toMatch(/\(r8\)/);
    expect((await owner('/api/key-ring/edit', { project: proj('zeta'), card: 'r7', state: 'deleted' })).statusCode).toBe(404);
  });
  it("a console job's title, plan and the browser's own step and error lines are checked too: a key never reaches the card or the History", async () => {
    const sid = session('eta');
    const ask = (b: Record<string, unknown>) => fail(() => cj.request(sid, { site: 'Google Cloud Console', title: 'Make a key', steps: ['Open APIs'], ...b }));
    expect(ask({ title: `Use ${GOOGLE_KEY}` }).message).toMatch(/^The title looks like it holds a key or a password \(a known key format/);
    expect(ask({ steps: ['Open APIs', '', `Paste ${GOOGLE_KEY.slice(0, 20)}\u0001${GOOGLE_KEY.slice(20)}`] }).message).toMatch(/^A step of the plan looks like it holds a key or a password/);
    expect(cj.list(proj('eta')).jobs).toEqual([]);
    const id = await job(sid, 'eta');
    const stub = cj.browser as StubBrowser;
    stub.did = `Typed "${GOOGLE_KEY}" into the Key field`;
    await cj.act(sid, { id, action: { do: 'click', ref: 'e1' } });
    stub.did = 'Clicked button "Create credentials"';
    await cj.act(sid, { id, action: { do: 'click', ref: 'e2' } });
    stub.fail = `bad value ${ANTHROPIC_KEY}`;
    await expect(cj.act(sid, { id, action: { do: 'click', ref: 'e3' } })).rejects.toThrow();
    stub.fail = '';
    const log = cj.list(proj('eta')).jobs.find((j) => j.id === id)!.log.map((l) => l.text);
    expect(log).toContain('Clicked button "Create credentials"');
    expect(log.filter((l) => /not kept here: it looked like it held a key or a password/.test(l))).toHaveLength(2);
    expect(JSON.stringify(log)).not.toContain(GOOGLE_KEY.slice(4, 20));
    expect(JSON.stringify(log)).not.toContain(ANTHROPIC_KEY.slice(14, 30));
  });

  it("a History line refused after the card was added puts the file back whole: the new card goes, the old cards let go of come back", async () => {
    const sid = session('theta');
    const id = await job(sid, 'theta');
    const p = proj('theta');
    const input = cleanKeyInput(GOOD);
    const full = { v: 1, project: p, next: MAX_CARDS + 1, cards: Array.from({ length: MAX_CARDS }, (_, i) => ({ id: `r${i + 1}`, jobId: 'k1', sessionId: 's', ...input, rotateBySetBy: null, state: i < 2 ? 'deleted' : 'active', createdAt: i })) };
    fs.mkdirSync(ring.dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(ring.fileFor(p), JSON.stringify(full), { mode: 0o600 });
    const spy = vi.spyOn(cj, 'change').mockImplementation(() => { throw Object.assign(new Error('That line was refused.'), { statusCode: 400 }); });
    try {
      const r = await mod({ sessionId: sid, id, key: { ...GOOD, name: 'New key' } });
      expect(r.statusCode).toBe(400);
    } finally { spy.mockRestore(); }
    const ids = ring.list(p).map((c) => c.id);
    expect(ids).toHaveLength(MAX_CARDS);
    expect(ids).toContain('r1');
    expect(ring.list(p).some((c) => c.name === 'New key')).toBe(false);
  });

  it('a second entry with an id already taken is hidden, never lost at the next save', () => {
    const p = proj('iota');
    const input = cleanKeyInput(GOOD);
    const c = (name: string) => ({ id: 'r1', jobId: 'k1', sessionId: 's', ...input, name, rotateBySetBy: null, state: 'active', createdAt: 1 });
    fs.mkdirSync(ring.dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(ring.fileFor(p), JSON.stringify({ v: 1, project: p, next: 2, cards: [c('First'), c('Second')] }), { mode: 0o600 });
    expect(ring.list(p).map((x) => x.name)).toEqual(['First']);
    ring.edit(p, 'r1', { state: 'rotated' });
    expect(JSON.parse(fs.readFileSync(ring.fileFor(p), 'utf8')).cards.map((x: { name: string }) => x.name).sort()).toEqual(['First', 'Second']);
  });
  it("a console text sent far longer than what is kept is refused with a plain \"too long\", before any check reads it", async () => {
    const sid = session('kappa');
    const ask = (b: Record<string, unknown>) => fail(() => cj.request(sid, { site: 'Google Cloud Console', title: 'Make a key', steps: ['Open APIs'], ...b }));
    expect(ask({ title: 'x '.repeat(5000) }).message).toMatch(/^The title or a step is far too long/);
    expect(ask({ steps: ['Open APIs', 'y '.repeat(20_000)] }).message).toMatch(/^The title or a step is far too long/);
    const id = await job(sid, 'kappa');
    expect(fail(() => cj.change(sid, { id, text: 'z '.repeat(10_000) })).message).toMatch(/^That line is far too long/);
    const big = 'menu '.repeat(14_000);
    expect(big.length).toBeGreaterThan(64 * 1024);
    expect(fail(() => cj.note(sid, { site: 'Google Cloud Console', notes: big })).message).toMatch(/^Those notes are too long \(over 64 KB/);
    expect(fail(() => cj.finish(sid, { id, summary: big })).message).toMatch(/^That summary is too long \(over 64 KB/);
    // Under the limits a long text is still cut as before.
    expect(cj.change(sid, { id, text: 'word '.repeat(1000) }).text).toMatch(/^Recorded/);
  });

  it("a Key ring file that is there but can't be read or doesn't parse is never written over: a new card is refused and the file stays", async () => {
    const sid = session('mu');
    const id = await job(sid, 'mu');
    expect((await mod({ sessionId: sid, id, key: GOOD })).statusCode).toBe(200);
    const p = proj('mu');
    const file = ring.fileFor(p);
    const good = fs.readFileSync(file, 'utf8');
    const input = cleanKeyInput(GOOD);
    const from = { jobId: id, sessionId: sid };
    // One stray character from a hand edit, a file of another project, cards that are not a list, a second hard link.
    const bad: Array<() => void> = [
      () => fs.writeFileSync(file, `${good}x`),
      () => fs.writeFileSync(file, good.replace(JSON.stringify(p), JSON.stringify('/other'))),
      () => fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(good), cards: {} })),
      () => { fs.writeFileSync(file, good); fs.linkSync(file, `${file}.link`); },
    ];
    for (const make of bad) {
      make();
      const before = fs.readFileSync(file, 'utf8');
      expect(ring.list(p)).toEqual([]);
      const r = await mod({ sessionId: sid, id, key: { ...GOOD, name: 'Second key' } });
      expect(r.statusCode).toBe(409);
      expect(r.json().error).toMatch(/could not be read.*nothing was recorded/);
      expect(fail(() => ring.add(p, input, from))).toMatchObject({ code: 409 });
      expect(fail(() => ring.restore(p, ring.snapshot(p)))).toMatchObject({ code: 409 });
      expect(fs.readFileSync(file, 'utf8')).toBe(before);
      expect(historyOf('mu', id)).toHaveLength(1);
      fs.rmSync(`${file}.link`, { force: true });
    }
    // Put right by hand, it reads again and the next card follows the old ones.
    fs.writeFileSync(file, good);
    expect(ring.list(p).map((c) => c.id)).toEqual(['r1']);
    expect((await mod({ sessionId: sid, id, key: { ...GOOD, name: 'Second key' } })).json().text).toMatch(/\(r2\)/);
  });

  it('the Key ring file is parsed once while it is unchanged, and a change on disk is seen', async () => {
    const sid = session('lambda');
    const id = await job(sid, 'lambda');
    await mod({ sessionId: sid, id, key: GOOD });
    const p = proj('lambda');
    expect(ring.list(p).map((c) => c.name)).toEqual(['Maps API key']);
    const file = ring.fileFor(p);
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    raw.cards[0].name = 'Renamed by hand';
    fs.writeFileSync(file, JSON.stringify(raw));
    expect(ring.list(p).map((c) => c.name)).toEqual(['Renamed by hand']);
    // What a caller does to a list it got never reaches the next read.
    ring.list(p)[0].name = 'changed in memory';
    expect(ring.list(p)[0].name).toBe('Renamed by hand');
  });
});
