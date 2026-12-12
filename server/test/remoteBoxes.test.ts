import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { boxRoutesFor } from '../src/routes/boxes.js';
import projectRoutes from '../src/routes/projects.js';
import { BOX_DEFAULTS, MAX_BOXES, savedBoxes, validateBoxes } from '../src/services/remote/boxes.js';
import { namesOffLimits, offLimitsMessage } from '../src/services/remote/offLimits.js';
import { profile } from '../src/profile/index.js';
import { makeCtx, type TestCtx } from './testctx.js';
import { IN_CLEAN_SOURCE } from './edition.js';

// Settings › Other boxes: the box list's checks and its two routes. Nothing here
// connects anywhere: every name lookup goes to a stub, and the off-limits server's name and address are read from the
// home profile's off-limits list rather than written out here.
const OFF_ADDRESS = profile().offLimitsHosts.addresses.find((a) => namesOffLimits(a))!;
const OFF_NAME = profile().offLimitsHosts.names.find((n) => namesOffLimits(n))!;

/** A name lookup that never asks DNS: every name resolves to an ordinary LAN address, except the ones listed. */
const lookupWith = (answers: Record<string, string[]> = {}) => async (h: string) => answers[h] ?? ['192.168.200.102'];
const lookup = lookupWith();

const good = (o: Record<string, unknown> = {}) => ({ id: 'lamp2', label: 'Lamp two', address: '192.168.200.102', user: 'owner', projectRoots: ['/home/owner/projects'], ...o });
const refusal = async (list: unknown, l = lookup) => { const r = await validateBoxes(list, { lookup: l }); expect(r.ok).toBe(false); return r.ok ? '' : r.error; };

