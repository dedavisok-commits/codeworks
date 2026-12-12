import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import { Text, Tooltip, Menu, MenuTrigger, MenuPopover, MenuList, MenuItem, MenuDivider, Button, Input, makeStyles, tokens, mergeClasses, MessageBar, MessageBarBody } from '@fluentui/react-components';
import { ChevronDown16Regular, Dismiss16Regular, TextFontSize16Regular, Add16Regular, ArrowUpload24Regular, Home24Color, WindowArrowUp16Regular, QuestionCircle16Regular, DesktopArrowRight16Regular, Subtract16Regular, Maximize16Regular, SquareMultiple16Regular } from '@fluentui/react-icons';
import { useApp } from '../../store/app';
import { api } from '../../lib/api';
import { ShowAllWindows } from '../ShowAllWindows';
import { FitMenu } from '../fitMenu';
import { useWorkbook, VIEWS, VIEW_KINDS_AZ, activeSheet, addWindowTo, frontQuietly, viewInfo, type ViewKind, type Sheet, type Layout, type Tab, type Win } from '../workbook';
import { floatsOf, frontOf, isGroup, joinTab, mapWin, membersOf, moveWin, removeSpot, removeWin, reorderTab, setFront, sideAt, splitTab, spotOf, spotsOf, swapWins, winsOf,
  HANDLE_EDGES, SNAP_LABEL, plainSpot, resizeRect, setMax, setMin, snapAt, snapFloat, snapRect, unsnapRect, type DockTarget, type Float, type FloatRect, type SnapKind } from '../docking';
import { bringToFront, floatZ, noteMinimized, stackRanks, useWinCtl } from '../winctl';
import MinimizedBar, { groupName } from '../parts/MinimizedBar';
import { ViewBody } from '../views';
import { STATUS } from '../theme';
import { go } from '../nav';
import { sessionLabel } from '../Shell';
import { presentingSession, usePresenting } from '../../features/projector/store';
import type { SessionView } from '../../lib/types';
import { TabGauge } from '../parts/ContextGauge';
import { StuckTabMark, useStuckSigns } from '../parts/StuckAlerts';
import { tabText } from '../parts/stuck';
import { insertIntoMessageBox } from '../parts/messageBox';
import { forgetSent } from '../parts/sentWaiting';
import { MS, SCREEN, screenName, useScreens, screenOpen, openScreen, waitForScreen, moveToScreen, ensureView, type Extra, type ScreenNo } from '../screens';
import { openHelp, windowHelp } from '../../help/open';
import { BoxTag } from '../parts/BoxTag';
import { AccountTag } from '../parts/AccountTag';
import { CoordTag } from '../parts/CoordTag';
import { HelperTag } from '../parts/HelperTag';
import { ResumeOnOther } from '../parts/AccountBanner';
import { BOX_FILES_LATER, statusText } from '../parts/boxes';
import { unseenText, useUnseen, useUnseenTracker } from '../parts/unseen';
import { useCatchUpTracker } from '../parts/catchUp';
import { statusLine, useClock, useStepBriefs } from '../parts/statusLine';
import { AlsoHere } from '../parts/FolderMates';
import { useConsoleStore, useConsoleWaiting } from '../parts/consoleJobs';
import { BOX } from '../../lib/box';
import { useKeyboardUp } from '../../lib/keyboard';
import { Slot } from '../../features/Slot';
import { useOfferedKinds } from '../kindFeature';

const useStyles = makeStyles({
  root: { display: 'grid', gridTemplateRows: '1fr auto', height: '100%', minHeight: 0, background: tokens.colorNeutralBackground3 },
  // overflow hidden: a floating window's resize handles may use the 6 px padding but never reach over the bars around it.
  grid: { minHeight: 0, padding: '6px', position: 'relative', overflow: 'hidden' },
  frame: { display: 'grid', gridTemplateRows: 'auto 1fr', height: '100%', minHeight: 0, background: tokens.colorNeutralBackground1, borderRadius: '8px', overflow: 'hidden', border: '2px solid transparent', boxShadow: '0 1px 3px rgba(0,0,0,.12)' },
  frameActive: { border: '2px solid #2563eb', boxShadow: '0 0 0 3px rgba(37,99,235,.25), 0 4px 14px rgba(0,0,0,.15)' },
  // No text selection in a title bar: a selected word there would start the browser's own drag of it on the next
  // press, which cancels the pointer (the window would no longer move).
  head: { display: 'flex', alignItems: 'center', gap: '6px', padding: '3px 6px 3px 10px', color: '#fff', minHeight: '30px', userSelect: 'none', WebkitUserSelect: 'none' },
  headBtn: { color: '#fff !important', minWidth: '26px', height: '24px', padding: '0 4px' },
  body: { minHeight: 0, overflow: 'hidden', position: 'relative' },
  hResize: { width: '6px', display: 'flex', justifyContent: 'center', ':hover > div': { background: '#2563eb' } },
  vResize: { height: '6px', display: 'flex', alignItems: 'center', ':hover > div': { background: '#2563eb' } },
  grip: { background: 'transparent', borderRadius: '3px', transition: 'background .15s' },
  // The worksheet tabs bar: the tabs scroll sideways in their own box; the Minimized bar stays pinned at the right end.
  sheets: { display: 'flex', alignItems: 'stretch', background: tokens.colorNeutralBackground4, borderTop: `1px solid ${tokens.colorNeutralStroke2}`, minHeight: '34px', minWidth: 0 },
  sheetsScroll: { display: 'flex', alignItems: 'stretch', gap: '2px', padding: '0 8px', flex: '1 1 auto', minWidth: 0, overflowX: 'auto' },
  sheet: { display: 'flex', alignItems: 'center', gap: '8px', padding: '0 16px', border: 'none', background: 'transparent', cursor: 'pointer', color: tokens.colorNeutralForeground2, fontFamily: 'inherit', fontSize: tokens.fontSizeBase300, whiteSpace: 'nowrap', borderBottom: '3px solid transparent', ':hover': { background: tokens.colorSubtleBackgroundHover } },
  dot: { width: '10px', height: '10px', borderRadius: '50%', flexShrink: 0 },
  drop: { position: 'absolute', inset: '6px', border: '3px dashed #2563eb', borderRadius: '10px', background: 'rgba(37,99,235,.08)', display: 'grid', placeItems: 'center', zIndex: 50, pointerEvents: 'none' },
  empty: { display: 'grid', placeItems: 'center', height: '100%', textAlign: 'center', gap: '12px' },
  // A window group's header: its tabs, shrinking with an ellipsis, then scrolling sideways when there are still too many.
  // touch-action none on the strip and each tab: the strip scrolls, so the header's own none stops at it, and a finger
  // dragging a tab would be taken by the browser (pointercancel) instead of moving the tab (fourth review).
  strip: { display: 'flex', alignItems: 'stretch', alignSelf: 'stretch', gap: '2px', flex: '1 1 auto', minWidth: 0, overflowX: 'auto', overflowY: 'hidden', scrollbarWidth: 'thin', margin: '-3px 0', touchAction: 'none' },
  tab: { touchAction: 'none', display: 'flex', alignItems: 'center', gap: '5px', flex: '0 1 auto', minWidth: '70px', maxWidth: '240px', padding: '0 2px 0 8px', color: '#fff', cursor: 'pointer', whiteSpace: 'nowrap', borderBottom: '3px solid transparent', borderTop: '3px solid transparent', background: 'rgba(0,0,0,.18)', borderRadius: '6px 6px 0 0', ':hover': { background: 'rgba(255,255,255,.12)' } },
  tabFront: { borderBottomColor: '#fff', fontWeight: 700, background: 'rgba(255,255,255,.10)' },
  tabLabel: { overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 },
  chip: { width: '10px', height: '10px', borderRadius: '3px', flexShrink: 0, boxShadow: '0 0 0 1px rgba(255,255,255,.85)' },
  tabX: { color: '#fff !important', minWidth: '20px', width: '20px', height: '20px', padding: 0, flexShrink: 0 },
  member: { position: 'absolute', inset: 0 },
});

/** `whole`: drag the window's whole spot (a group with every tab); otherwise just that window (a tab, split off as it goes). */
type DragStart = (e: React.PointerEvent, winId: string, whole: boolean) => void;

/**
 * Client px per CSS px: the page zoom (Text size is CSS `zoom` on <html>) as the browser applies it. Pointer positions and
 * getBoundingClientRect are client px; a `left` or `width` written in a style is CSS px. 1 when it can't be measured.
 */
function zoomOf(el: HTMLElement | null): number {
  if (!el || !el.offsetWidth) return 1;
  const z = el.getBoundingClientRect().width / el.offsetWidth;
  return Number.isFinite(z) && z > 0 ? z : 1;
}

/**
 * While a drag or an edge resize is under way: Esc cancels it and never reaches anything else (a Terminal would send it
 * to Claude, a Fluent menu would close). Returns the function that stops listening.
 */
function catchEsc(onEsc: () => void): () => void {
  const h = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onEsc(); } };
  window.addEventListener('keydown', h, true);
  return () => window.removeEventListener('keydown', h, true);
}

/** A window header's width class (CSS px, from its own offsetWidth): under 560 the "floating" note goes, under 360 the text size percent. */
function useHeadWidth(): [(el: HTMLDivElement | null) => void, 'wide' | 'narrow' | 'tiny'] {
  const [cls, setCls] = useState<'wide' | 'narrow' | 'tiny'>('wide');
  const ro = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLDivElement | null) => {
    ro.current?.disconnect();
    ro.current = null;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const check = () => { const w = el.offsetWidth; if (w > 0) setCls(w < 360 ? 'tiny' : w < 560 ? 'narrow' : 'wide'); };
    ro.current = new ResizeObserver(check);
    ro.current.observe(el);
    check();
  }, []);
  return [ref, cls];
}

/** What the Grid tells a window's frame about its window controls (Windows 11 windows). */
interface WinCtlProps {
  /** Shown maximized now (a maximized window being dragged shows restored). */
  maxed: boolean;
  /** Hidden under a maximized docked window (visibility only: it keeps its size, nothing refits). */
  covered?: boolean;
  onToggleMax: (spotId: string) => void;
  onMinimize: (spotId: string) => void;
  /** No Minimize (presenting: the worksheet tabs bar, with the Minimized bar, isn't shown, so nothing could bring it back). */
  noMin?: boolean;
}

/**
 * The worksheet's message bar: an upload's progress, or why a window didn't move to another screen (said from the
 * window's menu, outside the page). One message at a time; it clears itself after `ms` (0 keeps it until the next).
 */
const useNote = create<{ text: string; error: boolean }>(() => ({ text: '', error: false }));
let noteTimer: ReturnType<typeof setTimeout> | undefined;
function note(text: string, error = false, ms = 6000) {
  clearTimeout(noteTimer);
  useNote.setState({ text, error });
  if (ms) noteTimer = setTimeout(() => useNote.setState({ text: '', error: false }), ms);
}

/**
 * Window menu › Move to. Runs inside the click, so opening a closed screen first is the owner's own click
 * (browsers let a click open a window). The Files editor's unsaved edits don't survive a move, so it asks first.
 */
async function moveWindow(sessionId: string, winId: string, to: ScreenNo, frame: HTMLElement | null) {
  if (frame?.querySelector('[data-unsaved="true"]') && !window.confirm('This window has unsaved changes. Moving it to another screen loses them. Move it anyway?')) return;
  if (to !== 1 && !screenOpen(to)) {
    if (openScreen(to) === null) { note(`${screenName(to)} can't be opened from this window.`, true); return; }
    if (!(await waitForScreen(to, MS.hello + 2000))) { note(`${screenName(to)} did not open. If the browser blocked it, allow pop-ups for CodeWorks and try again.`, true, 15_000); return; }
  }
  const r = await moveToScreen(sessionId, winId, to);
  if (!r.ok) note(`Couldn't move the window: ${r.reason}`, true, 10_000);
}

/**
 * Where Move to (and the title bar's move button) is offered: where screens work, in a window that takes part (a screen,
 * or the main window that leads them; a second main window of this browser has none). With which other windows are
 * there: only that, as a string compared by value, because the entries object is replaced on every layout change on
 * another screen, and every window header's move button would draw again each time.
 */
