import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, renderHook, screen, fireEvent, cleanup, waitFor, act, within, configure } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { ProjectInfo, SessionView } from '../../lib/types';
import type { Idea, IdeasState } from './ideas';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/FutureIdeas.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';
// Fluent hides the rest of the page from screen readers (aria-hidden, after 250 ms) while a dialog is open. Under jsdom
// that can outlast the dialog, or cover the dialog itself, so a slow run would lose the buttons: role queries here look
// past aria-hidden. In a real browser the page comes back as the dialog goes (e2e/v2-ideas.spec.ts uses roles there).
configure({ defaultHidden: true });

const calls: Array<{ path: string; body?: unknown }> = [];
let handler: (path: string, opts: { body?: unknown }) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => { calls.push({ path: p, ...opts }); return handler(p, opts); }) };
});
// The Conversation window's text renderer (tested with it): a stand-in that shows what it was given.
vi.mock('../views', async () => {
  const { createElement: h } = await import('react');
  return { RichText: ({ text }: { text: string }) => h('div', { 'data-testid': 'rich-text' }, text) };
});
vi.mock('./MicButton', () => ({ default: () => null }));
const ensured: string[] = [];
let ensureFails = false;
vi.mock('../pages/Workbook', () => ({ ensureWindow: (v: string) => { if (ensureFails) throw new Error('chunk failed to load'); ensured.push(v); } }));

const { ApiError } = await import('../../lib/api');
const { default: FutureIdeasView } = await import('./FutureIdeas');
const { default: Composer } = await import('./Composer');
const { useIdeas, POLL_MS } = await import('./ideas');
const { useWorkbook } = await import('../workbook');
const { useApp } = await import('../../store/app');

const PROJECT = '/srv/www/test';
const FILE = `${PROJECT}/.codeworks/ideas.md`;
const LIST = `/api/ideas?project=${encodeURIComponent(PROJECT)}`;
const HASH = `${LIST}&hashOnly=1`;
const SESSION = { id: 'S1', tmux: 'cw-test-1', project: 'test', cwd: PROJECT, status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;
const idea = (title: string, over: Partial<Idea> = {}): Idea => ({ key: `k-${title}`, title, note: 'Added 2026-10-13 by the owner', by: 'the owner', added: '2026-10-13', kept: null, size: null, details: '', ...over });
const state = (mine: Idea[], suggested: Idea[] = [], over: Partial<IdeasState> = {}): IdeasState => ({ path: FILE, exists: true, hash: 'h1', mine, suggested, other: [], loose: null, stray: null, ...over });

const DRAG = idea('Drag a window to the other monitor', { note: 'Added 2026-10-13 by the owner · about 2 to 3 hours', size: 'about 2 to 3 hours', details: 'Today a window moves with its menu › Move to.\nDocking there: about 1 hour more.' });
const DARK = idea('Dark mode for the board', { note: 'Added by Claude on 2026-10-12', by: 'Claude', added: '2026-10-12' });
const SPEECH = idea('Read aloud faster', { note: '', by: null, added: null });
const SHORTCUT = idea('Shortcut for Add window', { note: 'Suggested 2026-10-13 by Claude · about 30 minutes', by: 'Claude', size: 'about 30 minutes', details: 'Ctrl+Shift+N.' });
const METER = idea('Plan meter on the tab', { note: 'Suggested 2026-10-13 by Claude', by: 'Claude' });

/** What the server has now, and what each change answers (by default the list as it is). */
let disk: IdeasState;
let onChange: (op: string, body: Record<string, unknown>) => unknown;
const wrap = (...els: Array<ReturnType<typeof createElement>>) => createElement(FluentProvider, { theme: webLightTheme }, ...els);
const view = (session = SESSION) => render(wrap(createElement(FutureIdeasView, { session, project: PROJECT })));
const rows = (group?: 'mine' | 'suggested') => screen.queryAllByTestId('idea').filter((r) => !group || r.dataset.group === group);
const row = (title: string) => rows().find((r) => r.dataset.title === title)!;
const shown = (group: 'mine' | 'suggested') => rows(group).map((r) => r.dataset.title);
const button = (name: string | RegExp, inside: HTMLElement = document.body) => within(inside).getByRole('button', { name }) as HTMLButtonElement;
const dialog = (name: string) => screen.getByRole('dialog', { name });
const posts = () => calls.filter((c) => c.body !== undefined && c.path.startsWith('/api/ideas/'));
const open = (title: string) => fireEvent.click(within(row(title)).getByTestId('idea-toggle'));

beforeEach(() => {
  calls.length = 0;
  disk = state([DRAG, DARK, SPEECH], [SHORTCUT, METER]);
  onChange = () => disk;
  handler = (p, o) => {
    if (p === LIST) return structuredClone(disk); // a real read is fresh JSON: a new object every time
    if (p === HASH) return { hash: disk.hash };
    if (p.startsWith('/api/ideas/') && o.body) return onChange(p.slice('/api/ideas/'.length), o.body as Record<string, unknown>);
    if (p.startsWith('/api/commands')) return { commands: [] };
    return {};
  };
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ projects: [{ name: 'test', path: PROJECT, root: '/srv/www' }] as ProjectInfo[], sessions: [], events: [], activeTmux: null, loadProjects: async () => undefined });
  useWorkbook.setState({ sheets: [{ sessionId: 'S1', tmux: 'cw-test-1', cwd: PROJECT, layout: { cols: [{ id: 'c', size: 100, windows: [{ id: 'cv', view: 'conversation', size: 50, scale: 1 }, { id: 'fi', view: 'ideas', size: 50, scale: 1 }] }] } }], active: 'S1' });
  localStorage.clear();
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); cleanup(); });

