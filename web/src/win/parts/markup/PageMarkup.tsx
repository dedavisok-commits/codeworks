import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, MessageBar, MessageBarActions, MessageBarBody, Spinner, Text, Textarea, ToggleButton, Tooltip, tokens } from '@fluentui/react-components';
import { Pen20Regular, Highlight20Regular, NoteAdd20Regular, ArrowUndo20Regular, Delete20Regular, Dismiss20Regular, Send20Filled, ArrowDown20Regular, Checkmark16Regular, Delete16Regular } from '@fluentui/react-icons';
import { api, ApiError } from '../../../lib/api';
import { useApp } from '../../../store/app';
import MicButton from '../MicButton';
import { loadPicture } from './render';
import { burnSheet } from './pageRender';
import { clearMarkup, flushMarkup, loadMarkup, markupKey, onMarkupSaveResult, saveMarkup, type SavedRun } from './markupStore';
import {
  EMPTY_SHEET, addNote, addStroke, commit, drawSheet, drawStroke, edit, isMarked, markerRadius, moveNote, newNoteId, noteAt, noteNumber, removeNote,
  setNoteText, sheetSummary, undo, MARKER_COLOR, type History, type PageTool, type Sheet, type SheetDraw, type Stroke,
} from './pageSheet';
import { pointOnPicture, type Pt } from './logic';

/**
 * Mark up a page: over the Browser window's page, a frozen, lossless picture of what it shows, to
 * draw on before it goes to Claude: a red pen for circling, a yellow highlighter, and numbered notes placed at a spot,
 * any number of each. **Send to Claude** burns the drawings and the numbered markers into the picture, saves it in the
 * session's uploads folder and puts a message listing the page and the notes by number in the message box (as Pick's
 * message goes there). **Next page** does the same for this page and then moves the page on (the next page picture of a
 * document shown as page images, else one screen down) and freezes it, numbering the notes from 1 again, so a long
 * document is marked page by page. Server side: server/src/routes/pageMarkup.ts.
 *
 * It survives a restart of CodeWorks: the picture and the marks are kept in this browser after every change
 * (markupStore.ts) and put back when the window opens again, a reload included; drawing never waits for the server; a
 * Send or Next page that can't reach CodeWorks waits and goes as soon as it is back; a picture the server lost is put back
 * from this window's copy.
 */

/** A frozen picture, as POST /api/browser/markup/freeze answers. */
interface Frozen { token: string; width: number; height: number; url: string; title: string; place: { n: number; of: number } | null; at?: number }

const TOOLS: Array<{ id: PageTool; label: string; hint: string; icon: JSX.Element; color: string }> = [
  { id: 'pen', label: 'Red pen', hint: 'Draw freehand in red: circle what should change', icon: <Pen20Regular />, color: '#ef1c1c' },
  { id: 'highlight', label: 'Highlighter', hint: 'A wide yellow stroke: drag over words to highlight them', icon: <Highlight20Regular />, color: '#ca8a04' },
  { id: 'note', label: 'Note', hint: 'Click a spot: a numbered marker goes there with a box for what should change', icon: <NoteAdd20Regular />, color: MARKER_COLOR },
];

type Drag = { kind: 'stroke'; stroke: Stroke } | { kind: 'note'; id: string; before: Sheet; from: Pt; moved: boolean } | null;

export interface PageMarkupProps {
  sessionId: string;
  winId: string;
  /** Put the message in the session's message box (never sent); throws when it can't. */
  toMessageBox(text: string): Promise<void>;
  /** Markup closed; `note`: what to tell the owner in the Browser window. */
  onClose(note?: { intent: 'success' | 'info' | 'error'; text: string }): void;
}

/** Time limits of the requests (a hung one must not hold a Send or Next page for ever): after it the page waits and tries again. */
const SEND_LIMIT_MS = 30_000;
const NEXT_LIMIT_MS = 75_000;
/** While a Send or Next page can't reach CodeWorks it tries again this often, and at once when the hub connection is back. */
const RETRY_MS = 3_000;
/** How long Next page waits for the browser to start again before it says so (the window's tab may never come back). */
const STARTING_LIMIT_MS = 60_000;
// Next page's own limit is longer than the longest CodeWorks takes for one move (opening the page again 25 s + finding its page picture
// 8 s + the move about 27 s: server/src/routes/pageMarkup.ts), so a retry never meets a move still running.

/** CodeWorks can't be reached (it is restarting, the network is down, the request hung): not an answer to what was asked. */
export function isUnreachable(e: unknown): boolean {
  if (e instanceof ApiError) return e.status === 502 || e.status === 503 || e.status === 504;
  const name = (e as { name?: string } | null)?.name;
  // fetch's own network failure is a TypeError ("Failed to fetch" in Chrome, "NetworkError…" in Firefox, "Load failed" in Safari).
  return name === 'AbortError' || name === 'TimeoutError' || (e instanceof TypeError && /fetch|network|load failed/i.test(e.message));
}

/** CodeWorks is still busy with this window's last page or other pictures (429): not an answer either, ask again. */
const isBusy = (e: unknown) => e instanceof ApiError && e.status === 429;

