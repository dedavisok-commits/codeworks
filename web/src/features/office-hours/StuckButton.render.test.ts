import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import StuckButton from './StuckButton';
import { feature } from './index';
import { pickEntries } from '../Slot';
import type { FeatureInfo } from '../types';
import type { SessionView } from '../../lib/types';
import { scan } from '../../test/a11y/scan';

// The office-hours packet's "I'm stuck" button and dialog. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/office-hours/StuckButton.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const TITLES = { words: 'What I am stuck on', prompts: 'My last prompts', errors: 'Errors still open', tried: 'What was tried', files: 'Files changed', commits: 'Commits', git: 'Where the project is' };
const session = { id: 'S1', cwd: '/srv/p/demo' } as unknown as SessionView;
let bodies: unknown[] = [];

beforeEach(() => {
  bodies = [];
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    const b = JSON.parse(String(init?.body ?? '{}')) as { parts: string[]; words: string };
    bodies.push(b);
    return new Response(JSON.stringify({ text: `# I'm stuck: demo\n${b.words}\n${b.parts.join(',')}`, cut: false, counts: { words: b.words ? 1 : 0, prompts: 2, errors: 1, tried: 3, files: 1, commits: 0, git: 1 }, titles: TITLES }), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('slot', () => {
  it('is drawn only while the feature is on', () => {
    const info = (on: boolean): FeatureInfo => ({ id: 'office-hours', title: 'Office-hours packet', description: '', group: 'edu', edition: 'both', on, switchable: false });
    expect(pickEntries([feature], [info(true)], 'conversation.header')).toHaveLength(1);
    expect(pickEntries([feature], [info(false)], 'conversation.header')).toHaveLength(0);
  });
});

describe.skipIf(!reactDevBuild)('StuckButton', () => {
  const show = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(StuckButton, { session })));

  it('opens the dialog with the page, the parts and their counts, and a read-before-you-share warning', async () => {
    show();
    fireEvent.click(screen.getByTestId('oh-open'));
    await waitFor(() => expect(screen.getByTestId('oh-page').textContent).toMatch(/^# I'm stuck: demo/), { timeout: 3000 });
    expect(screen.getByText(/Read this before you share it/)).toBeTruthy();
    expect(screen.getByText('Errors still open (1)')).toBeTruthy();
    expect(await scan(document.body)).toEqual([]);
  });

  it('sends the words and the parts ticked, asking once after a burst of typing', async () => {
    show();
    fireEvent.click(screen.getByTestId('oh-open'));
    await waitFor(() => expect(bodies).toHaveLength(1), { timeout: 3000 });
    fireEvent.change(screen.getByTestId('oh-words'), { target: { value: 'I' } });
    fireEvent.change(screen.getByTestId('oh-words'), { target: { value: 'I am stuck' } });
    fireEvent.click(screen.getByTestId('oh-part-tried'));
    await waitFor(() => expect(bodies).toHaveLength(2), { timeout: 3000 });
    expect(bodies[1]).toMatchObject({ session: 'S1', words: 'I am stuck', parts: ['words', 'prompts', 'errors', 'files', 'commits', 'git'] });
    expect(typeof (bodies[1] as { tz?: unknown }).tz).toBe('string');
  });

  it('copies exactly the page shown', async () => {
    const written: string[] = [];
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (s: string) => { written.push(s); } } });
    show();
    fireEvent.click(screen.getByTestId('oh-open'));
    await waitFor(() => expect(screen.getByTestId('oh-page').textContent).toMatch(/demo/), { timeout: 3000 });
    fireEvent.click(screen.getByTestId('oh-copy'));
    await waitFor(() => screen.getByTestId('oh-done'), { timeout: 3000 });
    expect(written[0]).toBe(screen.getByTestId('oh-page').textContent);
  });

  it('never copies a page built for other choices: untick a part and press Copy at once, nothing is copied until it is rebuilt', async () => {
    const written: string[] = [];
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (s: string) => { written.push(s); } } });
    show();
    fireEvent.click(screen.getByTestId('oh-open'));
    await waitFor(() => expect((screen.getByTestId('oh-copy') as HTMLButtonElement).disabled).toBe(false), { timeout: 3000 });
    fireEvent.click(screen.getByTestId('oh-part-prompts'));
    expect((screen.getByTestId('oh-copy') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('oh-copy').textContent).toBe('Updating…');
    fireEvent.click(screen.getByTestId('oh-copy'));
    fireEvent.click(screen.getByTestId('oh-download'));
    expect(written).toEqual([]);
    await waitFor(() => expect((screen.getByTestId('oh-copy') as HTMLButtonElement).disabled).toBe(false), { timeout: 3000 });
    expect(screen.getByTestId('oh-page').textContent).not.toContain('prompts');
  });

  it('a failed rebuild leaves nothing to copy', async () => {
    show();
    fireEvent.click(screen.getByTestId('oh-open'));
    await waitFor(() => expect((screen.getByTestId('oh-copy') as HTMLButtonElement).disabled).toBe(false), { timeout: 3000 });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'No packet for that session' }), { status: 404, headers: { 'content-type': 'application/json' } })));
    fireEvent.change(screen.getByTestId('oh-words'), { target: { value: 'x' } });
    await waitFor(() => screen.getByTestId('oh-error'), { timeout: 3000 });
    expect((screen.getByTestId('oh-copy') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('oh-page').textContent).toBe('…');
  });

  it('is not drawn for a session on another box', () => {
    render(createElement(FluentProvider, { theme: webLightTheme }, createElement(StuckButton, { session: { ...session, host: 'otherbox' } as SessionView })));
    expect(screen.queryByTestId('oh-open')).toBeNull();
  });
});
