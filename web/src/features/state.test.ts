import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
import type { FeatureInfo } from './types';

// Lane 1A: the web side of the switches. Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/features/state.test.ts
const { featureOnNow, refreshFeatures, setFeatures, useFeatureOn } = await import('./state');
const { useApp } = await import('../store/app');

const f = (id: string, on: boolean): FeatureInfo => ({ id, title: id, description: 'd', group: 'eng', edition: 'both', on, switchable: true });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => { setFeatures([]); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('feature state', () => {
  it('is null until the server has said, and a feature is off until then', async () => {
    // A fresh copy of the store: beforeEach has already put [] in the shared one, and [] is "the server said none".
    vi.resetModules();
    const fresh = await import('./state');
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'down' }, 500)));
    expect(fresh.featuresNow()).toBeNull();
    expect(fresh.featureOnNow('a')).toBe(false);
    await fresh.refreshFeatures(); // a failed read keeps what there was: still not known
    expect(fresh.featuresNow()).toBeNull();
    expect(fresh.featureOnNow('a')).toBe(false);
    const { result } = renderHook(() => ({ list: fresh.useFeatures(), a: fresh.useFeatureOn('a') }));
    expect(result.current.list).toBeNull();
    expect(result.current.a).toBe(false);
  });

  it('reads GET /api/features and the hooks follow it', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ features: [f('a', true), f('b', false)] })));
    const { result } = renderHook(() => ({ a: useFeatureOn('a'), b: useFeatureOn('b'), none: useFeatureOn('zzz') }));
    await act(async () => { await refreshFeatures(); });
    expect(result.current).toEqual({ a: true, b: false, none: false });
    expect(featureOnNow('a')).toBe(true);
  });

  it('a { t: "features" } message reads the list again (a switch turned on another device)', async () => {
    const fetchMock = vi.fn(async () => json({ features: [f('a', false)] }));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => { useApp.getState().onMessage({ t: 'features' }); await new Promise((r) => setTimeout(r, 10)); });
    expect(fetchMock).toHaveBeenCalledWith('/api/features', expect.anything());
    expect(featureOnNow('a')).toBe(false);
    fetchMock.mockImplementation(async () => json({ features: [f('a', true)] }));
    await act(async () => { useApp.getState().onMessage({ t: 'features' }); await new Promise((r) => setTimeout(r, 10)); });
    expect(featureOnNow('a')).toBe(true);
  });
});
