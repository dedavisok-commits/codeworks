import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';

// The terminal's tmux control-mode client (services/termBridge.ts ControlClient), against a stand-in for `tmux -C
// attach` that answers its commands the way tmux does. Nothing here runs tmux.

/** spawn() hands out FakeTmux processes (the mock is set up before termBridge is imported, below). */
const holder = vi.hoisted(() => ({ make: null as null | (() => unknown) }));
vi.mock('node:child_process', async (orig) => ({ ...(await orig<typeof import('node:child_process')>()), spawn: vi.fn(() => holder.make!()) }));

class FakeTmux extends EventEmitter {
  static last: FakeTmux | null = null;
  stdout = new PassThrough();
  stderr = new PassThrough();
  /** Every command line the client sent, in order. */
  written: string[] = [];
  /** The window's size as tmux reports it now ("W H"); the layout-change tests change it. */
  win = '120 40';
  private n = 0;
  stdin = new Writable({
    write: (chunk, _enc, cb) => { for (const line of String(chunk).split('\n').filter(Boolean)) this.answer(line); cb(); },
  });
  constructor() { super(); FakeTmux.last = this; }
  private answer(cmd: string) {
    this.written.push(cmd);
    const n = ++this.n;
    // display-message: pane %3, 120x40, cursor at 0,39, alternate screen on, cursor shown, running claude.
    const out = cmd.includes('#{window_width} #{window_height}') ? [this.win]
      : cmd.startsWith('display-message') ? ['%3 120 40 0 39 1 0 0 0 0 0 0 0 1 claude']
      : cmd.startsWith('capture-pane') ? ['line one', 'line two'] : [];
    this.stdout.write(`%begin 1700000000 ${n} 1\n${out.map((l) => `${l}\n`).join('')}%end 1700000000 ${n} 1\n`);
  }
  kill() { return true; }
}
holder.make = () => new FakeTmux();
const { ControlClient } = await import('../src/services/termBridge.js');

const events = () => ({ data: vi.fn(), size: vi.fn(), exit: vi.fn() });

describe('ControlClient', () => {
  it('opening a terminal never sizes the session by itself: it asks tmux where the pane is first, never refresh-client', async () => {
    const ev = events();
    const c = new ControlClient('cw-demo-1', ev);
    await c.start(49, 30); // the browser's size, used only if tmux's answer can't be read
    const tmux = FakeTmux.last!;
    expect(tmux.written[0]).toMatch(/^display-message -p -t =cw-demo-1: /);
    expect(tmux.written.filter((w) => /refresh-client|resize-window/.test(w))).toEqual([]);
    expect(ev.size).toHaveBeenCalledWith(120, 40); // tmux's size, not the browser's
    expect(ev.data.mock.calls[0][0]).toContain('line one\r\nline two');
    c.close();
  });

  it('reports the session\'s new size when its layout changes (another terminal took charge)', async () => {
    const ev = events();
    const c = new ControlClient('cw-demo-1', ev);
    await c.start(100, 30);
    FakeTmux.last!.win = '80 20';
    FakeTmux.last!.stdout.write('%layout-change @1 b25d,80x20,0,0,3 b25d,80x20,0,0,3 *\n');
    await new Promise((r) => setTimeout(r, 10));
    expect(ev.size).toHaveBeenLastCalledWith(80, 20);
    c.close();
  });

  it('the size it reports last is the window\'s size now, never an older one a notice still carries', async () => {
    // Seen live: the window went 146x39 -> 140x37, and a notice for the older size arrived after the newer one, so the
    // terminal in charge drew 146x39 scaled down while tmux was 140x37. Each notice is now answered by asking tmux.
    const ev = events();
    const c = new ControlClient('cw-demo-1', ev);
    await c.start(146, 39);
    const tmux = FakeTmux.last!;
    tmux.win = '140 37';
    tmux.stdout.write('%layout-change @1 b25d,140x37,0,0,3 b25d,140x37,0,0,3 *\n');
    tmux.stdout.write('%layout-change @1 c3a1,146x39,0,0,3 c3a1,146x39,0,0,3 *\n'); // late, older size
    await new Promise((r) => setTimeout(r, 10));
    expect(ev.size).toHaveBeenLastCalledWith(140, 37);
    expect(ev.size).not.toHaveBeenCalledWith(146, 39);
    c.close();
  });
});
