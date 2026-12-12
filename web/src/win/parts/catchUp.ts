import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { api } from '../../lib/api';
import type { SessionView } from '../../lib/types';
import { useApp } from '../../store/app';
import { useNav } from '../nav';
import { useWorkbook } from '../workbook';
import { fmtTime } from './askClaude';
import { frontSession } from './unseen';
import { fmtSpan, pageHidden } from './statusLine';

/**
 * The catch-up card (the feature "Catch-up card: what happened while you were away"). When the owner comes back to a
 * session's tab after 15 minutes or more, a short card at the top of its Conversation window says what CodeWorks saw it
 * do meanwhile (steps ticked, files changed, commits, helpers, Ask AI answers, errors) and what it is doing now; Got
 * it folds it away. Home says the same in one line per session. Claude is never asked anything: the server builds it
 * from what it already stores (server/src/lib/catchUp.ts).
 *
 * Each device remembers, per session, when the owner last looked at its tab: while the tab is in front on the Sessions page,
 * CodeWorks is showing (not minimised or behind another browser tab) and he has used the mouse or keyboard in CodeWorks
 * within 15 minutes. The tab marks (parts/unseen.ts) share the idea of the tab in front (frontSession). He comes back to a
 * tab when it starts being looked at again: brought to the front, CodeWorks shown again, or his first mouse move or key
 * after 15 quiet minutes. Times here are this device's own clock: the server is sent how long ago each moment was, never
 * the moment itself, so a device clock that is a little off still asks for the right window.
 *
 * Only this browser keeps it (localStorage, shared by its CodeWorks windows): another device keeps its own.
 */

export const CATCHUP_KEY = 'cw-catchup';
/** Away this long (or more) before coming back: the card shows. */
export const AWAY_MS = 15 * 60_000;
/** No mouse or key in CodeWorks for this long counts as being away from it, even with the tab in front. */
export const IDLE_MS = 15 * 60_000;
/** How often the "last looked" moment of the tab in front is moved on. */
export const TICK_MS = 30_000;
/** How often Home asks again for its lines. */
export const HOME_POLL_MS = 60_000;
/** The look at the tab in front is moved on at most this often (sessions change many times a second while they work). */
export const MOVE_MS = 5_000;
/** Most sessions remembered; the ones looked at longest ago go first. */
export const MAX_KEPT = 400;

/** A card waiting for Got it: when the owner last looked before it (from) and when he came back (back), this device's clock. */
export interface Card { from: number; back: number }
export interface CatchState { looked: Record<string, number>; cards: Record<string, Card> }

const EMPTY: CatchState = { looked: {}, cards: {} };
const isNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** The session the owner is looking at now, or null: its tab in front, CodeWorks showing, and he used it within 15 minutes. */
export function lookingAt(front: string | null, visible: boolean, lastInput: number, now: number): string | null {
  return front && visible && now - lastInput < IDLE_MS ? front : null;
}

/**
 * The state after one look. `was`: the session looked at on the last look (null for none); `looking`: the one now.
 * - A live session this device hasn't met before is taken as looked at now (nothing before it is caught up on).
 * - An ended session is forgotten, with its card, once it has no worksheet tab (`tabs`): while its tab is open, what it did
 *   before it ended (a clean /exit, a /clear) still gets its card.
 * - The one he stopped looking at keeps `stoppedAt` as its last look (his last input when he went quiet, else now; never
 *   later than now). Going quiet moves it back to that input, past the moments the 30 s beat recorded meanwhile.
 * - The one he started looking at again after AWAY_MS or more gets a card from its last look to now; an earlier card he
 *   never pressed Got it on is kept and stretched to now, so nothing in it is lost.
 * - The one looked at is looked at up to now (moved on at most every MOVE_MS while he stays on it).
 * A session missing from the list is kept (the list is empty for a moment while CodeWorks connects). Null when nothing changed.
 */
