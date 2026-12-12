import { useEffect, useRef, useState } from 'react';
import { Badge, Button, MessageBar, MessageBarActions, MessageBarBody, Spinner, Text, makeStyles, tokens } from '@fluentui/react-components';
import { ArrowLeft20Regular, Circle12Filled, Home20Regular, SquareMultiple20Regular } from '@fluentui/react-icons';
import { flat } from './android';

/**
 * The phone's screen, live (Android tools, the Phone window's "Live" toggle): /ws/mirror?serial=SERIAL streams the
 * phone's H.264 screen (scrcpy on the server); this decodes it with WebCodecs and draws it on a canvas scaled to fit.
 * Clicks, drags and the wheel on the picture go back to the phone as touches and scrolls; typing (with the picture
 * focused) as text and keys; Back / Home / Recent apps below it. One stream per phone on the server, shared by viewers.
 *
 * Socket messages (the mirror contract):
 *  - in, JSON: { t:'meta', name, width, height } (first, and again when the size changes), { t:'error', message }.
 *  - in, binary: [1 byte flags (1 = config, 2 = key frame)][8 bytes pts, big-endian, microseconds][H.264 Annex B].
 *  - out, JSON: { t:'touch', action:'down'|'move'|'up', x, y } (video pixels), { t:'scroll', x, y, dx, dy },
 *    { t:'key', key }, { t:'text', text } (at most 300 characters, and 300 UTF-8 bytes: scrcpy's limit),
 *    { t:'reset' } (the picture couldn't be decoded: ask the phone for a new full picture now, not at its next one).
 */

/* ---------------- pure helpers (unit-tested) ---------------- */

/** WebCodecs is there (Chrome/Edge 94+, on https or localhost). Without it the Phone window keeps to screenshots. */
export function hasVideoDecoder(): boolean {
  const g = globalThis as { VideoDecoder?: unknown; EncodedVideoChunk?: unknown };
  return typeof g.VideoDecoder === 'function' && typeof g.EncodedVideoChunk === 'function';
}

export interface MirrorPacket { config: boolean; key: boolean; pts: number; data: Uint8Array }

/** A binary frame from /ws/mirror: [flags][8-byte big-endian pts][payload]. null when it is too short to be one. */
export function parsePacket(buf: ArrayBuffer | Uint8Array): MirrorPacket | null {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (b.length < 9) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  // The two top bits are scrcpy's own config/key-frame flags: never part of the time, even if the server passes them on.
  const pts = Number(dv.getBigUint64(1, false) & 0x3fff_ffff_ffff_ffffn);
  return { config: (b[0] & 1) !== 0, key: (b[0] & 2) !== 0, pts, data: b.subarray(9) };
}

const hex2 = (n: number) => n.toString(16).toUpperCase().padStart(2, '0');

/**
 * The WebCodecs codec string (`avc1.PPCCLL`) from the SPS in an H.264 config packet (Annex B): profile_idc,
 * the constraint flags and level_idc, the three bytes after the SPS NAL header. null when there is no SPS.
 */
export function avcCodec(data: Uint8Array): string | null {
  let i = 0;
  while (i + 2 < data.length) {
    if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1) {
      const h = i + 3;
      if (h + 3 < data.length && (data[h] & 0x1f) === 7) return `avc1.${hex2(data[h + 1])}${hex2(data[h + 2])}${hex2(data[h + 3])}`;
      i = h;
    } else i++;
  }
  return null;
}

export interface Rect { left: number; top: number; width: number; height: number }
export interface VideoPoint { x: number; y: number; inside: boolean }

/**
 * A pointer position on the canvas element → video pixels. The canvas is drawn "contain" (aspect ratio kept, centred,
 * with bars on two sides), so the bars are outside the picture: inside = false there, and x/y are clamped to the edge.
 */
export function toVideo(clientX: number, clientY: number, rect: Rect, vw: number, vh: number): VideoPoint | null {
  if (!(vw > 0 && vh > 0 && rect.width > 0 && rect.height > 0)) return null;
  const scale = Math.min(rect.width / vw, rect.height / vh);
  const left = rect.left + (rect.width - vw * scale) / 2;
  const top = rect.top + (rect.height - vh * scale) / 2;
  const fx = (clientX - left) / scale;
  const fy = (clientY - top) / scale;
  const clamp = (v: number, max: number) => Math.min(max - 1, Math.max(0, Math.floor(v)));
  return { x: clamp(fx, vw), y: clamp(fy, vh), inside: fx >= 0 && fy >= 0 && fx < vw && fy < vh };
}