describe.skipIf(!reactDevBuild)('Future ideas window', () => {
  describe('category filter and sort', () => {
    const SAFE_BIG = idea('Safety · 4. Hard fuel stop', { key: 'k-a', size: 'about 20 hours', note: 'Added 2026-10-31 by the owner · about 20 hours' });
    const EDU = idea('Education · 9. Class setup', { key: 'k-b', size: 'about 6-10 hours (Claude)', note: 'Added 2026-10-31 by the owner · about 6-10 hours (Claude)' });
    const SAFE_TINY = idea('Safety · 5. Key check', { key: 'k-c', size: 'about 1 hour', note: 'Added 2026-10-31 by the owner · about 1 hour' });
    const PLAIN = idea('Plain idea', { key: 'k-d', size: 'small', note: 'Added 2026-10-31 by the owner · small' });
    const SUGGEST = idea('Safety · 6. A suggestion', { key: 'k-e', size: 'a day', note: 'Suggested 2026-10-31 by Claude · a day', by: 'Claude' });
    const pick = (testid: string, value: string) => fireEvent.change(screen.getByTestId(testid), { target: { value } });
    const options = (testid: string) => [...(screen.getByTestId(testid) as HTMLSelectElement).options].map((o) => o.textContent);
    const arrows = () => rows('mine').flatMap((r) => [...r.querySelectorAll('button[data-move]')]);
    const STORE = `cw-ideas:w1:${PROJECT}`;
    const withWin = () => render(wrap(createElement(FutureIdeasView, { session: SESSION, project: PROJECT, winId: 'w1' })));
    beforeEach(() => { disk = state([SAFE_BIG, EDU, SAFE_TINY, PLAIN], [SUGGEST]); });

    it('offers every category in the list with a count, plus All and No category, and only that category shows', async () => {
      view();
      await waitFor(() => expect(rows()).toHaveLength(5));
      expect(options('ideas-category')).toEqual(['All categories (5)', 'Safety (3)', 'Education (1)', 'No category (1)']);
      pick('ideas-category', 'c:Safety');
      expect(shown('mine')).toEqual([SAFE_BIG.title, SAFE_TINY.title]);
      expect(shown('suggested')).toEqual([SUGGEST.title]);
      expect(screen.getByTestId('ideas-count').textContent).toBe('2 of 4 ideas · 1 suggestion from Claude');
      pick('ideas-category', 'none');
      expect(shown('mine')).toEqual([PLAIN.title]);
      expect(screen.queryByTestId('ideas-suggestions')).toBeNull();
      pick('ideas-category', 'all');
      expect(shown('mine')).toEqual([SAFE_BIG.title, EDU.title, SAFE_TINY.title, PLAIN.title]);
    });

    it('a list with no categories offers only the sort', async () => {
      disk = state([DRAG, DARK], []);
      view();
      await waitFor(() => expect(rows()).toHaveLength(2));
      expect(screen.queryByTestId('ideas-category')).toBeNull();
      expect(options('ideas-sort')).toEqual(['My order', 'Work required, smallest first']);
    });

    it('nothing to sort or filter on an empty list', async () => {
      disk = state([], []);
      view();
      await screen.findByTestId('ideas-empty');
      expect(screen.queryByTestId('ideas-picks')).toBeNull();
    });

    it('Work required sorts smallest first, each group on its own, those with no hours last, and the place numbers stay', async () => {
      view();
      await waitFor(() => expect(rows()).toHaveLength(5));
      pick('ideas-sort', 'work');
      expect(shown('mine')).toEqual([SAFE_TINY.title, EDU.title, SAFE_BIG.title, PLAIN.title]);
      expect(shown('suggested')).toEqual([SUGGEST.title]);
      expect(within(row(SAFE_TINY.title)).getByTestId('idea-toggle').textContent).toContain('3.');
      expect(screen.getByTestId('ideas-moves-off').textContent).toContain('Ideas whose size says no hours come last.');
    });

    it('a filter or a sort writes nothing: no change is sent, only the file\'s own checks', async () => {
      view();
      await waitFor(() => expect(rows()).toHaveLength(5));
      pick('ideas-category', 'c:Safety');
      pick('ideas-sort', 'work');
      pick('ideas-category', 'none');
      pick('ideas-sort', 'mine');
      pick('ideas-category', 'all');
      expect(posts()).toEqual([]);
      expect(calls.filter((c) => c.path !== LIST && c.path !== HASH)).toEqual([]);
    });

    it('Move up and Move down are there only in My order with All categories, and the window says why and offers the way back', async () => {
      view();
      await waitFor(() => expect(rows()).toHaveLength(5));
      expect(arrows()).toHaveLength(8);
      expect(screen.queryByTestId('ideas-moves-off')).toBeNull();
      pick('ideas-category', 'c:Safety');
      expect(arrows()).toHaveLength(0);
      expect(screen.getByTestId('ideas-moves-off').textContent).toContain('Move up and Move down are off in this view');
      pick('ideas-category', 'all');
      expect(arrows()).toHaveLength(8);
      pick('ideas-sort', 'work');
      expect(arrows()).toHaveLength(0);
      pick('ideas-category', 'c:Education');
      fireEvent.click(button('Show My order'));
      expect(arrows()).toHaveLength(8);
      expect(shown('mine')).toEqual([SAFE_BIG.title, EDU.title, SAFE_TINY.title, PLAIN.title]);
      expect(posts()).toEqual([]);
    });

    it('a change from a filtered, sorted view is aimed at the idea\'s real place in the list', async () => {
      view();
      await waitFor(() => expect(rows()).toHaveLength(5));
      pick('ideas-category', 'c:Safety');
      pick('ideas-sort', 'work');
      expect(shown('mine')[0]).toBe(SAFE_TINY.title);
      open(SAFE_TINY.title);
      fireEvent.click(button('Remove', row(SAFE_TINY.title)));
      fireEvent.click(button('Remove', dialog('Remove idea')));
      await waitFor(() => expect(posts()).toHaveLength(1));
      expect(posts()[0]).toMatchObject({ path: '/api/ideas/remove', body: { at: { group: 'mine', index: 2, key: 'k-c' } } });
    });

    it('an empty view says so and offers all categories; a remembered category that is gone stays pickable', async () => {
      localStorage.setItem(STORE, JSON.stringify({ category: 'c:Gone', sort: 'mine' }));
      withWin();
      await screen.findByTestId('ideas-none-shown');
      expect(options('ideas-category')).toContain('Gone (0)');
      expect((screen.getByTestId('ideas-category') as HTMLSelectElement).value).toBe('c:Gone');
      fireEvent.click(button('Show all categories'));
      expect(rows()).toHaveLength(5);
    });

    it('remembers the filter and sort per window and project; the plain view keeps nothing', async () => {
      const { unmount } = withWin();
      await waitFor(() => expect(rows()).toHaveLength(5));
      pick('ideas-category', 'c:Safety');
      pick('ideas-sort', 'work');
      await waitFor(() => expect(JSON.parse(localStorage.getItem(STORE)!)).toEqual({ category: 'c:Safety', sort: 'work' }));
      unmount();
      withWin();
      await waitFor(() => expect(shown('mine')).toEqual([SAFE_TINY.title, SAFE_BIG.title]));
      expect((screen.getByTestId('ideas-sort') as HTMLSelectElement).value).toBe('work');
      cleanup();
      render(wrap(createElement(FutureIdeasView, { session: SESSION, project: PROJECT, winId: 'w2' })));
      await waitFor(() => expect(rows()).toHaveLength(5));
      cleanup();
      withWin();
      await waitFor(() => expect(rows()).toHaveLength(3));
      fireEvent.click(button('Show My order'));
      await waitFor(() => expect(localStorage.getItem(STORE)).toBeNull());
    });

    it('storage that is blocked or holds rubbish just means the plain view', async () => {
      localStorage.setItem(STORE, '{nonsense');
      withWin();
      await waitFor(() => expect(rows()).toHaveLength(5));
      cleanup();
      const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
      const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
      try {
        withWin();
        await waitFor(() => expect(rows()).toHaveLength(5));
        pick('ideas-sort', 'work');
        expect(shown('mine')[0]).toBe(SAFE_TINY.title);
      } finally { get.mockRestore(); set.mockRestore(); }
    });

    it('Add under a category starts in it and takes the next number; an idea the filter would hide says so', async () => {
      view();
      await waitFor(() => expect(rows()).toHaveLength(5));
      pick('ideas-category', 'c:Education');
      fireEvent.click(button('Add idea'));
      const d = dialog('Add idea');
      const title = within(d).getByRole('textbox', { name: 'Idea title' }) as HTMLInputElement;
      expect(title.value).toBe('Education · 10. ');
      expect(button('Add', d).disabled).toBe(true);
      fireEvent.change(title, { target: { value: 'Education · 10. New class' } });
      expect(button('Add', d).disabled).toBe(false);
      // Then moved to another category before saving: the box follows, and the note says why it isn't showing.
      fireEvent.change(within(d).getByTestId('idea-category'), { target: { value: 'c:Safety' } });
      expect(title.value).toBe('Safety · 10. New class');
      fireEvent.click(button('Add', d));
      await waitFor(() => expect(posts()).toHaveLength(1));
      expect(posts()[0].body).toMatchObject({ title: 'Safety · 10. New class' });
      expect((await screen.findByTestId('ideas-message')).textContent).toContain("isn't in this category");
    });

    it('the form\'s Category field: pick one, take it off, or name a new one; a name that couldn\'t be read back is refused', async () => {
      view();
      await waitFor(() => expect(rows()).toHaveLength(5));
      fireEvent.click(button('Add idea'));
      const d = dialog('Add idea');
      const title = within(d).getByRole('textbox', { name: 'Idea title' }) as HTMLInputElement;
      const field = within(d).getByTestId('idea-category') as HTMLSelectElement;
      expect([...field.options].map((o) => o.textContent)).toEqual(['No category', 'Safety', 'Education', 'New category…']);
      fireEvent.change(title, { target: { value: 'Tidy the logs' } });
      fireEvent.change(field, { target: { value: 'c:Safety' } });
      expect(title.value).toBe('Safety · 10. Tidy the logs');
      fireEvent.change(field, { target: { value: '' } });
      expect(title.value).toBe('Tidy the logs');
      fireEvent.change(field, { target: { value: 'new' } });
      const name = within(d).getByTestId('idea-category-new');
      // Typed a letter at a time: the good start of a bad name doesn't stay in the title.
      fireEvent.change(name, { target: { value: 'Bad' } });
      expect(title.value).toBe('Bad · 10. Tidy the logs');
      fireEvent.change(name, { target: { value: 'Bad: name' } });
      expect(title.value).toBe('Tidy the logs');
      expect(d.textContent).toContain('Use a short name');
      fireEvent.change(name, { target: { value: 'Upkeep' } });
      expect(title.value).toBe('Upkeep · 10. Tidy the logs');
      expect(d.textContent).not.toContain('Use a short name');
      fireEvent.change(name, { target: { value: '' } });
      expect(title.value).toBe('Tidy the logs');
    });

    it('a title that came from the file as only a category and a number can still be saved; a new one needs its words', async () => {
      disk = state([idea('Safety · 4.', { key: 'k-odd' })], []);
      view();
      await waitFor(() => expect(rows()).toHaveLength(1));
      open('Safety · 4.');
      fireEvent.click(button('Edit', row('Safety · 4.')));
      expect(button('Save', dialog('Edit idea')).disabled).toBe(false);
    });

    it('says what an edit did to the requirements\' links', async () => {
      onChange = () => ({ ...disk, note: 'Renamed the feature in 2 requirements too.' });
      view();
      await waitFor(() => expect(rows()).toHaveLength(5));
      open(SAFE_BIG.title);
      fireEvent.click(button('Edit', row(SAFE_BIG.title)));
      fireEvent.change(within(dialog('Edit idea')).getByTestId('idea-category'), { target: { value: 'c:Education' } });
      fireEvent.click(button('Save', dialog('Edit idea')));
      expect((await screen.findByTestId('ideas-message')).textContent).toContain('Renamed the feature in 2 requirements too.');
    });

    it('a bad new name on an idea with a category leaves the category it had', async () => {
      view();
      await waitFor(() => expect(rows()).toHaveLength(5));
      open(SAFE_BIG.title);
      fireEvent.click(button('Edit', row(SAFE_BIG.title)));
      const d = dialog('Edit idea');
      fireEvent.change(within(d).getByTestId('idea-category'), { target: { value: 'new' } });
      fireEvent.change(within(d).getByTestId('idea-category-new'), { target: { value: 'Up' } });
      expect((within(d).getByRole('textbox', { name: 'Idea title' }) as HTMLInputElement).value).toBe('Up · 4. Hard fuel stop');
      fireEvent.change(within(d).getByTestId('idea-category-new'), { target: { value: 'Up:' } });
      expect((within(d).getByRole('textbox', { name: 'Idea title' }) as HTMLInputElement).value).toBe(SAFE_BIG.title);
    });

    it('a link note and a hidden note both show', async () => {
      onChange = () => ({ ...disk, note: 'Renamed the feature in 1 requirement too.' });
      view();
      await waitFor(() => expect(rows()).toHaveLength(5));
      pick('ideas-category', 'c:Safety');
      open(SAFE_BIG.title);
      fireEvent.click(button('Edit', row(SAFE_BIG.title)));
      fireEvent.change(within(dialog('Edit idea')).getByTestId('idea-category'), { target: { value: 'c:Education' } });
      fireEvent.click(button('Save', dialog('Edit idea')));
      const said = (await screen.findByTestId('ideas-message')).textContent;
      expect(said).toContain('Renamed the feature in 1 requirement too.');
      expect(said).toContain("isn't in this category");
    });

    it('Edit shows the idea\'s category and keeps its number when the category changes', async () => {
      view();
      await waitFor(() => expect(rows()).toHaveLength(5));
      open(SAFE_BIG.title);
      fireEvent.click(button('Edit', row(SAFE_BIG.title)));
      const d = dialog('Edit idea');
      const field = within(d).getByTestId('idea-category') as HTMLSelectElement;
      expect(field.value).toBe('c:Safety');
      fireEvent.change(field, { target: { value: 'c:Education' } });
      expect((within(d).getByRole('textbox', { name: 'Idea title' }) as HTMLInputElement).value).toBe('Education · 4. Hard fuel stop');
      fireEvent.click(button('Cancel', d));
      expect(posts()).toEqual([]);
    });
  });

  it('his ideas in order, numbered, each with its note line; Claude\'s suggestions in a group of their own; details fold open on a click', async () => {
    view();
    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(shown('mine')).toEqual(['Drag a window to the other monitor', 'Dark mode for the board', 'Read aloud faster']);
    expect(shown('suggested')).toEqual(['Shortcut for Add window', 'Plan meter on the tab']);
    expect(within(screen.getByTestId('ideas-suggestions')).getAllByTestId('idea')).toHaveLength(2);
    expect(within(row(DRAG.title)).getByTestId('idea-toggle').textContent).toBe('1.Drag a window to the other monitorAdded 2026-10-13 by the owner · about 2 to 3 hours');
    expect(within(row(SPEECH.title)).getByTestId('idea-toggle').textContent).toBe('3.Read aloud faster');
    expect(within(row(SHORTCUT.title)).getByTestId('idea-note').textContent).toBe('Suggested 2026-10-13 by Claude · about 30 minutes');
    expect(screen.getByTestId('ideas-count').textContent).toBe('3 ideas · 2 suggestions from Claude');
    expect(screen.getByTestId('ideas-path').textContent).toBe(`Saved in ${FILE}`);
    // Folded until clicked; several can be open at once.
    expect(screen.queryAllByTestId('idea-details')).toHaveLength(0);
    open(DRAG.title);
    open(SHORTCUT.title);
    expect(within(row(DRAG.title)).getByTestId('rich-text').textContent).toBe('Today a window moves with its menu › Move to.\nDocking there: about 1 hour more.');
    expect(within(row(DRAG.title)).getByTestId('idea-toggle').getAttribute('aria-expanded')).toBe('true');
    expect(within(row(DRAG.title)).getAllByRole('button').map((b) => b.textContent || b.getAttribute('aria-label'))).toEqual(['1.Drag a window to the other monitorAdded 2026-10-13 by the owner · about 2 to 3 hours', 'Move up', 'Move down', 'Send to Claude', 'Edit', 'Remove']);
    expect(within(row(SHORTCUT.title)).getAllByRole('button').map((b) => b.textContent)).toEqual(['Shortcut for Add windowSuggested 2026-10-13 by Claude · about 30 minutes', 'Keep', 'Drop', 'Send to Claude']);
    open(DARK.title);
    expect(within(row(DARK.title)).getByText('No details.')).toBeTruthy();
    open(DRAG.title);
    expect(within(row(DRAG.title)).queryByTestId('idea-details')).toBeNull();
  });

  it('says these ideas are also the Idea column of the Plan window, and Open Plan shows that window', async () => {
    ensured.length = 0;
    view();
    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(screen.getByTestId('ideas-plan-line').textContent).toContain('These ideas are also the Idea column of the Plan window.');
    fireEvent.click(button('Open Plan'));
    await waitFor(() => expect(ensured).toEqual(['plan']));
  });

  it('Open Plan that cannot load says so in the window instead of doing nothing', async () => {
    ensureFails = true;
    try {
      view();
      await waitFor(() => expect(rows()).toHaveLength(5));
      fireEvent.click(button('Open Plan'));
      expect((await screen.findByTestId('ideas-message')).textContent).toContain("The Plan window couldn't be opened: chunk failed to load");
    } finally { ensureFails = false; }
  });

  it('the empty state says what the window is for and that Claude can add ideas too', async () => {
    disk = state([], [], { exists: false, hash: null });
    view();
    const empty = await screen.findByTestId('ideas-empty');
    expect(empty.textContent).toContain('No future ideas yet');
    expect(empty.textContent).toContain('This window keeps your list of ideas for this project: things you might want built later, the one you want most at the top. Add one with Add idea.');
    expect(empty.textContent).toContain("Claude can add ideas too. Its suggestions show here, under Claude's suggestions, until you keep or drop them.");
    expect(screen.getByTestId('ideas-path').textContent).toBe(`Saved in ${FILE} (made when the first idea is added)`);
    expect(screen.getByTestId('ideas-count').textContent).toBe('0 ideas');
    // Only suggestions: his list says how to start it.
    cleanup();
    disk = state([], [SHORTCUT]);
    view();
    expect(await screen.findByText("Your list is empty. Add an idea, or keep one of Claude's suggestions below.")).toBeTruthy();
    expect(screen.queryByTestId('ideas-empty')).toBeNull();
  });

  it('Add idea: title, details and size go to the server, and the list it answers shows; no title, no Add; a refusal stays in the dialog', async () => {
    onChange = (op, b) => {
      if (b.title === 'Refused') throw new ApiError(400, 'The size can be at most 80 characters.');
      disk = state([...disk.mine, idea(String(b.title), { note: 'Added 2026-10-13 by the owner · about an hour', size: 'about an hour', details: String(b.details) })], disk.suggested, { hash: 'h2' });
      return disk;
    };
    view();
    await waitFor(() => expect(rows()).toHaveLength(5));
    fireEvent.click(button('Add idea'));
    const d = dialog('Add idea');
    expect(button('Add', d).disabled).toBe(true);
    fireEvent.change(within(d).getByRole('textbox', { name: 'Idea title' }), { target: { value: '  Brainstorm window  ' } });
    fireEvent.change(within(d).getByRole('textbox', { name: 'Idea details' }), { target: { value: 'Ideas from a helper.\nTwice a week.' } });
    fireEvent.change(within(d).getByRole('textbox', { name: 'Idea size' }), { target: { value: ' about an hour ' } });
    fireEvent.click(button('Add', d));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posts()).toEqual([{ path: '/api/ideas/add', body: { project: PROJECT, title: 'Brainstorm window', details: 'Ideas from a helper.\nTwice a week.', size: 'about an hour' } }]);
    expect(shown('mine')).toEqual([DRAG.title, DARK.title, SPEECH.title, 'Brainstorm window']);
    expect(screen.getByTestId('ideas-count').textContent).toBe('4 ideas · 2 suggestions from Claude');

    fireEvent.click(button('Add idea'));
    fireEvent.change(within(dialog('Add idea')).getByRole('textbox', { name: 'Idea title' }), { target: { value: 'Refused' } });
    fireEvent.keyDown(within(dialog('Add idea')).getByRole('textbox', { name: 'Idea title' }), { key: 'Enter' });
    expect(await within(dialog('Add idea')).findByText('The size can be at most 80 characters.')).toBeTruthy();
    expect((within(dialog('Add idea')).getByRole('textbox', { name: 'Idea title' }) as HTMLInputElement).value).toBe('Refused');
    fireEvent.click(button('Cancel', dialog('Add idea')));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Edit opens with the idea as it is and saves to exactly that idea (its group, place and key)', async () => {
    onChange = (op, b) => { disk = state([DRAG, { ...DARK, key: 'k-new', title: String(b.title), details: String(b.details), size: String(b.size) }, SPEECH], disk.suggested, { hash: 'h2' }); return disk; };
    view();
    await waitFor(() => expect(rows()).toHaveLength(5));
    open(DRAG.title);
    fireEvent.click(button('Edit', row(DRAG.title)));
    const d = dialog('Edit idea');
    expect((within(d).getByRole('textbox', { name: 'Idea title' }) as HTMLInputElement).value).toBe(DRAG.title);
    expect((within(d).getByRole('textbox', { name: 'Idea details' }) as HTMLTextAreaElement).value).toBe(DRAG.details);
    expect((within(d).getByRole('textbox', { name: 'Idea size' }) as HTMLInputElement).value).toBe('about 2 to 3 hours');
    fireEvent.click(button('Cancel', d));
    open(DARK.title);
    fireEvent.click(button('Edit', row(DARK.title)));
    fireEvent.change(within(dialog('Edit idea')).getByRole('textbox', { name: 'Idea title' }), { target: { value: 'Dark mode everywhere' } });
    fireEvent.click(button('Save', dialog('Edit idea')));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posts()).toEqual([{ path: '/api/ideas/edit', body: { project: PROJECT, at: { group: 'mine', index: 1, key: 'k-Dark mode for the board' }, title: 'Dark mode everywhere', details: '', size: '' } }]);
    expect(shown('mine')).toEqual([DRAG.title, 'Dark mode everywhere', SPEECH.title]);
  });

  it('an edit that clashes with a change on disk keeps what the owner typed: Save puts it over the new version, Load theirs shows it; a gone idea is added anew', async () => {
    const theirs = { ...DARK, key: 'k-theirs', details: 'Claude added this.' };
    let edits = 0;
    onChange = (op, b) => {
      if (op === 'edit' && edits++ === 0) { disk = state([DRAG, theirs, SPEECH], disk.suggested, { hash: 'h2' }); throw new ApiError(409, 'That idea changed or moved on disk meanwhile'); }
      if (op === 'edit') { disk = state([DRAG, { ...theirs, key: 'k-mine', title: String(b.title), details: String(b.details) }, SPEECH], disk.suggested, { hash: 'h3' }); return disk; }
      disk = state([...disk.mine, idea(String(b.title))], disk.suggested, { hash: 'h4' });
      return disk;
    };
    view();
    await waitFor(() => expect(rows()).toHaveLength(5));
    open(DARK.title);
    fireEvent.click(button('Edit', row(DARK.title)));
    const title = () => within(dialog('Edit idea')).getByRole('textbox', { name: 'Idea title' }) as HTMLInputElement;
    const details = () => within(dialog('Edit idea')).getByRole('textbox', { name: 'Idea details' }) as HTMLTextAreaElement;
    fireEvent.change(details(), { target: { value: 'My own words.' } });
    fireEvent.click(button('Save', dialog('Edit idea')));
    const clash = await within(dialog('Edit idea')).findByTestId('idea-clash');
    expect(clash.textContent).toContain('This idea changed or moved on disk while you were editing it (Claude may have edited the list). Save puts your version over it; Load theirs shows what is there now.');
    expect(details().value).toBe('My own words.'); // nothing the owner typed is lost
    fireEvent.click(button('Load theirs', clash));
    expect(details().value).toBe('Claude added this.');
    fireEvent.change(details(), { target: { value: 'Both: Claude added this. And mine.' } });
    fireEvent.click(button('Save', dialog('Edit idea')));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posts().map((c) => (c.body as { at: unknown }).at)).toEqual([{ group: 'mine', index: 1, key: 'k-Dark mode for the board' }, { group: 'mine', index: 1, key: 'k-theirs' }]);
    // Its details were open before the edit, and stay open on the saved version.
    expect(within(row(DARK.title)).getByTestId('rich-text').textContent).toBe('Both: Claude added this. And mine.');

    // Gone meanwhile (removed, or renamed on disk): the owner's text can be added as a new idea.
    edits = 0;
    calls.length = 0;
    fireEvent.click(button('Edit', row(DARK.title)));
    onChange = (op, b) => {
      if (op === 'edit') { disk = state([DRAG, SPEECH], disk.suggested, { hash: 'h5' }); throw new ApiError(409, 'gone'); }
      disk = state([...disk.mine, idea(String(b.title))], disk.suggested, { hash: 'h6' });
      return disk;
    };
    fireEvent.change(title(), { target: { value: 'Dark mode, my way' } });
    fireEvent.click(button('Save', dialog('Edit idea')));
    expect((await within(dialog('Edit idea')).findByTestId('idea-clash')).textContent).toContain("This idea was removed, renamed or copied on disk while you were editing it, so the window can't tell which idea to change. Your text is still here: Add as new idea puts it at the end of your list.");
    expect(within(dialog('Edit idea')).queryByRole('button', { name: 'Load theirs' })).toBeNull();
    fireEvent.click(button('Add as new idea', dialog('Edit idea')));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posts().map((c) => c.path)).toEqual(['/api/ideas/edit', '/api/ideas/add']);
    expect(shown('mine')).toEqual([DRAG.title, SPEECH.title, 'Dark mode, my way']);
  });

  it('Remove asks first: Cancel keeps it, Remove sends the idea\'s place', async () => {
    onChange = () => { disk = state([DRAG, SPEECH], disk.suggested, { hash: 'h2' }); return disk; };
    view();
    await waitFor(() => expect(rows()).toHaveLength(5));
    open(DARK.title);
    fireEvent.click(button('Remove', row(DARK.title)));
    const d = dialog('Remove idea');
    expect(within(d).getByText('Remove "Dark mode for the board"?')).toBeTruthy();
    expect(d.textContent).toContain(`It is taken out of the list (${FILE}). Undo, right after, puts it back, and earlier versions of the list are kept in .codeworks/ideas-history.`);
    fireEvent.click(button('Cancel', d));
    expect(posts()).toEqual([]);
    expect(shown('mine')).toHaveLength(3);
    fireEvent.click(button('Remove', row(DARK.title)));
    fireEvent.click(button('Remove', dialog('Remove idea')));
    await waitFor(() => expect(shown('mine')).toEqual([DRAG.title, SPEECH.title]));
    expect(posts()).toEqual([{ path: '/api/ideas/remove', body: { project: PROJECT, at: { group: 'mine', index: 1, key: 'k-Dark mode for the board' } } }]);
  });

  it('Move up and Move down send the idea\'s place; the first can\'t go up, the last can\'t go down; open details stay open', async () => {
    onChange = (op, b) => {
      const { dir } = b as { dir: string };
      disk = state(dir === 'up' ? [DARK, DRAG, SPEECH] : [DRAG, SPEECH, DARK], disk.suggested, { hash: `h-${dir}` });
      return disk;
    };
    view();
    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(button('Move up', row(DRAG.title)).disabled).toBe(true);
    expect(button('Move down', row(SPEECH.title)).disabled).toBe(true);
    open(DARK.title);
    fireEvent.click(button('Move up', row(DARK.title)));
    await waitFor(() => expect(shown('mine')).toEqual([DARK.title, DRAG.title, SPEECH.title]));
    expect(within(row(DARK.title)).getByTestId('idea-details')).toBeTruthy();
    expect(within(row(DARK.title)).getByTestId('idea-toggle').textContent).toMatch(/^1\./);
    fireEvent.click(button('Move down', row(DARK.title)));
    await waitFor(() => expect(shown('mine')).toEqual([DRAG.title, SPEECH.title, DARK.title]));
    expect(posts()).toEqual([
      { path: '/api/ideas/move', body: { project: PROJECT, at: { group: 'mine', index: 1, key: 'k-Dark mode for the board' }, dir: 'up' } },
      { path: '/api/ideas/move', body: { project: PROJECT, at: { group: 'mine', index: 0, key: 'k-Dark mode for the board' }, dir: 'down' } },
    ]);
  });

  it("Keep moves Claude's suggestion to the end of his list; Drop asks first", async () => {
    onChange = (op) => {
      if (op === 'keep') disk = state([...disk.mine, { ...SHORTCUT, key: 'k-kept', note: 'Suggested 2026-10-13 by Claude, kept 2026-10-13 · about 30 minutes' }], [METER], { hash: 'h2' });
      if (op === 'drop') disk = state(disk.mine, [], { hash: 'h3' });
      return disk;
    };
    view();
    await waitFor(() => expect(rows()).toHaveLength(5));
    fireEvent.click(button('Keep', row(SHORTCUT.title)));
    await waitFor(() => expect(shown('mine')).toEqual([DRAG.title, DARK.title, SPEECH.title, SHORTCUT.title]));
    expect(shown('suggested')).toEqual([METER.title]);
    expect(within(row(SHORTCUT.title)).getByTestId('idea-note').textContent).toBe('Suggested 2026-10-13 by Claude, kept 2026-10-13 · about 30 minutes');
    expect(screen.getByTestId('ideas-message').textContent).toContain('"Shortcut for Add window" is now last in your list.');
    fireEvent.click(button('Drop', row(METER.title)));
    const d = dialog('Drop suggestion');
    expect(within(d).getByText('Drop Claude\'s suggestion "Plan meter on the tab"?')).toBeTruthy();
    fireEvent.click(button('Cancel', d));
    expect(shown('suggested')).toEqual([METER.title]);
    fireEvent.click(button('Drop', row(METER.title)));
    fireEvent.click(button('Drop', dialog('Drop suggestion')));
    await waitFor(() => expect(screen.queryByTestId('ideas-suggestions')).toBeNull());
    expect(posts()).toEqual([
      { path: '/api/ideas/keep', body: { project: PROJECT, at: { group: 'suggested', index: 0, key: 'k-Shortcut for Add window' } } },
      { path: '/api/ideas/drop', body: { project: PROJECT, at: { group: 'suggested', index: 0, key: 'k-Plan meter on the tab' } } },
    ]);
  });

  it('a change refused because the list changed on disk reloads the list and says so; nothing else happens', async () => {
    onChange = () => { disk = state([SPEECH, DRAG, DARK], disk.suggested, { hash: 'h2' }); throw new ApiError(409, 'That idea changed or moved on disk meanwhile'); };
    view();
    await waitFor(() => expect(rows()).toHaveLength(5));
    fireEvent.click(button('Move down', row(DRAG.title)));
    await waitFor(() => expect(shown('mine')).toEqual([SPEECH.title, DRAG.title, DARK.title]));
    expect(screen.getByTestId('ideas-message').textContent).toContain("The list changed on disk meanwhile (Claude may have edited it), so that wasn't done. This is the list as it is now: try again if you still want to.");
    expect(posts()).toHaveLength(1);
  });

  it('Send to Claude puts the title and details in the Conversation message box, and sends nothing', async () => {
    const inserted: string[] = [];
    const heard = (e: Event) => inserted.push((e as CustomEvent<{ text: string }>).detail.text);
    window.addEventListener('cw-insert', heard);
    try {
      render(wrap(createElement(Composer, { session: SESSION }), createElement(FutureIdeasView, { session: SESSION, project: PROJECT })));
      await waitFor(() => expect(rows()).toHaveLength(5));
      open(DRAG.title);
      fireEvent.click(button('Send to Claude', row(DRAG.title)));
      const text = "Let's work on this idea from Future ideas: Drag a window to the other monitor\n\nToday a window moves with its menu › Move to.\nDocking there: about 1 hour more.";
      await waitFor(() => expect(inserted).toEqual([text]));
      const box = screen.getAllByRole('textbox').find((t) => t.tagName === 'TEXTAREA') as HTMLTextAreaElement;
      await waitFor(() => expect(box.value).toBe(text));
      expect(screen.getByTestId('ideas-message').textContent).toContain('The idea is in your message box (Conversation window). Add anything and press Send.');
      // Not sent: nothing was typed or sent to the session, and an idea without details is the title alone.
      expect(calls.filter((c) => c.path.includes('/api/sessions/') && (c.body !== undefined || /\/(input|keys|send)$/.test(c.path)))).toEqual([]);
      open(DARK.title);
      fireEvent.click(button('Send to Claude', row(DARK.title)));
      await waitFor(() => expect(inserted[1]).toBe("Let's work on this idea from Future ideas: Dark mode for the board"));
    } finally { window.removeEventListener('cw-insert', heard); }
  });

  it('Send to Claude without a Conversation window types it into Claude\'s input line, unsent', async () => {
    useWorkbook.setState({ sheets: [{ sessionId: 'S1', tmux: 'cw-test-1', cwd: PROJECT, layout: { cols: [{ id: 'c', size: 100, windows: [{ id: 'fi', view: 'ideas', size: 100, scale: 1 }] }] } }], active: 'S1' });
    view();
    await waitFor(() => expect(rows()).toHaveLength(5));
    open(SHORTCUT.title);
    fireEvent.click(button('Send to Claude', row(SHORTCUT.title)));
    await waitFor(() => expect(calls.filter((c) => c.path.includes('/input'))).toEqual([{ path: '/api/sessions/cw-test-1/input', body: { text: "Let's work on this idea from Future ideas: Shortcut for Add window\n\nCtrl+Shift+N.", submit: false } }]));
    expect(screen.getByTestId('ideas-message').textContent).toContain("The idea was typed into Claude's input line in the terminal (not sent).");
  });

  it('sections the window doesn\'t show are named, so nothing in the file is a surprise', async () => {
    disk = state([DRAG], [], { other: ['Done', 'Parked'] });
    view();
    expect((await screen.findByTestId('ideas-other')).textContent).toBe("The file also has sections this window doesn't show (Done, Parked); they stay as written.");
    // Many of them: the first ten are named, the rest counted.
    cleanup();
    disk = state([DRAG], [], { other: Array.from({ length: 13 }, (_, i) => `S${i + 1}`) });
    view();
    expect((await screen.findByTestId('ideas-other')).textContent).toBe("The file also has sections this window doesn't show (S1, S2, S3, S4, S5, S6, S7, S8, S9, S10 and 3 more); they stay as written.");
  });

  it('after Remove or Drop, Undo puts the list back as it was; if the list changed since, it says so and nothing changes', async () => {
    onChange = (op, b) => {
      if (op === 'remove') { disk = state([DRAG, SPEECH], disk.suggested, { hash: 'h2', undo: 'v-before-remove' }); return disk; }
      if (op === 'drop') { disk = state(disk.mine, [SHORTCUT], { hash: 'h4', undo: 'v-before-drop' }); return disk; }
      if (op === 'undo' && b.version === 'v-before-remove') { disk = state([DRAG, DARK, SPEECH], [SHORTCUT, METER], { hash: 'h3' }); return disk; }
      throw new ApiError(409, "The list changed on disk since (Claude may have edited it), so that wasn't undone. This is the list as it is now.");
    };
    view();
    await waitFor(() => expect(rows()).toHaveLength(5));
    open(DARK.title);
    fireEvent.click(button('Remove', row(DARK.title)));
    fireEvent.click(button('Remove', dialog('Remove idea')));
    await waitFor(() => expect(shown('mine')).toEqual([DRAG.title, SPEECH.title]));
    const note = screen.getByTestId('ideas-undo');
    expect(note.textContent).toContain('Removed "Dark mode for the board".');
    fireEvent.click(button('Undo', note));
    await waitFor(() => expect(shown('mine')).toEqual([DRAG.title, DARK.title, SPEECH.title]));
    expect(screen.getByTestId('ideas-message').textContent).toContain('Undone: the list is as it was before.');
    expect(screen.queryByTestId('ideas-undo')).toBeNull();
    // Drop, then Claude edits the list before Undo: the server refuses, and the window says why.
    fireEvent.click(button('Drop', row(METER.title)));
    fireEvent.click(button('Drop', dialog('Drop suggestion')));
    await waitFor(() => expect(shown('suggested')).toEqual([SHORTCUT.title]));
    expect(screen.getByTestId('ideas-undo').textContent).toContain('Dropped Claude\'s suggestion "Plan meter on the tab".');
    fireEvent.click(button('Undo', screen.getByTestId('ideas-undo')));
    await waitFor(() => expect(screen.getByTestId('ideas-message').textContent).toContain("so that wasn't undone"));
    expect(shown('suggested')).toEqual([SHORTCUT.title]);
    expect(posts().map((c) => [c.path, (c.body as { version?: string; hash?: string }).version, (c.body as { hash?: string }).hash])).toEqual([
      ['/api/ideas/remove', undefined, undefined], ['/api/ideas/undo', 'v-before-remove', 'h2'], ['/api/ideas/drop', undefined, undefined], ['/api/ideas/undo', 'v-before-drop', 'h4'],
    ]);
  });

  it("Move up and Move down keep the keyboard focus on the moved idea's arrow (on the other one at the top or the bottom)", async () => {
    onChange = (op, b) => {
      const { dir } = b as { dir: string };
      disk = state(dir === 'up' ? [DARK, DRAG, SPEECH] : [DRAG, DARK, SPEECH], disk.suggested, { hash: `h-${dir}` });
      return disk;
    };
    view();
    await waitFor(() => expect(rows()).toHaveLength(5));
    const up = button('Move up', row(DARK.title));
    up.focus();
    fireEvent.click(up);
    await waitFor(() => expect(shown('mine')).toEqual([DARK.title, DRAG.title, SPEECH.title]));
    // First now, so Move up is greyed out: Move down of the same idea has the focus.
    await waitFor(() => expect(document.activeElement).toBe(button('Move down', row(DARK.title))));
    fireEvent.click(document.activeElement!);
    await waitFor(() => expect(shown('mine')).toEqual([DRAG.title, DARK.title, SPEECH.title]));
    await waitFor(() => expect(document.activeElement).toBe(button('Move down', row(DARK.title))));
  });

  it("text in the file that isn't in an idea (a bullet list typed by hand) is never shown as an empty list: the window says what it is", async () => {
    disk = state([], [], { loose: { lines: 2, group: 'mine', first: '- Drag a window to the other monitor' } });
    view();
    const only = await screen.findByTestId('ideas-loose-only');
    expect(only.textContent).toContain('No ideas the window can show');
    expect(only.textContent).toContain('2 lines in the list aren\'t ideas, so they don\'t show here: each idea starts with a "## " heading. The first, in your list: "- Drag a window to the other monitor". Ask Claude to make them ideas.');
    expect(screen.queryByTestId('ideas-empty')).toBeNull();
    cleanup();
    disk = state([DRAG], [], { loose: { lines: 1, group: 'suggested', first: 'Plan meter' } });
    view();
    expect((await screen.findByTestId('ideas-loose')).textContent).toBe('A line in the list isn\'t an idea, so it doesn\'t show here: each idea starts with a "## " heading. The first, under Claude\'s suggestions: "Plan meter". Ask Claude to make it an idea.');
  });

  it('a first read that fails is tried again every few seconds while the page shows, and at once with Try again', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let fail = 2;
    const plain = handler;
    handler = (p, o) => { if (p === LIST && fail-- > 0) throw new ApiError(502, 'Bad Gateway'); return plain(p, o); };
    view();
    expect(await screen.findByText("Couldn't read the list: Bad Gateway. It is tried again every few seconds.")).toBeTruthy();
    expect(button('Add idea').disabled).toBe(true);
    fireEvent.click(button('Try again')); // fails once more
    await waitFor(() => expect(calls.filter((c) => c.path === LIST)).toHaveLength(2));
    expect(rows()).toHaveLength(0);
    await act(async () => { vi.advanceTimersByTime(POLL_MS); });
    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(calls.filter((c) => c.path === LIST)).toHaveLength(3);
    expect(button('Add idea').disabled).toBe(false);
  });

  it('an edit whose idea went meanwhile never lands on another idea with the same title: it is offered as a new idea', async () => {
    const board = idea('Dark mode', { key: 'k-board', note: 'Added 2026-10-12 by the owner', added: '2026-10-12', details: 'the board' });
    const menus = idea('Dark mode', { key: 'k-menus', note: 'Added 2026-10-13 by the owner', added: '2026-10-13', details: 'the menus' });
    disk = state([board, menus]);
    onChange = (op, b) => {
      if (op === 'edit') { disk = state([board], [], { hash: 'h2' }); throw new ApiError(409, 'That idea changed or moved on disk meanwhile'); }
      disk = state([...disk.mine, idea(String(b.title), { key: 'k-new', details: String(b.details) })], [], { hash: 'h3' });
      return disk;
    };
    view();
    await waitFor(() => expect(rows()).toHaveLength(2));
    const second = rows('mine')[1];
    fireEvent.click(within(second).getByTestId('idea-toggle'));
    fireEvent.click(button('Edit', second));
    fireEvent.change(within(dialog('Edit idea')).getByRole('textbox', { name: 'Idea details' }), { target: { value: 'the menus, and the tabs' } });
    fireEvent.click(button('Save', dialog('Edit idea')));
    expect((await within(dialog('Edit idea')).findByTestId('idea-clash')).textContent).toContain("so the window can't tell which idea to change");
    fireEvent.click(button('Add as new idea', dialog('Edit idea')));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posts().map((c) => c.path)).toEqual(['/api/ideas/edit', '/api/ideas/add']);
    expect(disk.mine.map((i) => i.details)).toEqual(['the board', 'the menus, and the tabs']);
  });

  // The final review: a change the server refuses because it would hide other ideas (a block opened by hand in the
  // file and never closed) changed nothing, so there is nothing to undo: the window says so in the server's words.
  const HIDES = 'That change would hide other ideas, so nothing was changed: a code block (```) in the file was opened by hand and never closed, at line 4, in the idea "Drag a window to the other monitor" ("```sh"). Close it in the file (or ask Claude to), then try again.';

  it('a Move or Keep the server refuses (it would hide other ideas) says why in plain words, offers no Undo of its own, and leaves the list as it is', async () => {
    onChange = (op) => {
      if (op === 'remove') { disk = state([DRAG, SPEECH], disk.suggested, { hash: 'h2', undo: 'v-before-remove' }); return disk; }
      throw new ApiError(400, HIDES);
    };
    view();
    await waitFor(() => expect(rows()).toHaveLength(5));
    // The refused change has nothing to undo; the Undo of a Remove just before stays apart from it.
    open(DARK.title);
    fireEvent.click(button('Remove', row(DARK.title)));
    fireEvent.click(button('Remove', dialog('Remove idea')));
    await waitFor(() => expect(screen.queryByTestId('ideas-undo')).toBeTruthy());
    fireEvent.click(button('Move down', row(DRAG.title)));
    await waitFor(() => expect(screen.getByTestId('ideas-message').textContent).toContain(HIDES));
    const note = screen.getByTestId('ideas-message');
    expect(note.textContent).not.toContain("That didn't work");
    expect(within(note).queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(screen.getByTestId('ideas-undo').textContent).toContain('Removed "Dark mode for the board".');
    expect(shown('mine')).toEqual([DRAG.title, SPEECH.title]);
    fireEvent.click(button('Keep', row(SHORTCUT.title)));
    await waitFor(() => expect(posts().map((c) => c.path)).toEqual(['/api/ideas/remove', '/api/ideas/move', '/api/ideas/keep']));
    expect(screen.getByTestId('ideas-message').textContent).toContain(HIDES);
    expect(shown('suggested')).toEqual([SHORTCUT.title, METER.title]);
    // It stays until dismissed, as warnings do.
    fireEvent.click(button('Dismiss', screen.getByTestId('ideas-message')));
    expect(screen.queryByTestId('ideas-message')).toBeNull();
  });

  it('an Add or Edit the server refuses keeps the dialog open with his text, the reason above the fields', async () => {
    onChange = () => { throw new ApiError(400, HIDES); };
    view();
    await waitFor(() => expect(rows()).toHaveLength(5));
    fireEvent.click(button('Add idea'));
    const d = dialog('Add idea');
    fireEvent.change(within(d).getByRole('textbox', { name: 'Idea title' }), { target: { value: 'Run the tests' } });
    fireEvent.change(within(d).getByRole('textbox', { name: 'Idea details' }), { target: { value: 'Command:\n```\nnpm test\n```' } });
    fireEvent.click(button('Add', d));
    expect((await within(dialog('Add idea')).findByTestId('idea-error')).textContent).toBe(HIDES);
    expect((within(dialog('Add idea')).getByRole('textbox', { name: 'Idea details' }) as HTMLTextAreaElement).value).toBe('Command:\n```\nnpm test\n```');
    expect(shown('mine')).toEqual([DRAG.title, DARK.title, SPEECH.title]);
    fireEvent.click(button('Cancel', dialog('Add idea')));
    open(DARK.title);
    fireEvent.click(button('Edit', row(DARK.title)));
    fireEvent.change(within(dialog('Edit idea')).getByRole('textbox', { name: 'Idea details' }), { target: { value: 'Settings --> Display' } });
    fireEvent.click(button('Save', dialog('Edit idea')));
    expect((await within(dialog('Edit idea')).findByTestId('idea-error')).textContent).toBe(HIDES);
    expect(within(dialog('Edit idea')).queryByTestId('idea-clash')).toBeNull();
    expect(posts().map((c) => c.path)).toEqual(['/api/ideas/add', '/api/ideas/edit']);
  });

  // The review of r2: Undo wasn't tied to the list it was for. After a Remove, a Move, Add or Edit of his that went
  // through left "Removed … [Undo]" showing, whose Undo sent the old hash and got a 409 blaming Claude for his own
  // change; and a refused change (nothing written) replaced the note, throwing away an Undo that would still work.
  const undoButton = () => screen.queryByRole('button', { name: 'Undo' });

  it('Undo ends as soon as the list is no longer the one the Remove or Drop left: after a Move, Add or Edit of his that goes through, or a change on disk', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let n = 1;
    const next = (mine: Idea[], suggested: Idea[], undo?: string) => { disk = state(mine, suggested, { hash: `h${++n}`, ...(undo ? { undo } : {}) }); return disk; };
    const aim = (b: Record<string, unknown>) => b.at as { index: number; key: string };
    onChange = (op, b) => {
      if (op === 'remove') return next(disk.mine.filter((i) => i.key !== aim(b).key), disk.suggested, `v-${n}`);
      if (op === 'drop') return next(disk.mine, disk.suggested.filter((i) => i.key !== aim(b).key), `v-${n}`);
      if (op === 'move') return next([...disk.mine].reverse(), disk.suggested);
      if (op === 'add') return next([...disk.mine, idea(String(b.title))], disk.suggested);
      if (op === 'edit') return next(disk.mine.map((i, k) => (k === aim(b).index ? { ...i, key: `k-${String(b.title)}`, title: String(b.title) } : i)), disk.suggested);
      throw new ApiError(409, "The list changed on disk since (Claude may have edited it), so that wasn't undone. This is the list as it is now.");
    };
    view();
    await waitFor(() => expect(rows()).toHaveLength(5));
    // Remove, then a Move.
    open(DARK.title);
    fireEvent.click(button('Remove', row(DARK.title)));
    fireEvent.click(button('Remove', dialog('Remove idea')));
    await waitFor(() => expect(undoButton()).toBeTruthy());
    fireEvent.click(button('Move down', row(DRAG.title)));
    await waitFor(() => expect(shown('mine')).toEqual([SPEECH.title, DRAG.title]));
    expect(undoButton()).toBeNull();
    // Drop, then an Add.
    fireEvent.click(button('Drop', row(METER.title)));
    fireEvent.click(button('Drop', dialog('Drop suggestion')));
    await waitFor(() => expect(undoButton()).toBeTruthy());
    fireEvent.click(button('Add idea'));
    fireEvent.change(within(dialog('Add idea')).getByRole('textbox', { name: 'Idea title' }), { target: { value: 'New one' } });
    fireEvent.click(button('Add', dialog('Add idea')));
    await waitFor(() => expect(shown('mine')).toEqual([SPEECH.title, DRAG.title, 'New one']));
    expect(undoButton()).toBeNull();
    // Drop, then an Edit.
    fireEvent.click(button('Drop', row(SHORTCUT.title)));
    fireEvent.click(button('Drop', dialog('Drop suggestion')));
    await waitFor(() => expect(undoButton()).toBeTruthy());
    open(DRAG.title);
    fireEvent.click(button('Edit', row(DRAG.title)));
    fireEvent.change(within(dialog('Edit idea')).getByRole('textbox', { name: 'Idea title' }), { target: { value: 'Drag it' } });
    fireEvent.click(button('Save', dialog('Edit idea')));
    await waitFor(() => expect(shown('mine')).toEqual([SPEECH.title, 'Drag it', 'New one']));
    expect(undoButton()).toBeNull();
    // Remove, then Claude changes the file: the next check shows it, and the Undo goes.
    open('New one');
    fireEvent.click(button('Remove', row('New one')));
    fireEvent.click(button('Remove', dialog('Remove idea')));
    await waitFor(() => expect(undoButton()).toBeTruthy());
    disk = state([SPEECH, { ...DRAG, key: 'k-claude', title: 'Drag it' }], [], { hash: 'h-claude' });
    await act(async () => { vi.advanceTimersByTime(POLL_MS); });
    await waitFor(() => expect(screen.getByTestId('ideas-message').textContent).toContain('The list changed on disk'));
    expect(undoButton()).toBeNull();
    expect(posts().map((c) => c.path)).toEqual(['/api/ideas/remove', '/api/ideas/move', '/api/ideas/drop', '/api/ideas/add', '/api/ideas/drop', '/api/ideas/edit', '/api/ideas/remove']);
  });

  it('a refused change (400, nothing written) keeps the Undo of a Remove just before, and that Undo still puts the list back', async () => {
    onChange = (op) => {
      if (op === 'remove') { disk = state([DRAG, SPEECH], disk.suggested, { hash: 'h2', undo: 'v-before-remove' }); return disk; }
      if (op === 'undo') { disk = state([DRAG, DARK, SPEECH], disk.suggested, { hash: 'h3' }); return disk; }
      throw new ApiError(400, HIDES);
    };
    view();
    await waitFor(() => expect(rows()).toHaveLength(5));
    open(DARK.title);
    fireEvent.click(button('Remove', row(DARK.title)));
    fireEvent.click(button('Remove', dialog('Remove idea')));
    await waitFor(() => expect(undoButton()).toBeTruthy());
    fireEvent.click(button('Keep', row(SHORTCUT.title)));
    await waitFor(() => expect(screen.getByTestId('ideas-message').textContent).toContain(HIDES));
    fireEvent.click(button('Undo'));
    await waitFor(() => expect(shown('mine')).toEqual([DRAG.title, DARK.title, SPEECH.title]));
    expect(screen.getByTestId('ideas-message').textContent).toContain('Undone: the list is as it was before.');
    expect(posts().map((c) => [c.path, (c.body as { version?: string }).version, (c.body as { hash?: string }).hash])).toEqual([
      ['/api/ideas/remove', undefined, undefined], ['/api/ideas/keep', undefined, undefined], ['/api/ideas/undo', 'v-before-remove', 'h2'],
    ]);
  });

  // The review of r2: a 400 didn't read the list again (a 409 does), so right after Claude wrote a block left open, the
  // list shown lacked the line the refusal names, and the next check replaced the refusal with "The list changed on
  // disk", which then cleared itself.
  it('a refusal reads the list again before it is said, and stays until dismissed: the list catching up with the file later never replaces it', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    onChange = () => { throw new ApiError(400, HIDES); };
    view();
    await waitFor(() => expect(rows()).toHaveLength(5));
    // Claude leaves a "```sh" open in the first idea; before the window's next check, the owner moves that idea.
    const stray = { ...DRAG, key: 'k-drag-stray', details: `${DRAG.details}\n\`\`\`sh` };
    disk = state([stray, DARK, SPEECH], [SHORTCUT, METER], { hash: 'h2', stray: { line: 4, idea: DRAG.title, kind: 'code', text: '```sh', count: 1 } });
    fireEvent.click(button('Move down', row(DRAG.title)));
    await waitFor(() => expect(screen.getByTestId('ideas-message').textContent).toContain(HIDES));
    const moved = calls.findIndex((c) => c.path === '/api/ideas/move');
    expect(calls.slice(moved + 1).filter((c) => c.path === LIST)).toHaveLength(1);
    open(DRAG.title);
    expect(within(row(DRAG.title)).getByTestId('rich-text').textContent).toContain('```sh'); // the line it names shows
    // The next check finds the list as shown: nothing is said.
    await act(async () => { vi.advanceTimersByTime(POLL_MS); });
    await waitFor(() => expect(calls.filter((c) => c.path === HASH)).toHaveLength(1));
    expect(screen.getByTestId('ideas-message').textContent).toContain(HIDES);
    // Claude changes the file again: the list shows it, and the refusal stays (a warning stays until dismissed).
    disk = state([stray, DARK], [SHORTCUT, METER], { hash: 'h3' });
    await act(async () => { vi.advanceTimersByTime(POLL_MS); });
    await waitFor(() => expect(shown('mine')).toEqual([DRAG.title, DARK.title]));
    expect(screen.getByTestId('ideas-message').textContent).toContain(HIDES);
    expect(screen.getByTestId('ideas-message').textContent).not.toContain('changed on disk');
  });

  // The review of r3: no test held these two.
  it('an Add or Edit refused in its dialog reads the list again too, before the reason shows above the fields', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    onChange = () => { throw new ApiError(400, HIDES); };
    /** How many times the list was read after the last call to `path`. */
    const readsAfter = (path: string) => calls.slice(calls.map((c) => c.path).lastIndexOf(path) + 1).filter((c) => c.path === LIST).length;
    view();
    await waitFor(() => expect(rows()).toHaveLength(5));
    // Claude leaves a "```sh" open in the first idea; before the window's next check, the owner adds an idea.
    const stray = { ...DRAG, key: 'k-drag-stray', details: `${DRAG.details}\n\`\`\`sh` };
    disk = state([stray, DARK, SPEECH], [SHORTCUT, METER], { hash: 'h2' });
    fireEvent.click(button('Add idea'));
    fireEvent.change(within(dialog('Add idea')).getByRole('textbox', { name: 'Idea title' }), { target: { value: 'Run the tests' } });
    fireEvent.click(button('Add', dialog('Add idea')));
    expect((await within(dialog('Add idea')).findByTestId('idea-error')).textContent).toBe(HIDES);
    expect(readsAfter('/api/ideas/add')).toBe(1);
    fireEvent.click(button('Cancel', dialog('Add idea')));
    open(DRAG.title);
    expect(within(row(DRAG.title)).getByTestId('rich-text').textContent).toContain('```sh'); // the line it names shows
    // The Edit dialog the same, after Claude changed the file again.
    disk = state([stray, DARK], [SHORTCUT, METER], { hash: 'h3' });
    fireEvent.click(button('Edit', row(DRAG.title)));
    fireEvent.change(within(dialog('Edit idea')).getByRole('textbox', { name: 'Idea details' }), { target: { value: 'Settings --> Display' } });
    fireEvent.click(button('Save', dialog('Edit idea')));
    expect((await within(dialog('Edit idea')).findByTestId('idea-error')).textContent).toBe(HIDES);
    expect(readsAfter('/api/ideas/edit')).toBe(1);
    expect(shown('mine')).toEqual([DRAG.title, DARK.title]);
    expect(posts().map((c) => c.path)).toEqual(['/api/ideas/add', '/api/ideas/edit']);
  });

  it('Undo is offered for 20 seconds from the Remove, then goes by itself; a refusal meanwhile neither ends nor restarts it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    /** Let the answers come in (every timer is fake here, so waitFor can't be used). */
    const flush = () => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
    const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    onChange = (op) => {
      if (op === 'remove') { disk = state([DRAG, SPEECH], disk.suggested, { hash: 'h2', undo: 'v-before-remove' }); return disk; }
      throw new ApiError(400, HIDES);
    };
    view();
    await flush();
    expect(rows()).toHaveLength(5);
    open(DARK.title);
    fireEvent.click(button('Remove', row(DARK.title)));
    fireEvent.click(button('Remove', dialog('Remove idea')));
    await flush();
    expect(screen.getByTestId('ideas-undo').textContent).toContain('Removed "Dark mode for the board".');
    await pass(10_000);
    fireEvent.click(button('Move down', row(DRAG.title)));
    await flush();
    expect(screen.getByTestId('ideas-message').textContent).toContain(HIDES);
    expect(screen.queryByTestId('ideas-undo')).toBeTruthy();
    await pass(9_999);
    expect(screen.queryByTestId('ideas-undo')).toBeTruthy();
    await pass(1);
    expect(screen.queryByTestId('ideas-undo')).toBeNull();
    expect(screen.getByTestId('ideas-message').textContent).toContain(HIDES); // a warning stays until dismissed
    expect(posts().map((c) => c.path)).toEqual(['/api/ideas/remove', '/api/ideas/move']);
  });
});