function useMoveOffered(): { offered: boolean; entries: Partial<Record<ScreenNo, true>> } {
  const supported = useScreens((x) => x.supported);
  const isOwner = useScreens((x) => x.isOwner);
  const there = useScreens((x) => ([1, 2, 3] as const).filter((n) => !!x.entries[n]).join(''));
  const entries: Partial<Record<ScreenNo, true>> = {};
  for (const c of there) entries[Number(c) as ScreenNo] = true;
  return { offered: supported && (SCREEN !== 1 || isOwner), entries };
}

/** A screen the title bar's move button offers: `ready` false while Main isn't there (it can't take a window then); `opens`: closed, it opens first. */
export interface MoveTarget { n: ScreenNo; ready: boolean; opens: boolean }

/**
 * The other screens it makes sense to move a window to from screen `here` (2026-11-09), lowest first. From Main:
 * the screens that are open, or Screen 2 (which then opens) while none is. From Screen 2 or 3: Main, and the other
 * screen while it is open. One target is one click; more make a small menu. Move to in the window menu offers all three.
 */
export function moveTargets(here: ScreenNo, entries: Partial<Record<ScreenNo, unknown>>): MoveTarget[] {
  if (here === 1) {
    const open = ([2, 3] as const).filter((n) => !!entries[n]);
    return open.length ? open.map((n) => ({ n, ready: true, opens: false })) : [{ n: 2, ready: true, opens: true }];
  }
  const other: Extra = here === 2 ? 3 : 2;
  return [{ n: 1, ready: !!entries[1], opens: false }, ...(entries[other] ? [{ n: other, ready: true, opens: false }] : [])];
}

/**
 * The title bar's one-click move (2026-11-09), beside the text size buttons, where Move to is offered: with one
 * target a click moves the window there (opening a closed Screen 2 first); with more, the click opens a small menu of
 * them. It goes through moveWindow, as Move to does (unsaved changes asked about, a blocked pop-up said). In a group
 * it moves the front window. Its help is placed like the other header buttons' (theme.css: never on the button).
 */