export type TouchAction = 'down' | 'move' | 'up';
export type MirrorKey = 'back' | 'home' | 'recents' | 'power' | 'enter' | 'backspace';
export type ControlMsg =
  | { t: 'touch'; action: TouchAction; x: number; y: number }
  | { t: 'scroll'; x: number; y: number; dx: number; dy: number }
  | { t: 'key'; key: MirrorKey }
  | { t: 'text'; text: string }
  | { t: 'reset' };

/** scrcpy's INJECT_TEXT limit: 300 bytes of UTF-8 per message (the contract's "max 300 chars", counted as the server does). */
export const TEXT_MAX = 300;
/** At most this many text messages for one paste (20 × 300 bytes). */
export const PASTE_MAX_MSGS = 20;

export const touchMsg = (action: TouchAction, p: { x: number; y: number }): ControlMsg => ({ t: 'touch', action, x: p.x, y: p.y });
export const keyMsg = (key: MirrorKey): ControlMsg => ({ t: 'key', key });
/** After a decode error: the server asks the phone for a new config + key frame (rate-limited there). */
export const RESET_MSG: ControlMsg = { t: 'reset' };

const SCROLL_MAX = 16;
const round3 = (n: number) => Math.round(n * 1000) / 1000 || 0;
/**
 * The wheel → a scroll message in wheel notches, Android's way round (as scrcpy sends them): dy > 0 scrolls up
 * (the wheel turned away from you), dx > 0 scrolls right. A notch is about 100 pixels or 3 lines of the browser's delta.
 */
export function scrollMsg(p: { x: number; y: number }, deltaX: number, deltaY: number, deltaMode = 0): ControlMsg {
  const per = deltaMode === 2 ? 1 : deltaMode === 1 ? 1 / 3 : 1 / 100;
  const c = (v: number) => round3(Math.max(-SCROLL_MAX, Math.min(SCROLL_MAX, v * per)));
  return { t: 'scroll', x: p.x, y: p.y, dx: c(deltaX), dy: c(-deltaY) };
}

/** UTF-8 bytes of one character (a code point). */
const utf8Len = (ch: string) => { const c = ch.codePointAt(0) ?? 0; return c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4; };

/**
 * Text for the phone, split into messages of at most 300 UTF-8 bytes (scrcpy's limit for INJECT_TEXT, which the server
 * enforces by cutting: so "é" or "😀" count 2 or 4), never inside a character. Line ends become \n, tabs stay; other
 * control characters are dropped. A very long paste stops after 20 messages.
 */
export function textMsgs(text: string): ControlMsg[] {
  const clean = text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
  const out: ControlMsg[] = [];
  let cur = '';
  let bytes = 0;
  for (const ch of clean) {
    const n = utf8Len(ch);
    if (bytes + n > TEXT_MAX) {
      out.push({ t: 'text', text: cur });
      if (out.length >= PASTE_MAX_MSGS) return out;
      cur = ''; bytes = 0;
    }
    cur += ch; bytes += n;
  }
  if (cur) out.push({ t: 'text', text: cur });
  return out.slice(0, PASTE_MAX_MSGS);
}

/** A key pressed while the picture has focus → what to send: Enter and Backspace as keys, a printable character as text. */
export function keyFromEvent(e: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }): ControlMsg | null {
  if (e.key === 'Enter') return keyMsg('enter');
  if (e.key === 'Backspace') return keyMsg('backspace');
  // Ctrl/Cmd shortcuts stay with the browser (Ctrl+V pastes, below); AltGr (Ctrl+Alt) still types its character.
  if ((e.ctrlKey && !e.altKey) || e.metaKey) return null;
  if ([...e.key].length !== 1) return null; // Shift, F5, ArrowLeft, Dead, …
  const m = textMsgs(e.key);
  return m[0] ?? null;
}

