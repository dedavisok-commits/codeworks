import { useLayoutEffect, useEffect, useRef, useState, useCallback } from 'react';
import { Terminal, type IDisposable, type ILink } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { SearchAddon } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebglAddon } from '@xterm/addon-webgl';
import { ClipboardAddon } from '@xterm/addon-clipboard';
import '@xterm/xterm/css/xterm.css';
import { useApp, sessionForTmux } from '../../store/app';
import { api } from '../../lib/api';
import { findPaths, openLink } from '../../lib/links';
import { openPanel, openTerminal } from '../../layout/dock';
import { publish } from '../../lib/channel';
import { recordCopy, recordSelection, setPasteTarget, openClipboard, onScreen, clipboardAvailable } from '../../lib/clipboard';
import QuickBar from './QuickBar';
import ContextMenu, { type MenuItem } from './ContextMenu';
import StatusPill from '../../components/StatusPill';
import { SCREEN } from '../../win/screens/protocol';
import { SizeCharge, fitInside, type Cells } from './sizing';
import { keyboardUp, touchScreen } from '../../lib/keyboard';
import { usePendingAsk } from '../../win/parts/QuestionCard';
import TouchKeys, { keyBytes, type TouchKey, type ViewKey } from './TouchKeys';
import { attachTouchScroll, type TouchScroll } from './touchScroll';
import { ctrlVOf, termKeyAction } from './keys';
import SigninHelper, { isSigninSession } from './SigninHelper';
import './terminal.css';

const LARGE_PASTE = 256 * 1024;
/** Close code of a Terminal window opened on a session that runs on another box (mirrors server/src/ws.ts › TERM_ON_BOX). */
const TERM_ON_BOX = 4409;
const TERM_ON_BOX_TEXT = 'Not available for sessions on other boxes yet: use the Conversation window';

/** Keys in this tab's storage. A screen keeps its own, whatever a browser copies into a new window. */
const AT = SCREEN === 1 ? '' : `@${SCREEN}`;
/** This tab's terminal of `tmux` was in charge of the session's size (sizing.ts): a reload asks for it back. */
const leadKey = (tmux: string) => `cw-term-lead${AT}:${tmux}`;
function readLead(tmux: string): boolean {
  try { return sessionStorage.getItem(leadKey(tmux)) === '1'; } catch { return false; }
}
function saveLead(tmux: string, mine: boolean) {
  try { if (mine) sessionStorage.setItem(leadKey(tmux), '1'); else sessionStorage.removeItem(leadKey(tmux)); } catch { /* blocked */ }
}
const newTabId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
let memoTab = '';
/** This browser tab's id on terminal sockets: a reload or a remount keeps it, so the server knows the terminal is back. */
function tabId(): string {
  try {
    let id = sessionStorage.getItem(`cw-term-tab${AT}`);
    if (!id || !/^[\w-]{1,64}$/.test(id)) { id = newTabId(); sessionStorage.setItem(`cw-term-tab${AT}`, id); }
    return id;
  } catch { return (memoTab ||= newTabId()); }
}

/**
 * A row's height in CSS px as xterm draws it: its device pixels over the pixel ratio (no public API has it); NaN if it
 * can't be read. Not css.cell.height, which the fit addon divides by: with the DOM renderer (no WebGL) that is an
 * average over the rows it has now, so after a resize it was off and rows could still run past the bottom.
 */
const rowHeight = (t: Terminal): number =>
  ((t as unknown as { _core?: { _renderService?: { dimensions?: { device: { cell: { height: number } } } } } })._core?._renderService?.dimensions?.device.cell.height ?? NaN) / window.devicePixelRatio;

/**
 * The program asked for the mouse wheel (Claude Code runs full screen with the mouse on): the desktop wheel goes to it,
 * and so does a swipe (wheelLines). X10 mouse reporting has no wheel.
 */
const wheelToProgram = (t: Terminal): boolean => ['vt200', 'drag', 'any'].includes(t.modes.mouseTrackingMode ?? 'none');
/**
 * The program on the screen scrolls itself: it took the alternate screen (Claude Code runs full screen, as vim and less
 * do) or takes the wheel. xterm's own history has nothing to show then (tmux's alternate screen keeps no history), so the
 * scroll keys send the program its own keys. A swipe turns its wheel only when it takes the wheel: on the alternate
 * screen without the mouse xterm would turn wheel steps into arrow keys, which move pickers and count as typing, so a
 * swipe does nothing there.
 */