export function nextCatchUp(
  st: CatchState, sessions: Array<Pick<SessionView, 'id' | 'status'>>, was: string | null, looking: string | null, now: number, stoppedAt = now,
  tabs: ReadonlySet<string> = new Set(),
): CatchState | null {
  const looked = { ...st.looked };
  const cards = { ...st.cards };
  let changed = false;
  const set = (id: string, at: number) => { if (looked[id] !== at) { looked[id] = at; changed = true; } };
  for (const v of sessions) {
    if (v.status === 'done' && !tabs.has(v.id)) {
      if (looked[v.id] !== undefined || cards[v.id]) { delete looked[v.id]; delete cards[v.id]; changed = true; }
    } else if (looked[v.id] === undefined) set(v.id, now);
  }
  if (was && was !== looking && looked[was] !== undefined) set(was, Math.min(stoppedAt, now));
  if (looking) {
    const last = looked[looking];
    if (was !== looking && last !== undefined && now - last >= AWAY_MS) {
      const had = cards[looking];
      cards[looking] = { from: had ? Math.min(had.from, last) : last, back: now };
      changed = true;
    }
    if (last !== undefined && (was !== looking || now - last >= MOVE_MS)) set(looking, now);
  }
  const ids = Object.keys(looked);
  if (ids.length > MAX_KEPT) {
    for (const id of ids.sort((a, b) => looked[b] - looked[a]).slice(MAX_KEPT)) { delete looked[id]; delete cards[id]; }
    changed = true;
  }
  return changed ? { looked, cards } : null;
}

/** Got it: the session's card goes. Null when it had none. */
export function dismissCard(st: CatchState, id: string): CatchState | null {
  if (!st.cards[id]) return null;
  const cards = { ...st.cards };
  delete cards[id];
  return { looked: st.looked, cards };
}

/** The stored state, every field checked (anything else reads as empty). */
export function parseStored(raw: string | null): CatchState {
  try {
    const v = JSON.parse(raw ?? 'null') as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return EMPTY;
    const o = v as Record<string, unknown>;
    const looked: Record<string, number> = {};
    const cards: Record<string, Card> = {};
    if (o.looked && typeof o.looked === 'object') for (const [k, n] of Object.entries(o.looked as Record<string, unknown>)) if (isNum(n)) looked[k] = n;
    if (o.cards && typeof o.cards === 'object') {
      for (const [k, c] of Object.entries(o.cards as Record<string, unknown>)) {
        const x = c as Partial<Card> | null;
        if (x && isNum(x.from) && isNum(x.back) && x.back >= x.from) cards[k] = { from: x.from, back: x.back };
      }
    }
    return { looked, cards };
  } catch { return EMPTY; }
}

/** The stored text, or null when there is none or storage is blocked. */
function readRaw(): string | null {
  try { return localStorage.getItem(CATCHUP_KEY); } catch { return null; }
}
function readStored(): CatchState {
  return parseStored(readRaw());
}
function store(st: CatchState) {
  try { localStorage.setItem(CATCHUP_KEY, JSON.stringify(st)); } catch { /* storage blocked: this window still remembers until a reload */ }
}

export const useCatchState = create<CatchState>(() => readStored());

/** Read the stored copy again (tests start each case from a clean browser). */
export function reloadCatchUp() { useCatchState.setState(readStored(), true); }

/** Another CodeWorks window of this browser stored its copy: take it (Got it there folds the card here too). */
export function onCatchStorage(e: Pick<StorageEvent, 'key'>) {
  if (e.key === CATCHUP_KEY) useCatchState.setState(readStored(), true);
}
if (typeof window !== 'undefined') window.addEventListener('storage', onCatchStorage);

/** Got it on a session's card, in every CodeWorks window of this browser. */
export function gotIt(id: string) {
  const next = dismissCard(useCatchState.getState(), id);
  if (!next) return;
  useCatchState.setState(next, true);
  store(next);
}

/* ---------------- The owner's last mouse move or key in CodeWorks ---------------- */

