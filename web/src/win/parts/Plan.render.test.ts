import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, createEvent, cleanup, waitFor, act, within, configure } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { Card, Milestone, PlanChange, PlanState, Requirement } from './plan';
import type { Idea } from './ideas';

// The Plan window: the board, its filters, moves (dragged and without a mouse),
// edits, the Claude buttons, undo, a refused change, what is kept across a reload, and live reload; against a stand-in server.
// The Requirements tab has its own tests (PlanRequirements.render.test.ts): here it is a stand-in that shows what it was given.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/Plan.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';
// Fluent hides the rest of the page from screen readers while a dialog is open; role queries here look past aria-hidden (as FutureIdeas' tests).
configure({ defaultHidden: true });

const calls: Array<{ path: string; body?: unknown }> = [];
let handler: (path: string, opts: { body?: unknown }) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => { calls.push({ path: p, ...opts }); return handler(p, opts); }) };
});
vi.mock('../views', async () => {
  const { createElement: h } = await import('react');
  return { RichText: ({ text }: { text: string }) => h('div', { 'data-testid': 'rich-text' }, text) };
});
const put = vi.hoisted(() => ({ calls: [] as Array<{ session: unknown; text: string }>, where: 'conversation' as 'conversation' | 'other-tab' | 'terminal', fail: '' }));
vi.mock('./messageBox', () => ({
  putInMessageBox: vi.fn(async (session: unknown, text: string) => { if (put.fail) throw new Error(put.fail); put.calls.push({ session, text }); return put.where; }),
}));
const dock = vi.hoisted(() => ({ openPanel: vi.fn(), openTerminal: vi.fn() }));
vi.mock('../../layout/dock', () => dock);
vi.mock('./PlanRequirements', async () => {
  const { createElement: h } = await import('react');
  type Fields = { title: string; details: string; features: string[] };
  type Props = { filter: string; plan: PlanState; draft: { mode: string; fields: Fields } | null; setDraft(d: unknown): void; typed(f: Fields): void; change(c: PlanChange, label?: string): Promise<unknown> };
  // A stand-in that shows what it was given, and has buttons for what the real tab does with the window's form and changes.
  return {
    RequirementsTab: (p: Props) => h('div', { 'data-testid': 'req-tab', 'data-filter': p.filter, 'data-count': String(p.plan.requirements.items.length), 'data-draft': p.draft?.mode ?? '', 'data-draft-title': p.draft?.fields.title ?? '' },
      'Requirements tab',
      h('button', { onClick: () => p.setDraft({ mode: 'add', fields: { title: '', details: '', features: [] } }) }, 'open req form'),
      h('button', { onClick: () => p.typed({ title: 'Half a requirement', details: '', features: ['Login'] }) }, 'type req'),
      h('button', { onClick: () => void p.change({ op: 'req.remove', at: { index: 1, key: 'r-R2' } }, 'Removed R2.') }, 'remove req')),
  };
});

const { ApiError } = await import('../../lib/api');
const { default: Plan } = await import('./Plan');
const { POLL_MS } = await import('./plan');
const { handText } = await import('./planText');
const { sendText } = await import('./ideas');
const { useApp } = await import('../../store/app');

const PROJECT = '/srv/www/test';
const GET = `/api/plan?project=${encodeURIComponent(PROJECT)}`;
const HASH = `${GET}&hashOnly=1`;
const SESSION = { id: 'S1', tmux: 'cw-test-1', name: 'Test builder', project: 'test', cwd: PROJECT, status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;
const none = { loose: null, stray: null, other: [] };
const idea = (title: string, over: Partial<Idea> = {}): Idea => ({ key: `i-${title}`, title, note: 'Added 2026-10-13 by the owner', by: 'the owner', added: '2026-10-13', kept: null, size: null, details: '', ...over });
const card = (title: string, over: Partial<Card> = {}): Card => ({ key: `c-${title}`, title, note: '', by: null, added: null, kept: null, size: null, milestone: null, links: [], details: '', requirements: [], ...over });
const ms = (title: string, due: string | null = null): Milestone => ({ key: `m-${title}`, title, due, note: '', details: '' });
const req = (id: string, title: string, status: Requirement['status'] = null): Requirement => ({ key: `r-${id}`, id, title, status, checked: null, reason: '', features: [], details: '', missing: [] });

const SIGNUP = card('Sign-up form', { note: 'Added 2026-10-30 by the owner · about 2 hours · Milestone: First version', size: 'about 2 hours', milestone: 'First version', details: 'Email and password.', requirements: ['R1', 'R2', 'R3', 'R4'],
  links: [{ kind: 'diagram', target: 'docs/diagrams/signup.mmd' }, { kind: 'file', target: 'web/src/Signup.tsx' }, { kind: 'file', target: 'web/src/gone.tsx' }, { kind: 'session', target: 'cw-test-1' }] });
const LOGIN = card('Login page', { milestone: 'Second' });
const PROFILE = card('Profile page', { milestone: 'First version' });
const LANDING = card('Landing page', { milestone: 'First version' });
const DARK = idea('Dark mode');
const EXPORT = idea('Export to PDF');
const SHORTCUT = idea('Shortcut for Add window', { note: 'Suggested 2026-10-13 by Claude', by: 'Claude' });

const fixture = (over: Partial<PlanState> = {}): PlanState => ({
  project: PROJECT, hash: 'h1', backup: null,
  ideas: { path: '.codeworks/ideas.md', exists: true, hash: 'a', mine: [DARK, EXPORT], suggested: [SHORTCUT], notice: none },
  board: { path: '.codeworks/plan/board.md', exists: true, hash: 'b', milestones: [ms('First version', '2026-11-15'), ms('Second')], planned: [SIGNUP, LOGIN], building: [PROFILE], done: [LANDING], notice: none },
  requirements: {
    path: '.codeworks/plan/requirements.md', exists: true, hash: 'c', notice: none,
    items: [req('R1', 'Sign up', 'met'), req('R2', 'Sign out', 'not met'), req('R3', 'Offline', 'unclear'), req('R4', 'Fast')],
  },
  links: { 'docs/diagrams/signup.mmd': 'ok', 'web/src/Signup.tsx': 'ok', 'web/src/gone.tsx': 'missing' },
  ...over,
});

let disk: PlanState;
let onChange: (c: PlanChange) => PlanState;
let onUndo: () => PlanState;
let onLoad: (b: { file: string; text: string }) => PlanState;
beforeEach(() => {
  calls.length = 0; put.calls.length = 0; put.where = 'conversation'; put.fail = '';
  dock.openPanel.mockClear(); dock.openTerminal.mockClear();
  disk = fixture();
  onChange = () => disk;
  onUndo = () => disk;
  onLoad = () => disk;
  handler = (p, o) => {
    if (p === GET) return structuredClone(disk);
    if (p === HASH) return { hash: disk.hash };
    if (p === '/api/plan/change') return onChange((o.body as { change: PlanChange }).change);
    if (p === '/api/plan/undo') return onUndo();
    if (p === '/api/plan/load') return onLoad(o.body as { file: string; text: string });
    return {};
  };
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ sessions: [SESSION] });
  try { localStorage.clear(); } catch { /* none */ }
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); cleanup(); });

const wrap = (...els: Array<ReturnType<typeof createElement>>) => createElement(FluentProvider, { theme: webLightTheme }, ...els);
const view = (winId = 'w1') => render(wrap(createElement(Plan, { session: SESSION, project: PROJECT, winId })));
const cards = (column?: string) => screen.queryAllByTestId('plan-card').filter((c) => !column || c.dataset.column === column);
const titles = (column: string) => cards(column).map((c) => c.dataset.title);
const cardEl = (title: string) => cards().find((c) => c.dataset.title === title)!;
const column = (c: string) => screen.getAllByTestId('plan-column').find((x) => x.dataset.column === c)!;
const button = (name: string | RegExp, inside: HTMLElement = document.body) => within(inside).getByRole('button', { name }) as HTMLButtonElement;
/**
 * A dialog by its label (every Plan dialog has an aria-label on its surface), not by role and accessible name: in jsdom
 * Fluent's focus helper (tabster) finds nothing focusable (no layout), so a dialog parks the focus on its own surface,
 * and about 300 ms later tabster marks that surface aria-hidden; an aria-hidden element's accessible name is "", so a
 * role-and-name query stops finding a dialog that is open. On a busy box the query came after that and failed (the
 * "Milestones dialog that comes back" flake, 2026-11-01/02). A browser lays the dialog out and focuses a button in it.
 */
const dialog = (name: string) => screen.getByLabelText(name, { selector: '[role="dialog"]' });
const findDialog = (name: string) => screen.findByLabelText(name, { selector: '[role="dialog"]' });
const posts = () => calls.filter((c) => c.body !== undefined && c.path.startsWith('/api/plan/')).map((c) => ({ path: c.path, body: c.body as Record<string, unknown> }));
const changes = () => posts().filter((p) => p.path === '/api/plan/change').map((p) => p.body.change as PlanChange);
const saidNow = () => (screen.getByTestId('plan-message').textContent ?? '').replace(/Dismiss$/, '');
const said = async () => { await screen.findByTestId('plan-message'); return saidNow(); };
const loaded = () => screen.findByTestId('plan-board');
const open = (title: string) => fireEvent.click(within(cardEl(title)).getByRole('button', { name: new RegExp(`^${title}`) }));
const menu = async (title: string, item: string | RegExp) => {
  fireEvent.click(within(cardEl(title)).getByTestId('plan-card-menu'));
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
};
/** A drag the way a browser sends it: a stand-in dataTransfer, and the pointer's height (jsdom's events carry none). */
const dt = () => ({ setData: vi.fn(), getData: vi.fn(), effectAllowed: '', dropEffect: '' });
const dragEvent = (type: 'dragOver' | 'drop', el: Element, data: ReturnType<typeof dt>, y: number) => {
  const ev = createEvent[type](el, { dataTransfer: data });
  Object.defineProperty(ev, 'clientY', { value: y });
  fireEvent(el, ev);
};
const dragTo = (title: string, col: string, y = 0) => {
  const data = dt();
  fireEvent.dragStart(cardEl(title), { dataTransfer: data });
  dragEvent('dragOver', column(col), data, y);
  dragEvent('drop', column(col), data, y);
};

