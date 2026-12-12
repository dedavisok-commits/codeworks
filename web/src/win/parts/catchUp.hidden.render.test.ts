import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { renderHook, cleanup, act } from '@testing-library/react';

// Home's catch-up lines (parts/catchUp.ts) go by the page's one "out of sight" test, statusLine.ts's pageHidden, the same
// one the status-line and waiting polls use: while it says hidden nothing is asked, and when it shows the lines are asked
// at once. Invented stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/catchUp.hidden.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const asked: string[] = [];
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string) => { asked.push(p); return { items: {} }; }) };
});
let hidden = false;
vi.mock('./statusLine', async (orig) => {
  const real = await orig<typeof import('./statusLine')>();
  return { ...real, pageHidden: () => hidden };
});

const { useCatchState, useHomeCatchUp, reloadCatchUp, AWAY_MS } = await import('./catchUp');

beforeEach(() => { localStorage.clear(); reloadCatchUp(); asked.length = 0; hidden = false; });
afterEach(() => { cleanup(); localStorage.clear(); reloadCatchUp(); });

describe.skipIf(!reactDevBuild)("Home's catch-up lines and the page being out of sight", () => {
  it('asks nothing while the shared helper says hidden (whatever the document says), and asks once it shows', async () => {
    expect(document.visibilityState).not.toBe('hidden'); // the document itself is in sight: only the helper says hidden
    hidden = true;
    act(() => useCatchState.setState({ looked: { alpha: Date.now() - AWAY_MS - 60_000 } }));
    renderHook(() => useHomeCatchUp(['alpha']));
    await act(async () => { await Promise.resolve(); });
    expect(asked).toEqual([]);
    hidden = false;
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await Promise.resolve(); });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(/^\/api\/catchup\?ids=alpha&ago=\d+$/);
  });
});
