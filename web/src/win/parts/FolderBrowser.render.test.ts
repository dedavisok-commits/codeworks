import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, within, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { FolderEntry, FolderListing } from '../../lib/types';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/FolderBrowser.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: string[] = [];
let handler: (path: string) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string) => { calls.push(p); return handler(p); }) };
});

const { ApiError } = await import('../../lib/api');
const { default: FolderBrowserDialog } = await import('./FolderBrowser');
const { useApp } = await import('../../store/app');
const { parentOf } = await import('./folderBrowser');

// A small computer, as the server would list it (folders only; locks and pickability are the server's).
const HOME = '/home/owner';
const W = `${HOME}/cwfs`;
const dir = (name: string, path: string, more: Partial<FolderEntry> = {}): FolderEntry => ({ name, path, hidden: name.startsWith('.'), pickable: true, ...more });
/** As the server sends a locked folder: the short reason, and the sentence for why it can't be picked. */
const locked = (why: string): Partial<FolderEntry> => ({ locked: why, pickable: false, pickWhy: `This folder is locked (${why}).` });
const FS: Record<string, FolderEntry[]> = {
  '/': [
    dir('data', '/data', { mount: 'separate drive, not covered by snapshots' }),
    dir('home', '/home', { pickable: false, pickWhy: "/home can't be a session folder: pick a folder inside it." }),
    dir('root', '/root', locked("another user's folder")),
  ],
  '/data': [dir('www', '/srv/www')],
  '/srv/www': [dir('test', '/srv/www/test', { project: 'test' })],
  '/srv/www/test': [],
  '/home': [dir('owner', HOME)],
  [HOME]: [dir('.ssh', `${HOME}/.ssh`, locked('holds logins or keys')), dir('cwfs', W), dir('shortcut', `${HOME}/shortcut`, { link: '/srv/www/test' })],
  [W]: [dir('.hidden', `${W}/.hidden`), dir('alpha', `${W}/alpha`), dir('beta', `${W}/beta`)],
  [`${W}/alpha`]: [],
  [`${W}/beta`]: [dir('.ssh', `${W}/beta/.ssh`, locked('holds logins or keys'))],
  [`${W}/.hidden`]: [],
};
const HERE: Record<string, FolderListing['here']> = {
  '/': { pickable: false, pickWhy: '"/" is the whole computer: pick a folder inside it.', kind: 'folder' },
  '/home': { pickable: false, pickWhy: "/home can't be a session folder: pick a folder inside it.", kind: 'folder' },
  '/srv/www/test': { pickable: true, kind: 'project', project: 'test' },
};
function serve(p: string): unknown {
  if (p === '/api/folders/places') return { home: HOME, quick: [{ label: 'Home', path: HOME }, { label: '/data', path: '/data' }, { label: 'This computer', path: '/' }], recent: [{ path: `${W}/alpha`, at: 2, pickable: true }] };
  if (p.startsWith('/api/folders?')) {
    const q = new URLSearchParams(p.slice(p.indexOf('?') + 1));
    const path = q.get('path') ?? HOME;
    if (path === '/root') throw new ApiError(403, "That folder can't be opened: another user's folder.");
    if (!(path in FS)) throw new ApiError(404, "That folder doesn't exist.");
    const entries = FS[path].filter((e) => q.get('hidden') === '1' || !e.hidden);
    return { path, parent: parentOf(path), home: HOME, entries, total: entries.length, truncated: false, capped: false, partial: false, here: HERE[path] ?? { pickable: true, kind: 'folder' } } satisfies FolderListing;
  }
  return {};
}

/** The folder a listing request asks for (no path: the home folder); null for any other request. */
const folderOf = (url: string) => (url.startsWith('/api/folders?') ? new URLSearchParams(url.slice(url.indexOf('?') + 1)).get('path') ?? HOME : null);
/** Slow folders: their listings wait until released (each waiting request keeps the address it was asked with). */
const slow = new Set<string>();
const waiting: Array<{ url: string; answer(fail: boolean): void }> = [];
function slowServe(p: string): unknown {
  const f = folderOf(p);
  if (f === null || !slow.has(f)) return serve(p);
  return new Promise((res, rej) => waiting.push({ url: p, answer: (fail) => {
    if (fail) { rej(new ApiError(404, "That folder doesn't exist.")); return; }
    try { res(serve(p)); } catch (e) { rej(e); }
  } }));
}
/** The waiting listings of `folder` answer (or fail), oldest first; it isn't slow any more after that. */
const release = async (folder: string, fail = false) => {
  slow.delete(folder);
  await act(async () => {
    for (const w of waiting.filter((x) => folderOf(x.url) === folder)) { waiting.splice(waiting.indexOf(w), 1); w.answer(fail); }
    await new Promise((r) => setTimeout(r, 30));
  });
};
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });

