import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, within, waitFor, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/BrowserView.pages.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: string[] = [];
let handler: (path: string) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string) => { calls.push(p); return handler(p); }) };
});
vi.mock('./messageBox', () => ({ hasConversationWindow: () => true, insertIntoMessageBox: async () => true }));

const { default: BrowserView } = await import('./BrowserView');

/** The /ws/browser socket: the test plays the server (open() connects it; until then only the menu is looked at). */
class FakeWs {
  static OPEN = 1;
  static all: FakeWs[] = [];
  readyState = 0;
  binaryType = '';
  sent: Array<Record<string, unknown>> = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  constructor(public url: string) { FakeWs.all.push(this); }
  send(d?: string) { if (d) this.sent.push(JSON.parse(d) as Record<string, unknown>); }
  close() { this.readyState = 3; }
  open() { act(() => { this.readyState = 1; this.onopen?.(); }); }
  msg(m: Record<string, unknown>) { act(() => this.onmessage?.({ data: JSON.stringify(m) })); }
}

const session = (over: Partial<SessionView>) => ({ id: 'S1', tmux: 'cw-test-1', project: 'test', cwd: '/srv/www/test', status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks', ...over }) as unknown as SessionView;
const show = (s: SessionView) => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(BrowserView, { session: s, winId: 'W1', scale: 1 })));
const link = (title: string, url: string) => ({ title, url, detail: `${title} detail` });
/**
 * A web server CodeWorks recognises from its command line, in another project: listed in its project's group, its
 * detail saying what it is and that nothing is sent to it until it is opened (server/src/services/localSites.ts webPorts).
 */
const SERVER = { title: 'web app (uvicorn) · port 8000', url: 'http://localhost:8000/', detail: 'web app (uvicorn) run from /srv/Gamma/api; recognised from its command line, nothing is sent to it until you open it · uvicorn main:app --port 8000' };
/** What /api/local/sites answers (server/src/services/localSites.ts siteGroups): grouped, in order. */
const GROUPS = [
  { key: 'project:/srv/alpha', kind: 'project', title: 'alpha', project: { name: 'alpha', path: '/srv/alpha' }, links: [link('alpha.localhost', 'http://alpha.localhost/'), link('alpha.localhost (https)', 'https://alpha.localhost/')] },
  { key: 'project:/srv/Gamma', kind: 'project', title: 'Gamma', project: { name: 'Gamma', path: '/srv/Gamma' }, links: [link('gamma/docs', 'http://192.0.2.10/docs/'), SERVER] },
  { key: 'none', kind: 'none', title: 'Not in a project', links: [link('/srv', 'http://192.0.2.10/')] },
  { key: 'ports', kind: 'ports', title: 'Other web pages on this server', links: [link('Vite dev server · port 5173', 'http://localhost:5173/')] },
];
/** The row showing this text, and what pointing at it says (its title). */
const rowTip = (scope: HTMLElement, text: string) => (within(scope).getByText(text).closest('.cw-pagerow') as HTMLElement).getAttribute('title');
const pages = (answer: unknown, groups: unknown[] = GROUPS) => (p: string) =>
  (p.startsWith('/api/local/pages') ? answer : p.startsWith('/api/local/sites') ? { project: null, groups } : {});
const openMenu = async () => {
  fireEvent.click(screen.getByRole('button', { name: /Project pages/ }));
  const filter = await screen.findByPlaceholderText('Filter pages…');
  return filter.closest('.fui-PopoverSurface') as HTMLElement;
};
/** The groups shown, as [project or group, row count, row titles]. */
const shownGroups = (menu: HTMLElement) => within(menu).queryAllByTestId('site-group').map((g) => {
  const titles = Array.from(g.querySelectorAll('.cw-pagerow')).map((r) => r.firstElementChild?.textContent);
  return [g.firstElementChild?.textContent, titles];
});

