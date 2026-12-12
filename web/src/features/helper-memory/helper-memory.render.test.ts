import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, configure } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { HelperMemoryReport } from './types';

// The Helper memory block: closed it reads nothing; open it lists folders; notes open on request; Clear asks first, lists
// what moves and sends the listing's token. Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/features/helper-memory
configure({ defaultHidden: true });

const calls = vi.hoisted(() => ({ list: [] as string[], posts: [] as unknown[], answer: null as unknown, fail: '', postStatus: 0, more: 0 }));
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (path: string, o?: { body?: unknown }) => {
    calls.list.push(path);
    if (o?.body) {
      calls.posts.push(o.body);
      if (calls.postStatus) throw new real.ApiError(calls.postStatus, 'The folder changed since you looked.');
      return { held: '/projects/held/x', from: '/projects/test/.claude/agent-memory/planner', restoreAs: 'planner', root: '/projects/test/.claude/agent-memory', warning: 'The copy is safe, but the original was only partly removed.' };
    }
    if (calls.fail) throw new Error(calls.fail);
    if (path.includes('/notes')) return { notes: [{ file: 'MEMORY.md', bytes: 5, text: 'hello' }, { file: 'k.md', bytes: 9, text: '', hidden: 'Hidden: this note looks like it holds a key or password.' }], more: calls.more };
    return calls.answer;
  }) };
});

const { HelperMemory } = await import('./HelperMemory');
const { feature } = await import('./index');
const SESSION = { id: 'S1', project: 'test', cwd: '/projects/test', status: 'idle', since: 0, activity: '', subagents: [] } as unknown as SessionView;
const wrap = (el: ReturnType<typeof createElement>) => createElement(FluentProvider, { theme: webLightTheme }, el);
const report = (): HelperMemoryReport => ({
  project: '/projects/test', roots: [], limits: { lines: 200, bytes: 25600 }, holdDays: 30, note: '',
  folders: [
    { scope: 'user', scopeText: 'every project (your own ~/.claude)', name: 'planner', files: ['MEMORY.md', 'a.md'], count: 2, bytes: 2048, links: 0, newest: 1700000000000, truncated: false, index: { lines: 300, bytes: 9000, longer: true }, defined: false, tracked: null, token: 'a'.repeat(40) },
    { scope: 'project', scopeText: 'this project, shared through git', name: 'reviewer', files: ['MEMORY.md'], count: 1, bytes: 10, links: 0, newest: 1700000000000, truncated: false, index: null, defined: true, tracked: 1, token: 'b'.repeat(40) },
  ],
});
beforeEach(() => { calls.list = []; calls.posts = []; calls.fail = ''; calls.postStatus = 0; calls.more = 0; calls.answer = report(); });
afterEach(cleanup);
const open = async () => {
  render(wrap(createElement(HelperMemory, { session: SESSION, project: '/projects/test' })));
  fireEvent.click(screen.getByRole('button', { name: /Helper memory/ }));
  await waitFor(() => screen.getByText('planner'));
};

describe('the Helper memory block', () => {
  it('is a rules.block slot entry; reads nothing while closed', () => {
    expect(feature.slots?.[0]).toMatchObject({ slot: 'rules.block', label: 'Helper memory' });
    render(wrap(createElement(HelperMemory, { session: SESSION, project: '/projects/test' })));
    expect(calls.list).toEqual([]);
  });
  it('lists the folders with reach, size and the longer-than-loaded warning', async () => {
    await open();
    expect(calls.list).toEqual(['/api/helper-memory?project=%2Fprojects%2Ftest']);
    expect(screen.getByText(/every project \(your own/)).toBeTruthy();
    expect(screen.getByText(/MEMORY.md is longer than the part Claude loads/)).toBeTruthy();
    expect(screen.getByText(/No helper with this name was found/)).toBeTruthy();
  });
  it('shows notes on request, with a hidden one as a plain line', async () => {
    await open();
    fireEvent.click(screen.getAllByRole('button', { name: 'Show notes' })[0]);
    await waitFor(() => screen.getByText('k.md'));
    expect(calls.list.some((p) => p.includes('/notes?') && p.includes('scope=user') && p.includes('name=planner'))).toBe(true);
  });
  it('says how many notes were left out when the folder has more than are shown', async () => {
    calls.more = 30;
    await open();
    fireEvent.click(screen.getAllByRole('button', { name: 'Show notes' })[0]);
    await waitFor(() => screen.getByText('k.md'));
    expect(screen.getByText(/and 30 more notes not shown/)).toBeTruthy();
  });
  it('counts links with files in "and N more" and names them in the move line', async () => {
    const r = report();
    r.folders[0] = { ...r.folders[0], files: ['a (a link)', 'b (a link)', 'c.md'], count: 3, links: 2 };
    calls.answer = r;
    await open();
    fireEvent.click(screen.getAllByRole('button', { name: 'Clear' })[0]);
    // 3 files and 2 links, 3 entries listed: 2 more are hidden.
    expect(screen.getByText(/and 2 more/)).toBeTruthy();
    expect(screen.getByText(/This moves 3 files and 2 links/)).toBeTruthy();
  });
  it('Clear asks first, lists what moves and the git warning, then sends the token; Cancel sends nothing', async () => {
    await open();
    fireEvent.click(screen.getAllByRole('button', { name: 'Clear' })[1]);
    expect(screen.getByText(/Git tracks 1 of these files/)).toBeTruthy();
    expect(screen.getByText(/kept 30 days/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(calls.posts).toEqual([]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Clear' })[0]);
    expect(screen.getByText(/in every project, not only this one/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Move it to the holding area' }));
    await waitFor(() => expect(calls.posts).toEqual([{ project: '/projects/test', scope: 'user', name: 'planner', token: 'a'.repeat(40) }]));
    await waitFor(() => screen.getByText(/Moved from \/projects\/test\/.claude\/agent-memory\/planner to \/projects\/held\/x/));
    expect(screen.getByText(/name it planner in \/projects\/test/).textContent).toContain('partly removed');
  });
  it('after a 409 the list is read again at once, so the next Clear has a fresh token', async () => {
    await open();
    calls.postStatus = 409;
    fireEvent.click(screen.getAllByRole('button', { name: 'Clear' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Move it to the holding area' }));
    await waitFor(() => expect(calls.list.filter((p) => p === '/api/helper-memory?project=%2Fprojects%2Ftest')).toHaveLength(2));
    expect(screen.getByText(/changed since you looked/)).toBeTruthy();
  });
  it('says so quietly when there is none, and shows an error as one line', async () => {
    calls.answer = { ...report(), folders: [], note: 'No helper memory found. Helpers keep notes only when their definition asks for it.' };
    render(wrap(createElement(HelperMemory, { session: SESSION, project: '/projects/test' })));
    fireEvent.click(screen.getByRole('button', { name: /Helper memory/ }));
    await waitFor(() => screen.getByText(/No helper memory found/));
    cleanup(); calls.fail = 'nope';
    render(wrap(createElement(HelperMemory, { session: SESSION, project: '/projects/test' })));
    fireEvent.click(screen.getByRole('button', { name: /Helper memory/ }));
    await waitFor(() => screen.getByText('nope'));
  });
  it('a partial answer does not throw', async () => {
    calls.answer = {};
    render(wrap(createElement(HelperMemory, { session: SESSION, project: '/projects/test' })));
    fireEvent.click(screen.getByRole('button', { name: /Helper memory/ }));
    await waitFor(() => expect(calls.list).toHaveLength(1));
  });
});
