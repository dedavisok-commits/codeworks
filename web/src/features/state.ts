import { create } from 'zustand';
import { api } from '../lib/api';
import type { FeatureInfo } from './types';

/**
 * Which features exist and which are on, as the server says (GET /api/features). The web side never declares its own
 * titles, groups or defaults. Refreshed at every connection and on the
 * `{ t: 'features' }` WebSocket message (store/app.ts), so a switch turned on another device shows here at once.
 */
const useStore = create<{ features: FeatureInfo[] | null }>(() => ({ features: null }));

let asked = 0;

/** Reads the list again. A failed read keeps the last list (a restart of CodeWorks must not blank every feature's buttons). */
export async function refreshFeatures(): Promise<void> {
  const mine = ++asked;
  try {
    const r = await api<{ features: FeatureInfo[] }>('/api/features');
    if (mine === asked && Array.isArray(r?.features)) useStore.setState({ features: r.features });
  } catch { /* keep what we had */ }
}

/** Uses a list the server just sent (the answer to a switch). */
export function setFeatures(features: FeatureInfo[]): void {
  asked++;
  useStore.setState({ features });
}

/** Every feature of this edition with its state, or null until the server has said. */
export function useFeatures(): FeatureInfo[] | null {
  return useStore((s) => s.features);
}

/** Is this feature on? False until loaded, and for a feature the server doesn't know. */
export function useFeatureOn(id: string): boolean {
  return useStore((s) => !!s.features?.find((f) => f.id === id)?.on);
}

/** The same, read now outside a component. */
export function featureOnNow(id: string): boolean {
  return !!useStore.getState().features?.find((f) => f.id === id)?.on;
}

/** The list as it is now outside a component, or null until the server has said. */
export function featuresNow(): FeatureInfo[] | null {
  return useStore.getState().features;
}
