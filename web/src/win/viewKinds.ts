import { IS_CLEAN } from '../profile';

/**
 * The window list: every kind of window, its name (A to Z in Add window's menus, by label) and its header colour. One line per
 * kind, and nothing else in CodeWorks lists them. A kind that belongs to a
 * switchable feature names it in `feature`; the window and the menus then show it only while that feature is on.
 *
 * Read as text by the help check (web/src/help/helpCheck.ts viewKinds): keep `VIEWS` and `HOME_VIEWS` written as they are,
 * one `kind: { ... },` entry each.
 */
export interface ViewInfo { label: string; color: string; /** The id of the feature that adds this window (absent: always there). */ feature?: string }

/** The things a window can show (SPEC-2.0). Each has its own header color so it is recognisable at a glance. */
export const VIEWS = {
  conversation: { label: 'Conversation', color: '#2563eb' },
  terminal: { label: 'Terminal', color: '#334155' },
  activity: { label: 'Activity', color: '#0d9488' },
  changes: { label: 'Changes', color: '#ea580c' },
  preview: { label: 'Preview', color: '#16a34a' },
  status: { label: 'Status & helpers', color: '#4f46e5' },
  todo: { label: 'To-do & plan', color: '#db2777' },
  askclaude: { label: 'Ask AI', color: '#7c3aed' },
  // Navy: no other window's, and white text on it reads at over 10:1.
  upnext: { label: 'Up next', color: '#1e3a8a' },
  // Wine: no other window's (the Error inbox is bright red, Interview pink), and white text on it reads at 9.5:1.
  waitingonyou: { label: 'Waiting On You', color: '#881337' },
  // Deep teal: no other window's (Preview is green, Activity a lighter teal), and white text on it reads at 8.6:1.
  devconsole: { label: 'Dev Console', color: '#115e59' },
  timeline: { label: 'Timeline & notes', color: '#64748b' },
  design: { label: 'Design board', color: '#9333ea' },
  files: { label: 'Files', color: '#d97706' },
  browser: { label: 'Browser', color: '#0891b2' },
  tools: { label: 'Tools & connectors', color: '#7c2d12' },
  notepad: { label: 'Notepad', color: '#a16207' },
  errors: { label: 'Error inbox', color: '#dc2626' },
  style: { label: 'Style guide', color: '#4d7c0f' },
  interview: { label: 'Interview', color: '#be185d' },
  rules: { label: 'Rules & memory', color: '#0f766e' },
  // Dark gold, a light bulb's colour: no other window's, and white text on it reads at 5.5:1.
  ideas: { label: 'Future ideas', color: '#756a00' },
  // Plum, a deep purple-pink: no other window's (Ask AI and Design are brighter violets, Logcat a bright magenta), and white text on it reads at 10.0:1.
  mods: { label: 'Mods', color: '#701a75' },
  // Warm stone grey: no other window's (Timeline is a cooler slate), and white text on it reads at 7.6:1.
  artifacts: { label: 'Artifacts', color: '#57534e' },
  // Cyan-teal: no other window's (Browser is a lighter cyan, Dev Console a darker green-teal), and white text on it reads at 5.4:1.
  code: { label: 'Code', color: '#0e7490' },
  // Deep olive: no other window's (Style guide is a brighter green, Phone a lime), and white text on it reads at over 7:1.
  plan: { label: 'Plan', color: '#365314' },
  // Deep aubergine: no other window's (Mods is a redder plum, Ask AI and Design brighter violets), and white text on it reads at 14:1.
  flowchart: { label: 'Flowchart', color: '#3b0764' },
  // Deep slate blue: no other window's (Up next is a brighter navy, Status an indigo), and white text on it reads at over 9:1.
  database: { label: 'Database', color: '#1e3a5f', feature: 'database' },
  // Midnight indigo: no other window's (Status is a brighter indigo, Up next a lighter navy), and white text on it reads at over 15:1.
  replay: { label: 'Replay', color: '#1e1b4b', feature: 'replay' },
  // Deep green-grey: no other window's (Style guide is a brighter green, Plan an olive), and white text on it reads at over 9:1.
  proof: { label: 'Proof packet', color: '#1f3a2e', feature: 'proof-packet' },
  // Deep bronze: no other window's (Tools is a redder brown, Notepad a brighter gold), and white text on it reads at over 7:1.
  handoffdesk: { label: 'Handoff Desk', color: '#713f12', feature: 'handoff-desk' },
  // Deep ocean blue: no other window's (Database is a greyer slate blue, Up next a purpler navy), and white text on it reads at over 9:1.
  finished: { label: 'Finished work', color: '#0c4a6e', feature: 'finished-work' },
  // Deep wine-plum: no other window's (Waiting On You is a brighter wine, Mods a redder plum), and white text on it reads at over 12:1.
  bakeoff: { label: 'Bake-off', color: '#3f1d38', feature: 'bake-off' },
  // The Android windows: both editions, shown while Android tools is switched on (off by default in the clean edition).
  phone: { label: 'Phone', color: '#65a30d', feature: 'android-tools' },
  logcat: { label: 'Logcat', color: '#a21caf', feature: 'android-tools' },
  builds: { label: 'Android builds', color: '#15803d', feature: 'android-tools' },
  // Burnt orange: no other window's (Tools is a redder brown, Handoff Desk a bronze), and white text on it reads at 7.3:1.
  mobileflows: { label: 'Mobile flows', color: '#9a3412', feature: 'android-flows' },
} as const;

/** The kinds only the home edition has: the Class policy and Client servers windows, the Teacher board and Watch links. */
export type HomeViewKind = 'classpolicy' | 'clients' | 'teacherboard' | 'watchlinks';

/**
 * Their lines. Behind the edition constant, so the clean build drops the whole table (labels, colours) with the code of the
 * windows themselves (the pattern features/all.ts uses for homeFeatures). editionViews.ts says which kinds these are.
 */
export const HOME_VIEWS: Readonly<Record<HomeViewKind, ViewInfo>> = IS_CLEAN ? ({} as Record<HomeViewKind, ViewInfo>) : ({
  // Sky blue: no other window's (Conversation is a brighter blue, Browser a cyan), and white text on it reads at 5.9:1.
  // Deep sea blue: no other window's (Client servers, beside it, is a lighter sky blue), and white text on it reads at over 9:1.
  classpolicy: { label: 'Class policy', color: '#0c4a6e', feature: 'class-policy' },
  clients: { label: 'Client servers', color: '#0369a1', feature: 'clients' },
  // Chalkboard green: no other window's (Proof packet is a greyer green, Android builds a brighter one), and white text on it reads at over 9:1.
  teacherboard: { label: 'Teacher board', color: '#14532d', feature: 'teacher-board' },
  // Dark steel teal: no other window's (Code is a brighter cyan-teal, Activity a lighter teal), and white text on it reads at over 9:1.
  watchlinks: { label: 'Watch links', color: '#134e4a', feature: 'watch-link' },
} as const);

export type ViewKind = keyof typeof VIEWS | HomeViewKind;

/** Every kind this build has, with its line: the core kinds, then the home-only ones (none in the clean edition). */
export const ALL_VIEWS: Readonly<Record<ViewKind, ViewInfo>> = { ...VIEWS, ...HOME_VIEWS };
