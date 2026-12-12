/**
 * The Help menu's coverage list: every topic Help must have, the contents group it
 * shows under and its place there (its order in the list), the topic of each tab of the top menu bar, and the code Help
 * must account for. scripts/help-check.ts fails when one of these topics, a window kind in the window list (VIEWS and
 * HOME_VIEWS, web/src/win/viewKinds.ts) or a tab in TABS (web/src/win/tabs.ts) has no topic file, when a tab is missing from
 * TAB_TOPICS, and when a file under WATCHED is in no topic's covers and not in NOT_IN_HELP.
 *
 * A new window kind: write web/src/help/topics/<kind>.md (`kind: window`); nothing here changes, because the check reads
 * the window list itself and Help shows a topic this list doesn't name after the listed ones of its group, A to Z by title.
 * The window ids below are only the ones whose place in the contents was chosen. A feature's own topic carries
 * `feature: <id>`, covers its own folders only and needs no line here. A new tab: add
 * it to TAB_TOPICS with its topic's id, that id to MANIFEST, and write the topic. A new code file: add it (or its folder)
 * to the covers of the topic that describes it. The contents follow this list; a topic file that isn't listed here still
 * shows, after the listed ones of the group its own `kind` names.
 *
 * Pure data (its only import is notInHelp.ts, pure data too): the web app, the Vite build and the help check all read it.
 */

export type HelpGroup = 'start' | 'window' | 'feature';

/** The contents' groups, in the order they show. */
export const GROUPS: ReadonlyArray<{ id: HelpGroup; label: string }> = [
  { id: 'start', label: 'Start here' },
  { id: 'window', label: 'Windows' },
  { id: 'feature', label: 'Features' },
];

/** Every required topic id, by group, in the order the contents show them. */
export const MANIFEST: Readonly<Record<HelpGroup, readonly string[]>> = {
  // The basics, in the order the owner meets them.
  start: ['start', 'signin', 'home', 'top-bar', 'new-session', 'sessions', 'windows'],
  // The window kinds that have a place of their own in the contents, in Add window's order (a kind in the window list that isn't named here still has its topic and shows after these, A to Z). 'ideas' is the Future ideas window; 'waitingonyou'
  // the Waiting On You window (2026-10-16); 'devconsole' the Dev Console window (2026-10-18); 'clients' the Client servers window (2026-10-26), placed by its label's A-to-Z place among its neighbours (after Changes); 'mods' the Mods window (2026-10-30), between Interview and Rules & memory; 'artifacts' the Artifacts window (2026-10-30), by its A-to-Z place (after Activity); 'code' the Code window (2026-10-30), after Client servers.
  window: [
    'conversation', 'terminal', 'activity', 'artifacts', 'changes', 'clients', 'code', 'preview', 'status', 'todo', 'askclaude', 'upnext', 'waitingonyou', 'devconsole', 'timeline', 'design', 'files', 'flowchart',
    'browser', 'tools', 'notepad', 'errors', 'style', 'interview', 'mods', 'rules', 'ideas', 'phone', 'plan', 'logcat', 'builds', 'mobileflows',
  ],
  // Everything else, roughly from the everyday to the occasional. 'activity-page', 'control', 'settings' and 'help' are
  // pages of the top menu bar (TAB_TOPICS).
  feature: [
    'waiting', 'question-cards', 'console-word', 'permissions', 'upload', 'markup', 'dictation', 'rewrite', 'clipboard', 'send-to', 'before-after', 'handoff', 'error-cleanup', 'code-claude', 'temp-space', 'new-project', 'layouts', 'window-groups', 'screens', 'activity-page',
    'control', 'settings', 'hearing', 'helper-sessions', 'stuck', 'catch-up', 'other-boxes', 'accounts', 'session-guard', 'same-folder', 'help', 'notices', 'shortcuts', 'installed-app', 'phone-page', 'android',
    'welcome', 'claude-signin', 'features', 'a11y-checks', 'accessibility',
  ],
};

/**
 * The clean source leaves out the topics marked `edition: home`, so its own help check
 * (helpCheck.ts, run there with the clean profile as its home one) doesn't ask for these: the required topics and window
 * kinds that only the home edition explains. help/homeOnlyLists.test.ts holds the list to the topics at home: each listed
 * id's topic says `edition: home`.
 */
export const HOME_ONLY_TOPICS: readonly string[] = ['signin', 'clients', 'classpolicy', 'teacherboard', 'watchlinks'];
/**
 * Code only a home-only topic covers (today, the sign-in topic's): the clean source has no topic for it, so its help check
 * doesn't ask for one. help/homeOnlyLists.test.ts holds the list at home: each listed file is covered, and only by home-only topics.
 * A topic for both editions that covers them is the better fix (the clean edition's sign-in has no Help of its own yet).
 */
export const HOME_TOPIC_ONLY_FILES: readonly string[] = [
  'server/src/app.ts',
  'server/src/lib/auth.ts',
  'web/src/lib/api.ts',
  'web/src/lib/keepAlive.ts',
  'web/src/shell/Login.tsx',
];

/** Every required topic id, in contents order. */
export const REQUIRED_IDS: readonly string[] = GROUPS.flatMap((g) => MANIFEST[g.id]);

/** Where the manifest puts a topic: its group and its place in that group (0 first), or null when it isn't listed. */
export function manifestPlace(id: string): { group: HelpGroup; order: number } | null {
  for (const g of GROUPS) {
    const i = MANIFEST[g.id].indexOf(id);
    if (i >= 0) return { group: g.id, order: i };
  }
  return null;
}

/** Each tab of the top menu bar (TABS, web/src/win/tabs.ts) and the topic that explains its page. */
export const TAB_TOPICS: Readonly<Record<string, string>> = {
  home: 'home', sessions: 'sessions', activity: 'activity-page', control: 'control', settings: 'settings', help: 'help',
};

/**
 * The code Help must account for: every file in these folders (tests, hidden files and Help's own text aside) is in
 * some topic's covers, as a file or inside a covered folder, or in NOT_IN_HELP. So a new file always reaches a topic, and
 * a change to any of them makes that topic out of date until someone has read it against the change.
 *
 * All of the app's code: the web app (web/src/, Help's code included; its topics and glossary are text, never code), the
 * server (server/src/: routes, and the services and lib code that decide what the windows show, such as the context
 * gauge's colours or the ports the Browser refuses), and the bridge mod (mods/codeworks-bridge/: its hooks decide Ask
 * Claude, the checklist reminders and the needs-you signals), and the Code window's editor extension's code
 * (extensions/codeworks-editor/src/: what it sends Claude). A narrower list let a change to code Help describes pass
 * the check unseen (the review of help/ui-r: contextGauge.ts's zones and browserProxy.ts's blocked ports).
 */
export const WATCHED: readonly string[] = ['web/src/', 'server/src/', 'mods/codeworks-bridge/', 'mods/codeworks-skills/', 'extensions/codeworks-editor/src/'];

/** Code in WATCHED that no topic describes, with why: in notInHelp.ts, one entry per line (git's union merge). */
export { NOT_IN_HELP } from './notInHelp';