function MoveButton({ sessionId, winId, frame, className, group, label }: { sessionId: string; winId: string; frame: () => HTMLElement | null; className: string; group: boolean; label: string }) {
  const { offered, entries } = useMoveOffered();
  if (!offered) return null;
  const targets = moveTargets(SCREEN, entries);
  const what = group ? `${label} (the front tab)` : 'this window';
  const btn = { appearance: 'transparent' as const, className, style: { color: '#fff' }, icon: <DesktopArrowRight16Regular />, 'data-testid': 'move-button' };
  if (targets.length === 1) {
    const t = targets[0];
    const tip = t.ready ? `Move ${what} to ${screenName(t.n)}${t.opens ? ' (opens it)' : ''}` : `Move ${what} to Main (the main window isn't there right now)`;
    return (
      <Tooltip content={tip} relationship="label">
        <Button {...btn} disabledFocusable={!t.ready} onClick={() => { if (t.ready) void moveWindow(sessionId, winId, t.n, frame()); }} />
      </Tooltip>
    );
  }
  return (
    <Menu positioning={{ position: 'below', align: 'end' }}>
      <MenuTrigger disableButtonEnhancement>
        <Tooltip content={`Move ${what} to another screen`} relationship="label">
          <Button {...btn} aria-haspopup="menu" />
        </Tooltip>
      </MenuTrigger>
      <MenuPopover data-testid="move-menu">
        <MenuList>
          {targets.map((t) => <MenuItem key={t.n} disabled={!t.ready} onClick={() => void moveWindow(sessionId, winId, t.n, frame())}>{screenName(t.n)}</MenuItem>)}
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}

/**
 * The window menu's Move to: Main, Screen 2, Screen 3. Only where screens work, and only in a window that takes part:
 * a screen, or the main window that leads them (a second main window of this browser has none).
 */
function MoveTo({ sessionId, winId, frame, label = 'Move to' }: { sessionId: string; winId: string; frame: () => HTMLElement | null; label?: string }) {
  const { offered, entries } = useMoveOffered();
  if (!offered) return null;
  const item = (n: ScreenNo): { label: string; disabled: boolean } => {
    const name = screenName(n);
    if (n === SCREEN) return { label: `${name} (here)`, disabled: true };
    if (n === 1) return { label: name, disabled: !entries[1] }; // main has gone (or not said yet)
    return { label: entries[n] ? name : `${name} (opens it)`, disabled: false };
  };
  return (
    <>
      <MenuDivider />
      <Menu>
        <MenuTrigger disableButtonEnhancement>
          <MenuItem icon={<WindowArrowUp16Regular />}>{label}</MenuItem>
        </MenuTrigger>
        <MenuPopover>
          <MenuList>
            {([1, 2, 3] as const).map((n) => { const it = item(n); return <MenuItem key={n} disabled={it.disabled} onClick={() => void moveWindow(sessionId, winId, n, frame())}>{it.label}</MenuItem>; })}
          </MenuList>
        </MenuPopover>
      </Menu>
    </>
  );
}

/**
 * Keeps a group's windows mounted once each has been in front (lazy: a tab never opened costs nothing), so switching tabs
 * keeps each window's own state. The ids of windows that have gone are dropped.
 */
function useMounted(members: Tab[], front: string): Set<string> {
  const seen = useRef(new Set<string>());
  const ids = new Set(members.map((m) => m.id));
  for (const id of [...seen.current]) if (!ids.has(id)) seen.current.delete(id);
  seen.current.add(front);
  return seen.current;
}

/**
 * A key for each spot that stays the same while its windows change places. A spot's id is its first tab's, so moving a
 * tab to the first place, or adding a window as a tab in front of the others, changes the id; keyed on the id, the whole
 * worksheet would be built again (every Terminal reconnecting, the Browser reloading, a Files editor's unsaved edits
 * gone). Each spot keeps the key most of its windows had last time (docked before floating, so a group a window was
 * split from keeps it); a spot of new windows gets its own id. Returns the keys by spot id.
 */
function useSpotKeys(docked: Win[], floating: Win[]): Map<string, string> {
  const last = useRef(new Map<string, { key: string; docked: boolean }>()); // window id: its spot's key, last time
  const keys = new Map<string, string>();
  const used = new Set<string>();
  const next = new Map<string, { key: string; docked: boolean }>();
  const place = (w: Win, isDocked: boolean) => {
    const votes = new Map<string, { n: number; same: boolean }>();
    for (const m of membersOf(w)) {
      const k = last.current.get(m.id);
      if (!k || used.has(k.key)) continue;
      const v = votes.get(k.key) ?? { n: 0, same: k.docked === isDocked };
      v.n++;
      votes.set(k.key, v);
    }
    // A key from the same kind of place first (a float, even a group of more windows, dropped into a docked window takes
    // the docked window's key, so the column isn't rebuilt); then the one most of its windows had; then the spot's own id.
    let key = [...votes].sort(([ka, a], [kb, b]) => Number(b.same) - Number(a.same) || b.n - a.n || Number(kb === w.id) - Number(ka === w.id))[0]?.[0];
    if (!key) { key = w.id; for (let i = 1; used.has(key); i++) key = `${w.id}~${i}`; }
    used.add(key);
    keys.set(w.id, key);
    for (const m of membersOf(w)) next.set(m.id, { key, docked: isDocked });
  };
  docked.forEach((w) => place(w, true));
  floating.forEach((w) => place(w, false));
  last.current = next;
  return keys;
}

/**
 * A window that a move left floating (a drop, the Float menu item) comes in front of every other float, as the newest
 * float always was before the stack order: a float the stack doesn't know yet would otherwise rank under the ones
 * already clicked, hidden under a maximized one. A window that ends up docked is left alone.
 */
/** A maximized float showing, other than `except` (the spot moving whole), covers the whole grid: nothing may dock
 *  under it, out of sight (third review, must-fix 1; fourth review: not with Shift held either). */
function maxFloatCovers(l: Layout, except?: string): boolean {
  return floatsOf(l).some((f) => f.max === true && f.min !== true && f.id !== except);
}

function raiseIfFloat(sessionId: string, winId: string) {
  const l = useWorkbook.getState().sheets.find((x) => x.sessionId === sessionId)?.layout;
  const at = l ? spotOf(l, winId) : null;
  if (at?.float) bringToFront(sessionId, at.spot.id);
}

const layoutOf = (sessionId: string) => useWorkbook.getState().sheets.find((x) => x.sessionId === sessionId)?.layout;

/**
 * After a move, the floating spots none of whose windows floated in `before` come in front: a swap (Swap with, or a
 * drop in the middle of a docked window) puts the docked window where the float was, under a new spot id the stack
 * doesn't know, so it would otherwise rank under every float already clicked, even hidden under a maximized one.
 */
function raiseNewFloats(sessionId: string, before: Layout | undefined) {
  const now = layoutOf(sessionId);
  if (!before || !now) return;
  const was = new Set(floatsOf(before).flatMap((f) => membersOf(f).map((m) => m.id)));
  for (const f of floatsOf(now)) if (!membersOf(f).some((m) => was.has(m.id))) bringToFront(sessionId, f.id);
}

/** The ▾ menu's group items: Join with ▸ (another spot here), Split off this tab, Move tab left / right. */
function GroupItems({ sheet, win, front, group }: { sheet: Sheet; win: Win; front: Tab; group: boolean }) {
  const update = useWorkbook((w) => w.update);
  const setActiveWin = useWorkbook((w) => w.setActiveWin);
  const edit = (fn: (l: Layout) => Layout) => update(sheet.sessionId, fn);
  // A to Z by the name each shows, as every list of window kinds is.
  const others = spotsOf(sheet.layout).filter((w) => w.id !== win.id).sort((a, b) => viewInfo(frontOf(a).view).label.localeCompare(viewInfo(frontOf(b).view).label));
  const ms = membersOf(win);
  const i = ms.findIndex((m) => m.id === front.id);
  // Two windows of one kind are told apart by their order in the layout ("Terminal 2"), as a screen reader hears them.
  const kindLabel = (o: Win) => { const l = viewInfo(frontOf(o).view).label; const same = spotsOf(sheet.layout).filter((x) => viewInfo(frontOf(x).view).label === l); return same.length > 1 ? `${l} ${same.findIndex((x) => x.id === o.id) + 1}` : l; };
  // As with dragging, nothing docks under another float that is maximized and showing: it would land out of sight (a
  // float docked) or make that float give up its max to show it (a docked window moved).
  const noDock = maxFloatCovers(sheet.layout, win.id);
  // Joining a docked window docks this one as its tab, under that maximized float too; and showing the tab (setActiveWin's
  // reveal) would un-maximize the float and save it. So while one covers the grid only floats can be joined, the
  // maximized one included.
  const floatIds = new Set(floatsOf(sheet.layout).map((f) => f.id));
  const joinOff = (o: Win) => noDock && !floatIds.has(o.id);
  return (
    <>
      <MenuDivider />
      {/* The keyboard and tablet way to group: this whole spot joins the chosen one as tabs. */}
      <Menu>
        <MenuTrigger disableButtonEnhancement>
          <MenuItem disabled={!others.some((o) => !joinOff(o))} data-testid="join-with">Join with</MenuItem>
        </MenuTrigger>
        <MenuPopover>
          <MenuList>
            {others.map((o) => { const f = frontOf(o); const n = membersOf(o).length; return (
              <MenuItem key={o.id} disabled={joinOff(o)} data-join={o.id} icon={<span style={{ display: 'inline-block', width: 12, height: 12, borderRadius: 3, background: viewInfo(f.view).color }} />}
                onClick={() => { edit((l) => joinTab(l, win.id, o.id, undefined, { whole: true })); setActiveWin(sheet.sessionId, membersOf(win)[0].id); }}>
                {viewInfo(f.view).label}{n > 1 ? ` (${n} windows)` : ''}
              </MenuItem>
            ); })}
          </MenuList>
        </MenuPopover>
      </Menu>
      {/* The same moves as dragging (WCAG 2.5.7), for the keyboard and a screen reader: dock beside another window, swap places, float. */}
      <Menu>
        <MenuTrigger disableButtonEnhancement><MenuItem disabled={!others.length || noDock} data-testid="dock-beside">Dock beside</MenuItem></MenuTrigger>
        <MenuPopover><MenuList>
          {others.map((o) => (
            <Menu key={o.id}>
              <MenuTrigger disableButtonEnhancement><MenuItem>{kindLabel(o)}</MenuItem></MenuTrigger>
              <MenuPopover><MenuList>
                {(['left', 'right', 'top', 'bottom'] as const).map((side) => (
                  <MenuItem key={side} onClick={() => { edit((l) => moveWin(l, win.id, { winId: o.id, side }, { whole: true })); setActiveWin(sheet.sessionId, membersOf(win)[0].id); }}>
                    {side === 'left' ? 'Left of it' : side === 'right' ? 'Right of it' : side === 'top' ? 'Above it' : 'Below it'}
                  </MenuItem>
                ))}
              </MenuList></MenuPopover>
            </Menu>
          ))}
        </MenuList></MenuPopover>
      </Menu>
      <Menu>
        <MenuTrigger disableButtonEnhancement><MenuItem disabled={!others.length} data-testid="swap-with">Swap with</MenuItem></MenuTrigger>
        <MenuPopover><MenuList>
          {others.map((o) => <MenuItem key={o.id} onClick={() => { const before = layoutOf(sheet.sessionId); edit((l) => swapWins(l, win.id, o.id)); raiseNewFloats(sheet.sessionId, before); }}>{kindLabel(o)}</MenuItem>)}
        </MenuList></MenuPopover>
      </Menu>
      <MenuItem data-testid="float-this-window" disabled={!!spotOf(sheet.layout, win.id)?.float}
        onClick={() => { edit((l) => moveWin(l, win.id, { float: { x: Math.min(0.5, 0.15 + 0.04 * floatsOf(l).length), y: Math.min(0.4, 0.12 + 0.04 * floatsOf(l).length), w: 0.4, h: 0.5 } }, { whole: true })); raiseIfFloat(sheet.sessionId, win.id); }}>Float</MenuItem>
      {group && <>
        <MenuItem onClick={() => { edit((l) => splitTab(l, front.id)); setActiveWin(sheet.sessionId, front.id); }}>Split off this tab</MenuItem>
        <MenuItem disabled={i <= 0} onClick={() => edit((l) => reorderTab(l, front.id, i - 1))}>Move tab left</MenuItem>
        <MenuItem disabled={i >= ms.length - 1} onClick={() => edit((l) => reorderTab(l, front.id, i + 2))}>Move tab right</MenuItem>
      </>}
    </>
  );
}

/** The window menu's window controls (Windows 11 windows): Maximize/Restore; for floats Minimize, Snap ▸ and Dock at an edge. */
function WinCtlItems({ sheet, win, floating, ctl }: { sheet: Sheet; win: Win; floating: boolean; ctl: WinCtlProps }) {
  const update = useWorkbook((w) => w.update);
  const edit = (fn: (l: Layout) => Layout) => update(sheet.sessionId, fn);
  const f = win as Float;
  // Not under another float maximized and showing, where the window would vanish (as with dragging, and Shift at the edge).
  const noDock = maxFloatCovers(sheet.layout, win.id);
  return (
    <>
      <MenuDivider />
      <MenuItem data-testid="menu-max" onClick={() => ctl.onToggleMax(win.id)}>{ctl.maxed ? 'Restore' : 'Maximize'}</MenuItem>
      {floating && <>
        {!ctl.noMin && <MenuItem data-testid="menu-min" onClick={() => ctl.onMinimize(win.id)}>Minimize</MenuItem>}
        <Menu>
          <MenuTrigger disableButtonEnhancement><MenuItem data-testid="menu-snap">Snap</MenuItem></MenuTrigger>
          <MenuPopover><MenuList>
            {(['left', 'right', 'tl', 'tr', 'bl', 'br'] as const).map((k) => (
              <MenuItem key={k} onClick={() => { edit((l) => snapFloat(l, win.id, k, { x: f.x, y: f.y, w: f.w, h: f.h })); bringToFront(sheet.sessionId, win.id); }}>{SNAP_LABEL[k]}</MenuItem>
            ))}
          </MenuList></MenuPopover>
        </Menu>
        <MenuItem data-testid="dock-left-edge" disabled={noDock} onClick={() => edit((l) => moveWin(l, win.id, { edge: 'left' }, { whole: true }))}>Dock at the left edge</MenuItem>
        <MenuItem data-testid="dock-right-edge" disabled={noDock} onClick={() => edit((l) => moveWin(l, win.id, { edge: 'right' }, { whole: true }))}>Dock at the right edge</MenuItem>
      </>}
    </>
  );
}

/**
 * A tab's ×. Its help is placed from the whole tab, not the small ×: the tab is taller than its ×, so help placed just
 * above the × would sit on the top edge of this tab and the tabs beside it (2026-11-09: a window header's help
 * must never sit on its buttons). Above the tab's right end, or below the tab when there is no room above.
 */
function TabClose({ className, label, onClose }: { className: string; label: string; onClose: () => void }) {
  const [tab, setTab] = useState<HTMLElement | null>(null);
  const findTab = useCallback((b: HTMLButtonElement | null) => setTab(b?.closest<HTMLElement>('[role="tab"]') ?? null), []);
  return (
    <Tooltip content="Close this window (the session keeps running)" relationship="label" positioning={{ position: 'above', align: 'end', ...(tab ? { target: tab } : {}) }}>
      <Button ref={findTab} appearance="transparent" size="small" className={className} icon={<Dismiss16Regular />} aria-label={`Close ${label}`} onClick={(e) => { e.stopPropagation(); onClose(); }} />
    </Tooltip>
  );
}

/**
 * A window spot: one window, or a window group (several windows as tabs). Its header is the
 * drag handle and a drop zone for joining (data-tab-drop); a group's header is its tab strip. Only the window in front
 * is shown; the others stay mounted (display: none), so a Terminal in a hidden tab neither attaches nor resizes tmux, and
 * clicking a tab (in the header, outside the terminal) is never "use" of it.
 */
function WindowFrame({ sheet, win, session, onDragStart, floating, ctl }: { sheet: Sheet; win: Win; session: SessionView; onDragStart: DragStart; floating?: boolean; ctl: WinCtlProps }) {
  const s = useStyles();
  const [headRef, headWidth] = useHeadWidth();
  const update = useWorkbook((w) => w.update);
  const setActiveWin = useWorkbook((w) => w.setActiveWin);
  const frame = useRef<HTMLDivElement>(null);
  const spotId = win.id;
  const group = isGroup(win);
  const members = membersOf(win);
  const front = frontOf(win);
  const winId = front.id;
  const active = !!sheet.activeWin && members.some((m) => m.id === sheet.activeWin);
  const mounted = useMounted(members, front.id);
  const v = viewInfo(front.view);
  const edit = (fn: (l: Layout) => Layout) => update(sheet.sessionId, fn);
  const setWin = (patch: Partial<Win>) => edit((l) => mapWin(l, winId, (w) => ({ ...w, ...patch })));
  const close = () => edit((l) => removeWin(l, winId).layout);
  const closeTab = (id: string) => edit((l) => removeWin(l, id).layout);
  const closeAll = () => edit((l) => removeSpot(l, spotId).layout);
  const show = (id: string) => { if (id !== front.id) edit((l) => setFront(l, id)); setActiveWin(sheet.sessionId, id); };
  /** What Move to checks for unsaved work: this window's own body (a group's other tabs stay here). */
  const own = () => (group ? frame.current?.querySelector<HTMLElement>(`[data-member="${CSS.escape(winId)}"]`) ?? null : frame.current);
  // The kinds the menu offers: those of a feature that is off are left out.
  const offered = useOfferedKinds(VIEW_KINDS_AZ);
  const presenting = usePresenting(); // Projector layout: no Move to
  /** Features' items in the Conversation window's header, before its menu (slot conversation.header). Their clicks never start a drag. */
  const headerItems = (view: string) => view === 'conversation' ? <span onPointerDown={(e) => e.stopPropagation()} style={{ display: 'contents' }}><Slot name="conversation.header" props={{ session }} /></span> : null;
  // Every kind plus the group items is taller than the room above or below many windows: it opens on the side with
  // more room and scrolls there, never off the screen (fitMenu.tsx).
  const kindMenu = (
    <FitMenu testId="window-menu" trigger={
        <Button appearance="transparent" className={s.headBtn} style={{ color: '#fff', fontWeight: group ? 700 : 600, padding: group ? '0 2px' : '0 6px', minWidth: 0, maxWidth: '100%' }} icon={<ChevronDown16Regular />} iconPosition="after" aria-label="Choose what this window shows">
          <span className={group ? s.tabLabel : undefined}>{v.label}</span>
        </Button>}>
        <MenuList>
          {offered.map((k) => (
            <MenuItem key={k} onClick={() => setWin({ view: k })} icon={<span style={{ display: 'inline-block', width: 12, height: 12, borderRadius: 3, background: VIEWS[k].color }} />}>{VIEWS[k].label}</MenuItem>
          ))}
          <ShowAllWindows kinds={VIEW_KINDS_AZ} />
          <GroupItems sheet={sheet} win={win} front={front} group={group} />
          {!presenting && <MoveTo sessionId={sheet.sessionId} winId={winId} frame={own} label={group ? 'Move this window to' : 'Move to'} />}
          <WinCtlItems sheet={sheet} win={win} floating={!!floating} ctl={ctl} />
          <MenuDivider />
          {/* Help's topic for this kind of window: web/src/help/topics/<view kind>.md; a kind this build
              doesn't know (a newer build's) opens the windows topic's part about such windows. */}
          <MenuItem icon={<QuestionCircle16Regular />} onClick={() => {
            const h = windowHelp(front.view, Object.hasOwn(VIEWS, front.view));
            openHelp(h.topic, { anchor: h.anchor, fromWindow: true });
          }}>Help for this window</MenuItem>
        </MenuList>
    </FitMenu>
  );
  const sizeButtons = (<>
    <MoveButton sessionId={sheet.sessionId} winId={winId} frame={own} className={s.headBtn} group={group} label={v.label} />
    <Tooltip content="Smaller text in this window" relationship="label"><Button appearance="transparent" className={s.headBtn} style={{ color: '#fff' }} icon={<TextFontSize16Regular />} onClick={() => setWin({ scale: Math.max(0.6, Math.round((front.scale - 0.1) * 10) / 10) })}>−</Button></Tooltip>
    {headWidth !== 'tiny' && <Text size={200} style={{ color: '#fff', minWidth: 34, textAlign: 'center' }}>{Math.round(front.scale * 100)}%</Text>}
    <Tooltip content="Bigger text in this window" relationship="label"><Button appearance="transparent" className={s.headBtn} style={{ color: '#fff' }} icon={<TextFontSize16Regular />} onClick={() => setWin({ scale: Math.min(2.5, Math.round((front.scale + 0.1) * 10) / 10) })}>+</Button></Tooltip>
    {/* Windows 11 style: Minimize (floating windows only) and Maximize / Restore, just before the ×. */}
    <span style={{ flex: '0 0 4px' }} />
    {floating && !ctl.noMin && (
      <Tooltip content={`Minimize: it waits in the Minimized bar at the ${SCREEN === 1 ? 'bottom' : 'top'}`} relationship="description">
        <Button appearance="transparent" className={s.headBtn} style={{ color: '#fff' }} icon={<Subtract16Regular />} data-testid="win-min"
          aria-label={group ? 'Minimize this group' : 'Minimize this window'} onClick={() => ctl.onMinimize(spotId)} />
      </Tooltip>
    )}
    <Tooltip content={ctl.maxed ? 'Restore: back to its place and size (or double-click the title bar)' : 'Maximize: fill the worksheet (or double-click the title bar)'} relationship="description">
      <Button appearance="transparent" className={s.headBtn} style={{ color: '#fff' }} icon={ctl.maxed ? <SquareMultiple16Regular /> : <Maximize16Regular />} data-testid="win-max"
        aria-label={`${ctl.maxed ? 'Restore' : 'Maximize'} this ${group ? 'group' : 'window'}`} onClick={() => ctl.onToggleMax(spotId)} />
    </Tooltip>
  </>);
  return (
    // A click or Tab into a window makes it the active one, never restoring or uncovering another (reveal: false).
    // Maximized docked: lifted over the whole grid (the grid is its only positioned ancestor), its node never moved, so
    // nothing remounts; the other docked windows are hidden (visibility only, so nothing refits).
    <div ref={frame} className={mergeClasses(s.frame, active && s.frameActive)} onMouseDownCapture={() => !active && setActiveWin(sheet.sessionId, winId, { reveal: false })} onFocusCapture={() => !active && setActiveWin(sheet.sessionId, winId, { reveal: false })}
      style={!floating && ctl.maxed ? { position: 'absolute', inset: 0, zIndex: 29 } : ctl.covered ? { visibility: 'hidden' } : floating && ctl.maxed ? { borderRadius: 0 } : undefined}
      data-view={front.view} data-win-id={winId} data-spot={spotId} {...(floating ? { 'data-float': '1' } : { 'data-dock-id': spotId })} {...(ctl.maxed ? { 'data-max': '1' } : {})}>
      {group ? (
        /* A group's header is its tab strip: drag a tab to move just that window, the empty part to move the whole group;
           drop another window here to add it as a tab. */
        <div ref={headRef} data-width={headWidth} className={s.head} data-tab-drop={spotId} data-tab-strip="1" style={{ background: v.color, cursor: 'grab', touchAction: 'none' }} onPointerDown={(e) => onDragStart(e, spotId, true)}
          title="Drag a tab to move that window, or the empty part of this bar to move the whole group; drop a window here to add it as a tab">
          <div className={s.strip} role="tablist" aria-label="Windows in this group">
            {members.map((m) => {
              const mi = viewInfo(m.view);
              const on = m.id === front.id;
              return (
                <div key={m.id} role="tab" aria-selected={on} tabIndex={on ? 0 : -1} data-tab-id={m.id} data-testid="group-tab" className={mergeClasses(s.tab, on && s.tabFront)}
                  onPointerDown={(e) => { e.stopPropagation(); onDragStart(e, m.id, false); }} onClick={() => show(m.id)}
                  onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); show(m.id); } }}>
                  <span className={s.chip} style={{ background: mi.color }} />
                  {on ? <>{headerItems(m.view)}{kindMenu}</> : <span className={s.tabLabel}>{mi.label}</span>}
                  <TabClose className={s.tabX} label={mi.label} onClose={() => closeTab(m.id)} />
                </div>
              );
            })}
          </div>
          <span style={{ flex: '0 0 8px' }} />
          {sizeButtons}
          <Tooltip content={`Close these ${members.length} windows (the session keeps running)`} relationship="label"><Button appearance="transparent" className={s.headBtn} style={{ color: '#fff' }} icon={<Dismiss16Regular />} aria-label="Close this group" onClick={closeAll} /></Tooltip>
        </div>
      ) : (
        /* The header is the drag handle: drag it onto another window's edge to dock it there, or anywhere else to float it. */
        <div ref={headRef} data-width={headWidth} className={s.head} data-tab-drop={spotId} style={{ background: v.color, cursor: 'grab', touchAction: 'none' }} onPointerDown={(e) => onDragStart(e, spotId, true)}
          title="Drag to move this window: drop on another window's edge to dock it, in its middle to swap, on its header to add it as a tab, or anywhere else to float it; double-click to maximize or restore">
          {headerItems(front.view)}
          {kindMenu}
          {/* One line: in a narrow window it is cut short (…) rather than wrapping onto a second line of the header. */}
          {floating && headWidth === 'wide' && <Text size={200} style={{ color: '#fff', opacity: 0.85, marginLeft: 4, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>floating · drag me to dock</Text>}
          <span style={{ flex: 1 }} />
          {sizeButtons}
          <Tooltip content="Close this window (the session keeps running)" relationship="label"><Button appearance="transparent" className={s.headBtn} style={{ color: '#fff' }} icon={<Dismiss16Regular />} onClick={close} /></Tooltip>
        </div>
      )}
      {/* Every window's body sits in a div keyed by its id, in the order of their ids rather than the tabs': moving a tab,
          or a plain window becoming a group, then never moves or rebuilds a body (an iframe moved in the page reloads). */}
      <div className={s.body}>
        {members.filter((m) => mounted.has(m.id)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((m) => (
          <div key={m.id} className={s.member} {...(group ? { 'data-member': m.id, 'data-win-id': m.id, 'data-view': m.view } : {})} style={m.id === front.id ? undefined : { display: 'none' }}>
            <ViewBody kind={m.view} session={session} scale={m.scale} winId={m.id} />
          </div>
        ))}
      </div>
    </div>
  );
}

