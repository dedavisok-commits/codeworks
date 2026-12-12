import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { FeatureInfo } from '../types';
import type { SessionView } from '../../lib/types';

// Right-sized specs on the screens: the Size row in the Interview me dialog (sent as parts['right-sized-specs']), Start from a
// spec folder, and Export as… on the finished card. Gone while the feature is off.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/features/right-sized-specs/rightSizedSpecs.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: Record<string, unknown> }> = [];
let reply: (p: string, body?: Record<string, unknown>) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: Record<string, unknown> } = {}) => { calls.push({ path: p, ...opts }); return reply(p, opts.body); }) };
});
vi.mock('../../win/parts/actions', () => ({ openSheet: vi.fn(async () => undefined), ago: () => 'now' }));

const hoisted = vi.hoisted(() => ({ info: [] as unknown[] }));
vi.mock('../all', async () => {
  const { feature } = await import('./index');
  return { WEB_FEATURES: [feature], WEB_FEATURE_PROBLEMS: [] };
});
vi.mock('../state', () => ({
  useFeatures: () => hoisted.info,
  useFeatureOn: (id: string) => !!(hoisted.info as FeatureInfo[]).find((f) => f.id === id)?.on,
  featureOnNow: (id: string) => !!(hoisted.info as FeatureInfo[]).find((f) => f.id === id)?.on,
  refreshFeatures: async () => undefined,
}));

const { default: InterviewDialog } = await import('../../win/parts/InterviewDialog');
const { default: ExportBlock } = await import('./ExportBlock');
const { useApp } = await import('../../store/app');

const info = (on: boolean): FeatureInfo => ({ id: 'right-sized-specs', title: 'Right-sized specs', description: '', group: 'eng', edition: 'both', on, switchable: true });
const show = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(InterviewDialog, { onClose: () => undefined, initialProject: '/work/lab' })));
const typeIdea = (t: string) => fireEvent.change(screen.getByLabelText('Your idea'), { target: { value: t } });
const startBtn = () => screen.getByRole('button', { name: 'Start the interview' }) as HTMLButtonElement;
const started = () => calls.find((c) => c.path === '/api/interviews');

beforeEach(() => {
  calls.length = 0; reply = (p) => (p === '/api/interviews' ? { tmux: 'cw-test-1', sessionId: 'S1' } : {});
  hoisted.info = [info(true)];
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ projects: [{ name: 'test', path: '/work/lab', root: '/work' }] as never, settings: { defaultModel: 'opus', defaultMode: 'auto', defaultEffort: 'high' } as never, loadProjects: async () => undefined });
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

