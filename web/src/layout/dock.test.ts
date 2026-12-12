import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Layout, Sheet } from '../win/workbook';

// openPanel loads the Workbook page when it needs a window: a stand-in here says which kind it was asked for.
const ensureWindow = vi.fn();
vi.mock('../win/pages/Workbook', () => ({ ensureWindow: (view: string) => ensureWindow(view) }));

const L: Layout = { cols: [{ id: 'c', size: 100, windows: [{ id: 'w1', view: 'conversation', size: 100, scale: 1 }] }] };
const sheet = (sessionId: string, extra: Partial<Sheet> = {}): Sheet => ({ sessionId, cwd: '/p', layout: L, ...extra });
/** The hub's open-panel for a board (the codeworks-bridge mod's /cw-board), as store/app.ts passes it on. */
const fromServer = () => window.dispatchEvent(new CustomEvent('cw-remote-open', { detail: { id: 'board', params: { project: '/p', name: 'flow' } } }));
const turns = () => new Promise((r) => setTimeout(r, 0));

// Loaded once: each copy of dock.ts listens on the window for good.
let wb: typeof import('../win/workbook');
let boards: typeof import('../win/boardRequests');
beforeAll(async () => {
  await import('./dock');
  wb = await import('../win/workbook');
  boards = await import('../win/boardRequests');
});
beforeEach(() => {
  document.body.classList.add('win');
  ensureWindow.mockClear();
  boards.useBoardRequest.setState({ req: null, handled: 0 });
});
afterEach(() => {
  document.body.classList.remove('win');
  wb.useWorkbook.setState({ sheets: [], active: null });
});

describe('a board the server opens (/cw-board)', () => {
  it('shows in the worksheet in front at once', async () => {
    wb.useWorkbook.setState({ sheets: [sheet('A')], active: 'A' });
    fromServer();
    await vi.waitFor(() => expect(ensureWindow).toHaveBeenCalledWith('design'));
    expect(boards.useBoardRequest.getState().req).toMatchObject({ project: '/p', name: 'flow' });
  });

  it("waits while that worksheet is main's fallback (a window added there would be saved over the project's row), and shows once the row is in", async () => {
    wb.useWorkbook.setState({ sheets: [sheet('A', { fallback: L })], active: 'A' });
    fromServer();
    await turns();
    expect(ensureWindow).not.toHaveBeenCalled();
    expect(boards.useBoardRequest.getState().req).toBeNull();
    wb.useWorkbook.setState({ sheets: [sheet('A', { fallback: L, activeWin: 'w1' })] }); // anything else: still waiting
    await turns();
    expect(ensureWindow).not.toHaveBeenCalled();
    wb.useWorkbook.setState({ sheets: [sheet('A')] }); // the row is in (settle)
    await vi.waitFor(() => expect(ensureWindow).toHaveBeenCalledWith('design'));
    expect(boards.useBoardRequest.getState().req).toMatchObject({ project: '/p', name: 'flow' });
    // Once only.
    wb.useWorkbook.setState({ sheets: [sheet('A', { activeWin: 'w1' })] });
    await turns();
    expect(ensureWindow).toHaveBeenCalledTimes(1);
  });
});