type HandleEdge = keyof typeof HANDLE_EDGES;
const HANDLES: HandleEdge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
const CURSOR: Record<HandleEdge, string> = { n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize' };
/**
 * The resize handles around a floating window (Windows 11 windows, 4.1): edges reach 5 px outside and 3 px inside (the
 * top 2 px inside, so the title bar stays a drag handle), corners are 14 px squares on the corner; on a touch or pen
 * screen edges reach 12 px outside and 4 px inside and corners are 28 px. Corners sit above edges.
 */
const useHandleStyles = makeStyles({
  h: { position: 'absolute', touchAction: 'none', zIndex: 2, background: 'transparent' },
  corner: { zIndex: 3 },
  n: { left: '7px', right: '7px', top: '-5px', height: '7px', '@media (any-pointer: coarse)': { left: '14px', right: '14px', top: '-12px', height: '16px' } },
  s: { left: '7px', right: '7px', bottom: '-5px', height: '8px', '@media (any-pointer: coarse)': { left: '14px', right: '14px', bottom: '-12px', height: '16px' } },
  e: { top: '7px', bottom: '7px', right: '-5px', width: '8px', '@media (any-pointer: coarse)': { top: '14px', bottom: '14px', right: '-12px', width: '16px' } },
  w: { top: '7px', bottom: '7px', left: '-5px', width: '8px', '@media (any-pointer: coarse)': { top: '14px', bottom: '14px', left: '-12px', width: '16px' } },
  ne: { top: '-7px', right: '-7px', width: '14px', height: '14px', '@media (any-pointer: coarse)': { top: '-14px', right: '-14px', width: '28px', height: '28px' } },
  nw: { top: '-7px', left: '-7px', width: '14px', height: '14px', '@media (any-pointer: coarse)': { top: '-14px', left: '-14px', width: '28px', height: '28px' } },
  se: { bottom: '-7px', right: '-7px', width: '14px', height: '14px', '@media (any-pointer: coarse)': { bottom: '-14px', right: '-14px', width: '28px', height: '28px' } },
  sw: { bottom: '-7px', left: '-7px', width: '14px', height: '14px', '@media (any-pointer: coarse)': { bottom: '-14px', left: '-14px', width: '28px', height: '28px' } },
});

/** The smallest a floating window gets: 260 x 160 CSS px. */
const MIN_W = 260, MIN_H = 160;

/**
 * A floating window: positioned in fractions of the grid, resized from any edge or corner (Windows 11 windows).
 * Maximized it fills the grid (its own rect kept for Restore); minimized it stays mounted, not shown (a Terminal keeps
 * its connection and never reports a size). `live`: where a drag shows it now; `rank`: its place in the stack.
 */
function FloatBox({ sheet, f, session, onDragStart, live, rank, raised, ctl }: { sheet: Sheet; f: Float; session: SessionView; onDragStart: DragStart; live?: FloatRect; rank: number; raised: boolean; ctl: WinCtlProps }) {
  const update = useWorkbook((w) => w.update);
  const hs = useHandleStyles();
  const ref = useRef<HTMLDivElement>(null);
  // An edge resize under way: the rect it shows now (nothing saved until the pointer comes up).
  const [sizing, setSizing] = useState<FloatRect | null>(null);
  const stopRef = useRef<(() => void) | null>(null);
  useEffect(() => () => stopRef.current?.(), []);
  const min = f.min === true;
  const maxed = ctl.maxed && !live;

  const startResize = (e: React.PointerEvent<HTMLDivElement>, edge: HandleEdge) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const grid = ref.current?.parentElement;
    if (!grid) return;
    e.preventDefault();
    e.stopPropagation();
    const handle = e.currentTarget;
    try { handle.setPointerCapture(e.pointerId); } catch { /* the pointer has gone */ }
    bringToFront(sheet.sessionId, f.id);
    const g = grid.getBoundingClientRect();
    if (!g.width || !g.height) return;
    const z = zoomOf(grid);
    // From the box as it shows, not its saved rect: a size saved on a wider screen can be below the smallest here
    // (shown at 260 x 160) or pulled back onto the grid, and starting from the saved one would make the far edge jump.
    const b = ref.current!.getBoundingClientRect();
    const start: FloatRect = b.width && b.height
      ? { x: (b.left - g.left) / g.width, y: (b.top - g.top) / g.height, w: b.width / g.width, h: b.height / g.height }
      : { x: f.x, y: f.y, w: f.w, h: f.h };
    const sx = e.clientX, sy = e.clientY;
    const minF = { w: (MIN_W * z) / g.width, h: (MIN_H * z) / g.height };
    let rect = start;
    const move = (ev: PointerEvent) => { if (ev.pointerId !== e.pointerId) return; rect = resizeRect(start, HANDLE_EDGES[edge], (ev.clientX - sx) / g.width, (ev.clientY - sy) / g.height, minF); setSizing(rect); };
    const end = (save: boolean) => {
      stop();
      setSizing(null);
      if (!save || (rect.x === start.x && rect.y === start.y && rect.w === start.w && rect.h === start.h)) return;
      // One save, on the way up; an edge resize ends a snap (its size is its own now).
      const r = rect;
      update(sheet.sessionId, (l) => ({ ...l, floats: floatsOf(l).map((x) => { if (x.id !== f.id) return x; const { snapped: _s, ...rest } = x; return { ...rest, ...r }; }) }) as Layout);
    };
    const up = (ev: PointerEvent) => { if (ev.pointerId === e.pointerId) end(true); };
    // The tablet's edge swipe cancels the pointer: back to where it was, nothing saved.
    const cancel = (ev: PointerEvent) => { if (ev.pointerId === e.pointerId) end(false); };
    const offEsc = catchEsc(() => end(false));
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      offEsc();
      stopRef.current = null;
    };
    stopRef.current = stop;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
  };

  const r = sizing ?? live ?? f;
  // Kept on the grid when the grid is smaller than its own size allows (its smallest is in px).
  const box: React.CSSProperties = maxed
    ? { left: 0, top: 0, width: '100%', height: '100%' }
    : {
      left: `max(0px, min(${r.x * 100}%, calc(100% - max(${r.w * 100}%, ${MIN_W}px))))`, top: `max(0px, min(${r.y * 100}%, calc(100% - max(${r.h * 100}%, ${MIN_H}px))))`,
      width: `${r.w * 100}%`, height: `${r.h * 100}%`, minWidth: MIN_W, minHeight: MIN_H, borderRadius: 8, boxShadow: '0 12px 40px rgba(0,0,0,.45)',
    };
  return (
    <div ref={ref} data-testid="float-window" data-spot-box={f.id} {...(maxed ? { 'data-max': '1' } : {})} {...(min ? { 'data-min': '1' } : {})} {...(f.snapped ? { 'data-snapped': '1' } : {})}
      onPointerDownCapture={() => bringToFront(sheet.sessionId, f.id)}
      style={{ position: 'absolute', ...box, zIndex: raised ? 53 : floatZ(rank), ...(min ? { display: 'none' } : {}) }}>
      <WindowFrame sheet={sheet} win={f} session={session} onDragStart={onDragStart} floating ctl={{ ...ctl, maxed: ctl.maxed && !live }} />
      {!maxed && !min && !live && HANDLES.map((edge) => (
        <div key={edge} aria-hidden="true" data-testid="resize-handle" data-edge={edge} className={mergeClasses(hs.h, hs[edge], edge.length === 2 && hs.corner)} style={{ cursor: CURSOR[edge] }}
          onPointerDown={(e) => startResize(e, edge)} />
      ))}
    </div>
  );
}