describe.skipIf(!reactDevBuild)('the Plan window: the board', () => {
  it('four columns with counts: ideas (his, then Claude\'s suggestions), then Planned, Building and Done', async () => {
    view();
    await loaded();
    expect(titles('idea')).toEqual(['Dark mode', 'Export to PDF', 'Shortcut for Add window']);
    expect(titles('planned')).toEqual(['Sign-up form', 'Login page']);
    expect(titles('building')).toEqual(['Profile page']);
    expect(titles('done')).toEqual(['Landing page']);
    expect(screen.getAllByTestId('plan-column').map((c) => within(c).getByTestId('plan-count').textContent)).toEqual(['3', '2', '1', '1']);
    expect(screen.getAllByTestId('plan-column').map((c) => c.dataset.column)).toEqual(['idea', 'planned', 'building', 'done']);
    expect(screen.getByTestId('plan-path').textContent).toBe('Saved in .codeworks/plan/board.md and .codeworks/plan/requirements.md; ideas in .codeworks/ideas.md');
  });

  it('a card shows its note, milestone, links (a missing one struck through) and requirements coloured by status', async () => {
    view();
    await loaded();
    const c = cardEl('Sign-up form');
    expect(within(c).getByTestId('plan-note').textContent).toContain('about 2 hours');
    expect(within(c).getByTestId('plan-ms-chip').textContent).toBe('First version');
    const links = within(c).getAllByTestId('plan-link-chip');
    expect(links.map((l) => l.textContent)).toEqual(['Diagram: signup.mmd', 'File: Signup.tsx', 'File: gone.tsx (not found)', 'Session: Test builder']);
    expect(links.map((l) => l.dataset.missing)).toEqual([undefined, undefined, '1', undefined]);
    expect(within(c).getAllByTestId('plan-req-chip').map((r) => [r.textContent, r.dataset.status])).toEqual([['R1 ✓', 'met'], ['R2 ✗', 'not met'], ['R3 ?', 'unclear'], ['R4 ○', 'unchecked']]);
  });

  it('the milestone strip: progress ("1 of 3 done"), due date, and a click filters to the milestone and back', async () => {
    view();
    await loaded();
    const strip = screen.getAllByTestId('plan-milestone');
    expect(strip.map((m) => m.dataset.title)).toEqual(['First version', 'Second']);
    expect(within(strip[0]).getByTestId('plan-ms-progress').textContent).toBe('1 of 3 done · due 2026-11-15');
    expect(within(strip[1]).getByTestId('plan-ms-progress').textContent).toBe('0 of 1 done');
    fireEvent.click(strip[0]);
    await waitFor(() => expect(titles('planned')).toEqual(['Sign-up form']));
    expect(titles('building')).toEqual(['Profile page']);
    expect(titles('idea')).toEqual(['Dark mode', 'Export to PDF', 'Shortcut for Add window']); // ideas have no milestone: they stay
    expect(within(column('planned')).getByTestId('plan-count').textContent).toBe('1 of 2');
    expect((screen.getByRole('combobox', { name: 'Milestone filter' }) as HTMLSelectElement).value).toBe('m:First version');
    fireEvent.click(screen.getAllByTestId('plan-milestone')[0]);
    await waitFor(() => expect(titles('planned')).toEqual(['Sign-up form', 'Login page']));
  });

  it('filters: milestone picker (All, each, No milestone), a search over titles and details, Claude\'s suggestions on and off', async () => {
    view();
    await loaded();
    const pick = screen.getByRole('combobox', { name: 'Milestone filter' });
    expect([...(pick as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(['All milestones', 'First version', 'Second', 'No milestone']);
    fireEvent.change(pick, { target: { value: 'm:Second' } });
    await waitFor(() => expect(titles('planned')).toEqual(['Login page']));
    expect(titles('building')).toEqual([]);
    expect(within(column('building')).getByTestId('plan-placeholder').textContent).toBe('Nothing here matches the filters.');
    fireEvent.change(pick, { target: { value: 'none' } });
    await waitFor(() => expect(titles('planned')).toEqual([]));
    fireEvent.change(pick, { target: { value: 'all' } });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: 'PASSWORD' } }); // in Sign-up form's details
    await waitFor(() => expect(titles('planned')).toEqual(['Sign-up form']));
    expect(titles('idea')).toEqual([]);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: '' } });
    await waitFor(() => expect(titles('idea')).toHaveLength(3));
    fireEvent.click(screen.getByRole('checkbox', { name: "Claude's suggestions" }));
    await waitFor(() => expect(titles('idea')).toEqual(['Dark mode', 'Export to PDF']));
    expect(screen.queryByTestId('plan-suggestions')).toBeNull();
  });

  describe('the Idea column\'s category filter and sort', () => {
    const BIG = idea('Safety · 4. Hard fuel stop', { size: 'about 20 hours' });
    const MID = idea('Education · 9. Class setup', { size: 'about 6-10 hours (Claude)' });
    const TINY = idea('Safety · 5. Key check', { size: 'about 1 hour' });
    const PLAIN = idea('Plain idea', { size: 'small' });
    const SUGGEST = idea('Safety · 6. A suggestion', { size: 'a day', note: 'Suggested 2026-10-13 by Claude', by: 'Claude' });
    const inColumn = (testid: string) => within(column('idea')).getByTestId(testid) as HTMLSelectElement;
    const pick = (testid: string, value: string) => fireEvent.change(inColumn(testid), { target: { value } });
    beforeEach(() => {
      const f = fixture();
      disk = { ...f, ideas: { ...f.ideas, mine: [BIG, MID, TINY, PLAIN], suggested: [SUGGEST] } };
    });

    it('filters and sorts the Idea column alone, with counts, and sends nothing', async () => {
      view();
      await loaded();
      expect([...inColumn('ideas-category').options].map((o) => o.textContent)).toEqual(['All categories (5)', 'Safety (3)', 'Education (1)', 'No category (1)']);
      const others = [titles('planned'), titles('building'), titles('done')];
      pick('ideas-category', 'c:Safety');
      expect(titles('idea')).toEqual([BIG.title, TINY.title, SUGGEST.title]);
      expect(within(column('idea')).getByTestId('plan-count').textContent).toBe('3 of 5');
      pick('ideas-sort', 'work');
      expect(titles('idea')).toEqual([TINY.title, BIG.title, SUGGEST.title]);
      pick('ideas-category', 'all');
      expect(titles('idea')).toEqual([TINY.title, MID.title, BIG.title, PLAIN.title, SUGGEST.title]);
      expect([titles('planned'), titles('building'), titles('done')]).toEqual(others);
      expect(posts()).toEqual([]);
    });

    it('counts follow the Claude\'s suggestions box', async () => {
      view();
      await loaded();
      fireEvent.click(screen.getByRole('checkbox', { name: "Claude's suggestions" }));
      expect([...inColumn('ideas-category').options].map((o) => o.textContent)).toEqual(['All categories (4)', 'Safety (2)', 'Education (1)', 'No category (1)']);
    });

    it('the other filters still work with it, and milestones still never hide ideas', async () => {
      view();
      await loaded();
      pick('ideas-category', 'c:Safety');
      fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: 'fuel' } });
      expect(titles('idea')).toEqual([BIG.title]);
      fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: '' } });
      fireEvent.change(screen.getByRole('combobox', { name: 'Milestone filter' }), { target: { value: 'none' } });
      expect(titles('idea')).toEqual([BIG.title, TINY.title, SUGGEST.title]);
    });

    it('in the plain view Move up and Move down work as before', async () => {
      view();
      await loaded();
      expect(screen.queryByTestId('plan-moves-off')).toBeNull();
      fireEvent.click(within(cardEl(TINY.title)).getByTestId('plan-card-menu'));
      expect((await screen.findByRole('menuitem', { name: 'Move up' })).getAttribute('aria-disabled')).toBeNull();
    });

    it.each([['a category', 'ideas-category', 'c:Safety'], ['a sort', 'ideas-sort', 'work']])('with %s they are off and the column says why', async (_what, testid, value) => {
      view();
      await loaded();
      pick(testid, value);
      expect(screen.getByTestId('plan-moves-off').textContent).toContain('dragging within this column are off');
      fireEvent.click(within(cardEl(TINY.title)).getByTestId('plan-card-menu'));
      expect((await screen.findByRole('menuitem', { name: 'Move up' })).getAttribute('aria-disabled')).toBe('true');
      expect(screen.getByRole('menuitem', { name: 'Move down' }).getAttribute('aria-disabled')).toBe('true');
      expect(changes()).toEqual([]);
    });

    it('Alt and the arrow keys do not reorder a filtered or sorted Idea column, but Alt and Right still plans the idea', async () => {
      view();
      await loaded();
      pick('ideas-sort', 'work');
      const main = () => cardEl(TINY.title).querySelector('[data-main]')!;
      fireEvent.keyDown(main(), { key: 'ArrowUp', altKey: true });
      fireEvent.keyDown(main(), { key: 'ArrowDown', altKey: true });
      expect(changes()).toEqual([]);
      fireEvent.keyDown(main(), { key: 'ArrowRight', altKey: true });
      await waitFor(() => expect(changes()).toHaveLength(1));
      expect(changes()[0]).toMatchObject({ op: 'card.move', at: { column: 'idea', group: 'mine', index: 2, key: TINY.key }, to: 'planned' });
    });

    it('dragging within a sorted Idea column does nothing; a card from the board lands at the end of the list; an idea dragged out is aimed at its real place', async () => {
      view();
      await loaded();
      pick('ideas-sort', 'work');
      dragTo(TINY.title, 'idea', 0);
      expect(changes()).toEqual([]);
      dragTo('Login page', 'idea', 0);
      await waitFor(() => expect(changes()).toHaveLength(1));
      expect(changes()[0]).toMatchObject({ op: 'card.move', to: 'idea', index: 4 });
      dragTo(TINY.title, 'planned', 0);
      await waitFor(() => expect(changes()).toHaveLength(2));
      expect(changes()[1]).toMatchObject({ op: 'card.move', at: { column: 'idea', group: 'mine', index: 2, key: TINY.key }, to: 'planned' });
    });

    it('a title that came from the file as only a category and a number can still be saved', async () => {
      const f = fixture();
      disk = { ...f, ideas: { ...f.ideas, mine: [idea('Safety · 4.')], suggested: [] } };
      view();
      await loaded();
      await menu('Safety · 4.', 'Edit');
      expect(button('Save', dialog('Edit feature')).disabled).toBe(false);
    });

    it('a search counts as a filter here too: no moves or dragging within the column, and the note says why', async () => {
      view();
      await loaded();
      fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: 'Safety' } });
      expect(screen.getByTestId('plan-moves-off').textContent).toContain('nothing in the search box');
      fireEvent.keyDown(cardEl(TINY.title).querySelector('[data-main]')!, { key: 'ArrowUp', altKey: true });
      dragTo(TINY.title, 'idea', 0);
      expect(changes()).toEqual([]);
    });

    it('an idea edited out of the category showing, or a card dragged into a column that hides it, says so', async () => {
      view();
      await loaded();
      pick('ideas-category', 'c:Education');
      await menu(MID.title, 'Edit');
      const d = dialog('Edit feature');
      fireEvent.change(within(d).getByTestId('idea-category'), { target: { value: 'c:Safety' } });
      fireEvent.click(button('Save', d));
      expect(await said()).toContain("It isn't shown because of the category filter");
      dragTo('Login page', 'idea', 0);
      await waitFor(() => expect(saidNow()).toContain("It isn't shown here because of the category filter or the search."));
    });

    it('a form opened under a filter with no words typed isn\'t unfinished text, and Start in takes the empty category off', async () => {
      const kept = { mode: 'add', column: 'idea', fields: { title: 'Education · 10. ', details: '', size: '', milestone: '', links: [] }, base: { title: 'Education · 10. ', details: '', size: '', milestone: '', links: [] } };
      localStorage.setItem(`cw-plan:w1:${PROJECT}`, JSON.stringify({ tab: 'board', filter: { milestone: 'all', q: '', suggestions: true, category: 'c:Education', sort: 'mine' }, draft: kept, req: null, ms: null }));
      view();
      await loaded();
      fireEvent.click(button('Add a feature to Idea', column('idea')));
      expect(screen.queryByTestId('plan-ask')).toBeNull();
      const d = dialog('Add feature');
      fireEvent.change(within(d).getByRole('combobox', { name: 'Column' }), { target: { value: 'planned' } });
      expect((within(d).getByRole('textbox', { name: 'Feature title' }) as HTMLInputElement).value).toBe('');
    });

    it('is kept with the window\'s other filters; a filter saved before this came is still read', async () => {
      localStorage.setItem(`cw-plan:w1:${PROJECT}`, JSON.stringify({ tab: 'board', filter: { milestone: 'all', q: '', suggestions: false }, draft: null, req: null, ms: null }));
      const { unmount } = view();
      await loaded();
      expect(titles('idea')).toEqual([BIG.title, MID.title, TINY.title, PLAIN.title]);
      pick('ideas-category', 'c:Safety');
      pick('ideas-sort', 'work');
      unmount();
      view();
      await loaded();
      expect(titles('idea')).toEqual([TINY.title, BIG.title]);
      expect(inColumn('ideas-category').value).toBe('c:Safety');
      expect(inColumn('ideas-sort').value).toBe('work');
    });

    it('Add in the Idea column under a filter starts in that category; one the filter hides says so; other columns are not touched', async () => {
      view();
      await loaded();
      pick('ideas-category', 'c:Education');
      fireEvent.click(button('Add a feature to Idea', column('idea')));
      const d = dialog('Add feature');
      const title = within(d).getByRole('textbox', { name: 'Feature title' }) as HTMLInputElement;
      expect(title.value).toBe('Education · 10. ');
      expect(button('Add', d).disabled).toBe(true);
      fireEvent.change(within(d).getByTestId('idea-category'), { target: { value: '' } });
      fireEvent.change(title, { target: { value: 'A plain one' } });
      fireEvent.click(button('Add', d));
      await waitFor(() => expect(changes()).toHaveLength(1));
      expect(await said()).toContain('It isn\'t shown because of the category filter');
      fireEvent.click(button('Add feature'));
      expect((within(dialog('Add feature')).getByRole('textbox', { name: 'Feature title' }) as HTMLInputElement).value).toBe('');
      expect(within(dialog('Add feature')).queryByTestId('idea-category')).toBeNull();
    });
  });

  it('the search also goes to the Requirements tab, which is given the plan', async () => {
    view();
    await loaded();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: 'offline' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Requirements' }));
    const tab = await screen.findByTestId('req-tab');
    expect(tab.dataset.filter).toBe('offline');
    expect(tab.dataset.count).toBe('4');
    expect(tab.dataset.draft).toBe('');
    expect(screen.queryByTestId('plan-board')).toBeNull();
  });

  it('nothing yet: a plain-words "What is this?" panel with Add a feature, Add a requirement and Load a plan file; Add a feature opens the form', async () => {
    disk = fixture({
      ideas: { path: 'i', exists: false, hash: null, mine: [], suggested: [], notice: none },
      board: { path: 'b', exists: false, hash: null, milestones: [], planned: [], building: [], done: [], notice: none },
      requirements: { path: 'r', exists: false, hash: null, items: [], notice: none }, links: {},
    });
    view();
    const about = await screen.findByTestId('plan-about');
    expect(about.textContent).toContain('What is this?');
    expect(about.textContent).toContain('Ideas become planned features, planned features get built, and built features end up Done.');
    expect(about.textContent).toContain('Requirements are what the finished project has to do. Claude checks its work against them');
    expect(screen.queryByTestId('plan-board')).toBeNull();
    expect(within(about).getByRole('button', { name: 'Load a plan file you were given' })).toBeTruthy();
    fireEvent.click(within(about).getByRole('button', { name: 'Add a requirement' }));
    expect((await screen.findByTestId('req-tab')).dataset.draft).toBe('add'); // the Add requirement form opens, not only the tab
    fireEvent.click(screen.getByRole('tab', { name: 'Board' }));
    fireEvent.click(within(await screen.findByTestId('plan-about')).getByRole('button', { name: 'Add a feature' }));
    expect(dialog('Add feature')).toBeTruthy();
  });

  it('with ideas but no board yet the columns show (the ideas are already there); the menu can bring the panel back', async () => {
    disk = fixture({ board: { path: 'b', exists: false, hash: null, milestones: [], planned: [], building: [], done: [], notice: none }, requirements: { path: 'r', exists: false, hash: null, items: [], notice: none } });
    view();
    await loaded();
    expect(titles('idea')).toHaveLength(3);
    expect(screen.queryByTestId('plan-about')).toBeNull();
    fireEvent.click(screen.getByTestId('plan-more'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'What is this?' }));
    expect(await screen.findByTestId('plan-about')).toBeTruthy();
    expect(screen.getByTestId('plan-board')).toBeTruthy();
  });

  it('says what it cannot show: loose text, a block never closed, sections it does not show, and an ideas list it could not read', async () => {
    disk = fixture({
      ideas: { ...fixture().ideas, mine: [], suggested: [], error: 'It is a link, not a file.', notice: { loose: null, stray: null, other: ['Notes'] } },
      board: { ...fixture().board, notice: { loose: { lines: 1, where: 'under Planned', first: '- a bullet' }, stray: { line: 9, kind: 'comment', text: '<!--', count: 1, where: null }, other: [] } },
    });
    view();
    await loaded();
    const n = screen.getAllByTestId('plan-notice').map((x) => x.textContent);
    expect(n).toHaveLength(4);
    expect(n[0]).toBe("The Future ideas list couldn't be read (It is a link, not a file.), so the Idea column is empty here. The rest of the board works.");
    expect(n[1]).toBe("The Future ideas list also has a section this window doesn't show (Notes); it stays as written.");
    expect(n[2]).toContain('A line in the board isn\'t an item, so it doesn\'t show here');
    expect(n[2]).toContain('"- a bullet"');
    expect(n[3]).toContain('The board has a comment opened at line 9 and never closed');
  });

  it('an ideas list that has a problem but still shows its ideas does not say the column is empty; a board or requirements file the window cannot change says so on its own tab', async () => {
    disk = fixture({
      ideas: { ...fixture().ideas, error: 'It is not UTF-8.' },
      board: { ...fixture().board, error: 'It is over 4 MB.' },
      requirements: { ...fixture().requirements, error: 'It is a link, not a file.' },
    });
    view();
    await loaded();
    expect(screen.getAllByTestId('plan-notice').map((x) => x.textContent)).toEqual([
      "The Future ideas list has a problem (It is not UTF-8.): its ideas are shown, but this window can't change them. The rest of the board works.",
      "The board file (.codeworks/plan/board.md) can't be changed from this window: It is over 4 MB.",
    ]);
    fireEvent.click(screen.getByRole('tab', { name: 'Requirements' }));
    await screen.findByTestId('req-tab');
    expect(screen.getAllByTestId('plan-notice').map((x) => x.textContent)).toEqual(["The requirements file (.codeworks/plan/requirements.md) can't be changed from this window: It is a link, not a file."]);
    expect(screen.getAllByTestId('plan-path')).toHaveLength(1); // one footer for both tabs
  });

  it('an Idea column that could not be read says why instead of "Add one"', async () => {
    disk = fixture({ ideas: { ...fixture().ideas, mine: [], suggested: [], error: 'It is a link, not a file.' } });
    view();
    await loaded();
    expect(within(column('idea')).getByTestId('plan-placeholder').textContent).toBe("The Future ideas list couldn't be read (It is a link, not a file.), so there is nothing to show here.");
  });

  it('a first read that fails says so, can be tried again, and is retried by the poll', async () => {
    let fail = true;
    const real = handler;
    handler = (p, o) => { if (p === GET && fail) throw new Error('Failed to fetch'); return real(p, o); };
    view();
    expect((await screen.findByText(/Couldn't read the plan: Failed to fetch\. It is tried again every few seconds\./)).textContent).toBeTruthy();
    fail = false;
    fireEvent.click(button('Try again'));
    await loaded();
  });
});

describe.skipIf(!reactDevBuild)('the Plan window: moving cards', () => {
  it('dragging a card to another column sends card.move with the place it lands at, and a line shows where', async () => {
    onChange = () => disk;
    view();
    await loaded();
    const data = dt();
    fireEvent.dragStart(cardEl('Login page'), { dataTransfer: data });
    expect(data.setData).toHaveBeenCalledWith('text/plain', 'Login page');
    dragEvent('dragOver', column('building'), data, 0);
    expect(within(column('building')).getAllByTestId('plan-drop-line')).toHaveLength(1);
    dragEvent('drop', column('building'), data, 0);
    await waitFor(() => expect(changes()).toHaveLength(1));
    expect(changes()[0]).toEqual({ op: 'card.move', at: { column: 'planned', index: 1, key: 'c-Login page' }, to: 'building', index: 1 });
    expect(screen.queryByTestId('plan-drop-line')).toBeNull();
    expect((await said())).toBe('Moved "Login page" to Building.');
  });

  it('dropping above a card puts it first; dropping in the same place sends nothing; within a column the index is after the card is taken out', async () => {
    view();
    await loaded();
    dragTo('Login page', 'building', -1); // above the first card (every card's middle is at 0 under jsdom)
    await waitFor(() => expect(changes()).toHaveLength(1));
    expect(changes()[0]).toMatchObject({ to: 'building', index: 0 });
    dragTo('Login page', 'planned', 5); // below both: it is already last
    await new Promise((r) => setTimeout(r, 20));
    expect(changes()).toHaveLength(1);
    dragTo('Sign-up form', 'planned', 5); // first to the end: index 1 after it is taken out
    await waitFor(() => expect(changes()).toHaveLength(2));
    expect(changes()[1]).toEqual({ op: 'card.move', at: { column: 'planned', index: 0, key: 'c-Sign-up form' }, to: 'planned', index: 1 });
  });

  it('an idea dragged to Planned is aimed at his list; a card dragged to Idea goes to the end of his list; suggestions are not draggable', async () => {
    view();
    await loaded();
    dragTo('Export to PDF', 'planned', -1);
    await waitFor(() => expect(changes()).toHaveLength(1));
    expect(changes()[0]).toEqual({ op: 'card.move', at: { column: 'idea', group: 'mine', index: 1, key: 'i-Export to PDF' }, to: 'planned', index: 0 });
    dragTo('Profile page', 'idea', 99);
    await waitFor(() => expect(changes()).toHaveLength(2));
    expect(changes()[1]).toEqual({ op: 'card.move', at: { column: 'building', index: 0, key: 'c-Profile page' }, to: 'idea', index: 2 });
    expect(cardEl('Shortcut for Add window').getAttribute('draggable')).toBe('false');
    expect(cardEl('Profile page').getAttribute('draggable')).toBe('true');
  });

  it('the card menu moves it without a mouse: Move to each column, Move up, Move down (greyed at the ends)', async () => {
    view();
    await loaded();
    await menu('Login page', 'Move to Done');
    await waitFor(() => expect(changes()).toHaveLength(1));
    expect(changes()[0]).toEqual({ op: 'card.move', at: { column: 'planned', index: 1, key: 'c-Login page' }, to: 'done', index: 1 });
    await menu('Login page', 'Move up');
    await waitFor(() => expect(changes()).toHaveLength(2));
    expect(changes()[1]).toEqual({ op: 'card.move', at: { column: 'planned', index: 1, key: 'c-Login page' }, to: 'planned', index: 0 });
    await menu('Sign-up form', 'Move down');
    await waitFor(() => expect(changes()).toHaveLength(3));
    expect(changes()[2]).toEqual({ op: 'card.move', at: { column: 'planned', index: 0, key: 'c-Sign-up form' }, to: 'planned', index: 1 });
    fireEvent.click(within(cardEl('Sign-up form')).getByTestId('plan-card-menu'));
    expect((await screen.findByRole('menuitem', { name: 'Move up' })).getAttribute('aria-disabled')).toBe('true');
    expect(screen.queryByRole('menuitem', { name: 'Move to Planned' })).toBeNull(); // it is there already
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
  });

  it('a card\'s menu for an idea can move it into the board; Alt and the arrow keys move a focused card', async () => {
    view();
    await loaded();
    await menu('Dark mode', 'Move to Building');
    await waitFor(() => expect(changes()).toHaveLength(1));
    expect(changes()[0]).toEqual({ op: 'card.move', at: { column: 'idea', group: 'mine', index: 0, key: 'i-Dark mode' }, to: 'building', index: 1 });
    const main = within(cardEl('Login page')).getByRole('button', { name: /^Login page/ });
    fireEvent.keyDown(main, { key: 'ArrowUp', altKey: true });
    await waitFor(() => expect(changes()).toHaveLength(2));
    expect(changes()[1]).toMatchObject({ at: { column: 'planned', index: 1 }, to: 'planned', index: 0 });
    fireEvent.keyDown(main, { key: 'ArrowRight', altKey: true });
    await waitFor(() => expect(changes()).toHaveLength(3));
    expect(changes()[2]).toMatchObject({ to: 'building', index: 1 });
    fireEvent.keyDown(main, { key: 'ArrowDown' }); // without Alt: nothing
    expect(changes()).toHaveLength(3);
  });

  it('Keep and Drop on Claude\'s suggestion; a dropped one can be undone', async () => {
    view();
    await loaded();
    const s = cardEl('Shortcut for Add window');
    expect(within(s).queryByTestId('plan-suggested')).toBeNull(); // its note line already says it
    expect(within(s).getByTestId('plan-note').textContent).toBe('Suggested 2026-10-13 by Claude');
    expect(within(s).getByRole('button', { name: 'Keep' }).closest('[role="button"]')).toBeNull(); // not inside the card's own button
    fireEvent.click(within(s).getByRole('button', { name: 'Keep' }));
    await waitFor(() => expect(changes()).toHaveLength(1));
    expect(changes()[0]).toEqual({ op: 'idea.keep', at: { column: 'idea', group: 'suggested', index: 0, key: 'i-Shortcut for Add window' } });
    expect((await said())).toBe('"Shortcut for Add window" is now last in your ideas.');
    onChange = () => { disk = fixture({ hash: 'h2', undo: { file: 'ideas', version: 'v1', hash: 'a2' }, ideas: { ...fixture().ideas, suggested: [] } }); return disk; };
    fireEvent.click(within(cardEl('Shortcut for Add window')).getByRole('button', { name: 'Drop' }));
    fireEvent.click(button('Drop', dialog('Drop suggestion')));
    const note = await screen.findByTestId('plan-undo');
    expect(note.textContent).toContain('Dropped Claude\'s suggestion "Shortcut for Add window".');
    expect(changes()[1]).toMatchObject({ op: 'idea.drop' });
    onUndo = () => { disk = fixture({ hash: 'h3' }); return disk; };
    fireEvent.click(button('Undo', note));
    await waitFor(() => expect(posts().some((p) => p.path === '/api/plan/undo')).toBe(true));
    expect(posts().find((p) => p.path === '/api/plan/undo')!.body).toEqual({ project: PROJECT, file: 'ideas', version: 'v1', hash: 'a2' });
    expect((await said())).toBe('Undone: the plan is as it was before.');
    await waitFor(() => expect(screen.queryByTestId('plan-undo')).toBeNull());
  });
});

describe.skipIf(!reactDevBuild)('the Plan window: edit, add, remove', () => {
  it('a card opens on a click to its details and links; a link opens its file or diagram, a missing one cannot be opened, a session opens its worksheet', async () => {
    view();
    await loaded();
    open('Sign-up form');
    const d = await screen.findByTestId('plan-details');
    expect(within(d).getByTestId('rich-text').textContent).toBe('Email and password.');
    const links = within(d).getAllByTestId('plan-link');
    expect(links).toHaveLength(4);
    fireEvent.click(within(links[0]).getByRole('button'));
    expect(dock.openPanel).toHaveBeenCalledWith('flowchart', { project: PROJECT, path: 'docs/diagrams/signup.mmd' });
    fireEvent.click(within(links[1]).getByRole('button'));
    expect(dock.openPanel).toHaveBeenLastCalledWith('files', { cwd: PROJECT, path: `${PROJECT}/web/src/Signup.tsx` });
    expect((within(links[2]).getByRole('button') as HTMLButtonElement).disabled).toBe(true);
    expect(links[2].textContent).toContain('not found');
    fireEvent.click(within(links[3]).getByRole('button'));
    expect(dock.openTerminal).toHaveBeenCalledWith('cw-test-1');
    expect(within(d).getAllByTestId('plan-req-chip')).toHaveLength(4);
  });

  it('Edit: title, size, details, milestone and links go to the server as card.edit aimed at that card', async () => {
    view();
    await loaded();
    open('Login page');
    fireEvent.click(button('Edit', await findDialog('Card: Login page')));
    const d = dialog('Edit feature');
    fireEvent.change(within(d).getByRole('textbox', { name: 'Feature title' }), { target: { value: '  Login screen ' } });
    fireEvent.change(within(d).getByRole('textbox', { name: 'Feature details' }), { target: { value: 'Email + password.' } });
    fireEvent.change(within(d).getByRole('textbox', { name: 'Feature size' }), { target: { value: ' a day ' } });
    fireEvent.change(within(d).getByRole('combobox', { name: 'Milestone' }), { target: { value: 'First version' } });
    fireEvent.click(button('Add link', d));
    fireEvent.change(within(d).getByRole('combobox', { name: 'Link 1 kind' }), { target: { value: 'diagram' } });
    fireEvent.change(within(d).getByRole('textbox', { name: 'Link 1 path' }), { target: { value: ' docs/login.mmd ' } });
    fireEvent.click(button('Add link', d));
    fireEvent.click(button('Save', d)); // the empty second link is dropped
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(changes()).toEqual([{
      op: 'card.edit', at: { column: 'planned', index: 1, key: 'c-Login page' },
      fields: { title: 'Login screen', details: 'Email + password.', size: 'a day', milestone: 'First version', links: [{ kind: 'diagram', target: 'docs/login.mmd' }] },
    }]);
  });

  it('an idea is edited with title, details and size only, and says how to give it a milestone and links', async () => {
    view();
    await loaded();
    await menu('Dark mode', 'Edit');
    const d = dialog('Edit feature');
    expect(within(d).queryByRole('combobox', { name: 'Milestone' })).toBeNull();
    expect(within(d).getByTestId('plan-idea-hint').textContent).toContain('Plan it to give it a milestone and links');
    fireEvent.change(within(d).getByRole('textbox', { name: 'Feature size' }), { target: { value: 'an hour' } });
    fireEvent.click(button('Save', d));
    await waitFor(() => expect(changes()).toHaveLength(1));
    expect(changes()[0]).toEqual({ op: 'card.edit', at: { column: 'idea', group: 'mine', index: 0, key: 'i-Dark mode' }, fields: { title: 'Dark mode', details: '', size: 'an hour' } });
  });

  it('Add feature: starts in Planned (or the column you pick), no title no Add, a refusal stays in the dialog with the text kept', async () => {
    onChange = (c) => { if (c.op === 'card.add' && c.fields.title === 'Refused') throw new ApiError(400, 'The title can be at most 200 characters.'); return disk; };
    view();
    await loaded();
    fireEvent.click(button('Add feature'));
    const d = dialog('Add feature');
    expect(button('Add', d).disabled).toBe(true);
    expect((within(d).getByRole('combobox', { name: 'Column' }) as HTMLSelectElement).value).toBe('planned');
    fireEvent.change(within(d).getByRole('textbox', { name: 'Feature title' }), { target: { value: 'Refused' } });
    fireEvent.click(button('Add', d));
    expect((await within(d).findByTestId('plan-card-error')).textContent).toBe('The title can be at most 200 characters.');
    fireEvent.change(within(d).getByRole('textbox', { name: 'Feature title' }), { target: { value: 'Search box' } });
    fireEvent.change(within(d).getByRole('combobox', { name: 'Column' }), { target: { value: 'idea' } });
    fireEvent.click(button('Add', d));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(changes().at(-1)).toEqual({ op: 'card.add', column: 'idea', fields: { title: 'Search box', details: '', size: '' } });
    // A column's own + button starts the form in that column.
    fireEvent.click(button('Add a feature to Building', column('building')));
    expect((within(dialog('Add feature')).getByRole('combobox', { name: 'Column' }) as HTMLSelectElement).value).toBe('building');
  });

  it('Remove asks first, then offers Undo in a note of its own, which puts the version back', async () => {
    onChange = () => { disk = fixture({ hash: 'h2', undo: { file: 'board', version: 'v7', hash: 'b2' }, note: 'Two requirements pointed at it.', board: { ...fixture().board, planned: [SIGNUP] } }); return disk; };
    view();
    await loaded();
    await menu('Login page', 'Remove');
    fireEvent.click(button('Remove', dialog('Remove card')));
    const note = await screen.findByTestId('plan-undo');
    expect(note.textContent).toContain('Removed "Login page". Two requirements pointed at it.');
    expect(changes()).toEqual([{ op: 'card.remove', at: { column: 'planned', index: 1, key: 'c-Login page' } }]);
    expect(titles('planned')).toEqual(['Sign-up form']);
    onUndo = () => { disk = fixture({ hash: 'h3' }); return disk; };
    fireEvent.click(button('Undo', note));
    await waitFor(() => expect(titles('planned')).toEqual(['Sign-up form', 'Login page']));
    expect(posts().find((p) => p.path === '/api/plan/undo')!.body).toEqual({ project: PROJECT, file: 'board', version: 'v7', hash: 'b2' });
  });

  it('Undo goes away when the plan changed since (the server would refuse it)', async () => {
    onChange = () => { disk = fixture({ hash: 'h2', undo: { file: 'board', version: 'v7', hash: 'b2' } }); return disk; };
    view();
    await loaded();
    await menu('Login page', 'Remove');
    fireEvent.click(button('Remove', dialog('Remove card')));
    await screen.findByTestId('plan-undo');
    onChange = () => { disk = fixture({ hash: 'h9' }); return disk; };
    await menu('Profile page', 'Move to Done');
    await waitFor(() => expect(screen.queryByTestId('plan-undo')).toBeNull());
  });

  it('a change refused because the card changed on disk (409) shows the server\'s words and the board as it is now', async () => {
    onChange = () => {
      disk = fixture({ hash: 'h5', board: { ...fixture().board, planned: [LOGIN, SIGNUP, card('Added by Claude')] } });
      throw new ApiError(409, 'That card moved or changed on disk.');
    };
    view();
    await loaded();
    await menu('Login page', 'Move to Done');
    expect(await said()).toBe('That card moved or changed on disk. This is the plan as it is now: try again if you still want to.');
    await waitFor(() => expect(titles('planned')).toEqual(['Login page', 'Sign-up form', 'Added by Claude']));
    expect(screen.queryByTestId('plan-undo')).toBeNull();
  });

  it('a refusal from the server (400) says its words; another failure says it did not work', async () => {
    onChange = () => { throw new ApiError(400, 'That would hide other cards behind a block opened at line 12.'); };
    view();
    await loaded();
    await menu('Login page', 'Move to Done');
    expect((await said())).toBe('That would hide other cards behind a block opened at line 12.');
    onChange = () => { throw new Error('Failed to fetch'); };
    await menu('Login page', 'Move to Done');
    await waitFor(() => expect(saidNow()).toBe("That didn't work: Failed to fetch"));
  });

  it('an edit that clashes keeps the typed text, aims at the card where it is now, and Load theirs shows what is on disk', async () => {
    let n = 0;
    onChange = () => {
      if (n++ === 0) { disk = fixture({ hash: 'h6', board: { ...fixture().board, planned: [card('Login page', { details: 'Claude changed this', milestone: 'Second' }), SIGNUP] } }); throw new ApiError(409, 'stale'); }
      return disk;
    };
    view();
    await loaded();
    open('Login page');
    fireEvent.click(button('Edit', await findDialog('Card: Login page')));
    const d = dialog('Edit feature');
    fireEvent.change(within(d).getByRole('textbox', { name: 'Feature details' }), { target: { value: 'My details' } });
    fireEvent.click(button('Save', d));
    const clash = await within(d).findByTestId('plan-card-clash');
    expect(clash.textContent).toContain('This card changed or moved on disk while you were editing it');
    expect((within(d).getByRole('textbox', { name: 'Feature details' }) as HTMLTextAreaElement).value).toBe('My details');
    fireEvent.click(button('Load theirs', clash));
    expect((within(d).getByRole('textbox', { name: 'Feature details' }) as HTMLTextAreaElement).value).toBe('Claude changed this');
    fireEvent.click(button('Save', d));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(changes()[1]).toMatchObject({ op: 'card.edit', at: { column: 'planned', index: 0, key: 'c-Login page' } }); // the keys are the same: it moved up
  });

  it('an edited card that is gone offers its text as a new feature', async () => {
    onChange = () => { disk = fixture({ hash: 'h7', board: { ...fixture().board, planned: [SIGNUP] } }); throw new ApiError(409, 'stale'); };
    view();
    await loaded();
    open('Login page');
    fireEvent.click(button('Edit', await findDialog('Card: Login page')));
    fireEvent.click(button('Save', dialog('Edit feature')));
    const d = await findDialog('Add feature');
    expect(within(d).getByTestId('plan-card-clash').textContent).toContain('was removed, renamed or copied on disk');
    expect(within(d).getByRole('button', { name: 'Add as new feature' })).toBeTruthy();
  });
});

describe.skipIf(!reactDevBuild)('the Plan window: the Claude buttons', () => {
  it('Hand to Claude puts the card\'s job in the message box (unsent) and links the session to the card', async () => {
    view();
    await loaded();
    await menu('Login page', 'Hand to Claude');
    await waitFor(() => expect(changes()).toHaveLength(1));
    expect(put.calls).toHaveLength(1);
    expect(put.calls[0].session).toBe(SESSION);
    expect(put.calls[0].text).toBe(handText(LOGIN, disk));
    expect(put.calls[0].text).toContain("Let's build this feature from the Plan board (.codeworks/plan/board.md): Login page");
    expect(changes()[0]).toEqual({
      op: 'card.edit', at: { column: 'planned', index: 1, key: 'c-Login page' },
      fields: { title: 'Login page', details: '', size: '', milestone: 'Second', links: [{ kind: 'session', target: 'cw-test-1' }] },
    });
    expect((await said())).toBe('It is in your message box (Conversation window). Add anything and press Send.');
  });

  it('a card that already links this session is not edited again; a message box that is not there says so and changes nothing', async () => {
    view();
    await loaded();
    open('Sign-up form');
    fireEvent.click(button('Hand to Claude', await findDialog('Card: Sign-up form')));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].text).toContain('Linked: diagram docs/diagrams/signup.mmd; file web/src/Signup.tsx; file web/src/gone.tsx');
    await new Promise((r) => setTimeout(r, 20));
    expect(changes()).toEqual([]);
    put.fail = "This session isn't running in CodeWorks, so there is no message box to put it in.";
    await menu('Login page', 'Hand to Claude');
    expect((await said())).toBe(put.fail);
    expect(changes()).toEqual([]);
  });

  it('Send to Claude on an idea puts the idea\'s text in the message box and does not touch the card', async () => {
    view();
    await loaded();
    await menu('Dark mode', 'Send to Claude');
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].text).toBe(sendText(DARK));
    await new Promise((r) => setTimeout(r, 20));
    expect(changes()).toEqual([]);
  });
});

