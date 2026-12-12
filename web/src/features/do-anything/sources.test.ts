import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { SessionView } from '../../lib/types';
import type { PastSession } from '../../win/parts/actions';

const { forYou } = await import('../../lib/testRuns');
const { useApp } = await import('../../store/app');
const S = await import('./sources');

const sess = (id: string, extra: Partial<SessionView> = {}): SessionView => ({
  id, tmux: `cw-${id}`, name: `cw-${id}`, project: 'alpha', cwd: '/home/dev/projects/alpha', status: 'working', since: 1, activity: '', subagents: [], tasks: [], startedAt: 1, lastEventAt: 1, source: 'codeworks', ...extra,
} as SessionView);
const past = (id: string, title: string, extra: Partial<PastSession> = {}): PastSession => ({ id, cwd: '/home/dev/projects/alpha', project: 'alpha', title, lastActivity: 1, messageCount: 3, ...extra });

function ctx(over: Partial<import('./sources').Ctx> = {}) {
  const calls: string[] = [];
  const act = {
    openSession: (s: SessionView) => calls.push(`open:${s.id}`),
    newSession: (p?: string) => calls.push(`new:${p ?? ''}`),
    continuePast: (p: PastSession) => calls.push(`continue:${p.id}`),
    addWindow: (k: string) => calls.push(`window:${k}`),
    goPage: (p: string) => calls.push(`page:${p}`),
    refresh: () => calls.push('refresh'),
    cheatSheet: () => calls.push('sheet'),
    setShowHidden: (v: boolean) => calls.push(`hidden:${v}`),
    openHelp: (t: string, a?: string) => calls.push(`help:${t}${a ? `#${a}` : ''}`),
    openSetting: (h: string) => calls.push(`setting:${h}`),
  } as import('./sources').Actions;
  const c: import('./sources').Ctx = {
    query: '', projects: [{ name: 'alpha', path: '/home/dev/projects/alpha' }, { name: 'beta', path: '/home/dev/projects/beta' }],
    sessions: [], showHidden: false, testBrowser: false, sessionLabel: (s) => s.name ?? s.id, sheetLabel: 'alpha-1',
    kinds: [{ kind: 'files', label: 'Files' }, { kind: 'changes', label: 'Changes' }], features: [{ id: 'do-anything', title: 'Do Anything box', switchable: true }, { id: 'edu-thing', title: 'Edu thing', switchable: false }],
    lastByProject: undefined, past: [], helpHits: [], act, ...over,
  };
  return { c, calls };
}

describe('matching is plain words', () => {
  it('every typed word must start a word of the text; none matching means no row', () => {
    expect(S.matchScore('fi', 'Files window')).toBeGreaterThan(0);
    expect(S.matchScore('win fi', 'Files window')).toBeGreaterThan(0);
    expect(S.matchScore('ile', 'Files window')).toBe(0); // inside a word does not count
    expect(S.matchScore('files zzz', 'Files window')).toBe(0);
    expect(S.matchScore('(', 'Files')).toBe(0); // no regular-expression surprises from typed characters
    expect(S.matchScore('', 'anything')).toBeGreaterThan(0);
  });
  it('a title that starts with the word ranks above one that has it later', () => {
    const { c } = ctx({ query: 'new' });
    const titles = S.commandRows(c).map((r) => r.title);
    expect(titles[0]).toBe('New session');
  });
});

describe('the one hidden and test check', () => {
  it('visible() is lib/testRuns forYou for the same input', () => {
    const list = [sess('a'), sess('h', { hidden: true }), sess('t', { test: true }), sess('ht', { hidden: true, test: true })];
    for (const showHidden of [false, true]) {
      useApp.setState({ showHidden });
      const viaStore = forYou(list).map((s) => s.id);
      const pure = S.visible(list, { showHidden, testBrowser: false }).map((s) => s.id);
      expect(pure).toEqual(viaStore);
    }
    expect(S.visible(list, { showHidden: false, testBrowser: true }).map((s) => s.id)).toEqual(['a', 't']);
    useApp.setState({ showHidden: false });
  });

  it('every source that lists sessions leaves a hidden one out, and a test one, until Show them is on', () => {
    const sessions = [sess('shown'), sess('secret', { hidden: true, name: 'secret-one' }), sess('robot', { test: true, name: 'robot-one' })];
    const pastRows = [past('p1', 'a visible chat'), past('p2', 'a hidden chat', { hidden: true }), past('p3', 'a test chat', { test: true }), past('shown', 'already open')];
    const { c } = ctx({ query: 'chat', sessions, past: pastRows });
    const text = (rows: import('./sources').Row[]) => rows.map((r) => `${r.title} ${r.hint ?? ''}`).join('|');
    expect(text(S.sessionRows({ ...c, query: '' }))).not.toMatch(/secret|robot/);
    expect(text(S.sessionRows({ ...c, query: '' }))).toMatch(/shown/);
    const pr = S.pastRows(c);
    expect(pr.map((r) => r.id)).toEqual(['past:p1']);
    expect(text(S.buildRows({ ...c, query: 'chat' }))).not.toMatch(/hidden chat|test chat/);
    // Show them: hidden ones come back; CodeWorks' own test sessions do not.
    const on = { ...c, showHidden: true };
    expect(text(S.sessionRows({ ...on, query: '' }))).toMatch(/secret/);
    expect(text(S.sessionRows({ ...on, query: '' }))).not.toMatch(/robot/);
    expect(S.pastRows(on).map((r) => r.id)).toEqual(['past:p1', 'past:p2']);
  });

  it('counts the hidden sessions Show hidden would add to its list, never naming them', () => {
    const { c } = ctx({ sessions: [sess('a'), sess('h1', { hidden: true }), sess('h2', { hidden: true }), sess('t', { test: true, hidden: true }), sess('gone', { hidden: true, status: 'done' }), sess('noterm', { hidden: true, tmux: undefined })] });
    expect(S.hiddenLeftOut(c)).toBe(2); // not test sessions, and not ones the list never shows (finished, no terminal here)
    expect(S.sessionRows({ ...c, showHidden: true, query: '' }).length).toBe(3); // a, h1, h2: the count is what Show hidden adds
    expect(S.hiddenLeftOut({ ...c, showHidden: true })).toBe(0);
  });

  it('the count follows what was typed and the row limit: only hidden sessions Show hidden would really add', () => {
    const hid = ['h1', 'h2', 'h3'].map((id) => sess(id, { hidden: true, name: `secret ${id}` }));
    const { c } = ctx({ sessions: [sess('a', { name: 'theme work' }), ...hid] });
    expect(S.hiddenLeftOut({ ...c, query: 'theme' })).toBe(0); // no hidden session matches: Show hidden adds none
    expect(S.hiddenLeftOut({ ...c, query: 'secret h2' })).toBe(1);
    // At rest only 4 rows show: with 4 visible sessions first, Show hidden adds no hidden row.
    const four = ['v1', 'v2', 'v3', 'v4'].map((id) => sess(id));
    const { c: full } = ctx({ sessions: [...four, ...hid] });
    expect(S.sessionRows({ ...full, showHidden: true }).map((r) => r.id)).toEqual(four.map((s) => `session:${s.id}`));
    expect(S.hiddenLeftOut(full)).toBe(0);
  });
});

describe('what each row does', () => {
  it('a session row opens its worksheet; one without a terminal here is not listed', () => {
    const { c, calls } = ctx({ sessions: [sess('a'), sess('x', { tmux: undefined })], query: '' });
    const rows = S.sessionRows(c);
    expect(rows.map((r) => r.id)).toEqual(['session:a']);
    rows[0].run();
    expect(calls).toEqual(['open:a']);
  });

  it('a project has a New session row (the dialog; nothing starts) and a Continue last row only when it has history', () => {
    const last = past('L', 'Fix the login');
    const { c, calls } = ctx({ query: 'alpha', lastByProject: { alpha: last, beta: null } });
    const rows = S.projectRows(c);
    // New session first (it only opens a dialog), then Continue last.
    expect(rows.map((r) => r.id)).toEqual(['project-new:/home/dev/projects/alpha', 'project-last:/home/dev/projects/alpha']);
    expect(rows[1].does).toMatch(/Fix the login/);
    expect(rows[1].does).toMatch(/asks first/);
    expect(rows[0].does).toMatch(/Nothing starts until you press Start/);
    rows[0].run(); rows[1].run();
    expect(calls).toEqual(['new:/home/dev/projects/alpha', 'continue:L']);
    expect(S.projectRows({ ...c, query: 'beta' }).map((r) => r.id)).toEqual(['project-new:/home/dev/projects/beta']);
    expect(S.projectRows({ ...c, query: 'alpha', lastByProject: undefined }).map((r) => r.id)).toEqual(['project-new:/home/dev/projects/alpha']);
  });

  it('a window row adds the window to the open worksheet, or says there is none', () => {
    const { c, calls } = ctx({ query: 'files' });
    const [row] = S.windowRows(c);
    expect(row.title).toBe('Files window');
    expect(row.does).toMatch(/Adds a Files window to alpha-1/);
    row.run();
    expect(calls).toEqual(['window:files']);
    const none = S.windowRows({ ...c, sheetLabel: null })[0];
    expect(none.disabledWhy).toMatch(/Open a session first/);
    expect(none.does).toMatch(/Needs a session worksheet/);
  });

  it('windows stay A to Z whatever is typed', () => {
    const kinds = [{ kind: 'changes', label: 'Changes' }, { kind: 'conversation', label: 'Conversation' }, { kind: 'files', label: 'Files' }, { kind: 'code', label: 'Code window' }].sort((a, b) => a.label.localeCompare(b.label)) as never;
    const { c } = ctx({ kinds });
    for (const q of ['', 'c', 'window', 'co']) {
      const titles = S.windowRows({ ...c, query: q }).map((r) => r.title);
      expect(titles, q).toEqual([...titles].sort((a, b) => a.localeCompare(b)));
    }
  });

  it('commands: the four named ones and the pages; Show hidden flips', () => {
    const { c, calls } = ctx();
    const all = S.commandRows({ ...c, query: '' });
    expect(all.length).toBeGreaterThan(0);
    const byTitle = (t: string, cc = c) => S.commandRows({ ...cc, query: t }).find((r) => r.title === t);
    byTitle('New session')!.run(); byTitle('Refresh')!.run(); byTitle('Keyboard cheat sheet')!.run(); byTitle('Show hidden sessions')!.run();
    byTitle('Stop showing hidden sessions', { ...c, showHidden: true })!.run();
    byTitle('Go to Settings')!.run();
    expect(calls).toEqual(['new:', 'refresh', 'sheet', 'hidden:true', 'hidden:false', 'page:settings']);
  });

  it('Help rows open the topic or the glossary word; nothing is destructive anywhere in the list', () => {
    const { c, calls } = ctx({ query: 'x', helpHits: [{ kind: 'topic', id: 'files', title: 'Files', snippet: 's' }, { kind: 'glossary', id: 'tmux', title: 'tmux', snippet: 's' }] });
    S.helpRows(c).forEach((r) => r.run());
    expect(calls).toEqual(['help:files', 'help:glossary#tmux']);
    const every = S.buildRows({ ...ctx().c, query: '' }).map((r) => `${r.title} ${r.does}`).join('\n');
    expect(every).not.toMatch(/\b(delete|remove|erase|stop the|kill|end session|send)\b/i);
  });

  it('feature switches are listed by name only, and only the ones with a switch of their own', () => {
    const { c, calls } = ctx({ query: 'feature' });
    const rows = S.settingRows(c);
    expect(rows.map((r) => r.id)).toContain('setting:feature:do-anything');
    expect(rows.map((r) => r.id)).not.toContain('setting:feature:edu-thing');
    rows.find((r) => r.id === 'setting:feature:do-anything')!.run();
    expect(calls).toEqual(['setting:Features']);
  });

  it('the Education group switch has one row, found by "education" or any Education feature title', () => {
    const features = [
      { id: 'do-anything', title: 'Do Anything box', switchable: true },
      { id: 'autograding', title: 'Autograding', switchable: false, group: 'edu' },
      { id: 'broken-edu', title: 'Broken lesson', switchable: false, group: 'edu', problem: true },
    ];
    for (const query of ['education', 'autogr']) {
      const { c, calls } = ctx({ query, features });
      const rows = S.settingRows(c).filter((r) => r.id === 'setting:feature-group:edu');
      expect(rows.map((r) => r.title), query).toEqual(['Feature: Education']);
      rows[0]!.run();
      expect(calls).toEqual(['setting:Features']);
    }
    // A refused Education feature is not on the Settings page, so its title finds nothing.
    expect(S.settingRows(ctx({ query: 'broken', features }).c)).toEqual([]);
    // No Education feature shown on Settings: no row for a switch that is not there.
    expect(S.settingRows(ctx({ query: 'education', features: features.slice(0, 1) }).c)).toEqual([]);
  });

  it('past conversations wait for three letters', () => {
    const { c } = ctx({ query: 'ab', past: [past('p1', 'x')] });
    expect(S.pastRows(c)).toEqual([]);
  });

  it('a cut-down title has no control characters and stays on one line', () => {
    expect(S.shortTitle('a\u0007b\n\nc')).toBe('a b c');
    expect(S.shortTitle('x'.repeat(200)).length).toBe(80);
  });
});

describe('the Settings jump finds real headings', () => {
  it('every heading a row jumps to is an h3 in the Settings source', () => {
    const dir = resolve(__dirname, '../../panels/Settings');
    const files = ['index.tsx', 'Boxes.tsx', 'ClaudeAccounts.tsx', 'ClaudeSignIn.tsx', 'ConsoleHelper.tsx', 'Features.tsx'];
    const src = files.map((f) => readFileSync(resolve(dir, f), 'utf8')).join('\n');
    for (const r of S.SETTINGS_ROWS) expect(src, r.heading).toContain(`<h3>${r.heading}</h3>`);
  });
});

void vi;
