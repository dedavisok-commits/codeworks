import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { buildApp } from '../src/app.js';
import { attachWebSockets } from '../src/ws.js';
import { TermSizes, type Cells, type Viewer } from '../src/services/termBridge.js';
import { makeCtx, type TestCtx } from './testctx.js';

// Who sets a tmux session's size when several CodeWorks terminals show it. One terminal is in charge; only real use (a key, a click or tap, the window coming to the
// front, Fit here) takes charge, and a terminal that opens while another is in charge doesn't take it.
// Nothing here runs tmux: resize-window goes to a stand-in, and the sockets' tmux clients are stand-ins too.

/** A stand-in for each socket's tmux control-mode client (services/termBridge.ts ControlClient). */
const fake = vi.hoisted(() => {
  const log: string[] = [];
  class FakeClient {
    static all: FakeClient[] = [];
    inputs: string[] = [];
    closed = false;
    constructor(public id: string, public ev: { data(t: string): void; size(c: number, r: number): void; exit(r: string): void }) { FakeClient.all.push(this); }
    async start(cols: number, rows: number) { log.push(`start ${this.id} ${cols}x${rows}`); }
    input(d: string) { this.inputs.push(d); }
    close() { this.closed = true; }
  }
  return { log, FakeClient };
});
vi.mock('../src/services/termBridge.js', async (orig) => ({ ...(await orig<typeof import('../src/services/termBridge.js')>()), ControlClient: fake.FakeClient }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => unknown, what: string, ms = 3000) {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error(`${what}: not within ${ms} ms`); await sleep(5); }
}

/** A TermSizes whose resize-window calls are recorded (and can be held, to see the order). */
function sizes() {
  const calls: string[] = [];
  const held: Array<() => void> = [];
  let hold = false;
  let fail = 0;
  const t = new TermSizes(async (s, cols, rows) => {
    calls.push(`${s} ${cols}x${rows}`);
    if (hold) await new Promise<void>((r) => held.push(r));
    if (fail > 0) { fail--; throw new Error('no such session'); }
  });
  return {
    t, calls,
    hold: () => { hold = true; },
    release: async () => { hold = false; for (const r of held.splice(0)) r(); await sleep(0); },
    failNext: () => { fail++; },
  };
}
/** A terminal as TermSizes sees it; `told` keeps what it was told about the charge. */
const viewer = (name: string, told: string[]): Viewer => ({ charge: (mine) => { told.push(`${name} ${mine ? 'in charge' : 'not in charge'}`); } });
const c = (cols: number, rows: number): Cells => ({ cols, rows });