beforeEach(() => {
  calls.length = 0; FakeWs.all = [];
  vi.stubGlobal('WebSocket', FakeWs);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage() {} } as never);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe.skipIf(!reactDevBuild)('Browser window: Project pages', () => {
  it('a session whose folder is not a project gets only the grouped list, without a blank "Project folder:" or empty project lists', async () => {
    // What /api/local/pages answers for a folder session (server/src/routes/preview.ts).
    handler = pages({ project: null, servers: [], sites: [], pages: [], remote: [] });
    show(session({ id: 'S2', tmux: 'cw-home-1', project: '~', cwd: '/home/owner' }));
    const menu = await openMenu();
    const line = await within(menu).findByTestId('pages-not-a-project');
    expect(line.textContent).toBe("This session's folder isn't a project, so only what this server serves is listed.");
    await within(menu).findByTestId('site-groups');
    expect(menu.textContent).not.toMatch(/Project folder:/);
    expect(menu.textContent).not.toMatch(/this project/);
    expect(within(menu).queryByTestId('pages-own')).toBeNull();
    expect(menu.textContent).toContain('What this server serves, by project');
    // Each project A to Z under its name with a count, then the sites in no project, then the other web pages.
    expect(shownGroups(menu)).toEqual([
      ['alpha (2)', ['alpha.localhost', 'alpha.localhost (https)']],
      ['Gamma (2)', ['gamma/docs', 'web app (uvicorn) · port 8000']],
      ['Not in a project (1)', ['/srv']],
      ['Other web pages on this server (1)', ['Vite dev server · port 5173']],
    ]);
    expect(within(menu).getByText('http://localhost:5173/')).toBeTruthy(); // the ports are still one click away
    expect(calls).toContain('/api/local/pages?session=S2');
    expect(calls).toContain('/api/local/sites?session=S2');
  });

  it('a project session shows its own project first, as before, then everything else by project', async () => {
    handler = pages(
      { project: '/srv/www/test', servers: [], sites: [link('192.0.2.10/test/', 'http://192.0.2.10/test/')], pages: [{ title: 'index.php', url: 'http://192.0.2.10/test/index.php', detail: 'index.php' }], remote: [] },
      [
        // The session's own group: one row is listed above already (dropped here), one isn't (kept).
        { key: 'project:/srv/www/test', kind: 'project', title: 'test', own: true, project: { name: 'test', path: '/srv/www/test' }, links: [link('192.0.2.10/test/', 'http://192.0.2.10/test/'), link('test.localhost', 'http://test.localhost:8099/')] },
        ...GROUPS,
      ],
    );
    show(session({}));
    const menu = await openMenu();
    const own = await within(menu).findByTestId('pages-own');
    expect(own.textContent).toContain('Project folder: /srv/www/test');
    expect(own.textContent).toContain('Dev servers running from this project (0)');
    expect(own.textContent).toContain('Pages in this project (1)');
    expect(within(menu).queryByTestId('pages-not-a-project')).toBeNull();
    await within(menu).findByTestId('site-groups');
    expect(menu.textContent).toContain('Everything else on this server, by project');
    expect(menu.textContent).not.toContain('Everything else on this server (');
    expect(shownGroups(menu).map((g) => g[0])).toEqual(['test (this project) (1)', 'alpha (2)', 'Gamma (2)', 'Not in a project (1)', 'Other web pages on this server (1)']);
    expect(shownGroups(menu)[0][1]).toEqual(['test.localhost']);
  });

  it('the own group hides when everything in it is listed above', async () => {
    handler = pages(
      { project: '/srv/www/test', servers: [], sites: [link('192.0.2.10/test/', 'http://192.0.2.10/test/')], pages: [], remote: [] },
      [{ key: 'project:/srv/www/test', kind: 'project', title: 'test', own: true, project: { name: 'test', path: '/srv/www/test' }, links: [link('192.0.2.10/test/', 'http://192.0.2.10/test/')] }, ...GROUPS],
    );
    show(session({}));
    const menu = await openMenu();
    await within(menu).findByTestId('site-groups');
    expect(shownGroups(menu).map((g) => g[0])).toEqual(['alpha (2)', 'Gamma (2)', 'Not in a project (1)', 'Other web pages on this server (1)']);
  });

  it('the filter works across all groups; a group with no match hides; a project name matches its whole group', async () => {
    handler = pages({ project: null, servers: [], sites: [], pages: [], remote: [] });
    show(session({ id: 'S2', cwd: '/home/owner' }));
    const menu = await openMenu();
    await within(menu).findByTestId('site-groups');
    const filter = within(menu).getByPlaceholderText('Filter pages…');
    fireEvent.change(filter, { target: { value: 'https' } });
    await waitFor(() => expect(shownGroups(menu)).toEqual([['alpha (1)', ['alpha.localhost (https)']]]));
    fireEvent.change(filter, { target: { value: 'localhost:' } }); // matches URLs too
    await waitFor(() => expect(shownGroups(menu)).toEqual([
      ['Gamma (1)', ['web app (uvicorn) · port 8000']],
      ['Other web pages on this server (1)', ['Vite dev server · port 5173']],
    ]));
    fireEvent.change(filter, { target: { value: 'gamma' } });
    await waitFor(() => expect(shownGroups(menu)).toEqual([['Gamma (2)', ['gamma/docs', 'web app (uvicorn) · port 8000']]]));
    fireEvent.change(filter, { target: { value: 'nothing-like-this' } });
    await waitFor(() => expect(shownGroups(menu)).toEqual([]));
    expect(menu.textContent).toContain('Nothing else matches "nothing-like-this".');
  });

  it("a web server in another project is in its project's group; pointing at the row says what it is and that nothing is sent to it", async () => {
    handler = pages({ project: null, servers: [], sites: [], pages: [], remote: [] });
    show(session({ id: 'S2', cwd: '/home/owner' }));
    const menu = await openMenu();
    await within(menu).findByTestId('site-groups');
    const gamma = within(menu).getAllByTestId('site-group').find((g) => g.getAttribute('data-project') === 'Gamma')!;
    expect(within(gamma).getByText('web app (uvicorn) · port 8000')).toBeTruthy();
    expect(rowTip(gamma, 'web app (uvicorn) · port 8000')).toBe(SERVER.detail);
    expect(rowTip(gamma, 'gamma/docs')).toBe('gamma/docs detail');
  });

  it('a row opens its address in this window', async () => {
    handler = pages({ project: null, servers: [], sites: [], pages: [], remote: [] });
    const sent: string[] = [];
    vi.stubGlobal('WebSocket', class extends FakeWs { readyState = 1; send(m?: string) { if (m) sent.push(m); } });
    show(session({ id: 'S2', cwd: '/home/owner' }));
    const menu = await openMenu();
    await within(menu).findByTestId('site-groups');
    fireEvent.click(within(menu).getByText('gamma/docs'));
    expect(sent.map((m) => JSON.parse(m))).toContainEqual({ t: 'go', url: 'http://192.0.2.10/docs/' });
  });
});

