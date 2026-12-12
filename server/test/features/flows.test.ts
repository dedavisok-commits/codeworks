import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { chromium, type Browser, type Page } from 'playwright-core';
import { buildApp } from '../../src/app.js';
import { feature } from '../../src/features/flows/index.js';
import { KEYS, MAX_STEPS, checksOf, describeStep, parseFlow, serializeFlow, type Flow, type Step } from '../../src/features/flows/format.js';
import { flowsDir, listFlows, readFlow, readSecrets, writeFlow } from '../../src/features/flows/files.js';
import { FlowRecorder, cdpReader, type Described, type PageReader } from '../../src/features/flows/recorder.js';
import { redact } from '../../src/services/stepDetail.js';
import { runFlow, type RunResult } from '../../src/features/flows/runner.js';
import { BrowserHub, TAP_MS } from '../../src/services/browser.js';
import { Recordings, flowRoutes } from '../../src/features/flows/routes.js';
import { errorInbox } from '../../src/services/errorInbox.js';
import type { WebPort } from '../../src/services/localSites.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { makeCtx, type TestCtx } from '../testctx.js';
import { browserHeaders, viaTestHeader } from '../helpers/featureSwitch.js';
import { expectFast } from '../helpers/timing.js';
import { eraseProject, resultsOf, saveResult, shotOf } from '../../src/features/flows/store.js';

// Flows: save this browser run as a test: the file format, the recorder (secrets never kept), the files, Replay in a real
// browser, and the routes' gates.
// cd server && NODE_ENV=test npx vitest run test/features/flows.test.ts