describe('TermSizes: one terminal per session is in charge of its size', () => {
  it('the first terminal takes charge and sizes the session; one that opens while it is in charge does not', async () => {
    const s = sizes();
    const told: string[] = [];
    const pc = viewer('pc', told), tablet = viewer('tablet', told);
    await s.t.join('cw-a-1', pc, { size: c(225, 60), tab: 'pc' });
    expect(told).toEqual(['pc in charge']);
    expect(s.calls).toEqual(['cw-a-1 225x60']);
    await s.t.join('cw-a-1', tablet, { size: c(49, 30), tab: 'tablet' });
    expect(told).toEqual(['pc in charge', 'tablet not in charge']);
    expect(s.calls).toEqual(['cw-a-1 225x60']); // the tablet opening (or reloading) changes nothing
  });

  it('join resolves only once tmux has the new size (the terminal seeds after that)', async () => {
    const s = sizes();
    s.hold();
    let done = false;
    const p = s.t.join('cw-a-1', viewer('pc', []), { size: c(100, 30) }).then(() => { done = true; });
    await sleep(5);
    expect(done).toBe(false);
    await s.release();
    await p;
    expect(done).toBe(true);
  });

  it('a refit (a rotation, a layout change, another text size) sizes the session only from the terminal in charge', async () => {
    const s = sizes();
    const pc = viewer('pc', []), tablet = viewer('tablet', []);
    await s.t.join('cw-a-1', pc, { size: c(225, 60), tab: 'pc' });
    await s.t.join('cw-a-1', tablet, { size: c(49, 30), tab: 'tablet' });
    s.t.fit('cw-a-1', tablet, c(80, 20)); // the tablet rotated
    await sleep(0);
    expect(s.calls).toEqual(['cw-a-1 225x60']);
    s.t.fit('cw-a-1', pc, c(200, 60)); // the PC's Terminal window got narrower
    await sleep(0);
    s.t.fit('cw-a-1', pc, c(200, 60)); // the same size again: not asked twice
    await sleep(0);
    expect(s.calls).toEqual(['cw-a-1 225x60', 'cw-a-1 200x60']);
  });

  it('real use takes charge: the one in charge is told, and the session takes the new size', async () => {
    const s = sizes();
    const told: string[] = [];
    const pc = viewer('pc', told), tablet = viewer('tablet', told);
    await s.t.join('cw-a-1', pc, { size: c(225, 60), tab: 'pc' });
    await s.t.join('cw-a-1', tablet, { size: c(49, 30), tab: 'tablet' });
    s.t.claim('cw-a-1', tablet, c(49, 30));
    await sleep(0);
    expect(told).toEqual(['pc in charge', 'tablet not in charge', 'pc not in charge', 'tablet in charge']);
    expect(s.calls).toEqual(['cw-a-1 225x60', 'cw-a-1 49x30']);
    s.t.fit('cw-a-1', pc, c(230, 60)); // the PC is no longer in charge: its refits change nothing
    s.t.fit('cw-a-1', tablet, c(80, 20)); // the tablet is: it rotates, the session follows
    await sleep(0);
    expect(s.calls).toEqual(['cw-a-1 225x60', 'cw-a-1 49x30', 'cw-a-1 80x20']);
    s.t.claim('cw-a-1', pc, c(225, 60)); // and back
    await sleep(0);
    expect(told.slice(-2)).toEqual(['tablet not in charge', 'pc in charge']);
    expect(s.calls.at(-1)).toBe('cw-a-1 225x60');
  });

  it('when the one in charge leaves, nobody takes over by itself; the next terminal to open or be used does', async () => {
    const s = sizes();
    const told: string[] = [];
    const pc = viewer('pc', told), tablet = viewer('tablet', told), office = viewer('office', told);
    await s.t.join('cw-a-1', pc, { size: c(225, 60), tab: 'pc' });
    await s.t.join('cw-a-1', tablet, { size: c(49, 30), tab: 'tablet' });
    s.t.leave('cw-a-1', pc);
    s.t.fit('cw-a-1', tablet, c(80, 20));
    await sleep(0);
    expect(s.calls).toEqual(['cw-a-1 225x60']); // the session keeps the PC's size
    await s.t.join('cw-a-1', office, { size: c(150, 40), tab: 'office' }); // nobody is in charge: it takes charge
    expect(told.slice(-1)).toEqual(['office in charge']);
    expect(s.calls.at(-1)).toBe('cw-a-1 150x40');
    s.t.claim('cw-a-1', tablet, c(80, 20));
    await sleep(0);
    expect(told.slice(-2)).toEqual(['office not in charge', 'tablet in charge']);
    expect(s.calls.at(-1)).toBe('cw-a-1 80x20');
  });

  it('the same tab opening again takes its charge over at once (a reload or a remount whose old socket has not gone yet)', async () => {
    const s = sizes();
    const told: string[] = [];
    const old = viewer('old', told), tablet = viewer('tablet', told), fresh = viewer('fresh', told);
    await s.t.join('cw-a-1', old, { size: c(225, 60), tab: 'pc' });
    s.t.claim('cw-a-1', old, c(225, 60)); // in use
    await s.t.join('cw-a-1', tablet, { size: c(49, 30), tab: 'tablet' });
    await s.t.join('cw-a-1', fresh, { size: c(220, 60), tab: 'pc', lead: true }); // the PC's reloaded page
    expect(told).toEqual(['old in charge', 'tablet not in charge', 'old not in charge', 'fresh in charge']);
    expect(s.calls.at(-1)).toBe('cw-a-1 220x60');
    s.t.leave('cw-a-1', old); // the old socket goes now: the reloaded page keeps the charge
    s.t.fit('cw-a-1', fresh, c(210, 60));
    await sleep(0);
    expect(s.calls.at(-1)).toBe('cw-a-1 210x60');
  });

  it('a terminal coming back to a charge it had (lead) takes it from one that only opened first, never from one in use', async () => {
    // CodeWorks restarted: every terminal reconnects, in no particular order.
    const s = sizes();
    const told: string[] = [];
    const tablet = viewer('tablet', told), pc = viewer('pc', told);
    await s.t.join('cw-a-1', tablet, { size: c(49, 30), tab: 'tablet' });
    await s.t.join('cw-a-1', pc, { size: c(225, 60), tab: 'pc', lead: true });
    expect(told).toEqual(['tablet in charge', 'tablet not in charge', 'pc in charge']);
    expect(s.calls).toEqual(['cw-a-1 49x30', 'cw-a-1 225x60']);

    // The tablet's socket dropped while it was in charge, and the owner typed on the PC meanwhile: the tablet coming back
    // does not take the size from the PC.
    const s2 = sizes();
    const told2: string[] = [];
    const t1 = viewer('tablet', told2), p = viewer('pc', told2), t2 = viewer('tablet again', told2);
    await s2.t.join('cw-a-1', t1, { size: c(49, 30), tab: 'tablet' });
    await s2.t.join('cw-a-1', p, { size: c(225, 60), tab: 'pc' });
    s2.t.leave('cw-a-1', t1);
    s2.t.claim('cw-a-1', p, c(225, 60));
    await sleep(0);
    await s2.t.join('cw-a-1', t2, { size: c(49, 30), tab: 'tablet', lead: true });
    expect(told2.at(-1)).toBe('tablet again not in charge');
    expect(s2.calls).toEqual(['cw-a-1 49x30', 'cw-a-1 225x60']);
  });

  it('a terminal that was used while its socket was down (the tablet woke up and came to the front) takes charge as it opens', async () => {
    const s = sizes();
    const told: string[] = [];
    const pc = viewer('pc', told), tablet = viewer('tablet', told);
    await s.t.join('cw-a-1', pc, { size: c(225, 60), tab: 'pc' });
    s.t.claim('cw-a-1', pc, c(225, 60)); // firmly in use
    await s.t.join('cw-a-1', tablet, { size: c(49, 30), tab: 'tablet', claim: true });
    expect(told).toEqual(['pc in charge', 'pc not in charge', 'tablet in charge']);
    expect(s.calls).toEqual(['cw-a-1 225x60', 'cw-a-1 49x30']);
  });

  it('resizes run one at a time, in order, and only the newest waiting size runs next', async () => {
    const s = sizes();
    const pc = viewer('pc', []);
    s.hold();
    const joined = s.t.join('cw-a-1', pc, { size: c(100, 30) });
    await sleep(0); // tmux is busy with 100x30
    s.t.fit('cw-a-1', pc, c(101, 30)); // meanwhile the window is dragged wider
    s.t.fit('cw-a-1', pc, c(102, 30));
    const last = s.t.join('cw-a-1', viewer('tablet', []), { size: c(49, 30) }); // not in charge: resolves at once
    s.t.fit('cw-a-1', pc, c(103, 30));
    await last;
    await sleep(5);
    expect(s.calls).toEqual(['cw-a-1 100x30']);
    await s.release();
    await joined;
    await sleep(0);
    expect(s.calls).toEqual(['cw-a-1 100x30', 'cw-a-1 103x30']);
  });

  it('a failed resize does not stop the next one, and is not taken for done', async () => {
    const s = sizes();
    const pc = viewer('pc', []);
    s.failNext();
    await s.t.join('cw-a-1', pc, { size: c(100, 30) });
    s.t.fit('cw-a-1', pc, c(100, 30)); // the same size again: asked again, since the last try failed
    await sleep(0);
    expect(s.calls).toEqual(['cw-a-1 100x30', 'cw-a-1 100x30']);
  });

  it('sessions are separate, and a terminal that has left can no longer claim', async () => {
    const s = sizes();
    const told: string[] = [];
    const a = viewer('a', told), b = viewer('b', told);
    await s.t.join('cw-a-1', a, { size: c(100, 30) });
    await s.t.join('cw-b-1', b, { size: c(50, 20) });
    expect(told).toEqual(['a in charge', 'b in charge']);
    s.t.leave('cw-a-1', a);
    s.t.claim('cw-a-1', a, c(120, 30));
    s.t.fit('cw-a-1', a, c(120, 30));
    await sleep(0);
    expect(s.calls).toEqual(['cw-a-1 100x30', 'cw-b-1 50x20']);
    expect(told).toEqual(['a in charge', 'b in charge']);
  });
});

