import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/Composer.rewrite.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

// The server is a stand-in: a rewrite is answered here, never by Claude.
type Call = { path: string; body?: unknown; signal?: AbortSignal };
const calls: Call[] = [];
let rewriteAnswer: (body: { text: string }) => Promise<unknown> = async (b) => ({ text: `REWRITTEN: ${b.text}` });
let examAnswer: unknown = { exam: null };
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (path: string, opts?: { body?: unknown; signal?: AbortSignal }) => {
      calls.push({ path, body: opts?.body, signal: opts?.signal });
      if (path.endsWith('/rewrite')) return rewriteAnswer(opts!.body as { text: string });
      if (path === '/api/exam-mode') return examAnswer;
      return {};
    }),
  };
});
vi.mock('./MicButton', async () => {
  const { createElement: h } = await import('react');
  return { default: () => h('button', { 'data-testid': 'mic-button' }, 'Dictate') };
});

const { default: Composer } = await import('./Composer');
const { useApp } = await import('../../store/app');
const { wasInserted, markInserted } = await import('./messageBox');
const { REWRITE_STALE, REWRITE_SAME } = await import('./RewriteButton');

const session = { id: 'S-rw', tmux: 'cw-p-rw', project: 'p', cwd: '/p', status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;
const show = (short = false) => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Composer, { session, short })));
const box = () => screen.getByRole('textbox') as HTMLTextAreaElement;
const type = (v: string) => fireEvent.change(box(), { target: { value: v } });
const rewriteBtn = () => screen.getByTestId('composer-rewrite') as HTMLButtonElement;
const sent = () => calls.filter((c) => c.path.endsWith('/input'));
const rewrites = () => calls.filter((c) => c.path.endsWith('/rewrite'));

beforeEach(() => {
  localStorage.clear();
  calls.length = 0;
  rewriteAnswer = async (b) => ({ text: `REWRITTEN: ${b.text}` });
  examAnswer = { exam: null };
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ projects: [], sessions: [], activeTmux: null, loadProjects: async () => undefined });
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

