import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, within, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { FolderListing } from '../../lib/types';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/NewSessionDialog.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: unknown }> = [];
let handler: (path: string, opts: { body?: unknown }) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => { calls.push({ path: p, ...opts }); return handler(p, opts); }) };
});
const opened: unknown[] = [];
vi.mock('./actions', () => ({ openSheet: vi.fn(async (p: unknown) => { opened.push(p); }) }));
const panels: string[] = [];
vi.mock('../../layout/dock', () => ({ openPanel: (p: string) => { panels.push(p); }, openTerminal: () => undefined }));

const { ApiError } = await import('../../lib/api');
const { default: NewSessionDialog } = await import('./NewSessionDialog');
const { default: Shortcuts } = await import('../../shell/Shortcuts');
const { useApp } = await import('../../store/app');
const { PROFILE } = await import('../../profile');

const PROJECTS = [
  { name: 'webapp', path: '/srv/www/webapp', root: '/srv/www' },
  { name: 'test', path: '/srv/www/test', root: '/srv/www' },
];
const HOME = '/home/owner';
// Newest first as the server keeps them: a project path (its project option is enough), a folder inside a project,
// the home folder, and one that can't be used any more.
const RECENT = [
  { path: '/srv/www/test', at: 400, project: 'test', pickable: true },
  { path: '/srv/www/webapp/server', at: 300, project: 'webapp', pickable: true },
  { path: HOME, at: 200, pickable: true },
  { path: '/etc/old', at: 100, pickable: false, pickWhy: '/etc/old belongs to root: Claude would need sudo to write the required CLAUDE.md there' },
];
const listing = (path: string): FolderListing => ({
  path, parent: path === '/' ? null : path.slice(0, path.lastIndexOf('/')) || '/', home: HOME, total: 1, truncated: false, capped: false, partial: false,
  entries: path === HOME ? [{ name: 'wip', path: `${HOME}/wip`, hidden: false, pickable: true }] : [],
  here: { pickable: true, kind: 'folder' },
});
function serve(p: string): unknown {
  if (p === '/api/folders/recent') return { recent: RECENT };
  if (p === '/api/folders/places') return { home: HOME, quick: [{ label: 'Home', path: HOME }], recent: RECENT };
  if (p.startsWith('/api/folders?')) return listing(new URLSearchParams(p.slice(p.indexOf('?') + 1)).get('path') ?? HOME);
  if (p === '/api/sessions') return { tmux: 'cw-home-1', sessionId: 'S1' };
  return {};
}

const show = (props: { initialFolder?: string; initialProject?: string } = {}, onClose = () => undefined) =>
  render(createElement(FluentProvider, { theme: webLightTheme }, createElement(NewSessionDialog, { onClose, ...props })));
const dialog = () => screen.getByRole('dialog', { name: /new Claude session/i });
const folderBox = () => within(dialog()).getByRole('combobox', { name: 'Folder' });
const kind = () => screen.getByTestId('ns-folder-kind').textContent;
const openBox = async () => { fireEvent.click(folderBox()); return screen.findAllByRole('option'); };
const startButton = () => screen.getByRole('button', { name: 'Start session' }) as HTMLButtonElement;
// Inside the nested folder browser, find things by test id (or with hidden: true), never by role alone: jsdom has no
// layout, so Fluent focuses the nested DialogSurface itself, Tabster keeps New session as the active modal and sets
// aria-hidden on the folder browser within 250 ms (in a real browser the nested dialog becomes the active modal).

beforeEach(() => {
  calls.length = 0; opened.length = 0; panels.length = 0; localStorage.clear();
  handler = serve;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ projects: PROJECTS, settings: { defaultModel: 'opus', defaultMode: 'auto', defaultEffort: 'high', allowBypass: false } as never, loadProjects: async () => undefined });
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); localStorage.clear(); });

