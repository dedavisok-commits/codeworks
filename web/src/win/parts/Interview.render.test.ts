import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/Interview.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: unknown }> = [];
let handler: (path: string, opts: { body?: unknown }) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => { calls.push({ path: p, ...opts }); return handler(p, opts); }) };
});

const { default: InterviewView, SpecDoc, progressText, changeMessage } = await import('./Interview');
const { default: QuestionCard } = await import('./QuestionCard');
const { useApp } = await import('../../store/app');

const PICKER = fs.readFileSync(path.join(import.meta.dirname, '../../../../server/test/fixtures/ask-picker-screen.txt'), 'utf8');
const session = {
  id: 'S1', tmux: 'cw-test-1', project: 'test', cwd: '/srv/www/test', status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks',
  interview: { idea: 'A parts screen', spec: '/srv/www/test/docs/specs/a-parts-screen.md' },
} as unknown as SessionView;
const wrap = (el: ReturnType<typeof createElement>) => createElement(FluentProvider, { theme: webLightTheme }, el);
const state = (over: Record<string, unknown> = {}) => ({
  idea: 'A parts screen', specPath: 'docs/specs/a-parts-screen.md', spec: '# Parts\nStatus: draft\n', specAt: Date.now(), finished: false,
  questions: [{ id: 't1:0', question: 'Who uses it?', header: '1 of ~8', options: [{ label: 'Shop floor' }, { label: 'Office' }], answer: 'Office' }],
  progress: { n: 2, total: 8 }, decideLabel: 'Not sure, you decide', planPrompt: 'Plan the build from the spec in docs/specs/a-parts-screen.md.', planned: false, ...over,
});

beforeEach(() => { calls.length = 0; vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); });
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

describe('Interview helpers', () => {
  it('progress: Claude\'s own estimate, never 100% before the spec is finished', () => {
    expect(progressText({ questions: [], progress: { n: 3, total: 12 }, finished: false })).toEqual({ value: 2 / 12, label: 'Question 3 of about 12 · about 9 more after this' });
    expect(progressText({ questions: [], progress: { n: 12, total: 12 }, finished: false }).value).toBeLessThan(1);
    expect(progressText({ questions: [], progress: null, finished: false }).label).toMatch(/reading the project/);
    expect(progressText({ questions: [{ answer: 'x' } as never], progress: null, finished: true })).toEqual({ value: 1, label: 'Finished · 1 question answered' });
  });

  it('the change message names the question and the new answer', () => {
    expect(changeMessage('Who uses it?', 'Both')).toBe('I\'m changing my answer to "Who uses it?": Both\nUpdate the spec, then carry on with the interview.');
  });
});