describe.skipIf(!reactDevBuild)('Rewrite and Revert in the message box', () => {
  it('Rewrite is greyed out while the box is empty, and sits above Dictate', () => {
    show();
    expect(rewriteBtn().disabled).toBe(true);
    type('   ');
    expect(rewriteBtn().disabled).toBe(true);
    type('fix the bug');
    expect(rewriteBtn().disabled).toBe(false);
    const row = screen.getByTestId('composer-send-row');
    const order = [...row.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid'));
    expect(order.indexOf('composer-rewrite')).toBeLessThan(order.indexOf('mic-button'));
    expect(screen.queryByTestId('composer-revert')).toBeNull();
  });

  it('replaces the text with the rewrite, never sends it, and marks it as text CodeWorks put there', async () => {
    show();
    type('fix teh bug');
    await act(async () => { fireEvent.click(rewriteBtn()); });
    await waitFor(() => expect(box().value).toBe('REWRITTEN: fix teh bug'));
    expect(rewrites()).toHaveLength(1);
    expect(rewrites()[0]).toMatchObject({ path: '/api/sessions/S-rw/rewrite', body: { text: 'fix teh bug' } });
    expect(sent()).toHaveLength(0);
    expect(wasInserted('S-rw')).toBe(true);
    expect(screen.getByTestId('composer-revert')).toBeTruthy();
    expect(localStorage.getItem('cw-draft:S-rw')).toBe('REWRITTEN: fix teh bug');
  });

  it('drops a rewrite that comes back after the text changed, with a note', async () => {
    let release!: (v: unknown) => void;
    rewriteAnswer = () => new Promise((r) => { release = r; });
    show();
    type('first words');
    await act(async () => { fireEvent.click(rewriteBtn()); });
    expect(rewriteBtn().textContent).toContain('Rewriting');
    expect(box().disabled).toBe(false); // the box stays his
    type('first words, and more');
    await act(async () => { release({ text: 'REWRITTEN' }); });
    expect(box().value).toBe('first words, and more');
    expect(screen.getByText(REWRITE_STALE)).toBeTruthy();
    expect(screen.queryByTestId('composer-revert')).toBeNull();
  });

  it('a rewrite that comes back after Send is dropped quietly', async () => {
    let release!: (v: unknown) => void;
    rewriteAnswer = () => new Promise((r) => { release = r; });
    show();
    type('send me');
    await act(async () => { fireEvent.click(rewriteBtn()); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Send/ })); });
    expect(sent()).toHaveLength(1);
    expect(box().value).toBe('');
    await act(async () => { release({ text: 'REWRITTEN' }); });
    expect(box().value).toBe('');
    expect(screen.queryByText(REWRITE_STALE)).toBeNull();
  });

  it('Revert brings back his own words from before the first Rewrite, after two rewrites and an edit', async () => {
    show();
    type('my own words');
    await act(async () => { fireEvent.click(rewriteBtn()); });
    await waitFor(() => expect(box().value).toBe('REWRITTEN: my own words'));
    type('REWRITTEN: my own words, edited');
    await act(async () => { fireEvent.click(rewriteBtn()); });
    await waitFor(() => expect(box().value).toBe('REWRITTEN: REWRITTEN: my own words, edited'));
    expect(rewrites()[1].body).toEqual({ text: 'REWRITTEN: my own words, edited' }); // the second press rewrites what is there
    fireEvent.click(screen.getByTestId('composer-revert'));
    expect(box().value).toBe('my own words');
    expect(wasInserted('S-rw')).toBe(false); // his words count as his again
    expect(screen.queryByTestId('composer-revert')).toBeNull();
    expect(sent()).toHaveLength(0);
  });

  it('Revert keeps the mark when his original held text CodeWorks had put there', async () => {
    localStorage.setItem('cw-draft:S-rw', 'picked text');
    markInserted('S-rw');
    show();
    await act(async () => { fireEvent.click(rewriteBtn()); });
    await waitFor(() => expect(box().value).toBe('REWRITTEN: picked text'));
    fireEvent.click(screen.getByTestId('composer-revert'));
    expect(box().value).toBe('picked text');
    expect(wasInserted('S-rw')).toBe(true);
  });

  it('the rewrite and his original survive a reload, and Revert still works', async () => {
    show();
    type('before reload');
    await act(async () => { fireEvent.click(rewriteBtn()); });
    await waitFor(() => expect(box().value).toBe('REWRITTEN: before reload'));
    cleanup();
    show();
    expect(box().value).toBe('REWRITTEN: before reload');
    fireEvent.click(screen.getByTestId('composer-revert'));
    expect(box().value).toBe('before reload');
  });

  it('sending or clearing the box takes Revert away', async () => {
    show();
    type('words');
    await act(async () => { fireEvent.click(rewriteBtn()); });
    await waitFor(() => expect(screen.getByTestId('composer-revert')).toBeTruthy());
    type('');
    await waitFor(() => expect(screen.queryByTestId('composer-revert')).toBeNull());
    expect(localStorage.getItem('cw-draft-original:S-rw')).toBeNull();
  });

  it('an error leaves the text as it was and says why', async () => {
    rewriteAnswer = async () => { throw new Error('No answer from Claude within a minute, so your text was left as it was. Press Rewrite to try again.'); };
    show();
    type('keep me');
    await act(async () => { fireEvent.click(rewriteBtn()); });
    expect(box().value).toBe('keep me');
    expect(screen.getByText(/No answer from Claude within a minute/)).toBeTruthy();
    expect(rewriteBtn().disabled).toBe(false);
  });

  it('is hidden while an exam is on', async () => {
    examAnswer = { exam: { until: Date.now() + 3_600_000, untilText: '12:00', held: false } };
    show();
    type('words');
    await waitFor(() => expect(screen.queryByTestId('composer-rewrite')).toBeNull());
  });

  it('the short (tablet) send row holds Rewrite, Dictate and Send in one row, Rewrite as an icon only', () => {
    show(true);
    const row = screen.getByTestId('composer-send-row');
    expect(getComputedStyle(row).flexDirection).toBe('row');
    expect(row.contains(rewriteBtn())).toBe(true);
    expect(row.contains(screen.getByTestId('mic-button'))).toBe(true);
    expect(row.contains(screen.getByRole('button', { name: /Send/ }))).toBe(true);
    expect(rewriteBtn().textContent).toBe('');
    expect(rewriteBtn().getAttribute('aria-label')).toBe('Rewrite');
  });

  it('sending a rewrite sends it as text CodeWorks put there (word: false), never as his own go-ahead', async () => {
    show();
    type('approved, go ahead');
    await act(async () => { fireEvent.click(rewriteBtn()); });
    await waitFor(() => expect(box().value).toBe('REWRITTEN: approved, go ahead'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Send/ })); });
    expect(sent()).toHaveLength(1);
    expect(sent()[0].body).toMatchObject({ text: 'REWRITTEN: approved, go ahead', word: false });
  });

  it('a rewrite that changes nothing leaves his words his own, and says so', async () => {
    rewriteAnswer = async (b) => ({ text: b.text.trim() });
    show();
    type('already clear');
    await act(async () => { fireEvent.click(rewriteBtn()); });
    expect(box().value).toBe('already clear');
    expect(screen.getByText(REWRITE_SAME)).toBeTruthy();
    expect(wasInserted('S-rw')).toBe(false);
    expect(screen.queryByTestId('composer-revert')).toBeNull();
  });

  it('closing the window mid-rewrite gives the request up (the server then stops the run)', async () => {
    rewriteAnswer = () => new Promise(() => undefined);
    show();
    type('words');
    await act(async () => { fireEvent.click(rewriteBtn()); });
    const sig = rewrites()[0].signal!;
    expect(sig.aborted).toBe(false);
    cleanup();
    expect(sig.aborted).toBe(true);
  });
});