const picked: string[] = [];
let closed = 0;
const show = (start?: string) => render(createElement(FluentProvider, { theme: webLightTheme },
  createElement(FolderBrowserDialog, { start, onPick: (p: string) => picked.push(p), onClose: () => { closed++; } })));
const rows = () => screen.queryAllByTestId('fb-row');
const row = (name: string) => rows().find((r) => r.textContent?.startsWith(name)) as HTMLElement;
const listed = async (folder: string) => waitFor(() => expect((screen.getByTestId('fb-path') as HTMLInputElement).value).toBe(folder));
const pathBox = () => screen.getByRole('textbox', { name: 'Folder path' }) as HTMLInputElement;
const pick = () => screen.getByTestId('fb-pick');
const asked = (path: string) => calls.filter((c) => c.startsWith('/api/folders?') && new URLSearchParams(c.slice(c.indexOf('?') + 1)).get('path') === path);
const hiddenSwitch = () => screen.getByRole('switch', { name: 'Show hidden folders' }) as HTMLInputElement;
const quickItem = (p: string) => waitFor(() => {
  const el = screen.getByTestId('fb-tree').querySelector(`[data-testid="fb-quick-item"][data-path="${p}"]`);
  expect(el).toBeTruthy();
  return el as HTMLElement;
});
const HOME_FALLBACK = '/api/folders?hidden=0'; // the home folder, asked when the start folder can't be opened

beforeEach(() => {
  calls.length = 0; picked.length = 0; closed = 0; localStorage.clear();
  slow.clear(); waiting.length = 0;
  handler = serve;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ projects: [{ name: 'test', path: '/srv/www/test', root: '/srv/www' }] });
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); localStorage.clear(); });

