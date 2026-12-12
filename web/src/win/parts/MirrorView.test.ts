import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  PASTE_MAX_MSGS, RESET_MSG, TEXT_MAX, avcCodec, hasVideoDecoder, keepsKey, keyFromEvent, keyMsg, parsePacket, scrollMsg, textMsgs, toVideo, touchMsg, withConfig,
} from './MirrorView';

/** A relay frame as the server sends it: [flags][8-byte big-endian pts][payload]. */
function frame(flags: number, pts: bigint, payload: number[]): Uint8Array {
  const b = new Uint8Array(9 + payload.length);
  b[0] = flags;
  new DataView(b.buffer).setBigUint64(1, pts, false);
  b.set(payload, 9);
  return b;
}

// A real config packet shape from scrcpy on an emulator (H.264 Baseline, constrained, level 4.1): SPS then PPS.
const SPS = [0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x29, 0x8d, 0x68, 0x0b, 0x40, 0xa1, 0xa0, 0x1e, 0x11, 0x08, 0xd4];
const PPS = [0, 0, 0, 1, 0x68, 0xce, 0x01, 0xa8, 0x35, 0xc8];

describe('parsePacket: the relay header', () => {
  it('reads the flags, the big-endian pts and the payload', () => {
    const p = parsePacket(frame(2, 1_234_567n, [0, 0, 0, 1, 0x65, 0x88]).buffer as ArrayBuffer)!;
    expect(p).toMatchObject({ config: false, key: true, pts: 1_234_567 });
    expect([...p.data]).toEqual([0, 0, 0, 1, 0x65, 0x88]);
  });

  it('a config packet; flags 3 = config and key', () => {
    expect(parsePacket(frame(1, 0n, [...SPS, ...PPS]))).toMatchObject({ config: true, key: false, pts: 0 });
    expect(parsePacket(frame(3, 5n, [1]))).toMatchObject({ config: true, key: true });
    expect(parsePacket(frame(0, 5n, [1]))).toMatchObject({ config: false, key: false });
  });

  it("drops scrcpy's own flag bits from the pts if they are passed on", () => {
    const pts = (1n << 63n) | (1n << 62n) | 42n;
    expect(parsePacket(frame(0, pts, [1]))!.pts).toBe(42);
  });

  it('works on a view into a bigger buffer (an offset Uint8Array)', () => {
    const big = new Uint8Array(20);
    big.set(frame(2, 7n, [9, 8, 7]), 5);
    const p = parsePacket(big.subarray(5, 17))!;
    expect(p).toMatchObject({ key: true, pts: 7 });
    expect([...p.data]).toEqual([9, 8, 7]);
  });

  it('too short to be a packet: null; header only: empty payload', () => {
    expect(parsePacket(new Uint8Array(8))).toBeNull();
    expect(parsePacket(new Uint8Array(0))).toBeNull();
    expect(parsePacket(frame(2, 1n, []))!.data.length).toBe(0);
  });
});

describe('avcCodec: SPS → codec string', () => {
  it('avc1.PPCCLL from the three bytes after the SPS header (4-byte start code)', () => {
    expect(avcCodec(new Uint8Array([...SPS, ...PPS]))).toBe('avc1.42C029');
  });

  it('3-byte start codes, and the SPS after another NAL (PPS first)', () => {
    expect(avcCodec(new Uint8Array([0, 0, 1, 0x68, 0xce, 0x3c, 0x80, 0, 0, 1, 0x67, 0x64, 0x00, 0x1f, 0xac]))).toBe('avc1.64001F');
  });

  it('the NAL type is the low 5 bits (nal_ref_idc ignored)', () => {
    expect(avcCodec(new Uint8Array([0, 0, 0, 1, 0x27, 0x4d, 0x40, 0x1e, 0x00]))).toBe('avc1.4D401E');
  });

  it('no SPS, or one cut short: null', () => {
    expect(avcCodec(new Uint8Array(PPS))).toBeNull();
    expect(avcCodec(new Uint8Array([0, 0, 0, 1, 0x67, 0x42, 0xc0]))).toBeNull();
    expect(avcCodec(new Uint8Array([0x67, 0x42, 0xc0, 0x29]))).toBeNull();
    expect(avcCodec(new Uint8Array(0))).toBeNull();
  });
});