let lastInput = Date.now();
const INPUTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const;
/** Every CodeWorks window of this browser (the extra screens too) notes its last input here, at most every INPUT_SHARE_MS. */
export const INPUT_KEY = 'cw-catchup-input';
export const INPUT_SHARE_MS = 10_000;
let shared = 0;
/** The last input, and the listeners told of each one (the tracker reacts at once to the first input after a quiet spell). */
const inputListeners = new Set<() => void>();
/** An input at `now`; `share`: tell this browser's other CodeWorks windows (false for one they told us of). */
export function noteInput(now = Date.now(), share = true) {
  const wasIdle = now - lastInput >= IDLE_MS;
  lastInput = now;
  if (share && (now < shared || now - shared >= INPUT_SHARE_MS)) {
    shared = now;
    try { localStorage.setItem(INPUT_KEY, String(now)); } catch { /* storage blocked: only this window's own input counts */ }
  }
  if (wasIdle) for (const f of inputListeners) f();
}
export const lastInputAt = () => lastInput;
/** Another CodeWorks window of this browser had input (an extra screen): it counts as input here too. */
export function onInputStorage(e: Pick<StorageEvent, 'key' | 'newValue'>) {
  if (e.key !== INPUT_KEY) return;
  const at = Math.min(Number(e.newValue), Date.now());
  if (Number.isFinite(at) && at > lastInput) noteInput(at, false);
}
/**
 * Clicking into a page shown inside CodeWorks (the Preview window's, the Style guide window's) moves the focus into its frame, whose
 * own mouse moves and keys never reach this window: that click counts as input.
 */
export function onWindowBlur() {
  if (typeof document !== 'undefined' && document.activeElement?.tagName === 'IFRAME') noteInput();
}
if (typeof window !== 'undefined') {
  for (const k of INPUTS) window.addEventListener(k, () => noteInput(), { capture: true, passive: true });
  window.addEventListener('storage', onInputStorage);
  window.addEventListener('blur', onWindowBlur);
}

/**
 * Keeps this device's memory current. Main window only (Workbook), once: on every change of the tab in front, when
 * CodeWorks is shown or hidden, at the first input after a quiet spell, and every 30 s. It runs before the screen is
 * drawn, so the card of the tab just brought to the front is there from its first frame.
 */
export function useCatchUpTracker(on: boolean) {
  const sessions = useApp((a) => a.sessions);
  const page = useNav((n) => n.route.page);
  const sheets = useWorkbook((w) => w.sheets);
  const active = useWorkbook((w) => w.active);
  const front = frontSession(page, sheets, active);
  const was = useRef<string | null>(null);
  const [beat, setBeat] = useState(0);
  useEffect(() => {
    if (!on) return;
    const bump = () => setBeat((b) => b + 1);
    const h = setInterval(bump, TICK_MS);
    document.addEventListener('visibilitychange', bump);
    inputListeners.add(bump);
    return () => { clearInterval(h); document.removeEventListener('visibilitychange', bump); inputListeners.delete(bump); };
  }, [on]);
  useLayoutEffect(() => {
    if (!on) return;
    const now = Date.now();
    const looking = lookingAt(front, !pageHidden(), lastInput, now);
    // He went quiet: his last look was his last input. Otherwise (another tab, CodeWorks hidden) it was just now.
    const stoppedAt = was.current && was.current === front && !pageHidden() && !looking ? lastInput : now;
    // The stored copy is the one every CodeWorks window of this browser writes; with none (or storage blocked), this
    // window's own.
    const raw = readRaw();
    const base: CatchState = raw === null ? useCatchState.getState() : parseStored(raw);
    const next = nextCatchUp(base, sessions, was.current, looking, now, stoppedAt, new Set(sheets.map((x) => x.sessionId))) ?? base;
    was.current = looking;
    const json = JSON.stringify(next);
    if (json !== JSON.stringify(useCatchState.getState())) useCatchState.setState(next, true);
    if (json !== raw) store(next);
  }, [on, sessions, sheets, front, beat]);
}

