import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';

// Exam mode, drawn: the top bar's "Exam until HH:MM" and the New session line. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/exam-mode/exam-mode.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const h = vi.hoisted(() => ({ answer: null as unknown, fail: false }));
vi.mock('../../lib/api', () => ({ api: async () => { if (h.fail) throw new Error('gone'); return h.answer; } }));

const { default: ExamAlert } = await import('./ExamAlert');
const { default: ExamRow } = await import('./ExamRow');
const { useAlertStore } = await import('../../lib/alerts');
const { examOf } = await import('./useExam');

const wrap = (c: unknown) => render(createElement(FluentProvider, { theme: webLightTheme }, c as never));
const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

beforeEach(() => { h.answer = null; h.fail = false; });
afterEach(() => { cleanup(); useAlertStore.setState({ alerts: [] }); });

describe('the answer, read safely', () => {
  it('an exam only with an end time still to come; partial answers are no exam', () => {
    const now = Date.UTC(2026, 10, 10, 15, 0);
    expect(examOf({ exam: { until: now + 60_000, untilText: '11:30', held: false } }, now)).toMatchObject({ untilText: '11:30', held: false });
    for (const bad of [null, {}, { exam: null }, { exam: { until: 'x' } }, { exam: { until: now - 1 } }, 'text']) expect(examOf(bad, now)).toBeNull();
    // Held unless the server says plainly it isn't.
    expect(examOf({ exam: { until: now + 60_000 } }, now)).toMatchObject({ held: true });
  });
});

describe.skipIf(!reactDevBuild)('drawn', () => {
  it('nothing while there is no exam, or the server can\'t be asked', async () => {
    h.answer = { exam: null };
    wrap(createElement('div', null, createElement(ExamAlert), createElement(ExamRow)));
    await settle();
    expect(screen.queryByTestId('alert-button')).toBeNull();
    expect(screen.queryByTestId('exam-mode-row')).toBeNull();
    cleanup();
    h.fail = true;
    wrap(createElement(ExamAlert));
    await settle();
    expect(screen.queryByTestId('alert-button')).toBeNull();
  });

  it('"Exam until HH:MM" in the top bar and the New session line, held or not', async () => {
    h.answer = { exam: { until: Date.now() + 3_600_000, untilText: '11:30', held: true, heldWhy: 'Exam mode is held for now.' } };
    wrap(createElement('div', null, createElement(ExamAlert), createElement(ExamRow)));
    await settle();
    expect(screen.getByTestId('alert-button').textContent).toBe('Exam until 11:30');
    expect(screen.getByTestId('exam-mode-row').textContent).toMatch(/held for now/);
    cleanup();
    useAlertStore.setState({ alerts: [] });
    h.answer = { exam: { until: Date.now() + 3_600_000, untilText: '11:30', held: false } };
    wrap(createElement(ExamRow));
    await settle();
    expect(screen.getByTestId('exam-mode-row').textContent).toMatch(/read-only study sessions until 11:30/);
    expect(screen.getByTestId('exam-mode-row').textContent).toMatch(/your own ! shell commands and the prompt editor \(Ctrl\+G, \/memory\)/);
    // Sessions on another box are not made study sessions: the row says they don't start (the server refuses them).
    expect(screen.getByTestId('exam-mode-row').textContent).toMatch(/Sessions on another box can't start until it ends/);
  });
});
