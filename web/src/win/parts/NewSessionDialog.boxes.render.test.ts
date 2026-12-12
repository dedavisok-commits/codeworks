import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { setSwitches } from '../../test/switches';

// New session › Where: this server, or a prepared and connected box, whose projects
// come from the box. All boxes, paths and names here are invented stand-ins; nothing connects anywhere.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/NewSessionDialog.boxes.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: unknown }> = [];
let handler: (path: string) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => { calls.push({ path: p, ...opts }); return handler(p); }) };
});
const opened: unknown[] = [];
vi.mock('./actions', () => ({ openSheet: vi.fn(async (p: unknown) => { opened.push(p); }) }));

const { ApiError } = await import('../../lib/api');
const { default: NewSessionDialog } = await import('./NewSessionDialog');
const { useApp } = await import('../../store/app');
const { BOX } = await import('../../lib/box');

const PROJECTS = [{ name: 'test', path: '/srv/www/test', root: '/srv/www' }];
const BOXES = [
  { id: 'lamp2', label: 'Lamp two', address: '10.9.8.7', user: 'dev', sshPort: 22, projectRoots: ['/home/dev/work'], hasSnap: false },
  { id: 'den', label: 'Den box', address: '10.9.8.6', user: 'dev', sshPort: 22, projectRoots: ['/srv/p'], hasSnap: true },
  { id: 'attic', label: 'Attic', address: '10.9.8.5', user: 'dev', sshPort: 22, projectRoots: ['/srv/p'], hasSnap: false },
];
// lamp2 and den are ready; attic is connected but was never prepared.
const STATUS = [
  { id: 'lamp2', connected: true, prepared: true, lastError: null, since: 1, hostKey: null },
  { id: 'den', connected: true, prepared: true, lastError: null, since: 1, hostKey: null },
  { id: 'attic', connected: true, prepared: false, lastError: null, since: 1, hostKey: null },
];
const LAMP_PROJECTS = [{ name: 'shop', path: '/home/dev/work/shop' }, { name: 'blog', path: '/home/dev/work/blog' }];
function serve(p: string): unknown {
  if (p === '/api/folders/recent') return { recent: [] };
  if (p === '/api/boxes') return { boxes: BOXES };
  if (p === '/api/boxes/status') return { boxes: STATUS };
  if (p === '/api/boxes/lamp2/projects') return LAMP_PROJECTS;
  if (p === '/api/boxes/den/projects') return [{ name: 'notes', path: '/srv/p/notes' }];
  if (p === '/api/sessions') return { tmux: 'cw-lamp2-shop-1', sessionId: 'S9' };
  return {};
}

const show = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(NewSessionDialog, { onClose: () => undefined, initialFolder: '/srv/www/test' })));
const startButton = () => screen.getByRole('button', { name: 'Start session' }) as HTMLButtonElement;
const where = () => screen.getByTestId('ns-where');
const pick = (label: string) => fireEvent.click(within(where()).getByLabelText(label));
const posted = () => calls.filter((c) => c.path === '/api/sessions').map((c) => c.body as Record<string, unknown>);

beforeEach(() => {
  setSwitches(); // Android tools, OpenClaw and Other boxes on, as on the home edition's first start
  calls.length = 0; opened.length = 0; localStorage.clear();
  handler = serve;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ projects: PROJECTS, settings: { defaultModel: 'opus', defaultMode: 'auto', defaultEffort: 'high', allowBypass: false, boxes: BOXES } as never, loadProjects: async () => undefined });
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); localStorage.clear(); });

