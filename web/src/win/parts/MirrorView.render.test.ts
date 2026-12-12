import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/MirrorView.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const { default: MirrorView } = await import('./MirrorView');

/** A stand-in for /ws/mirror: the test plays the server. */
class FakeWs {
  static OPEN = 1;
  static all: FakeWs[] = [];
  readyState = 0;
  binaryType = 'blob';
  bufferedAmount = 0;
  sent: Array<Record<string, unknown>> = [];
  closed = false;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  constructor(public url: string) { FakeWs.all.push(this); }
  send(d: string) { this.sent.push(JSON.parse(d) as Record<string, unknown>); }
  close() { this.closed = true; this.readyState = 3; }
  open() { this.readyState = 1; }
  json(m: Record<string, unknown>) { act(() => this.onmessage?.({ data: JSON.stringify(m) })); }
  bin(flags: number, pts: number, payload: number[]) {
    const b = new Uint8Array(9 + payload.length);
    b[0] = flags;
    new DataView(b.buffer).setBigUint64(1, BigInt(pts), false);
    b.set(payload, 9);
    act(() => this.onmessage?.({ data: b.buffer }));
  }
  serverClose(code: number, reason: string) { act(() => this.onclose?.({ code, reason })); }
}

/** A stand-in for WebCodecs' VideoDecoder: records configure/decode; the test hands out frames. */
interface FakeFrame { displayWidth: number; displayHeight: number; close: () => void; closed: boolean }
class FakeDecoder {
  static all: FakeDecoder[] = [];
  state = 'unconfigured';
  configs: Array<{ codec: string; optimizeForLatency?: boolean }> = [];
  chunks: Array<{ type: string; timestamp: number; data: Uint8Array }> = [];
  constructor(public init: { output: (f: FakeFrame) => void; error: (e: Error) => void }) { FakeDecoder.all.push(this); }
  configure(c: { codec: string }) { this.configs.push(c); this.state = 'configured'; }
  decode(c: { type: string; timestamp: number; data: Uint8Array }) { this.chunks.push(c); }
  close() { this.state = 'closed'; }
}
class FakeChunk { type: string; timestamp: number; data: Uint8Array; constructor(i: { type: string; timestamp: number; data: Uint8Array }) { this.type = i.type; this.timestamp = i.timestamp; this.data = i.data; } }
const mkFrame = (w: number, h: number): FakeFrame => { const f = { displayWidth: w, displayHeight: h, closed: false, close: () => { f.closed = true; } }; return f; };

let rafs: Array<() => void> = [];
const flushRaf = () => act(() => { const r = rafs; rafs = []; r.forEach((cb) => cb()); });
const draws: unknown[][] = [];

const CONFIG = [0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x29, 0x8d, 0x68, 0, 0, 0, 1, 0x68, 0xce, 0x01];
const KEY = [0, 0, 0, 1, 0x65, 0x88, 0x84];
const DELTA = [0, 0, 0, 1, 0x41, 0x9a, 0x02];
const SERIAL = 'emulator-5584';
const view = (serial = SERIAL) => createElement(FluentProvider, { theme: webLightTheme }, createElement(MirrorView, { serial }));
const canvas = () => screen.getByTestId('mirror-canvas') as HTMLCanvasElement;

beforeEach(() => {
  FakeWs.all = []; FakeDecoder.all = []; rafs = []; draws.length = 0;
  vi.stubGlobal('WebSocket', FakeWs);
  vi.stubGlobal('VideoDecoder', FakeDecoder);
  vi.stubGlobal('EncodedVideoChunk', FakeChunk);
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { rafs.push(cb); return rafs.length; });
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({ drawImage: (...a: unknown[]) => draws.push(a) })) as unknown as HTMLCanvasElement['getContext']);
  // A 400 x 400 canvas box at (100, 50); a 720 x 1280 picture is 225 px wide in it, with 87.5 px bars.
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 100, top: 50, width: 400, height: 400, right: 500, bottom: 450, x: 100, y: 50, toJSON: () => ({}) } as DOMRect);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** Mounted, connected, told the size. */
function live() {
  render(view());
  const ws = FakeWs.all[0];
  ws.open();
  ws.json({ t: 'meta', name: 'sdk_gphone64_x86_64', width: 720, height: 1280 });
  return ws;
}