type Zone = { left: number; top: number; width: number; height: number };
/**
 * A drag under way. `id`: the window dragged (a tab's own id, or the spot's with `whole`); `spot`: its spot when the
 * press began. `bar`: where a tab would go in a header's strip (grid x); `label`: what the guide says; `stay`: dropping
 * here changes nothing (a window's own header); `hint`: the guide only shows where docking is (the middle of an empty
 * worksheet), the drop isn't there. Zones and positions are client px from the grid's top-left.
 * `float`: a floating spot dragged whole: where the pointer holds it (`gx`, `gy`: grid fractions from its top-left), the
 * size it shows (`w`, `h`: its own size back when it was maximized or snapped, `unsnap`), where on its title bar it was
 * grabbed (`grabFx` of its width, `grabDy` below its top) and `before`, its own rect when the drag started.
 * `snap`: the snap zone under the pointer (Windows 11 windows); `shift`: Shift is down, so that zone docks instead.
 * `restores`: the spot is maximized or snapped and dragged whole: the drop always saves it without that. `arm`: this
 * press counts towards a double-click or double-tap on the title bar. `slop`: how far (client px) the pointer moves
 * before the press becomes a drag. `pointerId`: the pointer that pressed; every other pointer is ignored until it lets go.
 */
interface Drag {
  id: string; spot: string; whole: boolean; started: boolean; sx: number; sy: number; x: number; y: number; target: DockTarget | null; zone: Zone | null;
  bar?: number; label?: string; stay?: boolean; hint?: boolean; snap?: SnapKind; shift?: boolean;
  float?: { gx: number; gy: number; w: number; h: number; unsnap: boolean; grabFx: number; grabDy: number; before: FloatRect };
  restores: boolean; arm: boolean; pointerType: string; slop: number; pointerId: number;
}
/** The last press on a title bar that didn't become a drag (for the double-click and double-tap). */
interface Tap { t: number; x: number; y: number; spot: string }

