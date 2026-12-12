import { create } from 'zustand';
import { api } from '../lib/api';
import { refreshFeatures } from '../features/state';
import type { AgentRecord, AndroidSnapshot, ContextLive, CwEvent, Health, HearingState, ProjectInfo, StuckState, SessionView, Settings, TempState } from '../lib/types';

const MAX_EVENTS = 3000;

/** Home › "Show them": the sessions the owner hid are listed again, on this device (saved in this browser). */
export const SHOW_HIDDEN_KEY = 'cw-show-hidden';
function readShowHidden(): boolean { try { return localStorage.getItem(SHOW_HIDDEN_KEY) === '1'; } catch { return false; } }

/** One Claude account's 5-hour and weekly usage reading (the server's Limits). */
export type AccountLimits = { fiveHour: { percent: number; resetsAt: string } | null; week: { percent: number; resetsAt: string } | null; at: number; source?: 'mod' | 'usage' };

interface AppState {
  connected: boolean;
  sessions: SessionView[];
  events: CwEvent[];
  agents: AgentRecord[];
  projects: ProjectInfo[];
  health: Health | null;
  build: string | null;
  newVersion: boolean;
  limits: AccountLimits | null;
  /** Each account's reading: '1' Main, '2' claude2 (`limits` above stays Main's, for old code). */
  limitsByAccount: Partial<Record<'1' | '2', AccountLimits | null>>;
  settings: Settings | null;
  /** tmux name of the terminal the user is looking at. */
  activeTmux: string | null;
  /** Bumped when a file changes on disk: key `${project}:${path}`. */
  fileVersions: Record<string, number>;
  /** Bumped when the error inbox changes; came-back alerts and the Error inbox window refetch. */
  errorsVersion: number;
  /** Bumped on a { t: 'artifacts' } broadcast (a session published an artifact, or one was opened): the Artifacts window reloads its list. */
  artifactsVersion: number;
  /** Bumped by every `console_job` message (a console job was asked for, decided, changed or ended): the windows read the jobs again. */
  consoleVersion: number;
  /** Context gauge: how full each session's context window is, by session id. */
  contextLive: Record<string, ContextLive>;
  /** Bumped when the clipboard history changes (any window); the list refetches. */
  clipboardVersion: number;
  /** Phones adb can see (the server polls adb every 3 s); null until the server has said. */
  android: AndroidSnapshot | null;
  /** "Can CodeWorks hear Claude?": its hooks and keys as last checked, and calls refused for a wrong key; null until said. */
  hearing: HearingState | null;
  /** "May be stuck": the signs CodeWorks saw on each working session (server/src/services/stuck.ts); null until said. */
  stuck: StuckState | null;
  /** Temp space: how full /tmp is and who holds it (server/src/services/tempSpace.ts); null until said. */
  tempSpace: TempState | null;
  /** Hidden sessions (SessionView.hidden) are listed, tabbed and alerted again; off until the owner turns it on. */
  showHidden: boolean;
  setShowHidden(v: boolean): void;
  setConnected(v: boolean): void;
  setActiveTmux(t: string | null): void;
  onMessage(m: { t: string; [k: string]: unknown }): void;
  backfill(): Promise<void>;
  loadSettings(): Promise<void>;
  saveSettings(patch: Partial<Settings>): Promise<void>;
  loadProjects(): Promise<void>;
}