describe.skipIf(!reactDevBuild)('Choose a folder', () => {
  it('opens where it is started, folders only, hidden ones left out; sized by the zoomed screen', async () => {
    show(HOME);
    await listed(HOME);
    const surface = screen.getByTestId('folder-browser');
    expect(screen.getByRole('dialog', { name: 'Choose a folder' })).toBe(surface);
    expect(surface.style.width).toBe('min(1700px, calc(92vw / var(--cw-scale, 1)))');
    expect(surface.style.height).toBe('calc(84dvh / var(--cw-scale, 1))');
    expect(surface.style.maxWidth).toBe('none');
    expect(rows().map((r) => r.getAttribute('data-path'))).toEqual([W, `${HOME}/shortcut`]);
    expect(row('shortcut').textContent).toContain('→ /srv/www/test');
    expect(screen.getByTestId('fb-selected').textContent).toBe(HOME);
    expect(screen.getByTestId('fb-kind').textContent).toBe('Not a project');
    expect(pick().getAttribute('aria-disabled')).not.toBe('true');
    expect(screen.getByRole('list', { name: 'Subfolders' })).toBe(screen.getByTestId('fb-list'));
    expect(screen.getByRole('tree', { name: 'Folders' })).toBe(screen.getByTestId('fb-tree'));
    expect(asked(HOME)[0]).toBe(`/api/folders?path=${encodeURIComponent(HOME)}&hidden=0`);
  });

  it('double-click or Enter opens a subfolder; Up and Back go back the way it came', async () => {
    show(HOME);
    await listed(HOME);
    expect((screen.getByTestId('fb-back') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.doubleClick(row('cwfs'));
    await listed(W);
    expect(rows().map((r) => r.textContent)).toEqual(['alpha', 'beta']);
    fireEvent.keyDown(row('beta'), { key: 'Enter' });
    await listed(`${W}/beta`);
    fireEvent.click(screen.getByRole('button', { name: 'Up one folder' }));
    await listed(W);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await listed(`${W}/beta`);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await listed(W);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await listed(HOME);
    expect((screen.getByTestId('fb-back') as HTMLButtonElement).disabled).toBe(true);
  });

  it('a typed path and Enter goes there; ~ is home; a mistake or a refusal shows under the box', async () => {
    show(HOME);
    await listed(HOME);
    fireEvent.change(pathBox(), { target: { value: '~/cwfs/' } });
    fireEvent.keyDown(pathBox(), { key: 'Enter' });
    await listed(W);
    fireEvent.change(pathBox(), { target: { value: 'etc' } });
    fireEvent.keyDown(pathBox(), { key: 'Enter' });
    expect(screen.getByTestId('fb-path-error').textContent).toBe('Type the full path, starting with / (or ~ for your home folder).');
    fireEvent.change(pathBox(), { target: { value: '/nowhere' } });
    expect(screen.queryByTestId('fb-path-error')).toBeNull(); // typing again clears it
    fireEvent.keyDown(pathBox(), { key: 'Enter' });
    expect((await screen.findByTestId('fb-path-error')).textContent).toBe("That folder doesn't exist.");
    fireEvent.change(pathBox(), { target: { value: '/root' } });
    fireEvent.keyDown(pathBox(), { key: 'Enter' });
    expect((await screen.findByTestId('fb-path-error')).textContent).toMatch(/another user's folder/);
    expect(screen.getByTestId('fb-selected').textContent).toBe(W); // still where it was
    expect(pathBox().getAttribute('aria-invalid')).toBe('true');
  });

  it('Show hidden folders lists dot-folders (asked from the server) and is remembered; off again hides them', async () => {
    show(W);
    await listed(W);
    expect(rows().some((r) => r.getAttribute('data-hidden') === 'true')).toBe(false);
    fireEvent.click(screen.getByRole('switch', { name: 'Show hidden folders' }));
    await waitFor(() => expect(row('.hidden')).toBeTruthy());
    expect(row('.hidden').getAttribute('data-hidden')).toBe('true');
    expect(calls).toContain(`/api/folders?path=${encodeURIComponent(W)}&hidden=1`);
    expect(localStorage.getItem('cw-folders-hidden')).toBe('1');
    fireEvent.click(screen.getByRole('switch', { name: 'Show hidden folders' }));
    await waitFor(() => expect(row('.hidden')).toBeUndefined());
    expect(localStorage.getItem('cw-folders-hidden')).toBeNull();
  });

  it('a locked folder shows its reason, can be selected to see why, but never opened or picked', async () => {
    localStorage.setItem('cw-folders-hidden', '1');
    show(`${W}/beta`);
    await listed(`${W}/beta`);
    const ssh = row('.ssh');
    expect(ssh.getAttribute('data-locked')).toBe('true');
    expect(ssh.getAttribute('aria-disabled')).toBe('true');
    expect(ssh.getAttribute('title')).toBe('holds logins or keys');
    expect(ssh.textContent).toContain('holds logins or keys');
    fireEvent.doubleClick(ssh);
    fireEvent.keyDown(ssh, { key: 'Enter' });
    await new Promise((r) => setTimeout(r, 30));
    expect(asked(`${W}/beta/.ssh`)).toEqual([]);
    expect(screen.getByTestId('fb-selected').textContent).toBe(`${W}/beta/.ssh`);
    expect(screen.getByTestId('fb-locked-why').textContent).toBe('This folder is locked (holds logins or keys).');
    expect(pick().getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(pick());
    expect(picked).toEqual([]);
  });

  it('a folder the server says can\'t be picked keeps "Use this folder" off, with the reason', async () => {
    show('/');
    await listed('/');
    expect(screen.getByTestId('fb-locked-why').textContent).toBe('"/" is the whole computer: pick a folder inside it.');
    expect(pick().getAttribute('aria-disabled')).toBe('true');
    expect(pick().getAttribute('title')).toBe('"/" is the whole computer: pick a folder inside it.');
    expect(row('data').textContent).toContain('separate drive, not covered by snapshots');
    expect(row('root').getAttribute('data-locked')).toBe('true');
    fireEvent.click(row('home'));
    expect(screen.getByTestId('fb-locked-why').textContent).toMatch(/^\/home can't be a session folder/);
    fireEvent.click(row('data'));
    expect(screen.queryByTestId('fb-locked-why')).toBeNull();
    expect(pick().getAttribute('aria-disabled')).not.toBe('true');
  });

  it('Use this folder picks the selected subfolder, or the open folder when none is; a link is picked where it points', async () => {
    show(W);
    await listed(W);
    fireEvent.click(pick());
    expect(picked).toEqual([W]);
    fireEvent.click(row('alpha'));
    expect(screen.getByTestId('fb-selected').textContent).toBe(`${W}/alpha`);
    fireEvent.click(pick());
    expect(picked).toEqual([W, `${W}/alpha`]);
    fireEvent.change(pathBox(), { target: { value: HOME } });
    fireEvent.keyDown(pathBox(), { key: 'Enter' });
    await listed(HOME);
    fireEvent.click(row('shortcut'));
    expect(screen.getByTestId('fb-selected').textContent).toBe('/srv/www/test');
    expect(screen.getByTestId('fb-kind').textContent).toBe('Project test');
    fireEvent.click(pick());
    expect(picked[2]).toBe('/srv/www/test');
  });

  it('a link opens where it really is; a project folder says so', async () => {
    show(HOME);
    await listed(HOME);
    fireEvent.doubleClick(row('shortcut'));
    await listed('/srv/www/test');
    expect(screen.getByTestId('fb-kind').textContent).toBe('Project test');
    expect(screen.getByTestId('fb-empty').textContent).toMatch(/^No subfolders here/);
  });

  it('Quick access: Home, /data, Recent and Projects go there; the tree opens the way down to the open folder', async () => {
    show('/srv/www');
    await listed('/srv/www');
    const tree = screen.getByTestId('fb-tree');
    const quick = () => within(tree).getAllByTestId('fb-quick-item');
    expect(quick().map((q) => q.getAttribute('data-path'))).toEqual([HOME, '/data']);
    fireEvent.click(within(quick()[0]).getByText('Home'));
    await listed(HOME);
    // The way down is open in the tree: This computer › home › owner (its subfolders listed one level at a time).
    const inTree = (p: string) => tree.querySelector(`[role="treeitem"][data-path="${p}"]:not([data-testid="fb-quick-item"])`);
    await waitFor(() => expect(inTree(HOME)).toBeTruthy());
    expect(inTree(HOME)!.getAttribute('aria-selected')).toBe('true');
    expect(inTree('/home')!.getAttribute('aria-expanded')).toBe('true');
    expect(inTree('/data')!.getAttribute('aria-selected')).toBe('false');
    fireEvent.click(within(tree).getByText('Recent'));
    fireEvent.click(await within(tree).findByText('~/cwfs/alpha'));
    await listed(`${W}/alpha`);
    fireEvent.click(within(tree).getByText('Projects'));
    fireEvent.click(await within(tree).findByText('test'));
    await listed('/srv/www/test');
    fireEvent.click(within(tree).getByText('This computer'));
    await listed('/');
  });

  it('a locked folder in the tree has no chevron and does nothing when clicked', async () => {
    show('/');
    await listed('/');
    const tree = screen.getByTestId('fb-tree');
    const root = await waitFor(() => { const el = tree.querySelector('[data-path="/root"]'); expect(el).toBeTruthy(); return el as HTMLElement; });
    expect(root.getAttribute('aria-disabled')).toBe('true');
    expect(root.getAttribute('aria-expanded')).toBeNull(); // a leaf
    fireEvent.click(within(root).getByText('root'));
    await new Promise((r) => setTimeout(r, 30));
    expect(asked('/root')).toEqual([]);
    expect(screen.getByTestId('fb-selected').textContent).toBe('/');
  });

  it('a folder that can no longer be opened starts at home instead; a slow or huge folder says so', async () => {
    handler = (p) => {
      if (p === `/api/folders?path=${encodeURIComponent('/gone')}&hidden=0`) throw new ApiError(404, "That folder doesn't exist.");
      if (p === '/api/folders?hidden=0') return { ...(serve(`/api/folders?path=${encodeURIComponent(HOME)}&hidden=0`) as FolderListing), truncated: true, total: 9000 };
      return serve(p);
    };
    show('/gone');
    await listed(HOME);
    expect(screen.queryByTestId('fb-error')).toBeNull();
    expect(screen.getByTestId('fb-truncated').textContent).toMatch(/Showing 2 of 9000 folders\. To reach one that isn't shown, type its path above\./);
  });

  it('a subfolder gone since it was listed says so and stays put; the next folder opened clears it', async () => {
    handler = (p) => (p === `/api/folders?path=${encodeURIComponent(W)}&hidden=0`
      ? { ...(serve(p) as FolderListing), entries: [...FS[W].filter((e) => !e.hidden), dir('gone', `${W}/gone`)] } : serve(p));
    show(W);
    await listed(W);
    fireEvent.doubleClick(row('gone'));
    expect((await screen.findByTestId('fb-error')).textContent).toBe("That folder doesn't exist.");
    expect(pathBox().value).toBe(W);
    expect(screen.queryByTestId('fb-path-error')).toBeNull(); // the address box didn't ask
    fireEvent.doubleClick(row('alpha'));
    await listed(`${W}/alpha`);
    expect(screen.queryByTestId('fb-error')).toBeNull();
  });

  it('Refresh reads the folder again; Cancel closes without picking', async () => {
    show(W);
    await listed(W);
    const before = asked(W).length;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(asked(W).length).toBe(before + 1));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(closed).toBe(1);
    expect(picked).toEqual([]);
  });

  it('a folder opened while the start folder is still loading stays open: the late start answer never sends it home', async () => {
    handler = slowServe;
    // This computer, clicked while the start folder is slow: "/" answers first, then the start folder.
    slow.add('/srv/www/test');
    show('/srv/www/test');
    fireEvent.click(within(screen.getByTestId('fb-tree')).getByText('This computer'));
    await listed('/');
    await release('/srv/www/test');
    expect(pathBox().value).toBe('/');
    expect(screen.getByTestId('fb-selected').textContent).toBe('/');
    expect(calls).not.toContain(HOME_FALLBACK);
    cleanup(); calls.length = 0;
    // The other order: the start folder answers first (too late to count), then "/".
    slow.add('/srv/www/test'); slow.add('/');
    show('/srv/www/test');
    fireEvent.click(within(screen.getByTestId('fb-tree')).getByText('This computer'));
    await release('/srv/www/test');
    await release('/');
    await listed('/');
    expect(screen.getByTestId('fb-selected').textContent).toBe('/');
    expect(calls).not.toContain(HOME_FALLBACK);
  });

  it('Quick access › /data while the start folder loads stays on /data, whether the start answers after /data, before it, or fails', async () => {
    handler = slowServe;
    for (const late of ['after', 'before', 'fails'] as const) {
      slow.add('/srv/www/test');
      if (late === 'before') slow.add('/data');
      show('/srv/www/test');
      fireEvent.click(within(await quickItem('/data')).getByText('/data'));
      if (late === 'before') { await release('/srv/www/test'); await release('/data'); } else { await listed('/data'); await release('/srv/www/test', late === 'fails'); }
      await listed('/data');
      expect(screen.getByTestId('fb-selected').textContent).toBe('/data');
      expect(screen.queryByTestId('fb-error')).toBeNull(); // a start folder that failed after the owner went elsewhere says nothing
      expect(calls).not.toContain(HOME_FALLBACK);
      cleanup(); calls.length = 0;
    }
  });

  it('Show hidden folders or Refresh while a subfolder is opening: it still opens, read with the new setting', async () => {
    handler = slowServe;
    show(HOME);
    await listed(HOME);
    slow.add(W);
    fireEvent.doubleClick(row('cwfs'));
    await settle();
    fireEvent.click(hiddenSwitch());
    await settle();
    await release(W);
    await listed(W);
    expect(rows().map((r) => r.getAttribute('data-path'))).toEqual([`${W}/.hidden`, `${W}/alpha`, `${W}/beta`]);
    expect(asked(W).at(-1)).toBe(`/api/folders?path=${encodeURIComponent(W)}&hidden=1`);
    expect(hiddenSwitch().checked).toBe(true);
    // Refresh while beta is opening: beta opens all the same.
    slow.add(`${W}/beta`);
    fireEvent.doubleClick(row('beta'));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await settle();
    await release(`${W}/beta`);
    await listed(`${W}/beta`);
    expect(rows().map((r) => r.getAttribute('data-path'))).toEqual([`${W}/beta/.ssh`]);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await listed(W); // and Back goes to where it came from
  });

  it('Show hidden folders switched on while the first folder is loading applies to it (home, or another start folder)', async () => {
    handler = slowServe;
    for (const start of [undefined, W]) {
      const folder = start ?? HOME;
      slow.add(folder);
      show(start);
      await settle();
      fireEvent.click(hiddenSwitch());
      await release(folder);
      await listed(folder);
      expect(hiddenSwitch().checked).toBe(true);
      expect(rows().filter((r) => r.getAttribute('data-hidden') === 'true').map((r) => r.getAttribute('data-path'))).toEqual([start ? `${W}/.hidden` : `${HOME}/.ssh`]);
      cleanup(); localStorage.clear(); calls.length = 0;
    }
  });

  it('what is typed in the address box while a folder opens stays there; Enter then goes where it says', async () => {
    handler = slowServe;
    show(HOME);
    await listed(HOME);
    slow.add(W);
    fireEvent.doubleClick(row('cwfs'));
    await settle();
    fireEvent.change(pathBox(), { target: { value: '/srv/ww' } });
    await release(W);
    await waitFor(() => expect(screen.getByTestId('fb-selected').textContent).toBe(W)); // the folder opened
    expect(pathBox().value).toBe('/srv/ww');
    fireEvent.change(pathBox(), { target: { value: '/srv/www/' } });
    fireEvent.keyDown(pathBox(), { key: 'Enter' });
    await listed('/srv/www'); // the real path it landed on
  });

  it('Refresh after the first folder could not be read reads the start folder again', async () => {
    let down = true;
    handler = (p) => { if (down && p.startsWith('/api/folders')) throw new ApiError(502, 'Bad Gateway'); return serve(p); };
    show(W);
    await waitFor(() => expect(calls).toContain(HOME_FALLBACK)); // home was tried too
    expect((await screen.findByTestId('fb-error')).textContent).toBe('Bad Gateway');
    down = false;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await listed(W);
    expect(screen.queryByTestId('fb-error')).toBeNull();
  });

  it('the arrow keys select the row they move to (Use this folder takes it); a row merely focused is not selected', async () => {
    show(W);
    await listed(W);
    // jsdom has no layout, so Tabster doesn't move the focus on arrow keys: focus the row the arrow would move to.
    act(() => { row('beta').focus(); });
    expect(screen.getByTestId('fb-selected').textContent).toBe(W); // a Tab passing through the list selects nothing
    fireEvent.keyUp(row('beta'), { key: 'ArrowDown' });
    expect(screen.getByTestId('fb-selected').textContent).toBe(`${W}/beta`);
    act(() => { row('alpha').focus(); });
    fireEvent.keyUp(row('alpha'), { key: 'Tab' });
    expect(screen.getByTestId('fb-selected').textContent).toBe(`${W}/beta`);
    fireEvent.click(pick());
    expect(picked).toEqual([`${W}/beta`]);
  });

  it('a folder too big to read in full says some folders are missing, never "Showing 2 of 2"', async () => {
    handler = (p) => (p === `/api/folders?path=${encodeURIComponent(W)}&hidden=0` ? { ...(serve(p) as FolderListing), truncated: true, capped: true } : serve(p));
    show(W);
    await listed(W);
    const note = screen.getByTestId('fb-truncated').textContent;
    expect(note).toBe("This folder holds more than 50,000 items, so CodeWorks stopped reading it part way: some folders aren't shown. To reach one, type its path above.");
    expect(note).not.toMatch(/Showing/);
  });

  it('the tree shows the way to an open folder inside a hidden folder (Show hidden off), and no other hidden folder', async () => {
    show(`${W}/.hidden`);
    await listed(`${W}/.hidden`);
    const tree = screen.getByTestId('fb-tree');
    const inTree = (p: string) => tree.querySelector(`[role="treeitem"][data-path="${p}"]:not([data-testid="fb-quick-item"])`);
    await waitFor(() => expect(inTree(`${W}/.hidden`)).toBeTruthy());
    expect(inTree(`${W}/.hidden`)!.getAttribute('aria-selected')).toBe('true');
    expect(inTree(`${W}/alpha`)!.getAttribute('aria-selected')).toBe('false');
    expect(inTree(`${HOME}/.ssh`)).toBeNull();
    expect(calls.some((c) => c.includes('hidden=1'))).toBe(false);
  });
});