describe('withConfig: SPS/PPS in front of a key frame', () => {
  it('joins them; nothing to add returns the frame itself', () => {
    const key = new Uint8Array([0, 0, 0, 1, 0x65, 1, 2]);
    expect([...withConfig(new Uint8Array(PPS), key)]).toEqual([...PPS, 0, 0, 0, 1, 0x65, 1, 2]);
    expect(withConfig(null, key)).toBe(key);
    expect(withConfig(new Uint8Array(0), key)).toBe(key);
  });
});

describe('toVideo: pointer → video pixels (picture drawn "contain")', () => {
  const rect = { left: 100, top: 50, width: 400, height: 400 };
  // 720 x 1280 in a 400 x 400 box: scale 0.3125, 225 px wide, bars of 87.5 px left and right.

  it('maps through the scale and the centring', () => {
    expect(toVideo(100 + 87.5 + 112.5, 50 + 200, rect, 720, 1280)).toEqual({ x: 360, y: 640, inside: true });
    expect(toVideo(100 + 87.5, 50, rect, 720, 1280)).toEqual({ x: 0, y: 0, inside: true });
  });

  it('the bars are outside the picture; x/y clamp to its edge', () => {
    expect(toVideo(100 + 10, 250, rect, 720, 1280)).toEqual({ x: 0, y: 640, inside: false });
    expect(toVideo(100 + 399, 250, rect, 720, 1280)).toEqual({ x: 719, y: 640, inside: false });
    expect(toVideo(300, 50 + 400, rect, 720, 1280)).toMatchObject({ y: 1279, inside: false });
  });

  it('a landscape picture letterboxes top and bottom', () => {
    // 1280 x 720 in 400 x 400: scale 0.3125, 225 px tall, bars of 87.5 px top and bottom.
    expect(toVideo(300, 50 + 20, rect, 1280, 720)).toMatchObject({ inside: false, y: 0 });
    expect(toVideo(300, 50 + 200, rect, 1280, 720)).toEqual({ x: 640, y: 360, inside: true });
  });

  it('no size yet (no meta), or a zero-size canvas: null', () => {
    expect(toVideo(1, 1, rect, 0, 0)).toBeNull();
    expect(toVideo(1, 1, { left: 0, top: 0, width: 0, height: 0 }, 720, 1280)).toBeNull();
  });
});

