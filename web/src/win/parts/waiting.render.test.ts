import { describe, it, expect, vi, afterEach } from 'vitest';

// Home's waiting list asks the server every 30 s and on every change it hears of; while CodeWorks is out of sight
// (minimised, or behind another browser tab) it asks nothing, and asks once the moment it shows again.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/waiting.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: string[] = [];
vi.mock('../../lib/api', () => ({ api: vi.fn(async (p: string) => { calls.push(p); return { items: [] }; }) }));

const { useWaiting, WAITING_POLL_MS } = await import('./waiting');
const { WAITING_CHANGED } = await import('./askClaude');
const { renderHook, act } = await import('@testing-library/react');

let vis: DocumentVisibilityState = 'visible';
Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => vis });
const setVisible = (v: DocumentVisibilityState) => { vis = v; document.dispatchEvent(new Event('visibilitychange')); };
afterEach(() => { vi.useRealTimers(); vis = 'visible'; calls.length = 0; });

describe.skipIf(!reactDevBuild)('useWaiting', () => {
  it('asks when Home opens and every 30 s while shown; nothing while hidden; once on showing again', async () => {
    vi.useFakeTimers();
    const h = renderHook(() => useWaiting());
    await act(async () => { await Promise.resolve(); });
    expect(calls).toEqual(['/api/waiting']);
    await act(async () => { await vi.advanceTimersByTimeAsync(WAITING_POLL_MS); });
    expect(calls).toHaveLength(2);
    setVisible('hidden');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * WAITING_POLL_MS);
      window.dispatchEvent(new Event(WAITING_CHANGED)); // a change heard while hidden waits for the window to show
    });
    expect(calls).toHaveLength(2);
    await act(async () => { setVisible('visible'); await Promise.resolve(); });
    expect(calls).toHaveLength(3);
    h.unmount();
  });

  it('showing again asks nothing when nothing called for an ask meanwhile', async () => {
    vi.useFakeTimers();
    const h = renderHook(() => useWaiting());
    await act(async () => { await Promise.resolve(); });
    expect(calls).toHaveLength(1);
    setVisible('hidden');
    await act(async () => { await vi.advanceTimersByTimeAsync(WAITING_POLL_MS / 3); });
    await act(async () => { setVisible('visible'); await Promise.resolve(); });
    expect(calls).toHaveLength(1);
    h.unmount();
  });

  it('opened while hidden (an extra screen in the background): asks once it shows', async () => {
    vis = 'hidden';
    const h = renderHook(() => useWaiting());
    await act(async () => { await Promise.resolve(); });
    expect(calls).toEqual([]);
    await act(async () => { setVisible('visible'); await Promise.resolve(); });
    expect(calls).toEqual(['/api/waiting']);
    h.unmount();
  });
});
