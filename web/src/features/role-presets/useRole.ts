import { useEffect } from 'react';
import { create } from 'zustand';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { useFeatures } from '../state';
import { useWindowFilter } from '../../win/windowFilter';

/** What GET /api/role-presets answers (server/src/features/role-presets/routes.ts). */
export interface RoleChoice { id: string; label: string; summary: string; windows: string[] | null; layout: 'guide' | null }
export interface RoleState { role: string | null; firstProject: boolean; roles: RoleChoice[] }

interface Store { state: RoleState | null; error: string; set(s: RoleState | null, e?: string): void }
const useStore = create<Store>((set) => ({ state: null, error: '', set: (state, error = '') => set({ state, error }) }));

/** An answer that is not the shape the server sends (a half-loaded or older server) is no state at all, never a crash. */
const wellFormed = (r: unknown): r is RoleState => !!r && typeof r === 'object' && Array.isArray((r as RoleState).roles) && ((r as RoleState).role === null || typeof (r as RoleState).role === 'string');

export async function loadRole(): Promise<void> {
  try {
    const r = await api<unknown>('/api/role-presets');
    useStore.getState().set(wellFormed(r) ? r : null, wellFormed(r) ? '' : 'The role presets answered in a way this page does not know.');
  } catch (e) { useStore.getState().set(null, (e as Error).message); }
}

/** Make a choice (the person's own call: the server refuses anything else). Answers the server's plain error, or null. */
export async function chooseRole(role: string): Promise<string | null> {
  try {
    const r = await api<unknown>('/api/role-presets/choose', { body: { role } });
    if (wellFormed(r)) useStore.getState().set(r);
    await useApp.getState().loadSettings().catch(() => undefined); // the defaults the choice wrote: the Home card starts the project with them
    return null;
  } catch (e) { return (e as Error).message; }
}

/** The choice and the choices; read again whenever the feature list changes (a switch, or the server saved the choice). */
export function useRoleState(): { state: RoleState | null; error: string } {
  const list = useFeatures();
  useEffect(() => { void loadRole(); }, [list]);
  const state = useStore((s) => s.state); // separate selectors: an object made here would be new on every read
  const error = useStore((s) => s.error);
  return { state, error };
}

/** The role view the window menus, the starting layout and the tour follow (win/windowFilter.ts), from this state. */
export function viewOf(state: RoleState | null) {
  const r = state?.roles?.find((x) => x.id === state.role);
  return r ? { role: r.id, windows: r.windows, layout: r.layout } : { role: null, windows: null, layout: null };
}

/** Keeps the window filter equal to the saved choice; clears it when the feature is turned off (the component goes away). */
export function useRoleSync(): void {
  const { state } = useRoleState();
  const setView = useWindowFilter((s) => s.setView);
  useEffect(() => { if (state) setView(viewOf(state)); }, [state, setView]);
}
