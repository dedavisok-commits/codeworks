import type { KV } from '../lib/db.js';
import { savedBoxes, type Box } from './remote/boxes.js';
import { profile } from '../profile/index.js';

export interface Settings {
  projectRoots: string[];
  /** Where New project › Android app puts apps (each its own repo); usable only inside a project root (services/projects.ts androidRootStatus). */
  androidRoot: string;
  theme: 'dark' | 'light';
  fontSize: number;
  fontFamily: string;
  linkTarget: 'window' | 'tab';
  copyOnSelect: boolean;
  /** Ctrl+V in the Terminal window: 'paste' pastes the PC's clipboard, like Windows Terminal; 'key' sends it to the program (web/src/panels/Terminal/keys.ts). */
  terminalCtrlV: 'paste' | 'key';
  sounds: boolean;
  notifications: boolean;
  hostname: string; // host used when rewriting localhost links
  uiScale: number; // 0 = automatic for the screen size, else 0.8-2.0
  remoteControl: boolean; // start sessions with Claude Code Remote Control by default
  coordinator: boolean; // new sessions start as coordinator sessions (services/coordinator.ts), ticked in their start boxes
  allowBypass: boolean; // offer Bypass in new/resumed sessions' Shift+Tab cycle (never the starting mode unless picked)
  defaultMode: string; // permission mode new sessions start in
  defaultModel: string; // model alias new sessions start with
  defaultEffort: string; // effort level new sessions start with
  snippets: Array<{ name: string; text: string }>;
  /** Other boxes on the LAN that sessions can run on. Changed only through PUT /api/boxes, which checks each one. */
  boxes: Box[];
  /** The first-run tour was finished or skipped (web/src/win/parts/Tour.tsx): once per install, the same on every device. */
  tourDone: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  projectRoots: [...profile().projectRoots],
  androidRoot: profile().androidRoot, // Android apps live in ~/projects/<app>/
  theme: 'light',
  fontSize: 14,
  fontFamily: '"JetBrains Mono", "Cascadia Code", Consolas, monospace',
  linkTarget: 'window',
  copyOnSelect: true,
  terminalCtrlV: 'paste', // 2026-11-09: Ctrl+V pastes, like Windows Terminal
  sounds: true,
  notifications: true,
  hostname: '',
  uiScale: 0,
  remoteControl: false,
  coordinator: profile().coordinatorByDefault, // the profile says (profile/types.ts coordinatorByDefault)
  allowBypass: true, // offered, never the default
  defaultMode: 'auto', // auto by default, Opus 5.5 with effort high
  defaultModel: 'opus',
  defaultEffort: 'high',
  snippets: [
    { name: 'Plan first', text: 'Before writing code, write a short plan in PLAN.md as a - [ ] checklist and wait for me.' },
    { name: 'Run tests', text: 'Run the test suite and fix any failures. Summarize what you changed.' },
    { name: 'Commit', text: 'Commit the current work with a clear message.' },
  ],
  boxes: [],
  tourDone: false,
};

/** The kv key that says the 2026-11-22 switch to Coordinator by default has been applied to the saved settings. */
export const KV_COORDINATOR_DEFAULT = 'settingsCoordinatorDefault';

export class SettingsStore {
  constructor(private kv: KV) {
    // Once: saved settings from before carry
    // coordinator: false only because that was the old default (every save writes the whole settings), so where the
    // edition starts sessions as Coordinator sessions, a saved false is switched on. His later choice in Settings stays.
    if (profile().coordinatorByDefault && this.kv.get<string | null>(KV_COORDINATOR_DEFAULT, null) === null) {
      const saved = this.kv.get<Partial<Settings> | null>('settings', null);
      if (saved && saved.coordinator === false) this.kv.set('settings', { ...saved, coordinator: true });
      this.kv.set(KV_COORDINATOR_DEFAULT, '2026-11-22');
    }
  }
  get(): Settings {
    const saved = this.kv.get<Partial<Settings>>('settings', {});
    // An older saved box list loads without the fields boxes no longer have (remote/boxes.ts savedBoxes).
    // The edition's Coordinator default is read now, not when this file loaded (a test may switch the edition after).
    return { ...DEFAULT_SETTINGS, coordinator: profile().coordinatorByDefault, ...saved, boxes: saved.boxes === undefined ? DEFAULT_SETTINGS.boxes : savedBoxes(saved.boxes) };
  }
  update(patch: Partial<Settings>): Settings {
    const next = { ...this.get(), ...patch };
    this.kv.set('settings', next);
    return next;
  }
}