describe.skipIf(!reactDevBuild)('Browser window: empty, it lists the sites by project', () => {
  /** The session's own group first (whole: nothing is listed above it here; a port the owner named in it), then the others. */
  const OWN = { key: 'project:/srv/www/test', kind: 'project', title: 'test', own: true, project: { name: 'test', path: '/srv/www/test' }, links: [link('192.0.2.10/test/', 'http://192.0.2.10/test/'), link('Test API · port 41234', 'http://localhost:41234/')] };

  it('lists every site by project, own project first, with no flat list of ports; the filter narrows it; a row opens', async () => {
    handler = pages({ project: '/srv/www/test', servers: [], sites: [], pages: [], remote: [] }, [OWN, ...GROUPS]);
    show(session({}));
    const ws = FakeWs.all[0];
    ws.open();
    const empty = await screen.findByTestId('browser-empty');
    expect(empty.textContent).toContain('A real Chrome, running on this server');
    expect(empty.textContent).toContain('or open one of the sites this server serves, listed by project');
    await waitFor(() => expect(shownGroups(empty).map((g) => g[0])).toEqual(['test (this project) (2)', 'alpha (2)', 'Gamma (2)', 'Not in a project (1)', 'Other web pages on this server (1)']));
    expect(shownGroups(empty)[0][1]).toEqual(['192.0.2.10/test/', 'Test API · port 41234']);
    expect(calls).toContain('/api/local/sites?session=S1');
    expect(calls.some((c) => c.startsWith('/api/local/ports'))).toBe(false); // the old flat list of ports is gone
    const filter = within(empty).getByTestId('browser-sites-filter');
    fireEvent.change(filter, { target: { value: 'localhost:41234/' } });
    await waitFor(() => expect(shownGroups(empty)).toEqual([['test (this project) (1)', ['Test API · port 41234']]]));
    fireEvent.change(filter, { target: { value: 'nothing-like-this' } });
    await waitFor(() => expect(empty.textContent).toContain('Nothing matches "nothing-like-this".'));
    fireEvent.change(filter, { target: { value: 'gamma' } });
    await waitFor(() => expect(shownGroups(empty)).toEqual([['Gamma (2)', ['gamma/docs', 'web app (uvicorn) · port 8000']]]));
    // Another project's web server is listed in its project's group; pointing at it says what it is.
    expect(rowTip(empty, 'web app (uvicorn) · port 8000')).toBe(SERVER.detail);
    fireEvent.click(within(empty).getByText('gamma/docs'));
    expect(ws.sent).toContainEqual({ t: 'go', url: 'http://192.0.2.10/docs/' });
    // Opening it is the owner's own choice, as with any row.
    fireEvent.click(within(empty).getByText('web app (uvicorn) · port 8000'));
    expect(ws.sent).toContainEqual({ t: 'go', url: 'http://localhost:8000/' });
  });

  it('goes when a page opens, and is read afresh when the window is empty again', async () => {
    handler = pages({ project: null, servers: [], sites: [], pages: [], remote: [] });
    show(session({ id: 'S2', cwd: '/home/owner' }));
    const ws = FakeWs.all[0];
    ws.open();
    await waitFor(() => expect(shownGroups(screen.getByTestId('browser-empty')).length).toBe(4));
    ws.msg({ t: 'nav', url: 'http://192.0.2.10/docs/', title: 'Docs' });
    expect(screen.queryByTestId('browser-empty')).toBeNull();
    ws.msg({ t: 'nav', url: 'about:blank', title: '' });
    await screen.findByTestId('browser-empty');
    await waitFor(() => expect(calls.filter((c) => c === '/api/local/sites?session=S2')).toHaveLength(2));
  });

  it('says so when this server serves nothing it can open', async () => {
    handler = pages({ project: null, servers: [], sites: [], pages: [], remote: [] }, []);
    show(session({ id: 'S2', cwd: '/home/owner' }));
    FakeWs.all[0].open();
    const empty = await screen.findByTestId('browser-empty');
    await waitFor(() => expect(empty.textContent).toContain('This server serves no sites this window can open right now.'));
  });
});