// ---- the terminal socket (/ws/term), with its tmux client and resize-window replaced by stand-ins ----

describe('/ws/term: the charge travels over the terminal socket', () => {
  let t: TestCtx;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let port = 0;
  const tmuxCalls: string[] = [];

  beforeAll(async () => {
    t = makeCtx([]);
    t.ctx.tmux.has = async () => true;
    t.ctx.tmux.tmux = async (args: string[]) => { tmuxCalls.push(args.join(' ')); fake.log.push(args.join(' ')); return ''; };
    app = await buildApp(t.ctx);
    attachWebSockets(app, t.ctx);
    await app.listen({ host: '127.0.0.1', port: 0 });
    port = (app.server.address() as AddressInfo).port;
  });
  afterAll(async () => { await app.close(); await t.cleanup(); });
  beforeEach(() => { tmuxCalls.length = 0; fake.log.length = 0; fake.FakeClient.all.length = 0; });

  /** A terminal socket as the browser opens it, collecting the control frames it is sent. */
  async function open(query: string) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/term?${query}`, { headers: { cookie: t.cookie, origin: `http://127.0.0.1:${port}` } });
    const frames: Array<Record<string, unknown>> = [];
    ws.on('message', (m) => { const s = String(m); if (s[0] === 'c') frames.push(JSON.parse(s.slice(1)) as Record<string, unknown>); });
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    const charge = () => frames.filter((f) => f.t === 'charge').map((f) => f.mine);
    return { ws, frames, charge };
  }

  it('the first terminal is told it is in charge and sizes the session before it seeds; the second is told it is not', async () => {
    const pc = await open('id=cw-demo-1&cols=225&rows=60&tab=pc-tab');
    await until(() => pc.charge().length === 1, 'the PC told');
    expect(pc.charge()).toEqual([true]);
    await until(() => fake.log.some((l) => l.startsWith('start')), 'the PC seeded');
    expect(fake.log).toEqual(['resize-window -t =cw-demo-1: -x 225 -y 60', 'start cw-demo-1 225x60']);

    const tablet = await open('id=cw-demo-1&cols=49&rows=30&tab=tablet-tab');
    await until(() => tablet.charge().length === 1, 'the tablet told');
    expect(tablet.charge()).toEqual([false]);
    await until(() => fake.FakeClient.all.length === 2 && fake.log.filter((l) => l.startsWith('start')).length === 2, 'the tablet seeded');
    expect(tmuxCalls).toEqual(['resize-window -t =cw-demo-1: -x 225 -y 60']); // opening the tablet's terminal sized nothing

    // The tablet rotates (a refit): nothing. Bad sizes: nothing.
    tablet.ws.send('1' + JSON.stringify({ cols: 80, rows: 20 }));
    tablet.ws.send('1' + JSON.stringify({ cols: 'wide', rows: 20, claim: true }));
    tablet.ws.send('1{not json');
    await sleep(50);
    expect(tmuxCalls).toEqual(['resize-window -t =cw-demo-1: -x 225 -y 60']);

    // The owner taps the tablet's terminal: it claims, the PC is told, the session takes the tablet's size.
    tablet.ws.send('1' + JSON.stringify({ cols: 80, rows: 20, claim: true }));
    await until(() => pc.charge().length === 2 && tablet.charge().length === 2, 'both told');
    expect(pc.charge()).toEqual([true, false]);
    expect(tablet.charge()).toEqual([false, true]);
    expect(tmuxCalls.at(-1)).toBe('resize-window -t =cw-demo-1: -x 80 -y 20');

    // The PC refits: nothing. The tablet refits: the session follows. Typing still reaches the session from both.
    pc.ws.send('1' + JSON.stringify({ cols: 230, rows: 60 }));
    tablet.ws.send('1' + JSON.stringify({ cols: 600, rows: 900 })); // capped at 500x200
    pc.ws.send('0ls\r');
    await until(() => tmuxCalls.length === 3, 'the tablet\'s refit');
    await sleep(30);
    expect(tmuxCalls).toEqual(['resize-window -t =cw-demo-1: -x 225 -y 60', 'resize-window -t =cw-demo-1: -x 80 -y 20', 'resize-window -t =cw-demo-1: -x 500 -y 200']);
    expect(fake.FakeClient.all[0].inputs).toEqual(['ls\r']);

    // The tablet's page reloads: the new socket from the same tab (lead) keeps the charge; its old one leaving changes nothing.
    const again = await open('id=cw-demo-1&cols=81&rows=20&tab=tablet-tab&lead=1');
    await until(() => again.charge().length === 1, 'the reloaded tablet told');
    expect(again.charge()).toEqual([true]);
    tablet.ws.close();
    await until(() => fake.FakeClient.all[1].closed, 'the old tablet socket gone');
    expect(pc.charge()).toEqual([true, false]);

    // The PC's socket comes back carrying a claim (its window came to the front while it was down): it takes charge.
    pc.ws.close();
    const pcAgain = await open('id=cw-demo-1&cols=225&rows=60&tab=pc-tab&claim=1');
    await until(() => pcAgain.charge().length === 1 && again.charge().length === 2, 'both told');
    expect(pcAgain.charge()).toEqual([true]);
    expect(again.charge()).toEqual([true, false]);
    await until(() => tmuxCalls.at(-1) === 'resize-window -t =cw-demo-1: -x 225 -y 60', 'the PC\'s size');
    pcAgain.ws.close();
    again.ws.close();
    await until(() => fake.FakeClient.all.every((x) => x.closed), 'all closed');
  });

  it('a tab id that is not a short plain token is ignored, so it can never take a charge over', async () => {
    const odd = encodeURIComponent('pc tab <1>');
    const a = await open(`id=cw-demo-2&cols=100&rows=30&tab=${odd}`);
    await until(() => a.charge().length === 1, 'a told');
    expect(a.charge()).toEqual([true]);
    const b = await open(`id=cw-demo-2&cols=50&rows=20&tab=${odd}`);
    await until(() => b.charge().length === 1, 'b told');
    expect(b.charge()).toEqual([false]);
    expect(tmuxCalls).toEqual(['resize-window -t =cw-demo-2: -x 100 -y 30']);
    a.ws.close();
    b.ws.close();
    await until(() => fake.FakeClient.all.every((x) => x.closed), 'all closed');
  });
});
