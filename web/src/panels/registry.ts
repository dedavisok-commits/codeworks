import { lazy, type ComponentType } from 'react';
import { BOX_CAP } from '../lib/box';

export interface PanelDef {
  id: string;
  title: string;
  icon: string;
  /** Plain-English description shown in the panel picker and tooltips. */
  help: string;
  component: ComponentType<{ params?: Record<string, unknown> }>;
  /** Singleton panels have one instance; terminals have one per session. */
  singleton: boolean;
}

const Terminal = lazy(() => import('./Terminal'));
const Composer = lazy(() => import('./Composer'));
const Dashboard = lazy(() => import('./Dashboard'));
const Activity = lazy(() => import('./Activity'));
const Board = lazy(() => import('./Board'));
const Files = lazy(() => import('./Files'));
const Preview = lazy(() => import('./Preview'));
const NeedsYou = lazy(() => import('./NeedsYou'));
const History = lazy(() => import('./History'));
const System = lazy(() => import('./System'));
const Settings = lazy(() => import('./Settings'));

export const PANELS: PanelDef[] = [
  { id: 'terminal', title: 'Terminal', icon: '⌨', help: 'Claude Code running live in tmux. Type here like any terminal.', component: Terminal, singleton: false },
  { id: 'composer', title: 'Prompt', icon: '✎', help: 'Write longer prompts comfortably and send them to the active session.', component: Composer, singleton: true },
  { id: 'dashboard', title: 'Dashboard', icon: '◉', help: 'What every session is doing right now, plus agents, to-dos, projects and history.', component: Dashboard, singleton: true },
  { id: 'activity', title: 'Activity', icon: '≡', help: 'Every tool call and event as it happens.', component: Activity, singleton: true },
  { id: 'needsyou', title: 'Needs You', icon: '!', help: 'Sessions waiting on you: permission prompts, questions, failures.', component: NeedsYou, singleton: true },
  { id: 'board', title: 'Design Board', icon: '✏', help: 'Excalidraw boards saved in the project that Claude can read and edit.', component: Board, singleton: true },
  { id: 'files', title: 'Files', icon: '🗀', help: 'Browse project files and git changes.', component: Files, singleton: true },
  { id: 'preview', title: 'Preview', icon: '▶', help: 'See the app Claude is building.', component: Preview, singleton: true },
  { id: 'history', title: 'Sessions', icon: '↺', help: 'Past Claude sessions with search and Resume.', component: History, singleton: true },
  { id: 'system', title: 'System', icon: '▤', help: `${BOX_CAP} health and CodeWorks health.`, component: System, singleton: true },
  { id: 'settings', title: 'Settings', icon: '⚙', help: 'Theme, links, sounds, hooks, and password.', component: Settings, singleton: true },
];

export const PANEL_BY_ID: Record<string, PanelDef> = Object.fromEntries(PANELS.map((p) => [p.id, p]));