/** An id for one request (a send, a move), made here so a repeat of it can be told from a new one. */
function newId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  return c?.randomUUID ? c.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** What POST /api/browser/markup/picture holds, as bytes to keep: the window's own copy of the frozen picture. */
async function pictureBytes(sessionId: string, winId: string, token: string, signal?: AbortSignal): Promise<Blob> {
  const res = await api<{ blob(): Promise<Blob> }>(`/api/browser/markup/picture?${new URLSearchParams({ session: sessionId, win: winId, token })}`, { raw: true, ...(signal ? { signal } : {}) });
  return res.blob();
}

export default function PageMarkup({ sessionId, winId, toMessageBox, onClose }: PageMarkupProps) {
  const key = markupKey(sessionId, winId);
  const [frozen, setFrozenState] = useState<Frozen | null>(null);
  const [img, setImgState] = useState<HTMLImageElement | null>(null);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState<'' | 'freeze' | 'send' | 'next'>('freeze');
  const [tool, setTool] = useState<PageTool>('pen');
  const [hist, setHist] = useState<History>({ past: [], now: EMPTY_SHEET });
  // What the request handlers read after an await (a render in between has changed the state they started with).
  const histRef = useRef(hist); histRef.current = hist;
  const frozenRef = useRef<Frozen | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const blobRef = useRef<Blob | null>(null); // this window's own copy of the frozen picture (kept, and sent again when the server lost it)
  const setFrozen = (f: Frozen | null) => { frozenRef.current = f; setFrozenState(f); };
  const setImg = (i: HTMLImageElement | null) => { imgRef.current = i; setImgState(i); };
  // The drag under way: in a ref for the pointer handlers (several moves can come before React draws again), and in
  // state only so the stroke being drawn shows.
  const dragRef = useRef<Drag>(null);
  const [drag, setDragState] = useState<Drag>(null);
  const setDrag = (d: Drag) => { dragRef.current = d; setDragState(d); };
  const [openNote, setOpenNote] = useState<string | null>(null);
  // Pages sent in this markup (Next page and Send to Claude) and the page being marked (1 first).
  const [sheetNo, setSheetNo] = useState(1);
  const [sent, setSent] = useState(0);
  const sheetNoRef = useRef(1); sheetNoRef.current = sheetNo;
  const sentRef = useRef(0);
  const setSentTo = (n: number) => { sentRef.current = n; setSent(n); };
  const [asking, setAsking] = useState(false);
  // A page's message that couldn't go in the message box: kept to try again or copy.
  const [unsent, setUnsent] = useState<{ text: string; why: string } | null>(null);
  const unsentRef = useRef(unsent); unsentRef.current = unsent;
  // The browser could not keep the markup (its storage is full, or blocked): a reload would lose it.
  const [saveWarn, setSaveWarn] = useState(false);
  // A Send or Next page waiting for CodeWorks to be reachable again, and the state of the one under way.
  const [queued, setQueued] = useState<null | 'send' | 'next'>(null);
  const [tries, setTries] = useState(0); // counts the failed tries, so each one starts the wait for the next (a failure as quick as the try itself shows no change of `busy`)
  const [starting, setStarting] = useState(false); // ...and it is the browser it waits for, not CodeWorks
  useEffect(() => { if (!queued) { setStarting(false); run.current.startingSince = 0; } }, [queued]);
  const run = useRef({ gen: 0, going: false, ctrl: null as AbortController | null, pageSent: false, ids: {} as SavedRun & { last?: boolean }, result: null as null | { moved: 'picture' | 'screen' | 'last'; reopened?: boolean }, startingSince: 0 });
  const closed = useRef(false);
  const dead = useRef(false); // this window is gone (its component unmounted): nothing it still has under way may be sent or written
  const retrying = useRef(false); // a message to the message box is on its way: a second try waits for it
  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const [room, setRoom] = useState({ w: 0, h: 0 });
  const sheet = hist.now;
  const connected = useApp((s) => s.connected);

  /** Everything about this markup into the store now (the memory copy at once, the database a moment later). */
  const persist = (over: { hist?: History; sent?: number; unsent?: { text: string; why: string } | null } = {}) => {
    const f = frozenRef.current, b = blobRef.current;
    if (closed.current || dead.current || !f || !b || !imgRef.current) return;
    const u = 'unsent' in over ? over.unsent : unsentRef.current;
    const ids = run.current.ids;
    saveMarkup(key, {
      frozen: f, picture: b, hist: over.hist ?? histRef.current, sheetNo: sheetNoRef.current, sent: over.sent ?? sentRef.current,
      ...(u ? { unsent: u } : {}), run: { sendId: ids.sendId, sendSheet: ids.sendSheet, moveId: ids.moveId, moved: ids.moved, last: ids.last },
    });
  };

  const pageLabel = (f: Frozen | null, no: number) => (f?.place ? `page ${f.place.n} of ${f.place.of}` : `screen ${no}`);

  /** Freeze what the window shows now and load it to draw on; a fresh sheet. */
  const freeze = async () => {
    const gen = run.current.gen;
    setBusy('freeze'); setError('');
    run.current.pageSent = false;
    try {
      // A picture asked for while CodeWorks is down is given up after a while, instead of a spinner that never ends.
      const f = await limited(SEND_LIMIT_MS, (signal) => api<Frozen>('/api/browser/markup/freeze', { body: { session: sessionId, win: winId }, signal }), gen);
      // The window keeps its own copy of the picture: it is what is saved, and what the server gets back if it loses it.
      const blob = await limited(SEND_LIMIT_MS, (signal) => pictureBytes(sessionId, winId, f.token, signal), gen);
      const pic = await loadPicture(blob);
      guard(gen);
      blobRef.current = blob;
      // A new page: nothing of the last one's requests carries over. (Until the new picture is here the old page, and
      // that the tab already moved on from it, is what the store keeps.)
      run.current.ids = {}; run.current.result = null;
      setFrozen(f); setImg(pic);
      setHist({ past: [], now: EMPTY_SHEET }); setOpenNote(null); setDrag(null);
    } catch (e) {
      if (gen !== run.current.gen) return; // the window went away, or was closed, meanwhile
      // No picture of what the window shows now: the old one goes too (after Next page it is the page before), so
      // Try again takes this page instead of marking the wrong one.
      blobRef.current = null;
      setFrozen(null); setImg(null); setHist({ past: [], now: EMPTY_SHEET }); setOpenNote(null); setDrag(null);
      setError(isUnreachable(e) ? "CodeWorks can't be reached right now. Try again in a moment." : (e as Error).message);
    } finally { if (gen === run.current.gen) setBusy(''); }
  };
  // Once, when it opens: this window's markup put back where it was left, else a new picture of the page.
  useEffect(() => {
    let off = false;
    dead.current = false;
    void (async () => {
      const saved = await loadMarkup(key).catch(() => null);
      if (off) return;
      if (saved) {
        try {
          const pic = await loadPicture(saved.picture);
          if (off) return;
          blobRef.current = saved.picture;
          setFrozen(saved.frozen); setImg(pic);
          setHist(saved.hist); setSheetNo(saved.sheetNo); sheetNoRef.current = saved.sheetNo; setSentTo(saved.sent);
          run.current.ids = { ...saved.run };
          setBusy('');
          if (saved.unsent) { setUnsent(saved.unsent); unsentRef.current = saved.unsent; void retryUnsent(); }
          if (saved.run?.moved && !isMarked(saved.hist.now)) {
            // The tab had already moved on when the window went away, and nothing is marked on this page: the next page is the one to mark.
            if (saved.run.last) { finish({ intent: 'success', text: `That was the last page. ${sentText()}` }); return; }
            setSheetNo(saved.sheetNo + 1); sheetNoRef.current = saved.sheetNo + 1;
            await freeze();
            return;
          }
          setInfo(`Your markup was put back where you left off (${pageLabel(saved.frozen, saved.sheetNo)}).${saved.run?.moved ? ' The browser had already moved on to the next page.' : ''}`);
          return;
        } catch { clearMarkup(key); /* the saved picture can't be opened: a new one is taken below */ }
      }
      if (!off) await freeze();
    })();
    root.current?.focus();
    // Gone (a switch of worksheet, a reload): the request under way is given up, so it can't land after a new window took over
    // (what it had done is already in the store), and what waits to be written is written.
    return () => { off = true; dead.current = true; run.current.gen++; run.current.ctrl?.abort(); void flushMarkup(key); };
  }, []);
  useEffect(() => onMarkupSaveResult((ok) => setSaveWarn(!ok)), []);

  // Every change is saved (a moment later, see markupStore): a restart of CodeWorks, a reload or a switch of worksheet
  // finds the markup where it was.
  useEffect(() => {
    persist();
  }, [frozen, img, hist, sheetNo, sent, unsent]);

  // The room the picture has: as large as fits, never cut off; drawn on in its own pixels.
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => setRoom({ w: el.clientWidth - 12, h: el.clientHeight - 12 });
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [img]);
  const W = img?.naturalWidth ?? 0, H = img?.naturalHeight ?? 0;
  const scale = W && H && room.w > 0 && room.h > 0 ? Math.min(room.w / W, room.h / H, 3) : 1;

  // Drawn sharp on a high-density screen (the tablet): the canvas has the screen's own pixels.
  const dpr = typeof window !== 'undefined' && window.devicePixelRatio > 0 ? Math.min(window.devicePixelRatio, 3) : 1;
  // The picture with the marks already made, drawn once per change of the sheet; a stroke being drawn goes over it.
  // One canvas, drawn again only when what shows on the picture changes: typing a note's words changes nothing on it.
  const baseCanvas = useRef<HTMLCanvasElement | null>(null);
  const strokes = sheet.strokes; // the same array while only a note's words change
  const markers = JSON.stringify(sheet.notes.map((n) => [n.at.x, n.at.y]));
  const base = useMemo(() => {
    if (!img || !W) return null;
    const c = baseCanvas.current ?? (baseCanvas.current = document.createElement('canvas'));
    c.width = Math.max(1, Math.round(W * scale * dpr));
    c.height = Math.max(1, Math.round(H * scale * dpr));
    const g = c.getContext('2d');
    if (!g) return null;
    g.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);
    g.drawImage(img, 0, 0);
    drawSheet(g as unknown as SheetDraw, sheet, W, H);
    return { c, strokes, markers };
  }, [img, strokes, markers, scale, dpr, W, H]);
  useEffect(() => {
    const c = cv.current;
    if (!c || !base) return;
    if (c.width !== base.c.width || c.height !== base.c.height) { c.width = base.c.width; c.height = base.c.height; }
    const g = c.getContext('2d');
    if (!g) return;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(base.c, 0, 0);
    if (drag?.kind === 'stroke') { g.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0); drawStroke(g as unknown as SheetDraw, drag.stroke, W, H); }
  }, [base, drag, scale, dpr, W, H]);

  /** Where the pointer is, in the picture's pixels (the window may be zoomed: the box on screen is the measure). */
  const at = (e: { clientX: number; clientY: number }): Pt => pointOnPicture(e, cv.current!.getBoundingClientRect(), W, H);
  // Drawing never waits for the server: a Send or Next page under way, or waiting for CodeWorks, doesn't stop it. Only a
  // picture still being taken does (the new one replaces the sheet).
  const down = (e: React.PointerEvent) => {
    if (!img || e.button !== 0 || busy === 'freeze') return;
    const p = at(e);
    (e.target as Element).setPointerCapture?.(e.pointerId);
    const hit = noteAt(sheet, p, W, H);
    if (hit) { setDrag({ kind: 'note', id: hit, before: sheet, from: p, moved: false }); return; }
    if (tool === 'note') {
      e.preventDefault(); // the click must not take the focus off the note box it opens
      const id = newNoteId();
      setHist((h) => commit(h, addNote(h.now, { id, at: p, text: '' })));
      setOpenNote(id);
      return;
    }
    setOpenNote(null);
    setDrag({ kind: 'stroke', stroke: { kind: tool, pts: [p] } });
  };
  const move = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    const p = at(e);
    if (drag.kind === 'stroke') setDrag({ ...drag, stroke: { ...drag.stroke, pts: [...drag.stroke.pts, p] } });
    else {
      const far = drag.moved || Math.hypot(p.x - drag.from.x, p.y - drag.from.y) > markerRadius(W, H) / 3;
      if (far) { setHist((h) => edit(h, moveNote(h.now, drag.id, p))); if (!drag.moved) setDrag({ ...drag, moved: true }); }
    }
  };
  const up = () => {
    const drag = dragRef.current;
    if (!drag) return;
    if (drag.kind === 'stroke') setHist((h) => commit(h, addStroke(h.now, drag.stroke)));
    else if (drag.moved) setHist((h) => ({ past: [...h.past, drag.before], now: h.now })); // one undo puts it back
    else setOpenNote(drag.id); // a click on a marker opens its note
    setDrag(null);
  };

  const doUndo = () => { if (busy === 'freeze') return; setHist(undo); setOpenNote(null); };
  const clear = () => { if (busy !== 'freeze' && isMarked(sheet)) { setHist((h) => commit(h, EMPTY_SHEET)); setOpenNote(null); } };
  const removeOpen = (id: string) => { setHist((h) => commit(h, removeNote(h.now, id))); setOpenNote(null); root.current?.focus(); };

  /** One request, given up after `ms` (it then fails as unreachable) or when Cancel drops the waiting page. */
  /** Stop what a window that was cancelled, closed or unmounted still has to do: nothing after that point is sent or written. */
  const guard = (gen: number) => {
    if (gen !== run.current.gen) throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
  };
  const limited = async <T,>(ms: number, fn: (signal: AbortSignal) => Promise<T>, gen = run.current.gen): Promise<T> => {
    guard(gen); // a request is not even started for a window that has gone
    const c = new AbortController();
    run.current.ctrl = c;
    const timer = setTimeout(() => c.abort(), ms);
    try { return await fn(c.signal); } finally { clearTimeout(timer); if (run.current.ctrl === c) run.current.ctrl = null; }
  };

  /** CodeWorks lost this window's frozen picture (it restarted): put the window's own copy back. The new token replaces the old. */
  const refreeze = async (f: Frozen, blob: Blob, gen: number): Promise<Frozen> => {
    const fd = new FormData();
    fd.append('session', sessionId); fd.append('win', winId); fd.append('url', f.url); fd.append('title', f.title);
    fd.append('place', f.place ? JSON.stringify(f.place) : '');
    fd.append('file', blob, 'page.png');
    const g = await limited(SEND_LIMIT_MS, (signal) => api<Frozen>('/api/browser/markup/refreeze', { body: fd, signal }), gen);
    guard(gen);
    const nf: Frozen = { ...g, at: f.at }; // `at` stays the first picture's: it tells when the browser last restarted
    setFrozen(nf);
    return nf;
  };

  /**
   * This page's picture and message to the message box. 'nothing': there was nothing marked. 'sent': it went. 'unsent': it
   * was saved but the message box refused. 'more': it went, but marks were made while it was going, so they stay.
   */
  const sendThis = async (gen: number): Promise<'nothing' | 'sent' | 'unsent' | 'more'> => {
    const snap = histRef.current.now;
    let f = frozenRef.current;
    const pic = imgRef.current, blob = blobRef.current;
    if (!pic || !f || !isMarked(snap)) return 'nothing';
    const png = await burnSheet(pic, snap);
    guard(gen); // the window may have gone, or Cancel been pressed, while the picture was being made
    const s = sheetSummary(snap);
    // The id of this send: a repeat of it (a slow upload that did finish, a window opened again in the middle) is answered
    // with the first answer and saves nothing more. Kept while the sheet is the same; a sheet that changed is another page.
    const ids = run.current.ids, sheetKey = JSON.stringify(snap);
    if (!ids.sendId || ids.sendSheet !== sheetKey) { ids.sendId = newId(); ids.sendSheet = sheetKey; }
    const sendId = ids.sendId;
    persist(); // the id is kept before the request goes: a window opened again in the middle asks with the same one
    const post = (token: string) => {
      const fd = new FormData();
      // The fields first: the server reads them before the picture.
      fd.append('session', sessionId); fd.append('win', winId); fd.append('token', token); fd.append('sheet', String(sheetNoRef.current)); fd.append('id', sendId);
      fd.append('notes', JSON.stringify(s.notes)); fd.append('pens', String(s.pens)); fd.append('highlights', String(s.highlights));
      fd.append('file', png, 'page.png');
      return limited(SEND_LIMIT_MS, (signal) => api<{ text: string; path: string }>('/api/browser/markup/send', { body: fd, signal }), gen);
    };
    let r: { text: string; path: string };
    try { r = await post(f.token); } catch (e) {
      // The server no longer has the picture (it restarted): its copy is put back from this window's own, and the page goes.
      if (e instanceof ApiError && e.code === 'gone' && blob) { f = await refreeze(f, blob, gen); r = await post(f.token); } else throw e;
    }
    guard(gen);
    // Saved: this sheet is done (its frozen picture is gone on the server), so it can't go twice. Marks made while it
    // was going are not in it: they stay. What happened is written to the store at once, from here and not from a render:
    // the window may be gone (a switch of worksheet) before it would draw again.
    const more = histRef.current.now !== snap;
    run.current.pageSent = true;
    delete ids.sendId; delete ids.sendSheet;
    const kept: History = more ? histRef.current : { past: [], now: EMPTY_SHEET };
    if (!more) { setHist(kept); setOpenNote(null); }
    persist({ hist: kept });
    try { await toMessageBox(r.text); } catch (e) {
      const u = { text: r.text, why: (e as Error).message };
      setUnsent(u); persist({ hist: kept, unsent: u });
      return 'unsent';
    }
    setSentTo(sentRef.current + 1);
    persist({ hist: kept, sent: sentRef.current });
    return more ? 'more' : 'sent';
  };

  /** Markup is over (closed, sent, or the last page): nothing is kept of it, and anything still waiting is dropped. */
  const finish = (note?: { intent: 'success' | 'info' | 'error'; text: string }) => {
    closed.current = true;
    run.current.gen++; run.current.ctrl?.abort();
    clearMarkup(key);
    onClose(note);
  };
  const sentText = () => `${sentRef.current} marked page${sentRef.current === 1 ? ' is' : 's are'} in the message box. Read it and press Send.`;
  const MORE = 'That page went to the message box, but you kept marking while it was going, so those marks were not in it. They are still here: press the button again to send the page with all its marks.';

  /** Send to Claude / Next page, and again each time it couldn't reach CodeWorks, until it goes or is cancelled. */
  const start = async (kind: 'send' | 'next', again = false) => {
    if (run.current.going) return;
    run.current.going = true;
    const gen = run.current.gen;
    setBusy(kind);
    if (!again) { setError(''); setInfo(''); setOpenNote(null); run.current.pageSent = false; }
    const ids = run.current.ids;
    /** The marks on the sheet go first, whatever else happens: a sheet with marks is never left behind or replaced. */
    const sendMarks = async (): Promise<boolean> => {
      if (!isMarked(histRef.current.now)) return true;
      const res = await sendThis(gen);
      guard(gen);
      if (res === 'unsent') { setQueued(null); return false; }
      if (res === 'more') { setQueued(null); setInfo(MORE); return false; }
      return true;
    };
    try {
      if (kind === 'send') {
        if (!(await sendMarks())) return;
        guard(gen);
        setQueued(null);
        finish({ intent: 'success', text: `${sentRef.current > 1 ? `${sentRef.current} marked pages are` : `Your marked ${pageLabel(frozenRef.current, sheetNoRef.current)} is`} in the message box. Read it and press Send.` });
        return;
      }
      for (;;) {
        if (!(await sendMarks())) return;
        guard(gen);
        if (!ids.moved) {
          // The tab moves on once. The id of the move is kept, so a repeat of it (the answer was lost, or the window was
          // opened again in the middle) gets the first answer from CodeWorks and moves nothing.
          if (!ids.moveId) { ids.moveId = newId(); persist(); }
          const f = frozenRef.current, moveId = ids.moveId;
          try {
            run.current.result = await limited(NEXT_LIMIT_MS, (signal) => api<{ moved: 'picture' | 'screen' | 'last'; reopened?: boolean }>('/api/browser/markup/next',
              { body: { session: sessionId, win: winId, id: moveId, ...(f ? { url: f.url, place: f.place, at: f.at } : {}) }, signal }), gen);
          } catch (e) {
            // The page went but the window couldn't move on: its picture is used up, so it goes, and Try again takes a new one.
            // (Not when CodeWorks couldn't be reached or the page couldn't be opened again: the picture is still what is marked.)
            if (!isUnreachable(e) && !isBusy(e) && !(e instanceof ApiError && e.code === 'reopen') && run.current.pageSent) { setFrozen(null); setImg(null); blobRef.current = null; clearMarkup(key); }
            throw e;
          }
          guard(gen);
          ids.moved = true; ids.last = run.current.result.moved === 'last';
          persist();
        }
        // Marks made while the tab was moving belong to the page just left: they are sent from its picture, not lost.
        if (!isMarked(histRef.current.now)) break;
      }
      setQueued(null);
      // (A window opened again after the tab moved has no answer of its own: what was saved says whether that was the last page.)
      const r = run.current.result ?? { moved: ids.last ? 'last' as const : 'picture' as const };
      if (r.moved === 'last') {
        if (run.current.pageSent || sentRef.current) finish({ intent: 'success', text: `That was the last page. ${sentText()}` });
        else setError('That was the last page.');
        return;
      }
      setSheetNo((n) => n + 1); sheetNoRef.current++;
      run.current.going = false; // the next picture is a new page: Next page may be pressed again as soon as it shows
      setBusy('');
      await freeze();
      if (r.reopened) setInfo('CodeWorks had restarted, so the browser opened this page again from its top. Check that this is the page you want to mark.');
    } catch (e) {
      if (gen !== run.current.gen) return; // cancelled, or the window went away
      // The browser has no tab for this window yet (CodeWorks has just restarted): waits too, but for the browser, and not for ever
      // (the window may never reconnect: its tab was closed). The picture and the marks are kept either way.
      if (e instanceof ApiError && e.code === 'starting') {
        run.current.startingSince ||= Date.now();
        if (Date.now() - run.current.startingSince > STARTING_LIMIT_MS) {
          run.current.startingSince = 0; setQueued(null);
          setError("The browser hasn't started again, so the page didn't move on. Your marks and the picture are kept: press Next page to try again, or open the page in the browser by hand.");
          return;
        }
        setStarting(true); setQueued(kind); setTries((n) => n + 1);
        return;
      }
      run.current.startingSince = 0; setStarting(false);
      if (isUnreachable(e) || (kind === 'next' && isBusy(e))) { setQueued(kind); setTries((n) => n + 1); } // kept as it is; the effects below try again
      else { setQueued(null); setError((e as Error).message); }
    } finally {
      if (gen === run.current.gen) { run.current.going = false; setBusy(''); }
    }
  };
  const startRef = useRef(start); startRef.current = start;
  const label = pageLabel(frozen, sheetNo);
  const send = () => void start('send');
  const next = () => void start('next');

  // A page waiting for CodeWorks: tried again every few seconds, and at once when the hub connection comes back.
  useEffect(() => {
    if (!queued || busy) return;
    const t = setTimeout(() => void startRef.current(queued, true), RETRY_MS);
    return () => clearTimeout(t);
  }, [queued, busy, tries]);
  const wasConnected = useRef(connected);
  useEffect(() => {
    const back = connected && !wasConnected.current;
    wasConnected.current = connected;
    if (!back) return;
    if (queued && !busy) void startRef.current(queued, true);
    if (unsentRef.current) void retryUnsent(); // a message the box refused (while CodeWorks was away) is offered again
  }, [connected]);
  /** Cancel: the waiting page is dropped (nothing is sent), the marks stay. */
  const cancelQueued = () => {
    run.current.gen++; run.current.ctrl?.abort(); run.current.going = false;
    run.current.pageSent = false; // marks made from now on are a page of their own
    setQueued(null); setBusy('');
    if (run.current.ids.moved) setInfo('The browser had already moved on to the next page. Your marks on this page are still here: send them, and Next page then takes the next page.');
  };

  const retryUnsent = async () => {
    const u = unsentRef.current;
    if (!u || retrying.current) return; // one try at a time: a second would put the message there twice
    retrying.current = true;
    try { await toMessageBox(u.text); setUnsent(null); setSentTo(sentRef.current + 1); persist({ unsent: null, sent: sentRef.current }); } catch (e) { const again = { ...u, why: (e as Error).message }; setUnsent(again); persist({ unsent: again }); } finally { retrying.current = false; }
  };

  const close = () => {
    if (busy === 'send' || busy === 'next') return; // the page is on its way: closing now would leave it half done
    if ((isMarked(sheet) || queued) && !asking) { setAsking(true); return; }
    finish(sent ? { intent: 'success', text: sentText() } : undefined);
  };

  const note = sheet.notes.find((n) => n.id === openNote) ?? null;
  const r = markerRadius(W, H) * scale;
  const pens = sheet.strokes.filter((s) => s.kind === 'pen').length, lights = sheet.strokes.length - pens;
  const bar = { display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center', padding: '4px 6px' } as const;
  return (
    <div ref={root} tabIndex={-1} data-testid="page-markup" data-keys-captured aria-label="Mark up this page"
      style={{ position: 'absolute', inset: 0, zIndex: 6, display: 'grid', gridTemplateRows: 'auto auto minmax(0, 1fr)', background: tokens.colorNeutralBackground3, outline: 'none' }}
      onKeyDown={(e) => {
        e.stopPropagation();
        const typing = (e.target as HTMLElement).closest?.('textarea, input');
        if (e.key === 'Escape' && !typing) { e.preventDefault(); close(); return; }
        if (!typing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); doUndo(); }
      }}>
      <div role="toolbar" aria-label="Mark up tools" style={{ ...bar, borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorNeutralBackground1 }}>
        {TOOLS.map((t) => (
          <Tooltip key={t.id} content={t.hint} relationship="description">
            <ToggleButton size="small" checked={tool === t.id} icon={<span style={{ color: tool === t.id ? undefined : t.color, display: 'inline-flex' }}>{t.icon}</span>}
              onClick={() => setTool(t.id)} data-testid={`page-markup-tool-${t.id}`}>{t.label}</ToggleButton>
          </Tooltip>
        ))}
        <Button size="small" icon={<ArrowUndo20Regular />} disabled={!hist.past.length || busy === 'freeze'} onClick={doUndo} title="Take back the last mark (Ctrl+Z)" data-testid="page-markup-undo">Undo</Button>
        <Button size="small" icon={<Delete20Regular />} disabled={!isMarked(sheet) || busy === 'freeze'} onClick={clear} title="Take every mark and note off this page (Undo brings them back)" data-testid="page-markup-clear">Clear</Button>
        <Text size={200} style={{ color: tokens.colorNeutralForeground3, marginLeft: 6 }} data-testid="page-markup-status">
          {frozen ? `${label[0].toUpperCase()}${label.slice(1)}` : ''}{isMarked(sheet) ? ` · ${[pens && `${pens} pen`, lights && `${lights} highlight${lights === 1 ? '' : 's'}`, sheet.notes.length && `${sheet.notes.length} note${sheet.notes.length === 1 ? '' : 's'}`].filter(Boolean).join(', ')}` : ''}{sent ? ` · ${sent} sent` : ''}
        </Text>
        <span style={{ flex: 1 }} />
        <Tooltip content="Send this page to the message box, then go on to the next page (the next page picture, or one screen down) and mark it. A page with no marks is skipped" relationship="description">
          <Button size="small" icon={<ArrowDown20Regular />} disabled={!!busy || !!queued || !img} onClick={next} data-testid="page-markup-next">{busy === 'next' ? 'Moving on…' : 'Next page'}</Button>
        </Tooltip>
        <Button size="small" appearance="primary" icon={<Send20Filled />} disabled={!!busy || !!queued || !img || !isMarked(sheet)} onClick={send} data-testid="page-markup-send"
          title="Draw the marks into the picture, save it, and put it with your numbered notes in the message box (not sent yet)"
          style={{ background: 'linear-gradient(135deg,#f97316,#db2777)', border: 'none' }}>{busy === 'send' ? 'Getting it ready…' : 'Send to Claude'}</Button>
        <Tooltip content="Close mark up (Esc)" relationship="label">
          <Button size="small" appearance="subtle" icon={<Dismiss20Regular />} onClick={close} disabled={busy === 'send' || busy === 'next'} data-testid="page-markup-close" />
        </Tooltip>
      </div>
      <div>
        {sheet.notes.length > 0 && (
          <div style={{ ...bar, background: tokens.colorNeutralBackground2, borderBottom: `1px solid ${tokens.colorNeutralStroke2}` }} data-testid="page-markup-notes">
            {sheet.notes.map((n, i) => (
              <Button key={n.id} size="small" appearance={openNote === n.id ? 'primary' : 'outline'} onClick={() => setOpenNote(openNote === n.id ? null : n.id)}
                style={{ maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                <b style={{ color: openNote === n.id ? undefined : MARKER_COLOR, marginRight: 4 }}>{i + 1}</b>{n.text.trim() || <i style={{ opacity: 0.6 }}>no note yet</i>}
              </Button>
            ))}
          </div>
        )}
        {saveWarn && (
          <MessageBar intent="warning" data-testid="page-markup-save-warning">
            <MessageBarBody>Your markup can't be saved in this browser right now (its storage is full or blocked), so a reload or a restart of CodeWorks would lose it. You can keep marking; send what you have to be safe.</MessageBarBody>
          </MessageBar>
        )}
        {queued && (
          <MessageBar intent="warning" data-testid="page-markup-queued">
            <MessageBarBody>{starting ? "Waiting for the browser to start… this page moves on as soon as it's ready. You can keep drawing." : "Reconnecting to CodeWorks… this page goes as soon as it's back. You can keep drawing."}</MessageBarBody>
            <MessageBarActions><Button size="small" onClick={cancelQueued} data-testid="page-markup-queued-cancel">Cancel</Button></MessageBarActions>
          </MessageBar>
        )}
        {info && (
          <MessageBar intent="info" data-testid="page-markup-info">
            <MessageBarBody>{info}</MessageBarBody>
            <MessageBarActions><Button size="small" appearance="transparent" onClick={() => setInfo('')} data-testid="page-markup-info-ok">OK</Button></MessageBarActions>
          </MessageBar>
        )}
        {error && <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody>{!img && busy !== 'freeze' && <MessageBarActions><Button size="small" onClick={() => void freeze()} data-testid="page-markup-retry">Try again</Button></MessageBarActions>}</MessageBar>}
        {unsent && (
          <MessageBar intent="warning" data-testid="page-markup-unsent">
            <MessageBarBody>This page is saved but its message couldn't go in the message box: {unsent.why}</MessageBarBody>
            <MessageBarActions>
              <Button size="small" appearance="primary" onClick={() => void retryUnsent()}>Try again</Button>
              <Button size="small" onClick={() => void navigator.clipboard.writeText(unsent.text).then(() => setUnsent(null), () => setError("The browser didn't allow the copy."))}>Copy</Button>
            </MessageBarActions>
          </MessageBar>
        )}
        {asking && (
          <MessageBar intent="warning" data-testid="page-markup-ask-close">
            <MessageBarBody>Close without sending this page? Its marks are thrown away. (Esc again closes too.)</MessageBarBody>
            <MessageBarActions>
              <Button size="small" onClick={() => finish(sent ? { intent: 'success', text: sentText() } : undefined)} data-testid="page-markup-close-unsent">Close without sending</Button>
              <Button size="small" appearance="primary" onClick={() => { setAsking(false); root.current?.focus(); }}>Keep marking</Button>
            </MessageBarActions>
          </MessageBar>
        )}
      </div>
      <div ref={stage} style={{ minHeight: 0, display: 'grid', placeItems: 'center', overflow: 'hidden', position: 'relative' }}>
        {!img ? (busy === 'freeze' ? <Spinner label="Taking a picture of the page…" /> : null) : (
          <div style={{ position: 'relative', lineHeight: 0 }}>
            <canvas ref={cv} data-testid="page-markup-canvas" aria-label={`The page to mark up: ${frozen?.title || frozen?.url || ''}`}
              style={{ display: 'block', touchAction: 'none', boxShadow: tokens.shadow8, width: Math.round(W * scale), height: Math.round(H * scale), cursor: tool === 'note' ? 'cell' : 'crosshair' }}
              onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
            {busy === 'freeze' && <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', background: 'rgba(255,255,255,.5)' }}><Spinner label="Taking a picture of the page…" /></div>}
            {note && (
              <NoteBox key={note.id} n={noteNumber(sheet, note.id)} text={note.text} sessionId={sessionId}
                left={Math.min(note.at.x * scale + r + 8, Math.max(0, W * scale - 330))} top={Math.min(Math.max(0, note.at.y * scale - r), Math.max(0, H * scale - 170))}
                onChange={(t) => setHist((h) => edit(h, setNoteText(h.now, note.id, t)))}
                onDone={() => { setOpenNote(null); root.current?.focus(); }} onRemove={() => removeOpen(note.id)} />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function NoteBox({ n, text, sessionId, left, top, onChange, onDone, onRemove }: {
  n: number; text: string; sessionId: string; left: number; top: number; onChange: (t: string) => void; onDone: () => void; onRemove: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [err, setErr] = useState('');
  useEffect(() => { ref.current?.focus(); }, []);
  return (
    <div data-testid="page-markup-note" onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onDone(); } }}
      style={{ position: 'absolute', left, top, width: 320, display: 'grid', gap: 6, padding: 10, borderRadius: 10, lineHeight: 'normal', zIndex: 2,
        background: tokens.colorNeutralBackground1, color: tokens.colorNeutralForeground1, boxShadow: tokens.shadow28, borderTop: `3px solid ${MARKER_COLOR}` }}>
      <Text size={200} weight="semibold">Note {n}</Text>
      <Textarea ref={ref} value={text} rows={3} resize="vertical" placeholder="What should change here? e.g. this date is wrong, it should be March 3"
        aria-label={`What should change at note ${n}`} maxLength={2000} onChange={(_, d) => onChange(d.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); onDone(); } }} />
      {err && <Text size={200} style={{ color: tokens.colorPaletteRedForeground1 }}>{err}</Text>}
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <MicButton sessionId={sessionId} onText={(t) => onChange(text.trim() ? `${text.trimEnd()} ${t}` : t)} onError={setErr} />
        <span style={{ flex: 1 }} />
        <Button size="small" appearance="subtle" icon={<Delete16Regular />} onClick={onRemove} data-testid="page-markup-note-remove">Remove</Button>
        <Button size="small" appearance="primary" icon={<Checkmark16Regular />} onClick={onDone} data-testid="page-markup-note-done">Done</Button>
      </div>
    </div>
  );
}