describe.skipIf(!reactDevBuild)('New session › Folder', () => {
  it('Projects, then Recent folders without the project paths, then Browse…; the Folder box is the first combobox', async () => {
    show({ initialFolder: '/srv/www/webapp' });
    await waitFor(() => expect(calls.some((c) => c.path === '/api/folders/recent')).toBe(true));
    expect(within(dialog()).getAllByRole('combobox')[0]).toBe(folderBox());
    expect(folderBox().getAttribute('data-testid')).toBe('ns-folder');
    const options = await openBox();
    expect(options.map((o) => o.textContent)).toEqual([
      ...PROJECTS.map((p) => p.name + p.path), // the name, then the path last (the e2e specs pick by that)
      '/srv/www/webapp/server', HOME, '/etc/old',
      'Browse…',
    ]);
    // A recent ~/projects/test next to its project option would make two options end with that path.
    expect(options.filter((o) => /\/srv\/www\/test$/.test(o.textContent ?? ''))).toHaveLength(1);
    const groups = screen.getAllByRole('group');
    expect(groups.map((g) => g.getAttribute('aria-labelledby') && document.getElementById(g.getAttribute('aria-labelledby')!)?.textContent)).toEqual(['Projects', 'Recent folders']);
    expect(screen.getByTestId('ns-folder-browse-option').textContent).toBe('Browse…');
  });

  it('starts on the folder it was opened for; else the newest recent folder; else the first project', async () => {
    show({ initialProject: '/srv/www/webapp' }); // what Home's project rows pass
    await waitFor(() => expect(kind()).toBe('Project webapp'));
    cleanup();
    show();
    await waitFor(() => expect(kind()).toBe('Project test'));
    expect((folderBox() as HTMLButtonElement).textContent).toContain('test');
    cleanup();
    handler = (p) => (p === '/api/folders/recent' ? { recent: [{ path: '/etc/old', at: 9, pickable: false }, { path: HOME, at: 5, pickable: true }] } : serve(p));
    show();
    await waitFor(() => expect(kind()).toMatch(/^Not a project: Claude works here/));
    expect(folderBox().textContent).toContain(HOME);
    cleanup();
    handler = (p) => { if (p === '/api/folders/recent') throw new ApiError(404, 'Not found'); return serve(p); }; // an older server
    show();
    await waitFor(() => expect(kind()).toBe('Project webapp'));
  });

  it('the line under the box: a project, a folder inside one, or not a project (and why a recent folder is no longer usable)', async () => {
    show({ initialFolder: '/srv/www/test' });
    await waitFor(() => expect(kind()).toBe('Project test'));
    await openBox();
    fireEvent.click(screen.getByRole('option', { name: '/srv/www/webapp/server' }));
    expect(kind()).toBe('Inside project webapp');
    await openBox();
    fireEvent.click(screen.getByRole('option', { name: HOME }));
    expect(kind()).toBe('Not a project: Claude works here, but Files, Changes, Notepad, Style guide, Rules & memory, Future ideas, Plan, Waiting On You, Dev Console, Artifacts, Mods and the Design board stay closed for this folder.');
    expect(screen.queryByTestId('ns-folder-why')).toBeNull();
    await openBox();
    fireEvent.click(screen.getByRole('option', { name: '/etc/old' }));
    expect(screen.getByTestId('ns-folder-why').textContent).toMatch(/^\/etc\/old belongs to root/);
  });

  it('Browse… in the box opens the folder browser and keeps the folder; Use this folder puts the pick in the box', async () => {
    show({ initialFolder: '/srv/www/test' });
    await waitFor(() => expect(kind()).toBe('Project test'));
    await openBox();
    fireEvent.click(screen.getByRole('option', { name: 'Browse…' }));
    const fb = await screen.findByTestId('folder-browser');
    expect(kind()).toBe('Project test'); // nothing picked yet
    const pathBox = () => within(fb).getByTestId('fb-path') as HTMLInputElement; // test ids in the folder browser (see above)
    await waitFor(() => expect(pathBox().value).toBe('/srv/www/test')); // opens at the box's folder
    fireEvent.change(pathBox(), { target: { value: '~' } });
    fireEvent.keyDown(pathBox(), { key: 'Enter' });
    await waitFor(() => expect(within(fb).getByTestId('fb-selected').textContent).toBe(HOME));
    fireEvent.click(within(fb).getByTestId('fb-row'));
    fireEvent.click(within(fb).getByTestId('fb-pick'));
    await waitFor(() => expect(screen.queryByTestId('folder-browser')).toBeNull());
    expect(kind()).toMatch(/^Not a project/);
    expect(folderBox().textContent).toContain(`${HOME}/wip`);
    expect(document.activeElement).toBe(folderBox()); // the focus is back on the box that opened it
    // The pick has an option of its own (it is in neither group), once.
    const options = await openBox();
    expect(options.filter((o) => o.textContent === `${HOME}/wip`)).toHaveLength(1);
  });

  it('the Browse… button opens it too; Cancel there leaves the dialog and its folder as they were', async () => {
    show({ initialFolder: '/srv/www/test' });
    await waitFor(() => expect(kind()).toBe('Project test'));
    fireEvent.click(screen.getByTestId('ns-browse'));
    const fb = await screen.findByTestId('folder-browser');
    fireEvent.click(within(fb).getByRole('button', { name: 'Cancel', hidden: true })); // hidden: true, see above
    await waitFor(() => expect(screen.queryByTestId('folder-browser')).toBeNull());
    expect(dialog()).toBeTruthy();
    expect(kind()).toBe('Project test');
  });

  it('when the folder browser closes (Use this folder, Cancel, Esc), the focus is back on Browse… and one-key shortcuts leave the page alone', async () => {
    for (const close of ['pick', 'cancel', 'esc'] as const) {
      render(createElement('div', null,
        createElement(FluentProvider, { theme: webLightTheme }, createElement(NewSessionDialog, { onClose: () => undefined, initialFolder: HOME })),
        createElement(Shortcuts)));
      const browse = await screen.findByTestId('ns-browse');
      act(() => { browse.focus(); });
      fireEvent.click(browse);
      const fb = await screen.findByTestId('folder-browser');
      await waitFor(() => expect(within(fb).getByTestId('fb-selected').textContent).toBe(HOME));
      const button = close === 'cancel' ? within(fb).getByRole('button', { name: 'Cancel', hidden: true }) : within(fb).getByTestId('fb-pick');
      act(() => { button.focus(); });
      if (close === 'esc') fireEvent.keyDown(button, { key: 'Escape' }); else fireEvent.click(button);
      await waitFor(() => expect(screen.queryByTestId('folder-browser')).toBeNull());
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); }); // past Tabster's own focus restore
      expect(document.activeElement).toBe(screen.getByTestId('ns-browse'));
      // G then H, and ?, typed straight away: nothing happens behind New session.
      for (const k of ['g', 'h', '?']) act(() => { fireEvent.keyDown(document.activeElement ?? document.body, { key: k }); });
      expect(panels).toEqual([]);
      expect(document.querySelector('[data-cw-shortcuts]')).toBeNull();
      expect(dialog()).toBeTruthy();
      cleanup();
    }
  });

  it('Start posts the folder as today\'s project field and opens its worksheet there', async () => {
    const onClose = vi.fn();
    show({ initialFolder: HOME }, onClose);
    await waitFor(() => expect(kind()).toMatch(/^Not a project/));
    fireEvent.click(screen.getByRole('radio', { name: /^Haiku/ }));
    fireEvent.click(screen.getByRole('radio', { name: 'Ask me first' }));
    fireEvent.click(screen.getByRole('checkbox', { name: `Take a snapshot at start (${PROFILE.snapshotSize}; covers system files, not ${PROFILE.snapshotLeavesOut})` }));
    expect(screen.getByRole('checkbox', { name: /Skip the snapshot/ })).toBeTruthy();
    fireEvent.click(startButton());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(calls.find((c) => c.path === '/api/sessions')!.body).toMatchObject({ project: HOME, model: 'haiku', permissionMode: 'manual', snapshot: false, effort: 'high' });
    expect(opened).toEqual([{ sessionId: 'S1', tmux: 'cw-home-1', cwd: HOME }]);
  });

  it('a refusal from the server shows in the dialog, which stays open', async () => {
    handler = (p) => { if (p === '/api/sessions') throw new ApiError(400, '/etc/old belongs to root: Claude would need sudo to write the required CLAUDE.md there.'); return serve(p); };
    const onClose = vi.fn();
    show({ initialFolder: '/etc/old' }, onClose);
    await waitFor(() => expect(startButton().disabled).toBe(false));
    fireEvent.click(startButton());
    expect((await screen.findByTestId('ns-error')).textContent).toMatch(/^\/etc\/old belongs to root/);
    expect(onClose).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
  });

  it('a start tmux refused offers Fix tmux, which asks the server to repair tmux and says what it did', async () => {
    handler = (p) => {
      if (p === '/api/sessions') throw new ApiError(503, 'tmux, the program CodeWorks runs sessions in, refused the start: it says "server exited unexpectedly". Press Fix tmux.', 'tmux-stuck');
      if (p === '/api/tmux/repair') return { fixed: true, stuck: true, message: 'Ended 1 leftover terminal connection from an earlier CodeWorks run.', endedClients: 1, serverEnded: false };
      return serve(p);
    };
    show({ initialFolder: HOME });
    await waitFor(() => expect(startButton().disabled).toBe(false));
    fireEvent.click(startButton());
    expect((await screen.findByTestId('ns-error')).textContent).toMatch(/^tmux, the program/);
    fireEvent.click(screen.getByTestId('ns-fix-tmux-button'));
    expect((await screen.findByTestId('ns-fix-tmux-result')).textContent).toBe('Ended 1 leftover terminal connection from an earlier CodeWorks run. Press Start session to try again.');
    expect(calls.filter((c) => c.path === '/api/tmux/repair')).toEqual([{ path: '/api/tmux/repair', body: {} }]);
    // Any other refusal shows no Fix tmux button.
    cleanup();
    handler = (p) => { if (p === '/api/sessions') throw new ApiError(400, '/etc/old belongs to root'); return serve(p); };
    show({ initialFolder: HOME });
    await waitFor(() => expect(startButton().disabled).toBe(false));
    fireEvent.click(startButton());
    await screen.findByTestId('ns-error');
    expect(screen.queryByTestId('ns-fix-tmux')).toBeNull();
  });

  it('is wider than before and capped by the zoomed screen, with only the content scrolling', async () => {
    show({ initialFolder: '/srv/www/test' });
    const body = await screen.findByTestId('new-session-body');
    expect(body.style.maxHeight).toBe('calc(100dvh / var(--cw-scale, 1) - 48px)');
    expect((body.closest('.fui-DialogSurface') as HTMLElement).style.maxWidth).toBe('860px');
    const content = body.querySelector('.fui-DialogContent') as HTMLElement;
    expect(content.style.overflowY).toBe('auto');
    expect((folderBox().closest('.fui-Dropdown') as HTMLElement).style.minWidth).toBe('0px');
  });
});
