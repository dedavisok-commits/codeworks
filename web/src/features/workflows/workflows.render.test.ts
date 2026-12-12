import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// Drawn: the Workflows and goal section of the Status & helpers window. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/workflows/workflows.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const h = vi.hoisted(() => ({ calls: [] as string[], answer: null as unknown, fail: false }));
vi.mock('../../lib/api', () => ({
  api: async (path: string) => { h.calls.push(path); if (h.fail) throw new Error('gone'); return h.answer; },
}));

const { default: WorkflowsSection } = await import('./WorkflowsSection');

const sess = (): SessionView => ({
  id: 's1', tmux: 'cw-s1', name: 's1', project: 'p', cwd: '/home/dev/projects/p', status: 'working', since: 1, activity: '', subagents: [], tasks: [], startedAt: 1, lastEventAt: 1, source: 'codeworks',
} as SessionView);
const wrap = (c: unknown) => render(createElement(FluentProvider, { theme: webLightTheme }, c as never));
const ANSWER = {
  session: 's1', readable: true, asOf: Date.now(), goalNote: null, compat: 'tested',
  runs: [{ id: 'w1', name: 'audit all', status: 'running', description: 'Audit 400 files', since: null }],
  goal: { condition: 'every file audited', setAt: Date.now() - 120_000 },
  saved: { project: [{ file: 'audit.js', name: 'audit', description: 'Audits files' }], personal: [], note: null },
};

beforeEach(() => { h.calls.length = 0; h.answer = null; h.fail = false; });
afterEach(() => { cleanup(); });

describe.skipIf(!reactDevBuild)('the section', () => {
  it('draws the running workflow, the goal and the saved workflows, and says what is not shown', async () => {
    h.answer = ANSWER;
    wrap(createElement(WorkflowsSection, { session: sess() }));
    const sec = await screen.findByTestId('workflows-section');
    expect(h.calls).toEqual(['/api/workflows?session=s1']);
    expect(screen.getByTestId('workflow-row').textContent).toContain('audit all');
    expect(screen.getByTestId('workflow-row').textContent).toContain('Audit 400 files');
    expect(screen.getByTestId('goal-card').textContent).toContain('every file audited');
    expect(screen.getByTestId('saved-workflow').textContent).toContain('Audits files');
    expect(sec.textContent).toMatch(/not shown/);
    expect(sec.textContent).not.toMatch(/newer than the one CodeWorks was tested/);
  });

  it('flags a goal read from a newer Claude Code', async () => {
    h.answer = { ...ANSWER, compat: 'newer' };
    wrap(createElement(WorkflowsSection, { session: sess() }));
    expect((await screen.findByTestId('goal-card')).textContent).toMatch(/newer than the one CodeWorks was tested with/);
  });

  it('nothing to show, a failed ask and an odd answer all draw nothing', async () => {
    for (const [answer, fail] of [[{ ...ANSWER, runs: [], goal: null, saved: { project: [], personal: [], note: null } }, false], [null, true], [{ rubbish: 1 }, false]] as Array<[unknown, boolean]>) {
      h.calls.length = 0; h.answer = answer; h.fail = fail;
      const { unmount } = wrap(createElement(WorkflowsSection, { session: sess() }));
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      expect(h.calls.length).toBe(1);
      expect(screen.queryByTestId('workflows-section')).toBeNull();
      unmount();
    }
  });
});

describe.skipIf(!reactDevBuild)('the section, more cases', () => {
  it('words the goal as last set and possibly met', async () => {
    h.answer = ANSWER;
    wrap(createElement(WorkflowsSection, { session: sess() }));
    expect((await screen.findByTestId('goal-card')).textContent).toMatch(/Goal last set .* ago; it may already be met/);
    expect(screen.getByTestId('goal-card').textContent).toMatch(/can't see the checker's verdict/);
  });
  it('shows why a session can not be read, and a note when only a note is left', async () => {
    h.answer = { ...ANSWER, readable: false, why: 'This session runs on another box.' };
    const a = wrap(createElement(WorkflowsSection, { session: sess() }));
    expect((await screen.findByTestId('workflows-why')).textContent).toBe('This session runs on another box.');
    a.unmount();
    h.answer = { ...ANSWER, runs: [], goal: null, saved: { project: [], personal: [], note: null }, goalNote: "The session's log was not found, so a goal can't be read." };
    wrap(createElement(WorkflowsSection, { session: sess() }));
    expect((await screen.findByTestId('workflows-note')).textContent).toMatch(/log was not found/);
  });
});
