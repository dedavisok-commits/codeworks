import { IS_CLEAN } from '../../profile';
import type { PastSession } from '../../win/parts/actions';
import type { Page } from '../../win/nav';
import type { ViewKind } from '../../win/viewKinds';
import type { ProjectInfo, SessionView } from '../../lib/types';

/**
 * The Do Anything box's rows. One small function per place it searches; each returns rows made from lists the page
 * already holds, and none reaches the network. A row says in plain words what it will do (`does`) before anyone picks it, and
 * `run()` does it through the same routes and dialogs the buttons use (the `Actions` the caller hands in). Nothing here
 * deletes, stops or sends anything; a row that would start a session goes through Home's own questions.
 *
 * Hidden sessions and CodeWorks' own test sessions are left out by ONE check (`visible`), which every source that lists
 * sessions must call; sources.test.ts feeds each source a hidden row.
 */

export type RowKind = 'session' | 'project' | 'window' | 'command' | 'help' | 'setting' | 'past';

/** The order the kinds are listed in, with the heading each gets. */
export const KIND_HEADINGS: ReadonlyArray<[RowKind, string]> = [
  ['session', 'Sessions'], ['project', 'Projects'], ['window', 'Windows'], ['command', 'Commands'],
  ['help', 'Help'], ['setting', 'Settings'], ['past', 'Past conversations'],
];

export interface Row {
  /** Stable across typing, so the highlighted row stays put while the list refills. */
  id: string;
  kind: RowKind;
  title: string;
  /** What picking it will do, in plain words. Always shown. */
  does: string;
  /** A small extra line (a Help snippet, a project name). */
  hint?: string;
  /** Set when it can't run now; the row then shows this instead of acting. */
  disabledWhy?: string;
  run(): void | Promise<void>;
}

/** What a row does when picked. The box wires these to the real thing; a test wires them to a recorder. */
export interface Actions {
  openSession(s: SessionView): void;
  newSession(projectPath?: string): void;
  /** Continue a past conversation (Home's own questions come first). */
  continuePast(p: PastSession): void;
  addWindow(kind: ViewKind): void;
  goPage(page: Page): void;
  refresh(): void;
  cheatSheet(): void;
  setShowHidden(v: boolean): void;
  openHelp(topic: string, anchor?: string): void;
  openSetting(heading: string): void;
}

export interface HelpHit { kind: 'topic' | 'glossary'; id: string; title: string; snippet: string }

/** Everything the sources read. */
export interface Ctx {
  /** What was typed, trimmed. */
  query: string;
  projects: ReadonlyArray<Pick<ProjectInfo, 'name' | 'path'>>;
  /** Every session the page knows, hidden and test ones included: `visible` is the one place that drops them. */
  sessions: ReadonlyArray<SessionView>;
  showHidden: boolean;
  /** CodeWorks' own test browser sees test sessions (lib/testRuns.ts isTestBrowser). */
  testBrowser: boolean;
  sessionLabel(s: SessionView): string;
  /** Whether a session's worksheet is open in this window (windows are added to it). */
  sheetLabel: string | null;
  kinds: ReadonlyArray<{ kind: ViewKind; label: string }>;
  /** `group` 'edu': under the Education group's one switch. `problem`: refused, so not on the Settings page. */
  features: ReadonlyArray<{ id: string; title: string; switchable: boolean; on?: boolean; group?: string; problem?: boolean }>;
  /** Each project's Continue last row, by project name (null: none; undefined: not asked yet). */
  lastByProject: Record<string, PastSession | null> | null | undefined;
  /** The past-conversation search for `query`, already asked (empty until then). */
  past: ReadonlyArray<PastSession>;
  helpHits: ReadonlyArray<HelpHit>;
  act: Actions;
}

/* ---- the one hidden / test check ---- */

/**
 * The same rule as lib/testRuns.ts forYou: CodeWorks' own test sessions go (unless this is the test browser), hidden ones go
 * until "Show them" is on. Pure, so a test can try it; forYou itself reads the store.
 */