const programScrolls = (t: Terminal): boolean => t.buffer.active.type === 'alternate' || wheelToProgram(t);
/** At most this many wheel steps for one move of a swipe or one frame of a glide: a fast flick mustn't flood the program. */
const MAX_WHEEL_STEPS = 8;
/** PgUp, PgDn and Ctrl+End, the keys a program that scrolls itself takes for Page up, Page down and Bottom. */
const VIEW_KEY_BYTES: Record<ViewKey, string> = { PageUp: '\x1b[5~', PageDown: '\x1b[6~', Bottom: '\x1b[1;5F' };
/**
 * Scroll a program that scrolls itself by `lines` (negative: up), the way the desktop mouse wheel does: a wheel step a
 * line, handed to xterm, which tells the program in the form it asked for (or sends it the arrow keys when it took the
 * alternate screen without the mouse). `at` is the finger's place, taken back through the scaled-down drawing
 * (sizing.ts) so xterm names the cell that is under it.
 */
function wheelLines(t: Terminal, lines: number, at: { x: number; y: number }) {
  const scr = t.element?.querySelector<HTMLElement>('.xterm-screen');
  if (!scr || !lines) return;
  const r = scr.getBoundingClientRect();
  const s = scr.offsetHeight ? r.height / scr.offsetHeight : 1;
  const k = s > 0 && Number.isFinite(s) ? s : 1;
  const clientX = r.left + (at.x - r.left) / k;
  const clientY = r.top + (at.y - r.top) / k;
  for (let i = 0; i < Math.min(Math.abs(lines), MAX_WHEEL_STEPS); i++) {
    scr.dispatchEvent(new WheelEvent('wheel', { deltaY: Math.sign(lines), deltaMode: WheelEvent.DOM_DELTA_LINE, clientX, clientY, bubbles: true, cancelable: true }));
  }
}

const DARK = { background: '#0f1115', foreground: '#e6e9ef', cursor: '#e6e9ef', selectionBackground: '#3b4a6b', black: '#1d2330', brightBlack: '#6f7889' };
const LIGHT = { background: '#ffffff', foreground: '#151a23', cursor: '#151a23', selectionBackground: '#bcd3ff', black: '#151a23', brightBlack: '#7a8494', white: '#d6dbe3', brightWhite: '#eef1f5' };

export default function TerminalPanel({ params }: { params?: Record<string, unknown> }) {
  const tmux = (params?.tmux as string | undefined) ?? null;
  if (!tmux) return <NoSession />;
  return <TerminalView key={tmux} tmux={tmux} fontScale={Number(params?.fontScale) || 1} embedded={params?.embedded === true} />;
}

function NoSession() {
  const all = useApp((s) => s.sessions); // select the stable array; filtering inside the selector loops forever under zustand 5
  const sessions = all.filter((x) => x.tmux && x.status !== 'done');
  return (
    <div className="panel">
      <div className="empty">
        <h3>No terminal attached</h3>
        <p>Start a Claude Code session, or attach to one that's already running. Sessions run in tmux, so they keep going when you close the browser.</p>
        <div style={{ display: 'grid', gap: 8, justifyContent: 'center', marginTop: 12 }}>
          <button className="btn primary" onClick={() => window.dispatchEvent(new Event('cw-new-session'))}>+ New session</button>
          {sessions.map((s) => <button key={s.id} className="btn" onClick={() => openTerminal(s.tmux!)}>Attach to {s.tmux} <StatusPill status={s.status} /></button>)}
        </div>
      </div>
    </div>
  );
}

