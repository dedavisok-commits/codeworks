import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/QuestionCard.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: unknown }> = [];
let handler: (path: string, opts: { body?: unknown }) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => { calls.push({ path: p, ...opts }); return handler(p, opts); }) };
});
const boxed: string[] = [];
vi.mock('./messageBox', () => ({ putInMessageBox: vi.fn(async (_s: unknown, text: string) => { boxed.push(text); return 'box'; }) }));

const { default: QuestionCard, usePendingAsk } = await import('./QuestionCard');

const live = (n: string) => fs.readFileSync(path.join(import.meta.dirname, '../../../../server/test/fixtures/ask-live', `${n}.txt`), 'utf8');
const session = { id: 'S1', tmux: 'cw-test-1', project: 'test', cwd: '/srv/www/test', status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;
const wrap = (el: ReturnType<typeof createElement>) => createElement(FluentProvider, { theme: webLightTheme }, el);
const sk = (label: string) => ({ label, description: label, preview: `[${label}]` });
const LAYOUT = { question: 'Which layout?', header: 'Layout', options: [sk('Left'), sk('Right'), sk('Top')] };
const CHART = { question: 'Which chart should the weather page open with? (each one works on phones)', header: 'Chart', options: ['hourly-temperature', 'rain-chance-bars', 'wind-direction-rose', 'uv-index'].map((label) => ({ label, description: label })) };

beforeEach(() => { calls.length = 0; boxed.length = 0; vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); });
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