/** `screen`: this is Screen 2 or 3, where a session starts with nothing on it. */
function Grid({ sheet, session, screen }: { sheet: Sheet; session: SessionView; screen?: Extra }) {
  const s = useStyles();
  const update = useWorkbook((w) => w.update);
  const cols = sheet.layout.cols;
  const floats = floatsOf(sheet.layout);
  const sid = sheet.sessionId;
  const gridRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const tapRef = useRef<Tap | null>(null);
  const stopDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => stopDrag.current?.(), []);
  // Sizes are stored once the drag settles, not on every frame (that would re-render every window while dragging).
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const later = (k: string, fn: () => void) => { clearTimeout(timers.current.get(k)); timers.current.set(k, setTimeout(fn, 350)); };
  const setColSizes = (sizes: number[]) => later('cols', () => update(sid, (l) => ({ ...l, cols: l.cols.map((c, i) => ({ ...c, size: sizes[i] ?? c.size })) })));
  const setWinSizes = (colId: string, sizes: number[]) => later(colId, () => update(sid, (l) => ({ ...l, cols: l.cols.map((c) => (c.id !== colId ? c : { ...c, windows: c.windows.map((w, i) => ({ ...w, size: sizes[i] ?? w.size })) })) })));

  // Text put into the Conversation's message box (a dropped file's path, Send to, Fix with Claude, a Pick, from another
  // screen) brings the Conversation window into view, so the text never lands in a hidden box: back from minimized,
  // uncovered from under a maximized window, its tab in front of its group, raised over the other floats (setActiveWin
  // with reveal). Only this grid's own worksheet. It isn't window use: a Pick or a dropped file is no click on
  // the Conversation, so it goes the quiet way (frontQuietly).
  useEffect(() => {
    const h = (ev: Event) => {
      if ((ev as CustomEvent<{ sessionId?: string }>).detail?.sessionId !== sid) return;
      const sh = useWorkbook.getState().sheets.find((x) => x.sessionId === sid);
      if (!sh) return;
      const l = sh.layout;
      const convs = winsOf(l).filter((w) => w.view === 'conversation');
      // With two Conversation windows, the one most in view: in front of its spot, then not minimized, then not covered
      // by a maximized window (a docked one under another docked or a floating one maximized); the first in the layout
      // on a tie.
      const docMax = l.cols.some((c) => c.windows.some((w) => w.max === true));
      const fls = floatsOf(l);
      const floatMax = fls.some((f) => f.max === true && f.min !== true);
      const ranks = stackRanks(useWinCtl.getState().stack[sid], fls.map((f) => f.id), sh.activeWin ? spotOf(l, sh.activeWin)?.spot.id : undefined);
      const inView = (id: string) => {
        const at = spotOf(l, id);
        if (!at) return 0;
        const sp = at.spot as Float;
        const front = frontOf(sp).id === id ? 4 : 0;
        const shown = at.float ? (sp.min === true ? 0 : 2) : 2;
        // Docked: covered by another docked window maximized, or by any float maximized and showing (even when it is
        // maximized itself). Floating: covered by a float maximized and showing in front of it.
        const r = ranks.get(sp.id) ?? 0;
        const uncovered = at.float
          ? (fls.some((f) => f.id !== sp.id && f.max === true && f.min !== true && (ranks.get(f.id) ?? 0) > r) ? 0 : 1)
          : ((sp.max === true || !docMax) && !floatMax ? 1 : 0);
        return front + shown + uncovered;
      };
      const conv = convs.reduce<Win | undefined>((best, w) => (!best || inView(w.id) > inView(best.id) ? w : best), undefined);
      if (conv) frontQuietly(sid, conv.id);
    };
    window.addEventListener('cw-insert', h);
    return () => window.removeEventListener('cw-insert', h);
  }, [sid]);

  /** Maximize or restore a spot (button, double-click, double-tap, menu). A float maximized comes in front. */
  const toggleMax = (spotId: string) => {
    const at = spotOf(useWorkbook.getState().sheets.find((x) => x.sessionId === sid)?.layout ?? sheet.layout, spotId);
    if (!at) return;
    const on = !at.spot.max;
    update(sid, (l) => setMax(l, spotId, on));
    if (at.float) bringToFront(sid, at.spot.id);
  };
  /**
   * Minimize a floating spot: it waits in the Minimized bar, still mounted. The active window, when it was in it, becomes
   * the top float still showing, else the first docked window; the keyboard's focus goes to its chip.
   */
  const minimize = (spotId: string) => {
    const sh = useWorkbook.getState().sheets.find((x) => x.sessionId === sid);
    const at = sh && spotOf(sh.layout, spotId);
    if (!sh || !at?.float) return;
    const id = at.spot.id;
    update(sid, (l) => setMin(l, id, true));
    noteMinimized(sid, id);
    if (sh.activeWin && membersOf(at.spot).some((m) => m.id === sh.activeWin)) {
      const fl = floatsOf(sh.layout).filter((f) => f.id !== id && f.min !== true);
      const ranks = stackRanks(useWinCtl.getState().stack[sid], floatsOf(sh.layout).map((f) => f.id));
      const top = fl.sort((a, b) => (ranks.get(b.id) ?? 0) - (ranks.get(a.id) ?? 0))[0];
      const next = top ?? sh.layout.cols[0]?.windows[0];
      if (next) useWorkbook.getState().setActiveWin(sid, frontOf(next).id, { reveal: false });
    }
    setTimeout(() => document.querySelector<HTMLElement>(`[data-testid="min-chip"][data-spot="${CSS.escape(id)}"]`)?.focus(), 0);
  };
  const presenting = usePresenting();
  const ctlFor = (maxed: boolean, covered = false): WinCtlProps => ({ maxed, covered, onToggleMax: toggleMax, onMinimize: minimize, noMin: presenting });

  /** Where a drop at (x, y) would go, and the area to highlight (client px from the grid's top-left). */
  const targetAt = (x: number, y: number, dragId: string, whole: boolean, shift = false): Pick<Drag, 'target' | 'zone' | 'bar' | 'label' | 'stay' | 'hint' | 'snap'> => {
    const g = gridRef.current!.getBoundingClientRect();
    const from = spotOf(sheet.layout, dragId);
    const own = from?.spot.id;
    const alone = whole || !from || !isGroup(from.spot); // the whole spot moves
    const edgeZone = (edge: 'left' | 'right') => { const w = Math.min(160, g.width / 6); return { left: edge === 'left' ? 0 : g.width - w, top: 0, width: w, height: g.height }; };
    // A maximized float showing (other than the one moving) covers the whole grid: nothing docks under it, out of sight,
    // not even at the edges or with Shift held; dropped anywhere but on a header, the window floats in front (third
    // review, must-fix 1; fourth review: Shift too).
    const covered = maxFloatCovers(sheet.layout, alone ? own : undefined);
    // A floating window dragged whole snaps at the grid's edges (Windows 11 windows, D1): its left or right half, a
    // quarter at a corner, the whole worksheet at the top. Shift at the drop docks it at that edge instead, unless a
    // maximized float covers the grid: then it only snaps.
    if (whole && from?.float) {
      const k = snapAt(x - g.left, y - g.top, { w: g.width, h: g.height }, zoomOf(gridRef.current));
      if (k) {
        if (shift && k !== 'max' && !covered) { const edge = k === 'left' || k === 'tl' || k === 'bl' ? 'left' : 'right'; return { target: { edge }, zone: edgeZone(edge), snap: k }; }
        return { target: null, zone: null, snap: k };
      }
    }
    // Over a window's header (the top window under the pointer): add as a tab there, or move the tab within its own strip.
    for (const e of document.elementsFromPoint?.(x, y) ?? []) {
      const fr = e.closest('[data-spot]');
      if (!fr) continue;
      if (fr.getAttribute('data-spot') === own && alone && fr.hasAttribute('data-float')) continue; // a float moving under the pointer
      const head = e.closest<HTMLElement>('[data-tab-drop]');
      if (!head || !fr.contains(head)) break;
      const spotId = head.getAttribute('data-tab-drop')!;
      const hr = head.getBoundingClientRect();
      const zone = { left: hr.left - g.left, top: hr.top - g.top, width: hr.width, height: hr.height };
      if (spotId === own && alone) return { target: null, zone: null, stay: true }; // its own header: nothing
      const tabs = [...head.querySelectorAll<HTMLElement>('[data-tab-id]')].map((t) => t.getBoundingClientRect());
      // A plain window's header is a strip of one tab: its left half puts the window before it, its right half after.
      const slots = tabs.length ? tabs : [hr];
      let index = slots.findIndex((r) => x < r.left + r.width / 2);
      if (index < 0) index = slots.length;
      const bar = (index < slots.length ? slots[index].left : slots[slots.length - 1].right) - g.left;
      return { target: { winId: spotId, side: 'tab', index }, zone, bar, label: spotId === own ? 'Move tab here' : 'Add as a tab' };
    }
    // Nothing docked yet (a screen starts empty, and windows land there floating): the middle of the grid
    // docks the window as its first column (D5); anywhere else it floats, so a float can be moved and snapped there. The
    // guide shows the middle as soon as the drag starts.
    if (covered) return { target: null, zone: null };
    if (!cols.length) {
      const box = { left: g.width * 0.3, top: g.height * 0.3, width: g.width * 0.4, height: g.height * 0.4 };
      const px0 = x - g.left, py0 = y - g.top;
      const inBox = px0 >= box.left && px0 <= box.left + box.width && py0 >= box.top && py0 <= box.top + box.height;
      return inBox ? { target: { edge: 'left' }, zone: box } : { target: null, zone: box, hint: true };
    }
    if (x - g.left < 28) return { target: { edge: 'left' }, zone: edgeZone('left') };
    if (g.right - x < 28) return { target: { edge: 'right' }, zone: edgeZone('right') };
    // A tab dragged out may dock beside its own group; a whole spot never docks against itself. A maximized window's body
    // hides what is under it, dropped there the window floats: a float's (its own too, while one of its tabs is dragged
    // out), and a docked group's own while its tab is dragged (the group stays lifted; its strip reorders, the edges dock).
    let el: HTMLElement | undefined;
    for (const e of document.elementsFromPoint(x, y)) {
      const mx = e.closest('[data-max="1"][data-spot]');
      const mine = mx?.getAttribute('data-spot') === own;
      if (mx && (mx.hasAttribute('data-float') ? !mine || !alone : mine && !alone)) break;
      const d = e.closest<HTMLElement>('[data-dock-id]');
      if (d && !(alone && d.getAttribute('data-dock-id') === own)) { el = d; break; }
    }
    if (!el) return { target: null, zone: null };
    const r = el.getBoundingClientRect();
    const side = sideAt(r, x, y);
    const L = r.left - g.left, T = r.top - g.top;
    const zone = side === 'left' ? { left: L, top: T, width: r.width / 2, height: r.height }
      : side === 'right' ? { left: L + r.width / 2, top: T, width: r.width / 2, height: r.height }
      : side === 'top' ? { left: L, top: T, width: r.width, height: r.height / 2 }
      : side === 'bottom' ? { left: L, top: T + r.height / 2, width: r.width, height: r.height / 2 }
      : { left: L, top: T, width: r.width, height: r.height };
    return { target: { winId: el.getAttribute('data-dock-id')!, side }, zone };
  };

  /** Where a floating spot dragged whole shows now (grid fractions). */
  const liveRect = (d: Drag, g: DOMRect): FloatRect | undefined => {
    if (!d.float || !g.width || !g.height) return undefined;
    const fx = (d.x - g.left) / g.width, fy = (d.y - g.top) / g.height;
    const fl = d.float;
    if (fl.unsnap) return unsnapRect({ id: d.id, view: 'files', size: 0, scale: 1, x: 0, y: 0, w: fl.w, h: fl.h }, fx, fy, fl.grabFx, fl.grabDy);
    return { x: fx - fl.gx, y: fy - fl.gy, w: fl.w, h: fl.h };
  };

  /** A press on a title bar that didn't become a drag: the second within 400 ms and a few px maximizes or restores. */
  const tapped = (cur: Drag, ev: PointerEvent | undefined) => {
    if (!cur.arm || !ev) { tapRef.current = null; return; }
    const now = Date.now(), last = tapRef.current;
    const near = cur.pointerType === 'mouse' ? 8 : 24;
    if (last && last.spot === cur.spot && now - last.t <= 400 && Math.hypot(ev.clientX - last.x, ev.clientY - last.y) <= near) {
      tapRef.current = null;
      toggleMax(cur.spot);
      return;
    }
    tapRef.current = { t: now, x: ev.clientX, y: ev.clientY, spot: cur.spot };
  };

  const onDragStart: DragStart = (e, winId, whole) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button, input, [role="menuitem"]')) return;
    // A second finger (or another kind of pointer) pressing a title bar while a pointer drags is ignored: it never drops
    // that drag. The same pointer pressing again (a mouse whose release was lost), or a first finger after a touch whose
    // lift never came (it is the primary one again, so no other finger is down), starts over.
    const held = dragRef.current;
    if (held && held.pointerId !== e.pointerId && (!e.isPrimary || (e.pointerType || 'mouse') !== held.pointerType)) return;
    const grid = gridRef.current;
    if (!grid) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); // keep the pointer even over iframes/canvases
    const g = grid.getBoundingClientRect();
    const at = spotOf(sheet.layout, winId);
    const spot = at?.spot;
    // A floating spot follows the pointer while it is dragged whole; a tab dragged out of it leaves it where it is.
    const fl = whole && at?.float ? (spot as Float) : undefined;
    let float: Drag['float'];
    if (fl) {
      const fx = g.width ? (e.clientX - g.left) / g.width : 0, fy = g.height ? (e.clientY - g.top) / g.height : 0;
      const shown = fl.max ? { x: 0, y: 0, w: 1, h: 1 } : fl; // maximized, it fills the grid
      const unsnap = fl.max === true || !!fl.snapped;
      float = { gx: fx - shown.x, gy: fy - shown.y, w: unsnap && !fl.max ? fl.snapped!.w : fl.w, h: unsnap && !fl.max ? fl.snapped!.h : fl.h, unsnap,
        grabFx: shown.w ? (fx - shown.x) / shown.w : 0.5, grabDy: fy - shown.y, before: { x: fl.x, y: fl.y, w: fl.w, h: fl.h } };
      if (fl.max && fl.snapped) { float.w = fl.snapped.w; float.h = fl.snapped.h; }
    }
    // A press on a group's back tab only brings it to the front: it never counts towards a double-click.
    const arm = !!spot && (whole || frontOf(spot).id === winId);
    const d: Drag = { id: winId, spot: spot?.id ?? winId, whole, started: false, sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY, target: null, zone: null, float,
      // Only a whole drag saves the spot restored: a tab's Esc or a drop on its own strip keeps the group maximized or
      // snapped (a maximized group, docked or floating, stays lifted while its tab is dragged).
      restores: whole && !!spot && (spot.max === true || (!!at?.float && !!(spot as Float).snapped)), arm, pointerType: e.pointerType || 'mouse', shift: e.shiftKey,
      // A finger or pen slips more than a mouse: a maximized or snapped window (whose drag restores or unsnaps it at once)
      // needs 12 px, so a slip while double-tapping it is no drag.
      slop: (e.pointerType || 'mouse') !== 'mouse' && (spot?.max === true || (!!at?.float && !!(spot as Float).snapped)) ? 12 : 6, pointerId: e.pointerId };
    dragRef.current = d;
    const retarget = (cur: Drag): Drag => (cur.started ? { ...cur, bar: undefined, label: undefined, stay: undefined, hint: undefined, snap: undefined, ...targetAt(cur.x, cur.y, cur.id, cur.whole, !!cur.shift) } : cur);
    // Only the pointer that started the drag moves, drops or cancels it (a second finger, or a Terminal's own touch the
    // browser cancels, never does), as with an edge resize.
    const move = (ev: PointerEvent) => {
      const cur = dragRef.current;
      if (!cur || ev.pointerId !== cur.pointerId) return;
      const started = cur.started || Math.hypot(ev.clientX - cur.sx, ev.clientY - cur.sy) > cur.slop;
      const next = retarget({ ...cur, started, x: ev.clientX, y: ev.clientY, shift: ev.shiftKey });
      dragRef.current = next;
      if (started) setDrag(next);
    };
    // Shift switches the snap preview to the dock guide without the pointer moving.
    const keys = (ev: KeyboardEvent) => {
      const cur = dragRef.current;
      if (!cur || ev.key !== 'Shift' || !!cur.shift === (ev.type === 'keydown')) return;
      const next = retarget({ ...cur, shift: ev.type === 'keydown' });
      dragRef.current = next;
      if (next.started) setDrag(next);
    };
    const finish = (how: 'up' | 'cancel' | 'esc', ev?: PointerEvent) => {
      stop();
      const cur = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (!cur) return;
      if (!cur.started) { if (how === 'up') tapped(cur, ev); else tapRef.current = null; return; }
      tapRef.current = null;
      const opts = { whole: cur.whole };
      // A drag the browser cancels (the tablet's edge swipe) is not the user's choice: a maximized window stays maximized,
      // docked or floating, and nothing is saved.
      if (how === 'cancel' && cur.restores && spotOf(useWorkbook.getState().sheets.find((x) => x.sessionId === sid)?.layout ?? sheet.layout, cur.id)?.spot.max === true) return;
      // Esc, a drop on its own header, or a cancelled drag of a docked window or a tab: nothing moves. A maximized window
      // released by Esc or on its own header is restored, never put back maximized (it showed restored while it was
      // dragged): docked, back in its place; floating, as Restore puts it (a snapped one keeps its snap). A float that is
      // only snapped stays snapped, its remembered size kept, and nothing is saved, as Esc on an edge resize.
      if (how === 'esc' || cur.stay || (how === 'cancel' && !cur.float)) {
        if (cur.restores && how !== 'cancel') update(sid, (l) => { const at = spotOf(l, cur.id); return !at ? l : at.float ? (at.spot.max === true ? setMax(l, at.spot.id, false) : l) : plainSpot(l, cur.id); });
        return;
      }
      if (cur.float && how === 'up' && cur.snap) {
        const k = cur.snap, shift = ev?.shiftKey ?? !!cur.shift;
        const now = useWorkbook.getState().sheets.find((x) => x.sessionId === sid)?.layout ?? sheet.layout;
        if (shift && k !== 'max' && !maxFloatCovers(now, cur.spot)) { const edge = k === 'left' || k === 'tl' || k === 'bl' ? 'left' : 'right'; update(sid, (l) => moveWin(l, cur.id, { edge }, opts)); return; }
        const before = cur.float.before;
        update(sid, (l) => snapFloat(l, cur.id, k, before));
        bringToFront(sid, cur.spot);
        return;
      }
      // A cancelled drag of a floating window (the tablet's edge swipe cancels the pointer at the edge) never snaps or
      // docks: it stays where it is now.
      if (cur.target && how !== 'cancel') {
        const t = cur.target;
        // A dock clears a docked max (moveWin); a tab added to another window's tabs leaves it (a maximized docked group
        // stays lifted while its tab is dragged, so the only headers in reach are its own strip and floats').
        const before = layoutOf(sid);
        update(sid, (l) => moveWin(l, cur.id, t, opts));
        raiseNewFloats(sid, before); // a swap: the docked window now floats where the float was
        raiseIfFloat(sid, cur.id);
        return;
      }
      const gg = gridRef.current?.getBoundingClientRect();
      if (!gg || !gg.width || !gg.height) return;
      // Dropped on no docking point: it floats right there (a float at the size it shows now), in front of the others.
      const fx = (cur.x - gg.left) / gg.width, fy = (cur.y - gg.top) / gg.height;
      const rect = liveRect(cur, gg) ?? { x: fx - 0.18, y: fy - 0.02, w: 0.36, h: 0.55 };
      update(sid, (l) => moveWin(l, cur.id, { float: rect }, opts));
      raiseIfFloat(sid, cur.id);
    };
    const up = (ev: PointerEvent) => { if (ev.pointerId === d.pointerId) finish('up', ev); };
    const cancel = (ev: PointerEvent) => { if (ev.pointerId === d.pointerId) finish('cancel', ev); };
    const offEsc = catchEsc(() => finish('esc'));
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', keys);
      window.removeEventListener('keyup', keys);
      offEsc();
      stopDrag.current = null;
    };
    stopDrag.current?.();
    stopDrag.current = stop;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', keys);
    window.addEventListener('keyup', keys);
  };

  const spotKeys = useSpotKeys(cols.flatMap((c) => c.windows), floats);
  const keyOf = (w: Win) => spotKeys.get(w.id) ?? w.id;
  const key = cols.map((c) => c.id + ':' + c.windows.map(keyOf).join(',')).join('|');
  // Measured only while a drag shows its guides (each is a forced layout).
  const g = drag?.started ? gridRef.current?.getBoundingClientRect() : undefined;
  const z = drag?.started ? zoomOf(gridRef.current) : 1;
  const live = drag?.started && g ? liveRect(drag, g) : undefined;
  const dragged = drag ? winsOf(sheet.layout).find((w) => w.id === drag.id) : undefined;
  const draggedSpot = drag && dragged ? spotOf(sheet.layout, drag.id)?.spot : undefined;
  // A whole group says how many windows go with it ("Inbox (3 windows)"); a single window or tab, its own name.
  const dragLabel = !dragged ? '' : drag?.whole && draggedSpot && isGroup(draggedSpot) ? `${groupName(draggedSpot)} (${membersOf(draggedSpot).length} windows)` : viewInfo(dragged.view).label;
  const dragColor = dragged ? viewInfo(draggedSpot && drag?.whole ? frontOf(draggedSpot).view : dragged.view).color : '';
  // A maximized docked window covers the grid, the others hidden under it; while it is dragged it shows restored.
  const dockMax = cols.flatMap((c) => c.windows).find((w) => w.max === true);
  // A tab dragged out of it leaves the group lifted (third review, must-fix 2): its own strip stays where it is, so a drop
  // there reorders; its body hides the windows under it (a drop there floats the tab in front); the edges dock the tab and
  // show every docked window again (moveWin clears the max).
  const dockMaxShown = dockMax && !(drag?.started && drag.whole && drag.spot === dockMax.id) ? dockMax.id : undefined;
  // Stacking: z-index only, by the order this page brought floats in front (never moving their nodes).
  const stack = useWinCtl((x) => x.stack[sid]);
  const activeSpot = sheet.activeWin ? spotOf(sheet.layout, sheet.activeWin)?.spot.id : undefined;
  const ranks = stackRanks(stack, floats.map((f) => f.id), activeSpot);
  const snapShown = drag?.started && drag.snap && !drag.target ? drag.snap : undefined;
  const pos = (v: number) => v / z; // client px from the grid's corner, as CSS px
  return (
    <div ref={gridRef} style={{ position: 'relative', height: '100%', minHeight: 0 }} data-testid="sheet-grid">
      {screen && !cols.length && !floats.length ? (
        <div className={s.empty} data-testid="screen-empty"><div>
          <Text size={500} weight="semibold" block>Nothing on {screenName(screen)} for {sessionLabel(session)} yet.</Text>
          <Text block>Use Add window above, or a window's menu › Move to › {screenName(screen)}.</Text>
        </div></div>
      ) : !cols.length && <div className={s.empty}><div><Text size={500} weight="semibold" block>No docked windows</Text><Text block>Use Add window in the menu bar, then drag it by its header to the middle to dock it.</Text></div></div>}
      {cols.length > 0 && (
        <PanelGroup key={key} direction="horizontal" onLayout={setColSizes}>
          {cols.map((c, i) => (
            <Fragment key={c.id}>
              {i > 0 && <PanelResizeHandle className={s.hResize} style={dockMaxShown ? { visibility: 'hidden' } : undefined}><div className={s.grip} style={{ width: 4, height: '100%' }} /></PanelResizeHandle>}
              <Panel id={c.id} order={i} defaultSize={c.size} minSize={8}>
                {/* Each column splits its own height: resizing a window only moves its neighbour in this column. */}
                <PanelGroup direction="vertical" onLayout={(sz) => setWinSizes(c.id, sz)}>
                  {c.windows.map((w, j) => (
                    <Fragment key={keyOf(w)}>
                      {j > 0 && <PanelResizeHandle className={s.vResize} style={dockMaxShown ? { visibility: 'hidden' } : undefined}><div className={s.grip} style={{ height: 4, width: '100%' }} /></PanelResizeHandle>}
                      <Panel id={keyOf(w)} order={j} defaultSize={w.size} minSize={8}>
                        <WindowFrame sheet={sheet} win={w} session={session} onDragStart={onDragStart} ctl={ctlFor(w.id === dockMaxShown, !!dockMaxShown && w.id !== dockMaxShown)} />
                      </Panel>
                    </Fragment>
                  ))}
                </PanelGroup>
              </Panel>
            </Fragment>
          ))}
        </PanelGroup>
      )}
      {floats.map((f) => {
        const isDragged = !!drag?.started && drag.whole && drag.id === f.id;
        return <FloatBox key={keyOf(f)} sheet={sheet} f={f} session={session} onDragStart={onDragStart} live={isDragged ? live : undefined} rank={ranks.get(f.id) ?? 0} raised={isDragged} ctl={ctlFor(f.max === true)} />;
      })}
      {drag?.started && (
        <>
          {/* Snap preview (Windows 11 windows): where the floating window will land, frosted, under the window itself. */}
          {snapShown && (() => { const r = snapRect(snapShown); return <div data-testid="snap-zone" data-snap={snapShown} style={{ position: 'absolute', left: `calc(${r.x * 100}% + 6px)`, top: `calc(${r.y * 100}% + 6px)`, width: `calc(${r.w * 100}% - 12px)`, height: `calc(${r.h * 100}% - 12px)`, background: 'rgba(255,255,255,.22)', backdropFilter: 'blur(8px)', border: '2px solid rgba(255,255,255,.9)', borderRadius: 10, zIndex: 52, pointerEvents: 'none', boxShadow: '0 8px 30px rgba(0,0,0,.25)' }} />; })()}
          {snapShown && g && <div data-testid="snap-label" style={{ position: 'absolute', left: pos(drag.x - g.left) + 14, top: pos(drag.y - g.top) + 14, zIndex: 60, pointerEvents: 'none', background: '#1e293b', color: '#fff', padding: '6px 12px', borderRadius: 999, boxShadow: '0 6px 20px rgba(0,0,0,.35)', fontWeight: 600, whiteSpace: 'nowrap' }}>{SNAP_LABEL[snapShown]}</div>}
          {/* Docking guide: where the window will go if dropped now. */}
          {drag.zone && !drag.hint && <div data-testid="dock-zone" style={{ position: 'absolute', ...px(drag.zone, z), background: 'rgba(37,99,235,.28)', border: '3px solid #2563eb', borderRadius: 8, zIndex: 55, pointerEvents: 'none', display: 'grid', placeItems: 'center' }}>
            <Text weight="semibold" style={{ color: '#fff', background: '#2563eb', padding: '4px 10px', borderRadius: 6 }}>{drag.label ?? (cols.length ? zoneLabel(drag.target) : 'Dock here')}</Text>
          </div>}
          {/* An empty worksheet: where docking is, before the pointer is there. */}
          {drag.zone && drag.hint && !snapShown && <div data-testid="dock-hint" style={{ position: 'absolute', ...px(drag.zone, z), border: '3px dashed rgba(37,99,235,.7)', borderRadius: 8, zIndex: 55, pointerEvents: 'none', display: 'grid', placeItems: 'center' }}>
            <Text weight="semibold" style={{ color: '#2563eb', background: 'rgba(255,255,255,.85)', padding: '4px 10px', borderRadius: 6 }}>Drop here to dock</Text>
          </div>}
          {/* Where the tab goes in the header's strip. */}
          {drag.zone && drag.bar !== undefined && <div data-testid="tab-insert" style={{ position: 'absolute', left: pos(drag.bar) - 1, top: pos(drag.zone.top), width: 3, height: pos(drag.zone.height), background: '#fff', boxShadow: '0 0 0 1px #2563eb', zIndex: 56, pointerEvents: 'none' }} />}
          {!drag.float && dragged && g && <div data-testid="drag-label" style={{ position: 'absolute', left: pos(drag.x - g.left) + 12, top: pos(drag.y - g.top) + 12, zIndex: 60, pointerEvents: 'none', background: dragColor, color: '#fff', padding: '6px 12px', borderRadius: 6, boxShadow: '0 6px 20px rgba(0,0,0,.35)', fontWeight: 600 }}>
            {dragLabel}{drag.target || drag.stay ? '' : ' · drop here to float'}
          </div>}
        </>
      )}
    </div>
  );
}

