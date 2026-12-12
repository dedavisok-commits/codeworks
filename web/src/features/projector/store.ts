import { useEffect } from 'react';
import { create } from 'zustand';
import { removeWin, winsOf } from '../../win/docking';
import { SCREEN } from '../../win/screens/protocol';
import { cloneLayout, useWorkbook, type Layout } from '../../win/workbook';
import { featureOnNow, useFeatureOn, useFeatures } from '../state';
import { PRESENT_KINDS, projectorLayout } from './layout';

/**
 * Presenting. Which session is being shown on the projector, kept in this browser tab's session storage so a
 * reload (Ctrl+R) comes back still presenting, never with everything showing. The worksheet's own layout is kept beside it and
 * put back on Exit: the projector layout is the sheet's `ownLayout` (like an interview's), so it is never saved as the
 * project's layout. Only the main window presents; extra screens go blank (win/screens/ScreenShell.tsx).
 */
export const PRESENT_KEY = 'cw-present';

interface Saved { layout: Layout; own: boolean; activeWin?: string }
interface Kept { session: string; saved: Saved }

function read(): Kept | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(PRESENT_KEY) ?? 'null') as Kept | null;
    return v && typeof v.session === 'string' && v.saved && Array.isArray(v.saved.layout?.cols) ? v : null;
  } catch { return null; }
}
function write(k: Kept | null) {
  try { if (k) sessionStorage.setItem(PRESENT_KEY, JSON.stringify(k)); else sessionStorage.removeItem(PRESENT_KEY); } catch { /* storage blocked */ }
}

let kept: Kept | null = SCREEN === 1 ? read() : null;
const useStore = create<{ session: string | null }>(() => ({ session: kept?.session ?? null }));

/** The session being presented, or null. */
export const presentingSession = (): string | null => useStore.getState().session;
/** The presented session's id, for a component (null when not presenting). */
export function usePresentingSession(): string | null { return useStore((s) => s.session); }
/** Is main presenting now (outside a component; the screens' follow message asks this). */
export const isPresenting = (): boolean => useStore.getState().session !== null;
/** True/false: the presented session's sheet had its own layout (an interview) before presenting; undefined for any other session. */
export const ownBeforePresenting = (sessionId: string): boolean | undefined => (kept && kept.session === sessionId ? kept.saved.own : undefined);
/** Tell me when presenting starts or stops. */
export const onPresentChange = (fn: () => void): (() => void) => useStore.subscribe(fn);

/**
 * Presenting, for a component. Until the switches have been read (right after a reload) presenting stays on, so the full
 * top bar never flashes up; the guard ends it once the feature is known to be off.
 */
export function usePresenting(): boolean {
  const session = useStore((s) => s.session);
  const features = useFeatures();
  const on = useFeatureOn('projector');
  return session !== null && (features === null || on);
}

/** Show this session on the projector: its layout is swapped for the Projector layout and kept for Exit. */
export function startPresenting(sessionId: string): boolean {
  if (SCREEN !== 1 || !featureOnNow('projector') || kept) return false;
  const wb = useWorkbook.getState();
  const sheet = wb.sheets.find((x) => x.sessionId === sessionId);
  // A tab opened while the project's layout could not be read is not presented until it has been (its real layout is not known yet).
  if (!sheet || sheet.fallback) return false;
  const layout = projectorLayout();
  kept = { session: sessionId, saved: { layout: cloneLayout(sheet.layout), own: !!sheet.ownLayout, activeWin: sheet.activeWin } };
  write(kept);
  useWorkbook.setState({
    sheets: wb.sheets.map((x) => (x.sessionId === sessionId ? { ...x, layout, ownLayout: true, activeWin: layout.cols[0]?.windows[0]?.id } : x)),
    active: sessionId,
  });
  useStore.setState({ session: sessionId });
  return true;
}

/** Back to the worksheet as it was. The project's saved layout was never touched. */
export function stopPresenting(): void {
  const k = kept;
  kept = null;
  write(null);
  if (k) {
    useWorkbook.setState({
      sheets: useWorkbook.getState().sheets.map((x) => {
        if (x.sessionId !== k.session) return x;
        const { ownLayout: _o, ...plain } = x;
        void _o;
        return { ...plain, layout: k.saved.layout, activeWin: k.saved.activeWin, ...(k.saved.own ? { ownLayout: true } : {}) };
      }),
    });
  }
  useStore.setState({ session: null });
}

/**
 * Keeps presenting honest (called once, by the Shell): ends it when the feature is switched off or the session's tab is gone,
 * puts the presented session back in front if anything else brought another one up, and takes out any window that is not on
 * the allow-list (a link or a request can add one). The tab title says only "CodeWorks".
 */
export function usePresentGuard(): void {
  const session = useStore((s) => s.session);
  const features = useFeatures();
  const on = useFeatureOn('projector');
  const sheets = useWorkbook((w) => w.sheets);
  const active = useWorkbook((w) => w.active);
  const known = features !== null;
  useEffect(() => {
    if (!session) return;
    if (known && !on) { stopPresenting(); return; }
    const sheet = sheets.find((x) => x.sessionId === session);
    if (!sheet) { stopPresenting(); return; }
    document.title = 'CodeWorks';
    if (active !== session) { useWorkbook.getState().setActive(session); return; }
    const extra = winsOf(sheet.layout).filter((w) => !PRESENT_KINDS.has(w.view));
    if (extra.length) useWorkbook.getState().update(session, (l) => extra.reduce((acc, w) => removeWin(acc, w.id).layout, l));
  }, [session, known, on, sheets, active]);
}

// /clear moves a running pane to a new session id: the presented session follows it, with its kept layout (the workbook's own
// listener, registered when workbook.ts loaded, has already re-pointed the sheet by the time this one runs).
if (SCREEN === 1 && typeof window !== 'undefined') {
  window.addEventListener('cw-rebind', (ev) => {
    const { from, to } = (ev as CustomEvent<{ from: string; to: string }>).detail ?? {};
    if (!kept || kept.session !== from || typeof to !== 'string') return;
    kept = { ...kept, session: to };
    write(kept);
    useStore.setState({ session: to });
  });
}
