import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { CatchUp } from './catchUp';

// The catch-up card at the top of the Conversation window (parts/catchUp.ts): what CodeWorks saw the session do while
// the owner was away, then Got it. Invented stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/CatchUpCard.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const at = (h: number, m: number) => new Date(2026, 9, 14, h, m).getTime();
let answer: CatchUp | Error;
const asked: string[] = [];
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string) => {
      asked.push(p);
      if (answer instanceof Error) throw answer;
      return { now: Date.now(), catchUp: answer };
    }),
  };
});

const { default: CatchUpCard } = await import('./CatchUpCard');
const { useCatchState, reloadCatchUp, CATCHUP_KEY } = await import('./catchUp');

const session = { id: 'alpha', tmux: 'cw-alpha', name: 'alpha', project: 'test', cwd: '/srv/www/test', status: 'idle', since: at(16, 30), turnEndedAt: at(16, 30), activity: 'Waiting', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;
const FULL: CatchUp = {
  since: at(14, 10), until: at(16, 35),
  steps: [{ n: 2, text: 'Build the route', at: at(15, 5) }],
  files: [{ path: 'src/route.ts', edits: 2, at: at(15, 0) }, { path: 'test/route.test.ts', edits: 1, at: at(15, 2) }], fileCount: 2,
  commits: [{ hash: '7c0ffee1234', branch: 'main', message: 'Build the route', at: at(15, 15) }],
  helpers: [{ type: 'general-purpose', description: 'Write the route tests', startedAt: at(15, 10), stoppedAt: at(15, 18) }],
  answers: [{ id: 'q2', question: 'Is the route done?', at: at(15, 40) }],
  errors: [
    { kind: 'test', message: 'FAIL test/route.test.ts', count: 2, at: at(15, 30), passedLater: true },
    { kind: 'claude', message: 'Stopped with an error: API Error: overloaded', count: 1, at: at(16, 0), passedLater: false },
  ],
};
const show = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(CatchUpCard, { session })));
const withCard = () => act(() => useCatchState.setState({ looked: { alpha: at(16, 35) }, cards: { alpha: { from: at(14, 10), back: at(16, 35) } } }, true));

beforeEach(() => { localStorage.clear(); reloadCatchUp(); answer = FULL; asked.length = 0; });
afterEach(() => { cleanup(); localStorage.clear(); reloadCatchUp(); });

describe.skipIf(!reactDevBuild)('the catch-up card', () => {
  it('shows nothing without a card', () => {
    show();
    expect(screen.queryByTestId('catchup-card')).toBeNull();
    expect(asked).toEqual([]);
  });

  it('asks for the window it was away, and shows each part and what the session does now', async () => {
    withCard();
    show();
    await screen.findByTestId('catchup-card');
    expect(asked).toHaveLength(1);
    const q = new URL(asked[0], 'http://x').searchParams;
    expect(asked[0]).toMatch(/^\/api\/sessions\/alpha\/catchup\?/);
    expect(Number(q.get('ago')) - Number(q.get('upto'))).toBe(at(16, 35) - at(14, 10)); // the length he was away
    expect(screen.getByTestId('catchup-title').textContent).toMatch(/^While you were away · (Oct 14, )?2:10 PM to (Oct 14, )?4:35 PM \(2 h 25 min\)$/);
    expect(screen.getByTestId('catchup-steps').textContent).toMatch(/1 step ticked.*Step 2: Build the route/);
    expect(screen.getByTestId('catchup-files').textContent).toMatch(/^2 files changedShow names$/);
    expect(screen.getByTestId('catchup-commits').textContent).toMatch(/1 commit.*7c0ffee Build the route \(main\)/);
    expect(screen.getByTestId('catchup-helpers').textContent).toMatch(/general-purpose: Write the route tests/);
    expect(screen.getByTestId('catchup-answers').textContent).toMatch(/q2: Is the route done\?/);
    expect(screen.getByTestId('catchup-errors').textContent).toMatch(/^3 errors.*Test failed: FAIL test\/route.test.ts \(2 times.*· passed later.*Claude: Stopped with an error/);
    expect(screen.getByTestId('catchup-now').textContent).toMatch(/^Now: Finished /);
  });

  it('an error only another test run passed after stays red, and says so', async () => {
    answer = { ...FULL, errors: [{ kind: 'test', message: 'FAIL test/a.test.ts', count: 1, at: at(15, 30), passedLater: false, otherPassedLater: true }] };
    withCard();
    show();
    const errors = await screen.findByTestId('catchup-errors');
    expect(errors.textContent).toMatch(/Test failed: FAIL test\/a\.test\.ts \(.*\) · a later test run passed$/);
    expect(errors.textContent).not.toMatch(/passed later/);
  });

  it('names the files on a click', async () => {
    withCard();
    show();
    fireEvent.click(await screen.findByTestId('catchup-files-toggle'));
    expect(screen.getByTestId('catchup-file-names').textContent).toMatch(/src\/route\.ts · 2 edits, last .*test\/route\.test\.ts/);
    fireEvent.click(screen.getByTestId('catchup-files-toggle'));
    expect(screen.queryByTestId('catchup-file-names')).toBeNull();
  });

  it('leaves out the parts with nothing in them', async () => {
    answer = { ...FULL, steps: [], commits: [], helpers: [], answers: [], errors: [] };
    withCard();
    show();
    await screen.findByTestId('catchup-card');
    for (const p of ['steps', 'commits', 'helpers', 'answers', 'errors']) expect(screen.queryByTestId(`catchup-${p}`)).toBeNull();
    expect(screen.getByTestId('catchup-files')).toBeTruthy();
  });

  it('Got it folds it away, in every CodeWorks window of this browser', async () => {
    withCard();
    show();
    fireEvent.click(await screen.findByTestId('catchup-got-it'));
    expect(screen.queryByTestId('catchup-card')).toBeNull();
    expect(useCatchState.getState().cards).toEqual({});
    expect(JSON.parse(localStorage.getItem(CATCHUP_KEY)!).cards).toEqual({});
  });

  it('goes by itself when nothing happened', async () => {
    answer = { ...FULL, steps: [], files: [], fileCount: 0, commits: [], helpers: [], answers: [], errors: [] };
    withCard();
    show();
    await waitFor(() => expect(useCatchState.getState().cards).toEqual({}));
    expect(screen.queryByTestId('catchup-card')).toBeNull();
  });

  it("says so when the server couldn't be asked", async () => {
    answer = new Error('Unknown session');
    withCard();
    show();
    expect((await screen.findByTestId('catchup-error')).textContent).toBe("Couldn't get what happened while you were away: Unknown session");
    fireEvent.click(screen.getByTestId('catchup-got-it'));
    expect(screen.queryByTestId('catchup-card')).toBeNull();
  });
});
