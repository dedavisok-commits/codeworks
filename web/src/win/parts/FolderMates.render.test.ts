import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act, createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { setSwitches } from '../../test/switches';

// Two sessions in one folder: New session's warning, Resume's question, and a running worksheet's "Also here" note.
// Invented stand-ins only; nothing reaches a server.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/FolderMates.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: string[] = [];
let handler: (path: string) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string) => { calls.push(p); return handler(p); }) };
});
vi.mock('./actions', () => ({ openSheet: vi.fn(async () => undefined) }));

const { default: NewSessionDialog } = await import('./NewSessionDialog');
const { AlsoHere, MatesConfirmHost } = await import('./FolderMates');
const { confirmMates, useMatesConfirm } = await import('./folderMates');
const { useApp } = await import('../../store/app');
type FolderMate = import('./folderMates').FolderMate;
type SessionView = import('../../lib/types').SessionView;

const mate = (extra: Partial<FolderMate> = {}): FolderMate => ({
  id: 'M1', tmux: 'cw-test-3', project: 'test', cwd: '/srv/www/test', status: 'working', activity: '', lastEventAt: Date.now(), outside: false,
  files: [{ path: '/srv/www/test/src/a.ts', shown: 'src/a.ts', at: Date.now() - 2 * 60_000 }, { path: '/srv/www/test/README.md', shown: 'README.md', at: Date.now() - 5 * 60_000 }],
  fileCount: 2, ...extra,
});
const wrap = (el: ReturnType<typeof createElement>) => render(createElement(FluentProvider, { theme: webLightTheme }, el));
const PROJECTS = [{ name: 'test', path: '/srv/www/test', root: '/srv/www' }, { name: 'demo', path: '/srv/www/demo', root: '/srv/www' }];

beforeEach(() => {
  setSwitches(); // Android tools, OpenClaw and Other boxes on, as on the home edition's first start
  calls.length = 0; handler = () => ({});
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ projects: PROJECTS, sessions: [], events: [], settings: { defaultModel: 'opus', defaultMode: 'auto', defaultEffort: 'high', allowBypass: false } as never, loadProjects: async () => undefined });
  useMatesConfirm.setState({ ask: null, hosts: 0 });
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

