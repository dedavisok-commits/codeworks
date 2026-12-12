import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { boxRoutesFor } from '../src/routes/boxes.js';
import type { Box } from '../src/services/remote/boxes.js';
import { Connections } from '../src/services/remote/connections.js';
import { claudeFoundDetail, clearStaleSockets, isPrepared, preparedClaudeVersion, preparedFile, startBoxes, targetOf } from '../src/services/remote/manager.js';
import { checkSshArgv, ctlBaseName, NO_FORWARDING, type SshBox, type SshTarget } from '../src/services/remote/ssh.js';
import { makeCtx, type TestCtx } from './testctx.js';

// Keeping the boxes' connections in step with Settings (build contracts) and the status route.
// Nothing here reaches a machine: ssh is a stand-in script that only records its arguments, the boxes are fakes, and the
// control sockets are Unix sockets this test listens on itself.

const LAMP2: SshTarget = { id: 'lamp2', address: '192.168.200.102', user: 'owner', sshPort: 2222 };
const LAMP3: SshTarget = { id: 'lamp3', address: '192.168.200.104', user: 'owner', sshPort: 22 };

let dir: string;
let sshBin: string;
const servers: net.Server[] = [];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwmgr-'));
  fs.mkdirSync(path.join(dir, 'calls'));
  fs.mkdirSync(path.join(dir, 'state', 'ssh'), { recursive: true });
  sshBin = path.join(dir, 'ssh');
  fs.writeFileSync(sshBin, `#!/bin/bash\nprintf '%s\\0' "$@" > "${dir}/calls/$(date +%s%N)-$$"\nexit 0\n`, { mode: 0o755 });
});
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A real Unix socket at <state>/ssh/<name>, as a held connection's control socket would be. */
async function socketAt(name: string): Promise<string> {
  const file = path.join(dir, 'state', 'ssh', name);
  const s = net.createServer();
  servers.push(s);
  await new Promise<void>((r) => s.listen(file, r));
  return file;
}
const sshCalls = () => fs.readdirSync(path.join(dir, 'calls')).sort().map((f) => fs.readFileSync(path.join(dir, 'calls', f), 'utf8').split('\0').slice(0, -1));
const inSsh = () => fs.readdirSync(path.join(dir, 'state', 'ssh')).sort();

describe('clearStaleSockets', () => {
  it('ends and removes every control socket that is not a listed box\'s current one, and touches nothing else', async () => {
    const current = `${ctlBaseName(LAMP2)}.ctl`;
    await socketAt(current);
    const oldTarget = await socketAt('lamp2-abcdef.ctl'); // lamp2 before its address or ports changed
    const removedBox = await socketAt('lamp9-123456.ctl'); // a box no longer on the list
    fs.writeFileSync(path.join(dir, 'state', 'ssh', 'lamp2-fedcba.ctl'), 'not a socket');
    fs.writeFileSync(path.join(dir, 'state', 'ssh', `${ctlBaseName(LAMP2)}.log`), 'log');
    await socketAt('Other.ctl');

    const removed = await clearStaleSockets([LAMP2], { stateDir: path.join(dir, 'state'), sshBin });
    expect(removed).toEqual(['lamp2-abcdef.ctl', 'lamp9-123456.ctl']);
    expect(inSsh()).toEqual(['Other.ctl', `${ctlBaseName(LAMP2)}.ctl`, `${ctlBaseName(LAMP2)}.log`, 'lamp2-fedcba.ctl'].sort());
    const calls = sshCalls();
    expect(calls).toEqual([
      [...NO_FORWARDING, '-S', oldTarget, '-o', 'ProxyCommand=false', '-O', 'exit', '--', 'stale-control-socket'],
      [...NO_FORWARDING, '-S', removedBox, '-o', 'ProxyCommand=false', '-O', 'exit', '--', 'stale-control-socket'],
    ]);
  });

  it('with no boxes listed, every control socket is ended; with no ssh folder, nothing happens', async () => {
    await socketAt(`${ctlBaseName(LAMP2)}.ctl`);
    expect(await clearStaleSockets([], { stateDir: path.join(dir, 'state'), sshBin })).toEqual([`${ctlBaseName(LAMP2)}.ctl`]);
    expect(await clearStaleSockets([], { stateDir: path.join(dir, 'nowhere'), sshBin })).toEqual([]);
    expect(sshCalls().length).toBe(1);
  });
});