/** A zone in client px from the grid's corner, placed in CSS px (the page zoom `z` taken out). */
const px = (zn: { left: number; top: number; width: number; height: number }, z = 1) => ({ left: zn.left / z, top: zn.top / z, width: zn.width / z, height: zn.height / z });
const zoneLabel = (t: DockTarget | null) => !t ? '' : 'edge' in t ? `New column at the ${t.edge}` : { top: 'Dock above', bottom: 'Dock below', left: 'New column to the left', right: 'New column to the right', center: 'Swap places', tab: 'Add as a tab' }[t.side];

/** Excel-style worksheet tab: double-click to rename. Colours: win.css › .cw-tab (the owner's scheme; the text colour never flashes). */
function SheetTab({ sheet, session, on }: { sheet: Sheet; session?: SessionView; on: boolean }) {
  const s = useStyles();
  const setActive = useWorkbook((w) => w.setActive);
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState('');
  const status = session?.status ?? 'done';
  // A session whose box can't be reached is left as it was: its last status may say it needs the owner, but nothing can be
  // answered there now, so its tab doesn't flash and its dot is neutral (its tooltip says "Box unreachable").
  const down = !!(session?.host && session.hostDown);
  // A console job of this session waiting for the owner's approval flashes the tab like a question does (parts/consoleJobs.ts).
  const consoleWaits = useConsoleStore((c) => c.waiting.some((j) => j.sessionId === sheet.sessionId));
  const needs = (status === 'needs_input' || consoleWaits) && !down;
  const label = session ? sessionLabel(session) : sheet.sessionId.slice(0, 8);
  // What renaming starts from: the bare name, never the "project › folder" form the tab shows (Shell.tsx labelFor).
  // This copy mirrors Shell's bareLabel; it is kept local because the tests mock ../Shell.
  const bare = session ? (session.name && !/^cw-/.test(session.name) ? session.name : session.tmux ? session.tmux.replace(/^cw-/, '') : session.project || session.id.slice(0, 8)) : label;
  const closeSheet = useWorkbook((w) => w.closeSheet);
  // The × shows on the tab under the pointer, on the tab in front, and while it has the keyboard's focus.
  const [near, setNear] = useState(false);
  // Finished a turn, or got an Ask AI answer, since this tab was last in front (parts/unseen.ts); the tab in front is
  // seen as it is drawn. The check mark is in the tab's own text colour: no background, flash or colour of its own.
  const mark = useUnseen(session);
  // May be stuck (parts/StuckAlerts.tsx): a small mark in the tab's own text colour; the tab's colours never change for it.
  const stuckSigns = useStuckSigns(sheet.sessionId);
  const stuck = session?.status === 'working' && !down ? tabText(stuckSigns) : '';
  // Its status line (parts/statusLine.ts): what it is doing with real times, and its checklist step.
  const steps = useStepBriefs();
  const now = useClock();
  const save = async () => { setEditing(false); if (val.trim() !== bare) await api(`/api/sessions/${sheet.sessionId}/name`, { method: 'PUT', body: { name: val.trim() } }).catch(() => undefined); };
  return (
    <Tooltip content={session ? `${session.host && session.hostDown ? `${statusText(session)}: its box couldn't be reached at the last check; the session is left as it was` : statusLine(session, steps[session.id], now)}${mark ? ` · ${unseenText(mark)}` : ''}${stuck ? ` · ${stuck}` : ''}${consoleWaits ? ' · a console job waits for your approval' : ''}${session.account === '2' ? ' · runs on the claude2 Claude account' : ''} · double-click to rename · × closes this tab; the session keeps running (open it again from Home)` : 'Session ended · × closes this tab'} relationship="description">
      <button data-testid="sheet-tab" data-on={on || undefined} data-needs={needs || undefined} data-box-down={down || undefined} className={mergeClasses(s.sheet, 'cw-tab', on && 'cw-tab-on', needs && 'cw-tab-needs')} onClick={() => setActive(sheet.sessionId)} onDoubleClick={() => { setVal(bare); setEditing(true); }}
        onPointerEnter={(e) => { if (e.pointerType === 'mouse') setNear(true); }} onPointerLeave={() => setNear(false)}>
        <span className={s.dot} data-testid="sheet-dot" style={{ background: down ? STATUS.idle.dot : STATUS[status].dot }} />
        {editing ? (
          <Input size="small" value={val} autoFocus onChange={(_, d) => setVal(d.value)} onBlur={() => void save()}
            onKeyDown={(e) => { if (e.key === 'Enter') void save(); if (e.key === 'Escape') setEditing(false); }} onClick={(e) => e.stopPropagation()} style={{ width: 180 }} />
        ) : label}
        {mark && <span data-testid="sheet-unseen" role="img" aria-label={unseenText(mark)} style={{ color: 'inherit', fontWeight: 700 }}>✓</span>}
        <StuckTabMark session={session} />
        <BoxTag host={session?.host} plain />
        <AccountTag account={session?.account} plain />
        <CoordTag coordinator={session?.launch?.coordinator} />
        <HelperTag helper={session?.helper} plain />
        <TabGauge sessionId={sheet.sessionId} />
        {session && <Slot name="worksheet.tab" props={{ session }} />}
        {/* Closes this tab only; the session keeps running (never the session's own DELETE route). In the tab's own text colour. */}
        <span role="button" tabIndex={0} data-testid="tab-close" aria-label="Close tab"
          onFocus={() => setNear(true)} onBlur={() => setNear(false)}
          onClick={(e) => { e.stopPropagation(); closeSheet(sheet.sessionId); }}
          onDoubleClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); closeSheet(sheet.sessionId); } }}
          style={{ color: 'inherit', marginLeft: 2, padding: '0 4px', borderRadius: 4, lineHeight: 1.2, fontSize: 16, fontWeight: 700, cursor: 'pointer', opacity: near || on ? 1 : 0, pointerEvents: near || on ? 'auto' : 'none' }}>×</span>
      </button>
    </Tooltip>
  );
}

