/**
 * The tabs of the main window's top menu bar (Shell.tsx), in the order they show. Each one's page has a Help topic
 * (TAB_TOPICS in web/src/help/manifest.ts): the help check reads this list and fails for a tab without one.
 */
export type Tab = 'home' | 'sessions' | 'activity' | 'control' | 'settings' | 'help';

export const TABS: ReadonlyArray<{ id: Tab; label: string }> = [
  { id: 'home', label: 'Home' },
  { id: 'sessions', label: 'Sessions' },
  { id: 'activity', label: 'Activity' },
  { id: 'control', label: 'Control' },
  { id: 'settings', label: 'Settings' },
  { id: 'help', label: 'Help' }, // The design notes
];