/** A fake SshBox: counts connects and ends, and reports a status the test sets. */
function fakeBox(box: SshTarget) {
  return {
    box,
    connects: 0,
    ended: 0,
    st: { connected: false, lastError: null as string | null, since: null as number | null },
    async ensureConnected() { this.connects++; },
    async disconnect() { this.ended++; },
    status() { return { ...this.st }; },
  };
}

describe('startBoxes', () => {
  let boxesDir: string;
  let made: Map<string, ReturnType<typeof fakeBox>>;
  let conns: Connections;
  beforeEach(() => {
    boxesDir = path.join(dir, 'boxes');
    made = new Map();
    conns = new Connections((b) => { const f = fakeBox(b); made.set(b.id, f); return f as unknown as SshBox; });
  });

  it('with no boxes nothing is started, connected or listened on', async () => {
    const startLogCopy = vi.fn(() => () => undefined);
    const m = startBoxes({ connections: conns, boxes: () => [], startLogCopy, stateDir: path.join(dir, 'state'), boxesDir, sshBin, retryMs: 10 });
    await m.sync();
    await new Promise((r) => setTimeout(r, 40));
    expect(startLogCopy).not.toHaveBeenCalled();
    expect(conns.ids()).toEqual([]);
    expect(sshCalls()).toEqual([]);
    await m.close();
  });

  it('starts the log copy once the list has a box, connects only prepared boxes, and retries them on its timer', async () => {
    let list: SshTarget[] = [LAMP2, LAMP3];
    fs.mkdirSync(path.join(boxesDir, 'lamp2'), { recursive: true });
    fs.writeFileSync(preparedFile('lamp2', boxesDir), JSON.stringify({ target: targetOf(LAMP2), at: 1, steps: [] }));
    // lamp3 was prepared at another address: edited since, so it isn't connected by itself.
    fs.mkdirSync(path.join(boxesDir, 'lamp3'), { recursive: true });
    fs.writeFileSync(preparedFile('lamp3', boxesDir), JSON.stringify({ target: targetOf({ ...LAMP3, address: '192.168.200.107' }), at: 1, steps: [] }));
    const stopLogCopy = vi.fn();
    const startLogCopy = vi.fn(() => stopLogCopy);
    const m = startBoxes({ connections: conns, boxes: () => list, startLogCopy, stateDir: path.join(dir, 'state'), boxesDir, sshBin, retryMs: 20 });
    await m.sync();
    expect(startLogCopy).toHaveBeenCalledTimes(1);
    expect(conns.ids()).toEqual(['lamp2', 'lamp3']);
    expect(made.get('lamp2')!.connects).toBe(1);
    expect(made.get('lamp3')!.connects).toBe(0);
    await vi.waitFor(() => expect(made.get('lamp2')!.connects).toBeGreaterThan(2), { timeout: 2000, interval: 10 });
    expect(made.get('lamp3')!.connects).toBe(0);

    // Saved again without lamp3: its connection is ended; the log copy is not started a second time.
    list = [LAMP2];
    await m.sync();
    expect(made.get('lamp3')!.ended).toBe(1);
    expect(conns.ids()).toEqual(['lamp2']);
    expect(startLogCopy).toHaveBeenCalledTimes(1);
    expect(stopLogCopy).not.toHaveBeenCalled();

    await m.close();
    expect(stopLogCopy).toHaveBeenCalledTimes(1);
    const seen = made.get('lamp2')!.connects;
    await new Promise((r) => setTimeout(r, 60));
    expect(made.get('lamp2')!.connects).toBe(seen); // the retry timer stopped
    expect(made.get('lamp2')!.ended).toBe(0); // the held connection stays up for the next CodeWorks
  });

  it('a sync clears stale control sockets, and a log copy that fails to start is noted, not thrown', async () => {
    await socketAt('lamp9-123456.ctl');
    await socketAt(`${ctlBaseName(LAMP2)}.ctl`);
    const health = { startedAt: 0, hookEvents: 0, lastHookAt: 0, wsClients: 0, termClients: 0, lastError: null as { message: string; at: number } | null };
    const m = startBoxes({ connections: conns, boxes: () => [LAMP2], health, startLogCopy: () => { throw new Error('no room'); }, stateDir: path.join(dir, 'state'), boxesDir, sshBin, retryMs: 60_000 });
    await m.sync();
    expect(inSsh()).toEqual([`${ctlBaseName(LAMP2)}.ctl`]);
    expect(health.lastError?.message).toMatch(/log copy couldn't start: no room/);
    await m.close();
  });

  it('ends a master left by the build that still had a report forward (its socket name held the report port)', async () => {
    // That build named the socket from user@address:sshPort:reportPort; the name now comes from user@address:sshPort.
    const { createHash } = await import('node:crypto');
    const oldName = `lamp2-${createHash('sha256').update('owner@192.168.200.102:2222:7690').digest('hex').slice(0, 6)}.ctl`;
    expect(oldName).not.toBe(`${ctlBaseName(LAMP2)}.ctl`);
    const old = await socketAt(oldName);
    expect(await clearStaleSockets([LAMP2], { stateDir: path.join(dir, 'state'), sshBin })).toEqual([oldName]);
    const [argv] = sshCalls();
    expect(argv).toEqual([...NO_FORWARDING, '-S', old, '-o', 'ProxyCommand=false', '-O', 'exit', '--', 'stale-control-socket']);
    expect(() => checkSshArgv(argv!)).not.toThrow();
  });

  it('preparedClaudeVersion reads what Prepare box found, only while the box is prepared as it is now', () => {
    const write = (target: string, steps: unknown[]) => fs.writeFileSync(preparedFile('lamp6', boxesDir), JSON.stringify({ target, at: 1, steps }));
    const box = { ...LAMP3, id: 'lamp6' };
    fs.mkdirSync(path.dirname(preparedFile('lamp6', boxesDir)), { recursive: true });
    expect(preparedClaudeVersion(box, boxesDir)).toBeUndefined(); // no file
    write(targetOf(box), [{ id: 'claude', title: 'Claude Code', state: 'passed', detail: claudeFoundDetail('/usr/bin/claude', '2.1.200 (Claude Code)') }]);
    expect(preparedClaudeVersion(box, boxesDir)).toBe('2.1.200 (Claude Code)');
    write(targetOf({ ...box, address: '192.168.200.107' }), [{ id: 'claude', state: 'passed', detail: claudeFoundDetail('/usr/bin/claude', '2.1.200 (Claude Code)') }]);
    expect(preparedClaudeVersion(box, boxesDir)).toBeUndefined(); // prepared at another address
    write(targetOf(box), [{ id: 'claude', state: 'passed', detail: claudeFoundDetail('/usr/bin/claude', undefined) }]);
    expect(preparedClaudeVersion(box, boxesDir)).toBeUndefined(); // found, but no version given
    write(targetOf(box), [{ id: 'claude', state: 'failed', detail: 'not found' }, 'junk', null]);
    expect(preparedClaudeVersion(box, boxesDir)).toBeUndefined();
  });

  it('isPrepared is false for a box without the file, and a bad id is refused', () => {
    expect(isPrepared({ ...LAMP3, id: 'lamp5' }, boxesDir)).toBe(false);
    expect(() => preparedFile('../x', boxesDir)).toThrow(/Bad box id/);
  });
});

describe('GET /api/boxes/status and the sync after PUT /api/boxes', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let tmp: string;
  let fingerprint: string;
  const box = (o: Partial<Box>): Box => ({ id: 'lamp2', label: 'Lamp two', address: '192.168.200.102', user: 'owner', sshPort: 2222, projectRoots: ['/home/owner/projects'], hasSnap: false, ...o });
  const call = (method: 'GET' | 'PUT', url: string, payload?: unknown, login = true) =>
    app.inject({ method, url, payload: payload as object, headers: login ? { cookie: t.cookie, 'x-csrf-token': t.csrf } : {} });

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cwstatus-'));
    // A host key made here (ssh-keygen runs locally, nothing connects): as if lamp2 had been reached once.
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'hostkey', '-f', path.join(tmp, 'hk')]);
    const pub = fs.readFileSync(path.join(tmp, 'hk.pub'), 'utf8').trim();
    fs.writeFileSync(path.join(tmp, 'known_hosts'), `[192.168.200.102]:2222 ${pub}\n`);
    const m = /^\d+\s+(\S+)\s.*\((\S+)\)$/.exec(execFileSync('ssh-keygen', ['-lf', path.join(tmp, 'hk.pub')], { encoding: 'utf8' }).trim())!;
    fingerprint = `${m[2]} ${m[1]}`;
    fs.mkdirSync(path.join(tmp, 'boxes', 'lamp2'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'boxes', 'lamp2', 'prepared.json'), JSON.stringify({ target: 'owner@192.168.200.102:2222', at: 5, steps: [] }));
    t = makeCtx();
    app = await buildApp(t.ctx, [boxRoutesFor({ lookup: async () => ['192.168.200.102'], knownHosts: path.join(tmp, 'known_hosts'), boxesDir: path.join(tmp, 'boxes') })]);
  });
  afterAll(async () => {
    await app.close(); await t.cleanup();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('needs a login', async () => {
    expect((await call('GET', '/api/boxes/status', undefined, false)).statusCode).toBe(401);
  });

  it('is empty with no boxes', async () => {
    expect((await call('GET', '/api/boxes/status')).json()).toEqual({ boxes: [] });
  });

  it('shows each listed box\'s connection, whether it was prepared, and the host key learned for it', async () => {
    t.ctx.settings.update({ boxes: [box({}), box({ id: 'lamp3', label: 'Lamp three', address: '192.168.200.104', sshPort: 22 })] });
    const statuses: Record<string, { connected: boolean; lastError: string | null; since: number | null }> = {
      lamp2: { connected: true, lastError: null, since: 1234 },
      lamp3: { connected: false, lastError: 'Connection refused', since: 99 },
    };
    t.ctx.boxes = { status: (id: string) => statuses[id] } as unknown as Connections;
    const r = await call('GET', '/api/boxes/status');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ boxes: [
      { id: 'lamp2', connected: true, lastError: null, since: 1234, prepared: true, hostKey: fingerprint, prepare: { running: false, prepared: true, kept: false, at: 5, steps: [] }, preparedTarget: null },
      { id: 'lamp3', connected: false, lastError: 'Connection refused', since: 99, prepared: false, hostKey: null, prepare: null, preparedTarget: null },
    ] });
    expect(fingerprint).toMatch(/^ED25519 SHA256:/);
  });

  it('a box the registry doesn\'t know yet shows as not connected', async () => {
    t.ctx.boxes = undefined;
    const r = await call('GET', '/api/boxes/status');
    expect(r.json().boxes[1]).toEqual({ id: 'lamp3', connected: false, lastError: null, since: null, prepared: false, hostKey: null, prepare: null, preparedTarget: null });
  });

  it('PUT /api/boxes starts a sync of the connections; a failed sync is noted in health', async () => {
    const sync = vi.fn(async () => undefined);
    t.ctx.syncBoxes = sync;
    const payload = { boxes: [{ id: 'lamp2', label: 'Lamp two', address: '192.168.200.102', user: 'owner', projectRoots: ['/home/owner/projects'] }] };
    expect((await call('PUT', '/api/boxes', payload)).statusCode).toBe(200);
    expect(sync).toHaveBeenCalledTimes(1);
    t.ctx.syncBoxes = async () => { throw new Error('ssh broke'); };
    expect((await call('PUT', '/api/boxes', payload)).statusCode).toBe(200);
    await vi.waitFor(() => expect(t.ctx.health.lastError?.message).toBe('Other boxes: ssh broke'));
    // A refused list syncs nothing.
    t.ctx.syncBoxes = sync;
    expect((await call('PUT', '/api/boxes', { boxes: [{ ...payload.boxes[0], user: 'root' }] })).statusCode).toBe(400);
    expect(sync).toHaveBeenCalledTimes(1);
  });
});