describe.skipIf(!reactDevBuild)('New session: another session in the folder', () => {
  it('names each session running in the folder picked, and still lets the session start', async () => {
    handler = (p) => (p === '/api/sessions-in-folder?folder=%2Fsrv%2Fwww%2Ftest' ? { mates: [mate(), mate({ id: 'M2', tmux: undefined, outside: true, status: 'idle', files: [], fileCount: 0 })] } : p === '/api/folders/recent' ? { recent: [] } : {});
    wrap(createElement(NewSessionDialog, { onClose: () => undefined, initialFolder: '/srv/www/test' }));
    const note = await screen.findByTestId('ns-mates');
    expect(note.textContent).toContain('2 other sessions are running in this folder');
    expect(screen.getAllByTestId('ns-mate').map((x) => x.textContent)).toEqual([
      'cw-test-3 is running here (working; last change 2 min ago: src/a.ts)',
      'session M2 (outside CodeWorks) is running here (idle; no file changes in the last hour)',
    ]);
    expect((screen.getByRole('button', { name: 'Start session' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('says nothing when the folder has no other session', async () => {
    handler = (p) => (p.startsWith('/api/sessions-in-folder') ? { mates: [] } : p === '/api/folders/recent' ? { recent: [] } : {});
    wrap(createElement(NewSessionDialog, { onClose: () => undefined, initialFolder: '/srv/www/demo' }));
    await waitFor(() => expect(calls).toContain('/api/sessions-in-folder?folder=%2Fsrv%2Fwww%2Fdemo'));
    expect(screen.queryByTestId('ns-mates')).toBeNull();
  });

  it("on a box, asks about that box's project on that box only", async () => {
    const BOXES = [{ id: 'lamp2', label: 'Lamp two', hasSnap: false }];
    useApp.setState({ settings: { defaultModel: 'opus', defaultMode: 'auto', defaultEffort: 'high', allowBypass: false, boxes: BOXES } as never });
    handler = (p) => {
      if (p === '/api/folders/recent') return { recent: [] };
      if (p === '/api/boxes') return { boxes: BOXES };
      if (p === '/api/boxes/status') return { boxes: [{ id: 'lamp2', connected: true, prepared: true }] };
      if (p === '/api/boxes/lamp2/projects') return [{ name: 'shop', path: '/home/dev/work/shop' }];
      if (p === '/api/sessions-in-folder?folder=%2Fhome%2Fdev%2Fwork%2Fshop&box=lamp2') return { mates: [mate({ host: 'lamp2', tmux: 'cw-lamp2-shop-1' })] };
      return { mates: [] };
    };
    wrap(createElement(NewSessionDialog, { onClose: () => undefined, initialFolder: '/srv/www/test' }));
    const where = await screen.findByTestId('ns-where');
    fireEvent.click(within(where).getByLabelText('Lamp two'));
    expect((await screen.findByTestId('ns-mate')).textContent).toContain('cw-lamp2-shop-1 is running here');
  });
});

describe.skipIf(!reactDevBuild)("Resume's question", () => {
  it('lists the sessions and answers Resume anyway or Cancel', async () => {
    wrap(createElement(MatesConfirmHost));
    let p: Promise<boolean> = Promise.resolve(false);
    act(() => { p = confirmMates([mate()]); });
    const dlg = await screen.findByTestId('mates-confirm');
    expect(dlg.textContent).toContain('Another session is running in that folder');
    expect(screen.getByTestId('mates-confirm-line').textContent).toBe('cw-test-3 is running here (working; last change 2 min ago: src/a.ts)');
    fireEvent.click(screen.getByRole('button', { name: 'Resume anyway' }));
    expect(await p).toBe(true);
    act(() => { p = confirmMates([mate()]); });
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(await p).toBe(false);
    await waitFor(() => expect(screen.queryByTestId('mates-confirm')).toBeNull());
  });
});

describe.skipIf(!reactDevBuild)("the worksheet's Also here note", () => {
  const me = { id: 'ME', tmux: 'cw-test-1', project: 'test', cwd: '/srv/www/test', status: 'working', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as SessionView;
  const both = { mates: [mate()], mine: [{ path: '/srv/www/test/README.md', shown: 'README.md', at: Date.now() - 60_000 }, { path: '/srv/www/test/b.ts', shown: 'b.ts', at: Date.now() - 90_000 }], mineCount: 2, both: ['/srv/www/test/README.md'] };

  it('names the others, and lists the files each changed with "both" on a file both sides changed', async () => {
    handler = (p) => (p === '/api/sessions/ME/mates' ? both : {});
    wrap(createElement(AlsoHere, { session: me, label: 'test-1' }));
    const btn = await screen.findByTestId('also-here');
    expect(btn.textContent).toBe('Also here: cw-test-3 · 1 file both changed');
    fireEvent.click(btn);
    const details = await screen.findByTestId('also-here-details');
    expect(within(details).getByText('cw-test-3 is running here (working; last change 2 min ago: src/a.ts)')).toBeTruthy();
    const theirs = within(details).getByTestId('also-here-files').querySelectorAll('li');
    expect([...theirs].map((li) => li.getAttribute('data-both'))).toEqual([null, 'true']);
    const mine = within(details).getByTestId('also-here-mine').querySelectorAll('li');
    expect([...mine].map((li) => li.textContent?.replace(/\d+ min ago|just now/, '').trim())).toEqual(['README.mdboth', 'b.ts']);
    expect(details.textContent).toContain('This session (test-1)');
  });

  it('shows nothing while the session is alone in its folder', async () => {
    handler = (p) => (p === '/api/sessions/ME/mates' ? { mates: [], mine: [], mineCount: 0, both: [] } : {});
    wrap(createElement(AlsoHere, { session: me, label: 'test-1' }));
    await waitFor(() => expect(calls).toContain('/api/sessions/ME/mates'));
    expect(screen.queryByTestId('also-here')).toBeNull();
  });

  it('asks again when a file change comes in, and when another session starts', async () => {
    let n = 0;
    handler = (p) => (p === '/api/sessions/ME/mates' ? (++n === 1 ? { mates: [], mine: [], mineCount: 0, both: [] } : both) : {});
    wrap(createElement(AlsoHere, { session: me, label: 'test-1' }));
    await waitFor(() => expect(n).toBe(1));
    act(() => { useApp.setState({ events: [{ id: 1, ts: Date.now(), session_id: 'M1', project: 'test', agent: 'main', kind: 'post_tool_use', summary: '', payload: { tool_name: 'Edit' } }] }); });
    expect(await screen.findByTestId('also-here', {}, { timeout: 3000 })).toBeTruthy();
    act(() => { useApp.setState({ sessions: [{ ...me, id: 'M9', cwd: '/srv/www/test' }] }); });
    await waitFor(() => expect(n).toBe(3));
  });
});