export function visible<T extends { test?: boolean; hidden?: boolean }>(rows: ReadonlyArray<T>, o: { showHidden: boolean; testBrowser: boolean }): T[] {
  return rows.filter((r) => !(r.test && !o.testBrowser) && (o.showHidden || !r.hidden));
}

/** The sessions the Sessions source lists before the hidden check: running ones with a terminal here. */
const listable = (sessions: ReadonlyArray<SessionView>) => sessions.filter((s) => s.status !== 'done' && s.tmux);

/**
 * How many hidden sessions the box leaves out that "Show hidden sessions" would add to its list now: only ones that match what
 * was typed and fit the row limit (not test sessions, not ones it never lists). Never their names.
 */
export function hiddenLeftOut(c: Ctx): number {
  if (c.showHidden) return 0;
  const hidden = new Set(listable(c.sessions).filter((s) => s.hidden && !s.test).map((s) => `session:${s.id}`));
  return sessionRows({ ...c, showHidden: true }).filter((r) => hidden.has(r.id)).length;
}

/* ---- matching: plain words, no AI ---- */

/** 0: no match. Every typed word must start the text (3) or a word of it (2); the sum of the words' marks. */
export function matchScore(query: string, text: string): number {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return 1;
  const hay = text.toLowerCase();
  let score = 0;
  for (const w of words) {
    if (hay.startsWith(w)) score += 3;
    else if (new RegExp(`(^|[^\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u').test(hay)) score += 2;
    else return 0;
  }
  return score;
}

/** Keep the rows that match, best first (ties keep their order), at most `limit`. `inOrder`: keep the list's own order (windows stay A to Z). */
function pick<T>(items: ReadonlyArray<{ item: T; text: string }>, query: string, limit: number, inOrder = false): T[] {
  return items
    .map((x, i) => ({ item: x.item, i, score: matchScore(query, x.text) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => (inOrder ? 0 : b.score - a.score) || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.item);
}

const WORD = { working: 'working', needs_input: 'needs you', idle: 'idle', done: 'finished', failed: 'stopped' } as const;

/** Rows to show for a query typed, or at rest. */
const LIMIT = { typed: 6, rest: 4 };
const limitFor = (c: Ctx) => (c.query ? LIMIT.typed : LIMIT.rest);

/* ---- sources ---- */

/** Sessions that have a terminal here, running or lately active (Home's "live" rule), minus hidden and test ones. */
export function sessionRows(c: Ctx): Row[] {
  const mine = visible(listable(c.sessions), c);
  return pick(
    mine.map((s) => ({ item: s, text: `${c.sessionLabel(s)} ${s.project} ${s.name ?? ''}` })),
    c.query, limitFor(c),
  ).map((s): Row => ({
    id: `session:${s.id}`, kind: 'session', title: c.sessionLabel(s),
    does: `Opens this session's worksheet (${WORD[s.status] ?? s.status}).`,
    hint: s.project,
    run: () => c.act.openSession(s),
  }));
}

/** Projects: a New session row for each, and a Continue last row when the project has a conversation to go back to. */
export function projectRows(c: Ctx): Row[] {
  const found = pick(c.projects.map((p) => ({ item: p, text: p.name })), c.query, limitFor(c));
  const out: Row[] = [];
  for (const p of found) {
    const last = c.lastByProject?.[p.name];
    // New session first: it only opens a dialog, so it is the safe default for Enter; Continue last follows when there is one.
    out.push({
      id: `project-new:${p.path}`, kind: 'project', title: `New session in ${p.name}`,
      does: 'Opens the New session dialog for this project. Nothing starts until you press Start.',
      run: () => c.act.newSession(p.path),
    });
    if (last) {
      out.push({
        id: `project-last:${p.path}`, kind: 'project', title: `Continue last in ${p.name}`,
        does: `Reopens the last conversation you typed in there, "${shortTitle(last.title)}". It asks first if that conversation is running somewhere else or another session is in the folder.`,
        run: () => c.act.continuePast(last),
      });
    }
  }
  return out;
}