describe.skipIf(!reactDevBuild)('New session › Where', () => {
  it('with no boxes in Settings: no Where choice, and the box list is never asked for', async () => {
    useApp.setState({ settings: { defaultModel: 'opus', defaultMode: 'auto', defaultEffort: 'high', allowBypass: false } as never });
    show();
    await waitFor(() => expect(calls.some((c) => c.path === '/api/folders/recent')).toBe(true));
    expect(screen.queryByTestId('ns-where')).toBeNull();
    expect(calls.some((c) => c.path.startsWith('/api/boxes'))).toBe(false);
    expect(screen.getByTestId('ns-folder')).toBeTruthy();
    expect(screen.getByTestId('ns-browse')).toBeTruthy();
  });

  it('with Other boxes switched off: no Where choice even with boxes saved, and the box list is never asked for', async () => {
    setSwitches(['android-tools', 'openclaw']);
    show();
    await waitFor(() => expect(calls.some((c) => c.path === '/api/folders/recent')).toBe(true));
    expect(screen.queryByTestId('ns-where')).toBeNull();
    expect(calls.some((c) => c.path.startsWith('/api/boxes'))).toBe(false);
  });

  it('Coordinator, on by default here, starts unticked on another box (2026-11-22), and comes back when Where does', async () => {
    useApp.setState({ settings: { defaultModel: 'opus', defaultMode: 'auto', defaultEffort: 'high', allowBypass: false, boxes: BOXES, coordinator: true } as never });
    show();
    await waitFor(() => expect(screen.getByTestId('ns-where')).toBeTruthy());
    const here = () => within(where()).getAllByRole('radio')[0]; // this server, the first choice
    const coord = () => screen.getByRole('checkbox', { name: /^Coordinator/ }) as HTMLInputElement;
    expect(coord().checked).toBe(true);
    pick('Lamp two');
    await waitFor(() => expect(coord().checked).toBe(false));
    fireEvent.click(here());
    await waitFor(() => expect(coord().checked).toBe(true));
    // Set by hand, it stays as he set it.
    fireEvent.click(coord());
    expect(coord().checked).toBe(false);
    pick('Lamp two');
    fireEvent.click(here());
    expect(coord().checked).toBe(false);
  });

  it('offers this server (picked) and only the boxes that are prepared and connected', async () => {
    show();
    await waitFor(() => expect(screen.getByTestId('ns-where')).toBeTruthy());
    const radios = within(where()).getAllByRole('radio') as HTMLInputElement[];
    expect(radios.map((r) => r.labels?.[0]?.textContent)).toEqual([BOX, 'Lamp two', 'Den box']);
    expect(radios[0].checked).toBe(true);
    // This server keeps its folder, Browse… and snapshot as before.
    expect(screen.getByTestId('ns-folder')).toBeTruthy();
    expect(screen.getByText(/^Take a snapshot at start \(/)).toBeTruthy();
  });

  it('a box lists its own projects, offers no folders or Browse…, says why, and starts there with { box, project: path }', async () => {
    show();
    await waitFor(() => expect(screen.getByTestId('ns-where')).toBeTruthy());
    pick('Lamp two');
    await waitFor(() => expect(calls.some((c) => c.path === '/api/boxes/lamp2/projects')).toBe(true));
    expect(screen.queryByTestId('ns-folder')).toBeNull();
    expect(screen.queryByTestId('ns-browse')).toBeNull();
    expect(screen.getByTestId('ns-box-only-projects').textContent).toMatch(/folder sessions, Browse… and Interview me aren't available there yet/);
    // lamp2 has no snap: no snapshot checkbox at all.
    expect(screen.queryByText(/snapshot/i)).toBeNull();
    const box = screen.getByTestId('ns-box-project');
    await waitFor(() => expect(box.textContent).toBe('shop'));
    fireEvent.click(box);
    fireEvent.click(await screen.findByRole('option', { name: /blog/ }));
    await waitFor(() => expect(startButton().disabled).toBe(false));
    fireEvent.click(startButton());
    await waitFor(() => expect(opened).toHaveLength(1));
    expect(posted()).toHaveLength(1);
    expect(posted()[0]).toMatchObject({ box: 'lamp2', project: '/home/dev/work/blog', snapshot: false, model: 'opus', permissionMode: 'auto', effort: 'high' });
    expect(opened[0]).toEqual({ sessionId: 'S9', tmux: 'cw-lamp2-shop-1', cwd: '/home/dev/work/blog' });
  });

  it('a box with snap offers its own snapshot', async () => {
    show();
    await waitFor(() => expect(screen.getByTestId('ns-where')).toBeTruthy());
    pick('Den box');
    await waitFor(() => expect(screen.getByTestId('ns-box-project').textContent).toBe('notes'));
    expect(screen.getByTestId('ns-box-snapshot')).toBeTruthy();
    expect(screen.getByText('Take a snapshot on Den box at start (its snap command)')).toBeTruthy();
    fireEvent.click(startButton());
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0]).toMatchObject({ box: 'den', project: '/srv/p/notes', snapshot: true });
  });

  it("shows the box's own error when its projects can't be listed, and starts nothing", async () => {
    handler = (p) => { if (p === '/api/boxes/lamp2/projects') throw new ApiError(502, 'Lamp two could not be reached'); return serve(p); };
    show();
    await waitFor(() => expect(screen.getByTestId('ns-where')).toBeTruthy());
    pick('Lamp two');
    await waitFor(() => expect(screen.getByTestId('ns-box-error').textContent).toBe('Lamp two could not be reached'));
    expect(startButton().disabled).toBe(true);
  });

  it('a box with no projects says so and starts nothing', async () => {
    handler = (p) => (p === '/api/boxes/lamp2/projects' ? [] : serve(p));
    show();
    await waitFor(() => expect(screen.getByTestId('ns-where')).toBeTruthy());
    pick('Lamp two');
    await waitFor(() => expect(screen.getByTestId('ns-box-empty')).toBeTruthy());
    expect(startButton().disabled).toBe(true);
  });

  it('back on this server it starts in the folder as before, with no box', async () => {
    show();
    await waitFor(() => expect(screen.getByTestId('ns-where')).toBeTruthy());
    pick('Lamp two');
    await waitFor(() => expect(screen.getByTestId('ns-box-project').textContent).toBe('shop'));
    pick(BOX);
    await waitFor(() => expect(screen.getByTestId('ns-folder')).toBeTruthy());
    fireEvent.click(startButton());
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0]).toMatchObject({ project: '/srv/www/test', snapshot: true });
    expect('box' in posted()[0]).toBe(false);
  });
});