describe.skipIf(!reactDevBuild)('QuestionCard: sketches, scrolled lists and getting unstuck', () => {
  it('a question with sketches has a "Notes (optional)" box instead of "no box for your own words"; Send carries the notes', async () => {
    handler = (p) => (p.endsWith('/screen') ? { text: live('preview-165') } : { ok: true });
    render(wrap(createElement(QuestionCard, { session, questions: [LAYOUT] })));
    const right = await screen.findByRole('radio', { name: /Right/ });
    await waitFor(() => expect((right as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByText(/no box for your own words/)).toBeNull();
    expect(screen.queryByLabelText(/Type something else/)).toBeNull();
    fireEvent.click(right); // sketches: one click picks, but notes may follow, so Send sends it
    expect(calls.some((c) => c.path.endsWith('/ask'))).toBe(false);
    fireEvent.change(screen.getByLabelText('Notes (optional) for: Which layout?'), { target: { value: 'make the bar blue' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
    await waitFor(() => expect(calls.some((c) => c.path === '/api/sessions/cw-test-1/ask')).toBe(true));
    expect(calls.find((c) => c.path.endsWith('/ask'))!.body).toEqual({ questions: [LAYOUT], answers: [{ picks: [1], other: undefined, notes: 'make the bar blue' }] });
  });

  it('a scrolled list never refuses a click: the options stay live, the answer goes, and the card says what will happen', async () => {
    handler = (p) => (p.endsWith('/screen') ? { text: live('r16-scrolled-top') } : { ok: true });
    render(wrap(createElement(QuestionCard, { session, questions: [CHART] })));
    expect(await screen.findByTestId('card-cutoff')).toBeTruthy();
    expect(screen.queryByText(/Make the Terminal window taller/)).toBeNull();
    const first = screen.getAllByRole('radio')[0] as HTMLButtonElement;
    expect(first.disabled).toBe(false);
    fireEvent.click(first);
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/ask'))).toBe(true));
    expect((calls.find((c) => c.path.endsWith('/ask'))!.body as { answers: unknown }).answers).toEqual([{ picks: [0], other: undefined, notes: undefined }]);
  });

  it('a picker too tall to read (only its hint is left) keeps the question and its buttons, and Cancel', async () => {
    const CUT = ['  3. Blue', '─'.repeat(40), '  5. Chat about this', '', 'Enter to select · Tab/Arrow keys to navigate · Esc to cancel', '', '─'.repeat(40)].join('\n');
    handler = (p) => (p.endsWith('/screen') ? { text: CUT } : { ok: true });
    render(wrap(createElement(QuestionCard, { session, questions: [CHART], fallback: createElement('i', {}, 'the dead end') })));
    expect(await screen.findByTestId('card-cutoff')).toBeTruthy();
    expect(screen.queryByText('the dead end')).toBeNull();
    expect((screen.getAllByRole('radio')[0] as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the question' }));
    await waitFor(() => expect(calls.find((c) => c.path.endsWith('/ask'))?.body).toEqual({ cancel: true, questions: [CHART] }));
  });

  it('a picker part-way through shows the step the terminal is on, and answers just that step', async () => {
    handler = (p) => (p.endsWith('/screen') ? { text: live('w72-typed-text') } : { ok: true });
    const COLOR = { question: 'Which color do you prefer?', header: 'Color', options: [{ label: 'Red' }, { label: 'Green' }, { label: 'Blue' }] };
    const LAYOUT2 = { question: 'Which layout?', header: 'Layout', options: [{ label: 'Left' }, { label: 'Right' }] };
    render(wrap(createElement(QuestionCard, { session, questions: [LAYOUT2, COLOR] })));
    expect(await screen.findByTestId('card-step')).toBeTruthy();
    expect(screen.queryByText(/Finish it in the Terminal window/)).toBeNull();
    expect(screen.getByText('Which color do you prefer?')).toBeTruthy();
    expect(screen.queryByText('Which layout?')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: /Green/ }));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/ask'))).toBe(true));
    expect(calls.find((c) => c.path.endsWith('/ask'))!.body).toEqual({ questions: [COLOR], answers: [{ picks: [1], other: undefined, notes: undefined }], step: true });
  });

  it("Claude's review shows on the card, with Submit answers: nothing has to happen in the Terminal window", async () => {
    handler = (p) => (p.endsWith('/screen') ? { text: live('review-4') } : { ok: true });
    render(wrap(createElement(QuestionCard, { session, questions: [CHART] })));
    expect(await screen.findByTestId('card-review')).toBeTruthy();
    fireEvent.click(screen.getByTestId('submit-review'));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/ask'))).toBe(true));
    const body = calls.find((c) => c.path.endsWith('/ask'))!.body as { submitReview: boolean; review: unknown[] };
    expect(body.submitReview).toBe(true);
    expect(body.review.length).toBeGreaterThan(0);
    expect(await screen.findByText(/Answered/)).toBeTruthy();
  });

  it('Cancel on a step carries the question on screen, which may not be the one the card was made for', async () => {
    handler = (p) => (p.endsWith('/screen') ? { text: live('w72-typed-text') } : { ok: true });
    const OTHER = { question: 'An older question?', options: [{ label: 'One' }, { label: 'Two' }] };
    render(wrap(createElement(QuestionCard, { session, questions: [OTHER] })));
    await screen.findByTestId('card-step');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the question' }));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/ask'))).toBe(true));
    const sent = (calls.find((c) => c.path.endsWith('/ask'))!.body as { questions: Array<{ question: string }> }).questions.map((q) => q.question);
    expect(sent).toEqual(['An older question?', 'Which color do you prefer?']);
  });

  it('Send and Return with a question unanswered say which one, instead of doing nothing', async () => {
    const PICKER = ['←  ☐ A  ☐ B  ✔ Submit  →', '', 'First?', '', '❯ 1. One', '  2. Two', '  3. Type something.', '─'.repeat(40), '  4. Chat about this', '', 'Enter to select · Tab/Arrow keys to navigate · Esc to cancel'].join('\n');
    handler = (p) => (p.endsWith('/screen') ? { text: PICKER } : { ok: true });
    const A = { question: 'First?', options: [{ label: 'One' }, { label: 'Two' }] }, B = { question: 'Second?', options: [{ label: 'Three' }, { label: 'Four' }] };
    render(wrap(createElement(QuestionCard, { session, questions: [A, B] })));
    await screen.findAllByRole('radio');
    await waitFor(() => expect((screen.getByRole('button', { name: /Send answers/ }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.change(screen.getByLabelText('Type something else for: First?'), { target: { value: 'my words' } });
    fireEvent.keyDown(screen.getByLabelText('Type something else for: First?'), { key: 'Enter' });
    expect((await screen.findByTestId('card-error')).textContent).toBe('Question 2 still needs an answer.');
    expect(calls.some((c) => c.path.endsWith('/ask'))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /Send answers/ }));
    expect(screen.getByTestId('card-error').textContent).toBe('Question 2 still needs an answer.');
  });

  it('"Answered" with the same picker still up lets go after a while, with its buttons back', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      handler = (p) => (p.endsWith('/screen') ? { text: live('r16-scrolled-top') } : { ok: true });
      render(wrap(createElement(QuestionCard, { session, questions: [CHART] })));
      const first = await screen.findAllByRole('radio');
      await waitFor(() => expect((first[0] as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(first[0]);
      expect(await screen.findByText(/Answered/)).toBeTruthy();
      await vi.advanceTimersByTimeAsync(16_000);
      expect((await screen.findByTestId('card-error')).textContent).toMatch(/still open/);
      expect((screen.getAllByRole('radio')[0] as HTMLButtonElement).disabled).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('one odd reading of the screen changes nothing: two readings must agree', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const reads = [live('r16-scrolled-top'), 'half a frame', live('r16-scrolled-top')];
      handler = (p) => (p.endsWith('/screen') ? { text: reads.length > 1 ? reads.shift()! : reads[0] } : { ok: true });
      render(wrap(createElement(QuestionCard, { session, questions: [CHART], fallback: createElement('i', {}, 'gone') })));
      expect(await screen.findByTestId('card-cutoff')).toBeTruthy();
      await vi.advanceTimersByTimeAsync(2000);
      expect(screen.queryByText('gone')).toBeNull();
      expect(screen.getByTestId('card-cutoff')).toBeTruthy();
    } finally { vi.useRealTimers(); }
  });

  it('a picker that really went: the card steps aside once a second reading agrees', async () => {
    let text = live('r16-scrolled-top');
    handler = (p) => (p.endsWith('/screen') ? { text } : { ok: true });
    render(wrap(createElement(QuestionCard, { session, questions: [CHART], fallback: createElement('i', {}, 'gone') })));
    await screen.findByTestId('card-cutoff');
    text = 'no picker';
    expect(await screen.findByText('gone', {}, { timeout: 4000 })).toBeTruthy();
  });

  it('says which state it went into, state names only', async () => {
    handler = (p) => (p.endsWith('/screen') ? { text: live('r16-scrolled-top') } : { ok: true });
    render(wrap(createElement(QuestionCard, { session, questions: [CHART], source: 'log' })));
    await screen.findByTestId('card-cutoff');
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/card-state'))).toBe(true));
    expect(calls.find((c) => c.path.endsWith('/card-state'))!.body).toEqual({ state: 'scrolled', from: 'loading', source: 'log' });
  });

  it('a question this browser has forgotten comes back from the server, with its buttons', async () => {
    handler = (p) => (p.endsWith('/open-ask') ? { ask: { id: 'toolu_9', questions: [CHART], source: 'log' }, picker: true } : p.endsWith('/screen') ? { text: live('r16-scrolled-top') } : { ok: true });
    const Holder = () => {
      const ask = usePendingAsk(session);
      return ask ? createElement(QuestionCard, { key: ask.id, session, questions: ask.questions, source: ask.source }) : createElement('i', {}, 'no question');
    };
    render(wrap(createElement(Holder)));
    expect(await screen.findByText(CHART.question)).toBeTruthy();
    expect(await screen.findByRole('radio', { name: /hourly-temperature/ })).toBeTruthy();
    await waitFor(() => expect(calls.find((c) => c.path.endsWith('/card-state') && (c.body as { state: string }).state === 'question-found')?.body).toMatchObject({ source: 'log' }));
  });

  it('when a drive fails, the error names the step, the answers go to the message box, and Cancel the question is offered', async () => {
    handler = (p) => {
      if (p.endsWith('/screen')) return { text: live('w72-preview-wrapped') };
      throw new Error('Question 2 of 2 ("Which sides?"): couldn\'t move to the box for your own words. The screen showed nothing that reads as a question; nothing more was sent.');
    };
    render(wrap(createElement(QuestionCard, { session, questions: [LAYOUT] })));
    const right = await screen.findByRole('radio', { name: /Right/ });
    await waitFor(() => expect((right as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(right);
    fireEvent.change(screen.getByLabelText('Notes (optional) for: Which layout?'), { target: { value: 'blue' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
    expect(await screen.findByText(/Question 2 of 2/)).toBeTruthy();
    expect(boxed).toEqual(['My answers to your questions:\n- Which layout? → Right (notes: blue)']);
    expect(screen.getByRole('button', { name: 'Cancel the question' })).toBeTruthy();
  });
});