export const useApp = create<AppState>((set, get) => ({
  connected: false,
  sessions: [],
  events: [],
  agents: [],
  projects: [],
  health: null,
  limits: null,
  limitsByAccount: {},
  build: null,
  newVersion: false,
  settings: null,
  activeTmux: null,
  fileVersions: {},
  clipboardVersion: 0,
  contextLive: {},
  errorsVersion: 0,
  artifactsVersion: 0,
  consoleVersion: 0,
  android: null,
  hearing: null,
  stuck: null,
  tempSpace: null,
  showHidden: readShowHidden(),
  setShowHidden: (showHidden) => {
    try { localStorage.setItem(SHOW_HIDDEN_KEY, showHidden ? '1' : '0'); } catch { /* storage blocked */ }
    set({ showHidden });
  },
  setConnected: (connected) => set({ connected }),
  setActiveTmux: (activeTmux) => set({ activeTmux }),
  onMessage: (m) => {
    switch (m.t) {
      case 'hello':
        if (typeof m.build === 'string') { const b = get().build; if (b && b !== m.build) set({ newVersion: true }); else if (!b) set({ build: m.build }); }
        set({ sessions: (m.sessions as SessionView[]) ?? [], health: (m.health as Health) ?? null, agents: (m.agents as AgentRecord[]) ?? get().agents, projects: (m.projects as ProjectInfo[]) ?? get().projects, limits: (m.limits as AppState['limits']) ?? get().limits, limitsByAccount: (m.limitsByAccount as AppState['limitsByAccount'] | undefined) ?? get().limitsByAccount, contextLive: (m.contextLive as AppState['contextLive']) ?? get().contextLive, android: (m.android as AndroidSnapshot | undefined) ?? get().android, hearing: (m.hearing as HearingState | undefined) ?? get().hearing, stuck: (m.stuck as StuckState | undefined) ?? get().stuck, tempSpace: (m.tempSpace as TempState | undefined) ?? get().tempSpace });
        void refreshFeatures(); // at every connection: a restart may have changed what is on
        break;
      case 'features': void refreshFeatures(); break; // a switch was turned on or off (here or on another device)
      case 'event': {
        const e = m.e as CwEvent;
        const evs = get().events;
        if (evs.length && evs[evs.length - 1].id >= e.id) return;
        const next = evs.length >= MAX_EVENTS ? evs.slice(-MAX_EVENTS + 1) : evs.slice();
        next.push(e);
        set({ events: next });
        break;
      }
      case 'sessions': set({ sessions: m.sessions as SessionView[] }); break;
      case 'agents': set({ agents: m.agents as AgentRecord[] }); break;
      case 'projects': set({ projects: m.projects as ProjectInfo[] }); break;
      case 'health': set({ health: m.health as Health }); break;
      case 'settings': void get().loadSettings(); break; // saved on another device (the Settings page's cards reload from it)
      case 'limits': set({ limits: m.limits as AppState['limits'] }); break;
      case 'accountLimits': if (m.account === '1' || m.account === '2') set({ limitsByAccount: { ...get().limitsByAccount, [m.account]: (m.limits as AccountLimits | null) ?? null } }); break;
      case 'build': if (get().build && m.build !== get().build) set({ newVersion: true }); break;
      case 'rebind': // /clear moved a running pane to a new session id: the worksheet follows it
        window.dispatchEvent(new CustomEvent('cw-rebind', { detail: { from: m.from, to: m.to, tmux: m.tmux } }));
        break;
      case 'open-panel':
        window.dispatchEvent(new CustomEvent('cw-remote-open', { detail: { id: m.id, params: m.params } }));
        break;
      case 'clipboard': set({ clipboardVersion: get().clipboardVersion + 1 }); break;
      case 'errors': set({ errorsVersion: get().errorsVersion + 1 }); break;
      case 'artifacts': set({ artifactsVersion: get().artifactsVersion + 1 }); break;
      case 'console_job': set({ consoleVersion: get().consoleVersion + 1 }); break;
      case 'hearing': set({ hearing: (m.hearing as HearingState | undefined) ?? null }); break;
      case 'stuck': set({ stuck: (m.stuck as StuckState | undefined) ?? null }); break;
      case 'tempSpace': set({ tempSpace: (m.tempSpace as TempState | undefined) ?? null }); break;
      case 'tempLimit': { const t = get().tempSpace; if (t) set({ tempSpace: { ...t, ...(m.tempLimit as Partial<TempState>) } }); break; } // the minute's limit reading only
      case 'android': set({ android: (m.android as AndroidSnapshot | undefined) ?? null }); break;
      case 'deliver': // text the server offers a session's Conversation message box (phone screenshots)
        window.dispatchEvent(new CustomEvent('cw-deliver', { detail: { id: m.id, sessionId: m.sessionId, text: m.text } }));
        break;
      case 'context': {
        const next = { ...get().contextLive };
        if (m.context) next[m.id as string] = m.context as ContextLive; else delete next[m.id as string];
        set({ contextLive: next });
        break;
      }
      case 'file': {
        const key = `${m.project}:${m.path}`;
        set({ fileVersions: { ...get().fileVersions, [key]: (get().fileVersions[key] ?? 0) + 1 } });
        break;
      }
      default: // a feature's own message (its id before a colon): handed to whoever listens, so no feature needs a case here
        if (typeof m.t === 'string' && m.t.includes(':') && typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('cw-feature-message', { detail: m }));
        break;
    }
  },
  backfill: async () => {
    const last = get().events.at(-1)?.id;
    const r = await api<{ events: CwEvent[] }>(`/api/events?limit=${last ? 2000 : 500}${last ? `&since=${last}` : ''}`).catch(() => null);
    if (!r) return;
    const seen = new Set(get().events.map((e) => e.id));
    const merged = [...get().events, ...r.events.filter((e) => !seen.has(e.id))].sort((a, b) => a.id - b.id).slice(-MAX_EVENTS);
    set({ events: merged });
  },
  loadSettings: async () => {
    const s = await api<Settings>('/api/settings').catch(() => null);
    if (s) set({ settings: s });
  },
  saveSettings: async (patch) => {
    const s = await api<Settings>('/api/settings', { method: 'PUT', body: patch });
    set({ settings: s });
  },
  loadProjects: async () => {
    const r = await api<{ projects: ProjectInfo[] }>('/api/projects').catch(() => null);
    if (r) set({ projects: r.projects });
  },
}));

/** The session record behind a tmux name. */
export function sessionForTmux(sessions: SessionView[], tmux: string | null): SessionView | undefined {
  return tmux ? sessions.find((s) => s.tmux === tmux) : undefined;
}

// e2e hook only (same gate as the terminal's __cwTerm).
try { if (localStorage.getItem('cw-e2e') === '1') (window as unknown as Record<string, unknown>).__cwStore = useApp; } catch { /* no storage */ }