/** A window kind added to the open worksheet. With no worksheet open the rows say so instead of doing nothing. */
export function windowRows(c: Ctx): Row[] {
  return pick(c.kinds.map((k) => ({ item: k, text: `${k.label} window` })), c.query, limitFor(c), true).map((k): Row => ({
    id: `window:${k.kind}`, kind: 'window', title: `${k.label} window`,
    does: c.sheetLabel ? `Adds a ${k.label} window to ${c.sheetLabel}, floating in front.` : 'Needs a session worksheet to be open first.',
    ...(c.sheetLabel ? {} : { disabledWhy: 'No session worksheet is open. Open a session first, then add the window.' }),
    run: () => c.act.addWindow(k.kind),
  }));
}

/** The short table of commands. Each new button added later is one more line here. */
export function commandRows(c: Ctx): Row[] {
  const cmds: Array<{ id: string; title: string; words: string; does: string; run(): void }> = [
    { id: 'new-session', title: 'New session', words: 'start begin claude', does: 'Opens the New session dialog. Nothing starts until you press Start.', run: () => c.act.newSession() },
    { id: 'refresh', title: 'Refresh', words: 'reload update lists', does: 'Reads the lists on this page again (projects, Home, Control).', run: () => c.act.refresh() },
    { id: 'shortcuts', title: 'Keyboard cheat sheet', words: 'shortcuts keys help hotkeys', does: 'Shows the keys CodeWorks answers to.', run: () => c.act.cheatSheet() },
    c.showHidden
      ? { id: 'hidden', title: 'Stop showing hidden sessions', words: 'hide hidden sessions', does: 'Hidden sessions leave the lists, tabs and alerts again.', run: () => c.act.setShowHidden(false) }
      : { id: 'hidden', title: 'Show hidden sessions', words: 'hide hidden sessions unhide', does: 'Hidden sessions show, and alert, again until you switch it off.', run: () => c.act.setShowHidden(true) },
    ...(['home', 'sessions', 'activity', 'control', 'settings', 'help'] as const).map((page) => ({
      id: `go-${page}`, title: `Go to ${PAGE_NAME[page]}`, words: `open page tab ${page}`, does: `Switches to the ${PAGE_NAME[page]} page.`, run: () => c.act.goPage(page),
    })),
  ];
  return pick(cmds.map((x) => ({ item: x, text: `${x.title} ${x.words}` })), c.query, limitFor(c) + 2).map((x): Row => ({
    id: `command:${x.id}`, kind: 'command', title: x.title, does: x.does, run: x.run,
  }));
}

const PAGE_NAME: Record<'home' | 'sessions' | 'activity' | 'control' | 'settings' | 'help', string> = {
  home: 'Home', sessions: 'Sessions', activity: 'Activity', control: 'Control', settings: 'Settings', help: 'Help',
};

export function helpRows(c: Ctx): Row[] {
  return c.helpHits.slice(0, LIMIT.typed).map((h): Row => ({
    id: `help:${h.kind}:${h.id}`, kind: 'help', title: h.kind === 'glossary' ? `${h.title} (glossary)` : h.title,
    does: h.kind === 'glossary' ? 'Opens this word in the Help glossary.' : 'Opens this topic in Help.',
    hint: h.snippet,
    run: () => (h.kind === 'glossary' ? c.act.openHelp('glossary', h.id) : c.act.openHelp(h.id)),
  }));
}

/**
 * Settings sections the box can jump to. `heading` is the section's own heading on the Settings page (an h3), which
 * sources.test.ts finds in the Settings source, so a renamed heading fails a test instead of breaking the jump quietly.
 * Names only: no setting's value is read or shown.
 */