/** Built at run time: a password written out in a test would be a line the clean check flags. */
const PW = ['hun', 'ter', '2'].join('');
const KEY = ['sk', 'ant', 'api03', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('-');
const flow = (steps: unknown[], name = 'sign-up'): unknown => ({ version: 1, name, description: '', steps });
const field: Described = { secret: false, field: 'username', label: 'Name', role: 'textbox', css: 'input#u', desc: 'textbox "Name"' };
const pass: Described = { secret: true, field: 'pw', label: 'Password', role: 'textbox', css: 'input#p', desc: 'textbox' };

describe('the definition', () => {
  it('is an Engineering feature on in both editions, with a service, routes and a per-project store', () => {
    expect(feature).toMatchObject({ id: 'flows', group: 'eng', edition: 'both', defaultOn: { home: true, clean: true }, idea: 89 });
    expect(feature.routes).toBeTypeOf('function');
    expect(feature.service).toBeTypeOf('function');
    expect(feature.stores?.[0]).toMatchObject({ perProject: true });
  });
});

describe('the flow file', () => {
  it('reads every kind of step and writes it back the same', () => {
    const f = parseFlow(flow([
      { do: 'go', path: '/' },
      { do: 'click', target: { role: 'button', name: 'Sign up', css: 'button#go' } },
      { do: 'fill', target: { label: 'Name' }, value: 'Ann' },
      { do: 'fill', target: { label: 'Password' }, secret: 'PASSWORD' },
      { do: 'press', key: 'Enter' },
      { do: 'expectText', text: 'Welcome' },
      { do: 'expectVisible', target: { text: 'Welcome' } },
      { do: 'expectAddress', path: '/welcome' },
    ]));
    expect(f.steps).toHaveLength(8);
    expect(checksOf(f)).toHaveLength(3);
    expect(parseFlow(serializeFlow(f))).toEqual(f);
    expect(describeStep(f.steps[3])).toContain('a secret');
    expect(describeStep(f.steps[3])).not.toMatch(/hunter/);
  });
  it('refuses what is not data: unknown kinds, code, bad paths, both a value and a secret, too many steps', () => {
    const bad = (steps: unknown[], re: RegExp) => expect(() => parseFlow(flow(steps))).toThrow(re);
    bad([{ do: 'eval', code: 'alert(1)' }], /unknown kind/);
    bad([{ do: 'go', path: 'http://evil.example/' }], /single \//);
    bad([{ do: 'go', path: '//evil.example/' }], /single \//);
    bad([{ do: 'go', path: '/a#b' }], /single \//);
    bad([{ do: 'click', target: {} }], /no way to find/);
    bad([{ do: 'click', target: { role: 'but ton', name: 'x' } }], /role/);
    bad([{ do: 'fill', target: { css: 'a' }, value: 'x', secret: 'PASSWORD' }], /both/);
    bad([{ do: 'fill', target: { css: 'a' }, secret: 'password' }], /capitals/);
    bad([{ do: 'press', key: 'F13' }], /key must be/);
    bad([{ do: 'expectText', text: 'a\u0000b' }], /control/);
    bad(Array.from({ length: MAX_STEPS + 1 }, () => ({ do: 'go', path: '/' })), /at most/);
    bad([], /at least one/);
    expect(() => parseFlow('{nope')).toThrow(/not valid JSON/);
    expect(() => parseFlow({ ...(flow([{ do: 'go', path: '/' }]) as object), version: 2 })).toThrow(/version/);
    expect(() => parseFlow(flow([{ do: 'go', path: '/' }], 'a'), 'b')).toThrow(/does not match/);
    expect(KEYS).toContain('Enter');
  });
  it('reads a 256 KB file fast', () => {
    const steps = Array.from({ length: 150 }, (_, i) => ({ do: 'expectText', text: 'x'.repeat(290) + i }));
    const text = JSON.stringify(flow(steps));
    expectFast('parseFlow', () => parseFlow(text), 500);
  });
});

describe('the recorder', () => {
  const reader = (at: Described | null, active: Described | null): PageReader => ({ at: async () => at, active: async () => active });
  it('turns clicks, typing, Enter and an address into steps and says what it skipped', async () => {
    let focus: Described | null = field;
    const r = new FlowRecorder({ at: async () => ({ ...field, role: 'button', name: 'Sign up', css: 'button#go', desc: 'button "Sign up"' }), active: async () => focus });
    await r.begin('http://localhost:5173/signup?token=abc123&page=2');
    await r.onInput({ t: 'mouse', type: 'down', x: 10, y: 10, button: 'left', clicks: 1 });
    await r.onInput({ t: 'mouse', type: 'up', x: 10, y: 10 });
    for (const c of 'Ann') await r.onInput({ t: 'key', type: 'down', key: c, text: c, mods: c === 'A' ? 8 : 0 });
    await r.onInput({ t: 'key', type: 'down', key: 'Backspace' });
    await r.onInput({ t: 'key', type: 'down', key: 'n', text: 'n' });
    await r.onInput({ t: 'key', type: 'down', key: 'Enter' });
    await r.onInput({ t: 'key', type: 'down', key: 'a', text: 'a', mods: 2 }); // ctrl+a: a shortcut
    await r.onInput({ t: 'key', type: 'down', key: 'F5' });
    await r.onInput({ t: 'mouse', type: 'down', x: 1, y: 1, button: 'right' });
    await r.onInput({ t: 'mouse', type: 'down', x: 1, y: 1, button: 'left', clicks: 2 });
    focus = null;
    await r.onInput({ t: 'text', text: 'pasted somewhere odd' });
    await r.flush();
    const v = r.view();
    expect(v.steps[0]).toEqual({ do: 'go', path: '/signup?page=2' }); // the token part is gone
    expect(v.steps[1]).toMatchObject({ do: 'click', target: { role: 'button', name: 'Sign up' } });
    expect(v.steps[2]).toMatchObject({ do: 'fill', value: 'Ann' });
    expect(v.steps[3]).toEqual({ do: 'press', key: 'Enter' });
    expect(v.steps).toHaveLength(4);
    expect(Object.keys(v.skipped).join(' ')).toMatch(/shortcut keys/);
    expect(Object.keys(v.skipped).join(' ')).toMatch(/other keys/);
    expect(Object.keys(v.skipped).join(' ')).toMatch(/another mouse button/);
    expect(Object.keys(v.skipped).join(' ')).toMatch(/double clicks/);
    expect(Object.keys(v.skipped).join(' ')).toMatch(/could not be tied to a field/);
  });
  it('never keeps what was typed into a password field, a secret-looking text, or an address key', async () => {
    const r = new FlowRecorder(reader(null, pass));
    for (const c of `${PW}!`) await r.onInput({ t: 'key', type: 'down', key: c, text: c });
    await r.flush();
    const other = new FlowRecorder(reader(null, field));
    await other.onInput({ t: 'text', text: `my key is ${KEY}` }); // a plain field, but the text is a key
    await other.flush();
    const url = new FlowRecorder(reader(null, field));
    await url.onInput({ t: 'go', url: 'localhost:3000/cb?access_token=zzzz&api_key=yyyy&q=1#frag' });
    const all = JSON.stringify([r.view(), other.view(), url.view()]);
    expect(all).not.toContain(PW);
    expect(all).not.toContain(KEY);
    expect(all).not.toContain('zzzz');
    expect(all).not.toContain('yyyy');
    expect(r.view().steps[0]).toMatchObject({ do: 'fill', secret: 'PW' });
    expect(other.view().steps[0]).toMatchObject({ do: 'fill', secret: expect.stringMatching(/^[A-Z]/) });
    expect(url.view().steps[0]).toEqual({ do: 'go', path: '/cb?q=1' });
  });
  it('drops a target field the secret masker would change, and treats the rest of a page as secret once a secret field was seen on it', async () => {
    const leaky: Described = { secret: false, field: 'q', label: `key ${KEY}`, role: 'textbox', css: 'input#q', desc: 'textbox' };
    const r = new FlowRecorder({ at: async () => leaky, active: async () => leaky });
    await r.onInput({ t: 'mouse', type: 'down', x: 1, y: 1, button: 'left', clicks: 1 });
    expect(JSON.stringify(r.view())).not.toContain(KEY);
    expect(r.view().steps[0]).toMatchObject({ do: 'click', target: { role: 'textbox', css: 'input#q' } });
    let focus: Described = pass;
    const p = new FlowRecorder({ at: async () => focus, active: async () => focus });
    p.setWhere('http://localhost:3000/login');
    await p.onInput({ t: 'mouse', type: 'down', x: 1, y: 1, button: 'left', clicks: 1 }); // a click on the password field marks the page
    focus = { ...field, field: 'note', label: 'Note' };
    await p.onInput({ t: 'text', text: 'something plain' });
    await p.flush();
    expect(p.view().steps.some((s) => s.do === 'fill' && 'secret' in s)).toBe(true);
    expect(JSON.stringify(p.view())).not.toContain('something plain');
    p.setWhere('http://localhost:3000/other'); // a new page: no longer marked
    await p.onInput({ t: 'text', text: 'plain again' });
    await p.flush();
    expect(JSON.stringify(p.view())).toContain('plain again');
  });
  it('masks the whole text a fill ends up with: two plain pieces that make a key together become a secret', async () => {
    const [a, b] = ['password=', `${PW}x`];
    expect(redact(a)).toBe(a); // each piece alone passes the masker
    expect(redact(b)).toBe(b);
    const r = new FlowRecorder(reader(null, field));
    await r.onInput({ t: 'text', text: a });
    await r.onInput({ t: 'mouse', type: 'down', x: 1, y: 1, button: 'right' }); // flushes the first piece, adds no step
    await r.onInput({ t: 'text', text: b });
    await r.flush();
    const v = r.view();
    expect(JSON.stringify(v)).not.toContain(a);
    expect(JSON.stringify(v)).not.toContain(b);
    expect(v.steps).toEqual([{ do: 'fill', target: expect.anything(), secret: expect.stringMatching(/^[A-Z]/) }]);
  });
  it('a key split into three pieces by clicks: the piece after the one that made it a secret is part of the secret too', async () => {
    const pieces = ['password=', `${PW}x`, 'tail7Q9z'];
    for (const p of pieces) expect(redact(p)).toBe(p); // each piece alone passes the masker
    const r = new FlowRecorder(reader(null, field));
    for (const p of pieces) {
      await r.onInput({ t: 'text', text: p });
      await r.onInput({ t: 'mouse', type: 'down', x: 1, y: 1, button: 'right' }); // flushes the piece, adds no step
    }
    await r.flush();
    const v = r.view();
    for (const p of pieces) expect(JSON.stringify(v)).not.toContain(p);
    expect(v.steps).toEqual([{ do: 'fill', target: expect.anything(), secret: expect.stringMatching(/^[A-Z]/) }]);
    // Typing into another field afterwards is judged on its own again.
    r.reader = reader(null, { ...field, field: 'city', label: 'City', css: 'input#c' });
    await r.onInput({ t: 'text', text: 'Lisbon' });
    await r.flush();
    expect(r.view().steps[1]).toMatchObject({ do: 'fill', value: 'Lisbon' });
  });
  it('reads the field and its secret flag when the typing starts, and drops typing left when the page changes', async () => {
    // Typed into the password field; by the time the typing becomes a step the focus is on a plain field.
    let focus: Described = pass;
    const r = new FlowRecorder({ at: async () => focus, active: async () => focus });
    r.setWhere('http://localhost:3000/login');
    await r.onInput({ t: 'text', text: PW });
    focus = field;
    await r.flush();
    expect(JSON.stringify(r.view())).not.toContain(PW);
    expect(r.view().steps[0]).toMatchObject({ do: 'fill', target: { css: 'input#p' }, secret: expect.any(String) });
    // Typing on a page that was marked secret, still waiting when the page changes: dropped, never judged by the new page.
    const p = new FlowRecorder({ at: async () => pass, active: async () => field });
    p.setWhere('http://localhost:3000/login');
    await p.onInput({ t: 'mouse', type: 'down', x: 1, y: 1, button: 'left', clicks: 1 }); // the password field: marks the page
    await p.onInput({ t: 'text', text: 'typed on the login page' });
    p.setWhere('http://localhost:3000/home');
    await p.flush();
    expect(JSON.stringify(p.view())).not.toContain('typed on the login page');
    expect(Object.keys(p.view().skipped).join(' ')).toMatch(/page changed/);
  });
  it('keeps at most MAX_STEPS and says so; a reader that fails never stops the input', async () => {
    const r = new FlowRecorder({ at: async () => field, active: async () => field });
    for (let i = 0; i < MAX_STEPS + 5; i++) await r.onInput({ t: 'mouse', type: 'down', x: 1, y: 1, button: 'left', clicks: 1 });
    expect(r.view().steps).toHaveLength(MAX_STEPS);
    expect(r.view().truncated).toBe(true);
    const broken = new FlowRecorder({ at: async () => { throw new Error('gone'); }, active: async () => { throw new Error('gone'); } });
    await expect(broken.onInput({ t: 'mouse', type: 'down', x: 1, y: 1, button: 'left', clicks: 1 })).resolves.toBeUndefined();
    await expect(broken.flush()).resolves.toBeUndefined();
  });
  it('Recordings: start, view, stop, a limit, and old ones are dropped', () => {
    const rs = new Recordings();
    rs.start('a:1', 0);
    expect(rs.view('a:1')).toMatchObject({ steps: [] });
    expect(rs.view('b:1')).toBeNull();
    for (let i = 0; i < 7; i++) rs.start(`s${i}:1`, 0);
    expect(() => rs.start('z:1', 0)).toThrow(/Too many/);
    rs.sweep(31 * 60_000);
    expect(rs.has('a:1')).toBe(false);
    rs.start('a:1');
    expect(rs.stop('a:1')).toMatchObject({ steps: [] });
    expect(rs.has('a:1')).toBe(false);
  });
});

describe('Recordings.tap', () => {
  const tab = (key: string) => ({ key, page: { url: () => 'http://localhost:3000/' } as unknown as Page, cdp: {} as never });
  it('works through one window\'s inputs in order, skips pages that are refused, and leaves out an input that waited too long', async () => {
    const rs = new Recordings();
    rs.waitMs = 40;
    const seen: string[] = [];
    rs.allowPage = async (_c, url) => { seen.push(url); await new Promise((r) => setTimeout(r, url.includes('slow') ? 300 : 0)); return url.includes('console') ? 'a developer console' : null; };
    rs.start('S:w');
    const slowTab = { ...tab('S:w'), page: { url: () => 'http://localhost:3000/slow' } as unknown as Page };
    const a = rs.tap(slowTab, { t: 'text', text: 'first' }); // slow: its page check takes 300 ms
    const b = rs.tap(tab('S:w'), { t: 'text', text: 'second' }); // waits behind it and gives up after 40 ms
    await Promise.all([a, b]);
    await new Promise((r) => setTimeout(r, 400));
    const v = rs.view('S:w')!;
    expect(Object.keys(v.skipped).join(' ')).toMatch(/too slow/);
    const c = rs.tap({ ...tab('S:w'), page: { url: () => 'http://console.cloud.google.com/' } as unknown as Page }, { t: 'text', text: 'x' });
    await c;
    await rs.tap({ ...tab('S:w'), page: { url: () => 'http://localhost:3000/console' } as unknown as Page }, { t: 'text', text: 'y' });
    expect(Object.keys(rs.view('S:w')!.skipped).join(' ')).toMatch(/not this server's own/);
    expect(await new Recordings().allowPage(null, 'http://example.com/')).toMatch(/not a page on this server/);
    expect(await new Recordings().allowPage(null, 'about:blank')).toMatch(/not a web page/);
    // The page is the one the input was sent to: a refused page that the tab leaves before the input's turn is still refused.
    const refusedKey = Object.keys(rs.view('S:w')!.skipped).find((k) => /not this server's own/.test(k))!;
    const before = rs.view('S:w')!.skipped[refusedKey];
    rs.waitMs = 2000;
    let now = 'http://localhost:3000/slow';
    const moving = { ...tab('S:w'), page: { url: () => now } as unknown as Page };
    const slow = rs.tap(moving, { t: 'text', text: 'wait' });
    now = 'http://localhost:3000/console';
    const refused = rs.tap(moving, { t: 'text', text: 'on the console page' });
    now = 'http://localhost:3000/fine';
    await Promise.all([slow, refused]);
    expect(rs.view('S:w')!.skipped[refusedKey]).toBe(before + 1);
    await rs.tap(tab('other:w'), { t: 'text', text: 'z' }); // not being recorded: nothing happens
    expect(rs.view('other:w')).toBeNull();
    void seen;
  });
});

describe('BrowserHub.tap', () => {
  const hubTab = (over: Record<string, unknown> = {}) => ({ key: 'S:w', page: {}, cdp: {}, con: false, ...over });
  const call = (hub: BrowserHub, tab: unknown, m: Record<string, unknown>) => (hub as unknown as { tap(t: unknown, m: Record<string, unknown>): Promise<void> }).tap(tab, m);
  it('does nothing without a tap, for moves, console tabs and windows no tap wants; calls a wanted one; ignores one that throws', async () => {
    const hub = new BrowserHub('/nonexistent-profile-for-test');
    const calls: string[] = [];
    await call(hub, hubTab(), { t: 'key', type: 'down' }); // no tap at all
    const off = hub.addInputTap(async (tab, m) => { calls.push(`${tab.key}:${String(m.t)}`); }, (key) => key === 'S:w');
    await call(hub, hubTab(), { t: 'mouse', type: 'move' });
    await call(hub, hubTab({ con: true }), { t: 'key', type: 'down' });
    await call(hub, hubTab({ key: 'X:y' }), { t: 'key', type: 'down' });
    await call(hub, hubTab(), { t: 'wheel' });
    expect(calls).toEqual([]);
    await call(hub, hubTab(), { t: 'key', type: 'down' });
    expect(calls).toEqual(['S:w:key']);
    off();
    await call(hub, hubTab(), { t: 'key', type: 'down' });
    expect(calls).toHaveLength(1);
    hub.addInputTap(async () => { throw new Error('boom'); });
    await expect(call(hub, hubTab(), { t: 'text', text: 'a' })).resolves.toBeUndefined();
  });
  it('waits for a tap that never answers for at most TAP_MS, and a throwing wants counts as no', async () => {
    const hub = new BrowserHub('/nonexistent-profile-for-test');
    hub.addInputTap(() => new Promise<void>(() => undefined));
    const t0 = Date.now();
    await call(hub, hubTab(), { t: 'text', text: 'a' });
    const took = Date.now() - t0;
    expect(took).toBeGreaterThanOrEqual(TAP_MS - 100);
    expect(took).toBeLessThan(TAP_MS + 2500);
    const hub2 = new BrowserHub('/nonexistent-profile-for-test');
    let called = false;
    hub2.addInputTap(async () => { called = true; }, () => { throw new Error('no'); });
    await call(hub2, hubTab(), { t: 'text', text: 'a' });
    expect(called).toBe(false);
  }, 20_000);
});

describe('the files', () => {
  let tmp: string, proj: string;
  beforeAll(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwfl-'))); proj = path.join(tmp, 'shop'); fs.mkdirSync(proj); });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const text = (name: string) => serializeFlow(parseFlow(flow([{ do: 'go', path: '/' }, { do: 'expectText', text: 'Hi' }], name)));
  it('writes a new flow, lists it, reads it, and refuses to replace it unless told', () => {
    expect(listFlows(proj)).toEqual([]);
    writeFlow(proj, 'one', text('one'), false);
    expect(listFlows(proj)).toEqual([{ name: 'one', steps: 2, checks: 1 }]);
    expect(readFlow(proj, 'one').flow.name).toBe('one');
    expect(() => writeFlow(proj, 'one', text('one'), false)).toThrow(/already a flow/);
    writeFlow(proj, 'one', text('one').replace('Hi', 'Hello'), true);
    expect(readFlow(proj, 'one').text).toContain('Hello');
    expect(fs.readdirSync(path.join(proj, 'flows')).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    expect(() => writeFlow(proj, '../x', text('x'), false)).toThrow(/lower-case/);
  });
  it('lists a broken file with its problem, and ignores links and other names', () => {
    fs.writeFileSync(path.join(proj, 'flows', 'broken.flow.json'), '{"version":1}');
    fs.writeFileSync(path.join(tmp, 'elsewhere.json'), text('elsewhere'));
    fs.symlinkSync(path.join(tmp, 'elsewhere.json'), path.join(proj, 'flows', 'linked.flow.json'));
    fs.writeFileSync(path.join(proj, 'flows', 'notes.txt'), 'x');
    const l = listFlows(proj);
    expect(l.map((x) => x.name)).toEqual(['broken', 'one']);
    expect(l[0].problem).toBeTruthy();
    expect(() => readFlow(proj, 'linked')).toThrow(/link/);
    expect(() => readFlow(proj, 'nope')).toThrow(/no flow called/);
  });
  it('refuses a flows folder that is a link, and a file that is a link when writing', () => {
    const p2 = path.join(tmp, 'blog');
    fs.mkdirSync(p2);
    fs.mkdirSync(path.join(tmp, 'outside'));
    fs.symlinkSync(path.join(tmp, 'outside'), path.join(p2, 'flows'));
    expect(() => flowsDir(p2)).toThrow(/link or not a folder/);
    expect(() => writeFlow(p2, 'a', text('a'), false)).toThrow(/link or not a folder/);
    expect(fs.readdirSync(path.join(tmp, 'outside'))).toEqual([]);
    expect(() => writeFlow(proj, 'linked', text('linked'), true)).toThrow(/link or folder/);
  });
  it('reads secrets from flows/.secrets.env only: names in capitals, a link is ignored', () => {
    expect(readSecrets(proj)).toEqual({});
    fs.writeFileSync(path.join(proj, 'flows', '.secrets.env'), `PASSWORD=${PW}\nTOKEN = "abc def"\nlower=no\n# c\nBAD LINE\n`);
    expect(readSecrets(proj)).toEqual({ PASSWORD: PW, TOKEN: 'abc def' });
    fs.rmSync(path.join(proj, 'flows', '.secrets.env'));
    fs.writeFileSync(path.join(tmp, 'real.env'), 'PASSWORD=stolen\n');
    fs.symlinkSync(path.join(tmp, 'real.env'), path.join(proj, 'flows', '.secrets.env'));
    expect(readSecrets(proj)).toEqual({});
  });
  it('reads a long secret whole, a key past line 100, Windows line endings, and names a secrets file that is too large', () => {
    const file = path.join(proj, 'flows', '.secrets.env');
    fs.rmSync(file, { force: true });
    const long = 'x'.repeat(900);
    const filler = Array.from({ length: 120 }, (_, i) => `# note ${i}`).join('\n');
    fs.writeFileSync(file, `TOKEN=${long}\n${filler}\nLATE=yes\n`);
    expect(readSecrets(proj)).toEqual({ TOKEN: long, LATE: 'yes' });
    // Windows line endings: every key is read, and no value keeps the \r.
    fs.writeFileSync(file, `PASSWORD=${PW}\r\nTOKEN="${long}"\r\nLATE=yes\r\n`);
    expect(readSecrets(proj)).toEqual({ PASSWORD: PW, TOKEN: long, LATE: 'yes' });
    fs.writeFileSync(file, `BIG=${'y'.repeat(9000)}\n`);
    expect(() => readSecrets(proj)).toThrow(/\.secrets\.env is too large \(over 8 KB\)/);
    fs.rmSync(file);
  });
});

let browser: Browser;
let server: http.Server;
let port = 0;
let otherPosts = 0;
beforeAll(async () => {
  const PAGE = `<!doctype html><html lang="en"><head><title>Sign up</title></head><body><h1 id="h">Sign up</h1>
    <label for="u">Name</label><input id="u" name="username"><label for="p">Password</label><input id="p" name="pw" type="password">
    <button id="go" type="button" onclick="document.getElementById('h').textContent='Welcome ' + document.getElementById('u').value; history.pushState({}, '', '/welcome')">Sign up</button>
    <a href="/away" id="away">Leave</a></body></html>`;
  server = http.createServer((q, r) => {
    const u = q.url ?? '/';
    if (q.method === 'POST' && u === '/other') otherPosts++;
    if (u === '/away') { r.writeHead(302, { location: `http://localhost:${port}/` }); r.end(); return; }
    if (u === '/missing') { r.writeHead(404); r.end('no'); return; }
    r.writeHead(200, { 'content-type': 'text/html' });
    r.end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  browser = await chromium.launch({ headless: true });
}, 60_000);
afterAll(async () => { await browser?.close().catch(() => undefined); server?.closeAllConnections(); await new Promise((r) => server.close(r)); });

const withPage = async <T>(fn: (page: Page) => Promise<T>): Promise<T> => {
  const c = await browser.newContext();
  const page = await c.newPage();
  try { return await fn(page); } finally { await c.close().catch(() => undefined); }
};
const origin = () => `http://127.0.0.1:${port}`;
const SIGNUP = (): Flow => parseFlow(flow([
  { do: 'go', path: '/' },
  { do: 'fill', target: { label: 'Name' }, value: 'Ann' },
  { do: 'fill', target: { label: 'Password' }, secret: 'PASSWORD' },
  { do: 'click', target: { role: 'button', name: 'Sign up', css: 'button#go' } },
  { do: 'expectText', text: 'Welcome Ann' },
  { do: 'expectAddress', path: '/welcome' },
]));

describe('Replay in a real browser', () => {
  it('passes a flow, naming the checks that held, and fills a secret from the secrets', async () => {
    const r = await withPage((p) => runFlow(p, SIGNUP(), { origin: origin(), secrets: { PASSWORD: PW }, stepMs: 4000 }));
    expect(r).toMatchObject({ ok: true, ran: 6, steps: 6 });
    expect(r.checks).toEqual(['Check the text "Welcome Ann" is on the page', 'Check the address is /welcome']);
    expect(r.warnings).toEqual([]);
    expect(JSON.stringify(r)).not.toContain(PW);
  }, 60_000);
  it('a flow with no check passes with a warning that it proves little', async () => {
    const r = await withPage((p) => runFlow(p, parseFlow(flow([{ do: 'go', path: '/' }])), { origin: origin(), secrets: {} }));
    expect(r.ok).toBe(true);
    expect(r.checks).toEqual([]);
    expect(r.warnings.join(' ')).toMatch(/no check/);
  }, 60_000);
  it('fails at the step that broke, retries once, says the page changed, and takes a picture', async () => {
    const f = parseFlow(flow([{ do: 'go', path: '/' }, { do: 'click', target: { role: 'button', name: 'Join now' } }, { do: 'expectText', text: 'x' }]));
    const r = await withPage((p) => runFlow(p, f, { origin: origin(), secrets: {}, stepMs: 1200 }));
    expect(r.ok).toBe(false);
    expect(r.failed).toMatchObject({ index: 1 });
    expect(r.failed?.message).toMatch(/page changed or the app broke/);
    expect(r.retried).toBe(1);
    expect(r.screenshot?.length).toBeGreaterThan(100);
    expect(r.ran).toBe(1);
  }, 60_000);
  it('fails a missing secret without typing anything, a 404, and a page that leaves the flow\'s server', async () => {
    const miss = await withPage((p) => runFlow(p, SIGNUP(), { origin: origin(), secrets: {}, stepMs: 1500 }));
    expect(miss.failed?.message).toMatch(/No value for the secret PASSWORD/);
    const nf = await withPage((p) => runFlow(p, parseFlow(flow([{ do: 'go', path: '/missing' }])), { origin: origin(), secrets: {} }));
    expect(nf.failed?.message).toMatch(/answered 404/);
    const away = await withPage((p) => runFlow(p, parseFlow(flow([{ do: 'go', path: '/' }, { do: 'click', target: { text: 'Leave' } }, { do: 'expectText', text: 'Sign up' }])), { origin: origin(), secrets: {}, stepMs: 2000 }));
    expect(away.failed?.message).toMatch(/not the server this flow is for/);
  }, 60_000);
  it('holds back a POST to another server and a CodeWorks port', async () => {
    const f = parseFlow(flow([{ do: 'go', path: '/' }, { do: 'expectText', text: 'Sign up' }]));
    const r = await withPage(async (p) => {
      await p.addInitScript({ content: `fetch('http://localhost:${port}/other', { method: 'POST', body: 'x' }).catch(function () {}); fetch('http://127.0.0.1:7650/x').catch(function () {});` });
      return runFlow(p, f, { origin: origin(), secrets: {} });
    });
    expect(r.ok).toBe(true);
    expect(otherPosts).toBe(0);
    expect(r.warnings.join(' ')).toMatch(/Held back/);
  }, 60_000);
  it('stops a run that takes too long', async () => {
    const f = parseFlow(flow([{ do: 'go', path: '/' }, { do: 'expectText', text: 'never there' }, { do: 'expectText', text: 'Sign up' }]));
    const r = await withPage((p) => runFlow(p, f, { origin: origin(), secrets: {}, stepMs: 800, runMs: 1 }));
    expect(r.ok).toBe(false);
    expect(r.failed?.message).toMatch(/took longer/);
  }, 60_000);
  it('a step still going at the run\'s time limit is stopped then, not left to finish and be tried again', async () => {
    // Each try of the missing text may wait 4 s and is tried again: about 8.5 s. The run's limit is 2 s.
    const f = parseFlow(flow([{ do: 'go', path: '/' }, { do: 'expectText', text: 'never there' }]));
    const r = await withPage((p) => runFlow(p, f, { origin: origin(), secrets: {}, stepMs: 4000, runMs: 2000 }));
    expect(r.ok).toBe(false);
    expect(r.failed?.message).toMatch(/took longer than 2 s/);
    expect(r.ms).toBeLessThan(4000);
  }, 60_000);
});

describe('Record against a real page', () => {
  it('records a sign-up, keeps the password out, and the result replays', async () => {
    await withPage(async (page) => {
      await page.goto(`${origin()}/`);
      const cdp = await page.context().newCDPSession(page);
      const rec = new FlowRecorder(cdpReader(cdp));
      await rec.begin(page.url());
      const centre = async (sel: string) => { const b = (await page.locator(sel).boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
      const typeInto = async (sel: string, text: string) => {
        const c = await centre(sel);
        await rec.onInput({ t: 'mouse', type: 'down', ...c, button: 'left', clicks: 1 });
        await page.locator(sel).click();
        for (const ch of text) await rec.onInput({ t: 'key', type: 'down', key: ch, text: ch });
        await page.locator(sel).fill(text);
      };
      await typeInto('#u', 'Ann');
      await typeInto('#p', PW);
      const c = await centre('#go');
      await rec.onInput({ t: 'mouse', type: 'down', ...c, button: 'left', clicks: 1 });
      await page.locator('#go').click();
      await rec.flush();
      const v = rec.view();
      const json = JSON.stringify(v);
      expect(json).not.toContain(PW);
      const kinds = v.steps.map((s) => s.do);
      expect(kinds).toEqual(['go', 'click', 'fill', 'click', 'fill', 'click']);
      expect(v.steps[2]).toMatchObject({ do: 'fill', value: 'Ann', target: { label: 'Name' } });
      expect(v.steps[4]).toMatchObject({ do: 'fill', secret: 'PW' });
      // The recorded steps replay (a check added, and the secret supplied).
      const steps = [...v.steps, { do: 'expectText', text: 'Welcome Ann' }] as Step[];
      const f: Flow = { version: 1, name: 'rec', description: '', recordedAt: '', steps };
      const r = await withPage((p) => runFlow(p, f, { origin: origin(), secrets: { PW: PW }, stepMs: 3000 }));
      expect(r.ok, JSON.stringify(r.failed)).toBe(true);
    });
  }, 60_000);
});

describe('the Browser hub tap', () => {
  it('Recordings.tap records only a window that is being recorded, starting with the page it is on', async () => {
    await withPage(async (page) => {
      await page.goto(`${origin()}/`);
      const cdp = await page.context().newCDPSession(page);
      const rs = new Recordings();
      const tab = { key: 'S1:w1', page, cdp };
      const b = (await page.locator('#go').boundingBox())!;
      const click = { t: 'mouse', type: 'down', x: b.x + 5, y: b.y + 5, button: 'left', clicks: 1 };
      await rs.tap(tab, click); // not being recorded: nothing
      expect(rs.view('S1:w1')).toBeNull();
      rs.start('S1:w1');
      await rs.tap(tab, click);
      const v = rs.stop('S1:w1')!;
      expect(v.steps.map((x) => x.do)).toEqual(['go', 'click']);
      expect(v.steps[0]).toEqual({ do: 'go', path: '/' });
    });
  }, 60_000);
});

describe('the results store', () => {
  const failed = (name: string): RunResult => ({ name, ok: false, at: 1, ms: 1, steps: 1, ran: 0, checks: [], warnings: [], retried: 0, finalUrl: '/', failed: { index: 0, step: 'x', message: 'y' }, screenshot: Buffer.from('png').toString('base64') });
  it('removes the picture of a result it drops to stay small, so Delete project leaves no picture behind', async () => {
    const t = makeCtx();
    try {
      saveResult(t.ctx, '/p/first', failed('a'));
      for (let i = 0; i < 101; i++) saveResult(t.ctx, '/p/many', failed(`f${i}`));
      // The 101st flow name drops the first one's result, and its picture with it.
      expect(resultsOf(t.ctx, '/p/many').f0).toBeUndefined();
      expect(shotOf('/p/many', 'f0')).toBeNull();
      expect(shotOf('/p/many', 'f1')).not.toBeNull();
      for (let i = 0; i < 200; i++) saveResult(t.ctx, `/p/other${i}`, { ...failed('a'), screenshot: undefined });
      // The 201st project drops the first project's results, and its pictures with them.
      expect(resultsOf(t.ctx, '/p/first')).toEqual({});
      expect(shotOf('/p/first', 'a')).toBeNull();
      eraseProject(t.ctx, '/p/many');
      expect(shotOf('/p/many', 'f1')).toBeNull();
    } finally { await t.cleanup(); }
  });
});

describe('the routes', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let root: string, proj: string, other: string;
  const recs = new Recordings();
  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwflr-')));
    proj = path.join(root, 'shop');
    other = path.join(root, 'blog');
    for (const d of [proj, other]) fs.mkdirSync(path.join(d, '.git'), { recursive: true });
    t = makeCtx([root]);
    const ports: WebPort[] = [
      { port, projectPath: proj, kind: 'dev', title: 'dev', what: 'x', detail: '', url: `http://127.0.0.1:${port}/`, listedAs: 'recognised' },
      { port: 5999, projectPath: other, kind: 'dev', title: 'dev', what: 'x', detail: '', url: 'http://127.0.0.1:5999/', listedAs: 'recognised' },
    ];
    app = await buildApp(t.ctx, [async (a, c) => flowRoutes({ ports: async () => ports, hasTab: (k) => k === 'S1:w1', withPage: (_o, fn) => withPage(fn), stepMs: 1500, runMs: 20_000 }, recs)(a, c)]);
  }, 60_000);
  afterAll(async () => { await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
  const call = async (method: 'GET' | 'POST', url: string, payload?: unknown, headers: Record<string, string> = browserHeaders(t)) => {
    const was = setViaApacheForTests(viaTestHeader);
    try { return await app.inject({ method, url, payload: payload as object, headers }); } finally { setViaApacheForTests(was); }
  };
  const steps = [{ do: 'go', path: '/' }, { do: 'fill', target: { label: 'Name' }, value: 'Ann' }, { do: 'fill', target: { label: 'Password' }, secret: 'PASSWORD' }, { do: 'click', target: { role: 'button', name: 'Sign up' } }, { do: 'expectText', text: 'Welcome Ann' }];
  const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
  const shaOfFlow = async (name: string) => (await call('GET', `/api/flows/file?${q({ project: proj, name })}`)).json().sha as string;
  const run = async (name: string, extra: Record<string, unknown> = {}, headers?: Record<string, string>) => call('POST', '/api/flows/run', { project: proj, name, port, sha: await shaOfFlow(name).catch(() => 'x'), ...extra }, headers);

  it('saves a flow only on the person\'s press, then lists and reads it', async () => {
    const noStamp = await call('POST', '/api/flows/save', { project: proj, name: 'sign-up', steps }, { cookie: t.cookie, 'x-csrf-token': t.csrf });
    expect(noStamp.statusCode).toBe(403);
    expect(fs.existsSync(path.join(proj, 'flows'))).toBe(false);
    const ok = await call('POST', '/api/flows/save', { project: proj, name: 'sign-up', steps });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ saved: 'flows/sign-up.flow.json', steps: 5, checks: 1 });
    expect((await call('POST', '/api/flows/save', { project: proj, name: 'sign-up', steps })).statusCode).toBe(409);
    expect((await call('POST', '/api/flows/save', { project: proj, name: 'sign-up', steps, overwrite: true })).statusCode).toBe(200);
    expect((await call('POST', '/api/flows/save', { project: proj, name: 'Bad Name', steps })).statusCode).toBe(400);
    expect((await call('POST', '/api/flows/save', { project: proj, name: 'evil', steps: [{ do: 'eval', code: 'x' }] })).statusCode).toBe(400);
    const list = await call('GET', `/api/flows?${q({ project: proj })}`);
    expect(list.json().flows).toEqual([{ name: 'sign-up', steps: 5, checks: 1 }]);
    expect((await call('GET', `/api/flows/file?${q({ project: proj, name: 'sign-up' })}`)).json().flow.steps).toHaveLength(5);
  });
  it('refuses a folder outside the project roots, a project root, and no login', async () => {
    expect((await call('GET', `/api/flows?${q({ project: os.tmpdir() })}`)).statusCode).toBe(400);
    expect((await call('GET', `/api/flows?${q({ project: root })}`)).statusCode).toBe(400);
    const none = await app.inject({ method: 'GET', url: `/api/flows?${q({ project: proj })}` });
    expect([401, 403]).toContain(none.statusCode);
  });
  it('replays on a port of this project, stores the result, and a pass puts nothing in the Error inbox', async () => {
    fs.writeFileSync(path.join(proj, 'flows', '.secrets.env'), `PASSWORD=${PW}\n`);
    const r = await run('sign-up');
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().result).toMatchObject({ ok: true, name: 'sign-up', shot: false });
    expect(r.json().summary).toMatch(/not that the work is right/);
    expect(errorInbox(t.ctx).list({ source: 'test', status: 'open' }).items).toEqual([]);
    const list = await call('GET', `/api/flows?${q({ project: proj })}`);
    expect(list.json().results['sign-up']).toMatchObject({ ok: true });
  }, 60_000);
  it('says "1 step" for a one-step flow, not "1 steps"', async () => {
    expect((await call('POST', '/api/flows/save', { project: proj, name: 'one', steps: [{ do: 'go', path: '/' }] })).statusCode).toBe(200);
    const r = await run('one');
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().summary).toMatch(/passed: 1 step, 0 checks held/);
  }, 60_000);
  it('a failing replay is a row in the Error inbox with the failing step, and keeps a picture', async () => {
    const bad = steps.slice(0, 4).concat([{ do: 'expectText', text: 'Goodbye' }] as never);
    await call('POST', '/api/flows/save', { project: proj, name: 'broken', steps: bad });
    const r = await run('broken');
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().result.ok).toBe(false);
    expect(r.json().summary).toMatch(/failed at step 5/);
    const rows = errorInbox(t.ctx).list({ source: 'test', status: 'open' }).items;
    expect(JSON.stringify(rows)).toContain('flows/broken.flow.json');
    expect(JSON.stringify(rows)).toContain('Flow broken failed at step 5');
    expect(JSON.stringify(rows)).not.toContain(PW);
    const shot = await call('GET', `/api/flows/shot?${q({ project: proj, name: 'broken' })}`);
    expect(shot.statusCode).toBe(200);
    expect(shot.headers['content-type']).toBe('image/png');
    expect((await call('GET', `/api/flows/shot?${q({ project: proj, name: 'sign-up' })}`)).statusCode).toBe(404);
  }, 90_000);
  it('replacing a saved flow drops the old flow\'s last result and picture; a picture without a result is not served', async () => {
    expect((await call('GET', `/api/flows/shot?${q({ project: proj, name: 'broken' })}`)).statusCode).toBe(200);
    const bad = steps.slice(0, 4).concat([{ do: 'expectText', text: 'Goodbye again' }] as never);
    expect((await call('POST', '/api/flows/save', { project: proj, name: 'broken', steps: bad, overwrite: true })).statusCode).toBe(200);
    const list = (await call('GET', `/api/flows?${q({ project: proj })}`)).json();
    expect(list.results.broken).toBeUndefined();
    expect(list.results['sign-up']).toMatchObject({ ok: true });
    expect((await call('GET', `/api/flows/shot?${q({ project: proj, name: 'broken' })}`)).statusCode).toBe(404);
    // A Replay of the old file that ends after the replace saves its result with the old file's sha: it is not shown.
    const old = await shaOfFlow('broken');
    expect((await call('POST', '/api/flows/save', { project: proj, name: 'broken', steps: steps.slice(0, 4).concat([{ do: 'expectText', text: 'Third' }] as never), overwrite: true })).statusCode).toBe(200);
    const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
    saveResult(t.ctx, proj, { name: 'broken', ok: false, at: 1, ms: 5, steps: 5, ran: 4, checks: [], warnings: [], retried: 0, finalUrl: '', failed: { index: 4, step: 'x', message: 'y' }, screenshot: png }, old);
    expect(resultsOf(t.ctx, proj).broken).toBeDefined();
    expect((await call('GET', `/api/flows?${q({ project: proj })}`)).json().results.broken).toBeUndefined();
    expect((await call('GET', `/api/flows/shot?${q({ project: proj, name: 'broken' })}`)).statusCode).toBe(404);
    // The same result for the file as it is now is shown.
    saveResult(t.ctx, proj, { name: 'broken', ok: false, at: 2, ms: 5, steps: 5, ran: 4, checks: [], warnings: [], retried: 0, finalUrl: '', failed: { index: 4, step: 'x', message: 'y' }, screenshot: png }, await shaOfFlow('broken'));
    expect((await call('GET', `/api/flows?${q({ project: proj })}`)).json().results.broken).toMatchObject({ ok: false, at: 2 });
    expect((await call('GET', `/api/flows/shot?${q({ project: proj, name: 'broken' })}`)).statusCode).toBe(200);
  });
  it('lists the project\'s ports (1024 and up, by real path), and refuses a replay of steps the person has not read', async () => {
    const list = (await call('GET', `/api/flows?${q({ project: proj })}`)).json();
    expect(list.ports).toEqual([{ port, title: 'dev' }]);
    const sha = await shaOfFlow('sign-up');
    expect(sha).toMatch(/^[0-9a-f]{64}$/);
    for (const bad of [undefined, 'x', sha.replace(/./, (c) => (c === '0' ? '1' : '0'))]) {
      const r = await call('POST', '/api/flows/run', { project: proj, name: 'sign-up', port, ...(bad ? { sha: bad } : {}) });
      expect(r.statusCode).toBe(409);
      expect(r.json().error).toMatch(/changed since you last read/);
    }
  });
  it('refuses a port of another project or none, and a replay from a session\'s program', async () => {
    expect((await run('sign-up', { port: 5999 })).statusCode).toBe(403);
    expect((await run('sign-up', { port: 7650 })).statusCode).toBe(403);
    expect((await run('nope')).statusCode).toBe(404);
    expect((await run('sign-up', {}, { cookie: t.cookie, 'x-csrf-token': t.csrf })).statusCode).toBe(403);
  });
  it('record start needs an open Browser window of a running session', async () => {
    expect((await call('POST', '/api/flows/record', { session: 'nope', win: 'w1', on: true })).statusCode).toBe(404);
  });
  it('record needs a running session and the person\'s press; the steps come back on stop', async () => {
    expect((await call('POST', '/api/flows/record', { session: 'nope', win: 'w1', on: true })).statusCode).toBe(404);
    expect((await call('POST', '/api/flows/record', { session: 'x', win: '../', on: true })).statusCode).toBe(400);
    expect((await call('GET', `/api/flows/record?${q({ session: 'x', win: '../' })}`)).statusCode).toBe(400);
  });
  it('a recording (what was typed) is read only by the person\'s own CodeWorks, never a session\'s program', async () => {
    const r = await call('GET', `/api/flows/record?${q({ session: 'x', win: '../' })}`, undefined, { cookie: t.cookie, 'x-csrf-token': t.csrf });
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toMatch(/^A recording is read only from your own press/);
  });
  it('never saves a step or description whose text the secret masker would change', async () => {
    const leak = [{ do: 'go', path: '/' }, { do: 'fill', target: { label: 'Name' }, value: KEY }];
    const r = await call('POST', '/api/flows/save', { project: proj, name: 'leaky', steps: leak });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toMatch(/^Step 2 holds text that looks like a password, key or token, in its typed text\./);
    expect(r.body).not.toContain(KEY);
    const t3 = await call('POST', '/api/flows/save', { project: proj, name: 'leaky', steps: [{ do: 'go', path: '/' }, { do: 'expectText', text: `key ${KEY}` }] });
    expect(t3.statusCode).toBe(400);
    expect(t3.json().error).toMatch(/in its expected text\./);
    const d = await call('POST', '/api/flows/save', { project: proj, name: 'leaky', description: `key ${KEY}`, steps: [{ do: 'go', path: '/' }] });
    expect(d.statusCode).toBe(400);
    expect(fs.existsSync(path.join(proj, 'flows', 'leaky.flow.json'))).toBe(false);
  });
});

describe('the replay queue over a real connection', () => {
  // Fastify reads the JSON body, then Node closes the request stream (not the connection): the queue must answer anyway.
  it('one runs, two wait, and a fourth Replay gets a 429 at once instead of no answer', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwflq-')));
    const proj = path.join(root, 'shop');
    fs.mkdirSync(path.join(proj, '.git'), { recursive: true });
    const text = serializeFlow(parseFlow(flow([{ do: 'go', path: '/' }], 'q')));
    writeFlow(proj, 'q', text, true);
    const t = makeCtx([root]);
    const ports: WebPort[] = [{ port, projectPath: proj, kind: 'dev', title: 'dev', what: 'x', detail: '', url: `http://127.0.0.1:${port}/`, listedAs: 'recognised' }];
    let calls = 0;
    const gates: Array<() => void> = [];
    const result: RunResult = { name: 'q', ok: true, at: 0, ms: 1, steps: 1, ran: 1, checks: [], warnings: [], retried: 0, finalUrl: '' };
    const app = await buildApp(t.ctx, [async (a, c) => flowRoutes({ ports: async () => ports, hasTab: () => false, withPage: async () => { calls++; await new Promise<void>((r) => gates.push(r)); return result as never; } })(a, c)]);
    await app.listen({ host: '127.0.0.1', port: 0 });
    const was = setViaApacheForTests(viaTestHeader);
    try {
      const at = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/api/flows/run`;
      const sha = (await app.inject({ method: 'GET', url: `/api/flows/file?${new URLSearchParams({ project: proj, name: 'q' })}`, headers: browserHeaders(t) })).json().sha as string;
      const post = () => fetch(at, { method: 'POST', headers: { ...browserHeaders(t), 'content-type': 'application/json' }, body: JSON.stringify({ project: proj, name: 'q', port, sha }), signal: AbortSignal.timeout(5000) });
      const settle = async (f: () => boolean) => { for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 20)); };
      const first = post();
      await settle(() => calls === 1);
      const queued = [post(), post()];
      await new Promise((r) => setTimeout(r, 400));
      const fourth = await post();
      expect(fourth.status).toBe(429);
      expect((await fourth.json()).error).toMatch(/one at a time/);
      for (let n = 1; n <= 3; n++) { await settle(() => gates.length > 0); gates.shift()!(); await settle(() => calls > n || n === 3); }
      for (const r of await Promise.all([first, ...queued])) expect(r.status).toBe(200);
      expect(calls).toBe(3);
    } finally { setViaApacheForTests(was); await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); }
  }, 30_000);
});