describe.skipIf(!reactDevBuild)('MirrorView', () => {
  it('no VideoDecoder: says so and opens no socket', () => {
    vi.stubGlobal('VideoDecoder', undefined);
    render(view());
    expect(screen.getByTestId('mirror-unsupported').textContent).toContain("can't show the live screen");
    expect(FakeWs.all).toHaveLength(0);
  });

  it('opens /ws/mirror for the phone (binary as ArrayBuffer) and shows its name and size', () => {
    render(view('192.168.200.101:41000'));
    const ws = FakeWs.all[0];
    expect(ws.url).toMatch(/\/ws\/mirror\?serial=192\.168\.200\.101%3A41000$/);
    expect(ws.binaryType).toBe('arraybuffer');
    expect(screen.getByTestId('mirror-wait').textContent).toContain('Starting the live screen');
    ws.json({ t: 'meta', name: 'Demo Phone\n9', width: 720, height: 1280 });
    expect(screen.getByTestId('mirror-name').textContent).toBe('Demo Phone 9');
    expect(screen.getByTestId('mirror-size').textContent).toBe('720 × 1280');
    expect(screen.getByTestId('mirror-wait').textContent).toContain('Waiting for the first picture');
    expect(screen.getByTestId('mirror-live').textContent).toBe('Live');
  });

  it('decodes: config → configure with the SPS codec; deltas wait for a key frame, which carries the SPS/PPS', () => {
    const ws = live();
    ws.bin(2 /* key before any config */, 1, KEY);
    expect(FakeDecoder.all).toHaveLength(0);
    ws.bin(1, 0, CONFIG);
    ws.bin(0, 10, DELTA); // a delta before the key frame: skipped
    expect(FakeDecoder.all.flatMap((d) => d.chunks)).toHaveLength(0);
    ws.bin(2, 20, KEY);
    const d = FakeDecoder.all[0];
    expect(d.configs).toEqual([{ codec: 'avc1.42C029', optimizeForLatency: true }]);
    expect(d.chunks[0]).toMatchObject({ type: 'key', timestamp: 20 });
    expect([...d.chunks[0].data]).toEqual([...CONFIG, ...KEY]);
    ws.bin(0, 30, DELTA);
    expect(d.chunks[1]).toMatchObject({ type: 'delta', timestamp: 30 });
    expect([...d.chunks[1].data]).toEqual(DELTA);
    // The same config again (a new viewer joined): no reconfigure; a new one (rotation): reconfigure at the next key frame.
    ws.bin(1, 0, CONFIG);
    ws.bin(0, 40, DELTA);
    expect(d.chunks).toHaveLength(3);
    const rotated = [0, 0, 0, 1, 0x67, 0x64, 0x00, 0x1f, 0x11];
    ws.bin(1, 0, rotated);
    ws.bin(0, 50, DELTA);
    expect(d.chunks).toHaveLength(3);
    ws.bin(2, 60, KEY);
    expect(d.configs.map((c) => c.codec)).toEqual(['avc1.42C029', 'avc1.64001F']);
    expect([...d.chunks[3].data]).toEqual([...rotated, ...KEY]);
  });

  it('draws only the newest frame when decoding falls behind, sizes the canvas to the video, then shows Live', () => {
    const ws = live();
    ws.bin(1, 0, CONFIG);
    ws.bin(2, 1, KEY);
    const d = FakeDecoder.all[0];
    const a = mkFrame(720, 1280), b = mkFrame(720, 1280);
    act(() => { d.init.output(a); d.init.output(b); });
    expect(a.closed).toBe(true); // replaced before it was drawn
    expect(rafs).toHaveLength(1);
    flushRaf();
    expect(draws).toHaveLength(1);
    expect(draws[0][0]).toBe(b);
    expect(b.closed).toBe(true);
    expect(canvas().width).toBe(720);
    expect(canvas().height).toBe(1280);
    expect(screen.queryByTestId('mirror-wait')).toBeNull();
  });

  it('a decoder error: says so, and starts again from the next key frame with a new decoder', () => {
    const ws = live();
    ws.bin(1, 0, CONFIG);
    ws.bin(2, 1, KEY);
    act(() => FakeDecoder.all[0].init.error(new Error('bad stream')));
    expect(screen.getByTestId('mirror-error').textContent).toContain('bad stream');
    expect(ws.sent).toEqual([{ t: 'reset' }]); // asks for a new full picture now, not at the phone's next one
    ws.bin(0, 2, DELTA);
    expect(FakeDecoder.all).toHaveLength(1);
    ws.bin(2, 3, KEY);
    expect(FakeDecoder.all).toHaveLength(2);
    expect(FakeDecoder.all[1].configs[0].codec).toBe('avc1.42C029');
    // The next picture drawn clears the message.
    act(() => FakeDecoder.all[1].init.output(mkFrame(720, 1280)));
    flushRaf();
    expect(screen.queryByTestId('mirror-error')).toBeNull();
  });

  it('a decode that throws (configure/decode) also asks for a key frame; nothing is sent once the socket is closed', () => {
    const ws = live();
    ws.bin(1, 0, CONFIG);
    vi.spyOn(FakeDecoder.prototype, 'decode').mockImplementationOnce(() => { throw new Error('bad chunk'); });
    ws.bin(2, 1, KEY);
    expect(screen.getByTestId('mirror-error').textContent).toContain('bad chunk');
    expect(ws.sent).toEqual([{ t: 'reset' }]);
    ws.bin(2, 2, KEY); // the asked-for key frame: a new decoder
    expect(FakeDecoder.all).toHaveLength(2);
    ws.readyState = 3;
    act(() => FakeDecoder.all[1].init.error(new Error('again')));
    expect(ws.sent).toEqual([{ t: 'reset' }]);
  });

  it('typing on the picture stays with the phone: window-wide shortcuts (N, ?, G, Esc) never see it; Tab and Ctrl shortcuts do', () => {
    const ws = live();
    const seen: string[] = [];
    const onWin = (e: KeyboardEvent) => seen.push(e.key);
    window.addEventListener('keydown', onWin);
    try {
      for (const key of ['n', '?', 'g', 'd', 'Escape', 'ArrowLeft', 'Enter']) fireEvent.keyDown(canvas(), { key });
      expect(seen).toEqual([]);
      fireEvent.keyDown(canvas(), { key: 'Tab' });
      fireEvent.keyDown(canvas(), { key: 'k', ctrlKey: true });
      expect(seen).toEqual(['Tab', 'k']);
    } finally { window.removeEventListener('keydown', onWin); }
    expect(ws.sent).toEqual([{ t: 'text', text: 'n' }, { t: 'text', text: '?' }, { t: 'text', text: 'g' }, { t: 'text', text: 'd' }, { t: 'key', key: 'enter' }]);
  });

  it('clicks and drags become touches in video pixels; the bars around the picture are ignored', () => {
    const ws = live();
    const c = canvas();
    fireEvent.pointerDown(c, { pointerId: 1, button: 0, clientX: 110, clientY: 250 }); // left bar
    expect(ws.sent).toEqual([]);
    fireEvent.pointerDown(c, { pointerId: 1, button: 0, clientX: 300, clientY: 250 });
    fireEvent.pointerMove(c, { pointerId: 1, clientX: 300, clientY: 250 }); // same spot: nothing new
    fireEvent.pointerMove(c, { pointerId: 1, clientX: 300, clientY: 150 });
    fireEvent.pointerMove(c, { pointerId: 1, clientX: 600, clientY: 10 }); // dragged off the picture: clamped
    fireEvent.pointerUp(c, { pointerId: 1, clientX: 600, clientY: 10 });
    fireEvent.pointerMove(c, { pointerId: 1, clientX: 300, clientY: 300 }); // not pressed: nothing
    expect(ws.sent).toEqual([
      { t: 'touch', action: 'down', x: 360, y: 640 },
      { t: 'touch', action: 'move', x: 360, y: 320 },
      { t: 'touch', action: 'move', x: 719, y: 0 },
      { t: 'touch', action: 'up', x: 719, y: 0 },
    ]);
    expect(document.activeElement).toBe(c); // focused, so typing goes to the phone
  });

  it('right button: no touch; a cancelled pointer still lifts the finger', () => {
    const ws = live();
    fireEvent.pointerDown(canvas(), { pointerId: 2, button: 2, clientX: 300, clientY: 250 });
    expect(ws.sent).toEqual([]);
    fireEvent.pointerDown(canvas(), { pointerId: 3, button: 0, clientX: 300, clientY: 250 });
    fireEvent.pointerCancel(canvas(), { pointerId: 3 });
    expect(ws.sent).toEqual([{ t: 'touch', action: 'down', x: 360, y: 640 }, { t: 'touch', action: 'up', x: 360, y: 640 }]);
  });

  it('the wheel scrolls the phone (and not the page)', () => {
    const ws = live();
    const ev = new WheelEvent('wheel', { deltaY: 100, clientX: 300, clientY: 250, cancelable: true, bubbles: true });
    act(() => { canvas().dispatchEvent(ev); });
    expect(ev.defaultPrevented).toBe(true);
    expect(ws.sent).toEqual([{ t: 'scroll', x: 360, y: 640, dx: 0, dy: -1 }]);
  });

  it('typing: characters as text, Enter and Backspace as keys, Ctrl shortcuts left alone; paste as text', () => {
    const ws = live();
    fireEvent.keyDown(canvas(), { key: 'h' });
    fireEvent.keyDown(canvas(), { key: 'Enter' });
    fireEvent.keyDown(canvas(), { key: 'Backspace' });
    fireEvent.keyDown(canvas(), { key: 'c', ctrlKey: true });
    fireEvent.keyDown(canvas(), { key: 'Shift' });
    fireEvent.paste(canvas(), { clipboardData: { getData: (t: string) => (t === 'text/plain' ? 'hello\r\nworld' : '') } });
    expect(ws.sent).toEqual([
      { t: 'text', text: 'h' }, { t: 'key', key: 'enter' }, { t: 'key', key: 'backspace' }, { t: 'text', text: 'hello\nworld' },
    ]);
  });

  it('Back, Home and Recent apps buttons', () => {
    const ws = live();
    fireEvent.click(screen.getByTestId('mirror-back'));
    fireEvent.click(screen.getByTestId('mirror-home'));
    fireEvent.click(screen.getByTestId('mirror-recents'));
    expect(ws.sent).toEqual([{ t: 'key', key: 'back' }, { t: 'key', key: 'home' }, { t: 'key', key: 'recents' }]);
  });

  it('nothing is sent before the socket is open', () => {
    render(view());
    fireEvent.click(screen.getByTestId('mirror-home'));
    expect(FakeWs.all[0].sent).toEqual([]);
  });

  it("the server's error in plain words; a closed stream says why and offers Try again", () => {
    const ws = live();
    ws.json({ t: 'error', message: 'The phone went away.' });
    expect(screen.getByTestId('mirror-error').textContent).toBe('The phone went away.');
    ws.serverClose(4404, 'That phone is not connected');
    expect(screen.getByTestId('mirror-stopped').textContent).toContain('The live screen stopped: That phone is not connected');
    expect((screen.getByTestId('mirror-home') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('mirror-retry'));
    expect(FakeWs.all).toHaveLength(2);
    expect(screen.queryByTestId('mirror-stopped')).toBeNull();
    expect(screen.queryByTestId('mirror-error')).toBeNull();
  });

  it('unmounting (Live off) closes the socket and the decoder, and frees an undrawn frame', () => {
    const ws = live();
    ws.bin(1, 0, CONFIG);
    ws.bin(2, 1, KEY);
    const f = mkFrame(720, 1280);
    act(() => FakeDecoder.all[0].init.output(f));
    cleanup();
    expect(ws.closed).toBe(true);
    expect(FakeDecoder.all[0].state).toBe('closed');
    expect(f.closed).toBe(true);
  });
});
