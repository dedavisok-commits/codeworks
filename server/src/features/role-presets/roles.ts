/**
 * The role presets' table: what each starting choice sets, in one place, so a new window or a new preset is one line.
 *
 * Assumption, written down (the feature's write-up gave a better alternative to four roles; the plan takes the recommended
 * one): two choices, "Guide me" and "Show me everything". Hobbyist, Student, Professional and Teacher would differ by almost
 * nothing today, and a Teacher setup has nothing behind it until the Course kit exists. Everything stays one click away in both.
 */

export const ROLE_IDS = ['guide', 'all'] as const;
export type RoleId = (typeof ROLE_IDS)[number];

/** The defaults a role writes into CodeWorks' own settings (the ones that already exist). */
export interface RoleSettings { defaultMode: string; defaultModel: string; allowBypass: boolean; coordinator: boolean }

export interface RoleInfo {
  id: RoleId;
  label: string;
  /** One plain sentence: what choosing it does. */
  summary: string;
  /** Written into the settings when chosen (null: nothing is changed). */
  settings: RoleSettings | null;
  /** The window kinds the Add window menus offer first (null: all of them). The rest stay behind "Show all windows". */
  windows: readonly string[] | null;
  /** The layout a project with nothing saved opens with (web/src/win/workbook.ts presetLayout). */
  layout: 'guide' | null;
}

/**
 * Guide me: the Conversation, the Terminal (kept for every role: a question that can't be answered in the Conversation window
 * needs it), Preview and the Plan, with the small helpers around them. A cheaper model, Claude asks before running commands,
 * Bypass off, no Coordinator: a student's plan is spent by two Opus sessions.
 */
export const ROLES: readonly RoleInfo[] = [
  {
    id: 'guide', label: 'Guide me',
    summary: 'A short window list, a simple starting layout, a cheaper model and Claude asks before it runs commands. Every window is still one click away.',
    settings: { defaultMode: 'acceptEdits', defaultModel: 'sonnet', allowBypass: false, coordinator: false },
    windows: ['conversation', 'terminal', 'preview', 'plan', 'todo', 'changes', 'files', 'askclaude', 'waitingonyou', 'errors', 'notepad'],
    layout: 'guide',
  },
  {
    id: 'all', label: 'Show me everything',
    summary: 'Every window in the menus and the standard layout. Your settings stay as they are; after Guide me, the defaults it set go back to what they were, except any you changed since.',
    settings: null, windows: null, layout: null,
  },
];

export const roleById = (id: unknown): RoleInfo | undefined => ROLES.find((r) => r.id === id);

/** The settings fields a role writes, read from the current settings. */
export function pickRoleSettings(s: RoleSettings): RoleSettings {
  return { defaultMode: s.defaultMode, defaultModel: s.defaultModel, allowBypass: s.allowBypass, coordinator: s.coordinator };
}
export const sameRoleSettings = (a: RoleSettings, b: RoleSettings): boolean =>
  a.defaultMode === b.defaultMode && a.defaultModel === b.defaultModel && a.allowBypass === b.allowBypass && a.coordinator === b.coordinator;
