import { useApp } from '../store/app';
import { go as goPage, type Page } from '../win/nav';
import { activeSheet, useWorkbook } from '../win/workbook';
import { useFileRequest } from '../win/fileRequests';
import { useBoardRequest } from '../win/boardRequests';
import { useDiagramRequest } from '../win/diagramRequests';
import { post } from '../win/screens/bus';
import { SCREEN } from '../win/screens/protocol';

/**
 * "Open this panel / this terminal" from anywhere in the app. In the 2.0 shell a panel request becomes page navigation
 * and a terminal opens its session's worksheet; on small screens the mobile shell listens for 'cw-open-panel'. An extra
 * screen has no pages and no worksheet tabs: it switches no page, and main opens the sessions it asks for.
 */
const PANEL_PAGE: Record<string, Page> = {
  dashboard: 'home', activity: 'activity', needsyou: 'home', board: 'sessions', files: 'sessions', preview: 'sessions',
  history: 'home', system: 'system', settings: 'settings', composer: 'sessions', terminal: 'sessions',
};
const winShell = () => document.body.classList.contains('win');
/** Page navigation: main's only. */
const goTo = (r: Parameters<typeof goPage>[0]) => { if (SCREEN === 1) goPage(r); };

export function openPanel(id: string, params?: Record<string, unknown>) {
  if (winShell() && id === 'files' && typeof params?.path === 'string') {
    // A file link: the session's Files window opens it (one is added, floating, if the worksheet has none).
    useFileRequest.getState().open({ cwd: String(params.cwd ?? ''), path: params.path, line: typeof params.line === 'number' ? params.line : undefined });
    goTo({ page: 'sessions' });
    void import('../win/pages/Workbook').then((m) => m.ensureWindow('files'));
    return;
  }
  if (winShell() && id === 'board' && typeof params?.name === 'string' && typeof params?.project === 'string') {
    // A board request: the worksheet's Design board window shows it (one is added, floating, if there is none).
    useBoardRequest.getState().open({ project: params.project, name: params.name, capture: params.capture });
    goTo({ page: 'sessions' });
    void import('../win/pages/Workbook').then((m) => m.ensureWindow('design'));
    return;
  }
  if (winShell() && id === 'flowchart' && typeof params?.path === 'string' && typeof params?.project === 'string') {
    // A diagram by its project-relative path: the worksheet's Flowchart window shows it (one is added, floating, if there is none).
    useDiagramRequest.getState().open({ project: params.project, path: params.path });
    goTo({ page: 'sessions' });
    void import('../win/pages/Workbook').then((m) => m.ensureWindow('flowchart'));
    return;
  }
  if (winShell()) {
    const page = PANEL_PAGE[id] ?? 'home';
    if (page === 'sessions') { const t = useApp.getState().activeTmux; if (t) openTerminal(t); else goTo({ page: 'sessions' }); return; }
    goTo({ page, params });
    return;
  }
  window.dispatchEvent(new CustomEvent('cw-open-panel', { detail: { id, params } }));
}

/** Open (or focus) the session that runs in this tmux session. */
export function openTerminal(tmux: string) {
  // A screen: main opens it (it has the tabs) and this screen follows.
  if (SCREEN > 1) { post({ t: 'open-tmux', tmux }); return; }
  useApp.getState().setActiveTmux(tmux);
  if (winShell()) {
    const sess = useApp.getState().sessions.find((x) => x.tmux === tmux);
    if (sess) void useWorkbook.getState().open({ sessionId: sess.id, tmux, cwd: sess.cwd }).then(() => goTo({ page: 'sessions' }));
    return;
  }
  window.dispatchEvent(new CustomEvent('cw-open-panel', { detail: { id: 'terminal', params: { tmux } } }));
}

// Test and console hooks.
(window as unknown as Record<string, unknown>).__cwOpenTerminal = openTerminal;
(window as unknown as Record<string, unknown>).__cwOpenPanel = openPanel;

// Server-initiated opens (e.g. the codeworks-bridge mod's /cw-board). Every window hears them; main acts, and its
// request goes to the screen showing a Design board if main has none. While the worksheet main shows is still a fallback
// (its project's row not read yet, see workbook.ts), it waits for the row: a window added to the fallback would count as
// the owner's change and be saved over that row, though he did nothing here.
window.addEventListener('cw-remote-open', (e) => {
  if (SCREEN > 1) return;
  const d = (e as CustomEvent).detail as { id: string; params?: Record<string, unknown> };
  if (d?.id !== 'board') return;
  if (!activeSheet()?.fallback) { openPanel('board', d.params); return; }
  const off = useWorkbook.subscribe(() => { if (!activeSheet()?.fallback) { off(); openPanel('board', d.params); } });
});
