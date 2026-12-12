import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { closeControlClients, ControlClient } from '../src/services/termBridge.js';

// At shutdown CodeWorks closes its own terminal connections (index.ts, termBridge.ts closeControlClients), so none is left
// running to hold tmux up (services/tmuxHeal.ts). No real tmux runs here: PATH holds only a fake `tmux`, so CodeWorks'
// own tmux can't be reached even by mistake. One fake leaves when its input ends (as a control client does on
// detach-client and end of input); the other ignores it and must be killed.

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwclose-'));
const oldPath = process.env.PATH;
afterAll(() => { process.env.PATH = oldPath; fs.rmSync(dir, { recursive: true, force: true }); });

const fake = (name: string, body: string) => {
  const d = path.join(dir, name);
  fs.mkdirSync(d);
  fs.writeFileSync(path.join(d, 'tmux'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return d;
};
const alive = (pid: number) => { try { process.kill(pid, 0); return !fs.readFileSync(`/proc/${pid}/stat`, 'utf8').includes(') Z '); } catch { return false; } };
const ev = { data: () => undefined, size: () => undefined, exit: () => undefined };
const pidOf = (c: ControlClient) => (c as unknown as { proc: { pid: number } }).proc.pid;

describe('closeControlClients', () => {
  it('detaches every client this process started; one still running after the wait is killed', async () => {
    process.env.PATH = fake('polite', 'exec /bin/cat >/dev/null');
    const polite = new ControlClient('cwclose-a', ev);
    process.env.PATH = fake('stubborn', 'exec /bin/sleep 30');
    const stubborn = new ControlClient('cwclose-b', ev);
    process.env.PATH = oldPath;
    await new Promise((r) => setTimeout(r, 200));
    const [a, b] = [pidOf(polite), pidOf(stubborn)];
    expect(alive(a) && alive(b)).toBe(true);
    const t0 = Date.now();
    expect(await closeControlClients(600)).toBe(1); // the stubborn one was still running: killed
    expect(Date.now() - t0).toBeLessThan(2000);
    await new Promise((r) => setTimeout(r, 200));
    expect(alive(a)).toBe(false);
    expect(alive(b)).toBe(false);
    expect(await closeControlClients(100)).toBe(0); // nothing left
  });
});