describe.skipIf(!reactDevBuild)('the Plan window: milestones', () => {
  it('Milestones: add (with a due date), rename, move and remove; a removed one can be undone', async () => {
    view();
    await loaded();
    fireEvent.click(button('Milestones…'));
    const d = dialog('Milestones');
    fireEvent.click(button('Add milestone', d));
    fireEvent.change(within(d).getByRole('textbox', { name: 'Milestone title' }), { target: { value: ' Beta ' } });
    fireEvent.change(within(d).getByLabelText('Milestone due date'), { target: { value: '2026-12-01' } });
    fireEvent.click(button('Add milestone', within(d).getByTestId('plan-ms-form')));
    await waitFor(() => expect(changes()).toHaveLength(1));
    expect(changes()[0]).toEqual({ op: 'milestone.add', fields: { title: 'Beta', due: '2026-12-01', details: '' } });
    const row = within(d).getAllByTestId('plan-ms-row').find((r) => r.dataset.title === 'Second')!;
    fireEvent.click(button('Edit Second', row));
    fireEvent.change(within(d).getByRole('textbox', { name: 'Milestone title' }), { target: { value: 'Next' } });
    fireEvent.click(button('Save milestone', d));
    await waitFor(() => expect(changes()).toHaveLength(2));
    expect(changes()[1]).toEqual({ op: 'milestone.edit', at: { index: 1, key: 'm-Second' }, fields: { title: 'Next', due: '', details: '' } });
    fireEvent.click(button('Move down', within(d).getAllByTestId('plan-ms-row')[0]));
    await waitFor(() => expect(changes()).toHaveLength(3));
    expect(changes()[2]).toEqual({ op: 'milestone.move', at: { index: 0, key: 'm-First version' }, dir: 'down' });
    expect((button('Move up', within(d).getAllByTestId('plan-ms-row')[0])).disabled).toBe(true);
    onChange = () => { disk = fixture({ hash: 'h8', undo: { file: 'board', version: 'v9', hash: 'b9' }, board: { ...fixture().board, milestones: [ms('Second')] } }); return disk; };
    fireEvent.click(button('Remove First version', within(d).getAllByTestId('plan-ms-row')[0]));
    expect(changes()).toHaveLength(3); // it asks first
    const ask = within(d).getByTestId('plan-ms-confirm');
    expect(ask.textContent).toContain('Remove the milestone "First version"? Its cards stay on the board and only lose this milestone.');
    fireEvent.click(button('Keep it', ask));
    expect(changes()).toHaveLength(3);
    fireEvent.click(button('Remove First version', within(d).getAllByTestId('plan-ms-row')[0]));
    fireEvent.click(button('Remove milestone', within(d).getByTestId('plan-ms-confirm')));
    await waitFor(() => expect(changes()).toHaveLength(4));
    // Its Undo shows in the dialog (the note at the top of the window is behind it, and is not shown twice).
    const note = await within(d).findByTestId('plan-undo');
    expect(note.textContent).toContain('Removed the milestone "First version" (its cards stay).');
    expect(screen.getAllByTestId('plan-undo')).toHaveLength(1);
    fireEvent.click(button('Done', d));
    expect((await screen.findByTestId('plan-undo')).textContent).toContain('Removed the milestone "First version" (its cards stay).');
  });

  it('the milestone filter follows a rename of the milestone it shows, and goes back to All when that milestone is removed', async () => {
    view();
    await loaded();
    fireEvent.click(screen.getAllByTestId('plan-milestone')[1]); // Second
    await waitFor(() => expect(titles('planned')).toEqual(['Login page']));
    fireEvent.click(button('Milestones…'));
    const d = dialog('Milestones');
    onChange = (c) => {
      if (c.op === 'milestone.edit') disk = fixture({ hash: 'h2', board: { ...fixture().board, milestones: [ms('First version', '2026-11-15'), ms('Next')], planned: [SIGNUP, card('Login page', { milestone: 'Next' })] } });
      else disk = fixture({ hash: 'h3', undo: { file: 'board', version: 'v1', hash: 'b1' }, board: { ...fixture().board, milestones: [ms('First version', '2026-11-15')], planned: [SIGNUP, card('Login page')] } });
      return disk;
    };
    fireEvent.click(button('Edit Second', within(d).getAllByTestId('plan-ms-row')[1]));
    fireEvent.change(within(d).getByRole('textbox', { name: 'Milestone title' }), { target: { value: 'Next' } });
    fireEvent.click(button('Save milestone', d));
    await waitFor(() => expect((screen.getByRole('combobox', { name: 'Milestone filter' }) as HTMLSelectElement).value).toBe('m:Next'));
    expect(titles('planned')).toEqual(['Login page']); // still the milestone's own cards: not every card gone
    fireEvent.click(button('Remove Next', within(d).getAllByTestId('plan-ms-row')[1]));
    fireEvent.click(button('Remove milestone', within(d).getByTestId('plan-ms-confirm')));
    await waitFor(() => expect((screen.getByRole('combobox', { name: 'Milestone filter' }) as HTMLSelectElement).value).toBe('all'));
    expect(titles('planned')).toEqual(['Sign-up form', 'Login page']);
  });

  it('a milestone form that clashes with a change on disk is aimed at the milestone where it is now, keeps the text, and Load theirs shows the file; one that is gone is offered as new', async () => {
    let n = 0;
    onChange = () => {
      if (n++ === 0) { disk = fixture({ hash: 'h6', board: { ...fixture().board, milestones: [ms('Second', '2026-12-31'), { ...ms('First version', '2026-11-15'), key: 'moved' }] } }); throw new ApiError(409, 'stale'); }
      return disk;
    };
    view();
    await loaded();
    fireEvent.click(button('Milestones…'));
    const d = dialog('Milestones');
    fireEvent.click(button('Edit First version', within(d).getAllByTestId('plan-ms-row')[0]));
    fireEvent.change(within(d).getByRole('textbox', { name: 'Milestone details' }), { target: { value: 'My words' } });
    fireEvent.click(button('Save milestone', d));
    const clash = await within(d).findByTestId('plan-ms-clash');
    expect(clash.textContent).toContain('This milestone changed or moved on disk');
    expect((within(d).getByRole('textbox', { name: 'Milestone details' }) as HTMLTextAreaElement).value).toBe('My words');
    fireEvent.click(button('Save milestone', d));
    await waitFor(() => expect(changes()).toHaveLength(2));
    expect(changes()[1]).toMatchObject({ op: 'milestone.edit', at: { index: 1, key: 'moved' } }); // aimed again: it moved to second place
    // Gone: the text is offered as a new milestone.
    fireEvent.click(button('Edit Second', within(d).getAllByTestId('plan-ms-row')[0]));
    fireEvent.change(within(d).getByRole('textbox', { name: 'Milestone title' }), { target: { value: 'Renamed' } });
    onChange = () => { disk = fixture({ hash: 'h8', board: { ...fixture().board, milestones: [ms('Elsewhere')] } }); throw new ApiError(409, 'stale'); };
    fireEvent.click(button('Save milestone', d));
    expect((await within(d).findByTestId('plan-ms-clash')).textContent).toContain('was removed, renamed or copied on disk');
    expect(button('Add as new milestone', d)).toBeTruthy();
  });

  it('a milestone with the same name in other letters is the same milestone: the filter, the strip and the picker agree', async () => {
    disk = fixture({ board: { ...fixture().board, planned: [card('Shouty', { milestone: 'FIRST  version' }), LOGIN] } });
    localStorage.setItem(`cw-plan:w1:${PROJECT}`, JSON.stringify({ tab: 'board', filter: { milestone: 'm:first version', q: '', suggestions: true }, draft: null, req: null, ms: null }));
    view();
    await loaded();
    expect(titles('planned')).toEqual(['Shouty']);
    expect((screen.getByRole('combobox', { name: 'Milestone filter' }) as HTMLSelectElement).value).toBe('m:First version');
    expect(screen.getAllByTestId('plan-milestone')[0].getAttribute('aria-pressed')).toBe('true');
  });

  it('the half-moved 409 shows the server\'s own words, not "nothing was changed"', async () => {
    const words = 'Moving "Dark mode" stopped part way (disk full) and its card could not be taken back off the board, so it is both an idea and a card now. Remove one of the two.';
    onChange = () => { throw new ApiError(409, words); };
    view();
    await loaded();
    await menu('Dark mode', 'Move to Building');
    expect(await said()).toBe(words);
  });

  it('a milestone the server refuses stays in its form with the words', async () => {
    onChange = () => { throw new ApiError(400, 'There is a milestone called that already.'); };
    view();
    await loaded();
    fireEvent.click(button('Milestones…'));
    const d = dialog('Milestones');
    fireEvent.click(button('Add milestone', d));
    fireEvent.change(within(d).getByRole('textbox', { name: 'Milestone title' }), { target: { value: 'Second' } });
    fireEvent.click(button('Add milestone', within(d).getByTestId('plan-ms-form')));
    expect((await within(d).findByTestId('plan-ms-error')).textContent).toBe('There is a milestone called that already.');
    expect(within(d).getByTestId('plan-ms-form')).toBeTruthy();
  });
});