/* ---------------- what the server says ---------------- */

/** Mirrors server/src/lib/catchUp.ts. */
export interface CatchStep { n: number; text: string; at: number }
export interface CatchFile { path: string; edits: number; at: number }
export interface CatchCommit { hash: string; branch: string; message: string; at: number }
export interface CatchHelper { type: string; description: string; startedAt: number; stoppedAt: number | null }
export interface CatchAnswer { id: string; question: string; at: number }
export interface CatchError { kind: 'test' | 'build' | 'claude'; message: string; count: number; at: number; passedLater: boolean; otherPassedLater?: boolean }
export interface CatchUp {
  since: number; until: number; steps: CatchStep[]; files: CatchFile[]; fileCount: number; commits: CatchCommit[];
  helpers: CatchHelper[]; answers: CatchAnswer[]; errors: CatchError[];
}
export interface CatchCounts { steps: number; files: number; commits: number; helpers: number; answers: number; errors: number; errorsOpen: number }

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The counts of a card. */
export function countsOf(c: CatchUp): CatchCounts {
  return {
    steps: c.steps.length, files: c.fileCount, commits: c.commits.length, helpers: c.helpers.length, answers: c.answers.length,
    errors: c.errors.reduce((n, e) => n + e.count, 0), errorsOpen: c.errors.filter((e) => !e.passedLater).length,
  };
}

/** Nothing seen at all. */
export const isEmpty = (c: CatchCounts) => !c.steps && !c.files && !c.commits && !c.helpers && !c.answers && !c.errors;

/** "3 steps ticked · 5 files changed · 1 commit · 2 helpers ran · 1 Ask AI answer · 2 errors (1 passed later)", or ''. */
export function countsLine(c: CatchCounts): string {
  const later = c.errors ? c.errors - c.errorsOpen : 0;
  return [
    c.steps && `${plural(c.steps, 'step')} ticked`,
    c.files && `${plural(c.files, 'file')} changed`,
    c.commits && plural(c.commits, 'commit'),
    c.helpers && `${plural(c.helpers, 'helper')} ran`,
    c.answers && plural(c.answers, 'Ask AI answer'),
    c.errors && `${plural(c.errors, 'error')}${later > 0 && c.errorsOpen === 0 ? ', all passed later' : later > 0 ? ` (${c.errorsOpen} not passed since)` : ''}`,
  ].filter(Boolean).join(' · ');
}

/** The card's heading: "While you were away · 2:10 PM to 4:35 PM (2 h 25 min)". */
export function awayText(from: number, back: number, now = Date.now()): string {
  return `While you were away · ${fmtTime(from, now)} to ${fmtTime(back, now)} (${fmtSpan(back - from)})`;
}

/** A helper's line: "general-purpose: Write the route tests · 3:10 PM to 3:18 PM" (or "· started 3:10 PM, still running"). */
export function helperText(h: CatchHelper, now = Date.now()): string {
  const what = h.description ? `${h.type}: ${h.description}` : h.type;
  return h.stoppedAt === null ? `${what} · started ${fmtTime(h.startedAt, now)}, still running` : `${what} · ${fmtTime(h.startedAt, now)} to ${fmtTime(h.stoppedAt, now)}`;
}

/** What follows an error's line: "passed later" (the same command), "a later test run passed" (another one), or ''. */
export function laterText(e: Pick<CatchError, 'kind' | 'passedLater' | 'otherPassedLater'>): string {
  if (e.passedLater) return 'passed later';
  if (e.otherPassedLater) return e.kind === 'test' ? 'a later test run passed' : 'a later build or check passed';
  return '';
}

/** An error's line: "Test failed: FAIL a.test.ts (2 times, last 3:30 PM)". */
export function errorText(e: CatchError, now = Date.now()): string {
  const head = e.kind === 'test' ? 'Test failed' : e.kind === 'build' ? 'Build or check failed' : 'Claude';
  return `${head}: ${e.message} (${e.count > 1 ? `${e.count} times, last ${fmtTime(e.at, now)}` : fmtTime(e.at, now)})`;
}