export const SETTINGS_ROWS: ReadonlyArray<{ title: string; words: string; heading: string; /** only in the home edition */ home?: true; /** only in the clean edition */ clean?: true; /** only while this feature is on */ feature?: string }> = [
  { title: 'Theme, dark or light', words: 'appearance colours dark light mode', heading: 'Appearance and terminal' },
  { title: 'Terminal font and size', words: 'appearance font family size text', heading: 'Appearance and terminal' },
  { title: 'Notifications and sounds', words: 'notify alert chime browser permission', heading: 'Appearance and terminal' },
  { title: 'New session defaults', words: 'model mode effort bypass coordinator remote control start with', heading: 'Appearance and terminal' },
  { title: 'Project roots', words: 'folders where projects live add root', heading: 'Project roots' },
  { title: 'Snippets', words: 'saved text quick insert phrases', heading: 'Snippets' },
  { title: 'Claude Code hooks', words: 'hooks status install events key guard', heading: 'Claude Code hooks' },
  { title: 'Claude accounts', words: 'login accounts main second usage', heading: 'Claude accounts' },
  { title: 'Sign in to Claude', words: 'login account sign in', heading: 'Sign in to Claude', clean: true },
  { title: 'Other boxes', words: 'remote servers machines ssh boxes', heading: 'Other boxes', feature: 'remote-boxes' },
  { title: 'Console helper', words: 'google cloud play console sites keys browser', heading: 'Console helper' },
  { title: 'Features', words: 'switches turn on off add-ons groups', heading: 'Features' },
  { title: 'Change password', words: 'password login security', heading: 'Change password' },
  { title: 'Logo and about', words: 'logo version about', heading: 'Logo and about' },
];

export function settingRows(c: Ctx): Row[] {
  const fixed = SETTINGS_ROWS.filter((r) => (r.home ? !IS_CLEAN : true) && (r.clean ? IS_CLEAN : true) && (r.feature ? !!c.features.find((f) => f.id === r.feature)?.on : true))
    .map((r) => ({ item: { id: `setting:${r.title}`, title: r.title, heading: r.heading, does: `Opens Settings at "${r.heading}".` }, text: `${r.title} ${r.words} settings` }));
  const switches = c.features.filter((f) => f.switchable)
    .map((f) => ({ item: { id: `setting:feature:${f.id}`, title: `Feature: ${f.title}`, heading: 'Features', does: 'Opens Settings at the Features switches. Nothing is switched for you.' }, text: `feature switch ${f.title} ${f.id}` }));
  // Education features share one switch (Settings › Features › Education): one row for it, found by any of their names.
  const edu = c.features.filter((f) => f.group === 'edu' && !f.problem);
  const group = edu.length
    ? [{ item: { id: 'setting:feature-group:edu', title: 'Feature: Education', heading: 'Features', does: 'Opens Settings at the Features switches, where one switch turns every Education feature on or off. Nothing is switched for you.' }, text: `feature switch education ${edu.map((f) => `${f.title} ${f.id}`).join(' ')}` }]
    : [];
  return pick([...fixed, ...switches, ...group], c.query, limitFor(c)).map((x): Row => ({
    id: x.id, kind: 'setting', title: x.title, does: x.does, run: () => c.act.openSetting(x.heading),
  }));
}

/** Past conversations from Home's own history search, asked after a pause in typing. Hidden and test ones go, and the ones already listed as live sessions. */
export function pastRows(c: Ctx): Row[] {
  if (c.query.length < 3) return [];
  const live = new Set(c.sessions.filter((s) => s.tmux && s.status !== 'done').map((s) => s.id));
  return visible(c.past, c).filter((p) => !live.has(p.id)).slice(0, LIMIT.typed).map((p): Row => ({
    id: `past:${p.id}`, kind: 'past', title: shortTitle(p.title || '(untitled)'),
    does: 'Continues this conversation in a new CodeWorks session. It asks first if it is running somewhere else or another session is in the folder.',
    hint: p.project,
    run: () => c.act.continuePast(p),
  }));
}

/** Every row for the query, in the order KIND_HEADINGS lists them. */
export function buildRows(c: Ctx): Row[] {
  const by: Record<RowKind, Row[]> = {
    session: sessionRows(c), project: projectRows(c), window: windowRows(c), command: commandRows(c),
    help: helpRows(c), setting: settingRows(c), past: pastRows(c),
  };
  return KIND_HEADINGS.flatMap(([k]) => by[k]);
}

/** A title cut to one readable line, control characters taken out. */
export function shortTitle(t: string, max = 80): string {
  const one = t.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}