describe('validateBoxes', () => {
  it.skipIf(IN_CLEAN_SOURCE)('found the off-limits server in its own test', () => {
    expect(OFF_ADDRESS).toBeTruthy();
    expect(OFF_NAME).toBeTruthy();
  });

  it('takes a good box, trims it, fills the defaults and normalises its folders', async () => {
    const r = await validateBoxes([good({ label: '  Lamp two ', address: ' lamp2.local ', projectRoots: ['/srv/a/', '/srv//b', '/srv/a'] })], { lookup });
    expect(r).toEqual({ ok: true, boxes: [{ id: 'lamp2', label: 'Lamp two', address: 'lamp2.local', user: 'owner', sshPort: 22, projectRoots: ['/srv/a', '/srv/b'], hasSnap: false }] });
    expect(BOX_DEFAULTS).toEqual({ sshPort: 22, hasSnap: false });
  });

  it('keeps the SSH port and Has snap when given, drops a report port an older page sends, and takes an empty list', async () => {
    const r = await validateBoxes([good({ sshPort: 2222, reportPort: 7690, hasSnap: true })], { lookup });
    expect(r.ok && r.boxes[0]).toMatchObject({ sshPort: 2222, hasSnap: true });
    expect(r.ok && Object.keys(r.boxes[0]!)).not.toContain('reportPort');
    // Any value, even one the old check refused: boxes no longer have a report port at all.
    expect((await validateBoxes([good({ reportPort: 'nonsense' })], { lookup })).ok).toBe(true);
    expect(await validateBoxes([], { lookup })).toEqual({ ok: true, boxes: [] });
  });

  it('refuses something that is not a list, an entry that is not a box, and too many boxes', async () => {
    expect(await refusal({ id: 'x' })).toMatch(/must be a list/);
    expect(await refusal([null])).toMatch(/Box 1 is not a box/);
    expect(await refusal([['a']])).toMatch(/Box 1 is not a box/);
    expect(await refusal(Array.from({ length: MAX_BOXES + 1 }, (_, i) => good({ id: `b${i}` })))).toMatch(/At most/);
  });

  it('refuses a missing or multi-line name', async () => {
    expect(await refusal([good({ label: '  ' })])).toMatch(/Box 1 needs a name/);
    expect(await refusal([good({ label: 'a\nb' })])).toMatch(/one line/);
    expect(await refusal([good({ label: 'x'.repeat(61) })])).toMatch(/at most 60/);
  });

  it('refuses a bad box id, "local", and two boxes with the same id', async () => {
    for (const id of ['', 'Lamp', '2lamp', 'lamp_2', 'a'.repeat(17), 'la mp', undefined]) expect(await refusal([good({ id })]), String(id)).toMatch(/box id/);
    expect(await refusal([good({ id: 'local' })])).toMatch(/kept for this server/);
    expect(await refusal([good(), good({ label: 'Other' })])).toMatch(/Two boxes have the box id "lamp2"/);
  });

  it('refuses an empty address, and one with spaces, shell characters or a leading dash', async () => {
    expect(await refusal([good({ address: '' })])).toMatch(/needs an address/);
    for (const address of ['lamp 2', 'lamp2;ls', '$(id)', 'a`b`', 'user@lamp2', '-oProxyCommand=x', 'lamp2/x', "lamp'2", 'a..b', '-lamp']) {
      expect(await refusal([good({ address })]), address).toMatch(/IP address or a host name, with no spaces/);
    }
    for (const address of ['192.168.200.102', 'lamp2', 'lamp-2.local', 'fe80::1', 'LAMP2.lan.']) expect((await validateBoxes([good({ address })], { lookup })).ok, address).toBe(true);
  });

  it('refuses root and user names that are not normal accounts', async () => {
    expect(await refusal([good({ user: 'root' })])).toMatch(/can't use root/);
    for (const user of ['', 'Sam', '-sam', 'sa m', 'sam;x', '1sam', 'a'.repeat(33), undefined]) expect(await refusal([good({ user })]), String(user)).toMatch(/normal account name/);
  });

  it('refuses an SSH port that is not a whole number in range', async () => {
    for (const sshPort of [0, 65536, 22.5, '22', -1]) expect(await refusal([good({ sshPort })]), String(sshPort)).toMatch(/SSH port/);
    expect((await validateBoxes([good({ sshPort: 1 })], { lookup })).ok).toBe(true);
    expect((await validateBoxes([good({ sshPort: 65535 })], { lookup })).ok).toBe(true);
  });

  it('refuses no project folders, relative ones, "..", control characters and / itself', async () => {
    expect(await refusal([good({ projectRoots: [] })])).toMatch(/at least one project folder/);
    expect(await refusal([good({ projectRoots: undefined })])).toMatch(/at least one project folder/);
    expect(await refusal([good({ projectRoots: [''] })])).toMatch(/empty/);
    expect(await refusal([good({ projectRoots: ['projects'] })])).toMatch(/full path starting with \//);
    expect(await refusal([good({ projectRoots: ['/home/owner/../root'] })])).toMatch(/can't contain "\.\."/);
    expect(await refusal([good({ projectRoots: ['/srv/a\nb'] })])).toMatch(/control character/);
    expect(await refusal([good({ projectRoots: ['/'] })])).toMatch(/can't be \/ itself/);
    expect(await refusal([good({ projectRoots: ['//'] })])).toMatch(/can't be \/ itself/);
    expect(await refusal([good({ projectRoots: [5] })])).toMatch(/empty/);
  });

  it('refuses a Has snap that is not yes or no', async () => {
    expect(await refusal([good({ hasSnap: 'yes' })])).toMatch(/Has snap/);
  });

  it.skipIf(IN_CLEAN_SOURCE)('refuses the off-limits server by its address, by its name, and by a name that resolves to its address', async () => {
    expect(await refusal([good({ address: OFF_ADDRESS })])).toBe(offLimitsMessage());
    expect(await refusal([good({ address: OFF_NAME })])).toBe(offLimitsMessage());
    expect(await refusal([good({ address: 'innocent-alias' })], lookupWith({ 'innocent-alias': ['192.168.200.106', OFF_ADDRESS] }))).toBe(offLimitsMessage());
    // The same box is refused wherever it sits in the list.
    expect(await refusal([good(), good({ id: 'b2', address: OFF_ADDRESS })])).toBe(offLimitsMessage());
  });

  it.skipIf(IN_CLEAN_SOURCE)('refuses the off-limits server written as an IPv6 address (mapped, hex-mapped, compatible, NAT64), also by lookup', async () => {
    const [a, b, c, d] = OFF_ADDRESS.split('.').map(Number) as [number, number, number, number];
    const hex = `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
    const forms = [`::ffff:${OFF_ADDRESS}`, `::FFFF:${hex.toUpperCase()}`, `::ffff:${hex}`, `0:0:0:0:0:ffff:${OFF_ADDRESS}`, `::${OFF_ADDRESS}`, `64:ff9b::${OFF_ADDRESS}`, `64:ff9b::${hex}`];
    for (const address of forms) {
      expect(await refusal([good({ address })]), address).toBe(offLimitsMessage());
      expect(await refusal([good({ address: 'alias6' })], lookupWith({ alias6: [address] })), `alias6 -> ${address}`).toBe(offLimitsMessage());
    }
    // An ordinary LAN address written the same ways is still taken.
    for (const address of ['::ffff:192.168.200.102', '::ffff:c0a8:432']) expect((await validateBoxes([good({ address })], { lookup })).ok, address).toBe(true);
  });

  it.skipIf(IN_CLEAN_SOURCE)('refuses a name, box id or user that names the off-limits server', async () => {
    expect(await refusal([good({ label: `My ${OFF_NAME}` })])).toBe(offLimitsMessage());
    expect(await refusal([good({ id: OFF_NAME.slice(0, 16) })])).toBe(offLimitsMessage());
    expect(await refusal([good({ user: OFF_NAME })])).toBe(offLimitsMessage());
  });

  it('does not look a name up before the entry\'s own checks pass', async () => {
    let asked = 0;
    expect(await refusal([good({ address: 'lamp2', user: 'root' })], async () => { asked++; return []; })).toMatch(/root/);
    expect(asked).toBe(0);
  });
});

describe('savedBoxes', () => {
  it('keeps every field of a validated box and drops only the dead reportPort', async () => {
    const r = await validateBoxes([good({ sshPort: 2222, hasSnap: true, projectRoots: ['/srv/a', '/srv/b'] })], { lookup });
    expect(r.ok).toBe(true);
    const box = r.ok ? r.boxes[0]! : null!;
    expect(savedBoxes([box])).toEqual([box]);
    expect(Object.keys(savedBoxes([box])[0]!).sort()).toEqual(Object.keys(box).sort());
    // A field Box gains later survives a load; the report port of a list saved before the one-way revision does not.
    const later = { ...box, someLaterField: 'kept' };
    expect(savedBoxes([{ ...later, reportPort: 7690 }])).toEqual([later]);
    expect(savedBoxes([{ ...box, reportPort: 7690 }])[0]).not.toHaveProperty('reportPort');
    // Something that isn't a list, and entries that aren't boxes, load as nothing.
    expect(savedBoxes({ id: 'x' })).toEqual([]);
    expect(savedBoxes([null, 'x', ['a'], box])).toEqual([box]);
  });
});

describe('the box routes', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let boxesDir: string;
  const answers: Record<string, string[]> = {};
  const call = (method: 'GET' | 'PUT', url: string, payload?: unknown, o: { login?: boolean; csrf?: boolean } = {}) =>
    app.inject({ method, url, payload: payload as object, headers: o.login === false ? {} : { cookie: t.cookie, ...(o.csrf === false ? {} : { 'x-csrf-token': t.csrf }) } });
  /** A report token the build before the one-way revision left in DATA_DIR/boxes/<id>/hook-token, and Prepare box's file. */
  const oldToken = (id: string) => path.join(boxesDir, id, 'hook-token');
  const prepared = (id: string) => path.join(boxesDir, id, 'prepared.json');
  const leave = (file: string, text = 'x\n') => { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.writeFileSync(file, text, { mode: 0o600 }); };

  beforeAll(async () => {
    boxesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwboxes-'));
    t = makeCtx();
    // A known-hosts file that isn't there: the status route never reads CodeWorks' real one in a test.
    app = await buildApp(t.ctx, [boxRoutesFor({ lookup: lookupWith(answers), boxesDir, knownHosts: path.join(boxesDir, '..', `${path.basename(boxesDir)}-known_hosts`) }), projectRoutes]);
  });
  afterAll(async () => {
    await app.close(); await t.cleanup();
    fs.rmSync(boxesDir, { recursive: true, force: true });
  });

  it('need a login, and a CSRF token to change the list', async () => {
    expect((await call('GET', '/api/boxes', undefined, { login: false })).statusCode).toBe(401);
    expect((await call('PUT', '/api/boxes', { boxes: [good()] }, { login: false })).statusCode).toBe(401);
    expect((await call('PUT', '/api/boxes', { boxes: [good()] }, { csrf: false })).statusCode).toBe(403);
    expect(t.ctx.settings.get().boxes).toEqual([]);
  });

  it('start with no boxes', async () => {
    expect((await call('GET', '/api/boxes')).json()).toEqual({ boxes: [] });
  });

  it('PUT saves the cleaned list and GET gives it back as saved: no report port, no token', async () => {
    const r = await call('PUT', '/api/boxes', { boxes: [good({ label: ' Lamp two ', reportPort: 7600 }), good({ id: 'lamp3', label: 'Lamp three', address: 'lamp3' })] });
    expect(r.statusCode).toBe(200);
    expect(r.json().boxes.map((b: { id: string; label: string }) => [b.id, b.label])).toEqual([['lamp2', 'Lamp two'], ['lamp3', 'Lamp three']]);
    const got = await call('GET', '/api/boxes');
    expect(got.json().boxes[0]).toEqual({ id: 'lamp2', label: 'Lamp two', address: '192.168.200.102', user: 'owner', sshPort: 22, projectRoots: ['/home/owner/projects'], hasSnap: false });
    expect(got.body).not.toMatch(/reportPort|hasToken/);
    expect(t.ctx.settings.get().boxes.map((b) => b.id)).toEqual(['lamp2', 'lamp3']);
    // Saving makes no token or any other file for a box.
    expect(fs.readdirSync(boxesDir)).toEqual([]);
  });

  it('a box taken off the list is forgotten entirely: its folder goes, prepared.json and an earlier build\'s token with it', async () => {
    leave(oldToken('lamp2'));
    leave(prepared('lamp2'), JSON.stringify({ target: 'owner@192.168.200.102:22', at: 1, steps: [] }));
    leave(oldToken('lamp3'));
    leave(prepared('lamp3'), JSON.stringify({ target: 'owner@192.168.200.104:22', at: 1, steps: [] }));
    const r = await call('PUT', '/api/boxes', { boxes: [good({ label: 'Renamed' })] });
    expect(r.statusCode).toBe(200);
    expect(r.json().boxes.map((b: { label: string }) => b.label)).toEqual(['Renamed']);
    expect(fs.existsSync(path.join(boxesDir, 'lamp3'))).toBe(false);
    // A box still on the list is left as it is.
    expect(fs.existsSync(oldToken('lamp2'))).toBe(true);
    expect(fs.existsSync(prepared('lamp2'))).toBe(true);
    // A new box given the removed one's id later is not taken as prepared.
    expect((await call('PUT', '/api/boxes', { boxes: [good({ label: 'Renamed' }), good({ id: 'lamp3', label: 'New lamp three', address: '192.168.200.104' })] })).statusCode).toBe(200);
    const st = (await call('GET', '/api/boxes/status')).json().boxes as { id: string; prepared: boolean }[];
    expect(st.find((b) => b.id === 'lamp3')?.prepared).toBe(false);
    expect(st.find((b) => b.id === 'lamp2')?.prepared).toBe(true);
    expect((await call('PUT', '/api/boxes', { boxes: [good({ label: 'Renamed' })] })).statusCode).toBe(200);
  });

  it('a list saved before the one-way revision (each box with its reportPort) loads fine, without it', async () => {
    const saved = t.ctx.kv.get<Record<string, unknown>>('settings', {});
    const old = [{ id: 'lamp2', label: 'Renamed', address: '192.168.200.102', user: 'owner', sshPort: 22, reportPort: 7690, projectRoots: ['/home/owner/projects'], hasSnap: false }];
    t.ctx.kv.set('settings', { ...saved, boxes: old });
    expect(t.ctx.settings.get().boxes).toEqual([{ id: 'lamp2', label: 'Renamed', address: '192.168.200.102', user: 'owner', sshPort: 22, projectRoots: ['/home/owner/projects'], hasSnap: false }]);
    const got = await call('GET', '/api/boxes');
    expect(got.statusCode).toBe(200);
    expect(got.body).not.toContain('reportPort');
    // Saved again, it is stored without it.
    expect((await call('PUT', '/api/boxes', { boxes: got.json().boxes })).statusCode).toBe(200);
    expect(JSON.stringify(t.ctx.kv.get('settings', {}))).not.toContain('reportPort');
  });

  it('a refused list saves nothing, with the reason in plain words', async () => {
    const r = await call('PUT', '/api/boxes', { boxes: [good({ label: 'Renamed' }), good({ id: 'lamp3', label: 'X', user: 'root' })] });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toMatch(/can't use root/);
    expect(t.ctx.settings.get().boxes.map((b) => b.id)).toEqual(['lamp2']);
    expect((await call('PUT', '/api/boxes', {})).json().error).toMatch(/must be a list/);
  });

  it.skipIf(IN_CLEAN_SOURCE)('refuses the off-limits server, also when a name only resolves to it, and saves nothing', async () => {
    answers['sneaky'] = [OFF_ADDRESS];
    for (const address of [OFF_ADDRESS, 'sneaky', `::ffff:${OFF_ADDRESS}`]) {
      const r = await call('PUT', '/api/boxes', { boxes: [good({ label: 'Renamed' }), good({ id: 'lamp3', label: 'X', address })] });
      expect(r.statusCode, address).toBe(400);
      expect(r.json().error).toBe(offLimitsMessage());
    }
    expect(t.ctx.settings.get().boxes.map((b) => b.id)).toEqual(['lamp2']);
  });

  it('PUT /api/settings can\'t change the box list (it would skip the checks)', async () => {
    const r = await app.inject({ method: 'PUT', url: '/api/settings', payload: { boxes: [good({ id: 'lamp3', address: OFF_ADDRESS })] }, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toMatch(/Other boxes/);
    expect(t.ctx.settings.get().boxes.map((b) => b.id)).toEqual(['lamp2']);
  });

  it('an empty list removes every box, and each box\'s folder with it', async () => {
    const r = await call('PUT', '/api/boxes', { boxes: [] });
    expect(r.json()).toEqual({ boxes: [] });
    expect(fs.readdirSync(boxesDir)).toEqual([]);
  });
});