/**
 * A key pressed while the picture has focus that the rest of CodeWorks must not see (its window-wide single-key
 * shortcuts: N opens New session, ? the cheat sheet, G+letter a panel, Esc closes a dialog). Everything is kept but
 * Tab (focus moves on) and Ctrl/Cmd shortcuts (the browser's and the app's); AltGr (Ctrl+Alt) types, so it is kept.
 */
export function keepsKey(e: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }): boolean {
  if (e.key === 'Tab') return false;
  return !((e.ctrlKey && !e.altKey) || e.metaKey);
}

/** The latest config (SPS/PPS) goes in front of a key frame: WebCodecs reads Annex B parameter sets in-band. */
export function withConfig(config: Uint8Array | null, data: Uint8Array): Uint8Array {
  if (!config?.length) return data;
  const out = new Uint8Array(config.length + data.length);
  out.set(config, 0);
  out.set(data, config.length);
  return out;
}

const sameBytes = (a: Uint8Array | null, b: Uint8Array) => !!a && a.length === b.length && a.every((v, i) => v === b[i]);

/* ---------------- the view ---------------- */

const useStyles = makeStyles({
  wrap: { width: '100%', height: '100%', minHeight: 0, display: 'grid', gridTemplateRows: 'auto auto 1fr auto', gap: '8px' },
  head: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
  muted: { color: tokens.colorNeutralForeground3 },
  box: { position: 'relative', minHeight: 0, minWidth: 0 },
  canvas: {
    position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain', touchAction: 'none', cursor: 'pointer',
    outline: 'none', borderRadius: '8px',
    ':focus-visible': { outline: `2px solid ${tokens.colorBrandStroke1}`, outlineOffset: '2px' },
  },
  over: { position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', alignContent: 'center', gap: '8px', pointerEvents: 'none' },
  keys: { display: 'flex', gap: '8px', justifyContent: 'center', flexWrap: 'wrap' },
});

interface Meta { name: string; width: number; height: number }
type Conn = 'connecting' | 'waiting' | 'live' | 'closed';

/** Don't pile up finger moves on a slow link: past this many bytes waiting to go out, moves are skipped (down/up never). */
const MOVE_BACKLOG = 256 * 1024;

export default function MirrorView({ serial }: { serial: string }) {
  const s = useStyles();
  const supported = hasVideoDecoder();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const size = useRef({ w: 0, h: 0 }); // the video's size in pixels: what touches are measured in
  const [meta, setMeta] = useState<Meta | null>(null);
  const [conn, setConn] = useState<Conn>('connecting');
  const [err, setErr] = useState('');
  const [stopped, setStopped] = useState('');
  const [attempt, setAttempt] = useState(0); // Try again

  useEffect(() => {
    if (!supported || !serial) return;
    let closed = false;
    let decoder: VideoDecoder | null = null;
    let config: Uint8Array | null = null;
    let codec = '';
    let reconfigure = true; // configure before the next key frame
    let needKey = true; // a decoder starts at a key frame: deltas before it are skipped
    let pending: VideoFrame | null = null; // the newest decoded frame, not drawn yet
    let raf = 0;
    let shown = false;
    let decodeErr = false; // a decode error is on screen: cleared by the next picture drawn
    // A decode error: ask for a new key frame now (else the picture stays frozen until the phone's next one).
    const askKey = () => {
      const w = wsRef.current;
      if (w && w.readyState === WebSocket.OPEN) w.send(JSON.stringify(RESET_MSG));
    };
    setMeta(null); setErr(''); setStopped(''); setConn('connecting');

    const draw = () => {
      raf = 0;
      const f = pending;
      pending = null;
      if (!f) return;
      try {
        const c = canvasRef.current;
        const w = f.displayWidth, h = f.displayHeight;
        if (c && w > 0 && h > 0) {
          if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
          c.getContext('2d')?.drawImage(f, 0, 0, w, h);
          size.current = { w, h };
          if (!shown) { shown = true; setConn('live'); }
          if (decodeErr) { decodeErr = false; setErr(''); }
        }
      } finally { f.close(); }
    };
    const dropDecoder = () => {
      if (decoder && decoder.state !== 'closed') { try { decoder.close(); } catch { /* closed already */ } }
      decoder = null; reconfigure = true; needKey = true;
    };
    const makeDecoder = () => new VideoDecoder({
      output: (f) => {
        if (closed) { f.close(); return; }
        // Decoding fell behind the screen: only the newest picture matters.
        pending?.close();
        pending = f;
        if (!raf) raf = requestAnimationFrame(draw);
      },
      error: (e) => {
        if (closed) return;
        decodeErr = true;
        setErr(`The live picture couldn't be decoded (${e.message || e.name}). It starts again with the phone's next full picture.`);
        decoder = null; reconfigure = true; needKey = true;
        askKey();
      },
    });
    const onPacket = (p: MirrorPacket) => {
      if (p.config) {
        const c = avcCodec(p.data);
        if (!c) { setErr("The phone's video has no H.264 settings (SPS) that CodeWorks can read."); return; }
        if (!sameBytes(config, p.data)) { config = p.data.slice(); codec = c; reconfigure = true; needKey = true; }
        return;
      }
      if (!config || !p.data.length) return; // nothing to decode with yet: the next config and key frame start it
      try {
        if (p.key) {
          if (!decoder || decoder.state === 'closed') { decoder = makeDecoder(); reconfigure = true; }
          if (reconfigure) { decoder.configure({ codec, optimizeForLatency: true }); reconfigure = false; }
          decoder.decode(new EncodedVideoChunk({ type: 'key', timestamp: p.pts, data: withConfig(config, p.data) }));
          needKey = false;
        } else if (decoder && decoder.state === 'configured' && !needKey) {
          decoder.decode(new EncodedVideoChunk({ type: 'delta', timestamp: p.pts, data: p.data }));
        }
      } catch (e) {
        decodeErr = true;
        setErr(`The live picture couldn't be decoded (${(e as Error).message}). It starts again with the phone's next full picture.`);
        dropDecoder();
        askKey();
      }
    };

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws/mirror?serial=${encodeURIComponent(serial)}`);
    ws.binaryType = 'arraybuffer';
    wsRef.current = ws;
    ws.onmessage = (ev) => {
      if (closed) return;
      if (typeof ev.data === 'string') {
        let m: { t?: string; name?: unknown; width?: unknown; height?: unknown; message?: unknown };
        try { m = JSON.parse(ev.data) as typeof m; } catch { return; }
        if (m.t === 'meta') {
          const width = Number(m.width), height = Number(m.height);
          if (!(width > 0 && height > 0)) return;
          size.current = { w: width, h: height };
          setMeta({ name: flat(String(m.name ?? ''), 80), width, height });
          if (!shown) setConn('waiting');
        } else if (m.t === 'error') { decodeErr = false; setErr(flat(String(m.message ?? 'Something went wrong.'), 400)); }
        return;
      }
      if (ev.data instanceof ArrayBuffer) {
        const p = parsePacket(ev.data);
        if (p) onPacket(p);
      }
    };
    ws.onclose = (ev) => {
      if (closed) return;
      setConn('closed');
      setStopped(ev.reason ? flat(ev.reason, 200) : 'The connection to CodeWorks closed.');
    };
    return () => {
      closed = true;
      ws.onmessage = null; ws.onclose = null;
      try { ws.close(); } catch { /* gone */ }
      if (wsRef.current === ws) wsRef.current = null;
      if (raf) cancelAnimationFrame(raf);
      pending?.close(); pending = null;
      dropDecoder();
    };
  }, [serial, attempt, supported]);

  const send = (m: ControlMsg) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
  };
  const at = (clientX: number, clientY: number) => {
    const c = canvasRef.current;
    return c ? toVideo(clientX, clientY, c.getBoundingClientRect(), size.current.w, size.current.h) : null;
  };

  // A finger: down on the picture, moves while pressed (captured, so a drag may leave the canvas), up.
  const down = useRef<{ id: number; x: number; y: number } | null>(null);
  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 || down.current) return;
    e.currentTarget.focus();
    const p = at(e.clientX, e.clientY);
    if (!p?.inside) return;
    e.preventDefault();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
    down.current = { id: e.pointerId, x: p.x, y: p.y };
    send(touchMsg('down', p));
  };
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = down.current;
    if (!d || d.id !== e.pointerId) return;
    const p = at(e.clientX, e.clientY);
    if (!p || (p.x === d.x && p.y === d.y)) return;
    if ((wsRef.current?.bufferedAmount ?? 0) > MOVE_BACKLOG) return;
    d.x = p.x; d.y = p.y;
    send(touchMsg('move', p));
  };
  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = down.current;
    if (!d || d.id !== e.pointerId) return;
    down.current = null;
    const p = (e.type === 'pointercancel' ? null : at(e.clientX, e.clientY)) ?? d;
    send(touchMsg('up', p));
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* released */ }
  };

  // The wheel scrolls the phone, not the page: a native listener, since React's wheel listener can't preventDefault.
  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const onWheel = (e: WheelEvent) => {
      const p = at(e.clientX, e.clientY);
      if (!p?.inside) return;
      e.preventDefault();
      const m = scrollMsg(p, e.deltaX, e.deltaY, e.deltaMode);
      if (m.t === 'scroll' && (m.dx || m.dy)) send(m);
    };
    c.addEventListener('wheel', onWheel, { passive: false });
    return () => c.removeEventListener('wheel', onWheel);
  }, [supported]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    // Typing goes to the phone only: not on to CodeWorks' window-wide shortcuts (typing "nothing" must not open New session).
    if (keepsKey(e)) e.stopPropagation();
    const m = keyFromEvent(e);
    if (!m) return;
    e.preventDefault();
    send(m);
  };
  const onPaste = (e: React.ClipboardEvent<HTMLCanvasElement>) => {
    const text = e.clipboardData.getData('text/plain');
    if (!text) return;
    e.preventDefault();
    for (const m of textMsgs(text)) send(m);
  };

  if (!supported) {
    return (
      <MessageBar intent="warning" layout="multiline" data-testid="mirror-unsupported">
        <MessageBarBody>This browser can't show the live screen (it has no WebCodecs video decoder). Screenshot and Record still work: turn Live off.</MessageBarBody>
      </MessageBar>
    );
  }
  const name = meta?.name || serial;
  return (
    <div className={s.wrap} data-testid="mirror">
      <div className={s.head}>
        <Badge appearance="filled" color={conn === 'live' ? 'danger' : 'informative'} icon={<Circle12Filled />} data-testid="mirror-live">Live</Badge>
        <Text weight="semibold" data-testid="mirror-name">{name}</Text>
        {meta && <Text size={200} className={s.muted} data-testid="mirror-size">{meta.width} × {meta.height}</Text>}
        <span style={{ flex: 1 }} />
        <Text size={200} className={s.muted}>Click to tap, drag to swipe, the wheel scrolls. Click the screen, then type.</Text>
      </div>
      <div>
        {err && <MessageBar intent="error" layout="multiline" data-testid="mirror-error"><MessageBarBody>{err}</MessageBarBody></MessageBar>}
        {conn === 'closed' && (
          <MessageBar intent="warning" data-testid="mirror-stopped">
            <MessageBarBody>The live screen stopped: {stopped}</MessageBarBody>
            <MessageBarActions><Button size="small" onClick={() => setAttempt((n) => n + 1)} data-testid="mirror-retry">Try again</Button></MessageBarActions>
          </MessageBar>
        )}
      </div>
      <div className={s.box}>
        <canvas
          ref={canvasRef} className={s.canvas} tabIndex={0} data-testid="mirror-canvas" data-keys-captured
          aria-label={`Live screen of ${name}. Click to tap, drag to swipe, type to send text.`}
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
          onKeyDown={onKeyDown} onPaste={onPaste} onContextMenu={(e) => e.preventDefault()}
        />
        {conn !== 'live' && conn !== 'closed' && (
          <div className={s.over} data-testid="mirror-wait">
            <Spinner size="small" />
            <Text className={s.muted}>{conn === 'connecting' ? 'Starting the live screen…' : 'Waiting for the first picture…'}</Text>
          </div>
        )}
      </div>
      <div className={s.keys}>
        <Button icon={<ArrowLeft20Regular />} onClick={() => send(keyMsg('back'))} disabled={conn === 'closed'} data-testid="mirror-back">Back</Button>
        <Button icon={<Home20Regular />} onClick={() => send(keyMsg('home'))} disabled={conn === 'closed'} data-testid="mirror-home">Home</Button>
        <Button icon={<SquareMultiple20Regular />} onClick={() => send(keyMsg('recents'))} disabled={conn === 'closed'} data-testid="mirror-recents">Recent apps</Button>
      </div>
    </div>
  );
}
