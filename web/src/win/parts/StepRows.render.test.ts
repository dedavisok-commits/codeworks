import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/StepRows.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

let answer: unknown = {};
const calls: string[] = [];
vi.mock('../../lib/api', async (orig) => ({ ...(await orig<typeof import('../../lib/api')>()), api: vi.fn(async (p: string) => { calls.push(p); if (answer instanceof Error) throw answer; return p.includes('/step') ? answer : {}; }) }));

const { AskRows, FailedRow, HelpersStrip, NoticeLine, StepChips } = await import('./StepRows');
const wrap = (el: ReturnType<typeof createElement>) => render(createElement(FluentProvider, { theme: webLightTheme }, el));
const session = (o: Partial<SessionView> = {}) => ({ id: 'S', tmux: 'cw-t-1', status: 'working', since: 0, subagents: [], tasks: [], ...o }) as unknown as SessionView;

beforeEach(() => { calls.length = 0; answer = {}; });
afterEach(cleanup);

describe.skipIf(!reactDevBuild)('what the Conversation window keeps', () => {
  it('a step opens with a tap and shows what the server let out, once', async () => {
    answer = { name: 'Bash', fields: [{ label: 'Command', value: 'npm test' }], output: 'all passed', failed: false, cut: true };
    wrap(createElement(StepChips, { sessionId: 'S', tools: [{ name: 'Bash', summary: 'Running: tests', id: 'toolu_1' }] }));
    fireEvent.click(screen.getByTestId('step-chip'));
    expect((await screen.findByTestId('step-output')).textContent).toBe('all passed');
    expect(screen.getByText('npm test')).toBeTruthy();
    expect(screen.getByText(/the middle is left out/)).toBeTruthy();
    expect(calls).toEqual(['/api/history/S/step?tool=toolu_1']);
    fireEvent.click(screen.getByTestId('step-chip'));
    expect(screen.queryByTestId('step-detail')).toBeNull();
  });

  it('a failed step is red and says so; a withheld one says why and shows nothing', async () => {
    answer = { name: 'Read', fields: [], output: '', failed: true, cut: false, withheld: 'Hidden: for a reason' };
    wrap(createElement(StepChips, { sessionId: 'S', tools: [{ name: 'Read', summary: 'Reading x', id: 'a', failed: true }] }));
    const chip = screen.getByTestId('step-chip');
    expect(chip.getAttribute('data-failed')).toBe('true');
    expect(chip.textContent).toBe('Failed: Reading x');
    fireEvent.click(chip);
    expect((await screen.findByTestId('step-withheld')).textContent).toBe('Hidden: for a reason');
    expect(screen.queryByTestId('step-output')).toBeNull();
  });

  it('a step that can\'t be read says so, and one still running says that', async () => {
    answer = new Error('That step is not in the log');
    const { unmount } = wrap(createElement(StepChips, { sessionId: 'S', tools: [{ name: 'Bash', summary: 'x', id: 'a' }] }));
    fireEvent.click(screen.getByTestId('step-chip'));
    expect(await screen.findByText('That step is not in the log')).toBeTruthy();
    unmount();
    answer = { name: 'Bash', fields: [], output: '', failed: false, cut: false, done: false };
    wrap(createElement(StepChips, { sessionId: 'S', tools: [{ name: 'Bash', summary: 'x', id: 'b' }] }));
    fireEvent.click(screen.getByTestId('step-chip'));
    expect(await screen.findByText(/Still running/)).toBeTruthy();
  });

  it('a step from an older log, with no id, is a plain label; a question\'s step has no chip of its own', () => {
    wrap(createElement(StepChips, { sessionId: 'S', tools: [{ name: 'Bash', summary: 'old step' }, { name: 'AskUserQuestion', summary: 'Using AskUserQuestion', id: 'q' }] }));
    expect(screen.queryByTestId('step-chip')).toBeNull();
    expect(screen.getByText('old step')).toBeTruthy();
    expect(screen.queryByText(/AskUserQuestion/)).toBeNull();
  });

  it('each question says what came of it', () => {
    wrap(createElement(AskRows, { asks: [{ question: 'A?', answer: 'Yes' }, { question: 'B?', declined: true }, { question: 'C?' }] }));
    expect(screen.getByTestId('ask-answer').textContent).toBe('You answered: Yes');
    expect(screen.getByTestId('ask-declined')).toBeTruthy();
    expect(screen.getByTestId('ask-open')).toBeTruthy();
  });

  it('a notice with more to it opens with a tap; a compaction just says so', () => {
    const { unmount } = wrap(createElement(NoticeLine, { notice: { kind: 'helper', title: 'Agent finished', detail: 'its report' }, time: '1:00 PM' }));
    expect(screen.queryByText('its report')).toBeNull();
    fireEvent.click(screen.getByTestId('notice-toggle'));
    expect(screen.getByText('its report')).toBeTruthy();
    unmount();
    wrap(createElement(NoticeLine, { notice: { kind: 'compact', title: 'Claude compacted the conversation here' }, time: '' }));
    expect(screen.queryByTestId('notice-toggle')).toBeNull();
  });

  it('a session that failed gets a row, with its reason', () => {
    const { unmount } = wrap(createElement(FailedRow, { session: session({ status: 'failed', lastError: { message: 'API error', at: 1 } }) }));
    expect(screen.getByTestId('session-failed').textContent).toContain('API error');
    unmount();
    wrap(createElement(FailedRow, { session: session() }));
    expect(screen.queryByTestId('session-failed')).toBeNull();
  });

  it('the helpers strip shows only while helpers work, and opens to say what each is doing', async () => {
    const { unmount } = wrap(createElement(HelpersStrip, { session: session() }));
    expect(screen.queryByTestId('helpers-strip')).toBeNull();
    unmount();
    wrap(createElement(HelpersStrip, { session: session({ subagents: [{ id: 'h', type: 'Explore', description: 'Find the files', startedAt: Date.now() - 60_000, activity: 'Reading a.ts' }] }) }));
    expect(screen.getByTestId('helpers-toggle').textContent).toContain('1 helper at work');
    fireEvent.click(screen.getByTestId('helpers-toggle'));
    await waitFor(() => expect(screen.getByTestId('helper-row').textContent).toContain('Explore: Find the files'));
    expect(screen.getByTestId('helper-row').textContent).toContain('Reading a.ts');
  });
});