describe.skipIf(!reactDevBuild)('the Plan window: plan files', () => {
  const file = (text: string, name = 'class-plan.md') => new File([text], name, { type: 'text/markdown' });
  const choose = (f: File) => fireEvent.change(screen.getByTestId('plan-file'), { target: { files: [f] } });

  it('Load a plan file…: a file past the limit is refused here, one at it goes on', async () => {
    view();
    await loaded();
    choose(file('x'.repeat(4 * 1024 * 1024 + 1)));
    expect((await screen.findByTestId('plan-message')).textContent).toContain('"class-plan.md" is bigger than 4 MB');
    choose(file(`# Planned\n\n## Big\n\n${'x'.repeat(4 * 1024 * 1024 - 40)}\n`));
    expect((await findDialog('Load a plan file')).textContent).toContain('"class-plan.md"');
  });

  it('Load a plan file…: guesses which file it is from its headings, asks, loads it, and offers Undo', async () => {
    view();
    await loaded();
    fireEvent.click(screen.getByTestId('plan-more'));
    const clicked = vi.spyOn(screen.getByTestId('plan-file'), 'click').mockImplementation(() => undefined);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Load a plan file…' }));
    expect(clicked).toHaveBeenCalled();
    const text = '# Milestones\n\n## Week 1\n\n# Planned\n\n## Make a sign-up form\n';
    choose(file(text));
    const d = await findDialog('Load a plan file');
    expect(d.textContent).toContain('"class-plan.md" looks like a board file (milestones and cards). Is that right?');
    expect((within(d).getByRole('radio', { name: /^The board/ }) as HTMLInputElement).checked).toBe(true);
    onLoad = () => { disk = fixture({ hash: 'h4', undo: { file: 'board', version: 'v2', hash: 'b4' } }); return disk; };
    fireEvent.click(button('Load', d));
    const note = await screen.findByTestId('plan-undo');
    expect(note.textContent).toBe('Loaded "class-plan.md" as the board. The one it replaced is kept: Undo puts it back.UndoDismiss');
    expect(posts().find((p) => p.path === '/api/plan/load')!.body).toEqual({ project: PROJECT, file: 'board', text });
    onUndo = () => { disk = fixture({ hash: 'h5' }); return disk; };
    fireEvent.click(button('Undo', note));
    await waitFor(() => expect(posts().some((p) => p.path === '/api/plan/undo')).toBe(true));
    expect(posts().find((p) => p.path === '/api/plan/undo')!.body).toEqual({ project: PROJECT, file: 'board', version: 'v2', hash: 'b4' });
  });

  it('a requirements file is recognised and shows the Requirements tab; one it cannot tell must be picked; the server\'s refusal stays in the dialog', async () => {
    view();
    await loaded();
    choose(file('# Requirements\n\n## R1. It works\n', 'req.md'));
    let d = await findDialog('Load a plan file');
    expect((within(d).getByRole('radio', { name: /^The requirements/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(button('Cancel', d));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    choose(file('# Notes\nhello', 'notes.md'));
    d = await findDialog('Load a plan file');
    expect(d.textContent).toContain("Can't tell which kind of plan file \"notes.md\" is. Pick one.");
    expect(button('Load', d).disabled).toBe(true);
    fireEvent.click(within(d).getByRole('radio', { name: /^The requirements/ }));
    onLoad = () => { throw new ApiError(400, 'That is not a requirements file: it has no "# Requirements" section.'); };
    fireEvent.click(button('Load', d));
    expect((await within(d).findByTestId('plan-load-error')).textContent).toBe('That is not a requirements file: it has no "# Requirements" section.');
    onLoad = () => { disk = fixture({ hash: 'h4' }); return disk; };
    fireEvent.click(button('Load', d));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByTestId('req-tab')).toBeTruthy(); // the tab of what was loaded
    expect((await said())).toBe('Loaded "notes.md" as the requirements. It is the same as the requirements you already had, so nothing changed.');
  });

  it('a first load, and loading what is already there, say what actually happened (nothing replaced, nothing changed)', async () => {
    disk = fixture({ board: { path: 'b', exists: false, hash: null, milestones: [], planned: [], building: [], done: [], notice: none } });
    view();
    await loaded();
    choose(file('# Milestones\n\n## Week 1\n\n# Planned\n', 'first.md'));
    let d = await findDialog('Load a plan file');
    expect(d.textContent).toContain('You have no board yet, so nothing is replaced.');
    expect(d.textContent).not.toContain('Undo is offered');
    onLoad = () => { disk = fixture({ hash: 'h4' }); return disk; };
    fireEvent.click(button('Load', d));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((await said())).toBe('Loaded "first.md" as the board. You had no board yet, so nothing was replaced.');
    expect(screen.queryByTestId('plan-undo')).toBeNull();
    // Now there is one: the same text again changes nothing and promises no Undo.
    choose(file('# Milestones\n\n## Week 1\n\n# Planned\n', 'again.md'));
    d = await findDialog('Load a plan file');
    expect(d.textContent).toContain('It replaces the board you have now. The one it replaces is kept, and Undo is offered right after.');
    fireEvent.click(button('Load', d));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((await said())).toBe('Loaded "again.md" as the board. It is the same as the board you already had, so nothing changed.');
    expect(screen.queryByTestId('plan-undo')).toBeNull();
  });

  it('a file that is not valid UTF-8 is refused with a plain message, not loaded with its bad bytes turned into U+FFFD', async () => {
    view();
    await loaded();
    choose(new File([new Uint8Array([0x23, 0x20, 0x50, 0x6c, 0x61, 0x6e, 0x6e, 0x65, 0x64, 0x0a, 0x23, 0x23, 0x20, 0xff, 0xfe, 0x0a])], 'latin.md'));
    expect((await said())).toBe('"latin.md" isn\'t plain UTF-8 text, so it can\'t be loaded as a plan file.');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(posts().some((p) => p.path === '/api/plan/load')).toBe(false);
    // Plain UTF-8 with a byte order mark is fine.
    choose(file('﻿# Milestones\n\n## Week 1\n', 'bom.md'));
    const d = await findDialog('Load a plan file');
    fireEvent.click(button('Load', d));
    await waitFor(() => expect(posts().some((p) => p.path === '/api/plan/load')).toBe(true));
    expect((posts().find((p) => p.path === '/api/plan/load')!.body as { text: string }).text).toContain('# Milestones');
  });

  it('Download board.md and requirements.md fetch the files from the download address and save them under the server\'s file name', async () => {
    const saved: Array<{ href: string; name: string }> = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved.push({ href: this.getAttribute('href') ?? '', name: this.download }); });
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:plan', revokeObjectURL: () => undefined }));
    const real = handler;
    handler = (p, o) => (p.startsWith('/api/plan/download') ? new Response('# Planned\n', { headers: { 'content-disposition': `attachment; filename="test-${p.endsWith('board') ? 'board' : 'requirements'}.md"` } }) : real(p, o));
    view();
    await loaded();
    fireEvent.click(screen.getByTestId('plan-more'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Download board.md' }));
    await waitFor(() => expect(saved).toHaveLength(1));
    fireEvent.click(screen.getByTestId('plan-more'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Download requirements.md' }));
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(calls.filter((c) => c.path.startsWith('/api/plan/download')).map((c) => c.path)).toEqual([
      `/api/plan/download?project=${encodeURIComponent(PROJECT)}&file=board`, `/api/plan/download?project=${encodeURIComponent(PROJECT)}&file=requirements`,
    ]);
    expect(saved).toEqual([{ href: 'blob:plan', name: 'test-board.md' }, { href: 'blob:plan', name: 'test-requirements.md' }]);
  });

  it('a download that fails shows why in the window', async () => {
    const real = handler;
    handler = (p, o) => { if (p.startsWith('/api/plan/download')) throw new ApiError(404, 'This project has no board.md yet'); return real(p, o); };
    view();
    await loaded();
    fireEvent.click(screen.getByTestId('plan-more'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Download board.md' }));
    expect((await said())).toBe("The download didn't work: This project has no board.md yet");
  });

  it('a download of a file that is not there yet is greyed out', async () => {
    disk = fixture({ requirements: { path: 'r', exists: false, hash: null, items: [], notice: none } });
    view();
    await loaded();
    fireEvent.click(screen.getByTestId('plan-more'));
    expect((await screen.findByRole('menuitem', { name: 'Download requirements.md' })).getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByRole('menuitem', { name: 'Download board.md' }).getAttribute('aria-disabled')).toBeNull();
  });
});

describe.skipIf(!reactDevBuild)('the Plan window: kept across a reload, and following the files', () => {
  const kept = (winId = 'w1', project = PROJECT) => JSON.parse(localStorage.getItem(`cw-plan:${winId}:${project}`) ?? 'null') ?? { draft: null, req: null, ms: null };

  it('the tab and filters are kept per window and restored', async () => {
    const first = view('w1');
    await loaded();
    fireEvent.change(screen.getByRole('combobox', { name: 'Milestone filter' }), { target: { value: 'm:Second' } });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: 'login' } });
    fireEvent.click(screen.getByRole('checkbox', { name: "Claude's suggestions" }));
    await waitFor(() => expect(kept().filter).toEqual({ milestone: 'm:Second', q: 'login', suggestions: false, category: 'all', sort: 'mine' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Requirements' }));
    await waitFor(() => expect(kept().tab).toBe('requirements'));
    first.unmount();
    view('w1');
    expect(await screen.findByTestId('req-tab')).toBeTruthy();
    expect((screen.getByRole('searchbox', { name: 'Search' }) as HTMLInputElement).value).toBe('login');
    fireEvent.click(screen.getByRole('tab', { name: 'Board' }));
    await loaded();
    expect((screen.getByRole('combobox', { name: 'Milestone filter' }) as HTMLSelectElement).value).toBe('m:Second');
    expect((screen.getByRole('checkbox', { name: "Claude's suggestions" }) as HTMLInputElement).checked).toBe(false);
    expect(titles('planned')).toEqual(['Login page']);
    cleanup();
    view('w2'); // another window starts clean
    await loaded();
    expect(titles('planned')).toHaveLength(2);
  });

  it('an open Add form\'s text is kept as it is typed; after a reload a note offers it (it does not open by itself), and closing it forgets it', async () => {
    const first = view();
    await loaded();
    fireEvent.click(button('Add feature'));
    const d = dialog('Add feature');
    fireEvent.change(within(d).getByRole('textbox', { name: 'Feature title' }), { target: { value: 'Half-typed idea' } });
    fireEvent.change(within(d).getByRole('textbox', { name: 'Feature details' }), { target: { value: 'More to say' } });
    fireEvent.change(within(d).getByRole('combobox', { name: 'Column' }), { target: { value: 'building' } });
    fireEvent.click(button('Add link', d));
    fireEvent.change(within(d).getByRole('textbox', { name: 'Link 1 path' }), { target: { value: 'src/x.ts' } });
    // The text is written a moment after it is typed, and at once when the window goes away.
    await waitFor(() => expect(kept().draft).toMatchObject({ mode: 'add', column: 'building', fields: { title: 'Half-typed idea', details: 'More to say', links: [{ kind: 'file', target: 'src/x.ts' }] } }));
    first.unmount();
    view();
    await loaded();
    expect(screen.queryByRole('dialog')).toBeNull(); // not opened over whatever else is showing
    const note = await screen.findByTestId('plan-parked');
    expect(note.textContent).toContain('You have an unfinished form: a new feature ("Half-typed idea")');
    fireEvent.click(button('Open it', note));
    const back = await findDialog('Add feature');
    expect((within(back).getByRole('textbox', { name: 'Feature title' }) as HTMLInputElement).value).toBe('Half-typed idea');
    expect((within(back).getByRole('textbox', { name: 'Feature details' }) as HTMLTextAreaElement).value).toBe('More to say');
    expect((within(back).getByRole('combobox', { name: 'Column' }) as HTMLSelectElement).value).toBe('building');
    expect((within(back).getByRole('textbox', { name: 'Link 1 path' }) as HTMLInputElement).value).toBe('src/x.ts');
    expect(screen.queryByTestId('plan-parked')).toBeNull();
    fireEvent.click(button('Cancel', back));
    expect(kept().draft).toBeNull();
  });

  it('a kept form that waits for "Open it" survives opening Milestones… and pressing Done without touching its form', async () => {
    const first = view();
    await loaded();
    fireEvent.click(button('Milestones…'));
    const d = dialog('Milestones');
    fireEvent.click(button('Add milestone', d));
    fireEvent.change(within(d).getByRole('textbox', { name: 'Milestone title' }), { target: { value: 'Waiting' } });
    await waitFor(() => expect(kept().ms).toMatchObject({ fields: { title: 'Waiting' } }));
    first.unmount();
    const second = view();
    await loaded();
    expect(await screen.findByTestId('plan-parked')).toBeTruthy();
    fireEvent.click(button('Milestones…'));
    fireEvent.click(button('Done', dialog('Milestones')));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('plan-parked')).toBeTruthy();
    expect(kept().ms).toMatchObject({ fields: { title: 'Waiting' } });
    second.unmount();
    view(); // and a reload still finds it
    expect(await screen.findByTestId('plan-parked')).toBeTruthy();
  });

  it('opening a new form while a kept one with text waits asks first; Keep it leaves both alone, the other answer replaces it', async () => {
    const first = view();
    await loaded();
    fireEvent.click(button('Add feature'));
    fireEvent.change(within(dialog('Add feature')).getByRole('textbox', { name: 'Feature title' }), { target: { value: 'Old words' } });
    first.unmount();
    view();
    await loaded();
    await screen.findByTestId('plan-parked');
    fireEvent.click(button('Add feature'));
    const ask = await screen.findByTestId('plan-ask');
    expect(ask.textContent).toContain('You have an unfinished form with text in it: a new feature ("Old words"). Opening a new one throws it away.');
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(button('Keep it', ask));
    expect(screen.queryByTestId('plan-ask')).toBeNull();
    expect(screen.getByTestId('plan-parked')).toBeTruthy();
    expect(kept().draft).toMatchObject({ fields: { title: 'Old words' } });
    fireEvent.click(button('Add feature'));
    fireEvent.click(button('Throw it away and open the new one', await screen.findByTestId('plan-ask')));
    expect((within(dialog('Add feature')).getByRole('textbox', { name: 'Feature title' }) as HTMLInputElement).value).toBe('');
    expect(screen.queryByTestId('plan-parked')).toBeNull();
  });

  it('the text of a form is written a little after it is typed, not on every key; a very long card keeps no copy of itself "as opened"; an unused window leaves no key', async () => {
    const big = card('Long card', { key: 'c-long', details: 'x'.repeat(150_000), milestone: 'Second' });
    disk = fixture({ board: { ...fixture().board, planned: [big, LOGIN] } });
    const set = vi.spyOn(Storage.prototype, 'setItem');
    view();
    await loaded();
    expect(localStorage.getItem(`cw-plan:w1:${PROJECT}`)).toBeNull(); // nothing to keep yet: no key
    await menu('Long card', 'Edit');
    const d = dialog('Edit feature');
    const before = set.mock.calls.filter((c) => c[0] === `cw-plan:w1:${PROJECT}`).length;
    for (const t of ['L', 'Lo', 'Lon', 'Long', 'Long!']) fireEvent.change(within(d).getByRole('textbox', { name: 'Feature title' }), { target: { value: t } });
    await waitFor(() => expect(kept().draft).toMatchObject({ fields: { title: 'Long!' } }));
    const writes = set.mock.calls.filter((c) => c[0] === `cw-plan:w1:${PROJECT}`).length - before;
    expect(writes).toBeLessThanOrEqual(2);
    const stored = kept().draft;
    expect(stored.base).toBeUndefined(); // over the cap: only the comparison with the opened text is lost
    expect(stored.fields.details).toHaveLength(150_000);
    fireEvent.click(button('Cancel', d));
    expect(localStorage.getItem(`cw-plan:w1:${PROJECT}`)).toBeNull(); // back to the defaults: the key goes
    set.mockRestore();
  });

  it('a kept form can be thrown away from its note', async () => {
    const first = view();
    await loaded();
    fireEvent.click(button('Add feature'));
    fireEvent.change(within(dialog('Add feature')).getByRole('textbox', { name: 'Feature title' }), { target: { value: 'Not wanted' } });
    first.unmount();
    view();
    fireEvent.click(button('Throw it away', await screen.findByTestId('plan-parked')));
    expect(screen.queryByTestId('plan-parked')).toBeNull();
    expect(kept().draft).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('what is kept belongs to a project: the same window pointed at another project does not get the form, the filters or the tab', async () => {
    const first = view();
    await loaded();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: 'login' } });
    fireEvent.click(button('Add feature'));
    fireEvent.change(within(dialog('Add feature')).getByRole('textbox', { name: 'Feature title' }), { target: { value: 'Only for the first project' } });
    first.unmount();
    // Claude changed into a nested project: the worksheet shows this window again, same id, other project.
    const other = '/srv/www/test/nested';
    const OTHER_GET = `/api/plan?project=${encodeURIComponent(other)}`;
    const real = handler;
    handler = (p, o) => (p === OTHER_GET ? structuredClone({ ...disk, project: other }) : p === `${OTHER_GET}&hashOnly=1` ? { hash: disk.hash } : real(p, o));
    render(wrap(createElement(Plan, { session: SESSION, project: other, winId: 'w1' })));
    await loaded();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByTestId('plan-parked')).toBeNull();
    expect((screen.getByRole('searchbox', { name: 'Search' }) as HTMLInputElement).value).toBe('');
    expect(titles('planned')).toHaveLength(2);
    expect(kept('w1', other).draft).toBeNull();
    expect(kept('w1', PROJECT).draft).toMatchObject({ fields: { title: 'Only for the first project' } }); // the first project's is still kept, under its own key
    // A Save in the new project can't land on the old one: the Add form that opens is empty.
    fireEvent.click(button('Add feature'));
    expect((within(dialog('Add feature')).getByRole('textbox', { name: 'Feature title' }) as HTMLInputElement).value).toBe('');
    fireEvent.click(button('Cancel', dialog('Add feature')));
    cleanup();
    // And back in the first project: the filter and the note for its form are still there.
    view();
    await loaded();
    expect((screen.getByRole('searchbox', { name: 'Search' }) as HTMLInputElement).value).toBe('login');
    const note = await screen.findByTestId('plan-parked');
    expect(note.textContent).toContain('a new feature ("Only for the first project")');
  });

  it('the Requirement and Milestone forms are kept across a reload the same way (offered by a note, in the tab they belong to)', async () => {
    const first = view();
    await loaded();
    fireEvent.click(screen.getByRole('tab', { name: 'Requirements' }));
    await screen.findByTestId('req-tab');
    fireEvent.click(screen.getByRole('button', { name: 'open req form' }));
    expect(screen.getByTestId('req-tab').dataset.draft).toBe('add');
    fireEvent.click(screen.getByRole('button', { name: 'type req' }));
    await waitFor(() => expect(kept().req).toMatchObject({ mode: 'add', fields: { title: 'Half a requirement', features: ['Login'] } }));
    first.unmount();
    view();
    await screen.findByTestId('req-tab');
    expect(screen.getByTestId('req-tab').dataset.draft).toBe(''); // not open by itself
    const note = await screen.findByTestId('plan-parked');
    expect(note.textContent).toContain('a new requirement ("Half a requirement")');
    fireEvent.click(button('Open it', note));
    await waitFor(() => expect(screen.getByTestId('req-tab').dataset.draft).toBe('add'));
    expect(screen.getByTestId('req-tab').dataset.draftTitle).toBe('Half a requirement');
    cleanup();

    localStorage.clear();
    const second = view();
    await loaded();
    fireEvent.click(button('Milestones…'));
    const d = dialog('Milestones');
    fireEvent.click(button('Add milestone', d));
    fireEvent.change(within(d).getByRole('textbox', { name: 'Milestone title' }), { target: { value: 'Half a milestone' } });
    fireEvent.change(within(d).getByRole('textbox', { name: 'Milestone details' }), { target: { value: 'More' } });
    await waitFor(() => expect(kept().ms).toMatchObject({ fields: { title: 'Half a milestone', details: 'More' } }));
    second.unmount();
    view();
    await loaded();
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(button('Open it', await screen.findByTestId('plan-parked')));
    const back = await findDialog('Milestones');
    expect((within(back).getByRole('textbox', { name: 'Milestone title' }) as HTMLInputElement).value).toBe('Half a milestone');
    expect((within(back).getByRole('textbox', { name: 'Milestone details' }) as HTMLTextAreaElement).value).toBe('More');
    fireEvent.click(button('Done', back)); // closing the dialog forgets the form
    expect(kept().ms).toBeNull();
  });

  it('an Edit form that was kept comes back aimed at its card', async () => {
    localStorage.setItem(`cw-plan:w1:${PROJECT}`, JSON.stringify({
      tab: 'board', filter: { milestone: 'all', q: '', suggestions: true }, req: null, ms: null,
      draft: { mode: 'edit', column: 'planned', from: 'planned', at: { column: 'planned', index: 1, key: 'c-Login page' }, orig: { title: 'Login page', key: 'c-Login page', by: null, added: null, kept: null }, fields: { title: 'Login page v2', details: '', size: '', milestone: 'Second', links: [] } },
    }));
    view();
    fireEvent.click(button('Open it', await screen.findByTestId('plan-parked')));
    const d = await findDialog('Edit feature');
    expect((within(d).getByRole('textbox', { name: 'Feature title' }) as HTMLInputElement).value).toBe('Login page v2');
    fireEvent.click(button('Save', d));
    await waitFor(() => expect(changes()).toHaveLength(1));
    expect(changes()[0]).toMatchObject({ op: 'card.edit', at: { column: 'planned', index: 1, key: 'c-Login page' }, fields: { title: 'Login page v2', milestone: 'Second' } });
  });

  it('a form kept for an edit that clashed keeps the clash and the re-aimed card, so Save after a reload still warns', async () => {
    let n = 0;
    onChange = () => {
      if (n++ === 0) { disk = fixture({ hash: 'h6', board: { ...fixture().board, planned: [card('Login page', { details: 'Claude changed this', milestone: 'Second' }), SIGNUP] } }); throw new ApiError(409, 'stale'); }
      return disk;
    };
    const first = view();
    await loaded();
    open('Login page');
    fireEvent.click(button('Edit', await findDialog('Card: Login page')));
    const d = dialog('Edit feature');
    fireEvent.change(within(d).getByRole('textbox', { name: 'Feature details' }), { target: { value: 'My details' } });
    fireEvent.click(button('Save', d));
    await within(d).findByTestId('plan-card-clash');
    expect(kept().draft).toMatchObject({ mode: 'edit', fields: { details: 'My details' }, clash: { details: 'Claude changed this' } });
    first.unmount();
    view();
    fireEvent.click(button('Open it', await screen.findByTestId('plan-parked')));
    const back = await findDialog('Edit feature');
    expect(within(back).getByTestId('plan-card-clash').textContent).toContain('changed or moved on disk');
    expect((within(back).getByRole('textbox', { name: 'Feature details' }) as HTMLTextAreaElement).value).toBe('My details');
  });

  it('blocked or garbled storage is ignored', async () => {
    localStorage.setItem(`cw-plan:w1:${PROJECT}`, '{"tab": 7, "filter": {"q": 3}, "draft": {"mode": "edit"}}');
    view();
    await loaded();
    expect(screen.queryByRole('dialog')).toBeNull();
    cleanup();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    view('w9');
    await loaded();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: 'x' } });
    expect((screen.getByRole('searchbox', { name: 'Search' }) as HTMLInputElement).value).toBe('x');
    vi.restoreAllMocks();
  });

  it('a change made on disk shows within a few seconds, with a note; nothing is reloaded while nothing changed', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    view();
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(cards('planned')).toHaveLength(2);
    const reads = () => calls.filter((c) => c.path === GET).length;
    expect(reads()).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS + 100); });
    expect(reads()).toBe(1);
    expect(calls.some((c) => c.path === HASH)).toBe(true);
    disk = fixture({ hash: 'h-new', board: { ...fixture().board, planned: [SIGNUP, LOGIN, card('Claude added this')] } });
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS + 100); });
    expect(reads()).toBe(2);
    expect(titles('planned')).toEqual(['Sign-up form', 'Login page', 'Claude added this']);
    expect(saidNow()).toBe('The plan changed on disk (Claude may have moved a card), so it was reloaded.');
  });
});