describe.skipIf(!reactDevBuild)('useIdeas', () => {
  it('checks the file every few seconds while the page shows, and reloads it only when it changed; tells the window then', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    /** Let the answers come in (the checks' own timers are fake; these aren't). */
    const settle = () => act(async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0)); });
    const tick = async (ms: number) => { await act(async () => { vi.advanceTimersByTime(ms); }); await settle(); };
    const told = vi.fn();
    const h = renderHook(() => useIdeas(PROJECT, { onDisk: told }));
    await settle();
    expect(h.result.current.data?.mine).toHaveLength(3);
    const reads = () => calls.filter((c) => c.path === LIST).length;
    const checks = () => calls.filter((c) => c.path === HASH).length;
    expect([reads(), checks()]).toEqual([1, 0]);
    await tick(POLL_MS);
    expect([reads(), checks()]).toEqual([1, 1]); // unchanged: not read again
    expect(told).not.toHaveBeenCalled();
    disk = state([DRAG], [SHORTCUT], { hash: 'h-claude' }); // Claude edited the file
    await tick(POLL_MS);
    expect(h.result.current.data?.mine).toHaveLength(1);
    expect([reads(), checks()]).toEqual([2, 2]);
    expect(told).toHaveBeenCalledTimes(1);
    // A page in the background doesn't check.
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await tick(POLL_MS * 3);
    expect(checks()).toBe(2);
    vis.mockRestore();
    // A change of this window's own isn't news from disk.
    await act(async () => { await h.result.current.change(async () => { disk = state([DRAG, DARK], [SHORTCUT], { hash: 'h-mine' }); return disk; }); });
    await tick(POLL_MS);
    expect(h.result.current.data?.mine).toHaveLength(2);
    expect(told).toHaveBeenCalledTimes(1);
    expect([reads(), checks()]).toEqual([2, 3]);
    h.unmount();
    await tick(POLL_MS * 2);
    expect(checks()).toBe(3); // a closed window stops checking
  });

  it('a list that grew past the limit on disk says so, and the window keeps showing what it last read', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const settle = () => act(async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0)); });
    const h = renderHook(() => useIdeas(PROJECT));
    await settle();
    expect(h.result.current.error).toBeFalsy();
    handler = () => { throw new ApiError(413, '.codeworks/ideas.md is not readable here (over 4 MB, or a linked file)'); };
    await act(async () => { vi.advanceTimersByTime(POLL_MS); });
    await settle();
    expect(h.result.current.error).toContain('over 4 MB');
    expect(h.result.current.data?.mine).toHaveLength(3);
    h.unmount();
  });

  it('a change that answers after the view moved to another project is never shown under it, and the new project is checked as usual', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const settle = () => act(async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0)); });
    const OTHER = `/api/ideas?project=${encodeURIComponent('/srv/www/b')}`;
    handler = (p) => (p === LIST ? disk : p === OTHER ? state([SPEECH], [], { hash: 'hb' }) : p === `${OTHER}&hashOnly=1` ? { hash: 'hb' } : {});
    const h = renderHook(({ project }) => useIdeas(project), { initialProps: { project: PROJECT } });
    await settle();
    let answer!: (v: IdeasState) => void;
    let sent!: Promise<IdeasState>;
    act(() => { sent = h.result.current.change(() => new Promise<IdeasState>((res) => { answer = res; })); });
    h.rerender({ project: '/srv/www/b' });
    await settle();
    expect(h.result.current.data?.mine.map((i) => i.title)).toEqual([SPEECH.title]);
    await act(async () => { answer(state([DARK], [], { hash: 'ha' })); await sent; });
    expect(h.result.current.data?.mine.map((i) => i.title)).toEqual([SPEECH.title]);
    await act(async () => { vi.advanceTimersByTime(POLL_MS); });
    await settle();
    expect(calls.filter((c) => c.path === `${OTHER}&hashOnly=1`)).toHaveLength(1);
    expect(h.result.current.data?.mine.map((i) => i.title)).toEqual([SPEECH.title]);
    h.unmount();
  });

  it('a read that comes back after a change was made is dropped; another project never shows the last one\'s list', async () => {
    const replies: Array<(v: unknown) => void> = [];
    handler = (p) => (p === LIST ? new Promise((res) => replies.push(res)) : p.startsWith('/api/ideas?project=') ? state([SPEECH], [], { hash: 'other' }) : disk);
    const h = renderHook(({ project }) => useIdeas(project), { initialProps: { project: PROJECT } });
    await waitFor(() => expect(replies).toHaveLength(1));
    await act(async () => { await h.result.current.change(async () => state([DARK], [], { hash: 'changed' })); });
    await act(async () => { replies[0](state([DRAG], [], { hash: 'old' })); });
    expect(h.result.current.data?.mine.map((i) => i.title)).toEqual([DARK.title]);
    h.rerender({ project: '/srv/www/other' });
    expect(h.result.current.data).toBeNull();
    await waitFor(() => expect(h.result.current.data?.mine.map((i) => i.title)).toEqual([SPEECH.title]));
    h.unmount();
  });
});