describe.skipIf(!reactDevBuild)('Right-sized specs › Interview me dialog', () => {
  it('shows the three sizes with Standard picked and one line saying what the picked size does', async () => {
    show();
    expect(await screen.findByTestId('iv-size')).toBeTruthy();
    expect((screen.getByRole('radio', { name: 'Standard' }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByTestId('iv-size-line').textContent).toMatch(/8 to 15 questions/);
    fireEvent.click(screen.getByRole('radio', { name: 'Quick' }));
    await waitFor(() => expect(screen.getByTestId('iv-size-line').textContent).toMatch(/short spec for a small job/));
  });

  it('sends the size as parts only when one was picked', async () => {
    show();
    typeIdea('Add a delete button');
    fireEvent.click(startBtn());
    await waitFor(() => expect(started()).toBeTruthy());
    expect(started()!.body).not.toHaveProperty('parts');
    cleanup(); calls.length = 0;
    show();
    typeIdea('Add a delete button');
    fireEvent.click(await screen.findByRole('radio', { name: 'Full' }));
    fireEvent.click(startBtn());
    await waitFor(() => expect(started()).toBeTruthy());
    expect(started()!.body).toMatchObject({ idea: 'Add a delete button', parts: { 'right-sized-specs': { size: 'full' } } });
  });

  it('Start from a spec folder fills the idea box, or shows the server\'s reason', async () => {
    reply = (p, b) => {
      if (p === '/api/right-sized-specs/read-folder') {
        if (b?.folder === 'nope') throw new Error('No spec folder with Markdown files there');
        return { layout: 'speckit', files: ['spec.md', 'tasks.md'], idea: 'Start from the existing GitHub Spec Kit spec in specs/001-x/ ...', truncated: false };
      }
      return {};
    };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Start from a spec folder…' }));
    const input = screen.getByLabelText('Spec folder inside the project');
    fireEvent.change(input, { target: { value: 'nope' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use this folder' }));
    expect(await screen.findByText('No spec folder with Markdown files there')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Spec folder inside the project'), { target: { value: 'specs/001-x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use this folder' }));
    await waitFor(() => expect((screen.getByLabelText('Your idea') as HTMLTextAreaElement).value).toMatch(/^Start from the existing GitHub Spec Kit/));
    expect(calls.filter((c) => c.path === '/api/right-sized-specs/read-folder').at(-1)!.body).toEqual({ project: '/work/lab', folder: 'specs/001-x', room: 4000 });
  });

  it('what was typed stays: the folder text goes after it, and the server is told how much room is left', async () => {
    reply = (p) => (p === '/api/right-sized-specs/read-folder' ? { layout: 'kiro', files: ['requirements.md'], idea: 'FOLDER TEXT', truncated: false } : {});
    show();
    typeIdea('My own words');
    fireEvent.click(await screen.findByRole('button', { name: 'Start from a spec folder…' }));
    fireEvent.change(screen.getByLabelText('Spec folder inside the project'), { target: { value: '.kiro/specs/x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use this folder' }));
    await waitFor(() => expect((screen.getByLabelText('Your idea') as HTMLTextAreaElement).value).toBe('My own words\n\nFOLDER TEXT'));
    expect(calls.filter((c) => c.path === '/api/right-sized-specs/read-folder').at(-1)!.body).toEqual({ project: '/work/lab', folder: '.kiro/specs/x', room: 4000 - 'My own words'.length - 2 });
  });

  it('draws nothing and sends no parts while the feature is off', async () => {
    hoisted.info = [info(false)];
    show();
    typeIdea('Add a delete button');
    expect(screen.queryByTestId('iv-size')).toBeNull();
    fireEvent.click(startBtn());
    await waitFor(() => expect(started()).toBeTruthy());
    expect(started()!.body).not.toHaveProperty('parts');
  });
});

describe.skipIf(!reactDevBuild)('Right-sized specs › Export as… on the finished card', () => {
  const session = { id: 'S1', tmux: 'cw-test-1' } as unknown as SessionView;
  it('exports in the chosen layout and says where it went and what the spec lacked', async () => {
    reply = () => ({ label: 'Kiro', dir: '.kiro/specs/parts', written: ['a', 'b', 'c'], missing: ['Open questions'], notes: [] });
    render(createElement(FluentProvider, { theme: webLightTheme }, createElement(ExportBlock, { session, specPath: 'docs/specs/parts.md' })));
    fireEvent.click(screen.getByRole('button', { name: 'Export as…' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Kiro/ }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Written to \.kiro\/specs\/parts\/ \(3 files\)/));
    expect(screen.getByRole('status').textContent).toMatch(/nothing for: Open questions/);
    expect(calls[0]).toMatchObject({ path: '/api/right-sized-specs/export', body: { sessionId: 'S1', layout: 'kiro' } });
  });

  it('shows the reason when it fails', async () => {
    reply = () => { throw new Error('The spec file is not there yet'); };
    render(createElement(FluentProvider, { theme: webLightTheme }, createElement(ExportBlock, { session, specPath: 'x.md' })));
    fireEvent.click(screen.getByRole('button', { name: 'Export as…' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Spec Kit/ }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Not exported: The spec file is not there yet/);
  });
});