describe.skipIf(!reactDevBuild)('the Plan window: Hand to Claude, adding, clashes and keys', () => {
  const as = (session: SessionView) => render(wrap(createElement(Plan, { session, project: PROJECT, winId: 'w1' })));
  const handOver = async (title = 'Login page') => { await menu(title, 'Hand to Claude'); };
  const kept = (project = PROJECT) => JSON.parse(localStorage.getItem(`cw-plan:w1:${project}`) ?? 'null') ?? { draft: null, req: null, ms: null };

  it('a failed session link keeps the hand-over: the job is in the message box once, and the note says the link is what failed', async () => {
    onChange = () => { throw new ApiError(409, 'That card moved or changed on disk.'); };
    view();
    await loaded();
    await handOver();
    await waitFor(() => expect(saidNow()).toContain('but the session link couldn\'t be added'));
    expect(saidNow()).toBe("It is in your message box, but the session link couldn't be added: That card moved or changed on disk.");
    expect(put.calls).toHaveLength(1);
    // Doing it again types the job a second time: the note must not ask for that.
    expect(saidNow()).not.toMatch(/try again|nothing was changed|wasn't done/i);
  });

  it('the card is read again first: one that changed or went since it was shown is not handed over at all', async () => {
    view();
    await loaded();
    disk = fixture({ hash: 'h2', board: { ...fixture().board, planned: [SIGNUP, card('Login page', { key: 'c-rewritten', milestone: 'Second', details: 'Claude rewrote this' })] } });
    await handOver();
    expect(await said()).toContain('"Login page" changed on disk since you opened it');
    expect(put.calls).toHaveLength(0);
    expect(changes()).toEqual([]);
    disk = fixture({ hash: 'h3', board: { ...fixture().board, planned: [SIGNUP] } });
    await menu('Login page', 'Hand to Claude'); // still shown until the poll: gone on disk
    await waitFor(() => expect(saidNow()).toContain('is not on the plan any more'));
    expect(put.calls).toHaveLength(0);
  });

  it('what is handed over is the card as it is on disk now', async () => {
    view();
    await loaded();
    disk = fixture({ hash: 'h2', board: { ...fixture().board, planned: [SIGNUP, LOGIN], building: [PROFILE, card('Extra')] } });
    await handOver();
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].text).toBe(handText(LOGIN, disk));
  });

  it('an ended session, or one with no name, is not linked, and the note says so; the job is still handed over', async () => {
    as({ ...SESSION, status: 'done' } as SessionView);
    await loaded();
    await handOver();
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(await said()).toBe("It is in your message box (Conversation window). Add anything and press Send. This session has ended, so it isn't linked to the card.");
    expect(changes()).toEqual([]);
    cleanup();
    as({ ...SESSION, tmux: undefined } as unknown as SessionView);
    await loaded();
    await handOver();
    await waitFor(() => expect(put.calls).toHaveLength(2));
    await waitFor(() => expect(saidNow()).toContain("has no terminal name, so it isn't linked to the card."));
    expect(changes()).toEqual([]);
  });

  it('Add feature says what was added, starts in the milestone being shown, and says when a filter hides the new card', async () => {
    view();
    await loaded();
    fireEvent.change(screen.getByRole('combobox', { name: 'Milestone filter' }), { target: { value: 'm:Second' } });
    fireEvent.click(button('Add feature'));
    const d = dialog('Add feature');
    expect((within(d).getByRole('combobox', { name: 'Milestone' }) as HTMLSelectElement).value).toBe('Second');
    fireEvent.change(within(d).getByRole('textbox', { name: 'Feature title' }), { target: { value: 'Visible one' } });
    fireEvent.click(button('Add', d));
    expect(await said()).toBe('Added "Visible one" to Planned.');
    // A search that doesn't match what was just added: say so.
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: 'login' } });
    fireEvent.click(button('Add feature'));
    const e = dialog('Add feature');
    fireEvent.change(within(e).getByRole('combobox', { name: 'Milestone' }), { target: { value: 'First version' } });
    fireEvent.change(within(e).getByRole('textbox', { name: 'Feature title' }), { target: { value: 'Hidden one' } });
    fireEvent.click(button('Add', e));
    await waitFor(() => expect(saidNow()).toContain('Added "Hidden one" to Planned.'));
    expect(saidNow()).toContain("It isn't shown because of the search and the milestone filter: clear them to see it.");
  });

  it('an edited card that Claude moved to another column reads as moved (and says where), not gone: no duplicate offered', async () => {
    onChange = () => { disk = fixture({ hash: 'h7', board: { ...fixture().board, planned: [SIGNUP], done: [LANDING, LOGIN] } }); throw new ApiError(409, 'stale'); };
    view();
    await loaded();
    open('Login page');
    fireEvent.click(button('Edit', await findDialog('Card: Login page')));
    const d = dialog('Edit feature');
    fireEvent.change(within(d).getByRole('textbox', { name: 'Feature details' }), { target: { value: 'My words' } });
    fireEvent.click(button('Save', d));
    const clash = await within(d).findByTestId('plan-card-clash');
    expect(clash.textContent).toContain('This card was moved to Done on disk while you were editing it');
    expect(within(d).queryByRole('button', { name: 'Add as new feature' })).toBeNull();
    onChange = () => disk;
    fireEvent.click(button('Save', d));
    await waitFor(() => expect(changes()).toHaveLength(2));
    expect(changes()[1]).toMatchObject({ op: 'card.edit', at: { column: 'done', index: 1, key: 'c-Login page' } });
  });

  it('Escape in the card form asks before throwing away what was typed', async () => {
    view();
    await loaded();
    fireEvent.click(button('Add feature'));
    const d = dialog('Add feature');
    fireEvent.keyDown(d, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull()); // nothing typed
    fireEvent.click(button('Add feature'));
    const e = dialog('Add feature');
    fireEvent.change(within(e).getByRole('textbox', { name: 'Feature title' }), { target: { value: 'Typed' } });
    fireEvent.keyDown(e, { key: 'Escape' });
    fireEvent.click(await within(e).findByTestId('plan-discard-no'));
    expect(document.querySelector('[role="dialog"][aria-label="Add feature"]')).not.toBeNull(); // still open (read by its label: Fluent marks a dialog whose focus was removed aria-hidden)
    await waitFor(() => expect(kept().draft).toMatchObject({ fields: { title: 'Typed' } }));
  });

  it('a kept form with nothing typed in it is replaced by a new one without asking', async () => {
    const first = view();
    await loaded();
    fireEvent.click(button('Add feature'));
    expect(kept().draft).toMatchObject({ mode: 'add', fields: { title: '' } }); // opened and left empty
    first.unmount();
    view();
    await loaded();
    expect(await screen.findByTestId('plan-parked')).toBeTruthy();
    fireEvent.click(button('Add feature'));
    expect(screen.queryByTestId('plan-ask')).toBeNull();
    expect(dialog('Add feature')).toBeTruthy();
    expect(screen.queryByTestId('plan-parked')).toBeNull();
  });

  it('what is typed is on disk the moment the page goes away (pagehide, beforeunload), not 300 ms later', async () => {
    view();
    await loaded();
    fireEvent.click(button('Add feature'));
    fireEvent.change(within(dialog('Add feature')).getByRole('textbox', { name: 'Feature title' }), { target: { value: 'Typed just now' } });
    expect(kept().draft.fields.title).toBe(''); // the write is still waiting
    window.dispatchEvent(new Event('pagehide'));
    expect(kept().draft.fields.title).toBe('Typed just now');
    fireEvent.change(within(dialog('Add feature')).getByRole('textbox', { name: 'Feature title' }), { target: { value: 'Typed again' } });
    window.dispatchEvent(new Event('beforeunload'));
    expect(kept().draft.fields.title).toBe('Typed again');
  });

  it('a kept Edit form too long to store its opened text counts as having text: opening a new form asks', async () => {
    const big = card('Long card', { key: 'c-long', details: 'x'.repeat(150_000), milestone: 'Second' });
    disk = fixture({ board: { ...fixture().board, planned: [big, LOGIN] } });
    const first = view();
    await loaded();
    await menu('Long card', 'Edit');
    fireEvent.change(within(dialog('Edit feature')).getByRole('textbox', { name: 'Feature title' }), { target: { value: 'Long card 2' } });
    first.unmount(); // written at once
    expect(kept().draft.big).toBe(true);
    expect(kept().draft.base).toBeUndefined();
    view();
    await loaded();
    await screen.findByTestId('plan-parked');
    fireEvent.click(button('Add feature'));
    const ask = await screen.findByTestId('plan-ask');
    expect(ask.textContent).toContain('a changed feature ("Long card 2")');
    // Throwing the kept one away from its note while the question is up takes the question down too (it was about that form).
    fireEvent.click(button('Throw it away', screen.getByTestId('plan-parked')));
    expect(screen.queryByTestId('plan-ask')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a Milestones dialog that comes back while its form is being typed in starts from what was typed, not from the form as it was opened', async () => {
    view();
    await loaded();
    fireEvent.click(button('Milestones…'));
    const d = dialog('Milestones');
    fireEvent.click(button('Add milestone', d));
    fireEvent.change(within(d).getByRole('textbox', { name: 'Milestone title' }), { target: { value: 'Typed so far' } });
    // What was typed is kept first, then the board unmounts (another tab) and comes back with the dialog still open.
    await waitFor(() => expect(kept().ms).toMatchObject({ fields: { title: 'Typed so far' } }));
    fireEvent.click(screen.getByRole('tab', { name: 'Requirements' }));
    await screen.findByTestId('req-tab');
    fireEvent.click(screen.getByRole('tab', { name: 'Board' }));
    await loaded();
    const back = await findDialog('Milestones');
    expect((within(back).getByRole('textbox', { name: 'Milestone title' }) as HTMLInputElement).value).toBe('Typed so far');
    await waitFor(() => expect(kept().ms).toMatchObject({ fields: { title: 'Typed so far' } }));
  });

  it('Alt+Left on a suggestion (which cannot move) is still kept from going back in the browser', async () => {
    view();
    await loaded();
    const main = within(cardEl('Shortcut for Add window')).getByRole('button', { name: /^Shortcut/ });
    const ev = createEvent.keyDown(main, { key: 'ArrowLeft', altKey: true });
    fireEvent(main, ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(changes()).toEqual([]);
  });

  it('a card that returns to Idea (or that a filter hides) leaves the focus on its column, not nowhere', async () => {
    onChange = () => { disk = fixture({ hash: 'h2', ideas: { ...fixture().ideas, mine: [DARK, EXPORT, idea('Login page')] }, board: { ...fixture().board, planned: [SIGNUP] } }); return disk; };
    view();
    await loaded();
    await menu('Login page', 'Move to Idea'); // its milestone goes: its key is not the same any more
    await waitFor(() => expect(titles('idea')).toContain('Login page'));
    await waitFor(() => expect(document.activeElement).toBe(column('idea')));
  });

  it('a link the server has no word on is not openable', async () => {
    disk = fixture({ links: { 'docs/diagrams/signup.mmd': 'ok' } });
    view();
    await loaded();
    open('Sign-up form');
    const d = await screen.findByTestId('plan-details');
    const links = within(d).getAllByTestId('plan-link');
    expect((within(links[0]).getByRole('button') as HTMLButtonElement).disabled).toBe(false);
    expect((within(links[1]).getByRole('button') as HTMLButtonElement).disabled).toBe(true);
    expect(links[1].textContent).toContain('not checked yet');
  });

  it('a requirement\'s Remove has its Undo in the window\'s note, which stays when the tab is switched', async () => {
    onChange = () => { disk = fixture({ hash: 'h2', undo: { file: 'requirements', version: 'v1', hash: 'c2' }, note: 'Two cards pointed at it.' }); return disk; };
    view();
    await loaded();
    fireEvent.click(screen.getByRole('tab', { name: 'Requirements' }));
    await screen.findByTestId('req-tab');
    fireEvent.click(screen.getByRole('button', { name: 'remove req' }));
    const note = await screen.findByTestId('plan-undo');
    expect(note.textContent).toContain('Removed R2. Two cards pointed at it.');
    fireEvent.click(screen.getByRole('tab', { name: 'Board' }));
    await loaded();
    expect(screen.getByTestId('plan-undo')).toBeTruthy(); // the tab unmounted; the note did not
    onUndo = () => { disk = fixture({ hash: 'h3' }); return disk; };
    fireEvent.click(button('Undo', screen.getByTestId('plan-undo')));
    expect((await said())).toBe('Undone: the plan is as it was before.');
  });
});