/** embedded: inside a 2.0 worksheet window, which owns the text size and has no kill/toolbar controls (spec: no kill on Sessions). */
function TerminalView({ tmux, fontScale = 1, embedded = false }: { tmux: string; fontScale?: number; embedded?: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null);
  // CodeWorks zooms the page (bigger text on a very wide screen); xterm maps mouse positions without knowing that, so
  // clicks/selection/links landed ~20% off. Cancel the zoom around the terminal and scale its font up to match:
  // it looks the same, and xterm sees 1:1 coordinates.
  const zoomRef = useRef<HTMLDivElement>(null);
  const [z, setZ] = useState(1);
  const zRef = useRef(1);
  zRef.current = z;
  useLayoutEffect(() => {
    const el = zoomRef.current;
    if (!el) return;
    const measure = () => {
      if (!el.offsetWidth) return;
      const nz = Math.round((el.getBoundingClientRect().width / el.offsetWidth) * 1000) / 1000;
      setZ((cur) => (Math.abs(nz - cur) > 0.005 ? nz : cur));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const termRef = useRef<Terminal | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  /** Who sets the session's size (sizing.ts), and "measure this window again" (both live with the connection). */
  const chargeRef = useRef<SizeCharge | null>(null);
  /** One-finger scrolling (touchScroll.ts): the scroll keys stop its glide. */
  const swipeRef = useRef<TouchScroll | null>(null);
  const refitRef = useRef<(() => void) | null>(null);
  /** Drawn at another screen's size: a cover takes the first click or tap, and Fit here shows. */
  const [fitHere, setFitHere] = useState(false);
  const settings = useApp((s) => s.settings);
  const session = useApp((s) => sessionForTmux(s.sessions, tmux));
  const [conn, setConn] = useState<'connecting' | 'open' | 'closed' | 'gone' | 'onbox'>('connecting');
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [search, setSearch] = useState<string | null>(null);
  const [toast, setToast] = useState('');
  const [fontSize, setFontSize] = useState<number>(() => (embedded ? 0 : Number(localStorage.getItem('cw-term-font')) || 0));

  const flash = (msg: string) => { setToast(msg); setTimeout(() => setToast(''), 2200); };
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  // A touch screen: taps never bring up the on-screen keyboard, its Keyboard button does; a strip of keys answers Claude.
  const [touch] = useState(touchScreen);
  const [typing, setTyping] = useState(false);
  /** The history is scrolled up from the newest lines (Jump to bottom then lights up). */
  const [scrolledBack, setScrolledBack] = useState(false);
  // A question open while the keyboard is up: the session keeps its size (sizing.ts).
  const asked = usePendingAsk(session, touch);
  const questionOpen = !!asked || session?.status === 'needs_input';
  const questionRef = useRef(questionOpen);
  questionRef.current = questionOpen;

  const send = useCallback((data: string) => {
    const ws = wsRef.current;
    if (ws?.readyState === WebSocket.OPEN) ws.send('0' + data);
  }, []);

  /** Paste text: small pastes go through xterm (bracketed paste aware), huge ones through a tmux buffer. */
  const pasteText = useCallback(async (text: string, plain = false) => {
    const term = termRef.current;
    if (!term || !text) return;
    chargeRef.current?.use(); // pasting here (the menu, Clipboard history) is using this terminal
    if (plain) text = text.replace(/\r\n/g, '\n').replace(/[\u200b-\u200d\ufeff]/g, '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
    if (text.length > LARGE_PASTE) {
      flash(`Pasting ${(text.length / 1024).toFixed(0)} KB…`);
      await api(`/api/sessions/${tmux}/input`, { body: { text, submit: false, raw: true } }).catch((e) => flash(`Paste failed: ${e.message}`));
      return;
    }
    term.paste(text);
  }, [tmux]);

  // Clipboard history pastes here when this terminal was the last place the owner clicked or typed.
  // Text from the history may come from any program's OSC 52 output: control characters and escape sequences are
  // dropped, so it can't end the bracketed paste early or press Enter by itself.
  const registerPasteTarget = useCallback(() => setPasteTarget({
    label: 'the terminal',
    usable: () => onScreen(termRef.current?.element),
    focus: () => termRef.current?.focus(),
    insert: (t) => { void pasteText(t.replace(/\r\n/g, '\n').replace(/\x1b\[20[01]~/g, '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')); termRef.current?.focus(); return true; },
  }), [pasteText]);
  const registerRef = useRef(registerPasteTarget);
  // Search selects each match; that selection isn't a copy for the history (it still goes to the system clipboard as before).
  const searching = useRef(false);
  const find = (go: () => void) => { searching.current = true; try { go(); } finally { searching.current = false; } };
  registerRef.current = registerPasteTarget;

  const uploadImage = useCallback(async (file: File) => {
    chargeRef.current?.use();
    const fd = new FormData();
    fd.append('file', file, file.name || 'pasted.png');
    flash('Uploading image…');
    try {
      const r = await api<{ path: string }>(`/api/sessions/${tmux}/upload`, { body: fd });
      termRef.current?.paste(r.path + ' ');
      flash(`Image saved: ${r.path.split('/').pop()}`);
    } catch (e) { flash(`Image upload failed: ${(e as Error).message}`); }
  }, [tmux]);

  const copySelection = useCallback(async () => {
    const sel = termRef.current?.getSelection();
    if (!sel) return false;
    recordCopy(sel, 'terminal');
    try { await navigator.clipboard.writeText(sel); flash('Copied'); } catch { flash('Clipboard blocked: use HTTPS'); }
    return true;
  }, []);

  const pasteFromClipboard = useCallback(async (plain = false) => {
    try {
      if (!plain && navigator.clipboard.read) {
        const items = await navigator.clipboard.read();
        for (const it of items) {
          const img = it.types.find((t) => t.startsWith('image/'));
          if (img) { const b = await it.getType(img); await uploadImage(new File([b], `pasted.${img.split('/')[1]}`, { type: img })); return; }
        }
      }
      await pasteText(await navigator.clipboard.readText(), plain);
    } catch { flash('Clipboard blocked: allow clipboard access for this site'); }
  }, [pasteText, uploadImage]);

  useEffect(() => {
    const host = hostRef.current!;
    const s = settingsRef.current;
    const term = new Terminal({
      fontFamily: s?.fontFamily ?? 'JetBrains Mono, Consolas, monospace',
      fontSize: (fontSize || Math.round((s?.fontSize || 14) * fontScale)) * zRef.current,
      scrollback: 10000,
      allowProposedApi: true,
      cursorBlink: true,
      macOptionIsMeta: true,
      rightClickSelectsWord: false,
      theme: s?.theme === 'light' ? LIGHT : DARK,
      // Links a program marks up itself (OSC 8; Claude Code prints its URLs this way) open like any other link:
      // localhost rewritten to the preview port, no "navigate?" confirm, and only http(s). A local one moves the
      // browser's preview port, so no Preview window reopens its page by itself after it (openLink).
      linkHandler: {
        activate: (ev, uri) => {
          ev.preventDefault();
          if (!/^https?:\/\//i.test(uri)) return;
          const st = settingsRef.current;
          openLink(uri, st?.hostname || location.hostname, st?.linkTarget ?? 'window');
        },
        allowNonHttpProtocols: false,
      },
    });
    termRef.current = term;
    // Who sets the session's size when other windows show it too: only the terminal in charge sizes it (sizing.ts).
    const charge = new SizeCharge((m) => {
      const ws = wsRef.current;
      if (ws?.readyState !== WebSocket.OPEN) return false;
      ws.send('1' + JSON.stringify(m));
      return true;
    }, readLead(tmux));
    chargeRef.current = charge;
    const fit = new FitAddon();
    const searchAddon = new SearchAddon();
    searchRef.current = searchAddon;
    term.loadAddon(fit);
    term.loadAddon(searchAddon);
    // OSC 52: programs may *write* the clipboard (Claude's copy), but never read it silently.
    term.loadAddon(new ClipboardAddon(undefined, {
      readText: () => Promise.resolve(''),
      writeText: (_sel: unknown, text: string) => { recordCopy(text, 'terminal'); return navigator.clipboard?.writeText(text) ?? Promise.resolve(); },
    } as unknown as ConstructorParameters<typeof ClipboardAddon>[1]));
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = '11';
    term.loadAddon(new WebLinksAddon((ev, uri) => {
      ev.preventDefault();
      const st = settingsRef.current;
      openLink(uri, st?.hostname || location.hostname, st?.linkTarget ?? 'window');
    }));
    term.open(host);
    term.textarea?.addEventListener('focus', () => registerRef.current());
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => webgl.dispose()); // falls back to the DOM renderer
      term.loadAddon(webgl);
    } catch { /* no WebGL: DOM renderer */ }

    // File paths → Files panel.
    const linkProvider: IDisposable = term.registerLinkProvider({
      provideLinks(y, cb) {
        const line = term.buffer.active.getLine(y - 1)?.translateToString(true) ?? '';
        const links: ILink[] = findPaths(line).map((h) => ({
          text: h.text,
          range: { start: { x: h.start + 1, y }, end: { x: h.end, y } },
          decorations: { underline: true, pointerCursor: true },
          activate: () => {
            const sess = useApp.getState().sessions.find((x) => x.tmux === tmux);
            publish({ t: 'open-file', project: sess?.cwd ?? '', path: h.path, line: h.line });
            openPanel('files', { cwd: sess?.cwd, path: h.path, line: h.line });
          },
        }));
        cb(links.length ? links : undefined);
      },
    });

    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return true;
      const k = e.key.toLowerCase();
      const act = termKeyAction(e, ctrlVOf(settingsRef.current?.terminalCtrlV));
      if (act === 'copy') { void copySelection(); return false; }
      // Ctrl+V (unless Settings sends it to the program): xterm leaves the key alone and the browser pastes, as Windows
      // Terminal does. Its paste event goes the way every paste here goes (onPaste below): an image is uploaded, huge text
      // goes through tmux, the rest is typed by xterm, bracketed when the program asked for that. No clipboard permission
      // is needed for it.
      if (act === 'paste') return false;
      // Ctrl+Shift+V: Chrome and Edge make it "paste as plain text", whose paste event has no picture. So the browser's
      // paste is stopped here (it would paste a second time otherwise) and the clipboard is read from script instead,
      // pictures included, as before 2026-11-09.
      if (act === 'paste-read') { e.preventDefault(); void pasteFromClipboard(); return false; }
      if (act === 'search') { setSearch(''); return false; }
      if (embedded && e.ctrlKey && (k === '=' || k === '+' || k === '-' || k === '0')) return false; // the window header owns text size
      if (e.ctrlKey && (k === '=' || k === '+')) { setFontSize((f) => Math.min(32, (f || Math.round((term.options.fontSize ?? 14) / zRef.current)) + 1)); return false; }
      if (e.ctrlKey && k === '-') { setFontSize((f) => Math.max(8, (f || Math.round((term.options.fontSize ?? 14) / zRef.current)) - 1)); return false; }
      if (e.ctrlKey && k === '0') { setFontSize(0); return false; }
      return true;
    });

    term.onSelectionChange(() => {
      if (settingsRef.current?.copyOnSelect === false) return;
      const sel = term.getSelection();
      if (sel) { if (!searching.current) recordSelection(sel); navigator.clipboard?.writeText(sel).catch(() => undefined); } // search matches aren't copies
    });
    // Not every byte xterm sends is the owner's (mouse moves, answers to the program's queries): real use claims the size
    // from the keys and clicks themselves (onUse below).
    term.onData(send);
    term.onBinary(send);

    // Native paste events (Ctrl+V / middle click / browser menu): images upload, big text via tmux.
    const onPaste = (e: ClipboardEvent) => {
      const dt = e.clipboardData;
      if (!dt) return;
      const img = [...dt.items].find((i) => i.kind === 'file' && i.type.startsWith('image/'));
      if (img) { e.preventDefault(); e.stopPropagation(); const f = img.getAsFile(); if (f) void uploadImage(f); return; }
      const text = dt.getData('text/plain');
      if (text.length > LARGE_PASTE) { e.preventDefault(); e.stopPropagation(); void pasteText(text); }
    };
    host.addEventListener('paste', onPaste, true);
    const onDrop = (e: DragEvent) => {
      charge.use();
      const files = [...(e.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith('image/'));
      if (!files.length) return;
      e.preventDefault();
      files.forEach((f) => void uploadImage(f));
    };
    const onDragOver = (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); };
    host.addEventListener('drop', onDrop);
    host.addEventListener('dragover', onDragOver);
    const onContext = (e: MouseEvent) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); };
    host.addEventListener('contextmenu', onContext);

    // Connection with automatic reconnect (the tmux session keeps running regardless).
    let closed = false;
    let retry = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    /** What fits in this window right now (null while hidden). */
    const fitSize = (): Cells | null => {
      if (!host.offsetWidth || !host.offsetHeight) return null;
      try {
        const d = fit.proposeDimensions();
        if (!(d && d.cols > 0 && d.rows > 0)) return null;
        // The addon takes the host's top padding for room (sizing.ts fitInside): the rows are held to its content height.
        const cs = getComputedStyle(host); // border-box: its height includes its padding
        return fitInside({ cols: d.cols, rows: d.rows }, parseFloat(cs.height) - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom), rowHeight(term));
      } catch { return null; }
    };
    /**
     * Draw at tmux's size, never at this window's own when they differ: tmux's lines drawn into fewer columns wrap into
     * garbage (a tablet showing the PC's 225 columns in 49). Bigger than the window, it is scaled down from the
     * top left, made 1/scale as big first so the scaled terminal fills the window exactly.
     */
    const draw = () => {
      const p = charge.plan();
      if (p.size && (p.size.cols !== term.cols || p.size.rows !== term.rows)) term.resize(p.size.cols, p.size.rows);
      const el = term.element;
      if (el) {
        const scaled = p.scale < 1;
        el.style.transform = scaled ? `scale(${p.scale})` : '';
        el.style.transformOrigin = scaled ? '0 0' : '';
        el.style.width = scaled ? `${100 / p.scale}%` : '';
        el.style.height = scaled ? `${100 / p.scale}%` : '';
      }
      setFitHere(p.fitHere);
    };
    /** This window changed size (a resize, a rotation, a text size, its worksheet tab shown again): tmux hears of it only from the terminal in charge. */
    const refit = () => { charge.refit(fitSize(), questionRef.current && keyboardUp()); draw(); };
    refitRef.current = refit;
    const tab = tabId();
    const connect = () => {
      // A hidden terminal (a worksheet in the background) must not attach at a default 80×24: it waits until it is shown.
      const f = fitSize();
      if (!f) { retryTimer = setTimeout(connect, 500); return; }
      const { lead, claim } = charge.connecting(f);
      charge.refit(f, questionRef.current && keyboardUp());
      draw(); // until tmux says its size: at what fits here
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const at = charge.wants(f) ?? f;
      const ws = new WebSocket(`${proto}//${location.host}/ws/term?id=${encodeURIComponent(tmux)}&cols=${at.cols}&rows=${at.rows}&tab=${encodeURIComponent(tab)}${lead ? '&lead=1' : ''}${claim ? '&claim=1' : ''}`);
      wsRef.current = ws;
      setConn('connecting');
      ws.onopen = () => { retry = 0; setConn('open'); term.reset(); };
      ws.onmessage = (m) => {
        if (typeof m.data !== 'string') { term.write(new Uint8Array(m.data)); return; }
        // Every frame is typed: 'o' = terminal output, 'c' = JSON control (never in-band in the output stream).
        if (m.data[0] === 'o') { term.write(m.data.slice(1)); return; }
        if (m.data[0] === 'c') {
          // Control frame: tmux's size, or whether this terminal is the one in charge of it.
          try {
            const c = JSON.parse(m.data.slice(1)) as { t: string; cols?: number; rows?: number; mine?: boolean };
            if (c.t === 'size' && c.cols && c.rows) charge.size(c.cols, c.rows);
            else if (c.t === 'charge') { charge.charge(c.mine === true); saveLead(tmux, charge.mine); }
            else return;
            draw();
          } catch { /* ignore */ }
        }
      };
      ws.onclose = (ev) => {
        if (closed) return;
        if (ev.code === 4404) { setConn('gone'); return; }
        // The session runs on another box: its live terminal isn't available yet (server ws.ts › TERM_ON_BOX). Final, like
        // 4404, but the session goes on: the Conversation window still reaches it.
        if (ev.code === TERM_ON_BOX) { setConn('onbox'); return; }
        setConn('closed');
        retry = Math.min(retry + 1, 5);
        retryTimer = setTimeout(connect, 400 * 2 ** retry);
      };
    };
    connect();

    const ro = new ResizeObserver(refit);
    ro.observe(host);
    // Real use takes charge of the size: a key or a click or tap in this terminal. Not a refit, a reload, another
    // device's activity, the program's own traffic, or its window coming to the front (only
    // typing or a tap; waking the tablet used to take the size from the PC).
    // Typing stops a glide that is still going (it would go on scrolling a program while it takes the keys).
    const onUse = () => { swipeRef.current?.stop(); charge.use(); };
    host.addEventListener('keydown', onUse, true);
    // A finger's touch isn't use yet: it may be a swipe, which only scrolls (2026-11-01). It is use once it ends as a tap.
    // A pen too: Chrome sends a stylus's touches as touch events, so its swipes scroll and its taps are taps.
    // A pen's tap counts at its click instead, where no touch events came for it (a pen on a desktop); a swipe has no click.
    let lastPointer = '';
    const onPointer = (e: PointerEvent) => { lastPointer = e.pointerType; if (e.pointerType !== 'touch' && e.pointerType !== 'pen') charge.use(); };
    const onPenClick = () => { if (lastPointer === 'pen') charge.use(); };
    host.addEventListener('click', onPenClick);
    host.addEventListener('pointerdown', onPointer, true);
    host.addEventListener('beforeinput', onUse, true); // phone and tablet keyboards
    // One finger swipes the history up and down (touchScroll.ts); over the scaled-down view's cover too, so it sits on
    // the box around both. The row's height is what shows on screen (zoom and scale included), in the touch's pixels.
    const zoomBox = zoomRef.current ?? host;
    const swipe = attachTouchScroll(zoomBox, {
      // xterm's own history, or what the mouse wheel does where the program scrolls itself (programScrolls).
      scroll: (n, at) => { if (wheelToProgram(term)) wheelLines(term, n, at); else if (!programScrolls(term)) term.scrollLines(n); },
      rowPx: () => { const scr = term.element?.querySelector('.xterm-screen'); return scr && term.rows ? scr.getBoundingClientRect().height / term.rows : NaN; },
      onTap: () => charge.use(),
      // Fit here has its own click; a finger on xterm's scrollbar drags the scrollbar.
      ignore: (target) => !!target.closest('.term-fit, .xterm-scrollable-element > .scrollbar'),
    });
    swipeRef.current = swipe;
    const atBottom = () => { const b = term.buffer.active; setScrolledBack(b.type === 'normal' && b.viewportY < b.baseY); };
    const scrollWatch = term.onScroll(atBottom);
    const bufferWatch = term.buffer.onBufferChange(atBottom);
    // Its window coming to the front only measures again: it may have changed size while it was in the background.
    const onFront = () => { if (document.visibilityState === 'visible' && fitSize()) refit(); };
    window.addEventListener('focus', onFront);
    document.addEventListener('visibilitychange', onFront);
    const onFocus = () => useApp.getState().setActiveTmux(tmux);
    host.addEventListener('focusin', onFocus);
    useApp.getState().setActiveTmux(tmux);
    if (localStorage.getItem('cw-e2e') === '1') (window as unknown as Record<string, unknown>).__cwTerm = term; // e2e hook only

    return () => {
      closed = true;
      clearTimeout(retryTimer);
      ro.disconnect();
      linkProvider.dispose();
      host.removeEventListener('paste', onPaste, true);
      host.removeEventListener('drop', onDrop);
      host.removeEventListener('dragover', onDragOver);
      host.removeEventListener('contextmenu', onContext);
      host.removeEventListener('focusin', onFocus);
      host.removeEventListener('keydown', onUse, true);
      host.removeEventListener('pointerdown', onPointer, true);
      host.removeEventListener('click', onPenClick);
      swipe.detach();
      swipeRef.current = null;
      scrollWatch.dispose();
      bufferWatch.dispose();
      host.removeEventListener('beforeinput', onUse, true);
      window.removeEventListener('focus', onFront);
      document.removeEventListener('visibilitychange', onFront);
      refitRef.current = null;
      chargeRef.current = null;
      wsRef.current?.close();
      term.dispose();
    };
  }, [tmux]);

  // Live font and theme changes.
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.fontSize = (fontSize || Math.round((settings?.fontSize || 14) * fontScale)) * z;
    if (settings?.fontFamily) term.options.fontFamily = settings.fontFamily;
    term.options.theme = settings?.theme === 'light' ? LIGHT : DARK;
    if (!embedded) localStorage.setItem('cw-term-font', String(fontSize));
    // Another text size fits another number of cells: measured now, and again once xterm has drawn with it.
    refitRef.current?.();
    const later = requestAnimationFrame(() => refitRef.current?.());
    return () => cancelAnimationFrame(later);
  }, [fontSize, fontScale, z, settings?.fontSize, settings?.fontFamily, settings?.theme]);

  // The question closed, or came, with the keyboard up: what the session should be has changed.
  useEffect(() => { refitRef.current?.(); }, [questionOpen]);

  // A tap focuses the terminal's hidden text box, and on a touch screen that brings up the keyboard: inputmode none stops it.
  useEffect(() => {
    if (touch) termRef.current?.textarea?.setAttribute('inputmode', typing ? 'text' : 'none');
  }, [touch, typing, tmux]);
  // The keyboard closed some other way (the tablet's own button): the next tap mustn't bring it back.
  useEffect(() => {
    if (!touch || !typing) return;
    const vv = window.visualViewport;
    let seen = false;
    const h = () => { if (keyboardUp()) seen = true; else if (seen) setTyping(false); };
    vv?.addEventListener('resize', h);
    return () => vv?.removeEventListener('resize', h);
  }, [touch, typing]);
  const pressKey = (k: TouchKey) => {
    const term = termRef.current;
    if (!term) return;
    swipeRef.current?.stop();
    chargeRef.current?.use(); // a key pressed here is typing in this terminal
    send(keyBytes(k, term.modes.applicationCursorKeysMode));
  };
  /**
   * Page up, Page down, Bottom: they scroll, so they take no size (sizing.ts). xterm's history moves; a program that
   * scrolls itself (programScrolls: Claude Code full screen) gets its own keys for it, the ones it names on its screen
   * ("scroll with PgUp/PgDn", "Jump to bottom (ctrl+End)").
   */
  const pressView = (k: ViewKey) => {
    const term = termRef.current;
    if (!term) return;
    swipeRef.current?.stop(); // a glide still going would carry the view on past the key
    if (programScrolls(term)) { send(VIEW_KEY_BYTES[k]); return; }
    if (k === 'PageUp') term.scrollPages(-1);
    else if (k === 'PageDown') term.scrollPages(1);
    else term.scrollToBottom();
  };
  const toggleKeyboard = () => {
    const ta = termRef.current?.textarea;
    if (!ta) return;
    ta.setAttribute('inputmode', typing ? 'none' : 'text');
    ta.blur();
    if (!typing) ta.focus(); // inside this press, or the browser won't open the keyboard
    setTyping(!typing);
  };

  const exportScrollback = () => { window.location.href = `/api/sessions/${encodeURIComponent(tmux)}/scrollback`; };

  const items: MenuItem[] = [
    { label: 'Copy', kbd: 'Ctrl+Shift+C', run: () => void copySelection(), disabled: !termRef.current?.hasSelection() },
    { label: 'Paste', kbd: ctrlVOf(settings?.terminalCtrlV) === 'paste' ? 'Ctrl+V' : 'Ctrl+Shift+V', run: () => void pasteFromClipboard() },
    { label: 'Paste as plain text', run: () => void pasteFromClipboard(true) },
    ...(clipboardAvailable() ? [{ label: 'Clipboard history…', run: () => { const m = menu; registerPasteTarget(); openClipboard(m ? { x: m.x, y: m.y } : undefined); } }] : []),
    { label: 'Select all', run: () => termRef.current?.selectAll() },
    'sep',
    { label: 'Search…', kbd: 'Ctrl+Shift+F', run: () => setSearch('') },
    { label: 'Clear screen', run: () => termRef.current?.clear() },
    { label: 'Export scrollback', run: exportScrollback },
    ...(embedded ? [] : ['sep' as const]),
    ...(embedded ? [] : [{ label: 'Larger text', kbd: 'Ctrl+=', run: () => setFontSize((f) => Math.min(32, (f || 14) + 1)) },
    { label: 'Smaller text', kbd: 'Ctrl+-', run: () => setFontSize((f) => Math.max(8, (f || 14) - 1)) }]), // the window header owns text size when embedded
  ];

  return (
    <div className="panel terminal-panel" data-tmux={tmux}>
      {!embedded && <div className="panel-toolbar term-toolbar">
        {session && <StatusPill status={session.status} />}
        <span className="ellipsis grow muted" title={session?.activity}>
          <strong style={{ color: 'var(--fg)' }}>{tmux}</strong>{session ? ` · ${session.model ?? ''} · ${session.permissionMode ?? ''} · ${session.needs?.message ?? session.activity}` : ''}
        </span>
        {conn !== 'open' && <span data-testid="term-conn" className={`status ${conn === 'gone' ? 'failed' : conn === 'onbox' ? 'idle' : 'needs_input'}`}>{conn === 'gone' ? 'Session ended' : conn === 'onbox' ? TERM_ON_BOX_TEXT : conn === 'closed' ? 'Reconnecting…' : 'Connecting…'}</span>}
        <button className="btn sm ghost" title="Search scrollback (Ctrl+Shift+F)" onClick={() => setSearch('')}>🔍</button>
        <button className="btn sm ghost" title="Smaller text" onClick={() => setFontSize((f) => Math.max(8, (f || settings?.fontSize || 14) - 1))}>A−</button>
        <button className="btn sm ghost" title="Larger text" onClick={() => setFontSize((f) => Math.min(32, (f || settings?.fontSize || 14) + 1))}>A+</button>
        <button className="btn sm ghost" title="Download scrollback as a text file" onClick={exportScrollback}>⭳</button>
        <button className="btn sm ghost" title="Attach or upload an image" onClick={() => {
          const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*';
          i.onchange = () => i.files?.[0] && void uploadImage(i.files[0]); i.click();
        }}>🖼</button>
        <button className="btn sm ghost danger" title="End this session (kills the tmux session)" onClick={() => {
          if (confirm(`End ${tmux}? Claude Code will be stopped.`)) void api(`/api/sessions/${tmux}`, { method: 'DELETE' });
        }}>✕</button>
      </div>}
      {search !== null && (
        <div className="term-search row">
          <input autoFocus placeholder="Find in scrollback" value={search} onChange={(e) => { setSearch(e.target.value); find(() => searchRef.current?.findNext(e.target.value, { incremental: true })); }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { if (e.shiftKey) find(() => searchRef.current?.findPrevious(search)); else find(() => searchRef.current?.findNext(search)); }
              if (e.key === 'Escape') { setSearch(null); searchRef.current?.clearDecorations(); termRef.current?.focus(); }
            }} />
          <button className="btn sm" onClick={() => find(() => searchRef.current?.findPrevious(search))}>↑</button>
          <button className="btn sm" onClick={() => find(() => searchRef.current?.findNext(search))}>↓</button>
          <button className="btn sm ghost" onClick={() => { setSearch(null); searchRef.current?.clearDecorations(); }}>✕</button>
        </div>
      )}
      {session && isSigninSession(session) && conn === 'open' && <SigninHelper tmux={tmux} />}
      <div className="term-zoom" ref={zoomRef}>
        {/* Chrome resolves percentages inside a zoomed element in its own units: 100% fills the box at any zoom. */}
        <div className="term-host" ref={hostRef} onClick={() => termRef.current?.focus()} style={{ zoom: 1 / z, width: '100%', height: '100%' } as React.CSSProperties} />
        {fitHere && <>
          {/* Drawn at another screen's size (scaled, where xterm would place a click wrongly): a click or tap takes the size for this window. */}
          <div className="term-cover" data-testid="term-cover" aria-hidden="true" onClick={() => { chargeRef.current?.use(); termRef.current?.focus(); }} onContextMenu={(e) => e.preventDefault()} />
          <div className="term-fit">
            <span>Sized for another screen</span>
            <button className="btn sm primary" title="Make the terminal fit this window (the other screen then shows it scaled to fit)" onClick={() => chargeRef.current?.claim()}>Fit here</button>
          </div>
        </>}
      </div>
      {touch && <TouchKeys onKey={pressKey} onView={pressView} scrolledBack={scrolledBack} keyboard={typing} onKeyboard={toggleKeyboard} connected={conn === 'open'} />}
      {!embedded && <QuickBar tmux={tmux} session={session} />}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => { setMenu(null); termRef.current?.focus(); }} />}
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}