describe.skipIf(!reactDevBuild)('Interview window', () => {
  it('the spec shows as text only: headings, lists, checkboxes, and markup stays text', () => {
    render(wrap(createElement(SpecDoc, { text: '# Parts\nStatus: draft\n\n## Users\n- **Office** staff\n- [x] done\n<img src=x onerror=alert(1)>' })));
    const doc = screen.getByTestId('interview-spec');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Parts');
    expect(doc.querySelector('b')?.textContent).toBe('Office');
    expect(doc.textContent).toContain('☑ done');
    expect(doc.querySelector('img')).toBeNull();
    expect(doc.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('shows progress, the answers so far, and changing one sends the change message', async () => {
    handler = (p) => (p.startsWith('/api/interviews/') ? state() : { ok: true });
    render(wrap(createElement(InterviewView, { session })));
    await waitFor(() => expect(screen.getByTestId('interview-progress').textContent).toBe('Question 2 of about 8 · about 6 more after this'));
    expect(screen.getByTestId('interview-answered').textContent).toContain('Office');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Parts');
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    fireEvent.click(screen.getByRole('button', { name: 'Shop floor' }));
    await waitFor(() => expect(calls.some((c) => c.path === '/api/sessions/cw-test-1/input')).toBe(true));
    expect(calls.find((c) => c.path === '/api/sessions/cw-test-1/input')!.body).toEqual({ text: changeMessage('Who uses it?', 'Shop floor'), submit: true, answer: false }); // a change never goes in as the answer to an open question
  });

  it('a finished spec offers Send to planning, which sends the planning prompt once', async () => {
    handler = (p) => (p.startsWith('/api/interviews/') ? state({ finished: true, spec: '# Parts\nStatus: finished\n' }) : { ok: true });
    render(wrap(createElement(InterviewView, { session })));
    const btn = await screen.findByRole('button', { name: 'Send to planning' });
    fireEvent.click(btn);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sent to planning' })).toBeTruthy());
    const sent = calls.filter((c) => c.path === '/api/sessions/cw-test-1/input');
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toEqual({ text: 'Plan the build from the spec in docs/specs/a-parts-screen.md.', submit: true, answer: false });
  });

  it('a "didn\'t send" reply is shown, and Send to planning stays available', async () => {
    handler = (p) => (p.startsWith('/api/interviews/') ? state({ finished: true }) : { ok: true, sent: false, warning: "Your message is in Claude's input line but didn't send." });
    render(wrap(createElement(InterviewView, { session })));
    fireEvent.click(await screen.findByRole('button', { name: 'Send to planning' }));
    await screen.findByText(/didn't send/);
    expect(screen.getByRole('button', { name: 'Send to planning' })).toBeTruthy();
  });

  it('Send to planning already sent (the server read it from the transcript) stays sent after a reload', async () => {
    handler = (p) => (p.startsWith('/api/interviews/') ? state({ finished: true, planned: true }) : { ok: true });
    render(wrap(createElement(InterviewView, { session })));
    const btn = await screen.findByRole('button', { name: 'Sent to planning' });
    expect((btn as HTMLButtonElement).disabled).toBe(true);
  });

  it('a changed answer shows the new one and what it was; recording it follows a successful send', async () => {
    handler = (p) => (p.startsWith('/api/interviews/') && !p.endsWith('/change')
      ? state({ questions: [{ id: 't1:0', question: 'Who uses it?', options: [{ label: 'Shop floor' }, { label: 'Office' }], answer: 'Both', original: 'Office' }] }) : { ok: true });
    render(wrap(createElement(InterviewView, { session })));
    expect((await screen.findByTestId('interview-changed-from')).textContent).toBe('Changed from: Office');
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    fireEvent.click(screen.getByRole('button', { name: 'Office' }));
    await waitFor(() => expect(calls.some((c) => c.path === '/api/interviews/S1/change')).toBe(true));
    const i = calls.findIndex((c) => c.path === '/api/sessions/cw-test-1/input'), j = calls.findIndex((c) => c.path === '/api/interviews/S1/change');
    expect(i).toBeGreaterThanOrEqual(0); expect(j).toBeGreaterThan(i);
    expect(calls[j].body).toEqual({ questionId: 't1:0', answer: 'Office' });
  });

  it('a question that was closed and then asked again is listed once', async () => {
    const q = (id: string, extra: object) => ({ id, question: 'Which bins?', options: [{ label: 'A' }], answer: null, ...extra });
    handler = (p) => (p.startsWith('/api/interviews/') ? state({ questions: [q('a:0', { answer: 'A' }), { ...q('b:0', { declined: true }), question: 'Size?' }, { ...q('c:0', { answer: 'Big' }), question: 'Size?' }] }) : { ok: true });
    render(wrap(createElement(InterviewView, { session })));
    await waitFor(() => expect(screen.getAllByTestId('interview-answered')).toHaveLength(2));
    expect(screen.queryByText('Not answered')).toBeNull();
  });

  it('a question declined in the terminal (no hook event says so) does not leave a spinner', async () => {
    useApp.setState({ events: [{ id: 9, ts: 1, session_id: 'S1', project: 'test', agent: 'main', kind: 'pre_tool_use', summary: '', payload: { tool_name: 'AskUserQuestion', tool_use_id: 'tq', tool_input: { questions: [{ question: 'Which bins?', options: [{ label: 'A' }, { label: 'B' }] }] } } }] as never });
    try {
      handler = (p) => (p.startsWith('/api/interviews/') ? state({ questions: [{ id: 'tq:0', question: 'Which bins?', options: [{ label: 'A' }, { label: 'B' }], answer: null, declined: true }] }) : { text: '' });
      render(wrap(createElement(InterviewView, { session })));
      await screen.findByText(/Claude isn't asking anything right now/);
      expect(screen.queryByText(/Waiting for the question/)).toBeNull();
      expect(screen.getByRole('button', { name: 'Answer it' })).toBeTruthy();
    } finally { useApp.setState({ events: [] }); }
  });

  it('a session not started with Interview me says so and asks the server nothing', () => {
    render(wrap(createElement(InterviewView, { session: { ...session, interview: undefined } })));
    expect(screen.getByText(/wasn't started with "Interview me"/)).toBeTruthy();
    expect(calls).toHaveLength(0);
  });

  it('a question card holding an answer not sent yet is marked unsaved (Move to asks first; a layout read late waits)', async () => {
    handler = (p) => (p.endsWith('/screen') ? { text: PICKER } : { ok: true });
    const questions = [
      { question: 'Which colour?', header: 'Colour', options: [{ label: 'Red', description: 'Choose red' }, { label: 'Blue', description: 'Choose blue' }] },
      { question: 'Which sides?', header: 'Sides', options: [{ label: 'Fries' }, { label: 'Soup' }], multiSelect: true },
    ];
    const { container } = render(wrap(createElement(QuestionCard, { session, questions })));
    const red = await screen.findByRole('radio', { name: /Red/ });
    await waitFor(() => expect((red as HTMLButtonElement).disabled).toBe(false));
    expect(container.querySelector('[data-unsaved]')).toBeNull();
    fireEvent.click(red);
    expect(container.querySelector('[data-unsaved="true"]')).not.toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: /Fries/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Send answers' }));
    await waitFor(() => expect(screen.getByText('Answered. Waiting for Claude to carry on…')).toBeTruthy());
    expect(container.querySelector('[data-unsaved]')).toBeNull();
  });

  it('"Not sure, you decide" answers the open question with that text through the picker', async () => {
    handler = (p) => (p.endsWith('/screen') ? { text: PICKER } : { ok: true });
    const questions = [{ question: 'Which colour?', header: 'Colour', options: [{ label: 'Red', description: 'Choose red' }, { label: 'Blue', description: 'Choose blue' }] }];
    render(wrap(createElement(QuestionCard, { session, questions, big: true, decideLabel: 'Not sure, you decide' })));
    const btn = await screen.findByTestId('decide-for-me');
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(btn);
    await waitFor(() => expect(calls.some((c) => c.path === '/api/sessions/cw-test-1/ask')).toBe(true));
    expect(calls.find((c) => c.path === '/api/sessions/cw-test-1/ask')!.body).toEqual({ questions, answers: [{ picks: [], other: 'Not sure, you decide' }] });
  });
});