describe('control messages: the exact JSON', () => {
  it('touch, key', () => {
    expect(JSON.stringify(touchMsg('down', { x: 10, y: 20 }))).toBe('{"t":"touch","action":"down","x":10,"y":20}');
    expect(JSON.stringify(touchMsg('up', { x: 0, y: 0, inside: false } as { x: number; y: number }))).toBe('{"t":"touch","action":"up","x":0,"y":0}');
    expect(JSON.stringify(keyMsg('recents'))).toBe('{"t":"key","key":"recents"}');
  });

  it('scroll: notches, Android\'s way round, clamped', () => {
    expect(JSON.stringify(scrollMsg({ x: 5, y: 6 }, 0, 100))).toBe('{"t":"scroll","x":5,"y":6,"dx":0,"dy":-1}');
    expect(scrollMsg({ x: 5, y: 6 }, 0, -100)).toMatchObject({ dx: 0, dy: 1 });
    expect(scrollMsg({ x: 5, y: 6 }, 50, 0)).toMatchObject({ dx: 0.5, dy: 0 });
    expect(scrollMsg({ x: 5, y: 6 }, 0, 3, 1)).toMatchObject({ dy: -1 }); // lines
    expect(scrollMsg({ x: 5, y: 6 }, 0, -1, 2)).toMatchObject({ dy: 1 }); // pages
    expect(scrollMsg({ x: 5, y: 6 }, -1e6, 1e6)).toMatchObject({ dx: -16, dy: -16 });
    expect(scrollMsg({ x: 5, y: 6 }, 0.0001, 0)).toMatchObject({ dx: 0 });
  });

  it('text: split at 300 UTF-8 bytes (what the server keeps), never inside a character; line ends and tabs kept, controls dropped', () => {
    expect(textMsgs('hi\r\nthere\tx\u0007\ry')).toEqual([{ t: 'text', text: 'hi\nthere\tx\ny' }]);
    const long = 'a'.repeat(297) + '😀' + 'b'.repeat(10); // 297 + 4 bytes: the emoji starts the next message
    const m = textMsgs(long);
    expect(m.map((x) => (x.t === 'text' ? x.text.length : 0))).toEqual([297, 12]);
    expect(m.map((x) => (x.t === 'text' ? x.text : '')).join('')).toBe(long);
    // Two-byte characters: 150 per message, so nothing is cut off on the server.
    const accents = textMsgs('é'.repeat(400));
    expect(accents.map((x) => (x.t === 'text' ? x.text.length : 0))).toEqual([150, 150, 100]);
    const enc = new TextEncoder();
    for (const s of [long, 'é'.repeat(400), '中'.repeat(250), 'x'.repeat(1000)]) {
      expect(textMsgs(s).every((x) => x.t === 'text' && enc.encode(x.text).length <= TEXT_MAX && x.text.length <= TEXT_MAX)).toBe(true);
    }
    expect(textMsgs('x'.repeat(TEXT_MAX * 100))).toHaveLength(PASTE_MAX_MSGS);
    expect(textMsgs('')).toEqual([]);
    expect(textMsgs('\u0001')).toEqual([]);
  });

  it('keys typed on the picture', () => {
    expect(keyFromEvent({ key: 'Enter' })).toEqual({ t: 'key', key: 'enter' });
    expect(keyFromEvent({ key: 'Backspace' })).toEqual({ t: 'key', key: 'backspace' });
    expect(keyFromEvent({ key: 'a' })).toEqual({ t: 'text', text: 'a' });
    expect(keyFromEvent({ key: 'A' })).toEqual({ t: 'text', text: 'A' });
    expect(keyFromEvent({ key: ' ' })).toEqual({ t: 'text', text: ' ' });
    expect(keyFromEvent({ key: 'é' })).toEqual({ t: 'text', text: 'é' });
    expect(keyFromEvent({ key: '@', ctrlKey: true, altKey: true })).toEqual({ t: 'text', text: '@' }); // AltGr
    expect(keyFromEvent({ key: 'v', ctrlKey: true })).toBeNull();
    expect(keyFromEvent({ key: 'c', metaKey: true })).toBeNull();
    expect(keyFromEvent({ key: 'Shift' })).toBeNull();
    expect(keyFromEvent({ key: 'ArrowLeft' })).toBeNull();
    expect(keyFromEvent({ key: 'Tab' })).toBeNull();
  });
});

describe('keepsKey: what the rest of CodeWorks never sees while the picture has focus', () => {
  it('every key but Tab and Ctrl/Cmd shortcuts (AltGr still types)', () => {
    for (const key of ['n', 'N', '?', 'g', 'Escape', 'Enter', 'Backspace', 'ArrowLeft', 'F5', 'Shift', ' ']) expect(keepsKey({ key })).toBe(true);
    expect(keepsKey({ key: '@', ctrlKey: true, altKey: true })).toBe(true);
    expect(keepsKey({ key: 'Tab' })).toBe(false);
    expect(keepsKey({ key: 'v', ctrlKey: true })).toBe(false);
    expect(keepsKey({ key: 'c', metaKey: true })).toBe(false);
  });
  it("the key-frame request is exactly { t:'reset' }", () => {
    expect(JSON.stringify(RESET_MSG)).toBe('{"t":"reset"}');
  });
});

describe('hasVideoDecoder', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('false in jsdom (no WebCodecs), true when VideoDecoder and EncodedVideoChunk exist', () => {
    expect(hasVideoDecoder()).toBe(false);
    vi.stubGlobal('VideoDecoder', class {});
    expect(hasVideoDecoder()).toBe(false);
    vi.stubGlobal('EncodedVideoChunk', class {});
    expect(hasVideoDecoder()).toBe(true);
  });
});
