import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import type { ProjectInfo, SessionView } from '../../lib/types';

// The Files page's default project when the active session runs on another box: its folder is
// a path on the box, so the page never opens this server's project at the same path for it. Invented stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/panels/Files/Files.boxes.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: string[] = [];
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string) => { calls.push(p); return p.startsWith('/api/files/tree') ? { entries: [] } : p.startsWith('/api/git/branches') ? { current: null, branches: [] } : {}; }) };
});
// Monaco is heavy and needs workers: stand-ins (no file is opened here).
vi.mock('@monaco-editor/react', () => ({ default: () => null, DiffEditor: () => null }));
vi.mock('./monaco', () => ({ monaco: {} }));
vi.mock('./files.css', () => ({}));

const { default: FilesPanel } = await import('./index');
const { useApp } = await import('../../store/app');

const PROJECTS = [{ name: 'first', path: '/srv/www/first', root: '/srv/www' }, { name: 'test', path: '/srv/www/test', root: '/srv/www' }] as ProjectInfo[];
const session = (extra: Partial<SessionView> = {}) => ({
  id: 'S1', tmux: 'cw-test-1', project: 'test', cwd: '/srv/www/test', status: 'idle', since: 0, activity: '', subagents: [], tasks: [],
  startedAt: 0, lastEventAt: 0, source: 'codeworks', ...extra,
}) as unknown as SessionView;
const select = () => screen.getByTestId('project-select') as HTMLSelectElement;

beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ projects: PROJECTS, events: [], fileVersions: {}, settings: null, loadProjects: async () => undefined });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe.skipIf(!reactDevBuild)("the Files page's default project", () => {
  it("ignores an active session on another box at the same path: it opens the first project, never this server's /srv/www/test", async () => {
    useApp.setState({ sessions: [session({ tmux: 'cw-lamp2-test-1', project: 'lamp2:test', host: 'lamp2' })], activeTmux: 'cw-lamp2-test-1' });
    render(createElement(FilesPanel, {}));
    await waitFor(() => expect(select().value).toBe('/srv/www/first'));
    expect(calls.some((c) => c.includes(encodeURIComponent('/srv/www/test')))).toBe(false);
  });

  it("follows an active this server session's project as before", async () => {
    useApp.setState({ sessions: [session()], activeTmux: 'cw-test-1' });
    render(createElement(FilesPanel, {}));
    await waitFor(() => expect(select().value).toBe('/srv/www/test'));
  });
});