/** The card of a session in this browser, or null. */
export function useCard(id: string): Card | null {
  return useCatchState((s) => s.cards[id] ?? null);
}

/** What the server says for a card (one ask per card; null while it comes, or when it couldn't be had). */
export function useCatchUp(id: string, card: Card | null): { data: CatchUp | null; error: string } {
  const [got, setGot] = useState<{ key: string; data: CatchUp | null; error: string } | null>(null);
  const key = card ? `${id}:${card.from}:${card.back}` : '';
  useEffect(() => {
    if (!card) return;
    let live = true;
    const now = Date.now();
    const ago = Math.max(0, Math.round(now - card.from));
    const upto = Math.min(ago, Math.max(0, Math.round(now - card.back)));
    api<{ catchUp: CatchUp }>(`/api/sessions/${encodeURIComponent(id)}/catchup?ago=${ago}&upto=${upto}`)
      .then((r) => { if (live) setGot({ key, data: r.catchUp, error: '' }); })
      .catch((e: Error) => { if (live) setGot({ key, data: null, error: e.message || 'unknown error' }); });
    return () => { live = false; };
    // The key holds the card's moments.
  }, [key]);
  return got && got.key === key ? { data: got.data, error: got.error } : { data: null, error: '' };
}

/**
 * The lines after one of Home's asks: what the server sent, plus the line shown before for each session it had no time
 * left for this time (`later`: the server reads a little per ask so it never stalls, and has it on the next ask).
 */
export function homeItems(
  had: Record<string, CatchCounts & { since: number }>, r: { items?: unknown; later?: unknown } | null | undefined,
): Record<string, CatchCounts & { since: number }> {
  const got = r && r.items && typeof r.items === 'object' ? { ...(r.items as Record<string, CatchCounts & { since: number }>) } : {};
  const later = r && Array.isArray(r.later) ? r.later : [];
  for (const id of later) if (typeof id === 'string' && had[id] && !got[id]) got[id] = had[id];
  return got;
}

/**
 * Home's lines: for each session given whose tab this device last looked at AWAY_MS or more ago, what happened since
 * (counts only), asked every minute while Home shows them and CodeWorks is showing (not while it is minimised or behind
 * another browser tab: it asks at once when it shows again).
 */
export function useHomeCatchUp(ids: string[]): Record<string, CatchCounts & { since: number }> {
  const looked = useCatchState((s) => s.looked);
  const [items, setItems] = useState<Record<string, CatchCounts & { since: number }>>({});
  const [beat, setBeat] = useState(0);
  useEffect(() => {
    const bump = () => { if (!pageHidden()) setBeat((b) => b + 1); };
    const h = setInterval(bump, HOME_POLL_MS);
    document.addEventListener('visibilitychange', bump);
    return () => { clearInterval(h); document.removeEventListener('visibilitychange', bump); };
  }, []);
  const now = Date.now();
  const away = ids.filter((id) => looked[id] !== undefined && now - looked[id] >= AWAY_MS).slice(0, 50);
  const ask = away.map((id) => `${id}:${looked[id]}`).join(',');
  useEffect(() => {
    if (!away.length) { setItems({}); return; }
    if (pageHidden()) return;
    let live = true;
    const t = Date.now();
    const agos = away.map((id) => Math.max(0, Math.round(t - looked[id])));
    api<{ items: Record<string, CatchCounts & { since: number }>; later?: unknown }>(`/api/catchup?ids=${away.map(encodeURIComponent).join(',')}&ago=${agos.join(',')}`)
      .then((r) => { if (live) setItems((had) => homeItems(had, r)); })
      .catch(() => { /* keep what was shown */ });
    return () => { live = false; };
    // `ask` holds the sessions and their moments.
  }, [ask, beat]);
  return Object.fromEntries(Object.entries(items).filter(([id]) => away.includes(id)));
}
