import { ownDataDir, removeOwnDataDir } from '../ownDataDir.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { setEditionForTests } from '../../src/profile/index.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { setDoorForTests } from '../../src/lib/door.js';
import { writePasswordFile } from '../../src/lib/auth.js';
import { passwordDone, passwordSetOnServer, readSetup, setConsentGate, setupFile, writeSetup } from '../../src/lib/setup.js';
import { loadFeatures, setGroupOn, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { FACTS, MAX_TEXT, RECORD_FILE, WORDING_FILE, parseWording, readWording } from '../../src/features/consent/store.js';
import { feature } from '../../src/features/consent/index.js';
import { expectFast } from '../helpers/timing.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// The Consent step (Education group): the school's notice on the Welcome page between the owner's password
// and Sign in to Claude, its record, and that it adds no way in: it is only ever behind the setup login.
// npx vitest run server/test/features/consent.test.ts

const notice = (over: Record<string, unknown> = {}) => JSON.stringify({ version: '2026-fall-1', title: 'Before you start', text: 'Your teacher can see your projects.\nAI rules: ask before using it on a test.\nWork is kept for one term.', contact: 'your teacher', ...over });
const wordingFile = path.join(ownDataDir, WORDING_FILE);
const recordFile = path.join(ownDataDir, RECORD_FILE);
const PASSWORD = crypto.randomBytes(12).toString('hex'); // made at run time: no password is written in code

describe('consent.json', () => {
  it('reads the notice exactly as given, with its version, title, contact and a sha256 of the text', () => {
    const r = parseWording(notice());
    expect('wording' in r && r.wording).toMatchObject({ version: '2026-fall-1', title: 'Before you start', contact: 'your teacher' });
    if (!('wording' in r)) throw new Error('no wording');
    expect(r.wording.text).toContain('AI rules: ask before using it on a test.');
    expect(r.wording.sha256).toBe(crypto.createHash('sha256').update(r.wording.text).digest('hex'));
    expect(parseWording(notice({ title: undefined, contact: undefined }))).toMatchObject({ wording: { title: null, contact: null } });
  });

  it('refuses anything off, saying why', () => {
    const bad: Array<[string, RegExp]> = [
      ['not json', /not valid JSON/],
      ['[]', /must be an object/],
      [notice({ extra: 1 }), /not version, title, text or contact/],
      [notice({ version: '../x' }), /needs a version/],
      [notice({ version: '' }), /needs a version/],
      [notice({ text: '   ' }), /needs the text/],
      [notice({ text: 'a\u0007b' }), /control character/],
      [notice({ text: 'x'.repeat(MAX_TEXT + 1) }), /over 65536 characters/],
      [notice({ title: 'two\nlines' }), /title must be one line/],
      [notice({ contact: 'x'.repeat(201) }), /contact must be one line/],
    ];
    for (const [raw, why] of bad) {
      const r = parseWording(raw);
      expect('error' in r ? r.error : 'accepted', raw.slice(0, 40)).toMatch(why);
    }
  });

  it('cuts a 1 MB file before any parsing or pattern runs over it, and checks a long text in linear time', () => {
    const huge = notice({ text: 'a'.repeat(1024 * 1024) });
    expect(parseWording(huge)).toEqual({ error: 'consent.json is over 256 KB' });
    expectFast('a 1 MB consent.json is refused', () => parseWording(huge), 50);
    const longest = notice({ text: `${'word '.repeat(MAX_TEXT / 5 - 1)}end` });
    expectFast('the longest notice is checked', () => parseWording(longest), 50);
  });

  it('never reads it through a link, nor a file that is too big', () => {
    const real = path.join(ownDataDir, 'elsewhere.json');
    fs.writeFileSync(real, notice());
    fs.symlinkSync(real, wordingFile);
    try { expect(readWording(ownDataDir)).toEqual({ error: 'consent.json is a link, which is never followed' }); } finally { fs.rmSync(wordingFile); }
    fs.writeFileSync(wordingFile, 'x'.repeat(300 * 1024));
    try { expect(readWording(ownDataDir)).toEqual({ error: 'consent.json is over 256 KB' }); } finally { fs.rmSync(wordingFile); }
    expect(readWording(ownDataDir)).toBeNull();
  });

  it('the facts CodeWorks adds are its own, and say what the record holds and that it is no legal claim', () => {
    expect(FACTS.join(' ')).toMatch(/administrator access/);
    expect(FACTS.join(' ')).toMatch(/consent-record\.json/);
    expect(FACTS.join(' ')).toMatch(/does not say it meets any law/);
    expect(feature).toMatchObject({ id: 'consent', group: 'edu', edition: 'both', defaultOn: { home: false, clean: true }, idea: 98 });
  });
});

describe('the consent step in setup, behind a private door', () => {
  const STAMP = 'c'.repeat(48);
  const PSTAMP = 'd'.repeat(48);
  const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
  const door = path.join(ownDataDir, 'door.json');
  const proc = path.join(ownDataDir, 'proc');
  let t: TestCtx;
  let app: FastifyInstance;
  let restore: () => void;
  const H = { 'x-cw-door': STAMP, host: 'localhost:7443' };
  const call = (method: 'GET' | 'POST', url: string, opts: { sid?: string; csrf?: string; body?: object } = {}) => app.inject({
    method, url, payload: opts.body, remoteAddress: '127.0.0.1',
    headers: { ...H, ...(opts.body ? { 'content-type': 'application/json' } : {}), ...(opts.csrf ? { 'x-csrf-token': opts.csrf } : {}) },
    cookies: opts.sid ? { '__Host-cw_sid': opts.sid } : {},
  });
  const login = async () => {
    const r = await call('POST', '/api/login', { body: { password: PASSWORD } });
    expect(r.statusCode, r.body).toBe(200);
    const sid = /__Host-cw_sid=([^;]+)/.exec(String(r.headers['set-cookie']))?.[1] ?? '';
    return { sid, csrf: r.json().csrf as string };
  };

  beforeAll(async () => {
    restore = setEditionForTests('clean');
    fs.mkdirSync(path.join(proc, 'net'), { recursive: true });
    const row = (port: number, i: number) => `   ${i}: 0100007F:${port.toString(16).toUpperCase().padStart(4, '0')} 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 ${100 + i} 1 0 100 0 0 10 0`;
    fs.writeFileSync(path.join(proc, 'net', 'tcp'), `  sl  local_address\n${row(743, 0)}\n${row(744, 1)}\n`);
    fs.writeFileSync(path.join(proc, 'net', 'tcp6'), '  sl  local_address\n');
    fs.writeFileSync(door, JSON.stringify({ mode: 'ssh', app: { origin: 'http://localhost:7443', listenPort: 743, stampSha256: sha(STAMP) }, preview: { origin: 'http://localhost:7444', listenPort: 744, stampSha256: sha(PSTAMP) } }));
    setDoorForTests({ file: door, proc });
    setViaApacheForTests(() => true);
    t = makeCtx();
    const f = await loadFeatures(t.ctx);
    app = await buildApp(t.ctx, [f.routes]);
    await startFeatureServices(t.ctx);
    await writePasswordFile(PASSWORD);
  });
  afterAll(async () => {
    await stopFeatures(); await app.close(); await t.cleanup();
    setViaApacheForTests(null); setDoorForTests({}); restore(); removeOwnDataDir();
  });

  it('with no notice there is no step: setup goes from the password straight to Sign in to Claude', async () => {
    fs.rmSync(wordingFile, { force: true });
    passwordSetOnServer(false);
    expect(readSetup()).toMatchObject({ stage: 'claude' });
    const ed = (await call('GET', '/api/edition')).json();
    expect(ed.setup.stage).toBe('claude');
    expect(ed.setup.consent).toBeUndefined();
  });

  it('with a notice: the step after the password, enforced on the server, agreed only to the text shown, then a record', async () => {
    fs.writeFileSync(wordingFile, notice());
    fs.rmSync(recordFile, { force: true });
    writeSetup({ stage: 'password', expiresAt: 0, failures: 0 });
    passwordDone();
    expect(readSetup()).toMatchObject({ stage: 'consent' });
    expect(fs.readFileSync(setupFile(), 'utf8')).toContain('"stage":"claude"'); // never written as consent: older code reads it
    const ed = (await call('GET', '/api/edition')).json();
    expect(ed.setup).toMatchObject({ stage: 'consent', consent: true, firstAccount: 'server' });
    expect(JSON.stringify(ed)).not.toContain('AI rules'); // the notice itself only after sign-in

    expect((await call('GET', '/api/consent')).statusCode).toBe(401);
    const me = await login();
    const got = await call('GET', '/api/consent', me);
    expect(got.statusCode).toBe(200);
    const c = got.json();
    expect(c).toMatchObject({ version: '2026-fall-1', title: 'Before you start', contact: 'your teacher', agreed: false, facts: [...FACTS] });
    // Sign in to Claude's step waits: the server holds setup at the notice
    expect((await call('POST', '/api/setup/claude-done', { ...me, body: { skipped: true } })).statusCode).toBe(409);
    // signing in again (another browser) makes that the setup login, and the first one ends
    const other = await login();
    expect((await call('GET', '/api/consent', me)).statusCode).toBe(401);
    expect((await call('GET', '/api/consent', other)).statusCode).toBe(200);
    const me2 = other;
    // agreeing needs this login's CSRF token and the exact text shown
    expect((await call('POST', '/api/consent/agree', { sid: me2.sid, body: { version: c.version, sha256: c.sha256 } })).statusCode).toBe(403);
    expect((await call('POST', '/api/consent/agree', { ...me2, body: { version: c.version, sha256: 'f'.repeat(64) } })).statusCode).toBe(409);
    const ok = await call('POST', '/api/consent/agree', { ...me2, body: { version: c.version, sha256: c.sha256 } });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().entry).toMatchObject({ version: '2026-fall-1', sha256: c.sha256, email: null });
    expect(readSetup()).toMatchObject({ stage: 'claude' });
    // past the step, agreeing again isn't a route the setup login may use
    expect((await call('POST', '/api/consent/agree', { ...me2, body: { version: c.version, sha256: c.sha256 } })).statusCode).toBe(403);
    const rec = await call('GET', '/api/consent/record', me2);
    expect(rec.statusCode).toBe(200);
    expect(String(rec.headers['content-disposition'])).toMatch(/^attachment; filename="consent-record-\d{4}-\d{2}-\d{2}\.json"$/);
    expect(rec.json().entries).toHaveLength(1);
    // the file is named by the server's local day, not the UTC one: a zone picked so the two differ right now
    const oldTz = process.env.TZ;
    try {
      process.env.TZ = new Date().getUTCHours() < 12 ? 'Etc/GMT+12' : 'Etc/GMT-14';
      const now = new Date();
      const local = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      expect(local).not.toBe(now.toISOString().slice(0, 10));
      const named = await call('GET', '/api/consent/record', me2);
      expect(String(named.headers['content-disposition'])).toBe(`attachment; filename="consent-record-${local}.json"`);
    } finally { if (oldTz === undefined) delete process.env.TZ; else process.env.TZ = oldTz; }
    expect(rec.body).not.toContain(PASSWORD);
    expect((fs.statSync(recordFile).mode & 0o777).toString(8)).toBe('600');
    expect((await call('POST', '/api/setup/claude-done', { ...me2, body: { skipped: true } })).statusCode).toBe(200);
    expect(readSetup()).toMatchObject({ stage: 'name' });
    // the record download stays the setup login's at the last step too
    expect((await call('GET', '/api/consent/record', me2)).statusCode).toBe(200);
  });

  it('a notice that changes after it was agreed to is asked again; one that can\'t be read holds setup at the step and says why', async () => {
    fs.writeFileSync(wordingFile, notice({ version: '2026-fall-2', text: 'A new notice.' }));
    writeSetup({ stage: 'claude', expiresAt: 0, failures: 0 });
    expect(readSetup()).toMatchObject({ stage: 'consent' });
    fs.writeFileSync(wordingFile, '{ broken');
    expect(readSetup()).toMatchObject({ stage: 'consent' });
    const me = await login();
    const r = await call('GET', '/api/consent', me);
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/can't be shown: consent.json is not valid JSON/);
  });

  it('turning the Education group off takes the step away at once; its routes then answer the marked 404', async () => {
    fs.writeFileSync(wordingFile, notice({ version: '2026-fall-3', text: 'Another one.' }));
    writeSetup({ stage: 'claude', expiresAt: 0, failures: 0 });
    expect(readSetup()).toMatchObject({ stage: 'consent' });
    await setGroupOn('edu', false);
    try {
      expect(readSetup()).toMatchObject({ stage: 'claude' });
      const me = await login();
      // during setup the route isn't one the setup login may use any more
      expect((await call('GET', '/api/consent', me)).json().error).toBe('Setup not finished');
      expect((await call('GET', '/api/edition')).json().setup.consent).toBeUndefined();
      // after setup: the feature's route answers the marked 404
      fs.rmSync(setupFile());
      const r = await call('GET', '/api/consent', await login());
      expect(r.statusCode).toBe(404);
      expect(r.headers['x-codeworks-feature-off']).toBe('consent');
    } finally { await setGroupOn('edu', true); }
    writeSetup({ stage: 'claude', expiresAt: 0, failures: 0 });
    expect(readSetup()).toMatchObject({ stage: 'consent' });
  });
});

describe('a consent gate that cannot answer', () => {
  it('keeps setup at the notice when its pending check throws (fail closed), and lets it go when it says no', () => {
    fs.mkdirSync(ownDataDir, { recursive: true, mode: 0o700 });
    writeSetup({ stage: 'claude', expiresAt: 0, failures: 0 });
    try {
      setConsentGate({ wanted: () => true, pending: () => { throw new Error('read failed'); }, routes: [], recordRoutes: [] });
      expect(readSetup()).toMatchObject({ stage: 'consent' });
      setConsentGate({ wanted: () => true, pending: () => false, routes: [], recordRoutes: [] });
      expect(readSetup()).toMatchObject({ stage: 'claude' });
    } finally { setConsentGate(null); removeOwnDataDir(); }
  });
});