/**
 * The Sessions page: the active session's windows, and the worksheet tabs. `mode="screen"` is the same page in Screen 2
 * or 3: it follows main's active session with its own windows, and has no tabs (main keeps those).
 */
export default function Workbook({ mode = 'main' }: { mode?: 'main' | 'screen' }) {
  const keyboard = useKeyboardUp() && !document.activeElement?.closest('[data-keep-bars]');
  const s = useStyles();
  const sheets = useWorkbook((w) => w.sheets);
  const active = useWorkbook((w) => w.active);
  const closeSheet = useWorkbook((w) => w.closeSheet);
  const sessions = useApp((a) => a.sessions);
  const showHidden = useApp((a) => a.showHidden);
  const follow = useScreens((x) => x.follow);
  const msg = useNote();
  // Keeps the list of console jobs waiting for approval fresh: the tabs flash and the Conversation windows' cards read it.
  useConsoleWaiting();
  const byId = useMemo(() => new Map(sessions.map((x) => [x.id, x])), [sessions]);
  // Projector layout: the presented sheet is the one drawn, whatever else is active.
  const presented = presentingSession();
  const sheet = (presented && sheets.find((x) => x.sessionId === presented)) || sheets.find((x) => x.sessionId === active) || sheets[0];
  const session = sheet ? byId.get(sheet.sessionId) : undefined;
  const screen: Extra | undefined = mode === 'screen' && SCREEN !== 1 ? SCREEN : undefined;
  // Projector layout: no tab strip while presenting (it names the other sessions and shows account and context tags).
  const presenting = usePresenting();
  // Which tabs finished while the owner was on another one: main remembers when each tab was last in front.
  useUnseenTracker(!screen && SCREEN === 1);
  // When the owner last looked at each tab, for the catch-up card when he comes back after 15 minutes or more away.
  useCatchUpTracker(!screen && SCREEN === 1);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  // Sessions that were hidden the last time the tabs were checked, and whether "Show them" was on then.
  // null until the first session list: a reload then counts what was already hidden as seen (its open tabs stay).
  const seenHidden = useRef<Set<string> | null>(null);
  const lastShowHidden = useRef(showHidden);

  // A session that ended (typed `exit`, or ended from Home) leaves the workbook. Main closes its tab; a screen follows
  // main (its next `follow` drops the worksheet there).
  useEffect(() => {
    if (screen) return;
    // Close a tab only when its session ended AFTER the tab was opened. Resuming an ended session opens its tab while
    // the app still holds the old "ended" record for a moment; that must not close the brand-new tab.
    for (const sh of sheets) { const v = byId.get(sh.sessionId); if (sh.sessionId !== presentingSession() && v && v.status === 'done' && !v.tmux && v.since > (sh.openedAt ?? 0)) closeSheet(sh.sessionId); }
    // A session the owner hid leaves the tab bar: its tab closes, nothing else (the session keeps running; Home lists it with "Show them").
    // Only at the moment it BECOMES hidden (or when "Show them" is turned off while it is): a tab the owner opens later on a
    // session that is already hidden (New session or Send to into a hidden folder) stays.
    const turnedOff = lastShowHidden.current && !showHidden;
    lastShowHidden.current = showHidden;
    const seen = seenHidden.current;
    if (!showHidden && seen) for (const sh of sheets) if (sh.sessionId !== presentingSession() && byId.get(sh.sessionId)?.hidden && (turnedOff || !seen.has(sh.sessionId))) closeSheet(sh.sessionId);
    if (byId.size || seen) seenHidden.current = new Set([...byId.values()].filter((v) => v.hidden).map((v) => v.id));
    // Clean up the unsent draft and the sent-message bubbles of a session that ended.
    for (const v of byId.values()) if (v.status === 'done' && !v.tmux) { try { localStorage.removeItem(`cw-draft:${v.id}`); } catch { /* blocked */ } forgetSent(v.id); }
  }, [byId, sheets, closeSheet, screen, showHidden]);
  useEffect(() => { if (session?.tmux) useApp.getState().setActiveTmux(session.tmux); }, [session?.tmux]);

  // Files dragged in from a desktop computer go to this server; their server paths land where the owner is typing.
  const onDrop = async (e: React.DragEvent) => {
    // Images dropped on a Design board go onto the board (Excalidraw handles them), not to Claude.
    if ((e.target as Element).closest?.('.excalidraw')) { dragDepth.current = 0; setDragging(false); return; }
    if (!e.dataTransfer.files.length || !session?.tmux) return;
    e.preventDefault(); e.stopPropagation(); dragDepth.current = 0; setDragging(false);
    // Saving a file on a box (and its path there) comes in a later part; uploading it here would hand Claude on the
    // box a path that only exists on this server.
    if (session.host) { note(BOX_FILES_LATER, true); return; }
    const fd = new FormData();
    for (const f of e.dataTransfer.files) fd.append('file', f, f.name);
    note(`Uploading ${e.dataTransfer.files.length} file(s) to ${BOX}…`, false, 0);
    try {
      const r = await api<{ files: Array<{ path: string }> }>(`/api/sessions/${encodeURIComponent(session.tmux)}/drop`, { body: fd });
      const text = r.files.map((f) => (/\s/.test(f.path) ? `"${f.path}"` : f.path)).join(' ') + ' ';
      // Where it was dropped decides: on the Terminal window → Claude's input line there; anywhere else → the
      // Conversation message box (docked or floating, in this window or on another screen), so its Send button works.
      // No Conversation window anywhere → terminal.
      const droppedOn = (e.target as Element).closest?.('[data-view]')?.getAttribute('data-view');
      const names = r.files.map((f) => f.path.split('/').pop()).join(', ');
      if (droppedOn === 'terminal' || !(await insertIntoMessageBox(session.id, text).catch(() => false))) {
        try { await api(`/api/sessions/${encodeURIComponent(session.tmux)}/input`, { body: { text, submit: false, raw: droppedOn === 'terminal' } }); }
        catch (err) {
          // The upload worked; only typing its path was refused (e.g. Claude has a question open). Show the path to copy.
          note(`Uploaded ${names}, but its path wasn't typed: ${(err as Error).message} Path: ${text.trim()}`, false, 30_000);
          return;
        }
      }
      note(`Uploaded: ${names}. The path is in your message.`);
    } catch (err) { note(`Upload failed: ${(err as Error).message}`, true); }
  };

  if (screen && (!sheets.length || !sheet)) {
    // Nothing to follow yet: main hasn't said (it is starting, or gone), or it has no session open.
    const opening = follow?.active ? byId.get(follow.active) : undefined;
    return (
      <div className={s.empty} data-testid="screen-empty">
        <div style={{ display: 'grid', gap: 12, justifyItems: 'center' }}>
          <Text size={600} weight="semibold">
            {!follow ? 'Waiting for the main CodeWorks window…' : follow.active ? `Opening ${opening ? sessionLabel(opening) : 'the session'}…` : 'No session open in the main window.'}
          </Text>
          {follow && !follow.active && <Text size={400}>Open one there, and this screen shows its windows.</Text>}
        </div>
      </div>
    );
  }
  if (!sheets.length || !sheet) {
    return (
      <div className={s.empty}>
        <div style={{ display: 'grid', gap: 12, justifyItems: 'center' }}>
          <Home24Color style={{ fontSize: 48 }} />
          <Text size={600} weight="semibold">No sessions open</Text>
          <Text size={400}>Open a session from Home: start a new one, resume one, or open one that's running.</Text>
          <Button appearance="primary" size="large" onClick={() => go({ page: 'home' })}>Go to Home</Button>
        </div>
      </div>
    );
  }

  return (
    <div className={s.root}>
      <div className={s.grid}
        onDragEnter={(e) => { if (e.dataTransfer.types.includes('Files') && !(e.target as Element).closest?.('.excalidraw')) { dragDepth.current++; setDragging(true); } }}
        onDragLeave={() => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false); }}
        onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
        onDropCapture={(e) => void onDrop(e)}>
        {msg.text && <MessageBar intent={msg.error ? 'error' : 'info'} data-testid="sheet-message" style={{ position: 'absolute', top: 10, left: '50%', transform: 'translateX(-50%)', zIndex: 60 }}><MessageBarBody>{msg.text}</MessageBarBody></MessageBar>}
        {session && !(!session.tmux && (session.status === 'done' || session.status === 'failed')) ? <Grid sheet={sheet} session={session} screen={screen} /> : (
          <div className={s.empty}>
            {presenting ? <Text size={500} weight="semibold" data-testid="present-ended">This session has ended. Press Exit presenting.</Text> : <div style={{ display: 'grid', gap: 10, justifyItems: 'center', maxWidth: 900 }}>
              <Text size={500} weight="semibold">{session?.status === 'failed' ? 'Claude stopped unexpectedly' : 'This session has ended'}</Text>
              {session?.status === 'failed' && session.activity && <Text font="monospace" style={{ color: '#dc2626', textAlign: 'center' }}>{session.activity}</Text>}
              {screen ? <Text>Its tab closes in the main window.</Text> : (<>
                <Text>You can resume it from Home. This only removes the tab; nothing else is affected.</Text>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
                  <Button appearance="primary" onClick={() => closeSheet(sheet.sessionId)}>Remove tab</Button>
                  {session && <ResumeOnOther session={session} />}
                </div>
              </>)}
            </div>}
          </div>
        )}
        {dragging && <div className={s.drop}><div style={{ textAlign: 'center' }}><ArrowUpload24Regular style={{ fontSize: 48, color: '#2563eb' }} />{session?.host
          ? <Text block size={500} weight="semibold">{BOX_FILES_LATER}</Text>
          : <><Text block size={500} weight="semibold">Drop to send to {BOX}</Text><Text block>Saved on {BOX} in this session's uploads folder, and the path is inserted for Claude</Text></>}</div></div>}
      </div>
      {!screen && !keyboard && !presenting && (
        <footer className={s.sheets} aria-label="Open sessions" data-keep-bars>
          <div className={s.sheetsScroll} data-testid="sheet-tabs">
            {sheets.map((sh) => <SheetTab key={sh.sessionId} sheet={sh} session={byId.get(sh.sessionId)} on={sh.sessionId === sheet.sessionId} />)}
            <Tooltip content="Open another session from Home" relationship="label">
              <button className={s.sheet} onClick={() => go({ page: 'home' })} aria-label="Open another session"><Add16Regular /></button>
            </Tooltip>
            {/* Other sessions running in this session's folder, and the files each changed in the last hour (FolderMates.tsx). */}
            {session && session.status !== 'done' && session.status !== 'failed' && <AlsoHere key={session.id} session={session} label={sessionLabel(session)} />}
          </div>
          {/* Minimized windows of the worksheet shown (Windows 11 windows): CodeWorks' taskbar. */}
          <MinimizedBar sessionId={sheet.sessionId} />
        </footer>
      )}
    </div>
  );
}

/** Add a window of this kind to the worksheet showing in this window; it floats in front (see addWindowTo). */
export function addWindow(view: ViewKind = 'conversation') {
  const sh = activeSheet();
  if (sh) addWindowTo(sh.sessionId, view);
}

/**
 * Make sure the active session shows this kind of window, in front: in this window if it has one, else on the screen
 * that shows one (the file, board or page waiting to open goes with it), else added here floating (see ensureView).
 */
export function ensureWindow(view: ViewKind) {
  void ensureView(view);
}
